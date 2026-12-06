-- ============================================================================
-- Hangool ERP · 1400 · Approvals, finance, stage gates and roles. Safe to re-run.
--   1. A fully approved stage completion notifies Finance (and the accountant) that the milestone is due.
--      The invoice is made by create_milestone_invoice(): amount, project and client come from the stage.
--      One notification per person per stage, one active milestone invoice per stage.
--   2. Completion gate: a stage needs BOQ items, materials issued / delivered to it and a site log before it
--      can be sent for completion. Only the owner can override, with a reason written to the audit log.
--   3. BOQ: once approved it is locked (changes go through variations); a project cannot become Active
--      before its BOQ is approved.
--   4. Only the owner adds or deletes stages.
--   5. Roles without a portal ("coming soon") cannot be granted.
--   6. Step 1 of a stage completion: project manager OR site engineer assigned to the project (or the general
--      manager). The requester's own step is never skipped for them; the final owner step stays with the owner.
-- ============================================================================

-- ---------------------------------------------------------------- owner-only final steps
-- The general manager may still decide owner steps within manager_approval_limit — but never payroll,
-- stage completions, BOQs or variations: those stay with the owner.
create or replace function public.manager_may_decide(p_step uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.approvals a join public.roles r on r.id = a.required_role_id
    where a.id = p_step and r.code = 'owner'
      and a.approval_type not in ('payroll', 'stage_completion', 'boq', 'variation')
      and public.setting_num('manager_approval_limit', 0) > 0
      and coalesce(a.amount, 0) <= public.setting_num('manager_approval_limit', 0));
$$;

-- ---------------------------------------------------------------- step 1: project manager or site engineer
-- gm_may_cover(step) is true for the project-manager step of a stage completion. The general manager and
-- the project's site engineers may decide that step too (site engineers only on projects they are assigned to).
create or replace function public.approval_step_candidates(p_step uuid) returns setof uuid
language sql stable security definer set search_path = public as $$
  with s as (
    select a.*, r.code as role_code, public._entity_project(a.entity_table, a.entity_id) as project_id
    from public.approvals a join public.roles r on r.id = a.required_role_id where a.id = p_step)
  select distinct ur.user_id
  from s
  join public.user_roles ur on ur.revoked_at is null
   and (ur.role_id = s.required_role_id
        or (ur.role_id = (select id from public.roles where code = 'general_manager') and (public.manager_may_decide(s.id) or public.gm_may_cover(s.id)))
        or (ur.role_id = (select id from public.roles where code = 'site_engineer') and public.gm_may_cover(s.id)))
  join public.profiles p on p.id = ur.user_id and p.is_active
  where ur.user_id <> s.requested_by
    and (not public._is_project_role(s.role_code) or s.project_id is null
         or ur.role_id = (select id from public.roles where code = 'general_manager')
         or exists (select 1 from public.projects pr where pr.id = s.project_id and pr.manager_id = ur.user_id)
         or exists (select 1 from public.project_members m where m.project_id = s.project_id and m.user_id = ur.user_id))
  union
  -- the general manager decides leave for his own team
  select m.user_id
  from s
  join public.leave_requests l on s.entity_table = 'leave_requests' and l.id = s.entity_id
  join public.employees e on e.id = l.employee_id
  join public.employees m on m.id = e.manager_id
  where m.user_id is not null and m.user_id <> s.requested_by
    and public.user_has_role(m.user_id, 'general_manager');
$$;
revoke all on function public.approval_step_candidates(uuid) from public, anon, authenticated;

create or replace function public.decide_approval(p_approval uuid, p_approve boolean, p_comment text default null)
returns public.approvals language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  s public.approvals; v_role text; v_next uuid;
begin
  select * into s from public.approvals where id = p_approval for update;
  if not found then raise exception 'Approval not found'; end if;
  if s.status <> 'pending' then raise exception 'This step was already decided'; end if;
  if public.current_approval_step(s.request_group) is distinct from s.id then
    raise exception 'An earlier step must be decided first';
  end if;
  if s.requested_by = v_user then raise exception 'You cannot approve your own request'; end if;
  select code into v_role from public.roles where id = s.required_role_id;
  if s.approval_type = 'payroll' and public.has_role('owner') is not true then
    raise exception 'Only the owner can approve payroll';
  end if;
  if not public.has_role(v_role)
     and not (public.has_role('general_manager') and (public.manager_may_decide(s.id) or public.gm_may_cover(s.id)))
     and not (public.has_role('site_engineer') and public.gm_may_cover(s.id))
     and not public.team_manager_may_decide(s.id) then
    raise exception 'This step needs the % role', v_role;
  end if;
  if not exists (select 1 from public.approval_step_candidates(s.id) c where c = v_user) then
    raise exception 'Only the % assigned to this project can decide this step',
      case when public.gm_may_cover(s.id) then 'project manager or site engineer' else replace(v_role, '_', ' ') end;
  end if;
  if exists (select 1 from public.approvals where request_group = s.request_group
             and approver_id = v_user and status = 'approved') then
    raise exception 'You already approved an earlier step of this request; another person must approve this one';
  end if;
  if not p_approve and coalesce(trim(p_comment), '') = '' then
    raise exception 'Please give a reason for rejecting';
  end if;

  update public.approvals
     set status = case when p_approve then 'approved' else 'rejected' end::public.approval_status,
         approver_id = v_user, comment = nullif(trim(p_comment), ''), decided_at = now()
   where id = s.id returning * into s;

  if not p_approve then
    update public.approvals set status = 'cancelled', decided_at = now()
     where request_group = s.request_group and status = 'pending';
    perform public._apply_approval_outcome(s.request_group, false);
    perform public.notify(s.requested_by, 'Rejected: ' || s.title, s.comment,
      '/owner/approvals?id=' || s.request_group, 'approval', 'approvals', s.request_group);
  else
    v_next := public.current_approval_step(s.request_group);
    if v_next is null then
      perform public._apply_approval_outcome(s.request_group, true);
      perform public.notify(s.requested_by, 'Approved: ' || s.title, s.comment,
        '/owner/approvals?id=' || s.request_group, 'approval', 'approvals', s.request_group);
    else
      perform public._notify_step(v_next);
    end if;
  end if;
  return s;
end $$;
revoke all on function public.decide_approval(uuid, boolean, text) from public, anon;
grant execute on function public.decide_approval(uuid, boolean, text) to authenticated;

-- ---------------------------------------------------------------- completion gate
-- What a stage still lacks before it can be sent for completion: 'boq', 'materials', 'site_log'.
create or replace function public._stage_gaps(p_stage uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select array_remove(array[
    case when not exists (select 1 from public.boq_items b where b.stage_id = p_stage and b.status <> 'superseded')
         then 'boq' end,
    case when not exists (select 1 from public.stock_movements m where m.stage_id = p_stage
                          and m.direction in ('out', 'transfer') and m.status = 'applied')
          and not exists (select 1 from public.material_requests r where r.stage_id = p_stage
                          and r.status in ('delivered', 'issued'))
         then 'materials' end,
    case when not exists (select 1 from public.daily_reports d where d.stage_id = p_stage)
         then 'site_log' end
  ], null);
$$;
revoke all on function public._stage_gaps(uuid) from public, anon, authenticated;

create or replace function public._stage_gap_text(p_gaps text[]) returns text
language sql immutable as $$
  select string_agg(case g when 'boq' then 'BOQ items'
                           when 'materials' then 'materials issued or sent to the stage'
                           when 'site_log' then 'at least one site log' else g end, ', ')
  from unnest(p_gaps) g;
$$;

-- For the screens: anyone who can see the stage may ask what it is missing.
create or replace function public.stage_completion_gaps(p_stage uuid) returns text[]
language plpgsql stable security definer set search_path = public as $$
declare v_project uuid;
begin
  select project_id into v_project from public.stages where id = p_stage;
  if v_project is null then raise exception 'Stage not found'; end if;
  if (public.can_project('projects', v_project) or public.can_engineering(v_project)) is not true then
    raise exception 'You cannot see this stage';
  end if;
  return public._stage_gaps(p_stage);
end $$;
revoke all on function public.stage_completion_gaps(uuid) from public, anon;
grant execute on function public.stage_completion_gaps(uuid) to authenticated;

-- Start an approval. Returns the request group id.
-- A step whose role the requester holds is skipped (nobody approves their own request) — except step 1
-- of a stage completion, which then waits for another project manager / site engineer or the general manager.
-- Steps marked only_above_threshold are added only when amount > payment_two_approval_threshold.
-- A stage completion is refused while the stage misses BOQ items, materials or a site log, unless the
-- owner overrides it through request_stage_completion().
create or replace function public.request_approval(
  p_type public.approval_type, p_entity_table text, p_entity_id uuid, p_title text,
  p_amount numeric default null, p_ref_version int default null, p_link text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_group uuid := gen_random_uuid();
  v_threshold numeric := public.setting_num('payment_two_approval_threshold', 5000);
  r record; v_step int := 0; v_pending int := 0; v_fallback text; v_gaps text[];
begin
  if v_user is null then raise exception 'Not signed in'; end if;
  if not public.is_staff() and not exists (select public.my_client_ids()) then
    raise exception 'Not allowed to request approvals';
  end if;
  if not public._approval_entity_ok(p_type, p_entity_table) then
    raise exception 'A % approval cannot point at %', p_type, p_entity_table;
  end if;
  if not public._entity_exists(p_entity_table, p_entity_id) then
    raise exception 'The record to approve does not exist';
  end if;
  if exists (select 1 from public.approvals where entity_table = p_entity_table and entity_id = p_entity_id
             and coalesce(ref_version, -1) = coalesce(p_ref_version, -1) and status = 'pending') then
    raise exception 'This item is already waiting for approval';
  end if;
  if p_type = 'stage_completion' then
    if exists (select 1 from public.stages where id = p_entity_id and status = 'verified') then
      raise exception 'This stage is already verified';
    end if;
    v_gaps := public._stage_gaps(p_entity_id);
    if cardinality(v_gaps) > 0
       and coalesce(current_setting('app.stage_gate_override', true), '') <> p_entity_id::text then
      raise exception 'This stage cannot be sent for completion yet. Missing: %', public._stage_gap_text(v_gaps);
    end if;
  end if;
  if p_entity_table = 'boq' then
    p_amount := (select sum(amount) from public.boq_items where project_id = p_entity_id and boq_version = p_ref_version);
  else
    p_amount := coalesce(public._entity_amount(p_entity_table, p_entity_id), p_amount);
  end if;

  for r in select ar.*, ro.id as role_id from public.approval_rules ar
           join public.roles ro on ro.code = ar.role_code
           where ar.approval_type = p_type order by ar.step_order loop
    if r.only_above_threshold and coalesce(p_amount, 0) <= v_threshold then continue; end if;
    v_step := v_step + 1;
    if public.user_has_role(v_user, r.role_code)
       and not (p_type = 'stage_completion' and r.role_code = 'project_manager') then
      insert into public.approvals (request_group, approval_type, entity_table, entity_id, ref_version, title, link,
                                    step_order, required_role_id, requested_by, status, amount, comment, decided_at)
      values (v_group, p_type, p_entity_table, p_entity_id, p_ref_version, p_title, p_link,
              v_step, r.role_id, v_user, 'skipped', p_amount, 'Skipped: requester holds this role', now());
    else
      insert into public.approvals (request_group, approval_type, entity_table, entity_id, ref_version, title, link,
                                    step_order, required_role_id, requested_by, amount)
      values (v_group, p_type, p_entity_table, p_entity_id, p_ref_version, p_title, p_link,
              v_step, r.role_id, v_user, p_amount);
      v_pending := v_pending + 1;
    end if;
  end loop;

  -- Every step was skipped (or no rule exists): send it to someone else at the top.
  if v_pending = 0 then
    v_fallback := case when not public.user_has_role(v_user, 'owner') then 'owner'
                       when not public.user_has_role(v_user, 'general_manager') then 'general_manager' end;
    if v_fallback is null then
      raise exception 'There is no other approver for this request';
    end if;
    insert into public.approvals (request_group, approval_type, entity_table, entity_id, ref_version, title, link,
                                  step_order, required_role_id, requested_by, amount)
    values (v_group, p_type, p_entity_table, p_entity_id, p_ref_version, p_title, p_link,
            v_step + 1, (select id from public.roles where code = v_fallback), v_user, p_amount);
  end if;

  perform public._notify_step(public.current_approval_step(v_group));
  return v_group;
end $$;
revoke all on function public.request_approval(public.approval_type, text, uuid, text, numeric, int, text) from public, anon;
grant execute on function public.request_approval(public.approval_type, text, uuid, text, numeric, int, text) to authenticated;

-- Send a stage for completion. If something is missing, only the owner may override, and only with a
-- written reason; the override (who, when, what was missing, why) is written to the audit log.
create or replace function public.request_stage_completion(p_stage uuid, p_override_reason text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare s public.stages; v_project text; v_gaps text[]; v_group uuid; v_reason text := nullif(trim(p_override_reason), '');
begin
  select * into s from public.stages where id = p_stage;
  if not found then raise exception 'Stage not found'; end if;
  if (public.can_project('projects', s.project_id) or public.can_engineering(s.project_id)) is not true then
    raise exception 'You cannot send this stage for completion';
  end if;
  select name into v_project from public.projects where id = s.project_id;
  v_gaps := public._stage_gaps(p_stage);
  if cardinality(v_gaps) > 0 then
    if v_reason is null then
      raise exception 'This stage cannot be sent for completion yet. Missing: %', public._stage_gap_text(v_gaps);
    end if;
    if public.is_owner() is not true then
      raise exception 'Only the owner can override the completion check';
    end if;
    perform set_config('app.stage_gate_override', p_stage::text, true);
  end if;
  begin
    v_group := public.request_approval('stage_completion', 'stages', p_stage,
      s.name || ' complete — ' || v_project, null, null, '/owner/projects/' || s.project_id);
  exception when others then
    perform set_config('app.stage_gate_override', '', true);
    raise;
  end;
  perform set_config('app.stage_gate_override', '', true);
  if cardinality(v_gaps) > 0 then
    insert into public.audit_log (actor_id, action, table_name, record_id, old_values, new_values)
    values (auth.uid(), 'update', 'stages', p_stage::text,
            jsonb_build_object('event', 'completion_gate_override', 'missing', to_jsonb(v_gaps)),
            jsonb_build_object('event', 'completion_gate_override', 'reason', v_reason,
                               'request_group', v_group, 'at', now()));
  end if;
  return v_group;
end $$;
revoke all on function public.request_stage_completion(uuid, text) from public, anon;
grant execute on function public.request_stage_completion(uuid, text) to authenticated;

-- ---------------------------------------------------------------- milestone due -> Finance
-- One notification per person per stage, whatever happens later.
create unique index if not exists notifications_milestone_due_uq
  on public.notifications (user_id, entity_id) where type = 'milestone_due';

create or replace function public._notify_milestone_due(p_stage uuid)
returns void language plpgsql security definer set search_path = public as $$
declare s public.stages; v_project text;
begin
  select * into s from public.stages where id = p_stage;
  if not found or s.milestone_amount <= 0 then return; end if;
  select name into v_project from public.projects where id = s.project_id;
  insert into public.notifications (user_id, type, title, body, link, entity_table, entity_id)
  select distinct ur.user_id, 'milestone_due',
         'Milestone due: ' || s.name || ' — ' || v_project,
         'The stage is approved. Create the milestone invoice (' || to_char(s.milestone_amount, 'FM999,999,999,990.00') || ').',
         '/finance/invoices?milestone=' || s.id, 'stages', s.id
  from public.user_roles ur join public.roles r on r.id = ur.role_id
  join public.profiles p on p.id = ur.user_id and p.is_active
  where ur.revoked_at is null and r.code in ('finance', 'accountant')
  on conflict (user_id, entity_id) where type = 'milestone_due' do nothing;
end $$;
revoke all on function public._notify_milestone_due(uuid) from public, anon, authenticated;

-- Apply the final result of a request to the record it is about.
create or replace function public._apply_approval_outcome(p_group uuid, p_approved boolean)
returns void language plpgsql security definer set search_path = public as $$
declare a public.approvals; v_user uuid;
begin
  select * into a from public.approvals where request_group = p_group order by step_order limit 1;
  perform set_config('app.approval_engine', 'on', true);
  case a.entity_table
    when 'leave_requests' then
      update public.leave_requests set status = case when p_approved then 'approved' else 'rejected' end::public.leave_status where id = a.entity_id;
    when 'payroll_runs' then
      if p_approved then
        update public.payroll_runs set status = 'approved', approved_at = now() where id = a.entity_id;
        update public.payroll set status = 'approved' where run_id = a.entity_id;
        for v_user in select distinct ur.user_id from public.user_roles ur join public.roles r on r.id = ur.role_id
                      join public.profiles p on p.id = ur.user_id and p.is_active
                      where ur.revoked_at is null and r.code = 'finance' loop
          perform public.notify(v_user, 'Payroll approved — ready to pay', a.title, '/finance/payroll', 'info', 'payroll_runs', a.entity_id);
        end loop;
      else
        update public.payroll_runs set status = 'rejected',
               rejection_reason = (select comment from public.approvals where request_group = p_group and status = 'rejected' limit 1)
         where id = a.entity_id;
      end if;
    when 'change_requests' then
      update public.change_requests set status = case when p_approved then 'approved' else 'rejected' end::public.change_request_status where id = a.entity_id;
    when 'purchase_orders' then
      update public.purchase_orders set status = case when p_approved then 'approved' else 'rejected' end::public.purchase_order_status where id = a.entity_id;
    when 'supplier_payments' then
      update public.supplier_payments set status = case when p_approved then 'approved' else 'rejected' end::public.supplier_payment_status where id = a.entity_id;
    when 'expenses' then
      update public.expenses set status = case when p_approved then 'approved' else 'rejected' end::public.expense_status where id = a.entity_id;
    when 'material_requests' then
      update public.material_requests set status = case when p_approved then 'pm_approved' else 'rejected' end::public.material_request_status where id = a.entity_id;
    when 'drawings' then
      update public.drawings set status = case when p_approved then 'approved' else 'draft' end::public.drawing_status where id = a.entity_id;
    when 'payments' then
      update public.payments set status = case when p_approved then 'confirmed' else 'cancelled' end::public.payment_status where id = a.entity_id;
    when 'stock_movements' then
      update public.stock_movements set status = case when p_approved then 'applied' else 'rejected' end where id = a.entity_id and status = 'pending';
    when 'stages' then
      if p_approved then
        update public.stages set status = 'verified', progress_pct = 100, completed_at = coalesce(completed_at, current_date) where id = a.entity_id;
        perform public._notify_milestone_due(a.entity_id);
      else
        update public.stages set status = 'in_progress' where id = a.entity_id;
      end if;
    when 'boq' then -- entity_id = project id, ref_version = BOQ version
      if p_approved then
        update public.boq_items set status = 'superseded'
          where project_id = a.entity_id and status = 'approved' and boq_version <> a.ref_version;
        update public.boq_items set status = 'approved'
          where project_id = a.entity_id and boq_version = a.ref_version;
        update public.stages s set budget_amount = coalesce((select sum(b.amount) from public.boq_items b
          where b.stage_id = s.id and b.status = 'approved'), 0)
          where s.project_id = a.entity_id;
      else
        update public.boq_items set status = 'draft' where project_id = a.entity_id and boq_version = a.ref_version;
      end if;
    else null;
  end case;
  perform set_config('app.approval_engine', 'off', true);
end $$;

-- ---------------------------------------------------------------- milestone invoices
-- One active milestone invoice per stage.
create unique index if not exists invoices_one_milestone_per_stage
  on public.invoices (stage_id) where invoice_type = 'milestone' and stage_id is not null and status <> 'cancelled';

-- Nobody types a milestone amount: a milestone invoice linked to a stage always carries the stage's
-- milestone amount, its project and client.
create or replace function public.guard_milestone_invoice() returns trigger
language plpgsql security definer set search_path = public as $$
declare s public.stages;
begin
  if new.invoice_type <> 'milestone' or new.stage_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.amount is not distinct from old.amount and new.stage_id is not distinct from old.stage_id
     and new.invoice_type is not distinct from old.invoice_type then return new; end if;
  select * into s from public.stages where id = new.stage_id;
  if not found then raise exception 'Stage not found'; end if;
  if s.project_id <> new.project_id then raise exception 'The stage does not belong to this project'; end if;
  if s.milestone_amount <= 0 then raise exception 'This stage has no milestone amount'; end if;
  new.amount := s.milestone_amount;
  return new;
end $$;
drop trigger if exists guard_milestone_invoice on public.invoices;
create trigger guard_milestone_invoice before insert or update on public.invoices
  for each row execute function public.guard_milestone_invoice();

-- The invoice button on the "Milestone due" notification. Returns the existing invoice if there is one,
-- so pressing it twice never makes two invoices.
create or replace function public.create_milestone_invoice(
  p_stage uuid, p_due_date date default null, p_description text default null, p_issue boolean default false)
returns public.invoices language plpgsql security definer set search_path = public as $$
declare s public.stages; pr public.projects; v public.invoices;
begin
  if (public.is_owner() or public.can_all('finance', true)) is not true then
    raise exception 'Only the owner and Finance can create invoices';
  end if;
  select * into s from public.stages where id = p_stage for update;
  if not found then raise exception 'Stage not found'; end if;
  if s.status <> 'verified' then raise exception 'The stage completion is not approved yet'; end if;
  if s.milestone_amount <= 0 then raise exception 'This stage has no milestone amount'; end if;
  select * into v from public.invoices
   where stage_id = p_stage and invoice_type = 'milestone' and status <> 'cancelled' limit 1;
  if found then return v; end if;
  select * into pr from public.projects where id = s.project_id;
  insert into public.invoices (project_id, stage_id, client_id, invoice_type, description, amount, due_date, status, created_by)
  values (s.project_id, s.id, pr.client_id, 'milestone',
          coalesce(nullif(trim(p_description), ''), 'Milestone: ' || s.name),
          s.milestone_amount, p_due_date,
          case when p_issue then 'pending' else 'draft' end::public.invoice_status, auth.uid())
  returning * into v;
  return v;
end $$;
revoke all on function public.create_milestone_invoice(uuid, date, text, boolean) from public, anon;
grant execute on function public.create_milestone_invoice(uuid, date, text, boolean) to authenticated;

-- ---------------------------------------------------------------- BOQ lock
-- Once a project's BOQ is approved, nobody edits its lines directly (the approvals engine still can);
-- later changes are variations (change_requests + variation_items) and the original stays as it is.
create or replace function public._boq_approved(p_project uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.boq_items where project_id = p_project and status = 'approved');
$$;
revoke all on function public._boq_approved(uuid) from public, anon;
grant execute on function public._boq_approved(uuid) to authenticated;

-- Runs with the caller's rights (like guard_stage_amounts): signed-in users are checked, server-side
-- jobs and the seed are not.
create or replace function public.guard_boq_locked() returns trigger
language plpgsql set search_path = public as $$
begin
  if coalesce(current_setting('app.approval_engine', true), 'off') = 'on' then return coalesce(new, old); end if;
  if current_user not in ('authenticated', 'anon') then return coalesce(new, old); end if;
  if public._boq_approved(coalesce(new.project_id, old.project_id))
     or (tg_op = 'UPDATE' and old.project_id <> new.project_id and public._boq_approved(old.project_id)) then
    raise exception 'The BOQ of this project is approved and locked. Use a variation for changes.';
  end if;
  return coalesce(new, old);
end $$;
drop trigger if exists guard_boq_locked on public.boq_items;
create trigger guard_boq_locked before insert or update or delete on public.boq_items
  for each row execute function public.guard_boq_locked();

-- A project becomes Active only after the owner approved its BOQ.
create or replace function public.guard_project_active() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status <> 'active' or (tg_op = 'UPDATE' and old.status = 'active') then return new; end if;
  if coalesce(current_setting('request.jwt.claims', true), '') = '' then return new; end if; -- server jobs / seed
  if not exists (select 1 from public.boq_items where project_id = new.id and status = 'approved') then
    raise exception 'The owner must approve the BOQ before the project can become Active';
  end if;
  return new;
end $$;
drop trigger if exists guard_project_active on public.projects;
create trigger guard_project_active before insert or update of status on public.projects
  for each row execute function public.guard_project_active();

-- ---------------------------------------------------------------- only the owner adds or deletes stages
select public._policy('stages','stages_insert','insert', null, 'public.is_owner()');
select public._policy('stages','stages_delete','delete','public.is_owner()');

-- The default stages of a new project are still made for whoever may create / edit the project.
create or replace function public.create_default_stages(p_project uuid)
returns int language plpgsql security definer set search_path = public as $$
declare v_names jsonb; n int := 0; v text;
begin
  if auth.uid() is not null and (public.is_owner() or public.can_project('projects', p_project, true)) is not true then
    raise exception 'You cannot add stages to this project';
  end if;
  if exists (select 1 from public.stages where project_id = p_project) then return 0; end if;
  select value into v_names from public.settings where key = 'default_stage_names';
  for v in select jsonb_array_elements_text(coalesce(v_names, '["foundation","columns","walls","roof","finishing"]')) loop
    n := n + 1;
    insert into public.stages (project_id, name, seq) values (p_project, v, n);
  end loop;
  return n;
end $$;
revoke all on function public.create_default_stages(uuid) from public, anon;
grant execute on function public.create_default_stages(uuid) to authenticated;

-- ---------------------------------------------------------------- roles without a portal
alter table public.roles add column if not exists has_portal boolean not null default true;
update public.roles set has_portal = (code <> 'employee') where has_portal is distinct from (code <> 'employee');

create or replace function public.admin_set_role(p_user uuid, p_role text, p_on boolean)
returns void language plpgsql security definer set search_path = public as $$
declare v_role uuid; v_portal boolean;
begin
  if not public.is_owner() then raise exception 'Only the owner can change roles'; end if;
  select id, has_portal into v_role, v_portal from public.roles where code = p_role;
  if v_role is null then raise exception 'Unknown role %', p_role; end if;
  if p_on then
    if not v_portal then
      raise exception 'The % role has no portal yet (coming soon)', replace(p_role, '_', ' ');
    end if;
    insert into public.user_roles (user_id, role_id, assigned_by)
    select p_user, v_role, auth.uid()
    where not exists (select 1 from public.user_roles where user_id = p_user and role_id = v_role and revoked_at is null);
  else
    update public.user_roles set revoked_at = now()
     where user_id = p_user and role_id = v_role and revoked_at is null;
  end if;
end $$;
revoke all on function public.admin_set_role(uuid, text, boolean) from public, anon;
grant execute on function public.admin_set_role(uuid, text, boolean) to authenticated;
