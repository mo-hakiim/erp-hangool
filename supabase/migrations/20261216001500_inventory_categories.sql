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
