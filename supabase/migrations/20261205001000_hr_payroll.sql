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
