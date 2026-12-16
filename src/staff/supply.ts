// Shared data for the Procurement and Inventory portals. Reads go through Row Level Security;
// every write goes through a database function (create_purchase_order, receive_purchase_order,
// record_stock_movement …) or a table the role may write (suppliers, inventory_items).
import { supabase } from "@/lib/supabase";
import { must } from "@/owner/useQuery";
import type { AuthContextValue } from "@/auth/AuthProvider";

export const UNITS = ["bag", "ton", "piece", "m2", "m3", "kg", "m", "litre", "bar", "bucket"] as const;

export type Ref = { code: string; name: string } | null;
export type Item = {
  id: string; sku: string; name: string; category: string | null; unit: string; location: string | null;
  unit_cost: number; qty_on_hand: number; reorder_level: number | null;
};
export type Supplier = {
  id: string; name: string; contact_name: string | null; phone: string | null; email: string | null; materials: string | null;
  payment_terms: string | null; notes: string | null; is_active: boolean;
};
export type RequestLine = { id: string; inventory_item_id: string; quantity: number; item: { name: string; unit: string } | null };
export type PurchaseRequest = {
  id: string; request_no: string; project_id: string | null; needed_by: string | null; notes: string | null; status: string;
  created_at: string; requested_by: string; project: Ref; requester: string; lines: RequestLine[]; summary: string;
};
export type PoLine = {
  id: string; item_id: string; quantity: number; unit_price: number; qty_received: number; line_total: number;
  item: { name: string; unit: string } | null;
};
export type PurchaseOrder = {
  id: string; po_number: string; status: string; total_amount: number; expected_at: string | null; created_at: string;
  notes: string | null; supplier_id: string; project_id: string | null; request_id: string | null;
  supplier: string; project: Ref; lines: PoLine[]; received_value: number;
};
export type Movement = {
  id: string; direction: string; quantity: number; unit_cost: number; status: string; note: string | null; moved_at: string;
  item_id: string; project_id: string | null; from_project_id: string | null; purchase_order_id: string | null; supplier_id: string | null;
  item: { name: string; unit: string } | null; project: Ref; from: Ref; recorder: string; value: number;
};

const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null);
const num = (v: unknown) => Number(v ?? 0);

/** Who may do what in these portals (the database checks the same rules again). */
export function supplyRights(a: AuthContextValue) {
  return {
    buy: a.can("procurement", true),                      // suppliers, requests review, POs, receiving
    stock: a.can("inventory", true),                      // items and stock movements
    request: a.hasRole("owner", "general_manager", "procurement", "storekeeper"),
  };
}

export async function loadItems(): Promise<Item[]> {
  const rows = must(await supabase.from("inventory_items")
    .select("id, sku, name, category, unit, location, unit_cost, qty_on_hand, reorder_level").order("name"));
  return (rows as Item[]).map((r) => ({ ...r, unit_cost: num(r.unit_cost), qty_on_hand: num(r.qty_on_hand), reorder_level: r.reorder_level == null ? null : num(r.reorder_level) }));
}

/** Starter categories, always offered even before the categories table has them. */
export const DEFAULT_CATEGORIES = ["Cement & concrete", "Steel & rebar", "Blocks & bricks", "Sand & aggregate", "Plumbing", "Paint & finishes", "Tools & equipment",
  "Electrical", "Doors & windows", "Timber & formwork", "Roofing", "Hardware", "Fuel"] as const;

/** Category list for dropdowns: the managed list + any category already on an item, A–Z, no duplicates (case-insensitive). */
export async function loadCategories(items: Item[] = []): Promise<string[]> {
  const res = await supabase.from("inventory_categories").select("name").order("name");
  const names = [...DEFAULT_CATEGORIES, ...((res.data as Array<{ name: string }> | null) ?? []).map((r) => r.name), ...items.map((i) => i.category ?? "")];
  const seen = new Map<string, string>();
  for (const n of names) { const k = n.trim().toLowerCase(); if (k && !seen.has(k)) seen.set(k, n.trim()); }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

export async function addCategory(name: string) {
  const { error } = await supabase.from("inventory_categories").insert({ name: name.trim() });
  if (error && error.code !== "23505") throw new Error(error.message); // 23505 = already there: fine
}

export const isLow = (i: Item) => i.reorder_level != null && i.qty_on_hand <= i.reorder_level;

export async function loadSuppliers(): Promise<Supplier[]> {
  return must(await supabase.from("suppliers")
    .select("id, name, contact_name, phone, email, materials, payment_terms, notes, is_active").order("name")) as Supplier[];
}

export async function loadProjects() {
  return must(await supabase.from("projects").select("id, code, name").order("code", { ascending: false })) as Array<{ id: string; code: string; name: string }>;
}

export async function loadRequests(): Promise<PurchaseRequest[]> {
  const rows = must(await supabase.from("material_requests")
    .select("id, request_no, project_id, needed_by, notes, status, created_at, requested_by, project:projects(code, name), requester:profiles!material_requests_requested_by_fkey(full_name), lines:request_items(id, inventory_item_id, quantity, item:inventory_items(name, unit))")
    .order("created_at", { ascending: false }));
  return (rows as unknown as Array<Record<string, unknown>>).map((r) => {
    const lines = ((r.lines as RequestLine[]) ?? []).map((l) => ({ ...l, quantity: num(l.quantity), item: one(l.item) }));
    return {
      ...(r as unknown as PurchaseRequest), project: one(r.project as Ref), requester: one(r.requester as { full_name: string })?.full_name ?? "—",
      lines, summary: lines.map((l) => `${l.item?.name ?? "?"} × ${l.quantity}`).join(", "),
    };
  });
}

export async function loadOrders(): Promise<PurchaseOrder[]> {
  const rows = must(await supabase.from("purchase_orders")
    .select("id, po_number, status, total_amount, expected_at, created_at, notes, supplier_id, project_id, request_id, supplier:suppliers(name), project:projects(code, name), lines:purchase_order_items(id, item_id, quantity, unit_price, qty_received, line_total, item:inventory_items(name, unit))")
    .order("created_at", { ascending: false }));
  return (rows as unknown as Array<Record<string, unknown>>).map((r) => {
    const lines = ((r.lines as PoLine[]) ?? []).map((l) => ({
      ...l, quantity: num(l.quantity), unit_price: num(l.unit_price), qty_received: num(l.qty_received), line_total: num(l.line_total), item: one(l.item),
    }));
    return {
      ...(r as unknown as PurchaseOrder), total_amount: num(r.total_amount), supplier: one(r.supplier as { name: string })?.name ?? "—",
      project: one(r.project as Ref), lines, received_value: lines.reduce((s, l) => s + l.qty_received * l.unit_price, 0),
    };
  });
}

export async function loadMovements(opts: { since?: string; limit?: number } = {}): Promise<Movement[]> {
  let q = supabase.from("stock_movements")
    .select("id, direction, quantity, unit_cost, status, note, moved_at, item_id, project_id, from_project_id, purchase_order_id, supplier_id, item:inventory_items(name, unit), project:projects!stock_movements_project_id_fkey(code, name), from:projects!stock_movements_from_project_id_fkey(code, name), recorder:profiles!stock_movements_recorded_by_fkey(full_name)")
    .order("moved_at", { ascending: false });
  if (opts.since) q = q.gte("moved_at", opts.since);
  if (opts.limit) q = q.limit(opts.limit);
  const rows = must(await q);
  return (rows as unknown as Array<Record<string, unknown>>).map((r) => {
    const quantity = num(r.quantity), unit_cost = num(r.unit_cost);
    return {
      ...(r as unknown as Movement), quantity, unit_cost, value: Math.abs(quantity) * unit_cost,
      item: one(r.item as Movement["item"]), project: one(r.project as Ref), from: one(r.from as Ref),
      recorder: one(r.recorder as { full_name: string })?.full_name ?? "—",
    };
  });
}

export type ProjectMaterials = { project_id: string; project: string; value: number; moves: Movement[] };

/** Value of materials each project received (issued out + transfers in − returns − transfers out). */
export function materialsByProject(moves: Movement[]): ProjectMaterials[] {
  const map = new Map<string, ProjectMaterials>();
  const add = (id: string | null, ref: Ref, m: Movement, sign: number) => {
    if (!id) return;
    const p = map.get(id) ?? { project_id: id, project: ref ? `${ref.code} · ${ref.name}` : "—", value: 0, moves: [] };
    p.value += sign * m.value;
    p.moves.push(m);
    map.set(id, p);
  };
  for (const m of moves) {
    if (m.status !== "applied") continue;
    if (m.direction === "out") add(m.project_id, m.project, m, 1);
    else if (m.direction === "in" && m.project_id && !m.purchase_order_id) add(m.project_id, m.project, m, -1);
    else if (m.direction === "transfer") { add(m.project_id, m.project, m, 1); add(m.from_project_id, m.from, m, -1); }
  }
  return [...map.values()].sort((a, b) => b.value - a.value);
}

export const projectLabel = (p: Ref) => (p ? `${p.code} · ${p.name}` : null);
export const monthStartIso = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1).toISOString(); };
