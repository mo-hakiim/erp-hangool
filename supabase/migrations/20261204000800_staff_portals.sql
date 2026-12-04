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
