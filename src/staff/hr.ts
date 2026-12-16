// HR portal data: employees, attendance, leave, payroll runs and advances.
// Every rule is enforced by the database (RLS and the hr_* / finance_pay_payroll functions);
// these helpers only decide which buttons to show.
import { supabase } from "@/lib/supabase";
import type { AuthContextValue } from "@/auth/AuthProvider";
import { exportPdf } from "@/lib/export";
import { must } from "@/owner/useQuery";

export type ContractType = "permanent" | "fixed_term" | "casual";
export type AttendanceStatus = "present" | "absent" | "late" | "leave";
export type LeaveType = "annual" | "sick" | "unpaid" | "other";

export type Employee = {
  id: string; user_id: string | null; employee_no: string | null; full_name: string; phone: string | null; job_title: string;
  department: string | null; hire_date: string; status: "active" | "on_leave" | "left"; contract_type: ContractType;
  contract_end: string | null; annual_leave_days: number; manager_id: string | null; manager_name: string | null;
  /** null for the general manager (salaries are HR and owner only). */
  base_salary: number | null; allowances: number | null;
};
export type Attendance = { id: string; employee_id: string; work_date: string; status: AttendanceStatus; note: string | null };
export type Leave = {
  id: string; employee_id: string; leave_type: LeaveType; start_date: string; end_date: string; reason: string | null;
  status: "pending" | "approved" | "rejected" | "cancelled"; created_at: string; employee: { full_name: string } | null;
};
export type Balance = { employee_id: string; full_name: string; entitlement: number; taken: number; pending: number; remaining: number };
export type Run = {
  id: string; run_no: string; period_month: string; status: "draft" | "pending" | "approved" | "paid" | "rejected";
  employee_count: number; total_basic: number; total_allowances: number; total_deductions: number; total_net: number;
  rejection_reason: string | null; submitted_at: string | null; approved_at: string | null; paid_at: string | null;
};
export type PayLine = {
  id: string; run_id: string | null; employee_id: string; employee_name: string | null; period_month: string; gross: number;
  allowances: number; absent_days: number; absence_deduction: number; advance_deduction: number; other_deduction: number;
  deductions: number; net: number; status: string; note: string | null; paid_at: string | null;
};
export type Advance = {
  id: string; advance_no: string; employee_id: string; amount: number; advance_date: string; reason: string | null;
  payroll_run_id: string | null; employee: { full_name: string } | null; run: { period_month: string } | null;
};

/** What the signed-in person may do in the HR portal. */
export function hrRights(a: Pick<AuthContextValue, "hasRole">) {
  const manage = a.hasRole("owner", "hr");
  return { manage, payroll: manage, submit: a.hasRole("hr") && !a.hasRole("owner"), viewOnly: !manage };
}

const num = (v: unknown) => (v == null ? 0 : Number(v));
export const today = () => new Date().toLocaleDateString("en-CA"); // yyyy-mm-dd in local time
export const monthStartOf = (iso: string) => `${iso.slice(0, 7)}-01`;
export const monthEndOf = (iso: string) => {
  const [y, m] = iso.slice(0, 7).split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;

/** Who can be somebody's manager: job titles that name a managing role. */
export const isManagerial = (e: Pick<Employee, "job_title">) => /manager|supervisor|director|head of|\bhead\b|\blead\b|chief|owner|foreman/i.test(e.job_title ?? "");

export async function loadEmployees(): Promise<Employee[]> {
  const rows = must(await supabase.from("hr_employee_list").select("*").order("full_name")) as Employee[];
  return rows.map((e) => ({
    ...e, annual_leave_days: num(e.annual_leave_days),
    base_salary: e.base_salary == null ? null : num(e.base_salary), allowances: e.allowances == null ? null : num(e.allowances),
  }));
}

export async function loadAttendance(from: string, to: string, employeeId?: string): Promise<Attendance[]> {
  let q = supabase.from("staff_attendance").select("id, employee_id, work_date, status, note").gte("work_date", from).lte("work_date", to);
  if (employeeId) q = q.eq("employee_id", employeeId);
  return must(await q.order("work_date")) as Attendance[];
}

export async function loadLeave(employeeId?: string): Promise<Leave[]> {
  let q = supabase.from("leave_requests")
    .select("id, employee_id, leave_type, start_date, end_date, reason, status, created_at, employee:employees(full_name)");
  if (employeeId) q = q.eq("employee_id", employeeId);
  const rows = must(await q.order("start_date", { ascending: false }).limit(500)) as unknown as Leave[];
  return rows;
}

export async function loadBalances(year = new Date().getFullYear()): Promise<Balance[]> {
  const rows = must(await supabase.rpc("leave_balances", { p_year: year })) as Balance[];
  return rows.map((b) => ({ ...b, entitlement: num(b.entitlement), taken: num(b.taken), pending: num(b.pending), remaining: num(b.remaining) }))
    .sort((a, b) => a.full_name.localeCompare(b.full_name));
}

/** Pending approval step of each leave request (for the Approve / Reject buttons). */
export async function loadLeaveSteps(ids: string[]): Promise<Record<string, string>> {
  if (!ids.length) return {};
  const rows = must(await supabase.from("approvals").select("id, entity_id, status").eq("entity_table", "leave_requests")
    .eq("status", "pending").in("entity_id", ids)) as Array<{ id: string; entity_id: string }>;
  return Object.fromEntries(rows.map((r) => [r.entity_id, r.id]));
}

const runFields = "id, run_no, period_month, status, employee_count, total_basic, total_allowances, total_deductions, total_net, rejection_reason, submitted_at, approved_at, paid_at";
const toRun = (r: Run): Run => ({
  ...r, total_basic: num(r.total_basic), total_allowances: num(r.total_allowances), total_deductions: num(r.total_deductions), total_net: num(r.total_net),
});

export async function loadRuns(statuses?: Run["status"][]): Promise<Run[]> {
  let q = supabase.from("payroll_runs").select(runFields);
  if (statuses) q = q.in("status", statuses);
  return (must(await q.order("period_month", { ascending: false })) as Run[]).map(toRun);
}

const lineFields = "id, run_id, employee_id, employee_name, period_month, gross, allowances, absent_days, absence_deduction, advance_deduction, other_deduction, deductions, net, status, note, paid_at";
const toLine = (l: PayLine): PayLine => ({
  ...l, gross: num(l.gross), allowances: num(l.allowances), absent_days: num(l.absent_days), absence_deduction: num(l.absence_deduction),
  advance_deduction: num(l.advance_deduction), other_deduction: num(l.other_deduction), deductions: num(l.deductions), net: num(l.net),
});

export async function loadRunLines(runId: string): Promise<PayLine[]> {
  return (must(await supabase.from("payroll").select(lineFields).eq("run_id", runId).order("employee_name")) as PayLine[]).map(toLine);
}

/** The signed-in person's own payslips (approved and paid only — the database hides drafts). */
export async function loadMyPayslips(employeeId: string): Promise<PayLine[]> {
  return (must(await supabase.from("payroll").select(lineFields).eq("employee_id", employeeId)
    .order("period_month", { ascending: false })) as PayLine[]).map(toLine);
}

export async function loadAdvances(employeeId?: string): Promise<Advance[]> {
  let q = supabase.from("salary_advances")
    .select("id, advance_no, employee_id, amount, advance_date, reason, payroll_run_id, employee:employees(full_name), run:payroll_runs(period_month)");
  if (employeeId) q = q.eq("employee_id", employeeId);
  const rows = must(await q.order("advance_date", { ascending: false })) as unknown as Advance[];
  return rows.map((a) => ({ ...a, amount: num(a.amount) }));
}

export async function myEmployeeId(): Promise<string | null> {
  const r = must(await supabase.rpc("my_employee_id")) as string | null;
  return r ?? null;
}

export async function rpc(fn: string, args: Record<string, unknown>) {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data;
}

/** Payslip as a print-ready page (Save as PDF), using the shared export code. */
export function printPayslip(line: PayLine, labels: {
  title: string; subtitle: string; item: string; amount: string; basic: string; allowances: string; absences: string;
  advances: string; other: string; net: string; note: string;
}, money: (n: number) => string) {
  const rows: string[][] = [
    [labels.basic, money(line.gross)],
    [labels.allowances, money(line.allowances)],
    [labels.absences, line.absence_deduction ? `− ${money(line.absence_deduction)}` : money(0)],
    [labels.advances, line.advance_deduction ? `− ${money(line.advance_deduction)}` : money(0)],
    [labels.other, line.other_deduction ? `− ${money(line.other_deduction)}` : money(0)],
    [labels.net, money(line.net)],
  ];
  if (line.note) rows.push([labels.note, line.note]);
  exportPdf(labels.title, [labels.item, labels.amount], rows, labels.subtitle);
}

export const monthLabel = (iso: string, locale: string) =>
  new Date(`${iso.slice(0, 7)}-01T00:00:00`).toLocaleDateString(locale, { month: "long", year: "numeric" });
