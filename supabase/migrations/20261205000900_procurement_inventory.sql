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
