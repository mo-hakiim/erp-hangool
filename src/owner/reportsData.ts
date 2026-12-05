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
  accounts: Array<{ code: string; name: string; type: "income" | "expense"; amount: number }>;
};

export async function financeReport(r: Range): Promise<FinanceReport> {
  const [lines, accounts, invoices] = await Promise.all([
    supabase.from("journal_lines").select("debit, credit, account_id, entry:journal_entries!inner(entry_date, status)")
      .eq("entry.status", "posted").gte("entry.entry_date", r.from).lte("entry.entry_date", r.to),
    supabase.from("chart_of_accounts").select("id, code, name, type").in("type", ["income", "expense"]),
    supabase.from("invoices").select("amount, amount_paid, status").in("status", ["pending", "partially_paid", "overdue"]),
  ]);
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
    accounts: used.map(({ code, name, type, amount }) => ({ code, name, type, amount })),
  };
}

export type ProjectRow = { code: string; name: string; status: string; progress: number; budget: number; actual: number; invoiced: number; collected: number };
export async function projectReport(): Promise<ProjectRow[]> {
  const rows = must(await supabase.from("project_summary")
    .select("code, name, status, progress_pct, budget, actual_cost, invoiced, collected").order("code")) as Array<Record<string, unknown>>;
  return rows.map((p) => ({
    code: String(p.code), name: String(p.name), status: String(p.status), progress: n(p.progress_pct),
    budget: n(p.budget), actual: n(p.actual_cost), invoiced: n(p.invoiced), collected: n(p.collected),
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

export type StockRow = { name: string; unit: string; qty: number; cost: number; value: number; low: boolean };
export async function inventoryReport(): Promise<StockRow[]> {
  const rows = must(await supabase.from("inventory_items").select("name, unit, qty_on_hand, unit_cost, reorder_level").order("name")) as Array<Record<string, unknown>>;
  return rows.map((i) => {
    const qty = n(i.qty_on_hand), cost = n(i.unit_cost);
    return { name: String(i.name), unit: String(i.unit), qty, cost, value: qty * cost, low: i.reorder_level != null && qty <= n(i.reorder_level) };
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
