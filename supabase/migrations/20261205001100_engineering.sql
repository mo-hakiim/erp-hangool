-- ============================================================================
-- Hangool ERP · 1100 · Engineering portal (site engineer, quantity surveyor, architect). Safe to re-run.
--   * Permissions: QS = BOQ on all projects (+ read-only costs); architect = drawings on all projects;
--     site engineer = site work on assigned projects only, and no money anywhere.
--   * Money-free views for engineering roles: eng_projects, eng_stages, eng_stock_items, eng_labourers.
--   * Stage progress for site staff (set_stage_progress), photos hidden from the client until the
--     owner / general manager shows them, snags (site_issues).
--   * BOQ sections, variations (change_requests + variation_items) approved by the owner (general manager
--     within his limit), BOQ vs actual.
--   * Drawings = documents (category 'drawing') + document_versions, with a review status, comments and
--     "share with client" only once approved.
-- ============================================================================

select public._ensure_enum('approval_type',
  array['material_request','design','boq','stage_completion','change_request','payment','purchase','leave','expense',
        'stock_adjustment','payroll','variation']);
-- New enum values can only be used once committed.
commit;

-- ---------------------------------------------------------------- permissions
-- QS and architect work on every project; the site engineer keeps only site work on his projects.
-- Areas that show money ('projects' = budgets / contract values, procurement = POs, inventory = costs,
-- boq = rates) are taken away from the site engineer; the architect loses 'projects' and 'boq'.
insert into public.role_permissions (role_code, area, can_write, scope)
select r, a, w, s::public.perm_scope from (values
  ('qs','projects',false,'all'),('qs','boq',true,'all'),('qs','design',false,'all'),
  ('qs','inventory',false,'all'),
  ('architect','design',true,'all'),
  ('site_engineer','site',true,'assigned'),('site_engineer','design',false,'assigned'),
  ('site_engineer','documents',true,'assigned')
) v(r, a, w, s)
on conflict (role_code, area) do update set can_write = excluded.can_write, scope = excluded.scope;

delete from public.role_permissions
 where (role_code = 'site_engineer' and area in ('projects','procurement','inventory','boq'))
    or (role_code = 'architect' and area in ('projects','boq'));

-- True for anyone who works on this project in the engineering portal (any of its areas).
create or replace function public.can_engineering(p_project uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.can_project('projects', p_project) or public.can_project('site', p_project)
      or public.can_project('design', p_project) or public.can_project('boq', p_project), false);
$$;
revoke all on function public.can_engineering(uuid) from public, anon;
grant execute on function public.can_engineering(uuid) to authenticated;

-- ---------------------------------------------------------------- money-free views
-- Plain (definer) views: they show only non-money columns, filtered by the helpers above.
create or replace view public.eng_projects as
select p.id, p.code, p.name, p.location, p.status, p.start_date, p.end_date, p.manager_id,
       mp.full_name as manager_name,
       (select coalesce(round(avg(s.progress_pct)), 0) from public.stages s where s.project_id = p.id)::int as progress_pct,
       (select s.name from public.stages s where s.project_id = p.id and s.status in ('pending','in_progress')
         order by (s.status = 'in_progress') desc, s.seq limit 1) as current_stage,
       (select count(*) from public.stages s where s.project_id = p.id)::int as stage_count,
       public.is_project_member(p.id) as is_assigned
from public.projects p
left join public.profiles mp on mp.id = p.manager_id
where public.can_engineering(p.id);

create or replace view public.eng_stages as
select s.id, s.project_id, s.name, s.seq, s.planned_start, s.planned_end, s.actual_start, s.completed_at,
       s.progress_pct, s.status, s.updated_at
from public.stages s
where public.can_engineering(s.project_id);

create or replace view public.eng_stock_items as
select i.id, i.sku, i.name, i.unit
from public.inventory_items i
where public.is_staff();

create or replace view public.eng_labourers as
select l.id, l.name, l.phone, l.trade, l.is_active
from public.labourers l
where public.can('site') or public.can('hr');

revoke all on public.eng_projects, public.eng_stages, public.eng_stock_items, public.eng_labourers from anon;
grant select on public.eng_projects, public.eng_stages, public.eng_stock_items, public.eng_labourers to authenticated;

-- ---------------------------------------------------------------- no money for site-only roles
-- Labourer day rates and labour payments: people who also see the project's money ('projects'), HR and Finance.
select public._policy('labourers','lab_select','select',
  'public.can(''hr'') or public.can(''finance'') or (public.can(''site'') and public.can(''projects''))');
select public._policy('labourers','lab_write','all',
  'public.can_all(''hr'', true) or (public.can(''site'', true) and public.can(''projects''))',
  'public.can_all(''hr'', true) or (public.can(''site'', true) and public.can(''projects''))');

select public._policy('labour_payments','lp_select','select',
  'public.can(''finance'') or public.can_all(''hr'') or public.can_project(''projects'', project_id)');
select public._policy('labour_payments','lp_insert','insert', null,
  'paid_by = auth.uid() and (public.can_all(''finance'', true)
     or (public.can_project(''site'', project_id, true) and public.can_project(''projects'', project_id)))');

-- Stock movements carry unit costs: no longer readable through 'site'.
select public._policy('stock_movements','sm_select','select',
  'public.can_all(''inventory'') or public.can_all(''procurement'') or public.can(''finance'')
   or (project_id is not null and public.can_project(''inventory'', project_id))');

-- Site staff add a day labourer (the day rate is set by HR / the project manager).
create or replace function public.add_site_labourer(p_name text, p_phone text default null, p_trade text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if public.can('site', true) is not true then raise exception 'Only site staff can add labourers'; end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'Enter a name'; end if;
  insert into public.labourers (name, phone, trade, daily_rate)
  values (trim(p_name), nullif(trim(p_phone), ''), nullif(trim(p_trade), ''), 0)
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.add_site_labourer(text, text, text) from public, anon;
grant execute on function public.add_site_labourer(text, text, text) to authenticated;

-- ---------------------------------------------------------------- stage progress (site staff)
create or replace function public.set_stage_progress(p_stage uuid, p_pct int, p_status text)
returns void language plpgsql security definer set search_path = public as $$
declare s public.stages;
begin
  select * into s from public.stages where id = p_stage for update;
  if not found then raise exception 'Stage not found'; end if;
  if public.can_project('site', s.project_id, true) is not true and public.can_project('projects', s.project_id, true) is not true then
    raise exception 'You cannot update progress on this project';
  end if;
  if s.status = 'verified' then raise exception 'This stage is already verified'; end if;
  if p_status not in ('pending','in_progress','done') then raise exception 'Status must be pending, in progress or done'; end if;
  if p_pct is null or p_pct < 0 or p_pct > 100 then raise exception 'Progress must be between 0 and 100'; end if;
  update public.stages set
    progress_pct = case when p_status = 'done' then 100 when p_status = 'pending' and p_pct = 0 then 0 else p_pct end,
    status = p_status::public.stage_status,
    actual_start = case when p_status <> 'pending' then coalesce(actual_start, current_date) else actual_start end,
    completed_at = case when p_status = 'done' then coalesce(completed_at, current_date) else null end
  where id = p_stage;
end $$;
revoke all on function public.set_stage_progress(uuid, int, text) from public, anon;
grant execute on function public.set_stage_progress(uuid, int, text) to authenticated;

-- ---------------------------------------------------------------- photos: hidden until management shows them
alter table public.project_photos alter column visible_to_client set default false;

create or replace function public.guard_client_visibility()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.is_management() then return new; end if;
  if tg_op = 'INSERT' then
    new.visible_to_client := false;
  elsif new.visible_to_client is distinct from old.visible_to_client then
    raise exception 'Only the owner or general manager can show this to the client';
  end if;
  return new;
end $$;
drop trigger if exists guard_client_visibility on public.project_photos;
create trigger guard_client_visibility before insert or update on public.project_photos
  for each row execute function public.guard_client_visibility();
drop trigger if exists guard_client_visibility on public.daily_reports;
create trigger guard_client_visibility before insert or update on public.daily_reports
  for each row execute function public.guard_client_visibility();

-- ---------------------------------------------------------------- snags / issues
create table if not exists public.site_issues (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references public.projects(id) on delete cascade,
  title       text not null check (length(trim(title)) > 0),
  description text,
  location    text,
  status      text not null default 'open' check (status in ('open','in_progress','fixed')),
  photo_path  text,                          -- path in the 'project-photos' bucket: <project_id>/<file>
  reported_by uuid not null references public.profiles(id),
  assigned_to uuid references public.profiles(id),
  fixed_at    timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check (photo_path is null or split_part(photo_path, '/', 1) = project_id::text)
);
create index if not exists site_issues_project_idx on public.site_issues (project_id, status);
select public._std_triggers('site_issues');
alter table public.site_issues enable row level security;

create or replace function public.stamp_issue_fixed()
returns trigger language plpgsql as $$
begin
  new.fixed_at := case when new.status = 'fixed' then coalesce(new.fixed_at, now()) else null end;
  return new;
end $$;
drop trigger if exists stamp_issue_fixed on public.site_issues;
create trigger stamp_issue_fixed before insert or update on public.site_issues
  for each row execute function public.stamp_issue_fixed();

select public._policy('site_issues','issues_select','select',
  'public.can_project(''site'', project_id) or public.can_project(''projects'', project_id)');
select public._policy('site_issues','issues_insert','insert', null,
  'reported_by = auth.uid() and (public.can_project(''site'', project_id, true) or public.can_project(''projects'', project_id, true))');
select public._policy('site_issues','issues_update','update',
  'public.can_project(''site'', project_id, true) or public.can_project(''projects'', project_id, true)',
  'public.can_project(''site'', project_id, true) or public.can_project(''projects'', project_id, true)');
select public._policy('site_issues','issues_delete','delete','public.is_management()');
grant select, insert, update, delete on public.site_issues to authenticated;

-- ---------------------------------------------------------------- BOQ sections
alter table public.boq_items add column if not exists section text not null default 'General';
alter table public.boq_items alter column stage_id drop not null;

-- ---------------------------------------------------------------- variations
alter table public.change_requests add column if not exists is_variation boolean not null default false;
alter table public.change_requests add column if not exists variation_no text unique;
alter table public.change_requests add column if not exists kind text;
alter table public.change_requests add column if not exists submitted_at timestamptz;
do $$ begin
  alter table public.change_requests add constraint change_requests_kind_check check (kind is null or kind in ('added','changed','omitted'));
exception when duplicate_object then null; end $$;

create or replace function public.stamp_variation_no()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.is_variation and new.variation_no is null then new.variation_no := public.next_doc_no('VAR'); end if;
  return new;
end $$;
drop trigger if exists stamp_variation_no on public.change_requests;
create trigger stamp_variation_no before insert on public.change_requests
  for each row execute function public.stamp_variation_no();

create table if not exists public.variation_items (
  id                uuid primary key default gen_random_uuid(),
  change_request_id uuid not null references public.change_requests(id) on delete cascade,
  section           text not null default 'General',
  description       text not null check (length(trim(description)) > 0),
  unit              text not null,
  quantity          numeric(14,3) not null,               -- negative = omitted work
  unit_price        numeric(12,2) not null check (unit_price >= 0),
  amount            numeric(14,2) generated always as (round(quantity * unit_price, 2)) stored,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists variation_items_cr_idx on public.variation_items (change_request_id);
select public._std_triggers('variation_items');
alter table public.variation_items enable row level security;

-- cost_impact = sum of the lines.
create or replace function public.sync_variation_cost()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_cr uuid := coalesce(new.change_request_id, old.change_request_id);
begin
  update public.change_requests
     set cost_impact = (select coalesce(sum(amount), 0) from public.variation_items where change_request_id = v_cr)
   where id = v_cr;
  return null;
end $$;
drop trigger if exists sync_variation_cost on public.variation_items;
create trigger sync_variation_cost after insert or update or delete on public.variation_items
  for each row execute function public.sync_variation_cost();

-- Change requests: BOQ people and project managers; clients follow their own. No longer via 'design' (architects see no money).
select public._policy('change_requests','cr_select','select',
  'public.can_project(''boq'', project_id) or public.can_project(''projects'', project_id) or public.is_project_client(project_id)');
select public._policy('change_requests','cr_insert','insert', null,
  'requested_by = auth.uid() and (public.can_project(''boq'', project_id, true)
   or public.can_project(''projects'', project_id, true) or (public.is_project_client(project_id) and not is_variation))');
select public._policy('change_requests','cr_update','update',
  'public.can_project(''boq'', project_id, true) and (not is_variation or status = ''open'')',
  'public.can_project(''boq'', project_id, true)');

select public._policy('variation_items','vi_select','select',
  'exists (select 1 from public.change_requests c where c.id = change_request_id
           and (public.can_project(''boq'', c.project_id) or public.can_project(''projects'', c.project_id)))');
select public._policy('variation_items','vi_write','all',
  'exists (select 1 from public.change_requests c where c.id = change_request_id and c.status = ''open''
           and public.can_project(''boq'', c.project_id, true))',
  'exists (select 1 from public.change_requests c where c.id = change_request_id and c.status = ''open''
           and public.can_project(''boq'', c.project_id, true))');
grant select, insert, update, delete on public.variation_items to authenticated;

-- One owner step; the general manager may decide it within manager_approval_limit (manager_may_decide).
insert into public.approval_rules (approval_type, step_order, role_code, only_above_threshold) values
  ('variation', 1, 'owner', false)
on conflict (approval_type, step_order) do nothing;

create or replace function public._approval_entity_ok(p_type public.approval_type, p_table text) returns boolean
language sql immutable as $$
  select p_table = any(case p_type
    when 'material_request' then array['material_requests']
    when 'design'           then array['drawings']
    when 'boq'              then array['boq']
    when 'stage_completion' then array['stages']
    when 'change_request'   then array['change_requests']
    when 'variation'        then array['change_requests']
    when 'payment'          then array['supplier_payments','payments']
    when 'purchase'         then array['purchase_orders']
    when 'leave'            then array['leave_requests']
    when 'expense'          then array['expenses']
    when 'stock_adjustment' then array['stock_movements']
    when 'payroll'          then array['payroll_runs'] end);
$$;

-- The QS (or management) sends an open variation with lines to the Approvals Center.
create or replace function public.submit_variation(p_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare c public.change_requests; v_group uuid;
begin
  select * into c from public.change_requests where id = p_id for update;
  if not found or not c.is_variation then raise exception 'Variation not found'; end if;
  if public.can_project('boq', c.project_id, true) is not true then raise exception 'You cannot submit variations on this project'; end if;
  if c.status <> 'open' then raise exception 'This variation was already sent'; end if;
  if not exists (select 1 from public.variation_items where change_request_id = p_id) then raise exception 'Add at least one line'; end if;
  update public.change_requests set status = 'priced', submitted_at = now() where id = p_id;
  v_group := public.request_approval('variation', 'change_requests', p_id,
    'Variation ' || c.variation_no || ': ' || coalesce(nullif(c.title, ''), left(c.description, 60)),
    null, null, '/engineering/variations');
  return v_group;
end $$;
revoke all on function public.submit_variation(uuid) from public, anon;
grant execute on function public.submit_variation(uuid) to authenticated;

-- ---------------------------------------------------------------- BOQ vs actual
-- Planned (current BOQ, not superseded) vs materials actually sent to the site and the project's costs.
create or replace function public.boq_vs_actual(p_project uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  if public.can_project('boq', p_project) is not true then raise exception 'You cannot see this project''s BOQ'; end if;
  with planned as (
    select b.inventory_item_id, min(b.section) as section, string_agg(distinct b.description, ' / ') as description,
           min(b.unit) as unit, sum(b.quantity) as qty, sum(b.amount) as cost
    from public.boq_items b
    where b.project_id = p_project and b.status <> 'superseded'
      and b.boq_version = (select max(boq_version) from public.boq_items x where x.project_id = p_project and x.status <> 'superseded')
    group by b.inventory_item_id, case when b.inventory_item_id is null then b.id end
  ), moved as (
    select m.item_id,
           sum(case when m.direction = 'out' and m.project_id = p_project then m.quantity
                    when m.direction = 'in' and m.project_id = p_project then -m.quantity
                    when m.direction = 'transfer' and m.project_id = p_project then m.quantity
                    when m.direction = 'transfer' and m.from_project_id = p_project then -m.quantity
                    else 0 end) as qty,
           sum(case when m.direction = 'out' and m.project_id = p_project then m.quantity
                    when m.direction = 'in' and m.project_id = p_project then -m.quantity
                    when m.direction = 'transfer' and m.project_id = p_project then m.quantity
                    when m.direction = 'transfer' and m.from_project_id = p_project then -m.quantity
                    else 0 end * coalesce(m.unit_cost, 0)) as cost
    from public.stock_movements m
    where m.status = 'applied' and m.direction in ('out','in','transfer')
      and (m.project_id = p_project or m.from_project_id = p_project)
    group by m.item_id
  ), lines as (
    select coalesce(p.section, 'Not in BOQ') as section,
           coalesce(p.description, i.name) as description,
           coalesce(p.unit, i.unit) as unit, p.inventory_item_id is not null or m.item_id is not null as is_material,
           coalesce(p.qty, 0) as planned_qty, coalesce(p.cost, 0) as planned_cost,
           coalesce(m.qty, 0) as actual_qty, round(coalesce(m.cost, 0), 2) as actual_cost
    from planned p
    full join moved m on m.item_id = p.inventory_item_id
    left join public.inventory_items i on i.id = coalesce(p.inventory_item_id, m.item_id)
    where p.qty is not null or coalesce(m.qty, 0) <> 0
  )
  select jsonb_build_object(
    'lines', coalesce((select jsonb_agg(to_jsonb(l) order by l.section, l.description) from lines l), '[]'::jsonb),
    'budget', (select budget from public.projects where id = p_project),
    'boq_total', (select coalesce(sum(planned_cost), 0) from lines),
    'variations_total', (select coalesce(sum(cost_impact), 0) from public.change_requests
                          where project_id = p_project and is_variation and status in ('approved','applied')),
    'materials_sent', (select coalesce(sum(actual_cost), 0) from lines),
    'actual_cost', (select coalesce(sum(l.debit - l.credit), 0) from public.journal_lines l
                      join public.chart_of_accounts a on a.id = l.account_id and a.type = 'expense'
                      join public.journal_entries e on e.id = l.entry_id and e.status = 'posted'
                     where l.project_id = p_project))
  into v;
  return v;
end $$;
revoke all on function public.boq_vs_actual(uuid) from public, anon;
grant execute on function public.boq_vs_actual(uuid) to authenticated;

-- ---------------------------------------------------------------- drawings (documents with category 'drawing')
alter table public.documents add column if not exists drawing_status text;
alter table public.documents add column if not exists discipline text;
do $$ begin
  alter table public.documents add constraint documents_drawing_status_check
    check (drawing_status is null or drawing_status in ('draft','for_review','approved'));
exception when duplicate_object then null; end $$;
update public.documents d set drawing_status = 'approved'
 where d.category = 'drawing' and d.drawing_status is null;

create or replace function public.guard_drawing()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_mgmt boolean := auth.uid() is null or public.is_management()
                          or coalesce(current_setting('app.drawing_reset', true), 'off') = 'on';
begin
  if tg_op = 'INSERT' then
    if new.category = 'drawing' then
      if new.drawing_status is null or (new.drawing_status = 'approved' and not v_mgmt) then
        new.drawing_status := case when v_mgmt then 'approved' else 'draft' end;
      end if;
    else
      new.drawing_status := null;
    end if;
    return new;
  end if;
  if (new.category = 'drawing') <> (old.category = 'drawing') and not v_mgmt then
    raise exception 'Only the owner or general manager can change whether a document is a drawing';
  end if;
  if new.category <> 'drawing' then new.drawing_status := null; return new; end if;
  if new.drawing_status is distinct from old.drawing_status then
    if new.drawing_status is null then new.drawing_status := 'draft'; end if;
    if (new.drawing_status = 'approved' or old.drawing_status = 'approved') and not v_mgmt then
      raise exception 'Only the owner or general manager can approve a drawing or take back an approval';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists guard_drawing on public.documents;
create trigger guard_drawing before insert or update on public.documents
  for each row execute function public.guard_drawing();

-- A drawing that is not approved is never shared with the client.
create or replace function public.unshare_unapproved_drawing()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.category = 'drawing' and new.drawing_status is distinct from 'approved' then
    delete from public.document_access x using public.roles r
     where x.document_id = new.id and r.id = x.role_id and not r.is_staff;
  end if;
  return null;
end $$;
drop trigger if exists unshare_unapproved_drawing on public.documents;
create trigger unshare_unapproved_drawing after update of drawing_status, category on public.documents
  for each row execute function public.unshare_unapproved_drawing();

create or replace function public.guard_drawing_share()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.documents d where d.id = new.document_id and d.category = 'drawing'
               and d.drawing_status is distinct from 'approved')
     and (new.user_id is not null or exists (select 1 from public.roles r where r.id = new.role_id and not r.is_staff)) then
    raise exception 'Only approved drawings can be shared with the client';
  end if;
  return new;
end $$;
drop trigger if exists guard_drawing_share on public.document_access;
create trigger guard_drawing_share before insert or update on public.document_access
  for each row execute function public.guard_drawing_share();

-- A new version uploaded by anyone but management goes back to draft (and is unshared).
create or replace function public.drawing_new_version()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.version_no > 1 and auth.uid() is not null and not public.is_management() then
    perform set_config('app.drawing_reset', 'on', true);
    update public.documents set drawing_status = 'draft'
     where id = new.document_id and category = 'drawing' and drawing_status <> 'draft';
    perform set_config('app.drawing_reset', 'off', true);
  end if;
  return null;
end $$;
drop trigger if exists drawing_new_version on public.document_versions;
create trigger drawing_new_version after insert on public.document_versions
  for each row execute function public.drawing_new_version();

-- Document access: drawings for 'design' on all their projects; money documents (receipts, expenses,
-- invoices, contracts) only for people who see the project's money.
create or replace function public.can_see_document(p_doc uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.documents d
    where d.id = p_doc and case
      when d.employee_id is not null then
        public.can_all('hr', true) or d.employee_id = public.my_employee_id()
      else (
         public.can_all('documents')
      or d.created_by = auth.uid()
      or (d.category in ('receipt','expense') and public.can_all('finance'))
      or (d.project_id is not null and public.can_project('documents', d.project_id)
          and (d.category not in ('receipt','expense','invoice','contract') or public.can_project('projects', d.project_id)))
      or (d.category = 'drawing' and d.project_id is not null and public.can_project('design', d.project_id))
      or exists (select 1 from public.document_access x where x.document_id = d.id and x.user_id = auth.uid())
      or exists (select 1 from public.document_access x join public.roles r on r.id = x.role_id
                 where x.document_id = d.id and public.has_role(r.code)
                   and (r.is_staff
                        or (d.project_id is not null and public.is_project_client(d.project_id))
                        or (d.client_id is not null and d.client_id in (select public.my_client_ids()))))
      ) end);
$$;

create or replace function public.can_edit_document(p_doc uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.documents d
    where d.id = p_doc and case
      when d.employee_id is not null then public.can_all('hr', true)
      else (
         public.can_all('documents', true)
      or (d.created_by = auth.uid() and public.is_staff())
      or (d.project_id is not null and public.can_project('documents', d.project_id, true)
          and (d.category not in ('receipt','expense','invoice','contract') or public.can_project('projects', d.project_id)))
      or (d.category = 'drawing' and d.project_id is not null and public.can_project('design', d.project_id, true))
      or exists (select 1 from public.document_access x where x.document_id = d.id and x.can_edit
                 and (x.user_id = auth.uid()
                      or exists (select 1 from public.roles r where r.id = x.role_id and r.is_staff and public.has_role(r.code))))
      ) end);
$$;

select public._policy('documents','doc_insert','insert', null,
  'created_by = auth.uid() and case
     when employee_id is not null then public.can_all(''hr'', true)
     else (public.can(''documents'', true) and (project_id is null or public.can_project(''documents'', project_id, true)))
          or (public.can_all(''finance'', true) and category in (''receipt'',''expense''))
          or (category = ''drawing'' and project_id is not null and public.can_project(''design'', project_id, true)) end');

-- Comments on drawings: management and design people (staff only; clients never see them).
create table if not exists public.drawing_comments (
  id          uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents(id) on delete cascade,
  version_no  int,
  author_id   uuid not null references public.profiles(id),
  body        text not null check (length(trim(body)) > 0),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists drawing_comments_doc_idx on public.drawing_comments (document_id, created_at);
select public._std_triggers('drawing_comments');
alter table public.drawing_comments enable row level security;

select public._policy('drawing_comments','dc_select','select',
  'public.is_staff() and public.can_see_document(document_id)');
select public._policy('drawing_comments','dc_insert','insert', null,
  'author_id = auth.uid() and public.is_staff() and exists (select 1 from public.documents d where d.id = document_id
     and d.category = ''drawing'' and (public.is_management() or public.can_project(''design'', d.project_id, true)))');
select public._policy('drawing_comments','dc_delete','delete','public.is_management() or author_id = auth.uid()');
grant select, insert, delete on public.drawing_comments to authenticated;

-- Notify the architect(s) of a project's drawing when management comments.
create or replace function public.notify_drawing_comment()
returns trigger language plpgsql security definer set search_path = public as $$
declare d public.documents;
begin
  select * into d from public.documents where id = new.document_id;
  if d.created_by is distinct from new.author_id then
    perform public.notify(d.created_by, 'New comment on drawing: ' || d.title, left(new.body, 140),
      '/engineering/drawings', 'info', 'documents', d.id);
  end if;
  return null;
end $$;
drop trigger if exists notify_drawing_comment on public.drawing_comments;
create trigger notify_drawing_comment after insert on public.drawing_comments
  for each row execute function public.notify_drawing_comment();

revoke all on function public.guard_client_visibility() from public, anon, authenticated;
revoke all on function public.guard_drawing() from public, anon, authenticated;
revoke all on function public.unshare_unapproved_drawing() from public, anon, authenticated;
revoke all on function public.guard_drawing_share() from public, anon, authenticated;
revoke all on function public.drawing_new_version() from public, anon, authenticated;
revoke all on function public.notify_drawing_comment() from public, anon, authenticated;
revoke all on function public.sync_variation_cost() from public, anon, authenticated;
