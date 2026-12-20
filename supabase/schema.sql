-- ============================================================================
-- Hangool ERP · full schema (generated from supabase/migrations by scripts/db.mjs build).
-- Do not edit by hand. Safe to re-run on the same database.
-- ============================================================================

-- >>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>> 20261127000100_core.sql
-- ============================================================================
-- Hangool ERP · 0100 · Core: roles, profiles, permissions, helpers, settings,
-- notifications, audit log.
-- Every statement is safe to re-run.
-- ============================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- utilities

-- Create an enum type only if it does not exist yet; add any missing values.
create or replace function public._ensure_enum(type_name text, labels text[])
returns void language plpgsql as $$
declare l text;
begin
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = type_name) then
    execute format('create type public.%I as enum (%s)', type_name,
      (select string_agg(quote_literal(x), ', ') from unnest(labels) x));
  else
    foreach l in array labels loop
      execute format('alter type public.%I add value if not exists %L', type_name, l);
    end loop;
  end if;
end $$;

-- (Re)create a policy: drop it if it exists, then create it.
create or replace function public._policy(
  tbl text, pol text, cmd text, using_expr text default null, check_expr text default null)
returns void language plpgsql as $$
begin
  execute format('drop policy if exists %I on public.%I', pol, tbl);
  execute format('create policy %I on public.%I for %s to authenticated %s %s',
    pol, tbl, cmd,
    case when using_expr is not null then 'using (' || using_expr || ')' else '' end,
    case when check_expr is not null then 'with check (' || check_expr || ')' else '' end);
end $$;

create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- ---------------------------------------------------------------- enums

select public._ensure_enum('audit_action', array['create','update','delete','approve','reject','role_change']);
select public._ensure_enum('perm_scope',   array['all','assigned']);

-- ---------------------------------------------------------------- roles

create table if not exists public.roles (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique,
  name        text not null,
  is_staff    boolean not null default true,
  description text,
  permissions jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

insert into public.roles (code, name, is_staff) values
  ('owner','Owner / CEO',true),
  ('general_manager','General Manager',true),
  ('finance','Finance',true),
  ('accountant','Accountant',true),
  ('hr','Human Resources',true),
  ('procurement','Procurement',true),
  ('storekeeper','Storekeeper',true),
  ('project_manager','Project Manager',true),
  ('site_engineer','Site Engineer',true),
  ('site_supervisor','Site Supervisor',true),
  ('qs','Quantity Surveyor',true),
  ('architect','Architect',true),
  ('marketing','Marketing',true),
  ('real_estate_officer','Real Estate Officer',true),
  ('employee','Employee',true),
  ('client','Client',false)
on conflict (code) do update set name = excluded.name, is_staff = excluded.is_staff;

-- Permission matrix: which role may read / write which area, and whether for
-- all records ('all') or only projects the person is assigned to ('assigned').
-- The owner is allowed everything by is_owner() regardless of this table.
create table if not exists public.role_permissions (
  role_code text not null references public.roles(code) on update cascade on delete cascade,
  area      text not null,
  can_write boolean not null default false,
  scope     public.perm_scope not null default 'all',
  primary key (role_code, area)
);

-- Rebuild the default matrix (owner may change it later; re-running restores defaults
-- only for rows that are listed here).
insert into public.role_permissions (role_code, area, can_write, scope)
select r, a, w, s::public.perm_scope from (values
  -- general manager: everything except managing staff/settings
  ('general_manager','projects',true,'all'),('general_manager','design',true,'all'),
  ('general_manager','boq',true,'all'),('general_manager','site',true,'all'),
  ('general_manager','procurement',true,'all'),('general_manager','inventory',true,'all'),
  ('general_manager','finance',true,'all'),('general_manager','accounting',true,'all'),
  ('general_manager','payroll',true,'all'),('general_manager','hr',true,'all'),
  ('general_manager','crm',true,'all'),('general_manager','marketing',true,'all'),
  ('general_manager','real_estate',true,'all'),('general_manager','documents',true,'all'),
  ('general_manager','approvals',true,'all'),('general_manager','reports',false,'all'),
  ('general_manager','staff',false,'all'),('general_manager','audit',false,'all'),
  ('general_manager','settings',false,'all'),
  -- finance
  ('finance','finance',true,'all'),('finance','accounting',true,'all'),('finance','payroll',true,'all'),
  ('finance','projects',false,'all'),('finance','boq',false,'all'),('finance','procurement',false,'all'),
  ('finance','inventory',false,'all'),('finance','real_estate',false,'all'),('finance','crm',false,'all'),
  ('finance','reports',false,'all'),('finance','documents',true,'assigned'),('finance','approvals',false,'all'),
  -- accountant
  ('accountant','finance',true,'all'),('accountant','accounting',true,'all'),('accountant','payroll',false,'all'),
  ('accountant','projects',false,'all'),('accountant','procurement',false,'all'),
  ('accountant','reports',false,'all'),('accountant','documents',true,'assigned'),
  -- hr
  ('hr','hr',true,'all'),('hr','payroll',true,'all'),('hr','site',false,'all'),('hr','projects',false,'all'),
  ('hr','reports',false,'all'),('hr','staff',false,'all'),('hr','documents',true,'assigned'),
  -- procurement
  ('procurement','procurement',true,'all'),('procurement','inventory',false,'all'),
  ('procurement','projects',false,'all'),('procurement','boq',false,'all'),
  ('procurement','reports',false,'all'),('procurement','documents',true,'assigned'),
  -- storekeeper
  ('storekeeper','inventory',true,'all'),('storekeeper','procurement',false,'all'),
  ('storekeeper','projects',false,'all'),('storekeeper','documents',true,'assigned'),
  -- project manager (assigned projects only)
  ('project_manager','projects',true,'assigned'),('project_manager','design',true,'assigned'),
  ('project_manager','boq',true,'assigned'),('project_manager','site',true,'assigned'),
  ('project_manager','procurement',true,'assigned'),('project_manager','inventory',false,'assigned'),
  ('project_manager','finance',false,'assigned'),('project_manager','documents',true,'assigned'),
  ('project_manager','reports',false,'assigned'),
  -- site engineer
  ('site_engineer','projects',false,'assigned'),('site_engineer','site',true,'assigned'),
  ('site_engineer','procurement',true,'assigned'),('site_engineer','inventory',false,'assigned'),
  ('site_engineer','design',false,'assigned'),('site_engineer','boq',false,'assigned'),
  ('site_engineer','documents',true,'assigned'),
  -- site supervisor
  ('site_supervisor','projects',false,'assigned'),('site_supervisor','site',true,'assigned'),
  ('site_supervisor','procurement',true,'assigned'),('site_supervisor','inventory',false,'assigned'),
  ('site_supervisor','documents',true,'assigned'),
  -- quantity surveyor
  ('qs','projects',false,'assigned'),('qs','boq',true,'assigned'),('qs','design',false,'assigned'),
  ('qs','procurement',false,'assigned'),('qs','inventory',false,'assigned'),('qs','documents',true,'assigned'),
  -- architect
  ('architect','projects',false,'assigned'),('architect','design',true,'assigned'),
  ('architect','boq',false,'assigned'),('architect','documents',true,'assigned'),
  -- marketing
  ('marketing','marketing',true,'all'),('marketing','crm',true,'all'),('marketing','real_estate',false,'all'),
  ('marketing','documents',true,'assigned'),
  -- real estate officer
  ('real_estate_officer','real_estate',true,'all'),('real_estate_officer','crm',true,'all'),
  ('real_estate_officer','marketing',false,'all'),('real_estate_officer','documents',true,'assigned')
) v(r, a, w, s)
on conflict (role_code, area) do update set can_write = excluded.can_write, scope = excluded.scope;

-- ---------------------------------------------------------------- profiles

create table if not exists public.profiles (
  id            uuid primary key references auth.users(id) on delete cascade,
  full_name     text not null default '',
  email         text not null,
  phone         text,
  avatar_url    text,
  is_active     boolean not null default true,
  last_login_at timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create unique index if not exists profiles_email_key on public.profiles (lower(email));

-- New auth user -> profile row.
create or replace function public.handle_new_auth_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name, phone)
  values (new.id, coalesce(new.email, ''),
          coalesce(new.raw_user_meta_data->>'full_name', split_part(coalesce(new.email,''), '@', 1)),
          new.raw_user_meta_data->>'phone')
  on conflict (id) do update set email = excluded.email;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_auth_user();

create table if not exists public.user_roles (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  role_id     uuid not null references public.roles(id),
  assigned_by uuid references public.profiles(id),
  assigned_at timestamptz not null default now(),
  revoked_at  timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists user_roles_user_idx on public.user_roles (user_id);
create index if not exists user_roles_role_idx on public.user_roles (role_id);
create unique index if not exists user_roles_active_key on public.user_roles (user_id, role_id) where revoked_at is null;

-- ---------------------------------------------------------------- auth helpers
-- All helpers are SECURITY DEFINER so policies can call them without recursion.

create or replace function public.uid() returns uuid
language sql stable as $$ select auth.uid() $$;

-- 2FA: if the user has a verified TOTP factor, the session must be aal2.
create or replace function public.mfa_ok() returns boolean
language sql stable security definer set search_path = public, auth as $$
  select coalesce(auth.jwt()->>'aal', 'aal1') = 'aal2'
      or not exists (select 1 from auth.mfa_factors f
                     where f.user_id = auth.uid() and f.status = 'verified');
$$;

create or replace function public.has_role(role_code text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.mfa_ok() and exists (
    select 1 from public.user_roles ur
    join public.roles r on r.id = ur.role_id
    join public.profiles p on p.id = ur.user_id
    where ur.user_id = auth.uid() and ur.revoked_at is null
      and p.is_active and r.code = role_code);
$$;

create or replace function public.has_any_role(role_codes text[]) returns boolean
language sql stable security definer set search_path = public as $$
  select public.mfa_ok() and exists (
    select 1 from public.user_roles ur
    join public.roles r on r.id = ur.role_id
    join public.profiles p on p.id = ur.user_id
    where ur.user_id = auth.uid() and ur.revoked_at is null
      and p.is_active and r.code = any(role_codes));
$$;

create or replace function public.is_owner() returns boolean
language sql stable as $$ select public.has_role('owner') $$;

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select public.mfa_ok() and exists (
    select 1 from public.user_roles ur
    join public.roles r on r.id = ur.role_id
    join public.profiles p on p.id = ur.user_id
    where ur.user_id = auth.uid() and ur.revoked_at is null and p.is_active and r.is_staff);
$$;

-- Best scope the current user has for an area ('all', 'assigned' or null).
create or replace function public.perm_scope(p_area text, p_write boolean default false)
returns public.perm_scope
language sql stable security definer set search_path = public as $$
  select case
    when public.is_owner() then 'all'::public.perm_scope
    when not public.mfa_ok() then null
    else (select min(rp.scope) -- enum order: all < assigned
          from public.role_permissions rp
          join public.roles r on r.code = rp.role_code
          join public.user_roles ur on ur.role_id = r.id and ur.revoked_at is null
          join public.profiles p on p.id = ur.user_id and p.is_active
          where ur.user_id = auth.uid() and rp.area = p_area
            and (rp.can_write or not p_write))
  end;
$$;

create or replace function public.can(p_area text, p_write boolean default false) returns boolean
language sql stable as $$ select public.perm_scope(p_area, p_write) is not null $$;

create or replace function public.can_all(p_area text, p_write boolean default false) returns boolean
language sql stable as $$ select public.perm_scope(p_area, p_write) = 'all' $$;

-- Every area the current user can use (for the menu), with write flag.
create or replace function public.my_permissions()
returns table(area text, can_write boolean, scope public.perm_scope)
language sql stable security definer set search_path = public as $$
  select rp.area, bool_or(rp.can_write), min(rp.scope)
  from public.role_permissions rp
  join public.roles r on r.code = rp.role_code
  join public.user_roles ur on ur.role_id = r.id and ur.revoked_at is null
  join public.profiles p on p.id = ur.user_id and p.is_active
  where ur.user_id = auth.uid()
  group by rp.area;
$$;

create or replace function public.my_roles() returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(r.code order by r.code), '{}')
  from public.user_roles ur join public.roles r on r.id = ur.role_id
  where ur.user_id = auth.uid() and ur.revoked_at is null;
$$;

-- ---------------------------------------------------------------- guards

-- Only the owner may change is_active on a profile; nobody may change their own email here.
create or replace function public.guard_profile_update()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_owner() then
    if new.is_active is distinct from old.is_active then
      raise exception 'Only the owner can activate or deactivate staff';
    end if;
    if new.email is distinct from old.email then
      raise exception 'Email is changed through the login account, not the profile';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists guard_profile_update on public.profiles;
create trigger guard_profile_update before update on public.profiles
  for each row execute function public.guard_profile_update();

-- There must always be at least one active owner.
create or replace function public.active_owner_count() returns int
language sql stable security definer set search_path = public as $$
  select count(distinct ur.user_id)::int
  from public.user_roles ur
  join public.roles r on r.id = ur.role_id and r.code = 'owner'
  join public.profiles p on p.id = ur.user_id and p.is_active
  where ur.revoked_at is null;
$$;

create or replace function public.guard_last_owner()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if public.active_owner_count() >= 1 then return null; end if;
  if tg_table_name = 'user_roles' then
    if exists (select 1 from public.roles where id = old.role_id and code = 'owner')
       and old.revoked_at is null then
      raise exception 'You cannot remove or deactivate the last owner';
    end if;
  elsif tg_table_name = 'profiles' then
    if old.is_active and exists (select 1 from public.user_roles ur join public.roles r on r.id = ur.role_id
                                 where ur.user_id = old.id and r.code = 'owner' and ur.revoked_at is null) then
      raise exception 'You cannot remove or deactivate the last owner';
    end if;
  end if;
  return null;
end $$;

drop trigger if exists guard_last_owner on public.user_roles;
create constraint trigger guard_last_owner after update or delete on public.user_roles
  deferrable initially immediate for each row execute function public.guard_last_owner();

drop trigger if exists guard_last_owner_profile on public.profiles;
create constraint trigger guard_last_owner_profile after update of is_active on public.profiles
  deferrable initially immediate for each row execute function public.guard_last_owner();

-- ---------------------------------------------------------------- settings

create table if not exists public.settings (
  key        text primary key,
  value      jsonb not null,
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now()
);

insert into public.settings (key, value) values
  ('company', '{"name":"Hangool Construction","phone":"","email":"","address":"Hargeisa, Somaliland","tax_id":"","logo_url":null}'),
  ('payment_two_approval_threshold', '5000'),
  ('currency', '{"code":"USD","symbol":"$"}'),
  ('default_stage_names', '["foundation","columns","walls","roof","finishing"]'),
  ('require_staff_2fa', 'false')
on conflict (key) do nothing;

create or replace function public.setting_num(p_key text, p_default numeric default 0) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce((select (value #>> '{}')::numeric from public.settings where key = p_key), p_default);
$$;

-- ---------------------------------------------------------------- notifications

create table if not exists public.notifications (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.profiles(id) on delete cascade,
  type         text not null default 'info',
  title        text not null,
  body         text,
  link         text,
  entity_table text,
  entity_id    uuid,
  read_at      timestamptz,
  created_at   timestamptz not null default now()
);
create index if not exists notifications_user_idx on public.notifications (user_id, created_at desc);
create index if not exists notifications_unread_idx on public.notifications (user_id) where read_at is null;

create or replace function public.notify(
  p_user uuid, p_title text, p_body text default null, p_link text default null,
  p_type text default 'info', p_entity_table text default null, p_entity_id uuid default null)
returns void language sql security definer set search_path = public as $$
  insert into public.notifications (user_id, type, title, body, link, entity_table, entity_id)
  values (p_user, p_type, p_title, p_body, p_link, p_entity_table, p_entity_id);
$$;

-- Notify every active holder of a role, optionally skipping one person.
create or replace function public.notify_role(
  p_role text, p_title text, p_body text default null, p_link text default null,
  p_type text default 'info', p_entity_table text default null, p_entity_id uuid default null,
  p_except uuid default null)
returns void language sql security definer set search_path = public as $$
  insert into public.notifications (user_id, type, title, body, link, entity_table, entity_id)
  select distinct ur.user_id, p_type, p_title, p_body, p_link, p_entity_table, p_entity_id
  from public.user_roles ur join public.roles r on r.id = ur.role_id
  join public.profiles p on p.id = ur.user_id and p.is_active
  where r.code = p_role and ur.revoked_at is null
    and (p_except is null or ur.user_id <> p_except);
$$;

-- Live updates for the notifications bell (Realtime respects RLS: users only get their own rows).
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notifications') then
    alter publication supabase_realtime add table public.notifications;
  end if;
end $$;

create or replace function public.mark_notifications_read(p_ids uuid[] default null)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.notifications set read_at = now()
  where user_id = auth.uid() and read_at is null and (p_ids is null or id = any(p_ids));
  get diagnostics n = row_count;
  return n;
end $$;

-- ---------------------------------------------------------------- audit log

create table if not exists public.audit_log (
  id         bigint generated always as identity primary key,
  actor_id   uuid,
  action     public.audit_action not null,
  table_name text not null,
  record_id  text not null,
  old_values jsonb,
  new_values jsonb,
  created_at timestamptz not null default now()
);
create index if not exists audit_log_actor_idx on public.audit_log (actor_id);
create index if not exists audit_log_record_idx on public.audit_log (table_name, record_id);
create index if not exists audit_log_created_idx on public.audit_log (created_at desc);

create or replace function public.audit_row()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_old jsonb := case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) end;
  v_new jsonb := case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) end;
  v_rec text;
  v_action public.audit_action;
begin
  v_rec := coalesce(v_new->>'id', v_old->>'id', v_new->>'key', v_old->>'key',
                    v_new->>'role_code' || ':' || (v_new->>'area'), '?');
  v_action := case tg_op when 'INSERT' then 'create' when 'UPDATE' then 'update' else 'delete' end;
  if tg_table_name = 'user_roles' then
    v_action := 'role_change';
  elsif tg_table_name = 'approvals' and tg_op = 'UPDATE' then
    if v_new->>'status' = 'approved' then v_action := 'approve';
    elsif v_new->>'status' = 'rejected' then v_action := 'reject'; end if;
  end if;
  if tg_op = 'UPDATE' then
    if (v_old - 'updated_at') = (v_new - 'updated_at') then return null; end if;
  end if;
  insert into public.audit_log (actor_id, action, table_name, record_id, old_values, new_values)
  values (auth.uid(), v_action, tg_table_name, v_rec, v_old, v_new);
  return null;
end $$;

-- Attach updated_at + audit triggers to a table (idempotent).
create or replace function public._std_triggers(tbl text, with_audit boolean default true)
returns void language plpgsql as $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = tbl and column_name = 'updated_at') then
    execute format('drop trigger if exists set_updated_at on public.%I', tbl);
    execute format('create trigger set_updated_at before update on public.%I
                    for each row execute function public.set_updated_at()', tbl);
  end if;
  execute format('drop trigger if exists audit_row on public.%I', tbl);
  if with_audit then
    execute format('create trigger audit_row after insert or update or delete on public.%I
                    for each row execute function public.audit_row()', tbl);
  end if;
end $$;

select public._std_triggers(t) from unnest(array['roles','role_permissions','profiles','user_roles','settings']) t;
select public._std_triggers('notifications', false);

-- >>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>> 20261127000200_tables.sql
-- ============================================================================
-- Hangool ERP · 0200 · Business tables
-- Based on the Prisma blueprint, with the agreed fixes. Safe to re-run.
-- ============================================================================

-- ---------------------------------------------------------------- enums
select public._ensure_enum('lead_source',      array['whatsapp','website','walk_in','referral','facebook','phone','other']);
select public._ensure_enum('lead_status',      array['new','contacted','visiting','signed','lost']);
select public._ensure_enum('lead_interest',    array['construction','property_buy','property_rent','other']);
select public._ensure_enum('contract_status',  array['draft','signed','completed','cancelled']);
select public._ensure_enum('project_status',   array['design','boq','active','handed_over','on_hold','cancelled']);
select public._ensure_enum('stage_status',     array['pending','in_progress','done','verified']);
select public._ensure_enum('drawing_status',   array['draft','submitted','approved','superseded']);
select public._ensure_enum('change_request_status', array['open','priced','approved','rejected','applied']);
select public._ensure_enum('boq_status',       array['draft','submitted','approved','superseded']);
select public._ensure_enum('material_request_status', array['submitted','pm_approved','sourcing','ordered','delivered','issued','rejected']);
select public._ensure_enum('purchase_order_status', array['waiting','approved','ordered','delivered','cancelled','rejected']);
select public._ensure_enum('stock_direction',  array['in','out','adjust']);
select public._ensure_enum('stock_condition',  array['ok','damaged','missing']);
select public._ensure_enum('payment_method',   array['sifalo_pay','zaad','edahab','evc','cash','bank']);
select public._ensure_enum('invoice_status',   array['draft','pending','partially_paid','paid','overdue','cancelled']);
select public._ensure_enum('invoice_type',     array['deposit','milestone','extra']);
select public._ensure_enum('payment_type',     array['deposit','milestone','extra','other']);
select public._ensure_enum('payment_status',   array['pending','confirmed','cancelled']);
select public._ensure_enum('supplier_payment_status', array['pending','approved','paid','rejected','cancelled']);
select public._ensure_enum('expense_status',   array['pending','approved','paid','rejected']);
select public._ensure_enum('employee_status',  array['active','on_leave','left']);
select public._ensure_enum('leave_type',       array['annual','sick','unpaid','other']);
select public._ensure_enum('leave_status',     array['pending','approved','rejected','cancelled']);
select public._ensure_enum('payroll_status',   array['draft','approved','paid']);
select public._ensure_enum('complaint_status', array['open','in_progress','resolved','closed']);
select public._ensure_enum('warranty_status',  array['open','inspected','fixed','rejected']);
select public._ensure_enum('property_status',  array['available','reserved','rented','sold','off_market']);
select public._ensure_enum('listing_type',     array['sale','rent','both']);
select public._ensure_enum('agreement_status', array['draft','active','ended','cancelled']);
select public._ensure_enum('sale_status',      array['draft','signed','completed','cancelled']);
select public._ensure_enum('viewing_status',   array['scheduled','done','cancelled','no_show']);
select public._ensure_enum('media_type',       array['poster','video','ad','social','other']);
select public._ensure_enum('campaign_status',  array['planned','running','ended']);
select public._ensure_enum('account_type',     array['asset','liability','equity','income','expense']);
select public._ensure_enum('journal_status',   array['draft','posted','void']);

-- ================================================================ MARKETING / CRM

create table if not exists public.campaigns (
  id         uuid primary key default gen_random_uuid(),
  created_by uuid references public.profiles(id),
  name       text not null,
  media_type public.media_type not null default 'social',
  channel    text,
  budget     numeric(12,2),
  spent      numeric(12,2) not null default 0,
  status     public.campaign_status not null default 'planned',
  start_date date,
  end_date   date,
  notes      text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ================================================================ PROJECTS (needed by properties / leads)

create table if not exists public.clients (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid unique references public.profiles(id) on delete set null, -- portal login
  lead_id    uuid unique,                                                    -- fk added below
  name       text not null,
  phone      text,
  email      text,
  address    text,
  notes      text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.projects (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid not null references public.clients(id),
  manager_id     uuid references public.profiles(id),
  code           text not null unique,
  name           text not null,
  location       text,
  description    text,
  profit_pct     numeric(5,2),
  contract_value numeric(14,2) not null default 0,
  budget         numeric(14,2) not null default 0,
  status         public.project_status not null default 'design',
  start_date     date,
  end_date       date,
  created_by     uuid references public.profiles(id),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists projects_client_idx on public.projects (client_id);
create index if not exists projects_manager_idx on public.projects (manager_id);

create table if not exists public.stages (
  id               uuid primary key default gen_random_uuid(),
  project_id       uuid not null references public.projects(id) on delete cascade,
  name             text not null,           -- free text; defaults in settings.default_stage_names
  seq              int not null,
  planned_start    date,
  planned_end      date,
  actual_start     date,
  completed_at     date,
  budget_amount    numeric(14,2) not null default 0,
  milestone_amount numeric(14,2) not null default 0,
  progress_pct     int not null default 0 check (progress_pct between 0 and 100),
  status           public.stage_status not null default 'pending',
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (project_id, seq)
);

create table if not exists public.project_members (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references public.projects(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  role_id     uuid not null references public.roles(id),
  assigned_at date not null default current_date,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (project_id, user_id, role_id)
);
create index if not exists project_members_user_idx on public.project_members (user_id);

-- ================================================================ REAL ESTATE

create table if not exists public.properties (
  id            uuid primary key default gen_random_uuid(),
  project_id    uuid references public.projects(id), -- if built by Hangool
  title         text not null,
  property_type text not null default 'house',       -- house, apartment_block, land, shop, office
  listing_type  public.listing_type not null default 'sale',
  location      text,
  description   text,
  price         numeric(14,2),
  rent_amount   numeric(12,2),
  photo_urls    text[] not null default '{}',
  status        public.property_status not null default 'available',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table if not exists public.property_units (
  id          uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  unit_no     text not null,
  floor       int,
  bedrooms    int,
  size_sqm    numeric(10,2),
  price       numeric(14,2),
  rent_amount numeric(12,2),
  status      public.property_status not null default 'available',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (property_id, unit_no)
);

create table if not exists public.tenants (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid unique references public.profiles(id) on delete set null,
  name       text not null,
  phone      text,
  email      text,
  id_number  text,
  notes      text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.buyers (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid unique references public.profiles(id) on delete set null,
  client_id  uuid references public.clients(id),
  name       text not null,
  phone      text,
  email      text,
  id_number  text,
  notes      text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.rental_agreements (
  id           uuid primary key default gen_random_uuid(),
  agreement_no text not null unique,
  property_id  uuid not null references public.properties(id),
  unit_id      uuid references public.property_units(id),
  tenant_id    uuid not null references public.tenants(id),
  start_date   date not null,
  end_date     date,
  monthly_rent numeric(12,2) not null,
  deposit      numeric(12,2) not null default 0,
  due_day      int not null default 1 check (due_day between 1 and 28),
  status       public.agreement_status not null default 'draft',
  file_url     text,
  created_by   uuid references public.profiles(id),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create table if not exists public.sale_agreements (
  id           uuid primary key default gen_random_uuid(),
  agreement_no text not null unique,
  property_id  uuid not null references public.properties(id),
  unit_id      uuid references public.property_units(id),
  buyer_id     uuid not null references public.buyers(id),
  sale_price   numeric(14,2) not null,
  deposit      numeric(14,2) not null default 0,
  amount_paid  numeric(14,2) not null default 0,
  signed_at    date,
  status       public.sale_status not null default 'draft',
  file_url     text,
  created_by   uuid references public.profiles(id),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create table if not exists public.viewings (
  id            uuid primary key default gen_random_uuid(),
  property_id   uuid not null references public.properties(id),
  unit_id       uuid references public.property_units(id),
  lead_id       uuid,                                  -- fk added below
  visitor_name  text not null,
  visitor_phone text,
  scheduled_at  timestamptz not null,
  agent_id      uuid references public.profiles(id),
  status        public.viewing_status not null default 'scheduled',
  notes         text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- ================================================================ LEADS

create table if not exists public.leads (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  phone       text,
  email       text,
  source      public.lead_source not null default 'whatsapp',
  status      public.lead_status not null default 'new',
  interest    public.lead_interest not null default 'construction',
  budget      numeric(14,2),
  message     text,
  lost_reason text,
  assigned_to uuid references public.profiles(id),
  campaign_id uuid references public.campaigns(id),
  property_id uuid references public.properties(id),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists leads_assigned_idx on public.leads (assigned_to);
create index if not exists leads_status_idx on public.leads (status);

do $$ begin
  alter table public.clients add constraint clients_lead_id_fkey foreign key (lead_id) references public.leads(id) on delete set null;
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.viewings add constraint viewings_lead_id_fkey foreign key (lead_id) references public.leads(id) on delete set null;
exception when duplicate_object then null; end $$;

create table if not exists public.follow_ups (
  id          uuid primary key default gen_random_uuid(),
  lead_id     uuid not null references public.leads(id) on delete cascade,
  assigned_to uuid not null references public.profiles(id),
  due_at      timestamptz not null,
  note        text,
  done        boolean not null default false,
  done_at     timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.contracts (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid not null references public.clients(id),
  project_id     uuid not null references public.projects(id),
  contract_no    text not null unique,
  contract_value numeric(14,2) not null,
  signed_at      date,
  file_url       text,
  status         public.contract_status not null default 'draft',
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists contracts_project_idx on public.contracts (project_id);

-- ================================================================ DESIGN / BOQ

create table if not exists public.drawings (
  id                  uuid primary key default gen_random_uuid(),
  project_id          uuid not null references public.projects(id) on delete cascade,
  previous_version_id uuid unique references public.drawings(id),
  uploaded_by         uuid not null references public.profiles(id),
  title               text not null,
  discipline          text,                 -- architectural, structural, mep
  version_no          int not null default 1,
  storage_path        text not null,        -- path inside the 'drawings' bucket
  status              public.drawing_status not null default 'draft',
  is_final            boolean not null default false,
  locked_at           timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index if not exists drawings_project_idx on public.drawings (project_id);

create table if not exists public.change_requests (
  id           uuid primary key default gen_random_uuid(),
  project_id   uuid not null references public.projects(id) on delete cascade,
  drawing_id   uuid references public.drawings(id),
  requested_by uuid not null references public.profiles(id),
  title        text not null default '',
  description  text not null,
  cost_impact  numeric(14,2),
  days_impact  int,
  status       public.change_request_status not null default 'open',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create table if not exists public.boq_items (
  id                uuid primary key default gen_random_uuid(),
  project_id        uuid not null references public.projects(id) on delete cascade,
  stage_id          uuid not null references public.stages(id) on delete cascade,
  inventory_item_id uuid,                     -- fk added below; null for labour
  change_request_id uuid references public.change_requests(id),
  prepared_by       uuid not null references public.profiles(id),
  description       text not null,
  unit              text not null,
  quantity          numeric(14,3) not null check (quantity >= 0),
  unit_price        numeric(12,2) not null check (unit_price >= 0),
  amount            numeric(14,2) generated always as (round(quantity * unit_price, 2)) stored,
  boq_version       int not null default 1,
  status            public.boq_status not null default 'draft',
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists boq_items_project_idx on public.boq_items (project_id, boq_version);
create index if not exists boq_items_stage_idx on public.boq_items (stage_id);

-- ================================================================ PROCUREMENT / INVENTORY

create table if not exists public.suppliers (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  contact_name  text,
  phone         text,
  email         text,
  address       text,
  category      text,
  payment_terms text,
  is_active     boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table if not exists public.inventory_items (
  id            uuid primary key default gen_random_uuid(),
  sku           text not null unique,
  name          text not null,
  category      text,
  unit          text not null,
  location      text,
  unit_cost     numeric(12,2) not null default 0,
  qty_on_hand   numeric(14,3) not null default 0 check (qty_on_hand >= 0),
  reorder_level numeric(14,3),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

do $$ begin
  alter table public.boq_items add constraint boq_items_inventory_item_id_fkey
    foreign key (inventory_item_id) references public.inventory_items(id);
exception when duplicate_object then null; end $$;

create table if not exists public.material_requests (
  id            uuid primary key default gen_random_uuid(),
  request_no    text unique,
  project_id    uuid not null references public.projects(id),
  stage_id      uuid not null references public.stages(id),
  requested_by  uuid not null references public.profiles(id),
  within_budget boolean,
  needed_by     date,
  notes         text,
  status        public.material_request_status not null default 'submitted',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists material_requests_project_idx on public.material_requests (project_id);
create index if not exists material_requests_status_idx on public.material_requests (status);

create table if not exists public.request_items (
  id                uuid primary key default gen_random_uuid(),
  request_id        uuid not null references public.material_requests(id) on delete cascade,
  inventory_item_id uuid not null references public.inventory_items(id),
  boq_item_id       uuid references public.boq_items(id),
  quantity          numeric(14,3) not null check (quantity > 0),
  qty_from_stock    numeric(14,3) not null default 0,
  qty_to_buy        numeric(14,3) not null default 0,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists request_items_request_idx on public.request_items (request_id);

create table if not exists public.quotes (
  id           uuid primary key default gen_random_uuid(),
  request_id   uuid not null references public.material_requests(id) on delete cascade,
  supplier_id  uuid not null references public.suppliers(id),
  total_amount numeric(14,2) not null,
  valid_until  date,
  is_selected  boolean not null default false,
  file_url     text,
  notes        text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists quotes_request_idx on public.quotes (request_id);

create table if not exists public.purchase_orders (
  id           uuid primary key default gen_random_uuid(),
  po_number    text not null unique,
  request_id   uuid references public.material_requests(id), -- null for direct purchases
  project_id   uuid references public.projects(id),
  quote_id     uuid unique references public.quotes(id),
  supplier_id  uuid not null references public.suppliers(id),
  created_by   uuid not null references public.profiles(id),
  total_amount numeric(14,2) not null check (total_amount >= 0),
  expected_at  date,
  status       public.purchase_order_status not null default 'waiting',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists purchase_orders_request_idx on public.purchase_orders (request_id);
create index if not exists purchase_orders_project_idx on public.purchase_orders (project_id);

create table if not exists public.stock_movements (
  id                uuid primary key default gen_random_uuid(),
  item_id           uuid not null references public.inventory_items(id),
  direction         public.stock_direction not null,
  quantity          numeric(14,3) not null,  -- > 0 for in/out; signed for adjust
  unit_cost         numeric(12,2),
  purchase_order_id uuid references public.purchase_orders(id),
  supplier_id       uuid references public.suppliers(id),
  project_id        uuid references public.projects(id),
  stage_id          uuid references public.stages(id),
  request_id        uuid references public.material_requests(id),
  recorded_by       uuid not null references public.profiles(id),
  condition         public.stock_condition not null default 'ok',
  note              text,
  moved_at          timestamptz not null default now(),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  check (direction = 'adjust' or quantity > 0),
  check (quantity <> 0)
);
create index if not exists stock_movements_item_idx on public.stock_movements (item_id, moved_at);
create index if not exists stock_movements_project_idx on public.stock_movements (project_id);

-- ================================================================ HR (before site, which references employees)

create table if not exists public.employees (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid unique references public.profiles(id) on delete set null,
  employee_no text unique,
  full_name   text not null,
  phone       text,
  job_title   text not null,
  department  text,
  hire_date   date not null default current_date,
  base_salary numeric(12,2) not null default 0,
  status      public.employee_status not null default 'active',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.leave_requests (
  id          uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  leave_type  public.leave_type not null,
  start_date  date not null,
  end_date    date not null,
  reason      text,
  status      public.leave_status not null default 'pending',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check (end_date >= start_date)
);

create table if not exists public.payroll (
  id           uuid primary key default gen_random_uuid(),
  employee_id  uuid not null references public.employees(id) on delete cascade,
  period_month date not null,
  gross        numeric(12,2) not null,
  allowances   numeric(12,2) not null default 0,
  deductions   numeric(12,2) not null default 0,
  net          numeric(12,2) generated always as (gross + allowances - deductions) stored,
  status       public.payroll_status not null default 'draft',
  paid_at      timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (employee_id, period_month)
);

-- ================================================================ SITE

create table if not exists public.daily_reports (
  id                uuid primary key default gen_random_uuid(),
  project_id        uuid not null references public.projects(id),
  stage_id          uuid references public.stages(id),
  author_id         uuid not null references public.profiles(id),
  reviewed_by       uuid references public.profiles(id),
  report_date       date not null,
  weather           text,
  progress          text not null,
  problems          text,
  workers_present   int not null default 0,
  photo_paths       text[] not null default '{}', -- paths in the 'project-photos' bucket
  reviewed_at       timestamptz,
  visible_to_client boolean not null default false,
  -- offline sync
  client_id         uuid unique,                  -- uuid generated on the device
  happened_at       timestamptz not null default now(),
  synced_at         timestamptz,
  device_id         text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists daily_reports_project_idx on public.daily_reports (project_id, report_date);

create table if not exists public.labourers (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  phone      text,
  trade      text,
  daily_rate numeric(12,2) not null,
  is_active  boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.site_attendance (
  id             uuid primary key default gen_random_uuid(),
  project_id     uuid not null references public.projects(id),
  labourer_id    uuid references public.labourers(id),
  employee_id    uuid references public.employees(id),
  recorded_by    uuid not null references public.profiles(id),
  work_date      date not null,
  present        boolean not null default true,
  hours          numeric(4,1),
  check_in_at    timestamptz,
  check_in_lat   numeric(9,6),
  check_in_lng   numeric(9,6),
  check_out_at   timestamptz,
  check_out_lat  numeric(9,6),
  check_out_lng  numeric(9,6),
  -- offline sync
  client_id      uuid unique,
  happened_at    timestamptz not null default now(),
  synced_at      timestamptz,
  device_id      text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  check (num_nonnulls(labourer_id, employee_id) = 1)
);
create index if not exists site_attendance_project_idx on public.site_attendance (project_id, work_date);
create index if not exists site_attendance_employee_idx on public.site_attendance (employee_id);

create table if not exists public.labour_payments (
  id           uuid primary key default gen_random_uuid(),
  labourer_id  uuid not null references public.labourers(id),
  project_id   uuid not null references public.projects(id),
  paid_by      uuid not null references public.profiles(id),
  period_start date not null,
  period_end   date not null,
  days_worked  int not null,
  amount       numeric(12,2) not null,
  method       public.payment_method not null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- ================================================================ ACCOUNTING

create table if not exists public.chart_of_accounts (
  id         uuid primary key default gen_random_uuid(),
  code       text not null unique,
  name       text not null,
  type       public.account_type not null,
  parent_id  uuid references public.chart_of_accounts(id),
  is_active  boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into public.chart_of_accounts (code, name, type) values
  ('1000','Cash on hand','asset'),
  ('1010','Bank accounts','asset'),
  ('1020','Mobile money (Zaad / eDahab / EVC)','asset'),
  ('1100','Accounts receivable','asset'),
  ('1200','Inventory — materials','asset'),
  ('1500','Equipment','asset'),
  ('2000','Accounts payable','liability'),
  ('2100','Client deposits received','liability'),
  ('2200','Salaries payable','liability'),
  ('2300','Tenant deposits held','liability'),
  ('3000','Owner equity','equity'),
  ('3100','Retained earnings','equity'),
  ('4000','Construction revenue','income'),
  ('4100','Rental income','income'),
  ('4200','Property sales','income'),
  ('4900','Other income','income'),
  ('5000','Materials cost','expense'),
  ('5100','Labour cost','expense'),
  ('5200','Salaries','expense'),
  ('5300','Equipment & fuel','expense'),
  ('5400','Transport','expense'),
  ('5500','Office & admin','expense'),
  ('5600','Marketing','expense'),
  ('5900','Other expenses','expense')
on conflict (code) do nothing;

create table if not exists public.bank_accounts (
  id              uuid primary key default gen_random_uuid(),
  name            text not null,
  kind            text not null default 'bank' check (kind in ('bank','cash','mobile_money')),
  bank_name       text,
  account_no      text,
  currency        text not null default 'USD',
  opening_balance numeric(14,2) not null default 0,
  gl_account_id   uuid not null references public.chart_of_accounts(id),
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create table if not exists public.journal_entries (
  id           uuid primary key default gen_random_uuid(),
  entry_no     bigint generated always as identity unique,
  entry_date   date not null default current_date,
  memo         text,
  source_table text,
  source_id    uuid,
  status       public.journal_status not null default 'draft',
  posted_at    timestamptz,
  created_by   uuid references public.profiles(id),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists journal_entries_source_idx on public.journal_entries (source_table, source_id);

create table if not exists public.journal_lines (
  id          uuid primary key default gen_random_uuid(),
  entry_id    uuid not null references public.journal_entries(id) on delete cascade,
  account_id  uuid not null references public.chart_of_accounts(id),
  project_id  uuid references public.projects(id),
  description text,
  debit       numeric(14,2) not null default 0 check (debit >= 0),
  credit      numeric(14,2) not null default 0 check (credit >= 0),
  created_at  timestamptz not null default now(),
  check ((debit > 0) <> (credit > 0))
);
create index if not exists journal_lines_entry_idx on public.journal_lines (entry_id);
create index if not exists journal_lines_account_idx on public.journal_lines (account_id);

-- ================================================================ FINANCE

create table if not exists public.invoices (
  id           uuid primary key default gen_random_uuid(),
  invoice_no   text not null unique,
  project_id   uuid not null references public.projects(id),
  stage_id     uuid references public.stages(id),         -- optional; many invoices per stage allowed
  client_id    uuid not null references public.clients(id),
  invoice_type public.invoice_type not null default 'milestone',
  description  text,
  amount       numeric(14,2) not null check (amount > 0),
  amount_paid  numeric(14,2) not null default 0,
  issue_date   date,
  due_date     date,
  status       public.invoice_status not null default 'draft',
  created_by   uuid references public.profiles(id),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists invoices_project_idx on public.invoices (project_id);
create index if not exists invoices_client_idx on public.invoices (client_id);
create index if not exists invoices_status_idx on public.invoices (status);

create table if not exists public.payments (
  id              uuid primary key default gen_random_uuid(),
  client_id       uuid not null references public.clients(id),
  project_id      uuid not null references public.projects(id),
  invoice_id      uuid references public.invoices(id),
  contract_id     uuid references public.contracts(id),
  bank_account_id uuid references public.bank_accounts(id),
  recorded_by     uuid references public.profiles(id),   -- null for gateway payments
  payment_type    public.payment_type not null,
  amount          numeric(14,2) not null check (amount > 0),
  method          public.payment_method not null,
  gateway_ref     text,
  paid_at         timestamptz,
  status          public.payment_status not null default 'pending',
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists payments_client_idx on public.payments (client_id);
create index if not exists payments_project_idx on public.payments (project_id);
create index if not exists payments_invoice_idx on public.payments (invoice_id);

create table if not exists public.receipts (
  id         uuid primary key default gen_random_uuid(),
  payment_id uuid not null unique references public.payments(id),
  receipt_no text not null unique,
  issued_by  uuid not null references public.profiles(id),
  issued_at  timestamptz not null default now(),
  pdf_url    text,
  cancelled  boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.supplier_payments (
  id                uuid primary key default gen_random_uuid(),
  supplier_id       uuid not null references public.suppliers(id),
  purchase_order_id uuid references public.purchase_orders(id),
  bank_account_id   uuid references public.bank_accounts(id),
  recorded_by       uuid not null references public.profiles(id),
  amount            numeric(14,2) not null check (amount > 0),
  method            public.payment_method not null,
  paid_at           timestamptz,
  status            public.supplier_payment_status not null default 'pending',
  notes             text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create table if not exists public.expenses (
  id              uuid primary key default gen_random_uuid(),
  expense_date    date not null default current_date,
  account_id      uuid not null references public.chart_of_accounts(id), -- expense account
  bank_account_id uuid references public.bank_accounts(id),
  project_id      uuid references public.projects(id),
  description     text not null,
  amount          numeric(14,2) not null check (amount > 0),
  method          public.payment_method not null default 'cash',
  status          public.expense_status not null default 'pending',
  recorded_by     uuid not null references public.profiles(id),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create table if not exists public.rent_payments (
  id                  uuid primary key default gen_random_uuid(),
  rental_agreement_id uuid not null references public.rental_agreements(id),
  bank_account_id     uuid references public.bank_accounts(id),
  period_month        date not null,
  amount              numeric(12,2) not null check (amount > 0),
  method              public.payment_method not null,
  paid_at             timestamptz,
  status              public.payment_status not null default 'pending',
  recorded_by         uuid references public.profiles(id),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index if not exists rent_payments_agreement_idx on public.rent_payments (rental_agreement_id);

-- ================================================================ CLIENT PORTAL

create table if not exists public.messages (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid not null references public.clients(id) on delete cascade,
  project_id     uuid references public.projects(id),
  sender_id      uuid not null references public.profiles(id),
  body           text not null,
  attachment_url text,
  sent_at        timestamptz not null default now(),
  read_at        timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists messages_client_idx on public.messages (client_id, sent_at);

create table if not exists public.complaints (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references public.clients(id),
  project_id  uuid references public.projects(id),
  assigned_to uuid references public.profiles(id),
  subject     text not null,
  description text not null,
  status      public.complaint_status not null default 'open',
  resolved_at timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.warranty_claims (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references public.clients(id),
  project_id  uuid not null references public.projects(id),
  assigned_to uuid references public.profiles(id),
  description text not null,
  photo_paths text[] not null default '{}',
  status      public.warranty_status not null default 'open',
  reported_at timestamptz not null default now(),
  resolved_at timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- ================================================================ DOCUMENTS

create table if not exists public.documents (
  id              uuid primary key default gen_random_uuid(),
  title           text not null,
  category        text not null default 'general', -- contract, permit, drawing, invoice, id, certificate, report, general
  description     text,
  project_id      uuid references public.projects(id) on delete cascade,
  client_id       uuid references public.clients(id) on delete cascade,
  employee_id     uuid references public.employees(id) on delete cascade,
  supplier_id     uuid references public.suppliers(id) on delete cascade,
  property_id     uuid references public.properties(id) on delete cascade,
  current_version int not null default 0,
  expiry_date     date,
  created_by      uuid not null references public.profiles(id),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check (num_nonnulls(project_id, client_id, employee_id, supplier_id, property_id) <= 1)
);
create index if not exists documents_project_idx on public.documents (project_id);

create table if not exists public.document_versions (
  id             uuid primary key default gen_random_uuid(),
  document_id    uuid not null references public.documents(id) on delete cascade,
  version_no     int not null,
  storage_bucket text not null default 'documents',
  storage_path   text not null,
  file_name      text not null,
  mime_type      text,
  size_bytes     bigint,
  note           text,
  uploaded_by    uuid not null references public.profiles(id),
  created_at     timestamptz not null default now(),
  unique (document_id, version_no)
);

create table if not exists public.document_access (
  id          uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents(id) on delete cascade,
  role_id     uuid references public.roles(id),
  user_id     uuid references public.profiles(id) on delete cascade,
  can_edit    boolean not null default false,
  created_at  timestamptz not null default now(),
  check (num_nonnulls(role_id, user_id) = 1)
);
create index if not exists document_access_doc_idx on public.document_access (document_id);

-- ================================================================ triggers

select public._std_triggers(t) from unnest(array[
  'campaigns','clients','projects','stages','project_members','properties','property_units','tenants',
  'buyers','rental_agreements','sale_agreements','viewings','leads','follow_ups','contracts','drawings',
  'change_requests','boq_items','suppliers','inventory_items','material_requests','request_items','quotes',
  'purchase_orders','stock_movements','employees','leave_requests','payroll','daily_reports','labourers',
  'site_attendance','labour_payments','chart_of_accounts','bank_accounts','journal_entries','invoices',
  'payments','receipts','supplier_payments','expenses','rent_payments','complaints','warranty_claims',
  'documents','document_versions','document_access']) t;
-- journal_lines and messages are high-volume: audited through their parent / not audited.
select public._std_triggers('journal_lines', false);
select public._std_triggers('messages', false);

-- >>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>> 20261127000300_logic.sql
-- ============================================================================
-- Hangool ERP · 0300 · Business logic: numbering, approvals engine, stock,
-- invoices/payments, general-ledger posting, views. Safe to re-run.
-- ============================================================================

-- ---------------------------------------------------------------- numbering

create table if not exists public.doc_counters (
  prefix text not null,
  year   int  not null,
  last   int  not null default 0,
  primary key (prefix, year)
);

-- next_doc_no('INV') -> 'INV-2026-0001'
create or replace function public.next_doc_no(p_prefix text)
returns text language plpgsql security definer set search_path = public as $$
declare v_year int := extract(year from now())::int; v_n int;
begin
  insert into public.doc_counters (prefix, year, last) values (p_prefix, v_year, 1)
  on conflict (prefix, year) do update set last = public.doc_counters.last + 1
  returning last into v_n;
  return p_prefix || '-' || v_year || '-' || lpad(v_n::text, 4, '0');
end $$;

alter table public.invoices          alter column invoice_no   set default public.next_doc_no('INV');
alter table public.receipts          alter column receipt_no   set default public.next_doc_no('RCT');
alter table public.purchase_orders   alter column po_number    set default public.next_doc_no('PO');
alter table public.contracts         alter column contract_no  set default public.next_doc_no('CON');
alter table public.material_requests alter column request_no   set default public.next_doc_no('MR');
alter table public.rental_agreements alter column agreement_no set default public.next_doc_no('RA');
alter table public.sale_agreements   alter column agreement_no set default public.next_doc_no('SA');
alter table public.projects          alter column code         set default public.next_doc_no('PRJ');
alter table public.employees         alter column employee_no  set default public.next_doc_no('EMP');

-- ---------------------------------------------------------------- project helpers

create or replace function public.is_project_member(p_project uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.mfa_ok() and exists (
    select 1 from public.projects p where p.id = p_project and p.manager_id = auth.uid()
    union all
    select 1 from public.project_members m where m.project_id = p_project and m.user_id = auth.uid());
$$;

create or replace function public.my_client_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select c.id from public.clients c
  join public.profiles p on p.id = c.user_id and p.is_active
  where c.user_id = auth.uid();
$$;

create or replace function public.is_project_client(p_project uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.projects p
                 where p.id = p_project and p.client_id in (select public.my_client_ids()));
$$;

create or replace function public.my_employee_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.employees where user_id = auth.uid();
$$;

-- Area permission for one project: 'all' scope, or 'assigned' scope + member.
create or replace function public.can_project(p_area text, p_project uuid, p_write boolean default false)
returns boolean language sql stable security definer set search_path = public as $$
  select case public.perm_scope(p_area, p_write)
    when 'all' then true
    when 'assigned' then p_project is not null and public.is_project_member(p_project)
    else false end;
$$;

-- Creates the default stages (from settings) for a project that has none.
create or replace function public.create_default_stages(p_project uuid)
returns int language plpgsql security invoker set search_path = public as $$
declare v_names jsonb; n int := 0; v text;
begin
  if exists (select 1 from public.stages where project_id = p_project) then return 0; end if;
  select value into v_names from public.settings where key = 'default_stage_names';
  for v in select jsonb_array_elements_text(coalesce(v_names, '["foundation","columns","walls","roof","finishing"]')) loop
    n := n + 1;
    insert into public.stages (project_id, name, seq) values (p_project, v, n);
  end loop;
  return n;
end $$;

-- ================================================================ APPROVALS ENGINE

select public._ensure_enum('approval_type',   array['material_request','design','boq','stage_completion','change_request','payment','purchase','leave','expense']);
select public._ensure_enum('approval_status', array['pending','approved','rejected','skipped','cancelled']);

create table if not exists public.approval_rules (
  id                   uuid primary key default gen_random_uuid(),
  approval_type        public.approval_type not null,
  step_order           int not null,
  role_code            text not null references public.roles(code) on update cascade,
  only_above_threshold boolean not null default false,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (approval_type, step_order)
);

insert into public.approval_rules (approval_type, step_order, role_code, only_above_threshold) values
  ('material_request', 1, 'project_manager', false),
  ('design',           1, 'project_manager', false),
  ('design',           2, 'owner',           false),
  ('boq',              1, 'project_manager', false),
  ('boq',              2, 'owner',           false),
  ('stage_completion', 1, 'project_manager', false),
  ('stage_completion', 2, 'owner',           false),
  ('change_request',   1, 'project_manager', false),
  ('change_request',   2, 'owner',           false),
  ('purchase',         1, 'finance',         false),
  ('purchase',         2, 'owner',           true),
  ('payment',          1, 'finance',         false),
  ('payment',          2, 'owner',           true),
  ('expense',          1, 'finance',         false),
  ('expense',          2, 'owner',           true),
  ('leave',            1, 'hr',              false)
on conflict (approval_type, step_order) do nothing;

create table if not exists public.approvals (
  id               uuid primary key default gen_random_uuid(),
  request_group    uuid not null,                 -- all steps of one request share this
  approval_type    public.approval_type not null,
  entity_table     text not null,
  entity_id        uuid not null,
  ref_version      int,
  title            text not null,
  link             text,
  step_order       int not null,
  required_role_id uuid not null references public.roles(id),
  requested_by     uuid not null references public.profiles(id),
  approver_id      uuid references public.profiles(id),
  status           public.approval_status not null default 'pending',
  amount           numeric(14,2),
  comment          text,
  decided_at       timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (request_group, step_order),
  constraint approvals_no_self_approval check (approver_id is null or approver_id <> requested_by)
);
create index if not exists approvals_entity_idx on public.approvals (entity_table, entity_id);
create index if not exists approvals_status_role_idx on public.approvals (status, required_role_id);
create index if not exists approvals_group_idx on public.approvals (request_group);

select public._std_triggers('approval_rules');
select public._std_triggers('approvals');

create or replace function public.user_has_role(p_user uuid, p_role text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_roles ur join public.roles r on r.id = ur.role_id
                 join public.profiles p on p.id = ur.user_id and p.is_active
                 where ur.user_id = p_user and ur.revoked_at is null and r.code = p_role);
$$;

-- The step that is waiting for a decision in a request group (null if finished).
create or replace function public.current_approval_step(p_group uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select a.id from public.approvals a
  where a.request_group = p_group and a.status = 'pending'
    and not exists (select 1 from public.approvals r where r.request_group = p_group and r.status = 'rejected')
  order by a.step_order limit 1;
$$;

-- Project the approved record belongs to (null if none).
create or replace function public._entity_project(p_table text, p_id uuid) returns uuid
language plpgsql stable security definer set search_path = public as $$
declare v uuid;
begin
  case p_table
    when 'boq'               then v := p_id;
    when 'stages'            then select project_id into v from public.stages where id = p_id;
    when 'drawings'          then select project_id into v from public.drawings where id = p_id;
    when 'change_requests'   then select project_id into v from public.change_requests where id = p_id;
    when 'material_requests' then select project_id into v from public.material_requests where id = p_id;
    when 'purchase_orders'   then select project_id into v from public.purchase_orders where id = p_id;
    when 'expenses'          then select project_id into v from public.expenses where id = p_id;
    when 'payments'          then select project_id into v from public.payments where id = p_id;
    else v := null;
  end case;
  return v;
end $$;

-- Roles whose approvals are limited to the projects the person works on.
create or replace function public._is_project_role(p_role text) returns boolean
language sql immutable as $$
  select p_role in ('project_manager','site_engineer','site_supervisor','qs','architect');
$$;

-- Users allowed to decide a step (active holders of the role; for project roles, only that project's team).
create or replace function public.approval_step_candidates(p_step uuid) returns setof uuid
language sql stable security definer set search_path = public as $$
  with s as (
    select a.*, r.code as role_code, public._entity_project(a.entity_table, a.entity_id) as project_id
    from public.approvals a join public.roles r on r.id = a.required_role_id where a.id = p_step)
  select distinct ur.user_id
  from s
  join public.user_roles ur on ur.role_id = s.required_role_id and ur.revoked_at is null
  join public.profiles p on p.id = ur.user_id and p.is_active
  where ur.user_id <> s.requested_by
    and (not public._is_project_role(s.role_code) or s.project_id is null
         or exists (select 1 from public.projects pr where pr.id = s.project_id and pr.manager_id = ur.user_id)
         or exists (select 1 from public.project_members m where m.project_id = s.project_id and m.user_id = ur.user_id));
$$;

create or replace function public._notify_step(p_step uuid)
returns void language plpgsql security definer set search_path = public as $$
declare s public.approvals; v_user uuid;
begin
  select * into s from public.approvals where id = p_step;
  if not found then return; end if;
  for v_user in select public.approval_step_candidates(p_step) loop
    perform public.notify(v_user, 'Approval needed: ' || s.title,
      'Step ' || s.step_order || ' · ' || replace(s.approval_type::text, '_', ' '),
      '/owner/approvals?id=' || s.request_group, 'approval', 'approvals', s.request_group);
  end loop;
end $$;

-- Which tables each approval type may point at.
create or replace function public._approval_entity_ok(p_type public.approval_type, p_table text) returns boolean
language sql immutable as $$
  select p_table = any(case p_type
    when 'material_request' then array['material_requests']
    when 'design'           then array['drawings']
    when 'boq'              then array['boq']
    when 'stage_completion' then array['stages']
    when 'change_request'   then array['change_requests']
    when 'payment'          then array['supplier_payments','payments']
    when 'purchase'         then array['purchase_orders']
    when 'leave'            then array['leave_requests']
    when 'expense'          then array['expenses'] end);
$$;

-- The real amount of the record (callers cannot understate it to dodge the threshold).
create or replace function public._entity_amount(p_table text, p_id uuid) returns numeric
language plpgsql stable security definer set search_path = public as $$
declare v numeric;
begin
  case p_table
    when 'supplier_payments' then select amount into v from public.supplier_payments where id = p_id;
    when 'payments'          then select amount into v from public.payments where id = p_id;
    when 'expenses'          then select amount into v from public.expenses where id = p_id;
    when 'purchase_orders'   then select total_amount into v from public.purchase_orders where id = p_id;
    when 'change_requests'   then select cost_impact into v from public.change_requests where id = p_id;
    when 'boq'               then select sum(amount) into v from public.boq_items where project_id = p_id;
    else v := null;
  end case;
  return v;
end $$;

create or replace function public._entity_exists(p_table text, p_id uuid) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare v boolean;
begin
  if p_table = 'boq' then
    return exists (select 1 from public.projects where id = p_id);
  end if;
  execute format('select exists (select 1 from public.%I where id = $1)', p_table) into v using p_id;
  return v;
end $$;

-- Start an approval. Returns the request group id.
-- A step whose role the requester holds is skipped (nobody approves their own request).
-- Steps marked only_above_threshold are added only when amount > payment_two_approval_threshold.
create or replace function public.request_approval(
  p_type public.approval_type, p_entity_table text, p_entity_id uuid, p_title text,
  p_amount numeric default null, p_ref_version int default null, p_link text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_group uuid := gen_random_uuid();
  v_threshold numeric := public.setting_num('payment_two_approval_threshold', 5000);
  r record; v_step int := 0; v_pending int := 0; v_fallback text;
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
    if public.user_has_role(v_user, r.role_code) then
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

-- Apply the final result of a request to the record it is about.
create or replace function public._apply_approval_outcome(p_group uuid, p_approved boolean)
returns void language plpgsql security definer set search_path = public as $$
declare a public.approvals;
begin
  select * into a from public.approvals where request_group = p_group order by step_order limit 1;
  perform set_config('app.approval_engine', 'on', true);
  case a.entity_table
    when 'leave_requests' then
      update public.leave_requests set status = case when p_approved then 'approved' else 'rejected' end::public.leave_status where id = a.entity_id;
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
    when 'stages' then
      if p_approved then
        update public.stages set status = 'verified', progress_pct = 100, completed_at = coalesce(completed_at, current_date) where id = a.entity_id;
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

-- ---------------------------------------------------------------- approval-only statuses
-- These statuses can only be set by the approvals engine (decide_approval).

create or replace function public.guard_approval_status()
returns trigger language plpgsql as $$
begin
  if coalesce(current_setting('app.approval_engine', true), 'off') = 'on' then return new; end if;
  if new.status::text = any(tg_argv)
     and (tg_op = 'INSERT' or new.status is distinct from old.status) then
    raise exception 'Status "%" can only be set through the Approvals Center', new.status;
  end if;
  return new;
end $$;

-- 'paid' is only allowed after 'approved'.
create or replace function public.guard_paid_after_approved()
returns trigger language plpgsql as $$
begin
  if coalesce(current_setting('app.approval_engine', true), 'off') = 'on' then return new; end if;
  if new.status = 'paid' and (tg_op = 'INSERT' or (old.status <> 'approved' and old.status <> 'paid')) then
    raise exception 'This must be approved before it is marked paid';
  end if;
  return new;
end $$;

do $$
declare r record;
begin
  for r in select * from (values
    ('leave_requests',    array['approved','rejected']),
    ('change_requests',   array['approved','rejected']),
    ('purchase_orders',   array['approved','rejected']),
    ('supplier_payments', array['approved','rejected']),
    ('expenses',          array['approved','rejected']),
    ('material_requests', array['pm_approved','rejected']),
    ('drawings',          array['approved']),
    ('stages',            array['verified']),
    ('boq_items',         array['approved'])
  ) v(tbl, statuses) loop
    execute format('drop trigger if exists guard_approval_status on public.%I', r.tbl);
    execute format('create trigger guard_approval_status before insert or update of status on public.%I
                    for each row execute function public.guard_approval_status(%s)', r.tbl,
                   (select string_agg(quote_literal(s), ', ') from unnest(r.statuses) s));
  end loop;
end $$;

drop trigger if exists guard_paid_after_approved on public.supplier_payments;
create trigger guard_paid_after_approved before insert or update of status on public.supplier_payments
  for each row execute function public.guard_paid_after_approved();
drop trigger if exists guard_paid_after_approved on public.expenses;
create trigger guard_paid_after_approved before insert or update of status on public.expenses
  for each row execute function public.guard_paid_after_approved();

-- Approve or reject the current step.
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
  if not public.has_role(v_role) then raise exception 'This step needs the % role', v_role; end if;
  if not exists (select 1 from public.approval_step_candidates(s.id) c where c = v_user) then
    raise exception 'Only the % assigned to this project can decide this step', replace(v_role, '_', ' ');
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

-- Requester can withdraw a request that is still pending.
create or replace function public.cancel_approval(p_group uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.approvals where request_group = p_group and requested_by = auth.uid()) then
    raise exception 'Only the requester can withdraw this request';
  end if;
  update public.approvals set status = 'cancelled', decided_at = now()
   where request_group = p_group and status = 'pending';
end $$;

-- One row per request with its overall status and current step.
create or replace view public.approval_requests with (security_invoker = true) as
select
  g.request_group,
  min(g.approval_type::text)::public.approval_type as approval_type,
  min(g.entity_table) as entity_table,
  (array_agg(g.entity_id))[1] as entity_id,
  min(g.title) as title,
  min(g.link) as link,
  max(g.amount) as amount,
  (array_agg(g.requested_by))[1] as requested_by,
  min(g.created_at) as created_at,
  max(g.decided_at) as last_decided_at,
  case
    when bool_or(g.status = 'rejected') then 'rejected'
    when bool_or(g.status = 'pending') then 'pending'
    when bool_and(g.status in ('approved','skipped')) then 'approved'
    else 'cancelled' end as overall_status,
  (select a.id from public.approvals a where a.request_group = g.request_group and a.status = 'pending'
     order by a.step_order limit 1) as current_step_id,
  (select r.code from public.approvals a join public.roles r on r.id = a.required_role_id
     where a.request_group = g.request_group and a.status = 'pending' order by a.step_order limit 1) as current_role,
  count(*)::int as steps
from public.approvals g
group by g.request_group;

-- ================================================================ STOCK

create or replace function public.apply_stock_movement()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    if new.item_id <> old.item_id or new.direction <> old.direction or new.quantity <> old.quantity then
      raise exception 'Stock movements cannot be changed; record an adjustment instead';
    end if;
    return new;
  end if;
  if tg_op = 'INSERT' then
    update public.inventory_items set qty_on_hand = qty_on_hand
      + case new.direction when 'in' then new.quantity when 'out' then -new.quantity else new.quantity end
      where id = new.item_id;
    return new;
  end if;
  -- DELETE: undo
  update public.inventory_items set qty_on_hand = qty_on_hand
    - case old.direction when 'in' then old.quantity when 'out' then -old.quantity else old.quantity end
    where id = old.item_id;
  return old;
end $$;

drop trigger if exists apply_stock_movement on public.stock_movements;
create trigger apply_stock_movement after insert or update or delete on public.stock_movements
  for each row execute function public.apply_stock_movement();

create or replace view public.low_stock_items with (security_invoker = true) as
select i.* from public.inventory_items i
where i.reorder_level is not null and i.qty_on_hand <= i.reorder_level;

-- ================================================================ OFFLINE SYNC

create or replace function public.stamp_synced_at()
returns trigger language plpgsql as $$
begin
  if new.client_id is not null and new.synced_at is null then new.synced_at := now(); end if;
  return new;
end $$;

drop trigger if exists stamp_synced_at on public.daily_reports;
create trigger stamp_synced_at before insert on public.daily_reports
  for each row execute function public.stamp_synced_at();
drop trigger if exists stamp_synced_at on public.site_attendance;
create trigger stamp_synced_at before insert on public.site_attendance
  for each row execute function public.stamp_synced_at();

-- ================================================================ GENERAL LEDGER

create or replace function public.acct(p_code text) returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.chart_of_accounts where code = p_code;
$$;

-- GL account behind a bank account, or a default by payment method.
create or replace function public.money_account(p_bank uuid, p_method public.payment_method) returns uuid
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select gl_account_id from public.bank_accounts where id = p_bank),
    public.acct(case p_method when 'cash' then '1000' when 'bank' then '1010' else '1020' end));
$$;

-- Lines must balance before an entry can be posted; posted lines are locked.
create or replace function public.check_journal_balance()
returns trigger language plpgsql as $$
declare d numeric; c numeric;
begin
  if new.status = 'posted' and old.status is distinct from 'posted' then
    select coalesce(sum(debit),0), coalesce(sum(credit),0) into d, c
      from public.journal_lines where entry_id = new.id;
    if d = 0 or d <> c then
      raise exception 'Journal entry does not balance (debits %, credits %)', d, c;
    end if;
    new.posted_at := now();
  end if;
  if old.status = 'posted' and new.status = 'draft' then
    raise exception 'A posted entry cannot go back to draft; void it instead';
  end if;
  if old.status = 'void' and new.status <> 'void' then
    raise exception 'A void entry cannot be reopened';
  end if;
  return new;
end $$;

drop trigger if exists check_journal_balance on public.journal_entries;
create trigger check_journal_balance before update on public.journal_entries
  for each row execute function public.check_journal_balance();

create or replace function public.lock_posted_lines()
returns trigger language plpgsql as $$
declare v_status public.journal_status;
begin
  select status into v_status from public.journal_entries
   where id = coalesce(new.entry_id, old.entry_id);
  if v_status in ('posted','void') then
    raise exception 'Lines of a posted or void entry cannot be changed';
  end if;
  return coalesce(new, old);
end $$;

drop trigger if exists lock_posted_lines on public.journal_lines;
create trigger lock_posted_lines before insert or update or delete on public.journal_lines
  for each row execute function public.lock_posted_lines();

-- p_lines: [{"account": uuid, "debit": n, "credit": n, "project_id": uuid?, "description": text?}, ...]
create or replace function public.post_journal(
  p_date date, p_memo text, p_source_table text, p_source_id uuid, p_lines jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; l jsonb;
begin
  insert into public.journal_entries (entry_date, memo, source_table, source_id, created_by)
  values (coalesce(p_date, current_date), p_memo, p_source_table, p_source_id, auth.uid())
  returning id into v_id;
  for l in select * from jsonb_array_elements(p_lines) loop
    insert into public.journal_lines (entry_id, account_id, project_id, description, debit, credit)
    values (v_id, (l->>'account')::uuid, nullif(l->>'project_id','')::uuid, l->>'description',
            coalesce((l->>'debit')::numeric, 0), coalesce((l->>'credit')::numeric, 0));
  end loop;
  update public.journal_entries set status = 'posted' where id = v_id;
  return v_id;
end $$;

create or replace function public.void_journal_for(p_source_table text, p_source_id uuid)
returns void language sql security definer set search_path = public as $$
  update public.journal_entries set status = 'void'
   where source_table = p_source_table and source_id = p_source_id and status = 'posted';
$$;

create or replace function public._jl(p_account uuid, p_debit numeric, p_credit numeric, p_project uuid default null)
returns jsonb language sql immutable as $$
  select jsonb_build_object('account', p_account, 'debit', p_debit, 'credit', p_credit, 'project_id', p_project);
$$;

-- ---------------------------------------------------------------- invoices

create or replace function public.refresh_invoice(p_invoice uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_paid numeric; inv public.invoices;
begin
  select * into inv from public.invoices where id = p_invoice for update;
  if not found then return; end if;
  select coalesce(sum(amount), 0) into v_paid from public.payments
   where invoice_id = p_invoice and status = 'confirmed';
  update public.invoices set amount_paid = v_paid,
    status = case
      when inv.status in ('draft','cancelled') then inv.status
      when v_paid >= inv.amount then 'paid'
      when inv.due_date is not null and inv.due_date < current_date then 'overdue'
      when v_paid > 0 then 'partially_paid'
      else 'pending' end::public.invoice_status
   where id = p_invoice;
end $$;

create or replace function public.on_invoice_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- Issued: Dr receivable / Cr revenue (deposit invoices: Cr client deposits)
  if new.status not in ('draft','cancelled') and (tg_op = 'INSERT' or old.status in ('draft')) then
    if new.issue_date is null then
      update public.invoices set issue_date = current_date where id = new.id;
    end if;
    perform public.post_journal(coalesce(new.issue_date, current_date), 'Invoice ' || new.invoice_no,
      'invoices', new.id, jsonb_build_array(
        public._jl(public.acct('1100'), new.amount, 0, new.project_id),
        public._jl(public.acct(case new.invoice_type when 'deposit' then '2100' else '4000' end), 0, new.amount, new.project_id)));
  elsif tg_op = 'UPDATE' and new.status = 'cancelled' and old.status <> 'cancelled' then
    perform public.void_journal_for('invoices', new.id);
  end if;
  return null;
end $$;

drop trigger if exists on_invoice_change on public.invoices;
create trigger on_invoice_change after insert or update of status on public.invoices
  for each row execute function public.on_invoice_change();

-- ---------------------------------------------------------------- client payments

create or replace function public.on_payment_change()
returns trigger language plpgsql security definer set search_path = public as $$
declare r public.payments := coalesce(new, old);
begin
  if tg_op <> 'DELETE' and new.status = 'confirmed' and (tg_op = 'INSERT' or old.status <> 'confirmed') then
    if new.paid_at is null then update public.payments set paid_at = now() where id = new.id; end if;
    perform public.post_journal(coalesce(new.paid_at, now())::date, 'Client payment',
      'payments', new.id, jsonb_build_array(
        public._jl(public.money_account(new.bank_account_id, new.method), new.amount, 0, new.project_id),
        public._jl(public.acct(case when new.invoice_id is null then '2100' else '1100' end), 0, new.amount, new.project_id)));
  elsif tg_op = 'UPDATE' and old.status = 'confirmed' and new.status <> 'confirmed' then
    perform public.void_journal_for('payments', new.id);
  end if;
  if r.invoice_id is not null then perform public.refresh_invoice(r.invoice_id); end if;
  if tg_op = 'UPDATE' and old.invoice_id is distinct from new.invoice_id and old.invoice_id is not null then
    perform public.refresh_invoice(old.invoice_id);
  end if;
  return null;
end $$;

drop trigger if exists on_payment_change on public.payments;
create trigger on_payment_change after insert or update or delete on public.payments
  for each row execute function public.on_payment_change();

-- ---------------------------------------------------------------- suppliers, expenses, rent, payroll

-- Purchase order delivered: Dr materials cost / Cr accounts payable
create or replace function public.on_po_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'delivered' and old.status <> 'delivered' then
    perform public.post_journal(current_date, 'PO ' || new.po_number || ' delivered', 'purchase_orders', new.id,
      jsonb_build_array(public._jl(public.acct('5000'), new.total_amount, 0, new.project_id),
                        public._jl(public.acct('2000'), 0, new.total_amount, new.project_id)));
  elsif new.status = 'cancelled' and old.status = 'delivered' then
    perform public.void_journal_for('purchase_orders', new.id);
  end if;
  return null;
end $$;
drop trigger if exists on_po_change on public.purchase_orders;
create trigger on_po_change after update of status on public.purchase_orders
  for each row execute function public.on_po_change();

-- Supplier paid: Dr accounts payable / Cr cash-bank
create or replace function public.on_supplier_payment_change()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_project uuid;
begin
  if new.status = 'paid' and (tg_op = 'INSERT' or old.status <> 'paid') then
    select project_id into v_project from public.purchase_orders where id = new.purchase_order_id;
    if new.paid_at is null then update public.supplier_payments set paid_at = now() where id = new.id; end if;
    perform public.post_journal(coalesce(new.paid_at, now())::date, 'Supplier payment', 'supplier_payments', new.id,
      jsonb_build_array(public._jl(public.acct('2000'), new.amount, 0, v_project),
                        public._jl(public.money_account(new.bank_account_id, new.method), 0, new.amount, v_project)));
  elsif tg_op = 'UPDATE' and old.status = 'paid' and new.status <> 'paid' then
    perform public.void_journal_for('supplier_payments', new.id);
  end if;
  return null;
end $$;
drop trigger if exists on_supplier_payment_change on public.supplier_payments;
create trigger on_supplier_payment_change after insert or update of status on public.supplier_payments
  for each row execute function public.on_supplier_payment_change();

-- Expense paid: Dr expense account / Cr cash-bank
create or replace function public.on_expense_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'paid' and (tg_op = 'INSERT' or old.status <> 'paid') then
    perform public.post_journal(new.expense_date, new.description, 'expenses', new.id,
      jsonb_build_array(public._jl(new.account_id, new.amount, 0, new.project_id),
                        public._jl(public.money_account(new.bank_account_id, new.method), 0, new.amount, new.project_id)));
  elsif tg_op = 'UPDATE' and old.status = 'paid' and new.status <> 'paid' then
    perform public.void_journal_for('expenses', new.id);
  end if;
  return null;
end $$;
drop trigger if exists on_expense_change on public.expenses;
create trigger on_expense_change after insert or update of status on public.expenses
  for each row execute function public.on_expense_change();

-- Rent received: Dr cash-bank / Cr rental income
create or replace function public.on_rent_payment_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'confirmed' and (tg_op = 'INSERT' or old.status <> 'confirmed') then
    if new.paid_at is null then update public.rent_payments set paid_at = now() where id = new.id; end if;
    perform public.post_journal(coalesce(new.paid_at, now())::date, 'Rent ' || to_char(new.period_month, 'Mon YYYY'),
      'rent_payments', new.id,
      jsonb_build_array(public._jl(public.money_account(new.bank_account_id, new.method), new.amount, 0),
                        public._jl(public.acct('4100'), 0, new.amount)));
  elsif tg_op = 'UPDATE' and old.status = 'confirmed' and new.status <> 'confirmed' then
    perform public.void_journal_for('rent_payments', new.id);
  end if;
  return null;
end $$;
drop trigger if exists on_rent_payment_change on public.rent_payments;
create trigger on_rent_payment_change after insert or update of status on public.rent_payments
  for each row execute function public.on_rent_payment_change();

-- Payroll paid: Dr salaries / Cr bank
create or replace function public.on_payroll_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'paid' and (tg_op = 'INSERT' or old.status <> 'paid') then
    if new.paid_at is null then update public.payroll set paid_at = now() where id = new.id; end if;
    perform public.post_journal(current_date, 'Payroll ' || to_char(new.period_month, 'Mon YYYY'), 'payroll', new.id,
      jsonb_build_array(public._jl(public.acct('5200'), new.net, 0),
                        public._jl(public.acct('1010'), 0, new.net)));
  end if;
  return null;
end $$;
drop trigger if exists on_payroll_change on public.payroll;
create trigger on_payroll_change after insert or update of status on public.payroll
  for each row execute function public.on_payroll_change();

-- ---------------------------------------------------------------- overdue invoices (daily)

create or replace function public.mark_overdue_invoices() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.invoices set status = 'overdue'
   where status in ('pending','partially_paid') and amount_paid < amount
     and due_date is not null and due_date < current_date;
  get diagnostics n = row_count;
  return n;
end $$;

do $$ begin
  create extension if not exists pg_cron;
  perform cron.schedule('mark-overdue-invoices', '0 0 * * *', 'select public.mark_overdue_invoices()');
exception when others then
  raise notice 'pg_cron not available (%). Enable it in Supabase > Database > Extensions to mark overdue invoices daily.', sqlerrm;
end $$;

-- ================================================================ REPORTING VIEWS

-- Ledger balance per account (posted entries only).
create or replace view public.account_balances with (security_invoker = true) as
select a.id as account_id, a.code, a.name, a.type,
       coalesce(sum(l.debit), 0) as debit, coalesce(sum(l.credit), 0) as credit,
       case when a.type in ('asset','expense') then coalesce(sum(l.debit - l.credit), 0)
            else coalesce(sum(l.credit - l.debit), 0) end as balance
from public.chart_of_accounts a
left join public.journal_lines l on l.account_id = a.id
  and exists (select 1 from public.journal_entries e where e.id = l.entry_id and e.status = 'posted')
group by a.id;

-- Per-project progress and money.
create or replace view public.project_summary with (security_invoker = true) as
select p.id as project_id, p.code, p.name, p.status, p.client_id, p.manager_id, p.start_date, p.end_date,
       p.contract_value, p.budget,
       (select count(*) from public.stages s where s.project_id = p.id)::int as stage_count,
       (select coalesce(round(avg(s.progress_pct)), 0) from public.stages s where s.project_id = p.id)::int as progress_pct,
       (select coalesce(sum(s.budget_amount), 0) from public.stages s where s.project_id = p.id) as stage_budget,
       (select coalesce(sum(i.amount), 0) from public.invoices i where i.project_id = p.id and i.status <> 'cancelled') as invoiced,
       (select coalesce(sum(i.amount_paid), 0) from public.invoices i where i.project_id = p.id and i.status <> 'cancelled') as collected,
       (select coalesce(sum(l.debit), 0) from public.journal_lines l
          join public.chart_of_accounts a on a.id = l.account_id and a.type = 'expense'
          join public.journal_entries e on e.id = l.entry_id and e.status = 'posted'
         where l.project_id = p.id) as actual_cost,
       (p.end_date is not null and p.end_date < current_date and p.status in ('design','boq','active')) as is_delayed
from public.projects p;

-- >>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>> 20261127000400_rls.sql
-- ============================================================================
-- Hangool ERP · 0400 · Row Level Security on every table. Safe to re-run.
--
-- Model:
--   * Owner sees and changes everything (is_owner() short-circuits perm_scope).
--   * Other staff: role_permissions decides per area (read/write, all/assigned).
--     'assigned' = only projects where the person is manager or a project member.
--   * Clients: only their own client row, their projects and what is shared with them.
--   * Employees: their own employee, leave, payroll and attendance records.
--   * anon (not signed in): nothing. All policies are "to authenticated".
-- ============================================================================

-- ---------------------------------------------------------------- extra helpers

create or replace function public.is_management() returns boolean
language sql stable as $$ select public.has_any_role(array['owner','general_manager']) $$;

create or replace function public.can_see_approval_group(p_group uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.can_all('approvals') or (public.mfa_ok() and exists (
    select 1 from public.approvals a
    where a.request_group = p_group
      and (a.requested_by = auth.uid() or a.approver_id = auth.uid()
           or exists (select 1 from public.approval_step_candidates(a.id) c where c = auth.uid()))));
$$;

create or replace function public.can_see_document(p_doc uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.documents d
    where d.id = p_doc and (
         public.can_all('documents')
      or d.created_by = auth.uid()
      or (d.project_id is not null and public.can_project('documents', d.project_id))
      or (d.employee_id is not null and d.employee_id = public.my_employee_id())
      or exists (select 1 from public.document_access x where x.document_id = d.id and x.user_id = auth.uid())
      or exists (select 1 from public.document_access x join public.roles r on r.id = x.role_id
                 where x.document_id = d.id and public.has_role(r.code)
                   and (r.is_staff
                        or (d.project_id is not null and public.is_project_client(d.project_id))
                        or (d.client_id is not null and d.client_id in (select public.my_client_ids()))))
    ));
$$;

create or replace function public.can_edit_document(p_doc uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.documents d
    where d.id = p_doc and (
         public.can_all('documents', true)
      or (d.created_by = auth.uid() and public.is_staff())
      or (d.project_id is not null and public.can_project('documents', d.project_id, true))
      or exists (select 1 from public.document_access x where x.document_id = d.id and x.can_edit
                 and (x.user_id = auth.uid()
                      or exists (select 1 from public.roles r where r.id = x.role_id and r.is_staff and public.has_role(r.code))))
    ));
$$;

-- Keep documents.current_version in step with the newest version.
create or replace function public.bump_document_version()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.documents set current_version = greatest(current_version, new.version_no), updated_at = now()
   where id = new.document_id;
  return null;
end $$;
drop trigger if exists bump_document_version on public.document_versions;
create trigger bump_document_version after insert on public.document_versions
  for each row execute function public.bump_document_version();

-- Staff directory without salaries (employees table itself is HR-only).
create or replace view public.employee_directory as
select e.id, e.user_id, e.employee_no, e.full_name, e.phone, e.job_title, e.department, e.status
from public.employees e
where public.is_staff();
revoke all on public.employee_directory from anon;
grant select on public.employee_directory to authenticated;

-- ---------------------------------------------------------------- enable RLS everywhere

do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;
-- RLS is not forced: the table owner (postgres) runs the SECURITY DEFINER helpers,
-- triggers, migrations and seed. service_role bypasses RLS too, so it stays server-side only.

-- ---------------------------------------------------------------- ACCESS / CORE

select public._policy('roles','roles_select','select','true');
select public._policy('roles','roles_write','all','public.is_owner()','public.is_owner()');

select public._policy('role_permissions','rp_select','select','true');
select public._policy('role_permissions','rp_write','all','public.is_owner()','public.is_owner()');

select public._policy('profiles','profiles_select','select',
  'id = auth.uid() or public.is_staff()
   or exists (select 1 from public.projects p where p.manager_id = profiles.id and public.is_project_client(p.id))
   or exists (select 1 from public.project_members m where m.user_id = profiles.id and public.is_project_client(m.project_id))
   or exists (select 1 from public.messages g where g.sender_id = profiles.id and g.client_id in (select public.my_client_ids()))');
select public._policy('profiles','profiles_update','update',
  'id = auth.uid() or public.is_owner()', 'id = auth.uid() or public.is_owner()');
select public._policy('profiles','profiles_insert','insert', null, 'public.is_owner()');
select public._policy('profiles','profiles_delete','delete','public.is_owner() and id <> auth.uid()');

select public._policy('user_roles','user_roles_select','select','user_id = auth.uid() or public.can(''staff'')');
select public._policy('user_roles','user_roles_write','all','public.is_owner()','public.is_owner()');

select public._policy('settings','settings_select','select','public.is_staff() or key in (''company'',''currency'')');
select public._policy('settings','settings_write','all','public.is_owner()','public.is_owner()');

select public._policy('notifications','notifications_select','select','user_id = auth.uid()');
select public._policy('notifications','notifications_update','update','user_id = auth.uid()','user_id = auth.uid()');
select public._policy('notifications','notifications_delete','delete','user_id = auth.uid()');

select public._policy('audit_log','audit_select','select','public.can(''audit'')');
-- no insert/update/delete policies: rows are written only by the audit trigger.

-- doc_counters: no policies (only next_doc_no, a definer function, touches it).

select public._policy('approval_rules','approval_rules_select','select','public.is_staff()');
select public._policy('approval_rules','approval_rules_write','all','public.is_owner()','public.is_owner()');

select public._policy('approvals','approvals_select','select','public.can_see_approval_group(request_group)');
-- no write policies: request_approval / decide_approval / cancel_approval do the writes.

-- ---------------------------------------------------------------- MARKETING / CRM

select public._policy('campaigns','campaigns_select','select','public.can(''marketing'')');
select public._policy('campaigns','campaigns_write','all','public.can(''marketing'', true)','public.can(''marketing'', true)');

select public._policy('leads','leads_select','select','public.can(''crm'') or assigned_to = auth.uid()');
select public._policy('leads','leads_insert','insert', null, 'public.can(''crm'', true)');
select public._policy('leads','leads_update','update','public.can(''crm'', true) or assigned_to = auth.uid()','public.can(''crm'', true) or assigned_to = auth.uid()');
select public._policy('leads','leads_delete','delete','public.is_management()');

select public._policy('follow_ups','follow_ups_select','select','public.can(''crm'') or assigned_to = auth.uid()');
select public._policy('follow_ups','follow_ups_insert','insert', null, 'public.can(''crm'', true)');
select public._policy('follow_ups','follow_ups_update','update','public.can(''crm'', true) or assigned_to = auth.uid()','public.can(''crm'', true) or assigned_to = auth.uid()');
select public._policy('follow_ups','follow_ups_delete','delete','public.can(''crm'', true)');

select public._policy('clients','clients_select','select',
  'public.can(''crm'') or public.can_all(''finance'') or id in (select public.my_client_ids())
   or exists (select 1 from public.projects p where p.client_id = clients.id and public.can_project(''projects'', p.id))');
select public._policy('clients','clients_insert','insert', null, 'public.can(''crm'', true)');
select public._policy('clients','clients_update','update','public.can(''crm'', true)','public.can(''crm'', true)');
select public._policy('clients','clients_delete','delete','public.is_management()');

select public._policy('contracts','contracts_select','select',
  'public.can_project(''finance'', project_id) or public.can(''crm'') or public.is_project_client(project_id)');
select public._policy('contracts','contracts_insert','insert', null, 'public.can_all(''finance'', true) or public.can(''crm'', true)');
select public._policy('contracts','contracts_update','update','public.can_all(''finance'', true) or public.can(''crm'', true)','public.can_all(''finance'', true) or public.can(''crm'', true)');
select public._policy('contracts','contracts_delete','delete','public.is_management()');

select public._policy('messages','messages_select','select',
  'client_id in (select public.my_client_ids()) or public.can(''crm'')
   or (project_id is not null and public.is_project_member(project_id))');
select public._policy('messages','messages_insert','insert', null,
  'sender_id = auth.uid() and (
     (client_id in (select public.my_client_ids()) and (project_id is null or public.is_project_client(project_id)))
     or public.can(''crm'', true)
     or (project_id is not null and public.is_project_member(project_id)))');
select public._policy('messages','messages_update','update',
  'sender_id = auth.uid() or client_id in (select public.my_client_ids()) or public.can(''crm'', true)',
  'sender_id = auth.uid() or client_id in (select public.my_client_ids()) or public.can(''crm'', true)');

do $$ declare t text; begin
  foreach t in array array['complaints','warranty_claims'] loop
    perform public._policy(t, t||'_select','select',
      'client_id in (select public.my_client_ids()) or public.can(''crm'') or assigned_to = auth.uid()
       or (project_id is not null and public.can_project(''projects'', project_id))');
    perform public._policy(t, t||'_insert','insert', null,
      '(client_id in (select public.my_client_ids()) and (project_id is null or public.is_project_client(project_id)))
       or public.can(''crm'', true)');
    perform public._policy(t, t||'_update','update',
      'public.can(''crm'', true) or assigned_to = auth.uid() or (project_id is not null and public.can_project(''projects'', project_id, true))',
      'public.can(''crm'', true) or assigned_to = auth.uid() or (project_id is not null and public.can_project(''projects'', project_id, true))');
    perform public._policy(t, t||'_delete','delete','public.is_management()');
  end loop;
end $$;

-- ---------------------------------------------------------------- PROJECTS

select public._policy('projects','projects_select','select','public.can_project(''projects'', id) or public.is_project_client(id)');
select public._policy('projects','projects_insert','insert', null, 'public.can_all(''projects'', true)');
select public._policy('projects','projects_update','update','public.can_project(''projects'', id, true)','public.can_project(''projects'', id, true)');
select public._policy('projects','projects_delete','delete','public.is_owner()');

select public._policy('stages','stages_select','select','public.can_project(''projects'', project_id) or public.is_project_client(project_id)');
select public._policy('stages','stages_insert','insert', null, 'public.can_project(''projects'', project_id, true)');
select public._policy('stages','stages_update','update','public.can_project(''projects'', project_id, true)','public.can_project(''projects'', project_id, true)');
select public._policy('stages','stages_delete','delete','public.can_project(''projects'', project_id, true)');

select public._policy('project_members','pm_select','select','public.can_project(''projects'', project_id) or user_id = auth.uid()');
select public._policy('project_members','pm_write','all',
  'public.can_all(''projects'', true) or exists (select 1 from public.projects p where p.id = project_id and p.manager_id = auth.uid())',
  'public.can_all(''projects'', true) or exists (select 1 from public.projects p where p.id = project_id and p.manager_id = auth.uid())');

select public._policy('drawings','drawings_select','select',
  'public.can_project(''design'', project_id)
   or (public.is_project_client(project_id) and status in (''submitted'',''approved''))');
select public._policy('drawings','drawings_insert','insert', null, 'public.can_project(''design'', project_id, true) and uploaded_by = auth.uid()');
select public._policy('drawings','drawings_update','update',
  'public.can_project(''design'', project_id, true) and (locked_at is null or public.is_owner())',
  'public.can_project(''design'', project_id, true)');
select public._policy('drawings','drawings_delete','delete','public.is_management()');

select public._policy('change_requests','cr_select','select',
  'public.can_project(''design'', project_id) or public.can_project(''boq'', project_id)
   or public.can_project(''projects'', project_id) or public.is_project_client(project_id)');
select public._policy('change_requests','cr_insert','insert', null,
  'requested_by = auth.uid() and (public.can_project(''design'', project_id, true)
   or public.can_project(''projects'', project_id, true) or public.is_project_client(project_id))');
select public._policy('change_requests','cr_update','update',
  'public.can_project(''design'', project_id, true) or public.can_project(''boq'', project_id, true)',
  'public.can_project(''design'', project_id, true) or public.can_project(''boq'', project_id, true)');
select public._policy('change_requests','cr_delete','delete','public.is_management()');

select public._policy('boq_items','boq_select','select','public.can_project(''boq'', project_id)');
select public._policy('boq_items','boq_insert','insert', null, 'public.can_project(''boq'', project_id, true) and prepared_by = auth.uid()');
select public._policy('boq_items','boq_update','update','public.can_project(''boq'', project_id, true) and status <> ''approved''','public.can_project(''boq'', project_id, true)');
select public._policy('boq_items','boq_delete','delete','public.can_project(''boq'', project_id, true) and status = ''draft''');

-- ---------------------------------------------------------------- PROCUREMENT

select public._policy('suppliers','suppliers_select','select','public.can(''procurement'') or public.can(''finance'') or public.can(''inventory'')');
select public._policy('suppliers','suppliers_insert','insert', null, 'public.can_all(''procurement'', true)');
select public._policy('suppliers','suppliers_update','update','public.can_all(''procurement'', true)','public.can_all(''procurement'', true)');
select public._policy('suppliers','suppliers_delete','delete','public.is_management()');

select public._policy('material_requests','mr_select','select',
  'public.can_project(''procurement'', project_id) or public.can_project(''site'', project_id) or public.can_all(''inventory'')');
select public._policy('material_requests','mr_insert','insert', null,
  'requested_by = auth.uid() and (public.can_project(''procurement'', project_id, true) or public.can_project(''site'', project_id, true))');
select public._policy('material_requests','mr_update','update',
  'public.can_project(''procurement'', project_id, true) or public.can_all(''inventory'', true)',
  'public.can_project(''procurement'', project_id, true) or public.can_all(''inventory'', true)');
select public._policy('material_requests','mr_delete','delete',
  'public.is_management() or (requested_by = auth.uid() and status = ''submitted'')');

select public._policy('request_items','ri_select','select',
  'exists (select 1 from public.material_requests mr where mr.id = request_id)');
select public._policy('request_items','ri_write','all',
  'exists (select 1 from public.material_requests mr where mr.id = request_id and (
     public.can_project(''procurement'', mr.project_id, true) or public.can_all(''inventory'', true)
     or (mr.requested_by = auth.uid() and mr.status = ''submitted'')))',
  'exists (select 1 from public.material_requests mr where mr.id = request_id and (
     public.can_project(''procurement'', mr.project_id, true) or public.can_all(''inventory'', true)
     or (mr.requested_by = auth.uid() and mr.status = ''submitted'')))');

select public._policy('quotes','quotes_select','select',
  'public.can_all(''procurement'') or public.can(''finance'')
   or exists (select 1 from public.material_requests mr where mr.id = request_id and public.can_project(''procurement'', mr.project_id))');
select public._policy('quotes','quotes_write','all','public.can_all(''procurement'', true)','public.can_all(''procurement'', true)');

select public._policy('purchase_orders','po_select','select',
  'public.can_all(''procurement'') or public.can(''finance'') or public.can_all(''inventory'')
   or (project_id is not null and public.can_project(''procurement'', project_id))');
select public._policy('purchase_orders','po_insert','insert', null, 'public.can_all(''procurement'', true) and created_by = auth.uid()');
select public._policy('purchase_orders','po_update','update',
  'public.can_all(''procurement'', true) or public.can_all(''inventory'', true)',
  'public.can_all(''procurement'', true) or public.can_all(''inventory'', true)');
select public._policy('purchase_orders','po_delete','delete','public.is_management()');

select public._policy('supplier_payments','sp_select','select','public.can(''finance'') or public.can_all(''procurement'')');
select public._policy('supplier_payments','sp_insert','insert', null, 'public.can_all(''finance'', true) and recorded_by = auth.uid()');
select public._policy('supplier_payments','sp_update','update','public.can_all(''finance'', true)','public.can_all(''finance'', true)');
select public._policy('supplier_payments','sp_delete','delete','public.is_owner()');

-- ---------------------------------------------------------------- INVENTORY

select public._policy('inventory_items','inv_select','select','public.can(''inventory'') or public.can(''procurement'') or public.can(''boq'')');
select public._policy('inventory_items','inv_insert','insert', null, 'public.can_all(''inventory'', true) or public.can_all(''procurement'', true)');
select public._policy('inventory_items','inv_update','update','public.can_all(''inventory'', true) or public.can_all(''procurement'', true)','public.can_all(''inventory'', true) or public.can_all(''procurement'', true)');
select public._policy('inventory_items','inv_delete','delete','public.is_management()');

select public._policy('stock_movements','sm_select','select',
  'public.can_all(''inventory'') or public.can_all(''procurement'') or public.can(''finance'')
   or (project_id is not null and (public.can_project(''inventory'', project_id) or public.can_project(''site'', project_id)))');
select public._policy('stock_movements','sm_insert','insert', null, 'public.can_all(''inventory'', true) and recorded_by = auth.uid()');
select public._policy('stock_movements','sm_update','update','public.can_all(''inventory'', true)','public.can_all(''inventory'', true)');
select public._policy('stock_movements','sm_delete','delete','public.is_owner()');

-- ---------------------------------------------------------------- SITE

select public._policy('daily_reports','dr_select','select',
  'public.can_project(''site'', project_id) or public.can_project(''projects'', project_id)
   or (visible_to_client and public.is_project_client(project_id))');
select public._policy('daily_reports','dr_insert','insert', null, 'author_id = auth.uid() and public.can_project(''site'', project_id, true)');
select public._policy('daily_reports','dr_update','update','public.can_project(''site'', project_id, true)','public.can_project(''site'', project_id, true)');
select public._policy('daily_reports','dr_delete','delete','public.is_management()');

select public._policy('labourers','lab_select','select','public.can(''site'') or public.can(''hr'') or public.can(''finance'')');
select public._policy('labourers','lab_write','all','public.can(''site'', true) or public.can_all(''hr'', true)','public.can(''site'', true) or public.can_all(''hr'', true)');

select public._policy('site_attendance','att_select','select',
  'public.can_project(''site'', project_id) or public.can_all(''hr'')
   or (employee_id is not null and employee_id = public.my_employee_id())');
select public._policy('site_attendance','att_insert','insert', null,
  'recorded_by = auth.uid() and (public.can_project(''site'', project_id, true)
   or (employee_id is not null and employee_id = public.my_employee_id()))');
select public._policy('site_attendance','att_update','update',
  'public.can_project(''site'', project_id, true) or public.can_all(''hr'', true)
   or (employee_id = public.my_employee_id() and recorded_by = auth.uid() and work_date = current_date)',
  'public.can_project(''site'', project_id, true) or public.can_all(''hr'', true)
   or (employee_id = public.my_employee_id() and recorded_by = auth.uid() and work_date = current_date)');
select public._policy('site_attendance','att_delete','delete','public.is_management()');

select public._policy('labour_payments','lp_select','select',
  'public.can_project(''site'', project_id) or public.can(''finance'') or public.can_all(''hr'')');
select public._policy('labour_payments','lp_insert','insert', null,
  'paid_by = auth.uid() and (public.can_all(''finance'', true) or public.can_project(''site'', project_id, true))');
select public._policy('labour_payments','lp_update','update','public.can_all(''finance'', true)','public.can_all(''finance'', true)');
select public._policy('labour_payments','lp_delete','delete','public.is_management()');

-- ---------------------------------------------------------------- HR

select public._policy('employees','emp_select','select','public.can(''hr'') or public.can(''payroll'') or user_id = auth.uid()');
select public._policy('employees','emp_insert','insert', null, 'public.can_all(''hr'', true)');
select public._policy('employees','emp_update','update','public.can_all(''hr'', true)','public.can_all(''hr'', true)');
select public._policy('employees','emp_delete','delete','public.is_owner()');

select public._policy('leave_requests','leave_select','select','public.can(''hr'') or employee_id = public.my_employee_id()');
select public._policy('leave_requests','leave_insert','insert', null,
  'public.can_all(''hr'', true) or (employee_id = public.my_employee_id() and status = ''pending'')');
select public._policy('leave_requests','leave_update','update',
  'public.can_all(''hr'', true) or (employee_id = public.my_employee_id() and status = ''pending'')',
  'public.can_all(''hr'', true) or (employee_id = public.my_employee_id() and status in (''pending'',''cancelled''))');
select public._policy('leave_requests','leave_delete','delete','public.is_management()');

select public._policy('payroll','payroll_select','select','public.can(''payroll'') or employee_id = public.my_employee_id()');
select public._policy('payroll','payroll_write','all','public.can_all(''payroll'', true)','public.can_all(''payroll'', true)');

-- ---------------------------------------------------------------- ACCOUNTING

select public._policy('chart_of_accounts','coa_select','select','public.can(''accounting'') or public.can(''finance'')');
select public._policy('chart_of_accounts','coa_write','all','public.can_all(''accounting'', true)','public.can_all(''accounting'', true)');

select public._policy('bank_accounts','bank_select','select','public.can(''accounting'') or public.can_all(''finance'')');
select public._policy('bank_accounts','bank_write','all','public.can_all(''accounting'', true)','public.can_all(''accounting'', true)');

select public._policy('journal_entries','je_select','select','public.can(''accounting'')');
select public._policy('journal_entries','je_insert','insert', null, 'public.can_all(''accounting'', true)');
select public._policy('journal_entries','je_update','update','public.can_all(''accounting'', true)','public.can_all(''accounting'', true)');
select public._policy('journal_entries','je_delete','delete','public.is_owner() and status = ''draft''');

select public._policy('journal_lines','jl_select','select','public.can(''accounting'')');
select public._policy('journal_lines','jl_write','all','public.can_all(''accounting'', true)','public.can_all(''accounting'', true)');

-- ---------------------------------------------------------------- FINANCE

select public._policy('invoices','inv_select','select',
  'public.can_project(''finance'', project_id) or (client_id in (select public.my_client_ids()) and status <> ''draft'')');
select public._policy('invoices','inv_insert','insert', null, 'public.can_all(''finance'', true)');
select public._policy('invoices','inv_update','update','public.can_all(''finance'', true)','public.can_all(''finance'', true)');
select public._policy('invoices','inv_delete','delete','public.is_owner() and status = ''draft''');

select public._policy('payments','pay_select','select',
  'public.can_project(''finance'', project_id) or client_id in (select public.my_client_ids())');
select public._policy('payments','pay_insert','insert', null, 'public.can_all(''finance'', true)');
select public._policy('payments','pay_update','update','public.can_all(''finance'', true)','public.can_all(''finance'', true)');
select public._policy('payments','pay_delete','delete','public.is_owner() and status = ''pending''');

select public._policy('receipts','rct_select','select',
  'public.can(''finance'') or exists (select 1 from public.payments p where p.id = payment_id and p.client_id in (select public.my_client_ids()))');
select public._policy('receipts','rct_insert','insert', null, 'public.can_all(''finance'', true) and issued_by = auth.uid()');
select public._policy('receipts','rct_update','update','public.is_owner()','public.is_owner()');

select public._policy('expenses','exp_select','select',
  'public.can(''accounting'') or public.can_all(''finance'') or (project_id is not null and public.can_project(''finance'', project_id))
   or recorded_by = auth.uid()');
select public._policy('expenses','exp_insert','insert', null,
  'recorded_by = auth.uid() and (public.can(''accounting'', true)
   or (project_id is not null and public.can_project(''site'', project_id, true)))');
select public._policy('expenses','exp_update','update','public.can_all(''finance'', true)','public.can_all(''finance'', true)');
select public._policy('expenses','exp_delete','delete','public.is_management() or (recorded_by = auth.uid() and status = ''pending'')');

select public._policy('rent_payments','rent_select','select','public.can(''real_estate'') or public.can(''finance'')
   or exists (select 1 from public.rental_agreements ra join public.tenants t on t.id = ra.tenant_id
              where ra.id = rental_agreement_id and t.user_id = auth.uid())');
select public._policy('rent_payments','rent_write','all',
  'public.can_all(''real_estate'', true) or public.can_all(''finance'', true)',
  'public.can_all(''real_estate'', true) or public.can_all(''finance'', true)');

-- ---------------------------------------------------------------- REAL ESTATE

do $$ declare t text; begin
  foreach t in array array['properties','property_units'] loop
    perform public._policy(t, t||'_select','select','public.can(''real_estate'') or public.can(''marketing'') or public.can(''crm'')');
    perform public._policy(t, t||'_write','all','public.can_all(''real_estate'', true)','public.can_all(''real_estate'', true)');
  end loop;
  foreach t in array array['tenants','buyers'] loop
    perform public._policy(t, t||'_select','select','public.can(''real_estate'') or public.can_all(''finance'') or user_id = auth.uid()');
    perform public._policy(t, t||'_write','all','public.can_all(''real_estate'', true)','public.can_all(''real_estate'', true)');
  end loop;
end $$;

select public._policy('rental_agreements','ra_select','select',
  'public.can(''real_estate'') or public.can_all(''finance'')
   or exists (select 1 from public.tenants t where t.id = tenant_id and t.user_id = auth.uid())');
select public._policy('rental_agreements','ra_write','all','public.can_all(''real_estate'', true)','public.can_all(''real_estate'', true)');

select public._policy('sale_agreements','sa_select','select',
  'public.can(''real_estate'') or public.can_all(''finance'')
   or exists (select 1 from public.buyers b where b.id = buyer_id and b.user_id = auth.uid())');
select public._policy('sale_agreements','sa_write','all','public.can_all(''real_estate'', true)','public.can_all(''real_estate'', true)');

select public._policy('viewings','view_select','select','public.can(''real_estate'') or public.can(''crm'') or agent_id = auth.uid()');
select public._policy('viewings','view_write','all',
  'public.can(''real_estate'', true) or public.can(''crm'', true) or agent_id = auth.uid()',
  'public.can(''real_estate'', true) or public.can(''crm'', true) or agent_id = auth.uid()');

-- ---------------------------------------------------------------- DOCUMENTS

select public._policy('documents','doc_select','select','public.can_see_document(id)');
select public._policy('documents','doc_insert','insert', null,
  'created_by = auth.uid() and public.can(''documents'', true)
   and (project_id is null or public.can_project(''documents'', project_id, true))');
select public._policy('documents','doc_update','update','public.can_edit_document(id)','public.can_edit_document(id)');
select public._policy('documents','doc_delete','delete','public.is_management() or (created_by = auth.uid() and public.is_staff())');

select public._policy('document_versions','dv_select','select','public.can_see_document(document_id)');
select public._policy('document_versions','dv_insert','insert', null, 'uploaded_by = auth.uid() and public.can_edit_document(document_id)');
select public._policy('document_versions','dv_delete','delete','public.is_management()');

select public._policy('document_access','da_select','select','public.can_see_document(document_id)');
select public._policy('document_access','da_write','all','public.can_edit_document(document_id)','public.can_edit_document(document_id)');

-- ---------------------------------------------------------------- function privileges
-- Internal functions must not be callable from the browser (PostgREST /rpc).

do $$
declare f text;
begin
  foreach f in array array[
    'public._ensure_enum(text, text[])',
    'public._policy(text, text, text, text, text)',
    'public._std_triggers(text, boolean)',
    'public.handle_new_auth_user()',
    'public.notify(uuid, text, text, text, text, text, uuid)',
    'public.notify_role(text, text, text, text, text, text, uuid, uuid)',
    'public._notify_step(uuid)',
    'public._apply_approval_outcome(uuid, boolean)',
    'public._entity_amount(text, uuid)',
    'public._entity_exists(text, uuid)',
    'public._entity_project(text, uuid)',
    'public.approval_step_candidates(uuid)',
    'public.post_journal(date, text, text, uuid, jsonb)',
    'public.void_journal_for(text, uuid)',
    'public.refresh_invoice(uuid)',
    'public.mark_overdue_invoices()',
    'public.user_has_role(uuid, text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $$;

-- Views: invoker views follow the RLS of their tables; keep anon out entirely.
revoke all on public.approval_requests, public.low_stock_items, public.account_balances, public.project_summary from anon;
grant select on public.approval_requests, public.low_stock_items, public.account_balances, public.project_summary to authenticated;

-- Make sure the signed-in role has table privileges (RLS then filters rows).
grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
revoke all on public.doc_counters from authenticated, anon;
revoke insert, update, delete on public.audit_log from authenticated;

-- >>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>> 20261127000500_storage.sql
-- ============================================================================
-- Hangool ERP · 0500 · Storage buckets (all private) and their access rules.
--
-- Path conventions (first folder decides access):
--   drawings/<project_id>/<file>                 -> design area of that project
--   project-photos/<project_id>/<file>           -> site / projects area of that project
--   documents/<document_id>/<version>-<file>     -> whoever can see / edit that document
-- Files are served with signed URLs only. Safe to re-run.
-- ============================================================================

insert into storage.buckets (id, name, public, file_size_limit)
values ('documents', 'documents', false, 52428800),
       ('project-photos', 'project-photos', false, 20971520),
       ('drawings', 'drawings', false, 104857600)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

create or replace function public.try_uuid(p text) returns uuid
language plpgsql immutable as $$
begin
  return p::uuid;
exception when others then
  return null;
end $$;

create or replace function public.storage_first_folder(p_name text) returns uuid
language sql immutable as $$ select public.try_uuid(split_part(p_name, '/', 1)) $$;

create or replace function public._storage_policy(pol text, cmd text, using_expr text, check_expr text)
returns void language plpgsql as $$
begin
  execute format('drop policy if exists %I on storage.objects', pol);
  execute format('create policy %I on storage.objects for %s to authenticated %s %s', pol, cmd,
    case when using_expr is not null then 'using (' || using_expr || ')' else '' end,
    case when check_expr is not null then 'with check (' || check_expr || ')' else '' end);
end $$;

-- drawings
select public._storage_policy('erp_drawings_read', 'select',
  $p$bucket_id = 'drawings' and (
     public.can_project('design', public.storage_first_folder(name))
     or exists (select 1 from public.drawings d
                where d.storage_path = storage.objects.name and d.status in ('submitted','approved')
                  and public.is_project_client(d.project_id)))$p$, null);
select public._storage_policy('erp_drawings_insert', 'insert', null,
  $p$bucket_id = 'drawings' and public.can_project('design', public.storage_first_folder(name), true)$p$);
select public._storage_policy('erp_drawings_delete', 'delete',
  $p$bucket_id = 'drawings' and public.is_management()$p$, null);

-- project photos
select public._storage_policy('erp_photos_read', 'select',
  $p$bucket_id = 'project-photos' and (
     public.can_project('site', public.storage_first_folder(name))
     or public.can_project('projects', public.storage_first_folder(name))
     or exists (select 1 from public.daily_reports r
                where r.visible_to_client and storage.objects.name = any(r.photo_paths)
                  and public.is_project_client(r.project_id)))$p$, null);
select public._storage_policy('erp_photos_insert', 'insert', null,
  $p$bucket_id = 'project-photos' and (
     public.can_project('site', public.storage_first_folder(name), true)
     or public.can_project('projects', public.storage_first_folder(name), true))$p$);
select public._storage_policy('erp_photos_delete', 'delete',
  $p$bucket_id = 'project-photos' and public.is_management()$p$, null);

-- documents
select public._storage_policy('erp_documents_read', 'select',
  $p$bucket_id = 'documents' and public.can_see_document(public.storage_first_folder(name))$p$, null);
select public._storage_policy('erp_documents_insert', 'insert', null,
  $p$bucket_id = 'documents' and public.can_edit_document(public.storage_first_folder(name))$p$);
select public._storage_policy('erp_documents_delete', 'delete',
  $p$bucket_id = 'documents' and public.is_management()$p$, null);

revoke all on function public._storage_policy(text, text, text, text) from public, anon, authenticated;

-- >>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>> 20261127000600_admin.sql
-- ============================================================================
-- Hangool ERP · 0600 · Owner admin helpers (Staff & Roles screen). Safe to re-run.
-- ============================================================================

-- Everyone with a login, their active roles, 2FA and sign-in info. Owner only.
create or replace function public.admin_staff_list()
returns table (
  id uuid, full_name text, email text, phone text, is_active boolean,
  created_at timestamptz, last_sign_in_at timestamptz, invited_at timestamptz,
  roles text[], has_2fa boolean, client_id uuid, client_name text
)
language plpgsql stable security definer set search_path = public, auth as $$
begin
  if not public.is_owner() then
    raise exception 'Only the owner can manage staff';
  end if;
  return query
  select p.id, p.full_name, p.email, p.phone, p.is_active, p.created_at,
         u.last_sign_in_at, u.invited_at,
         coalesce((select array_agg(r.code order by r.code) from public.user_roles ur
                   join public.roles r on r.id = ur.role_id
                   where ur.user_id = p.id and ur.revoked_at is null), '{}'),
         exists (select 1 from auth.mfa_factors f where f.user_id = p.id and f.status = 'verified'),
         c.id, c.name
  from public.profiles p
  left join auth.users u on u.id = p.id
  left join public.clients c on c.user_id = p.id
  order by p.full_name;
end $$;

revoke all on function public.admin_staff_list() from public, anon;
grant execute on function public.admin_staff_list() to authenticated;

-- Give or remove one role (owner only; audit records the owner as actor).
create or replace function public.admin_set_role(p_user uuid, p_role text, p_on boolean)
returns void language plpgsql security definer set search_path = public as $$
declare v_role uuid;
begin
  if not public.is_owner() then raise exception 'Only the owner can change roles'; end if;
  select id into v_role from public.roles where code = p_role;
  if v_role is null then raise exception 'Unknown role %', p_role; end if;
  if p_on then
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

-- >>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>> 20261203000700_client_portal.sql
-- ============================================================================
-- Hangool ERP · 0700 · Client portal. Safe to re-run.
--   * project_photos: site photos staff upload; clients see the shared ones of their own projects
--   * complaints become "client requests": kind + staff reply; clients may only create open,
--     unanswered requests; owner + general manager are notified of new requests
--   * receipts.document_id: the uploaded receipt file (a document shared with the client)
--   * profiles.must_change_password: set when staff create an account with a temporary password
-- ============================================================================

-- ---------------------------------------------------------------- site photos
create table if not exists public.project_photos (
  id                uuid primary key default gen_random_uuid(),
  project_id        uuid not null references public.projects(id) on delete cascade,
  storage_path      text not null unique,          -- path in the 'project-photos' bucket: <project_id>/<file>
  caption           text,
  taken_at          date not null default current_date,
  visible_to_client boolean not null default true,
  uploaded_by       uuid not null references public.profiles(id),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  check (split_part(storage_path, '/', 1) = project_id::text)
);
create index if not exists project_photos_project_idx on public.project_photos (project_id, taken_at desc);
select public._std_triggers('project_photos');
alter table public.project_photos enable row level security;

select public._policy('project_photos','photos_select','select',
  'public.can_project(''site'', project_id) or public.can_project(''projects'', project_id)
   or (visible_to_client and public.is_project_client(project_id))');
select public._policy('project_photos','photos_insert','insert', null,
  'uploaded_by = auth.uid() and (public.can_project(''site'', project_id, true) or public.can_project(''projects'', project_id, true))');
select public._policy('project_photos','photos_update','update',
  'public.can_project(''site'', project_id, true) or public.can_project(''projects'', project_id, true)',
  'public.can_project(''site'', project_id, true) or public.can_project(''projects'', project_id, true)');
select public._policy('project_photos','photos_delete','delete',
  'public.can_project(''site'', project_id, true) or public.can_project(''projects'', project_id, true)');
grant select, insert, update, delete on public.project_photos to authenticated;

-- Clients may read a photo file only if it is a shared photo of their own project.
select public._storage_policy('erp_photos_read', 'select',
  $p$bucket_id = 'project-photos' and (
     public.can_project('site', public.storage_first_folder(name))
     or public.can_project('projects', public.storage_first_folder(name))
     or exists (select 1 from public.project_photos ph
                where ph.storage_path = storage.objects.name and ph.visible_to_client
                  and public.is_project_client(ph.project_id))
     or exists (select 1 from public.daily_reports r
                where r.visible_to_client and storage.objects.name = any(r.photo_paths)
                  and public.is_project_client(r.project_id)))$p$, null);
select public._storage_policy('erp_photos_delete', 'delete',
  $p$bucket_id = 'project-photos' and (
     public.is_management()
     or public.can_project('site', public.storage_first_folder(name), true)
     or public.can_project('projects', public.storage_first_folder(name), true))$p$, null);

-- ---------------------------------------------------------------- client requests (complaints table)
select public._ensure_enum('request_kind', array['question','change_request','complaint']);
alter table public.complaints add column if not exists kind public.request_kind not null default 'question';
alter table public.complaints add column if not exists staff_reply text;
alter table public.complaints add column if not exists replied_at timestamptz;
alter table public.complaints add column if not exists replied_by uuid references public.profiles(id);
create index if not exists complaints_client_idx on public.complaints (client_id, created_at desc);

-- Clients create only open, unanswered, unassigned requests on their own projects; staff as before.
select public._policy('complaints','complaints_insert','insert', null,
  '(client_id in (select public.my_client_ids())
     and (project_id is null or public.is_project_client(project_id))
     and status = ''open'' and staff_reply is null and replied_at is null and replied_by is null and assigned_to is null)
   or public.can(''crm'', true)');

-- New request -> notify owner and general manager (not the person who created it).
create or replace function public.notify_new_client_request()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_client text;
begin
  select name into v_client from public.clients where id = new.client_id;
  perform public.notify_role(r, 'New client request: ' || new.subject,
            coalesce(v_client, '') || ' · ' || left(new.description, 140),
            '/owner/requests?id=' || new.id, 'request', 'complaints', new.id, auth.uid())
  from unnest(array['owner','general_manager']) r;
  return null;
end $$;
drop trigger if exists notify_new_client_request on public.complaints;
create trigger notify_new_client_request after insert on public.complaints
  for each row execute function public.notify_new_client_request();
revoke all on function public.notify_new_client_request() from public, anon, authenticated;

-- ---------------------------------------------------------------- receipt files
alter table public.receipts add column if not exists document_id uuid references public.documents(id) on delete set null;

-- ---------------------------------------------------------------- temporary passwords
alter table public.profiles add column if not exists must_change_password boolean not null default false;

-- Only the owner may activate / deactivate, nobody changes their email here, and only the owner may
-- turn "must change password" on (the person can turn it off after choosing a new password).
create or replace function public.guard_profile_update()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_owner() then
    if new.is_active is distinct from old.is_active then
      raise exception 'Only the owner can activate or deactivate staff';
    end if;
    if new.email is distinct from old.email then
      raise exception 'Email is changed through the login account, not the profile';
    end if;
    if new.must_change_password and not old.must_change_password then
      raise exception 'Only the owner can require a password change';
    end if;
  end if;
  return new;
end $$;

-- >>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>> 20261204000800_staff_portals.sql
-- ============================================================================
-- Hangool ERP · 0800 · Finance and General Manager portals. Safe to re-run.
--
--   * General manager: read-only for money (finance, accounting), site, HR, procurement,
--     inventory, marketing and real estate; no payroll; still edits projects and requests.
--   * Settings: staff read only a short list of keys; everything else is owner-only.
--   * Expenses: attachment (document_id); record_expense() applies the expense approval limit;
--     only the owner deletes expenses (or the recorder, while pending); amounts lock once recorded.
--   * Approvals: the general manager may decide owner steps up to manager_approval_limit.
--   * Finance may attach receipt / expense files to any project and see them.
-- ============================================================================

-- ---------------------------------------------------------------- general manager rights
update public.role_permissions set can_write = false
 where role_code = 'general_manager'
   and area in ('finance','accounting','site','hr','procurement','inventory','marketing','real_estate','staff','settings','audit','reports');
delete from public.role_permissions where role_code = 'general_manager' and area = 'payroll';

-- ---------------------------------------------------------------- settings
insert into public.settings (key, value) values
  ('expense_approval_limit', '1000'),
  ('manager_approval_limit', '2000')
on conflict (key) do nothing;

-- Owner reads every key; other staff a fixed list; clients only company and currency.
select public._policy('settings','settings_select','select',
  'public.is_owner() or key in (''company'',''currency'')
   or (public.is_staff() and key in (''require_staff_2fa'',''payment_two_approval_threshold'',''default_stage_names'',
                                     ''expense_approval_limit'',''manager_approval_limit''))');

-- ---------------------------------------------------------------- expenses
alter table public.expenses add column if not exists document_id uuid references public.documents(id) on delete set null;

select public._policy('expenses','exp_delete','delete',
  'public.is_owner() or (recorded_by = auth.uid() and status = ''pending'')');

-- What was recorded (amount, category, project, date) cannot be changed later, except by the owner.
create or replace function public.guard_expense_amount()
returns trigger language plpgsql as $$
begin
  if auth.uid() is not null and not public.is_owner()
     and (new.amount is distinct from old.amount or new.account_id is distinct from old.account_id
          or new.project_id is distinct from old.project_id or new.expense_date is distinct from old.expense_date
          or new.recorded_by is distinct from old.recorded_by) then
    raise exception 'A recorded expense cannot be changed; ask the owner';
  end if;
  return new;
end $$;
drop trigger if exists guard_expense_amount on public.expenses;
create trigger guard_expense_amount before update on public.expenses
  for each row execute function public.guard_expense_amount();

-- Record an expense. At or below expense_approval_limit (or recorded by the owner) it is paid at once;
-- above it, it waits for the owner in the Approvals Center. Returns the expense id.
create or replace function public.record_expense(
  p_date date, p_account uuid, p_project uuid, p_description text, p_amount numeric,
  p_method public.payment_method default 'cash', p_document uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_id uuid;
  v_limit numeric := public.setting_num('expense_approval_limit', 1000);
  v_group uuid := gen_random_uuid();
begin
  if v_user is null then raise exception 'Not signed in'; end if;
  if not coalesce(public.can('accounting', true) or public.can_all('finance', true), false) then
    raise exception 'Only Finance can record expenses';
  end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Amount must be more than 0'; end if;
  if coalesce(trim(p_description), '') = '' then raise exception 'Please describe the expense'; end if;
  if not exists (select 1 from public.chart_of_accounts where id = p_account and type = 'expense' and is_active) then
    raise exception 'Choose an expense category';
  end if;
  if p_project is not null and not exists (select 1 from public.projects where id = p_project) then
    raise exception 'Project not found';
  end if;
  if p_document is not null and not public.can_edit_document(p_document) then
    raise exception 'Attachment not found';
  end if;

  insert into public.expenses (expense_date, account_id, project_id, description, amount, method, status, recorded_by, document_id)
  values (coalesce(p_date, current_date), p_account, p_project, trim(p_description), p_amount, p_method, 'pending', v_user, p_document)
  returning id into v_id;

  if public.is_owner() or p_amount <= v_limit then
    perform set_config('app.approval_engine', 'on', true);
    update public.expenses set status = 'approved' where id = v_id;
    update public.expenses set status = 'paid' where id = v_id;
    perform set_config('app.approval_engine', 'off', true);
  else
    insert into public.approvals (request_group, approval_type, entity_table, entity_id, title, link,
                                  step_order, required_role_id, requested_by, amount)
    values (v_group, 'expense', 'expenses', v_id, 'Expense: ' || left(trim(p_description), 120), '/finance/expenses',
            1, (select id from public.roles where code = 'owner'), v_user, p_amount);
    perform public._notify_step(public.current_approval_step(v_group));
  end if;
  return v_id;
end $$;
revoke all on function public.record_expense(date, uuid, uuid, text, numeric, public.payment_method, uuid) from public, anon;
grant execute on function public.record_expense(date, uuid, uuid, text, numeric, public.payment_method, uuid) to authenticated;

-- Finance (and the owner) may run the overdue check now instead of waiting for the nightly job.
create or replace function public.finance_mark_overdue() returns int
language plpgsql security definer set search_path = public as $$
begin
  if not coalesce(public.can_all('finance', true), false) then raise exception 'Only Finance can do this'; end if;
  return public.mark_overdue_invoices();
end $$;
revoke all on function public.finance_mark_overdue() from public, anon;
grant execute on function public.finance_mark_overdue() to authenticated;

-- ---------------------------------------------------------------- receipt and expense files
-- Finance may upload receipt / expense files on any project (not other documents).
select public._policy('documents','doc_insert','insert', null,
  'created_by = auth.uid() and (
     (public.can(''documents'', true) and (project_id is null or public.can_project(''documents'', project_id, true)))
     or (public.can_all(''finance'', true) and category in (''receipt'',''expense'')))');

create or replace function public.can_see_document(p_doc uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.documents d
    where d.id = p_doc and (
         public.can_all('documents')
      or d.created_by = auth.uid()
      or (d.category in ('receipt','expense') and public.can_all('finance'))
      or (d.project_id is not null and public.can_project('documents', d.project_id))
      or (d.employee_id is not null and d.employee_id = public.my_employee_id())
      or exists (select 1 from public.document_access x where x.document_id = d.id and x.user_id = auth.uid())
      or exists (select 1 from public.document_access x join public.roles r on r.id = x.role_id
                 where x.document_id = d.id and public.has_role(r.code)
                   and (r.is_staff
                        or (d.project_id is not null and public.is_project_client(d.project_id))
                        or (d.client_id is not null and d.client_id in (select public.my_client_ids()))))
    ));
$$;

-- ---------------------------------------------------------------- approvals: general manager limit
-- True when this step is an owner step the general manager may also decide (amount within the limit).
create or replace function public.manager_may_decide(p_step uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.approvals a join public.roles r on r.id = a.required_role_id
    where a.id = p_step and r.code = 'owner'
      and public.setting_num('manager_approval_limit', 0) > 0
      and coalesce(a.amount, 0) <= public.setting_num('manager_approval_limit', 0));
$$;
revoke all on function public.manager_may_decide(uuid) from public, anon;
grant execute on function public.manager_may_decide(uuid) to authenticated;

create or replace function public.approval_step_candidates(p_step uuid) returns setof uuid
language sql stable security definer set search_path = public as $$
  with s as (
    select a.*, r.code as role_code, public._entity_project(a.entity_table, a.entity_id) as project_id
    from public.approvals a join public.roles r on r.id = a.required_role_id where a.id = p_step)
  select distinct ur.user_id
  from s
  join public.user_roles ur on ur.revoked_at is null
   and (ur.role_id = s.required_role_id
        or (ur.role_id = (select id from public.roles where code = 'general_manager') and public.manager_may_decide(s.id)))
  join public.profiles p on p.id = ur.user_id and p.is_active
  where ur.user_id <> s.requested_by
    and (not public._is_project_role(s.role_code) or s.project_id is null
         or exists (select 1 from public.projects pr where pr.id = s.project_id and pr.manager_id = ur.user_id)
         or exists (select 1 from public.project_members m where m.project_id = s.project_id and m.user_id = ur.user_id));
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
  if not public.has_role(v_role)
     and not (public.has_role('general_manager') and public.manager_may_decide(s.id)) then
    raise exception 'This step needs the % role', v_role;
  end if;
  if not exists (select 1 from public.approval_step_candidates(s.id) c where c = v_user) then
    raise exception 'Only the % assigned to this project can decide this step', replace(v_role, '_', ' ');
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

-- ---------------------------------------------------------------- invoices: issued means fixed
-- Once an invoice is issued it is in the ledger: amount, kind, project and client stay as they are
-- (cancel and issue a new one instead), and an invoice with money paid against it cannot be cancelled.
create or replace function public.guard_issued_invoice()
returns trigger language plpgsql as $$
begin
  if auth.uid() is null then return new; end if;
  if old.status <> 'draft' and (new.amount is distinct from old.amount or new.invoice_type is distinct from old.invoice_type
       or new.project_id is distinct from old.project_id or new.client_id is distinct from old.client_id) then
    raise exception 'An issued invoice cannot change its amount, kind, project or client; cancel it and issue a new one';
  end if;
  if new.status = 'cancelled' and old.status <> 'cancelled' and old.amount_paid > 0 then
    raise exception 'This invoice has payments; it cannot be cancelled';
  end if;
  if new.status = 'draft' and old.status <> 'draft' then
    raise exception 'An issued invoice cannot go back to draft';
  end if;
  return new;
end $$;
drop trigger if exists guard_issued_invoice on public.invoices;
create trigger guard_issued_invoice before update on public.invoices
  for each row execute function public.guard_issued_invoice();

-- >>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>> 20261205000900_procurement_inventory.sql
-- ============================================================================
-- Hangool ERP · 0900 · Procurement and Inventory portals. Safe to re-run.
--
--   * Purchase requests (material_requests): procurement, the general manager, the storekeeper and
--     site staff (their projects) create them; procurement reviews them.
--   * Purchase orders have line items. create_purchase_order() approves POs at or below the expense
--     approval limit at once; above it they wait in the Approvals Center (one owner step; the general
--     manager decides within manager_approval_limit).
--   * receive_purchase_order() (full or partial): stock in at the PO price (average cost updated),
--     Inventory / Accounts payable posted, and an approved supplier payable created for Finance to pay.
--   * Stock movements go through record_stock_movement() only: stock in (manual / return from site),
--     out to a project (Materials cost on that project / Inventory), transfers between projects, and
--     adjustments (owner approval above stock_adjust_approval_limit).
--   * Procurement: suppliers, requests and POs; inventory read-only. Storekeeper: items and movements;
--     POs read-only. General manager and Finance: read-only. Finance pays the payables.
-- ============================================================================

-- ---------------------------------------------------------------- new enum values
-- New enum values must be committed before they are used, hence the commit right after.
select public._ensure_enum('purchase_order_status', array['waiting','approved','ordered','partially_delivered','delivered','cancelled','rejected']);
select public._ensure_enum('stock_direction',  array['in','out','adjust','transfer']);
select public._ensure_enum('approval_type',   array['material_request','design','boq','stage_completion','change_request','payment','purchase','leave','expense','stock_adjustment']);
commit;

-- ---------------------------------------------------------------- columns and tables
alter table public.suppliers add column if not exists materials text;
alter table public.suppliers add column if not exists notes text;

alter table public.material_requests alter column stage_id drop not null;
alter table public.material_requests alter column project_id drop not null; -- null = for the warehouse

alter table public.purchase_orders add column if not exists notes text;

alter table public.inventory_items alter column sku set default public.next_doc_no('ITM');

alter table public.stock_movements add column if not exists from_project_id uuid references public.projects(id);
alter table public.stock_movements add column if not exists status text not null default 'applied';
do $$ begin
  alter table public.stock_movements add constraint stock_movements_status_check check (status in ('applied','pending','rejected'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.stock_movements add constraint stock_movements_transfer_check
    check (direction <> 'transfer' or (from_project_id is not null and project_id is not null and from_project_id <> project_id));
exception when duplicate_object then null; end $$;
create index if not exists stock_movements_po_idx on public.stock_movements (purchase_order_id);

create table if not exists public.purchase_order_items (
  id                uuid primary key default gen_random_uuid(),
  purchase_order_id uuid not null references public.purchase_orders(id) on delete cascade,
  item_id           uuid not null references public.inventory_items(id),
  quantity          numeric(14,3) not null check (quantity > 0),
  unit_price        numeric(12,2) not null check (unit_price >= 0),
  qty_received      numeric(14,3) not null default 0 check (qty_received >= 0),
  line_total        numeric(14,2) generated always as (round(quantity * unit_price, 2)) stored,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  check (qty_received <= quantity)
);
create index if not exists purchase_order_items_po_idx on public.purchase_order_items (purchase_order_id);
select public._std_triggers('purchase_order_items');
alter table public.purchase_order_items enable row level security;

-- ---------------------------------------------------------------- settings
insert into public.settings (key, value) values ('stock_adjust_approval_limit', '200')
on conflict (key) do nothing;

select public._policy('settings','settings_select','select',
  'public.is_owner() or key in (''company'',''currency'')
   or (public.is_staff() and key in (''require_staff_2fa'',''payment_two_approval_threshold'',''default_stage_names'',
                                     ''expense_approval_limit'',''manager_approval_limit'',''stock_adjust_approval_limit''))');

-- ---------------------------------------------------------------- approval rules
-- Purchases: one owner step (the general manager may decide it within manager_approval_limit).
update public.approval_rules set role_code = 'owner', only_above_threshold = false
 where approval_type = 'purchase' and step_order = 1;
delete from public.approval_rules where approval_type = 'purchase' and step_order > 1;
insert into public.approval_rules (approval_type, step_order, role_code, only_above_threshold) values
  ('stock_adjustment', 1, 'owner', false)
on conflict (approval_type, step_order) do nothing;

create or replace function public._approval_entity_ok(p_type public.approval_type, p_table text) returns boolean
language sql immutable as $$
  select p_table = any(case p_type
    when 'material_request' then array['material_requests']
    when 'design'           then array['drawings']
    when 'boq'              then array['boq']
    when 'stage_completion' then array['stages']
    when 'change_request'   then array['change_requests']
    when 'payment'          then array['supplier_payments','payments']
    when 'purchase'         then array['purchase_orders']
    when 'leave'            then array['leave_requests']
    when 'expense'          then array['expenses']
    when 'stock_adjustment' then array['stock_movements'] end);
$$;

create or replace function public._entity_amount(p_table text, p_id uuid) returns numeric
language plpgsql stable security definer set search_path = public as $$
declare v numeric;
begin
  case p_table
    when 'supplier_payments' then select amount into v from public.supplier_payments where id = p_id;
    when 'payments'          then select amount into v from public.payments where id = p_id;
    when 'expenses'          then select amount into v from public.expenses where id = p_id;
    when 'purchase_orders'   then select total_amount into v from public.purchase_orders where id = p_id;
    when 'change_requests'   then select cost_impact into v from public.change_requests where id = p_id;
    when 'boq'               then select sum(amount) into v from public.boq_items where project_id = p_id;
    when 'stock_movements'   then select round(abs(quantity) * coalesce(unit_cost, 0), 2) into v from public.stock_movements where id = p_id;
    else v := null;
  end case;
  return v;
end $$;

create or replace function public._entity_project(p_table text, p_id uuid) returns uuid
language plpgsql stable security definer set search_path = public as $$
declare v uuid;
begin
  case p_table
    when 'boq'               then v := p_id;
    when 'stages'            then select project_id into v from public.stages where id = p_id;
    when 'drawings'          then select project_id into v from public.drawings where id = p_id;
    when 'change_requests'   then select project_id into v from public.change_requests where id = p_id;
    when 'material_requests' then select project_id into v from public.material_requests where id = p_id;
    when 'purchase_orders'   then select project_id into v from public.purchase_orders where id = p_id;
    when 'expenses'          then select project_id into v from public.expenses where id = p_id;
    when 'payments'          then select project_id into v from public.payments where id = p_id;
    when 'stock_movements'   then select project_id into v from public.stock_movements where id = p_id;
    else v := null;
  end case;
  return v;
end $$;

create or replace function public._apply_approval_outcome(p_group uuid, p_approved boolean)
returns void language plpgsql security definer set search_path = public as $$
declare a public.approvals;
begin
  select * into a from public.approvals where request_group = p_group order by step_order limit 1;
  perform set_config('app.approval_engine', 'on', true);
  case a.entity_table
    when 'leave_requests' then
      update public.leave_requests set status = case when p_approved then 'approved' else 'rejected' end::public.leave_status where id = a.entity_id;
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

-- Delivery statuses are set only by receive_purchase_order() (and approval statuses only by the engine).
drop trigger if exists guard_approval_status on public.purchase_orders;
create trigger guard_approval_status before insert or update of status on public.purchase_orders
  for each row execute function public.guard_approval_status('approved', 'rejected', 'partially_delivered', 'delivered');

-- A PO with line items posts its cost per delivery (receive_purchase_order); older POs without items
-- keep posting the whole total when marked delivered.
create or replace function public.on_po_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.purchase_order_items where purchase_order_id = new.id) then
    return null;
  end if;
  if new.status = 'delivered' and old.status <> 'delivered' then
    perform public.post_journal(current_date, 'PO ' || new.po_number || ' delivered', 'purchase_orders', new.id,
      jsonb_build_array(public._jl(public.acct('5000'), new.total_amount, 0, new.project_id),
                        public._jl(public.acct('2000'), 0, new.total_amount, new.project_id)));
  elsif new.status = 'cancelled' and old.status = 'delivered' then
    perform public.void_journal_for('purchase_orders', new.id);
  end if;
  return null;
end $$;

-- ---------------------------------------------------------------- stock: quantities, average cost, ledger

-- Unit cost defaults to the item's average cost.
create or replace function public.stock_movement_defaults()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.unit_cost is null then
    select unit_cost into new.unit_cost from public.inventory_items where id = new.item_id;
  end if;
  return new;
end $$;
drop trigger if exists stock_movement_defaults on public.stock_movements;
create trigger stock_movement_defaults before insert on public.stock_movements
  for each row execute function public.stock_movement_defaults();

-- Apply (p_sign = 1) or undo (p_sign = -1) one movement: quantity on hand, average cost, journal.
--   in from a PO        Dr Inventory / Cr Accounts payable
--   in from a project   Dr Inventory / Cr Materials cost (that project)   (return from site)
--   in, other           no journal (opening stock, found items)
--   out to a project    Dr Materials cost (project) / Cr Inventory
--   transfer            Dr Materials cost (to project) / Cr Materials cost (from project)
--   adjust −/+          Dr Other expenses / Cr Inventory, or the reverse
create or replace function public._apply_stock(m public.stock_movements, p_sign int)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_delta numeric := case m.direction when 'in' then m.quantity when 'out' then -m.quantity
                                      when 'adjust' then m.quantity else 0 end;
  v_value numeric := round(abs(m.quantity) * coalesce(m.unit_cost, 0), 2);
  v_lines jsonb;
  v_memo text;
begin
  if p_sign = 1 and m.direction = 'in' and m.unit_cost is not null then
    update public.inventory_items
       set unit_cost = case when qty_on_hand + m.quantity > 0
                            then round((qty_on_hand * unit_cost + m.quantity * m.unit_cost) / (qty_on_hand + m.quantity), 2)
                            else m.unit_cost end
     where id = m.item_id;
  end if;
  update public.inventory_items set qty_on_hand = qty_on_hand + p_sign * v_delta where id = m.item_id;

  if p_sign = -1 then
    perform public.void_journal_for('stock_movements', m.id);
    return;
  end if;
  if v_value = 0 then return; end if;
  v_memo := (select name from public.inventory_items where id = m.item_id) || ' · ' || m.direction::text;
  v_lines := case
    when m.direction = 'in' and m.purchase_order_id is not null then
      jsonb_build_array(public._jl(public.acct('1200'), v_value, 0), public._jl(public.acct('2000'), 0, v_value))
    when m.direction = 'in' and m.project_id is not null then
      jsonb_build_array(public._jl(public.acct('1200'), v_value, 0), public._jl(public.acct('5000'), 0, v_value, m.project_id))
    when m.direction = 'out' then
      jsonb_build_array(public._jl(case when m.project_id is null then public.acct('5900') else public.acct('5000') end, v_value, 0, m.project_id),
                        public._jl(public.acct('1200'), 0, v_value))
    when m.direction = 'transfer' then
      jsonb_build_array(public._jl(public.acct('5000'), v_value, 0, m.project_id),
                        public._jl(public.acct('5000'), 0, v_value, m.from_project_id))
    when m.direction = 'adjust' and m.quantity < 0 then
      jsonb_build_array(public._jl(public.acct('5900'), v_value, 0), public._jl(public.acct('1200'), 0, v_value))
    when m.direction = 'adjust' then
      jsonb_build_array(public._jl(public.acct('1200'), v_value, 0), public._jl(public.acct('5900'), 0, v_value))
  end;
  if v_lines is not null then
    perform public.post_journal(m.moved_at::date, v_memo, 'stock_movements', m.id, v_lines);
  end if;
end $$;
revoke all on function public._apply_stock(public.stock_movements, int) from public, anon, authenticated;

create or replace function public.apply_stock_movement()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.status = 'applied' then perform public._apply_stock(new, 1); end if;
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if new.item_id <> old.item_id or new.direction <> old.direction or new.quantity <> old.quantity
       or new.unit_cost is distinct from old.unit_cost or new.project_id is distinct from old.project_id
       or new.from_project_id is distinct from old.from_project_id then
      raise exception 'Stock movements cannot be changed; record an adjustment instead';
    end if;
    if old.status <> 'applied' and new.status = 'applied' then perform public._apply_stock(new, 1);
    elsif old.status = 'applied' and new.status <> 'applied' then perform public._apply_stock(old, -1);
    end if;
    return new;
  end if;
  if old.status = 'applied' then perform public._apply_stock(old, -1); end if;
  return old;
end $$;
drop trigger if exists apply_stock_movement on public.stock_movements;
create trigger apply_stock_movement after insert or update or delete on public.stock_movements
  for each row execute function public.apply_stock_movement();

-- Quantity on hand and average cost change only through stock movements.
create or replace function public.guard_item_stock()
returns trigger language plpgsql as $$
begin
  if auth.uid() is null or pg_trigger_depth() > 1 then return new; end if;
  if tg_op = 'INSERT' then
    new.qty_on_hand := 0;
  elsif (new.qty_on_hand is distinct from old.qty_on_hand or new.unit_cost is distinct from old.unit_cost)
        and not public.is_owner() then
    raise exception 'Stock and average cost change only through stock movements';
  end if;
  return new;
end $$;
drop trigger if exists guard_item_stock on public.inventory_items;
create trigger guard_item_stock before insert or update on public.inventory_items
  for each row execute function public.guard_item_stock();

-- Project actual cost = expense debits minus credits (returns and transfers out lower it).
create or replace view public.project_summary with (security_invoker = true) as
select p.id as project_id, p.code, p.name, p.status, p.client_id, p.manager_id, p.start_date, p.end_date,
       p.contract_value, p.budget,
       (select count(*) from public.stages s where s.project_id = p.id)::int as stage_count,
       (select coalesce(round(avg(s.progress_pct)), 0) from public.stages s where s.project_id = p.id)::int as progress_pct,
       (select coalesce(sum(s.budget_amount), 0) from public.stages s where s.project_id = p.id) as stage_budget,
       (select coalesce(sum(i.amount), 0) from public.invoices i where i.project_id = p.id and i.status <> 'cancelled') as invoiced,
       (select coalesce(sum(i.amount_paid), 0) from public.invoices i where i.project_id = p.id and i.status <> 'cancelled') as collected,
       (select coalesce(sum(l.debit - l.credit), 0) from public.journal_lines l
          join public.chart_of_accounts a on a.id = l.account_id and a.type = 'expense'
          join public.journal_entries e on e.id = l.entry_id and e.status = 'posted'
         where l.project_id = p.id) as actual_cost,
       (p.end_date is not null and p.end_date < current_date and p.status in ('design','boq','active')) as is_delayed
from public.projects p;

-- ---------------------------------------------------------------- purchase requests

create or replace function public.can_request_materials(p_project uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.is_owner() or public.has_role('general_manager')
      or public.can_all('procurement', true) or public.can_all('inventory', true)
      or (p_project is not null and (public.can_project('procurement', p_project, true) or public.can_project('site', p_project, true))), false);
$$;

-- p_items: [{"item_id": uuid, "quantity": n}, ...]. Returns the request id.
create or replace function public.create_purchase_request(
  p_project uuid, p_needed_by date, p_notes text, p_items jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; l jsonb;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if public.can_request_materials(p_project) is not true then raise exception 'You cannot request materials for this project'; end if;
  if p_project is not null and not exists (select 1 from public.projects where id = p_project) then raise exception 'Project not found'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'Add at least one item'; end if;
  insert into public.material_requests (project_id, requested_by, needed_by, notes)
  values (p_project, auth.uid(), p_needed_by, nullif(trim(p_notes), ''))
  returning id into v_id;
  for l in select * from jsonb_array_elements(p_items) loop
    if coalesce((l->>'quantity')::numeric, 0) <= 0 then raise exception 'Quantity must be more than 0'; end if;
    insert into public.request_items (request_id, inventory_item_id, quantity, qty_to_buy)
    values (v_id, (l->>'item_id')::uuid, (l->>'quantity')::numeric, (l->>'quantity')::numeric);
  end loop;
  perform public.notify_role('procurement', 'New purchase request', null, '/procurement/requests', 'info', 'material_requests', v_id, auth.uid());
  return v_id;
end $$;

-- Procurement reviews a request: 'sourcing' (accepted, being bought) or 'rejected'.
create or replace function public.review_purchase_request(p_request uuid, p_status text, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare r public.material_requests;
begin
  if public.can_all('procurement', true) is not true then raise exception 'Only Procurement can review requests'; end if;
  if p_status not in ('sourcing','rejected') then raise exception 'Unknown status'; end if;
  select * into r from public.material_requests where id = p_request for update;
  if not found then raise exception 'Request not found'; end if;
  if r.status not in ('submitted','pm_approved','sourcing') then raise exception 'This request was already handled'; end if;
  if p_status = 'rejected' and coalesce(trim(p_note), '') = '' then raise exception 'Please give a reason for rejecting'; end if;
  perform set_config('app.approval_engine', 'on', true);
  update public.material_requests set status = p_status::public.material_request_status,
         notes = case when p_note is null or trim(p_note) = '' then notes else concat_ws(E'\n', notes, trim(p_note)) end
   where id = p_request;
  perform set_config('app.approval_engine', 'off', true);
  perform public.notify(r.requested_by, case p_status when 'rejected' then 'Purchase request rejected' else 'Purchase request accepted' end,
    nullif(trim(p_note), ''), '/procurement/requests', 'info', 'material_requests', r.id);
end $$;

-- ---------------------------------------------------------------- purchase orders

-- p_items: [{"item_id": uuid, "quantity": n, "unit_price": n}, ...]. Returns the PO id.
create or replace function public.create_purchase_order(
  p_supplier uuid, p_project uuid, p_request uuid, p_expected date, p_notes text, p_items jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_id uuid; v_no text; v_total numeric; l jsonb;
  v_limit numeric := public.setting_num('expense_approval_limit', 1000);
begin
  if v_user is null then raise exception 'Not signed in'; end if;
  if public.can_all('procurement', true) is not true then raise exception 'Only Procurement can create purchase orders'; end if;
  if not exists (select 1 from public.suppliers where id = p_supplier and is_active) then raise exception 'Choose a supplier'; end if;
  if p_project is not null and not exists (select 1 from public.projects where id = p_project) then raise exception 'Project not found'; end if;
  if p_request is not null and not exists (select 1 from public.material_requests where id = p_request and status in ('submitted','pm_approved','sourcing')) then
    raise exception 'This request cannot be ordered';
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'Add at least one item'; end if;

  insert into public.purchase_orders (request_id, project_id, supplier_id, created_by, total_amount, expected_at, notes, status)
  values (p_request, p_project, p_supplier, v_user, 0, p_expected, nullif(trim(p_notes), ''), 'waiting')
  returning id, po_number into v_id, v_no;
  for l in select * from jsonb_array_elements(p_items) loop
    if coalesce((l->>'quantity')::numeric, 0) <= 0 then raise exception 'Quantity must be more than 0'; end if;
    if coalesce((l->>'unit_price')::numeric, -1) < 0 then raise exception 'Enter a unit price'; end if;
    insert into public.purchase_order_items (purchase_order_id, item_id, quantity, unit_price)
    values (v_id, (l->>'item_id')::uuid, (l->>'quantity')::numeric, (l->>'unit_price')::numeric);
  end loop;
  select coalesce(sum(line_total), 0) into v_total from public.purchase_order_items where purchase_order_id = v_id;
  update public.purchase_orders set total_amount = v_total where id = v_id;

  if p_request is not null then
    perform set_config('app.approval_engine', 'on', true);
    update public.material_requests set status = 'ordered' where id = p_request;
    perform set_config('app.approval_engine', 'off', true);
  end if;

  if public.is_owner() or v_total <= v_limit then
    perform set_config('app.approval_engine', 'on', true);
    update public.purchase_orders set status = 'approved' where id = v_id;
    perform set_config('app.approval_engine', 'off', true);
  else
    perform public.request_approval('purchase', 'purchase_orders', v_id,
      'Purchase order ' || v_no || ' · ' || (select name from public.suppliers where id = p_supplier),
      v_total, null, '/procurement/orders?id=' || v_id);
  end if;
  return v_id;
end $$;

-- Cancel a PO that has not received anything yet (withdraws a waiting approval).
create or replace function public.cancel_purchase_order(p_po uuid)
returns void language plpgsql security definer set search_path = public as $$
declare po public.purchase_orders;
begin
  if public.can_all('procurement', true) is not true then raise exception 'Only Procurement can cancel purchase orders'; end if;
  select * into po from public.purchase_orders where id = p_po for update;
  if not found then raise exception 'Purchase order not found'; end if;
  if po.status not in ('waiting','approved','ordered') then raise exception 'This purchase order cannot be cancelled'; end if;
  update public.approvals set status = 'cancelled', decided_at = now()
   where entity_table = 'purchase_orders' and entity_id = p_po and status = 'pending';
  update public.purchase_orders set status = 'cancelled' where id = p_po;
  if po.request_id is not null then
    perform set_config('app.approval_engine', 'on', true);
    update public.material_requests set status = 'sourcing' where id = po.request_id and status = 'ordered';
    perform set_config('app.approval_engine', 'off', true);
  end if;
end $$;

-- Receive a delivery (full or partial). p_lines: [{"po_item_id": uuid, "quantity": n}, ...].
-- Stock goes in at the PO price, and an approved payable for the received value is created for Finance.
create or replace function public.receive_purchase_order(p_po uuid, p_lines jsonb, p_note text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  po public.purchase_orders; it public.purchase_order_items; l jsonb;
  v_q numeric; v_value numeric := 0; v_pay uuid; v_left numeric; v_count int := 0;
begin
  if v_user is null then raise exception 'Not signed in'; end if;
  if public.can_all('procurement', true) is not true then raise exception 'Only Procurement can receive purchase orders'; end if;
  select * into po from public.purchase_orders where id = p_po for update;
  if not found then raise exception 'Purchase order not found'; end if;
  if po.status not in ('approved','ordered','partially_delivered') then raise exception 'This purchase order is not approved for delivery'; end if;
  if jsonb_typeof(p_lines) <> 'array' then raise exception 'Nothing to receive'; end if;

  for l in select * from jsonb_array_elements(p_lines) loop
    v_q := coalesce((l->>'quantity')::numeric, 0);
    continue when v_q = 0;
    if v_q < 0 then raise exception 'Quantity cannot be negative'; end if;
    select * into it from public.purchase_order_items where id = (l->>'po_item_id')::uuid and purchase_order_id = p_po for update;
    if not found then raise exception 'Item is not on this purchase order'; end if;
    if it.qty_received + v_q > it.quantity then raise exception 'More received than ordered'; end if;
    update public.purchase_order_items set qty_received = qty_received + v_q where id = it.id;
    insert into public.stock_movements (item_id, direction, quantity, unit_cost, purchase_order_id, supplier_id, request_id, recorded_by, note)
    values (it.item_id, 'in', v_q, it.unit_price, p_po, po.supplier_id, po.request_id, v_user,
            coalesce(nullif(trim(p_note), ''), 'PO ' || po.po_number));
    v_value := v_value + round(v_q * it.unit_price, 2);
    v_count := v_count + 1;
  end loop;
  if v_count = 0 then raise exception 'Enter the quantity received'; end if;

  select coalesce(sum(quantity - qty_received), 0) into v_left from public.purchase_order_items where purchase_order_id = p_po;
  perform set_config('app.approval_engine', 'on', true);
  update public.purchase_orders set status = case when v_left = 0 then 'delivered' else 'partially_delivered' end::public.purchase_order_status
   where id = p_po;
  if v_left = 0 and po.request_id is not null then
    update public.material_requests set status = 'delivered' where id = po.request_id;
  end if;
  if v_value > 0 then
    insert into public.supplier_payments (supplier_id, purchase_order_id, recorded_by, amount, method, status, notes)
    values (po.supplier_id, p_po, v_user, v_value, 'bank', 'approved', 'Delivery of PO ' || po.po_number)
    returning id into v_pay;
  end if;
  perform set_config('app.approval_engine', 'off', true);

  if v_pay is not null then
    perform public.notify_role('finance', 'Supplier payable: PO ' || po.po_number, null, '/finance/payables', 'info', 'supplier_payments', v_pay);
  end if;
  return v_pay;
end $$;

-- ---------------------------------------------------------------- stock movements (storekeeper)

-- p_direction: in (manual, with a reason; p_project = returned from that site), out (to p_project),
-- transfer (p_from_project -> p_project), adjust (signed quantity, with a reason).
create or replace function public.record_stock_movement(
  p_item uuid, p_direction text, p_quantity numeric, p_project uuid default null,
  p_from_project uuid default null, p_note text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_id uuid; v_cost numeric; v_name text; v_value numeric;
  v_limit numeric := public.setting_num('stock_adjust_approval_limit', 200);
  v_status text := 'applied';
begin
  if v_user is null then raise exception 'Not signed in'; end if;
  if public.can_all('inventory', true) is not true then raise exception 'Only the storekeeper can record stock movements'; end if;
  select unit_cost, name into v_cost, v_name from public.inventory_items where id = p_item;
  if not found then raise exception 'Item not found'; end if;
  if p_direction not in ('in','out','transfer','adjust') then raise exception 'Unknown movement'; end if;
  if p_quantity is null or p_quantity = 0 or (p_direction <> 'adjust' and p_quantity < 0) then
    raise exception 'Enter a quantity';
  end if;
  if p_direction in ('in','adjust') and coalesce(trim(p_note), '') = '' then raise exception 'Please give a reason'; end if;
  if p_direction = 'out' and p_project is null then raise exception 'Choose the project'; end if;
  if p_direction = 'transfer' and (p_project is null or p_from_project is null or p_project = p_from_project) then
    raise exception 'Choose two different projects';
  end if;
  if p_direction = 'out' and p_quantity > (select qty_on_hand from public.inventory_items where id = p_item) then
    raise exception 'Not enough stock';
  end if;
  if p_direction = 'adjust' then
    v_value := round(abs(p_quantity) * coalesce(v_cost, 0), 2);
    if not public.is_owner() and v_value > v_limit then v_status := 'pending'; end if;
  end if;

  insert into public.stock_movements (item_id, direction, quantity, unit_cost, project_id, from_project_id, recorded_by, note, status,
                                      condition)
  values (p_item, p_direction::public.stock_direction, p_quantity, v_cost,
          case when p_direction in ('out','transfer','in') then p_project end,
          case when p_direction = 'transfer' then p_from_project end,
          v_user, nullif(trim(p_note), ''), v_status,
          case when p_direction = 'adjust' and p_quantity < 0 then 'damaged' else 'ok' end::public.stock_condition)
  returning id into v_id;

  if v_status = 'pending' then
    perform public.request_approval('stock_adjustment', 'stock_movements', v_id,
      'Stock adjustment: ' || v_name || ' (' || p_quantity || ')', v_value, null, '/inventory/movements');
  end if;
  return v_id;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.can_request_materials(uuid)',
    'public.create_purchase_request(uuid, date, text, jsonb)',
    'public.review_purchase_request(uuid, text, text)',
    'public.create_purchase_order(uuid, uuid, uuid, date, text, jsonb)',
    'public.cancel_purchase_order(uuid)',
    'public.receive_purchase_order(uuid, jsonb, text)',
    'public.record_stock_movement(uuid, text, numeric, uuid, uuid, text)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- ---------------------------------------------------------------- row level security

-- Suppliers: procurement writes; Finance, inventory and the general manager read; only the owner deletes.
select public._policy('suppliers','suppliers_delete','delete','public.is_owner()');

-- Requests: created through create_purchase_request(); procurement reviews (review_purchase_request()).
select public._policy('material_requests','mr_select','select',
  'public.can_project(''procurement'', project_id) or public.can_project(''site'', project_id)
   or public.can_all(''inventory'') or public.can_all(''procurement'') or requested_by = auth.uid()');
select public._policy('material_requests','mr_update','update',
  'public.can_all(''procurement'', true)', 'public.can_all(''procurement'', true)');
select public._policy('material_requests','mr_delete','delete',
  'public.is_owner() or (requested_by = auth.uid() and status = ''submitted'')');
select public._policy('request_items','ri_write','all',
  'exists (select 1 from public.material_requests mr where mr.id = request_id and (
     public.can_all(''procurement'', true) or (mr.requested_by = auth.uid() and mr.status = ''submitted'')))',
  'exists (select 1 from public.material_requests mr where mr.id = request_id and (
     public.can_all(''procurement'', true) or (mr.requested_by = auth.uid() and mr.status = ''submitted'')))');

-- Purchase orders: created, cancelled and received only through the functions above.
select public._policy('purchase_orders','po_select','select',
  'public.can_all(''procurement'') or public.can(''finance'') or public.can_all(''inventory'')
   or (project_id is not null and public.can_project(''procurement'', project_id))');
select public._policy('purchase_orders','po_insert','insert', null, 'public.is_owner() and created_by = auth.uid()');
select public._policy('purchase_orders','po_update','update','public.is_owner()','public.is_owner()');
select public._policy('purchase_orders','po_delete','delete','public.is_owner()');

select public._policy('purchase_order_items','poi_select','select',
  'exists (select 1 from public.purchase_orders po where po.id = purchase_order_id)');
select public._policy('purchase_order_items','poi_write','all','public.is_owner()','public.is_owner()');

-- Items: the storekeeper (and owner) add and edit; procurement, Finance and the general manager read.
select public._policy('inventory_items','inv_select','select',
  'public.can(''inventory'') or public.can(''procurement'') or public.can(''boq'') or public.can(''finance'')');
select public._policy('inventory_items','inv_insert','insert', null, 'public.can_all(''inventory'', true)');
select public._policy('inventory_items','inv_update','update','public.can_all(''inventory'', true)','public.can_all(''inventory'', true)');
select public._policy('inventory_items','inv_delete','delete','public.is_owner()');

-- Movements: only through record_stock_movement() / receive_purchase_order(); the owner may correct.
select public._policy('stock_movements','sm_insert','insert', null, 'public.is_owner() and recorded_by = auth.uid()');
select public._policy('stock_movements','sm_update','update','public.is_owner()','public.is_owner()');
select public._policy('stock_movements','sm_delete','delete','public.is_owner()');

-- >>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>> 20261205001000_hr_payroll.sql
-- ============================================================================
-- Hangool ERP · 1000 · HR portal and payroll. Safe to re-run.
--
--   * employees: contract type / end, allowances, annual leave days, manager (the general manager's team).
--   * staff_attendance: daily present / absent / late / leave for employees (site_attendance stays for labourers).
--   * salary_advances: deducted automatically by the next payroll run.
--   * payroll_runs: one run per month. HR prepares and submits it; ONLY the owner approves it in the
--     Approvals Center (the general manager limit never applies); Finance pays it, which books
--     Salaries / Bank once for the whole run.
--   * Leave: request_leave() (staff, from My account) → HR decides, or the general manager for his own team.
--   * Who sees what:
--       HR (and owner)      employees, attendance, leave, advances, payroll preparation; no approving, no paying
--       Finance/Accountant  approved / paid run totals and the pay list (name, number, net); no employee records
--       General manager     employees without salaries (hr_employee_list), attendance, leave; no payroll
--       Everyone            their own employee record, payslips (approved / paid), leave, attendance, advances
--       Employee documents  HR, owner and the employee only
-- ============================================================================

select public._ensure_enum('contract_type',           array['permanent','fixed_term','casual']);
select public._ensure_enum('staff_attendance_status', array['present','absent','late','leave']);
select public._ensure_enum('payroll_run_status',      array['draft','pending','approved','paid','rejected']);
select public._ensure_enum('approval_type',
  array['material_request','design','boq','stage_completion','change_request','payment','purchase','leave','expense','stock_adjustment','payroll']);
-- New enum values can only be used once committed: end the (implicit) transaction here; the rest runs in a new one.
commit;

-- ---------------------------------------------------------------- permissions matrix
-- Finance reads payroll (approved runs) and pays through finance_pay_payroll(); it no longer writes payroll.
update public.role_permissions set can_write = false where role_code = 'finance' and area = 'payroll';

-- ---------------------------------------------------------------- employees
alter table public.employees add column if not exists contract_type     public.contract_type not null default 'permanent';
alter table public.employees add column if not exists contract_end      date;
alter table public.employees add column if not exists allowances        numeric(12,2) not null default 0;
alter table public.employees add column if not exists annual_leave_days numeric(5,1) not null default 24;
alter table public.employees add column if not exists manager_id        uuid references public.employees(id) on delete set null;
do $$ begin
  alter table public.employees add constraint employees_money_ok check (base_salary >= 0 and allowances >= 0 and annual_leave_days >= 0);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.employees add constraint employees_manager_not_self check (manager_id is null or manager_id <> id);
exception when duplicate_object then null; end $$;
create index if not exists employees_manager_idx on public.employees (manager_id);

-- ---------------------------------------------------------------- attendance (employees, not labourers)
create table if not exists public.staff_attendance (
  id          uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  work_date   date not null,
  status      public.staff_attendance_status not null,
  note        text,
  recorded_by uuid references public.profiles(id) default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (employee_id, work_date)
);
create index if not exists staff_attendance_date_idx on public.staff_attendance (work_date);
alter table public.staff_attendance enable row level security;

-- ---------------------------------------------------------------- payroll runs
create table if not exists public.payroll_runs (
  id               uuid primary key default gen_random_uuid(),
  run_no           text unique default public.next_doc_no('PAY'),
  period_month     date not null unique check (period_month = date_trunc('month', period_month)::date),
  status           public.payroll_run_status not null default 'draft',
  employee_count   int not null default 0,
  total_basic      numeric(14,2) not null default 0,
  total_allowances numeric(14,2) not null default 0,
  total_deductions numeric(14,2) not null default 0,
  total_net        numeric(14,2) not null default 0,
  prepared_by      uuid references public.profiles(id),
  submitted_at     timestamptz,
  approved_at      timestamptz,
  rejection_reason text,
  paid_at          timestamptz,
  paid_by          uuid references public.profiles(id),
  bank_account_id  uuid references public.bank_accounts(id),
  journal_entry_id uuid references public.journal_entries(id),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
alter table public.payroll_runs enable row level security;

alter table public.payroll add column if not exists run_id            uuid references public.payroll_runs(id) on delete cascade;
alter table public.payroll add column if not exists employee_name     text;
alter table public.payroll add column if not exists absent_days       numeric(5,1) not null default 0;
alter table public.payroll add column if not exists absence_deduction numeric(12,2) not null default 0;
alter table public.payroll add column if not exists advance_deduction numeric(12,2) not null default 0;
alter table public.payroll add column if not exists other_deduction   numeric(12,2) not null default 0;
alter table public.payroll add column if not exists note              text;
create index if not exists payroll_run_idx on public.payroll (run_id);

-- ---------------------------------------------------------------- salary advances
create table if not exists public.salary_advances (
  id             uuid primary key default gen_random_uuid(),
  advance_no     text unique default public.next_doc_no('ADV'),
  employee_id    uuid not null references public.employees(id) on delete cascade,
  amount         numeric(12,2) not null check (amount > 0),
  advance_date   date not null default current_date,
  reason         text,
  payroll_run_id uuid references public.payroll_runs(id) on delete set null,
  recorded_by    uuid not null references public.profiles(id) default auth.uid(),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists salary_advances_employee_idx on public.salary_advances (employee_id);
alter table public.salary_advances enable row level security;

select public._std_triggers(t) from unnest(array['staff_attendance','payroll_runs','salary_advances']) t;
-- Table privileges for signed-in users (RLS below filters the rows); payroll runs change only through functions.
grant select, insert, update, delete on public.staff_attendance, public.salary_advances to authenticated;
grant select on public.payroll_runs to authenticated;
revoke all on public.staff_attendance, public.salary_advances, public.payroll_runs from anon;

-- ---------------------------------------------------------------- helpers
-- Days of [p_start, p_end] that fall inside [p_from, p_to] (calendar days, inclusive).
create or replace function public._days_within(p_start date, p_end date, p_from date, p_to date) returns int
language sql immutable as $$ select greatest(0, least(p_end, p_to) - greatest(p_start, p_from) + 1) $$;

-- Annual leave per employee for a year: entitlement, approved, pending, remaining.
-- HR, the owner and the general manager see everyone; everybody else only themselves.
create or replace function public.leave_balances(p_year int default null)
returns table(employee_id uuid, full_name text, entitlement numeric, taken numeric, pending numeric, remaining numeric)
language sql stable security definer set search_path = public as $$
  with y as (select make_date(coalesce(p_year, extract(year from current_date)::int), 1, 1) as d0)
  select e.id, e.full_name, e.annual_leave_days,
         coalesce(sum(public._days_within(l.start_date, l.end_date, y.d0, (y.d0 + interval '1 year - 1 day')::date))
                  filter (where l.status = 'approved'), 0)::numeric,
         coalesce(sum(public._days_within(l.start_date, l.end_date, y.d0, (y.d0 + interval '1 year - 1 day')::date))
                  filter (where l.status = 'pending'), 0)::numeric,
         e.annual_leave_days - coalesce(sum(public._days_within(l.start_date, l.end_date, y.d0, (y.d0 + interval '1 year - 1 day')::date))
                  filter (where l.status = 'approved'), 0)
  from y cross join public.employees e
  left join public.leave_requests l on l.employee_id = e.id and l.leave_type = 'annual'
  where (public.can('hr') or e.id = public.my_employee_id())
  group by e.id, e.full_name, e.annual_leave_days;
$$;

-- Employees for HR screens. Salaries and allowances only for HR and the owner (the general manager reads the rest).
create or replace view public.hr_employee_list as
select e.id, e.user_id, e.employee_no, e.full_name, e.phone, e.job_title, e.department, e.hire_date, e.status,
       e.contract_type, e.contract_end, e.annual_leave_days, e.manager_id, m.full_name as manager_name,
       case when public.can_all('hr', true) then e.base_salary end as base_salary,
       case when public.can_all('hr', true) then e.allowances end as allowances
from public.employees e
left join public.employees m on m.id = e.manager_id
where public.can('hr');
revoke all on public.hr_employee_list from anon;
grant select on public.hr_employee_list to authenticated;

-- What Finance needs to pay a run: who, staff number, phone (mobile money) and net. Approved / paid runs only.
create or replace view public.payroll_pay_list as
select p.id, p.run_id, p.employee_id, p.employee_name, e.employee_no, e.phone, p.net, p.status
from public.payroll p
join public.payroll_runs r on r.id = p.run_id
left join public.employees e on e.id = p.employee_id
where public.can_all('payroll', true) or (public.can('payroll') and r.status in ('approved','paid'));
revoke all on public.payroll_pay_list from anon;
grant select on public.payroll_pay_list to authenticated;

-- ---------------------------------------------------------------- leave
create or replace function public.request_leave(
  p_type public.leave_type, p_start date, p_end date, p_reason text default null, p_employee uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_emp uuid := coalesce(p_employee, public.my_employee_id());
  v_name text; v_id uuid; v_days int; v_left numeric;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if v_emp is null then raise exception 'Your account is not linked to an employee record yet. Please ask HR.'; end if;
  if v_emp is distinct from public.my_employee_id() and public.can_all('hr', true) is not true then
    raise exception 'Only HR can request leave for another employee';
  end if;
  if p_start is null or p_end is null or p_end < p_start then raise exception 'The end date must be on or after the start date'; end if;
  if p_end - p_start > 120 then raise exception 'A leave request can be at most 120 days'; end if;
  select full_name into v_name from public.employees where id = v_emp and status <> 'left';
  if not found then raise exception 'Employee not found'; end if;
  if exists (select 1 from public.leave_requests where employee_id = v_emp and status in ('pending','approved')
             and start_date <= p_end and end_date >= p_start) then
    raise exception 'These dates overlap another leave request';
  end if;
  v_days := p_end - p_start + 1;
  if p_type = 'annual' then
    select b.remaining - b.pending into v_left from public.leave_balances(extract(year from p_start)::int) b where b.employee_id = v_emp;
    if coalesce(v_left, 0) < v_days then
      raise exception 'Only % annual leave days are left', greatest(coalesce(v_left, 0), 0);
    end if;
  end if;
  insert into public.leave_requests (employee_id, leave_type, start_date, end_date, reason)
  values (v_emp, p_type, p_start, p_end, nullif(trim(p_reason), '')) returning id into v_id;
  perform public.request_approval('leave', 'leave_requests', v_id,
    initcap(p_type::text) || ' leave — ' || v_name || ' (' || v_days || case when v_days = 1 then ' day)' else ' days)' end,
    null, null, '/hr/leave');
  return v_id;
end $$;

-- The employee (or HR) withdraws a pending request; its approval steps are cancelled.
create or replace function public.cancel_leave(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare l public.leave_requests;
begin
  select * into l from public.leave_requests where id = p_id for update;
  if not found then raise exception 'Leave request not found'; end if;
  if l.employee_id is distinct from public.my_employee_id() and public.can_all('hr', true) is not true then
    raise exception 'You can only cancel your own leave';
  end if;
  if l.status <> 'pending' then raise exception 'Only pending requests can be cancelled'; end if;
  update public.leave_requests set status = 'cancelled' where id = p_id;
  update public.approvals set status = 'cancelled', decided_at = now()
   where entity_table = 'leave_requests' and entity_id = p_id and status = 'pending';
end $$;

-- Approved leave fills the attendance sheet with "leave" for those days.
create or replace function public.on_leave_approved()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    insert into public.staff_attendance (employee_id, work_date, status, note, recorded_by)
    select new.employee_id, d::date, 'leave', initcap(new.leave_type::text) || ' leave', auth.uid()
    from generate_series(new.start_date, new.end_date, interval '1 day') d
    on conflict (employee_id, work_date) do update set status = 'leave', note = excluded.note;
  end if;
  return null;
end $$;
drop trigger if exists on_leave_approved on public.leave_requests;
create trigger on_leave_approved after update of status on public.leave_requests
  for each row execute function public.on_leave_approved();

-- ---------------------------------------------------------------- payroll
create or replace function public._payroll_run_totals(p_run uuid) returns void
language sql security definer set search_path = public as $$
  update public.payroll_runs r set
    employee_count   = s.n,
    total_basic      = s.basic,
    total_allowances = s.allow,
    total_deductions = s.ded,
    total_net        = s.net
  from (select count(*)::int n, coalesce(sum(gross), 0) basic, coalesce(sum(allowances), 0) allow,
               coalesce(sum(deductions), 0) ded, coalesce(sum(net), 0) net
        from public.payroll where run_id = p_run) s
  where r.id = p_run;
$$;

-- Builds (or rebuilds) the draft run for a month:
--   basic + allowances − absences (basic ÷ 30 per absent day; approved unpaid leave counts as absent)
--   − salary advances not deducted yet = net.
create or replace function public.hr_prepare_payroll(p_month date) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_month date := date_trunc('month', p_month)::date;
  v_end   date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  r public.payroll_runs; e record;
  v_days numeric; v_abs numeric; v_adv numeric;
begin
  if public.can_all('payroll', true) is not true then raise exception 'Only HR can prepare payroll'; end if;
  if p_month is null then raise exception 'Choose a month'; end if;
  select * into r from public.payroll_runs where period_month = v_month for update;
  if found then
    if r.status not in ('draft','rejected') then
      raise exception 'The payroll for % is already %', to_char(v_month, 'FMMonth YYYY'), r.status;
    end if;
    update public.salary_advances set payroll_run_id = null where payroll_run_id = r.id;
    delete from public.payroll where run_id = r.id;
    update public.payroll_runs set status = 'draft', prepared_by = auth.uid(), rejection_reason = null, submitted_at = null
     where id = r.id;
  else
    insert into public.payroll_runs (period_month, prepared_by) values (v_month, auth.uid()) returning * into r;
  end if;
  -- Anyone who already has a payroll row for this month from outside this run (older records) is skipped, never deleted.

  for e in select * from public.employees x
           where x.status <> 'left' and x.hire_date <= v_end
             and not exists (select 1 from public.payroll p where p.employee_id = x.id and p.period_month = v_month)
           order by x.full_name loop
    v_days := (select count(*) from public.staff_attendance a
               where a.employee_id = e.id and a.work_date between v_month and v_end and a.status = 'absent')
            + coalesce((select sum(public._days_within(l.start_date, l.end_date, v_month, v_end)) from public.leave_requests l
               where l.employee_id = e.id and l.status = 'approved' and l.leave_type = 'unpaid'), 0);
    v_abs := least(round(e.base_salary / 30 * v_days, 2), e.base_salary);
    v_adv := coalesce((select sum(amount) from public.salary_advances s
               where s.employee_id = e.id and s.payroll_run_id is null and s.advance_date <= v_end), 0);
    if e.base_salary + e.allowances - v_abs - v_adv < 0 then
      raise exception 'Salary advances for % are more than this month''s pay', e.full_name;
    end if;
    insert into public.payroll (employee_id, period_month, run_id, employee_name, gross, allowances,
                                absent_days, absence_deduction, advance_deduction, deductions, status)
    values (e.id, v_month, r.id, e.full_name, e.base_salary, e.allowances, v_days, v_abs, v_adv, v_abs + v_adv, 'draft');
    update public.salary_advances set payroll_run_id = r.id
     where employee_id = e.id and payroll_run_id is null and advance_date <= v_end;
  end loop;

  perform public._payroll_run_totals(r.id);
  return r.id;
end $$;

-- HR adjusts one line of a draft run (another deduction, a note).
create or replace function public.hr_set_payroll_line(p_line uuid, p_other_deduction numeric, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare l public.payroll; v_status public.payroll_run_status;
begin
  if public.can_all('payroll', true) is not true then raise exception 'Only HR can change payroll'; end if;
  select * into l from public.payroll where id = p_line for update;
  if not found or l.run_id is null then raise exception 'Payroll line not found'; end if;
  select status into v_status from public.payroll_runs where id = l.run_id;
  if v_status <> 'draft' then raise exception 'Only a draft payroll can be changed'; end if;
  if coalesce(p_other_deduction, 0) < 0 then raise exception 'A deduction cannot be negative'; end if;
  if l.gross + l.allowances - l.absence_deduction - l.advance_deduction - coalesce(p_other_deduction, 0) < 0 then
    raise exception 'Deductions cannot be more than the pay';
  end if;
  update public.payroll set other_deduction = coalesce(p_other_deduction, 0),
         deductions = absence_deduction + advance_deduction + coalesce(p_other_deduction, 0),
         note = nullif(trim(p_note), '')
   where id = p_line;
  perform public._payroll_run_totals(l.run_id);
end $$;

-- HR sends the run to the owner (Approvals Center).
create or replace function public.hr_submit_payroll(p_run uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare r public.payroll_runs; v_group uuid;
begin
  if public.can_all('payroll', true) is not true then raise exception 'Only HR can submit payroll'; end if;
  if public.has_role('owner') then
    raise exception 'The owner approves payroll, so HR submits it';
  end if;
  select * into r from public.payroll_runs where id = p_run for update;
  if not found then raise exception 'Payroll run not found'; end if;
  if r.status <> 'draft' then raise exception 'Only a draft payroll can be submitted'; end if;
  if r.employee_count = 0 then raise exception 'This payroll has no employees'; end if;
  update public.payroll_runs set status = 'pending', submitted_at = now() where id = p_run;
  v_group := public.request_approval('payroll', 'payroll_runs', p_run,
    'Payroll ' || to_char(r.period_month, 'FMMonth YYYY') || ' — ' || r.employee_count || ' staff',
    r.total_net, null, '/hr/payroll');
  return v_group;
end $$;

-- Finance pays an approved run: every line paid, one journal entry Salaries / Bank for the run total.
create or replace function public.finance_pay_payroll(p_run uuid, p_bank_account uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare r public.payroll_runs; v_journal uuid; v_user uuid;
begin
  if (public.is_owner() or (public.can_all('finance', true) and public.can('payroll'))) is not true then
    raise exception 'Only Finance can pay payroll';
  end if;
  select * into r from public.payroll_runs where id = p_run for update;
  if not found then raise exception 'Payroll run not found'; end if;
  if r.status <> 'approved' then raise exception 'Only a payroll approved by the owner can be paid'; end if;
  if p_bank_account is not null and not exists (select 1 from public.bank_accounts where id = p_bank_account and is_active) then
    raise exception 'Bank account not found';
  end if;
  v_journal := public.post_journal(current_date,
    'Payroll ' || to_char(r.period_month, 'Mon YYYY') || ' (' || r.run_no || ')', 'payroll_runs', r.id,
    jsonb_build_array(public._jl(public.acct('5200'), r.total_net, 0),
                      public._jl(public.money_account(p_bank_account, 'bank'), 0, r.total_net)));
  update public.payroll_runs set status = 'paid', paid_at = now(), paid_by = auth.uid(),
         bank_account_id = p_bank_account, journal_entry_id = v_journal
   where id = p_run;
  update public.payroll set status = 'paid', paid_at = now() where run_id = p_run;
  for v_user in select e.user_id from public.payroll p join public.employees e on e.id = p.employee_id
                where p.run_id = p_run and e.user_id is not null loop
    perform public.notify(v_user, 'Your payslip for ' || to_char(r.period_month, 'FMMonth YYYY') || ' is ready',
      null, '/account?tab=payslips', 'info', 'payroll_runs', p_run);
  end loop;
  if r.prepared_by is not null then
    perform public.notify(r.prepared_by, 'Paid: payroll ' || to_char(r.period_month, 'FMMonth YYYY'), null,
      '/hr/payroll', 'info', 'payroll_runs', p_run);
  end if;
  return v_journal;
end $$;

-- Rows in a run are booked once for the whole run (finance_pay_payroll); older rows keep their own entry.
create or replace function public.on_payroll_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.run_id is not null then return null; end if;
  if new.status = 'paid' and (tg_op = 'INSERT' or old.status <> 'paid') then
    if new.paid_at is null then update public.payroll set paid_at = now() where id = new.id; end if;
    perform public.post_journal(current_date, 'Payroll ' || to_char(new.period_month, 'Mon YYYY'), 'payroll', new.id,
      jsonb_build_array(public._jl(public.acct('5200'), new.net, 0),
                        public._jl(public.acct('1010'), 0, new.net)));
  end if;
  return null;
end $$;

-- ---------------------------------------------------------------- approvals: payroll (owner only) and team leave
insert into public.approval_rules (approval_type, step_order, role_code, only_above_threshold) values
  ('payroll', 1, 'owner', false)
on conflict (approval_type, step_order) do nothing;

create or replace function public._approval_entity_ok(p_type public.approval_type, p_table text) returns boolean
language sql immutable as $$
  select p_table = any(case p_type
    when 'material_request' then array['material_requests']
    when 'design'           then array['drawings']
    when 'boq'              then array['boq']
    when 'stage_completion' then array['stages']
    when 'change_request'   then array['change_requests']
    when 'payment'          then array['supplier_payments','payments']
    when 'purchase'         then array['purchase_orders']
    when 'leave'            then array['leave_requests']
    when 'expense'          then array['expenses']
    when 'stock_adjustment' then array['stock_movements']
    when 'payroll'          then array['payroll_runs'] end);
$$;

create or replace function public._entity_amount(p_table text, p_id uuid) returns numeric
language plpgsql stable security definer set search_path = public as $$
declare v numeric;
begin
  case p_table
    when 'supplier_payments' then select amount into v from public.supplier_payments where id = p_id;
    when 'payments'          then select amount into v from public.payments where id = p_id;
    when 'expenses'          then select amount into v from public.expenses where id = p_id;
    when 'purchase_orders'   then select total_amount into v from public.purchase_orders where id = p_id;
    when 'change_requests'   then select cost_impact into v from public.change_requests where id = p_id;
    when 'boq'               then select sum(amount) into v from public.boq_items where project_id = p_id;
    when 'stock_movements'   then select round(abs(quantity) * coalesce(unit_cost, 0), 2) into v from public.stock_movements where id = p_id;
    when 'payroll_runs'      then select total_net into v from public.payroll_runs where id = p_id;
    else v := null;
  end case;
  return v;
end $$;

-- The general manager may decide owner steps within manager_approval_limit — never payroll.
create or replace function public.manager_may_decide(p_step uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.approvals a join public.roles r on r.id = a.required_role_id
    where a.id = p_step and r.code = 'owner' and a.approval_type <> 'payroll'
      and public.setting_num('manager_approval_limit', 0) > 0
      and coalesce(a.amount, 0) <= public.setting_num('manager_approval_limit', 0));
$$;

-- Leave of someone whose manager is the signed-in general manager.
create or replace function public.team_manager_may_decide(p_step uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.has_role('general_manager') and exists (
    select 1 from public.approvals a
    join public.leave_requests l on l.id = a.entity_id
    join public.employees e on e.id = l.employee_id
    join public.employees m on m.id = e.manager_id
    where a.id = p_step and a.entity_table = 'leave_requests' and m.user_id = auth.uid());
$$;
revoke all on function public.team_manager_may_decide(uuid) from public, anon;
grant execute on function public.team_manager_may_decide(uuid) to authenticated;

create or replace function public.approval_step_candidates(p_step uuid) returns setof uuid
language sql stable security definer set search_path = public as $$
  with s as (
    select a.*, r.code as role_code, public._entity_project(a.entity_table, a.entity_id) as project_id
    from public.approvals a join public.roles r on r.id = a.required_role_id where a.id = p_step)
  select distinct ur.user_id
  from s
  join public.user_roles ur on ur.revoked_at is null
   and (ur.role_id = s.required_role_id
        or (ur.role_id = (select id from public.roles where code = 'general_manager') and public.manager_may_decide(s.id)))
  join public.profiles p on p.id = ur.user_id and p.is_active
  where ur.user_id <> s.requested_by
    and (not public._is_project_role(s.role_code) or s.project_id is null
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
     and not (public.has_role('general_manager') and public.manager_may_decide(s.id))
     and not public.team_manager_may_decide(s.id) then
    raise exception 'This step needs the % role', v_role;
  end if;
  if not exists (select 1 from public.approval_step_candidates(s.id) c where c = v_user) then
    raise exception 'Only the % assigned to this project can decide this step', replace(v_role, '_', ' ');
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

-- ---------------------------------------------------------------- employee documents: HR, owner and the employee only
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
      or (d.project_id is not null and public.can_project('documents', d.project_id))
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
      or (d.project_id is not null and public.can_project('documents', d.project_id, true))
      or exists (select 1 from public.document_access x where x.document_id = d.id and x.can_edit
                 and (x.user_id = auth.uid()
                      or exists (select 1 from public.roles r where r.id = x.role_id and r.is_staff and public.has_role(r.code))))
      ) end);
$$;

create or replace function public.can_delete_document(p_doc uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.documents d
    where d.id = p_doc and case
      when d.employee_id is not null then public.can_all('hr', true)
      else public.is_management() or (d.created_by = auth.uid() and public.is_staff()) end);
$$;

select public._policy('documents','doc_insert','insert', null,
  'created_by = auth.uid() and case
     when employee_id is not null then public.can_all(''hr'', true)
     else (public.can(''documents'', true) and (project_id is null or public.can_project(''documents'', project_id, true)))
          or (public.can_all(''finance'', true) and category in (''receipt'',''expense'')) end');
select public._policy('documents','doc_delete','delete','public.can_delete_document(id)');
select public._policy('document_versions','dv_delete','delete',
  'case when exists (select 1 from public.documents d where d.id = document_id and d.employee_id is not null)
        then public.can_all(''hr'', true) else public.is_management() end');
select public._storage_policy('erp_documents_delete', 'delete',
  $p$bucket_id = 'documents' and case
       when exists (select 1 from public.documents d where d.id = public.storage_first_folder(name) and d.employee_id is not null)
       then public.can_all('hr', true) else public.is_management() end$p$, null);

-- ---------------------------------------------------------------- function grants
do $$
declare f text;
begin
  foreach f in array array[
    'public.leave_balances(int)',
    'public.request_leave(public.leave_type, date, date, text, uuid)',
    'public.cancel_leave(uuid)',
    'public.hr_prepare_payroll(date)',
    'public.hr_set_payroll_line(uuid, numeric, text)',
    'public.hr_submit_payroll(uuid)',
    'public.finance_pay_payroll(uuid, uuid)',
    'public.can_delete_document(uuid)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
revoke all on function public._payroll_run_totals(uuid) from public, anon, authenticated;
revoke all on function public.on_leave_approved() from public, anon, authenticated;

-- ---------------------------------------------------------------- row level security

-- Employees: HR and the owner read and write the full record; everyone reads their own row.
-- The general manager reads employees (without salaries) through hr_employee_list.
select public._policy('employees','emp_select','select','public.can_all(''hr'', true) or user_id = auth.uid()');
select public._policy('employees','emp_insert','insert', null, 'public.can_all(''hr'', true)');
select public._policy('employees','emp_update','update','public.can_all(''hr'', true)','public.can_all(''hr'', true)');
select public._policy('employees','emp_delete','delete','public.is_owner()');

-- Attendance: HR writes; HR, owner and the general manager read; staff read their own days.
select public._policy('staff_attendance','satt_select','select','public.can(''hr'') or employee_id = public.my_employee_id()');
select public._policy('staff_attendance','satt_insert','insert', null, 'public.can_all(''hr'', true)');
select public._policy('staff_attendance','satt_update','update','public.can_all(''hr'', true)','public.can_all(''hr'', true)');
select public._policy('staff_attendance','satt_delete','delete','public.can_all(''hr'', true)');

-- Leave: as before (HR full, staff their own pending requests); decisions only through the Approvals engine.
select public._policy('leave_requests','leave_select','select','public.can(''hr'') or employee_id = public.my_employee_id()');

-- Payroll lines: HR and the owner see every line; staff see their own approved / paid payslips.
-- Nobody writes lines directly: hr_prepare_payroll, hr_set_payroll_line, the approval and finance_pay_payroll do.
drop policy if exists payroll_write on public.payroll;
select public._policy('payroll','payroll_select','select',
  'public.can_all(''payroll'', true) or (employee_id = public.my_employee_id() and status in (''approved'',''paid''))');

-- Payroll runs: HR and the owner see all; Finance (and the accountant) see approved and paid runs.
select public._policy('payroll_runs','prun_select','select',
  'public.can_all(''payroll'', true) or (public.can(''payroll'') and status in (''approved'',''paid''))');

-- Advances: HR records them; once a run has deducted one it is fixed. Staff see their own.
select public._policy('salary_advances','adv_select','select',
  'public.can_all(''payroll'', true) or employee_id = public.my_employee_id()');
select public._policy('salary_advances','adv_insert','insert', null,
  'public.can_all(''payroll'', true) and recorded_by = auth.uid() and payroll_run_id is null');
select public._policy('salary_advances','adv_update','update',
  'public.can_all(''payroll'', true) and payroll_run_id is null',
  'public.can_all(''payroll'', true) and payroll_run_id is null');
select public._policy('salary_advances','adv_delete','delete','public.can_all(''payroll'', true) and payroll_run_id is null');

-- >>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>> 20261205001100_engineering.sql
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

-- >>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>> 20261205001200_marketing.sql
-- ============================================================================
-- Hangool ERP · 1200 · Marketing portal: leads, website content, real estate listings, public lead form.
-- Safe to re-run.
--   * Marketing: full access to leads (crm), website content and listings (marketing). No money: the
--     real_estate area (rent / sale agreements, rent payments) is taken away and contracts are closed to it.
--   * General manager: writes marketing and CRM again (0800 made them read-only). Owner: everything.
--   * Finance keeps clients (for invoices) but no longer reads leads or follow-ups.
--   * Website content: web_projects, web_gallery, web_videos, web_news with a "published" switch.
--   * Public (anon, the website): read-only views pub_projects, pub_gallery, pub_videos, pub_news, pub_listings
--     with published rows and safe columns only. No access to any table.
--   * Public lead form: submit_public_lead(), callable only by the public-lead Edge Function (service_role),
--     with a per-visitor and a daily rate limit. Photos go to the public "website" bucket.
-- ============================================================================

select public._ensure_enum('lead_source', array['whatsapp','website','walk_in','referral','facebook','phone','other','tiktok']);
-- New enum values can only be used once committed.
commit;

-- ---------------------------------------------------------------- permissions
insert into public.role_permissions (role_code, area, can_write, scope)
select r, a, w, s::public.perm_scope from (values
  ('marketing','marketing',true,'all'),('marketing','crm',true,'all'),
  ('general_manager','marketing',true,'all'),('general_manager','crm',true,'all')
) v(r, a, w, s)
on conflict (role_code, area) do update set can_write = excluded.can_write, scope = excluded.scope;

delete from public.role_permissions where role_code = 'marketing' and area = 'real_estate';

-- Leads and follow-ups: people who work leads (CRM writers: marketing, real estate officer, general manager,
-- owner) and whoever a lead is assigned to. Finance's read-only CRM access (for clients) no longer shows leads.
select public._policy('leads','leads_select','select','public.can(''crm'', true) or assigned_to = auth.uid()');
select public._policy('follow_ups','follow_ups_select','select','public.can(''crm'', true) or assigned_to = auth.uid()');

-- Contracts carry contract values (money): Finance, management and the client only.
select public._policy('contracts','contracts_select','select',
  'public.can_project(''finance'', project_id) or public.is_management() or public.is_project_client(project_id)');
select public._policy('contracts','contracts_insert','insert', null, 'public.can_all(''finance'', true) or public.is_management()');
select public._policy('contracts','contracts_update','update',
  'public.can_all(''finance'', true) or public.is_management()', 'public.can_all(''finance'', true) or public.is_management()');

-- ---------------------------------------------------------------- leads and listings
alter table public.leads add column if not exists notes text;

alter table public.properties add column if not exists bedrooms  int check (bedrooms is null or bedrooms between 0 and 100);
alter table public.properties add column if not exists bathrooms int check (bathrooms is null or bathrooms between 0 and 100);
alter table public.properties add column if not exists size_sqm  numeric(10,2) check (size_sqm is null or size_sqm >= 0);
alter table public.properties add column if not exists published boolean not null default false;
create index if not exists leads_property_idx on public.leads (property_id);
create index if not exists leads_source_idx on public.leads (source);

-- Marketing manages listings (properties and their units) next to the real estate officer.
do $$
declare t text;
begin
  foreach t in array array['properties','property_units'] loop
    perform public._policy(t, t||'_select','select','public.can(''real_estate'') or public.can(''marketing'') or public.can(''crm'')');
    perform public._policy(t, t||'_write','all',
      'public.can_all(''real_estate'', true) or public.can_all(''marketing'', true)',
      'public.can_all(''real_estate'', true) or public.can_all(''marketing'', true)');
  end loop;
end $$;

-- ---------------------------------------------------------------- website content
create table if not exists public.web_projects (
  id           uuid primary key default gen_random_uuid(),
  title        text not null check (length(title) between 1 and 160),
  slug         text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  location     text,
  category     text,                       -- villa, apartments, commercial, school ...
  summary      text,
  body         text,
  cover_url    text,
  year         int check (year is null or year between 1990 and 2100),
  sort_order   int not null default 0,
  published    boolean not null default false,
  published_at timestamptz,
  created_by   uuid references public.profiles(id) default auth.uid(),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create table if not exists public.web_gallery (
  id             uuid primary key default gen_random_uuid(),
  web_project_id uuid references public.web_projects(id) on delete set null,
  title          text,
  photo_url      text not null,
  sort_order     int not null default 0,
  published      boolean not null default false,
  created_by     uuid references public.profiles(id) default auth.uid(),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create table if not exists public.web_videos (
  id          uuid primary key default gen_random_uuid(),
  title       text not null check (length(title) between 1 and 160),
  youtube_url text not null check (youtube_url ~* '^https://(www\.|m\.)?(youtube\.com/(watch\?v=|shorts/|embed/)|youtu\.be/)[A-Za-z0-9_-]{11}'),
  description text,
  sort_order  int not null default 0,
  published   boolean not null default false,
  created_by  uuid references public.profiles(id) default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.web_news (
  id           uuid primary key default gen_random_uuid(),
  title        text not null check (length(title) between 1 and 200),
  slug         text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  summary      text,
  body         text,
  cover_url    text,
  published    boolean not null default false,
  published_at timestamptz,
  created_by   uuid references public.profiles(id) default auth.uid(),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- First time a row is published, stamp the date (kept if it is hidden and shown again).
create or replace function public.stamp_published_at()
returns trigger language plpgsql as $$
begin
  if new.published and new.published_at is null then new.published_at := now(); end if;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['web_projects','web_gallery','web_videos','web_news'] loop
    execute format('alter table public.%I enable row level security', t);
    perform public._std_triggers(t);
    perform public._policy(t, t||'_select', 'select', 'public.can(''marketing'')');
    perform public._policy(t, t||'_insert', 'insert', null, 'public.can_all(''marketing'', true)');
    perform public._policy(t, t||'_update', 'update', 'public.can_all(''marketing'', true)', 'public.can_all(''marketing'', true)');
    perform public._policy(t, t||'_delete', 'delete', 'public.can_all(''marketing'', true)');
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
  foreach t in array array['web_projects','web_news'] loop
    execute format('drop trigger if exists stamp_published_at on public.%I', t);
    execute format('create trigger stamp_published_at before insert or update on public.%I
                    for each row execute function public.stamp_published_at()', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- public read-only views (the website)
-- Owner-run (definer) views: published rows and safe columns only. The website reads these with the
-- anon key; it has no access to any table.
create or replace view public.pub_projects as
select id, slug, title, location, category, summary, body, cover_url, year, sort_order, published_at
from public.web_projects where published;

create or replace view public.pub_gallery as
select g.id, g.title, g.photo_url, g.sort_order, g.created_at,
       case when p.published then p.slug end as project_slug
from public.web_gallery g left join public.web_projects p on p.id = g.web_project_id
where g.published;

create or replace view public.pub_videos as
select id, title, description, youtube_url,
       substring(youtube_url from '(?:v=|youtu\.be/|shorts/|embed/)([A-Za-z0-9_-]{11})') as youtube_id,
       sort_order, created_at
from public.web_videos where published;

create or replace view public.pub_news as
select id, slug, title, summary, body, cover_url, published_at
from public.web_news where published;

create or replace view public.pub_listings as
select id, title, property_type, listing_type, location, description, price, rent_amount,
       bedrooms, bathrooms, size_sqm, photo_urls, status, updated_at
from public.properties
where published and status in ('available','reserved','sold');

revoke all on public.pub_projects, public.pub_gallery, public.pub_videos, public.pub_news, public.pub_listings from public, anon, authenticated;
grant select on public.pub_projects, public.pub_gallery, public.pub_videos, public.pub_news, public.pub_listings to anon, authenticated;

-- ---------------------------------------------------------------- public lead form
-- One row per accepted submission (hashed visitor address, no personal data) for rate limiting.
create table if not exists public.public_lead_log (
  id         bigint generated always as identity primary key,
  ip_hash    text not null,
  lead_id    uuid references public.leads(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists public_lead_log_ip_idx on public.public_lead_log (ip_hash, created_at desc);
alter table public.public_lead_log enable row level security;
revoke all on public.public_lead_log from anon, authenticated;
-- No policies: only submit_public_lead (definer) reads and writes it.

-- Called only by the public-lead Edge Function (service_role). Validates, rate-limits
-- (3 per visitor per 10 minutes, 10 per visitor per day, 300 a day overall) and saves the lead.
create or replace function public.submit_public_lead(
  p_name text, p_phone text, p_email text, p_message text, p_interest text, p_source text,
  p_listing uuid, p_ip_hash text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_phone text := nullif(btrim(coalesce(p_phone, '')), '');
  v_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  v_source public.lead_source := 'website';
  v_interest public.lead_interest := 'other';
  v_listing uuid;
begin
  if coalesce(length(p_ip_hash), 0) < 16 then raise exception 'Missing visitor key'; end if;
  if v_name is null or length(v_name) > 120 then raise exception 'Please give your name'; end if;
  if v_phone is null and v_email is null then raise exception 'Please give a phone number or an email'; end if;
  if v_phone is not null and v_phone !~ '^[+0-9 ()-]{6,25}$' then raise exception 'Phone number is not valid'; end if;
  if v_email is not null and (length(v_email) > 160 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then raise exception 'Email is not valid'; end if;
  if length(coalesce(p_message, '')) > 2000 then raise exception 'Message is too long'; end if;

  if (select count(*) from public.public_lead_log where ip_hash = p_ip_hash and created_at > now() - interval '10 minutes') >= 3
     or (select count(*) from public.public_lead_log where ip_hash = p_ip_hash and created_at > now() - interval '1 day') >= 10
     or (select count(*) from public.public_lead_log where created_at > now() - interval '1 day') >= 300 then
    raise exception 'rate_limited';
  end if;

  if p_source in ('website','facebook','tiktok','whatsapp') then v_source := p_source::public.lead_source; end if;
  if p_interest in ('construction','property_buy','property_rent','other') then v_interest := p_interest::public.lead_interest; end if;
  -- Only a published listing can be linked.
  select id into v_listing from public.properties where id = p_listing and published;
  if v_listing is not null and p_interest is null then v_interest := 'property_buy'; end if;

  insert into public.leads (name, phone, email, source, status, interest, message, property_id)
  values (v_name, v_phone, v_email, v_source, 'new', v_interest, nullif(btrim(coalesce(p_message, '')), ''), v_listing)
  returning id into v_id;
  insert into public.public_lead_log (ip_hash, lead_id) values (p_ip_hash, v_id);
  delete from public.public_lead_log where created_at < now() - interval '30 days';

  perform public.notify_role(r, 'New website lead: ' || v_name, coalesce(left(p_message, 140), v_phone, v_email),
                             '/marketing/leads', 'info', 'leads', v_id)
  from unnest(array['marketing','general_manager']) r;
  return v_id;
end $$;
revoke all on function public.submit_public_lead(text, text, text, text, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.submit_public_lead(text, text, text, text, text, text, uuid, text) to service_role;

-- ---------------------------------------------------------------- lead -> client
-- A signed (won) lead becomes a client record (once). The owner then creates the client's login in
-- Staff & roles by linking this client, as for any other client.
create or replace function public.convert_lead_to_client(p_lead uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare l public.leads; v_client uuid;
begin
  if public.can('crm', true) is not true then raise exception 'You cannot convert leads'; end if;
  select * into l from public.leads where id = p_lead for update;
  if l.id is null then raise exception 'Lead not found'; end if;
  if l.status <> 'signed' then raise exception 'Only a signed (won) lead can become a client'; end if;
  select id into v_client from public.clients where lead_id = l.id;
  if v_client is not null then return v_client; end if;
  insert into public.clients (lead_id, name, phone, email, notes)
  values (l.id, l.name, l.phone, l.email, nullif(concat_ws(E'\n', l.message, l.notes), ''))
  returning id into v_client;
  perform public.notify_role(r, 'New client from a lead: ' || l.name, 'Create the client''s login in Staff & roles.',
                             '/owner/staff', 'info', 'clients', v_client, auth.uid())
  from unnest(array['owner','general_manager']) r;
  return v_client;
end $$;
revoke all on function public.convert_lead_to_client(uuid) from public, anon;
grant execute on function public.convert_lead_to_client(uuid) to authenticated;

-- ---------------------------------------------------------------- website photos (public bucket)
-- Anyone can open a file by its address (the website shows them); only marketing, the general manager and
-- the owner upload or delete. There is no public listing of the bucket (no select policy for anon).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('website', 'website', true, 10485760, array['image/jpeg','image/png','image/webp','image/gif'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

select public._storage_policy('erp_website_read', 'select', $p$bucket_id = 'website' and public.can('marketing')$p$, null);
select public._storage_policy('erp_website_insert', 'insert', null, $p$bucket_id = 'website' and public.can_all('marketing', true)$p$);
select public._storage_policy('erp_website_update', 'update',
  $p$bucket_id = 'website' and public.can_all('marketing', true)$p$, $p$bucket_id = 'website' and public.can_all('marketing', true)$p$);
select public._storage_policy('erp_website_delete', 'delete', $p$bucket_id = 'website' and public.can_all('marketing', true)$p$, null);

-- >>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>> 20261206001300_roles_stages.sql
-- ============================================================================
-- Hangool ERP · 1300 · Portals for the remaining staff roles, stage money rules, progress. Safe to re-run.
--   * Site supervisor works like the site engineer (assigned projects, no money).
--   * The general manager may decide step 1 (project manager) of a stage completion.
--   * Stage amounts: milestone amounts only by owner / Finance; budgets only by owner, general manager,
--     the project's manager and the quantity surveyor — through set_stage_amounts().
--   * Daily reports carry a real stage progress %, which updates the stage; managers can override it
--     (override_stage_progress) and every override is written to the audit log.
-- ============================================================================

-- ---------------------------------------------------------------- permissions
-- Site supervisor = site engineer: site work and read-only drawings on assigned projects, no budgets/costs.
insert into public.role_permissions (role_code, area, can_write, scope)
select r, a, w, s::public.perm_scope from (values
  ('site_supervisor','site',true,'assigned'),('site_supervisor','design',false,'assigned'),
  ('site_supervisor','documents',true,'assigned')
) v(r, a, w, s)
on conflict (role_code, area) do update set can_write = excluded.can_write, scope = excluded.scope;
delete from public.role_permissions
 where role_code = 'site_supervisor' and area in ('projects','procurement','inventory','boq');

-- ---------------------------------------------------------------- general manager stands in for step 1
-- Step 1 of a stage completion belongs to the project manager. The general manager may decide it too.
create or replace function public.gm_may_cover(p_step uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.approvals a join public.roles r on r.id = a.required_role_id
    where a.id = p_step and a.approval_type = 'stage_completion' and r.code = 'project_manager');
$$;
revoke all on function public.gm_may_cover(uuid) from public, anon;
grant execute on function public.gm_may_cover(uuid) to authenticated;

create or replace function public.approval_step_candidates(p_step uuid) returns setof uuid
language sql stable security definer set search_path = public as $$
  with s as (
    select a.*, r.code as role_code, public._entity_project(a.entity_table, a.entity_id) as project_id
    from public.approvals a join public.roles r on r.id = a.required_role_id where a.id = p_step)
  select distinct ur.user_id
  from s
  join public.user_roles ur on ur.revoked_at is null
   and (ur.role_id = s.required_role_id
        or (ur.role_id = (select id from public.roles where code = 'general_manager') and (public.manager_may_decide(s.id) or public.gm_may_cover(s.id))))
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
     and not public.team_manager_may_decide(s.id) then
    raise exception 'This step needs the % role', v_role;
  end if;
  if not exists (select 1 from public.approval_step_candidates(s.id) c where c = v_user) then
    raise exception 'Only the % assigned to this project can decide this step', replace(v_role, '_', ' ');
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

-- ---------------------------------------------------------------- stage amounts
-- Milestone payment amounts: owner and Finance only. Budgets: owner, general manager, the project's manager
-- and the quantity surveyor. Writes by signed-in users must go through set_stage_amounts(); the trigger
-- stops direct edits (server-side logic such as the BOQ approval keeps working).
alter table public.daily_reports add column if not exists stage_progress_pct int
  check (stage_progress_pct is null or stage_progress_pct between 0 and 100);

create or replace function public.guard_stage_amounts() returns trigger
language plpgsql as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if tg_op = 'INSERT' then
    if new.milestone_amount <> 0 or new.budget_amount <> 0 then
      raise exception 'Create the stage first, then set its amounts with set_stage_amounts()';
    end if;
  else
    if new.milestone_amount is distinct from old.milestone_amount then
      raise exception 'Only the owner and Finance can change milestone amounts';
    end if;
    if new.budget_amount is distinct from old.budget_amount then
      raise exception 'Only the owner, general manager, project manager and quantity surveyor can change stage budgets';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists guard_stage_amounts on public.stages;
create trigger guard_stage_amounts before insert or update on public.stages
  for each row execute function public.guard_stage_amounts();

create or replace function public.set_stage_amounts(p_stage uuid, p_budget numeric, p_milestone numeric)
returns void language plpgsql security definer set search_path = public as $$
declare s public.stages;
begin
  select * into s from public.stages where id = p_stage for update;
  if not found then raise exception 'Stage not found'; end if;
  if s.status = 'verified' then raise exception 'This stage is already verified'; end if;
  if p_budget is null or p_budget < 0 or p_milestone is null or p_milestone < 0 then
    raise exception 'Amounts cannot be negative';
  end if;
  if p_milestone is distinct from s.milestone_amount
     and not (public.is_owner() or public.has_role('finance')) then
    raise exception 'Only the owner and Finance can change milestone amounts';
  end if;
  if p_budget is distinct from s.budget_amount
     and not (public.is_owner() or public.has_role('general_manager') or public.has_role('qs')
              or public.can_project('projects', s.project_id, true)) then
    raise exception 'Only the owner, general manager, project manager and quantity surveyor can change stage budgets';
  end if;
  update public.stages set budget_amount = p_budget, milestone_amount = p_milestone where id = p_stage;
end $$;
revoke all on function public.set_stage_amounts(uuid, numeric, numeric) from public, anon;
grant execute on function public.set_stage_amounts(uuid, numeric, numeric) to authenticated;

-- ---------------------------------------------------------------- stage progress
-- A daily report with a stage and a progress % sets that stage's progress (unless the stage is verified).
create or replace function public.apply_report_progress() returns trigger
language plpgsql security definer set search_path = public as $$
declare s public.stages;
begin
  if new.stage_id is null or new.stage_progress_pct is null then return new; end if;
  if tg_op = 'UPDATE' and new.stage_progress_pct is not distinct from old.stage_progress_pct
     and new.stage_id is not distinct from old.stage_id then return new; end if;
  select * into s from public.stages where id = new.stage_id for update;
  if not found or s.project_id <> new.project_id then raise exception 'The stage does not belong to this project'; end if;
  if s.status = 'verified' then return new; end if;
  update public.stages set
    progress_pct = new.stage_progress_pct,
    status = case when new.stage_progress_pct >= 100 then 'done'
                  when s.status = 'pending' and new.stage_progress_pct > 0 then 'in_progress'
                  when s.status = 'done' and new.stage_progress_pct < 100 then 'in_progress'
                  else s.status end::public.stage_status,
    actual_start = case when new.stage_progress_pct > 0 then coalesce(actual_start, new.report_date) else actual_start end,
    completed_at = case when new.stage_progress_pct >= 100 then coalesce(completed_at, new.report_date) else null end
  where id = s.id;
  return new;
end $$;
drop trigger if exists apply_report_progress on public.daily_reports;
create trigger apply_report_progress after insert or update on public.daily_reports
  for each row execute function public.apply_report_progress();

-- Manager override of a stage's progress: needs a reason, and writes who / when / old / new to the audit log.
create or replace function public.override_stage_progress(p_stage uuid, p_pct int, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare s public.stages;
begin
  select * into s from public.stages where id = p_stage for update;
  if not found then raise exception 'Stage not found'; end if;
  if not (public.is_owner() or public.can_project('projects', s.project_id, true)) then
    raise exception 'Only the owner, general manager or the project manager can override progress';
  end if;
  if s.status = 'verified' then raise exception 'This stage is already verified'; end if;
  if p_pct is null or p_pct < 0 or p_pct > 100 then raise exception 'Progress must be between 0 and 100'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Please give a reason for the override'; end if;
  update public.stages set
    progress_pct = p_pct,
    status = case when p_pct >= 100 then 'done'
                  when s.status = 'pending' and p_pct > 0 then 'in_progress'
                  when s.status = 'done' and p_pct < 100 then 'in_progress'
                  else s.status end::public.stage_status,
    completed_at = case when p_pct >= 100 then coalesce(completed_at, current_date) else null end
  where id = p_stage;
  insert into public.audit_log (actor_id, action, table_name, record_id, old_values, new_values)
  values (auth.uid(), 'update', 'stages', p_stage::text,
          jsonb_build_object('event', 'progress_override', 'progress_pct', s.progress_pct, 'status', s.status),
          jsonb_build_object('event', 'progress_override', 'progress_pct', p_pct, 'reason', trim(p_reason)));
end $$;
revoke all on function public.override_stage_progress(uuid, int, text) from public, anon;
grant execute on function public.override_stage_progress(uuid, int, text) to authenticated;

-- ---------------------------------------------------------------- project money
-- A project manager (project write on assigned projects) may edit a project, but not its contract value or budget.
create or replace function public.guard_project_money() returns trigger
language plpgsql as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if (new.contract_value is distinct from old.contract_value or new.budget is distinct from old.budget)
     and not (public.is_owner() or public.has_role('general_manager')) then
    raise exception 'Only the owner and general manager can change the contract value or budget';
  end if;
  return new;
end $$;
drop trigger if exists guard_project_money on public.projects;
create trigger guard_project_money before update on public.projects
  for each row execute function public.guard_project_money();

-- >>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>> 20261206001400_approvals_finance_gates.sql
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

-- >>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>> 20261216001500_inventory_categories.sql
-- Inventory categories: a managed list the owner and the storekeeper can add to.
-- inventory_items.category stays a plain text column (so existing items and reports keep working);
-- this table feeds the category dropdown.

create table if not exists public.inventory_categories (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(trim(name)) between 1 and 60),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists inventory_categories_name_key on public.inventory_categories (lower(trim(name)));
select public._std_triggers('inventory_categories');
alter table public.inventory_categories enable row level security;

-- Same people who can see / change items.
select public._policy('inventory_categories','invcat_select','select',
  'public.can(''inventory'') or public.can(''procurement'') or public.can(''boq'') or public.can(''finance'')');
select public._policy('inventory_categories','invcat_insert','insert', null, 'public.can_all(''inventory'', true)');
select public._policy('inventory_categories','invcat_update','update','public.can_all(''inventory'', true)','public.can_all(''inventory'', true)');
select public._policy('inventory_categories','invcat_delete','delete','public.is_owner()');

-- Starter list + every category already used by an item.
insert into public.inventory_categories (name)
select distinct on (lower(trim(n))) trim(n) from (
  select unnest(array['Cement & concrete','Steel & rebar','Blocks & bricks','Sand & aggregate','Plumbing','Paint & finishes','Tools & equipment',
                      'Electrical','Doors & windows','Timber & formwork','Roofing','Hardware','Fuel']) as n
  union all
  select category from public.inventory_items where coalesce(trim(category), '') <> ''
) s
on conflict do nothing;

-- Removing more than is in stock (stock out, or a negative adjustment) is refused with a readable message.
create or replace function public.record_stock_movement(
  p_item uuid, p_direction text, p_quantity numeric, p_project uuid default null,
  p_from_project uuid default null, p_note text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_id uuid; v_cost numeric; v_name text; v_value numeric; v_on_hand numeric;
  v_limit numeric := public.setting_num('stock_adjust_approval_limit', 200);
  v_status text := 'applied';
begin
  if v_user is null then raise exception 'Not signed in'; end if;
  if public.can_all('inventory', true) is not true then raise exception 'Only the storekeeper can record stock movements'; end if;
  select unit_cost, name into v_cost, v_name from public.inventory_items where id = p_item;
  if not found then raise exception 'Item not found'; end if;
  if p_direction not in ('in','out','transfer','adjust') then raise exception 'Unknown movement'; end if;
  if p_quantity is null or p_quantity = 0 or (p_direction <> 'adjust' and p_quantity < 0) then
    raise exception 'Enter a quantity';
  end if;
  if p_direction in ('in','adjust') and coalesce(trim(p_note), '') = '' then raise exception 'Please give a reason'; end if;
  if p_direction = 'out' and p_project is null then raise exception 'Choose the project'; end if;
  if p_direction = 'transfer' and (p_project is null or p_from_project is null or p_project = p_from_project) then
    raise exception 'Choose two different projects';
  end if;
  select qty_on_hand into v_on_hand from public.inventory_items where id = p_item;
  if (p_direction = 'out' and p_quantity > v_on_hand) or (p_direction = 'adjust' and p_quantity < 0 and -p_quantity > v_on_hand) then
    raise exception 'Not enough stock. Only % in stock.', trim_scale(v_on_hand)::text;
  end if;
  if p_direction = 'adjust' then
    v_value := round(abs(p_quantity) * coalesce(v_cost, 0), 2);
    if not public.is_owner() and v_value > v_limit then v_status := 'pending'; end if;
  end if;

  insert into public.stock_movements (item_id, direction, quantity, unit_cost, project_id, from_project_id, recorded_by, note, status,
                                      condition)
  values (p_item, p_direction::public.stock_direction, p_quantity, v_cost,
          case when p_direction in ('out','transfer','in') then p_project end,
          case when p_direction = 'transfer' then p_from_project end,
          v_user, nullif(trim(p_note), ''), v_status,
          case when p_direction = 'adjust' and p_quantity < 0 then 'damaged' else 'ok' end::public.stock_condition)
  returning id into v_id;

  if v_status = 'pending' then
    perform public.request_approval('stock_adjustment', 'stock_movements', v_id,
      'Stock adjustment: ' || v_name || ' (' || p_quantity || ')', v_value, null, '/inventory/movements');
  end if;
  return v_id;
end $$;
grant execute on function public.record_stock_movement(uuid, text, numeric, uuid, uuid, text) to authenticated;

-- >>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>> 20261216001600_employee_login_owner_only.sql
-- Only the owner may link, change or remove an employee's sign-in account (employees.user_id).
-- HR can still edit everything else. Service-role / SQL-editor changes (no signed-in user) are not affected.
create or replace function public.guard_employee_login()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.is_owner() then return new; end if;
  if tg_op = 'INSERT' then
    if new.user_id is not null then raise exception 'Only the owner can link a sign-in account'; end if;
  elsif new.user_id is distinct from old.user_id then
    raise exception 'Only the owner can link or change a sign-in account';
  end if;
  return new;
end $$;
drop trigger if exists guard_employee_login on public.employees;
create trigger guard_employee_login before insert or update on public.employees
  for each row execute function public.guard_employee_login();

-- >>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>> 20261220000100_help_playlist_setting.sql
-- Help button: the owner pastes the YouTube playlist link of the ERP training videos under Administration > Settings.
-- Everyone signed in as staff can read it (the "?" button in the top bar opens it); only the owner can change it
-- (settings_write is already owner-only).
insert into public.settings (key, value) values ('help_playlist_url', '""')
on conflict (key) do nothing;

select public._policy('settings','settings_select','select',
  'public.is_owner() or key in (''company'',''currency'')
   or (public.is_staff() and key in (''require_staff_2fa'',''payment_two_approval_threshold'',''default_stage_names'',
                                     ''expense_approval_limit'',''manager_approval_limit'',''stock_adjust_approval_limit'',
                                     ''help_playlist_url''))');
