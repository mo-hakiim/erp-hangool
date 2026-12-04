// Live money numbers shared by the Finance portal and the General Manager's read-only views.
// Everything comes from tables Row Level Security already filters; nothing here writes.
import { supabase } from "@/lib/supabase";
import { must } from "@/owner/useQuery";

export const monthKey = (d: string | Date) => (typeof d === "string" ? d.slice(0, 7) : d.toISOString().slice(0, 7));
export const monthStart = (back = 0) => {
  const d = new Date();
  return new Date(Date.UTC(d.getFullYear(), d.getMonth() - back, 1)).toISOString().slice(0, 10);
};
/** The last n months as YYYY-MM, oldest first. */
export const lastMonths = (n: number) => Array.from({ length: n }, (_, i) => monthStart(n - 1 - i).slice(0, 7));

const OPEN = ["pending", "partially_paid", "overdue"];

type Line = { debit: number; credit: number; account_id: string; entry: { entry_date: string } };

/** Posted journal lines since a date, optionally only for some accounts. */
async function postedLines(since: string, accountIds?: string[]) {
  let q = supabase.from("journal_lines")
    .select("debit, credit, account_id, entry:journal_entries!inner(entry_date, status)")
    .eq("entry.status", "posted").gte("entry.entry_date", since);
  if (accountIds) q = q.in("account_id", accountIds);
  return (must(await q) as unknown as Line[]).map((l) => ({ ...l, debit: Number(l.debit), credit: Number(l.credit) }));
}

/** Cash, bank and mobile money accounts (codes 10xx plus any bank account's own ledger account). */
async function cashAccounts() {
  const rows = must(await supabase.from("account_balances").select("account_id, code, name, balance").eq("type", "asset").like("code", "10%"));
  return (rows as Array<{ account_id: string; code: string; name: string; balance: number }>).map((r) => ({ ...r, balance: Number(r.balance) }));
}

export type MoneySummary = {
  moneyIn: number; moneyOut: number; outstanding: number; overdueCount: number; overdueAmount: number; cash: number;
  months: Array<{ month: string; in: number; out: number }>;
};

/** This month's money in / out (cash accounts), what clients owe, overdue invoices, cash position, 6-month trend. */
export async function loadMoneySummary(): Promise<MoneySummary> {
  const [accounts, invoices] = await Promise.all([
    cashAccounts(),
    supabase.from("invoices").select("amount, amount_paid, status").in("status", OPEN),
  ]);
  const months = lastMonths(6);
  const lines = await postedLines(`${months[0]}-01`, accounts.map((a) => a.account_id));
  const byMonth = new Map(months.map((m) => [m, { month: m, in: 0, out: 0 }]));
  for (const l of lines) {
    const b = byMonth.get(monthKey(l.entry.entry_date));
    if (b) { b.in += l.debit; b.out += l.credit; }
  }
  const open = (must(invoices) as Array<{ amount: number; amount_paid: number; status: string }>)
    .map((i) => ({ due: Number(i.amount) - Number(i.amount_paid), status: i.status }));
  const overdue = open.filter((i) => i.status === "overdue");
  const now = byMonth.get(months[months.length - 1])!;
  return {
    moneyIn: now.in, moneyOut: now.out,
    outstanding: open.reduce((s, i) => s + i.due, 0),
    overdueCount: overdue.length, overdueAmount: overdue.reduce((s, i) => s + i.due, 0),
    cash: accounts.reduce((s, a) => s + a.balance, 0),
    months: [...byMonth.values()],
  };
}

/** Income and expense per month from the ledger (accrual: invoices issued, expenses paid). */
export async function loadMonthlyIncomeExpense(n = 12) {
  const months = lastMonths(n);
  const [lines, accounts] = await Promise.all([
    postedLines(`${months[0]}-01`),
    supabase.from("chart_of_accounts").select("id, type").in("type", ["income", "expense"]),
  ]);
  const type = new Map((must(accounts) as Array<{ id: string; type: string }>).map((a) => [a.id, a.type]));
  const rows = new Map(months.map((m) => [m, { month: m, income: 0, expense: 0, net: 0 }]));
  for (const l of lines) {
    const r = rows.get(monthKey(l.entry.entry_date));
    const tp = type.get(l.account_id);
    if (!r || !tp) continue;
    if (tp === "income") r.income += l.credit - l.debit;
    else r.expense += l.debit - l.credit;
  }
  return [...rows.values()].map((r) => ({ ...r, net: r.income - r.expense }));
}

export type ClientBalance = { client_id: string; client: string; invoiced: number; paid: number; outstanding: number; overdue: number; invoices: number };

/** Issued (not cancelled) invoices grouped by client. */
export async function loadClientBalances(): Promise<ClientBalance[]> {
  const rows = must(await supabase.from("invoices")
    .select("client_id, amount, amount_paid, status, client:clients(name)").not("status", "in", "(draft,cancelled)"));
  const map = new Map<string, ClientBalance>();
  for (const r of rows as unknown as Array<{ client_id: string; amount: number; amount_paid: number; status: string; client: { name: string } | null }>) {
    const b = map.get(r.client_id) ?? { client_id: r.client_id, client: r.client?.name ?? "—", invoiced: 0, paid: 0, outstanding: 0, overdue: 0, invoices: 0 };
    const due = Number(r.amount) - Number(r.amount_paid);
    b.invoiced += Number(r.amount);
    b.paid += Number(r.amount_paid);
    b.outstanding += due;
    if (r.status === "overdue") b.overdue += due;
    b.invoices += 1;
    map.set(r.client_id, b);
  }
  return [...map.values()].sort((a, b) => b.outstanding - a.outstanding);
}

export type ProjectMoney = {
  project_id: string; code: string; name: string; status: string; budget: number; actual_cost: number; invoiced: number;
  collected: number; balance: number; remaining: number; client: string;
};

/** Per project: budget vs actual spending, invoiced, paid and what is still owed. */
export async function loadProjectMoney(): Promise<ProjectMoney[]> {
  const [summary, clients] = await Promise.all([
    supabase.from("project_summary").select("project_id, code, name, status, client_id, budget, actual_cost, invoiced, collected").order("code", { ascending: false }),
    supabase.from("clients").select("id, name"),
  ]);
  const cl = new Map((must(clients) as Array<{ id: string; name: string }>).map((c) => [c.id, c.name]));
  return (must(summary) as Array<Record<string, unknown>>).map((r) => {
    const budget = Number(r.budget), actual = Number(r.actual_cost), invoiced = Number(r.invoiced), collected = Number(r.collected);
    return {
      project_id: r.project_id as string, code: r.code as string, name: r.name as string, status: r.status as string,
      client: cl.get(r.client_id as string) ?? "—", budget, actual_cost: actual, invoiced, collected,
      balance: invoiced - collected, remaining: budget - actual,
    };
  });
}
