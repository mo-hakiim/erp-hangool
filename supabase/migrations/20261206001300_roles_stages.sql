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
