// Owner reports: live numbers from the database (the owner reads every table under RLS).
// Money, purchase orders and leads are counted inside the chosen period; projects, stock and headcount are as of today.
import { supabase } from "@/lib/supabase";
import { must } from "@/owner/useQuery";

export type Range = { from: string; to: string }; // inclusive dates, YYYY-MM-DD

const n = (v: unknown) => Number(v ?? 0);
const isoDay = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);

/** Today, the last 7 days, or this calendar month. */
export function rangeFor(period: "daily" | "weekly" | "monthly", now = new Date()): Range {
  const to = isoDay(now);
  if (period === "daily") return { from: to, to };
  if (period === "weekly") return { from: isoDay(new Date(now.getTime() - 6 * 86_400_000)), to };
  return { from: isoDay(new Date(now.getFullYear(), now.getMonth(), 1)), to };
}
const endExclusive = (r: Range) => isoDay(new Date(Date.parse(`${r.to}T12:00:00`) + 86_400_000));

export type FinanceReport = {
  income: number; expenses: number; outstanding: number; overdue: number;
  /** Payments confirmed in the period, and invoices issued in the period. */
  received: number; receivedCount: number; invoicesIssued: number; invoicesIssuedAmount: number;
  accounts: Array<{ code: string; name: string; type: "income" | "expense"; amount: number }>;
};

export async function financeReport(r: Range): Promise<FinanceReport> {
  const [lines, accounts, invoices, pays, issued] = await Promise.all([
    supabase.from("journal_lines").select("debit, credit, account_id, entry:journal_entries!inner(entry_date, status)")
      .eq("entry.status", "posted").gte("entry.entry_date", r.from).lte("entry.entry_date", r.to),
    supabase.from("chart_of_accounts").select("id, code, name, type").in("type", ["income", "expense"]),
    supabase.from("invoices").select("amount, amount_paid, status").in("status", ["pending", "partially_paid", "overdue"]),
    supabase.from("payments").select("amount").eq("status", "confirmed").gte("paid_at", r.from).lt("paid_at", endExclusive(r)),
    supabase.from("invoices").select("amount").neq("status", "draft").neq("status", "cancelled").gte("issue_date", r.from).lte("issue_date", r.to),
  ]);
  const paid = must(pays) as Array<{ amount: number }>, iss = must(issued) as Array<{ amount: number }>;
  const acc = new Map((must(accounts) as Array<{ id: string; code: string; name: string; type: "income" | "expense" }>).map((a) => [a.id, { ...a, amount: 0 }]));
  for (const l of must(lines) as unknown as Array<{ debit: number; credit: number; account_id: string }>) {
    const a = acc.get(l.account_id);
    if (a) a.amount += a.type === "income" ? n(l.credit) - n(l.debit) : n(l.debit) - n(l.credit);
  }
  const used = [...acc.values()].filter((a) => a.amount !== 0).sort((a, b) => a.type.localeCompare(b.type) * -1 || a.code.localeCompare(b.code));
  const open = (must(invoices) as Array<{ amount: number; amount_paid: number; status: string }>).map((i) => ({ due: n(i.amount) - n(i.amount_paid), overdue: i.status === "overdue" }));
  return {
    income: used.filter((a) => a.type === "income").reduce((s, a) => s + a.amount, 0),
    expenses: used.filter((a) => a.type === "expense").reduce((s, a) => s + a.amount, 0),
    outstanding: open.reduce((s, i) => s + i.due, 0),
    overdue: open.filter((i) => i.overdue).reduce((s, i) => s + i.due, 0),
    received: paid.reduce((a, p) => a + n(p.amount), 0), receivedCount: paid.length,
    invoicesIssued: iss.length, invoicesIssuedAmount: iss.reduce((a, p) => a + n(p.amount), 0),
    accounts: used.map(({ code, name, type, amount }) => ({ code, name, type, amount })),
  };
}

export type ProjectRow = { code: string; name: string; status: string; progress: number; budget: number; actual: number; invoiced: number; collected: number; contract: number; endDate: string; delayed: boolean };
export async function projectReport(): Promise<ProjectRow[]> {
  const rows = must(await supabase.from("project_summary")
    .select("code, name, status, progress_pct, budget, actual_cost, invoiced, collected, contract_value, end_date, is_delayed").order("code")) as Array<Record<string, unknown>>;
  return rows.map((p) => ({
    code: String(p.code), name: String(p.name), status: String(p.status), progress: n(p.progress_pct),
    budget: n(p.budget), actual: n(p.actual_cost), invoiced: n(p.invoiced), collected: n(p.collected),
    contract: n(p.contract_value), endDate: p.end_date ? String(p.end_date) : "", delayed: p.is_delayed === true,
  }));
}

export type PoRow = { po: string; supplier: string; project: string; amount: number; status: string; date: string };
export async function procurementReport(r: Range): Promise<PoRow[]> {
  const rows = must(await supabase.from("purchase_orders")
    .select("po_number, total_amount, status, created_at, supplier:suppliers(name), project:projects(code, name)")
    .not("status", "in", "(cancelled,rejected)")
    .gte("created_at", r.from).lt("created_at", endExclusive(r))
    .order("created_at", { ascending: false })) as unknown as Array<{
      po_number: string; total_amount: number; status: string; created_at: string; supplier: { name: string } | null; project: { code: string; name: string } | null;
    }>;
  return rows.map((o) => ({
    po: o.po_number, supplier: o.supplier?.name ?? "—", project: o.project ? `${o.project.code} · ${o.project.name}` : "—",
    amount: n(o.total_amount), status: o.status, date: o.created_at.slice(0, 10),
  }));
}

export type StockRow = { name: string; category: string; unit: string; qty: number; min: number | null; cost: number; value: number; low: boolean };
export async function inventoryReport(): Promise<StockRow[]> {
  const rows = must(await supabase.from("inventory_items").select("name, category, unit, qty_on_hand, unit_cost, reorder_level").order("name")) as Array<Record<string, unknown>>;
  return rows.map((i) => {
    const qty = n(i.qty_on_hand), cost = n(i.unit_cost);
    return { name: String(i.name), category: i.category ? String(i.category) : "", unit: String(i.unit), qty, min: i.reorder_level == null ? null : n(i.reorder_level), cost, value: qty * cost, low: i.reorder_level != null && qty <= n(i.reorder_level) };
  }).sort((a, b) => b.value - a.value);
}

export type HrReport = {
  departments: Array<{ department: string; headcount: number; onLeave: number }>;
  runs: Array<{ month: string; status: string; employees: number; gross: number; deductions: number; net: number }>;
};
export async function hrReport(r: Range): Promise<HrReport> {
  const [emps, runs] = await Promise.all([
    supabase.from("employees").select("department, status").neq("status", "left"),
    // Payroll months that touch the period (approved or paid only).
    supabase.from("payroll_runs").select("period_month, status, employee_count, total_basic, total_allowances, total_deductions, total_net")
      .in("status", ["approved", "paid"]).gte("period_month", `${r.from.slice(0, 7)}-01`).lte("period_month", r.to).order("period_month"),
  ]);
  const dep = new Map<string, { department: string; headcount: number; onLeave: number }>();
  for (const e of must(emps) as Array<{ department: string | null; status: string }>) {
    const k = e.department?.trim() || "—";
    const d = dep.get(k) ?? { department: k, headcount: 0, onLeave: 0 };
    d.headcount += 1;
    if (e.status === "on_leave") d.onLeave += 1;
    dep.set(k, d);
  }
  return {
    departments: [...dep.values()].sort((a, b) => b.headcount - a.headcount),
    runs: (must(runs) as Array<Record<string, unknown>>).map((x) => ({
      month: String(x.period_month).slice(0, 7), status: String(x.status), employees: n(x.employee_count),
      gross: n(x.total_basic) + n(x.total_allowances), deductions: n(x.total_deductions), net: n(x.total_net),
    })),
  };
}

export async function marketingReport(r: Range): Promise<Array<{ source: string; status: string }>> {
  return must(await supabase.from("leads").select("source, status")
    .gte("created_at", r.from).lt("created_at", endExclusive(r))) as Array<{ source: string; status: string }>;
}

/** Extra procurement figures: purchase requests raised in the period and still open now. */
export async function procurementExtra(r: Range) {
  const [inPeriod, open] = await Promise.all([
    supabase.from("material_requests").select("id", { count: "exact", head: true }).gte("created_at", r.from).lt("created_at", endExclusive(r)),
    supabase.from("material_requests").select("id", { count: "exact", head: true }).in("status", ["submitted", "pm_approved", "sourcing"]),
  ]);
  return { requests: inPeriod.count ?? 0, openRequests: open.count ?? 0 };
}

/** Stock movements recorded in the period (applied only): count and value per direction. */
export async function stockMovementsReport(r: Range) {
  const rows = must(await supabase.from("stock_movements").select("direction, quantity, unit_cost")
    .eq("status", "applied").gte("moved_at", r.from).lt("moved_at", endExclusive(r))) as Array<{ direction: string; quantity: number; unit_cost: number }>;
  const by = (d: string) => { const x = rows.filter((m) => m.direction === d); return { count: x.length, value: x.reduce((a, m) => a + Math.abs(n(m.quantity)) * n(m.unit_cost), 0) }; };
  return { in: by("in"), out: by("out"), adjust: by("adjust"), transfer: by("transfer") };
}

/** People figures for the period: attendance days, leave requests, new hires, salary advances. */
export async function hrExtra(r: Range) {
  const [att, leave, hires, adv] = await Promise.all([
    supabase.from("staff_attendance").select("status").gte("work_date", r.from).lte("work_date", r.to),
    supabase.from("leave_requests").select("status").lte("start_date", r.to).gte("end_date", r.from),
    supabase.from("employees").select("id", { count: "exact", head: true }).gte("hire_date", r.from).lte("hire_date", r.to),
    supabase.from("salary_advances").select("amount").gte("advance_date", r.from).lte("advance_date", r.to),
  ]);
  const a = must(att) as Array<{ status: string }>, l = must(leave) as Array<{ status: string }>, ad = must(adv) as Array<{ amount: number }>;
  const days = (st: string) => a.filter((x) => x.status === st).length;
  return {
    present: days("present"), absent: days("absent"), late: days("late"), leaveDays: days("leave"),
    leavePending: l.filter((x) => x.status === "pending").length, leaveApproved: l.filter((x) => x.status === "approved").length,
    newHires: hires.count ?? 0, advances: ad.length, advancesAmount: ad.reduce((s, x) => s + n(x.amount), 0),
  };
}

/** Listings by status (as of today). */
export async function listingsReport() {
  return must(await supabase.from("properties").select("status, listing_type")) as Array<{ status: string; listing_type: string }>;
}
