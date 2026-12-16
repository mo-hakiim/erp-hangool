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
