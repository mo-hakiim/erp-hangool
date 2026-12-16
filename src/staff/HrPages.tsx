// HR portal (/hr): dashboard, employees (with private documents), daily attendance (phone-first),
// leave, payroll runs with payslips, salary advances; plus Finance's payroll page (/finance/payroll).
// HR and the owner edit; the general manager reads employees (no salaries), attendance and leave, and
// decides leave for his own team. The database enforces all of it.
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, NavLink, useSearchParams } from "react-router-dom";
import {
  Banknote, CalendarClock, CalendarOff, Check, ClipboardCheck, FileText, Pencil, Plus, Printer, RefreshCw, Send, Trash2, Upload, Users, Wallet, X,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/auth/AuthProvider";
import { fmt, useI18n } from "@/i18n";
import { cn, formatDate, notPast } from "@/lib/format";
import { useCompany } from "@/features/settings/CompanySettings";
import { Alert, Badge, Button, EmptyState, Field, Input, PageHeader, Spinner } from "@/components/ui";
import { LiveBadge, Modal, Section, Select, StatCard, StatusBadge, Tabs, Textarea } from "@/components/blocks";
import { DataTable, type Column } from "@/components/DataTable";
import { must, useLoad } from "@/owner/useQuery";
import { openSigned, uploadDocument } from "@/owner/projectAdmin";
import { callAdmin } from "@/owner/StaffPage";
import {
  daysBetween, hrRights, isManagerial, loadAdvances, loadAttendance, loadBalances, loadEmployees, loadLeave, loadLeaveSteps, loadRunLines, loadRuns,
  monthEndOf, monthLabel, monthStartOf, myEmployeeId, printPayslip, rpc, today,
  type AttendanceStatus, type ContractType, type Employee, type Leave, type PayLine, type Run,
} from "./hr";

type Msg = { tone: "success" | "error"; text: string } | null;
type Dict = ReturnType<typeof useI18n>["t"];
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const ATT: AttendanceStatus[] = ["present", "absent", "late", "leave"];
const attTone: Record<AttendanceStatus, string> = {
  present: "bg-emerald-600 text-white border-emerald-600",
  absent: "bg-red-600 text-white border-red-600",
  late: "bg-amber-500 text-white border-amber-500",
  leave: "bg-sky-600 text-white border-sky-600",
};

function MsgBox({ msg }: { msg: Msg }) {
  return msg ? <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div> : null;
}

/** Sub-navigation of the HR portal (also the way around on a phone). */
export function HrTabs() {
  const { t } = useI18n();
  const rights = hrRights(useAuth());
  const tabs = [
    { to: "/hr", label: t.nav.dashboard, end: true },
    { to: "/hr/employees", label: t.nav.employees },
    { to: "/hr/attendance", label: t.nav.attendance },
    { to: "/hr/leave", label: t.nav.leave },
    ...(rights.payroll ? [{ to: "/hr/payroll", label: t.nav.payroll }, { to: "/hr/advances", label: t.nav.advances }] : []),
  ];
  return (
    <div className="-mx-4 mb-5 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <nav className="inline-flex min-w-full gap-1 border-b border-neutral-200" aria-label={t.hrPortal.title}>
        {tabs.map((tab) => (
          <NavLink key={tab.to} to={tab.to} end={tab.end}
            className={({ isActive }) => cn("-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-semibold transition-colors",
              isActive ? "border-gold text-primary" : "border-transparent text-neutral-500 hover:border-neutral-300 hover:text-neutral-800")}>
            {tab.label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

function HrHeader({ title, subtitle, actions }: { title: string; subtitle: string; actions?: ReactNode }) {
  const { t } = useI18n();
  const rights = hrRights(useAuth());
  return (
    <>
      <PageHeader title={title} subtitle={subtitle} actions={<div className="flex flex-wrap items-center gap-2">{actions}<LiveBadge /></div>} />
      <HrTabs />
      {rights.viewOnly && <div className="mb-4"><Alert tone="info">{t.hrPortal.viewOnly}</Alert></div>}
    </>
  );
}

const leaveTypeLabel = (t: Dict, v: string) => (t.hrPortal.leaveTypes as Record<string, string>)[v] ?? v;
const contractLabel = (t: Dict, v: string) => (t.hrPortal.contractTypes as Record<string, string>)[v] ?? v;

// ---------------------------------------------------------------- dashboard

export function HrDashboard() {
  const { t, locale } = useI18n();
  const { money } = useCompany();
  const rights = hrRights(useAuth());
  const { data, error } = useLoad(async () => {
    const d = today();
    const [employees, att, leave, runs] = await Promise.all([
      loadEmployees(), loadAttendance(d, d), loadLeave(), rights.payroll ? loadRuns() : Promise.resolve([] as Run[]),
    ]);
    return { employees, att, leave, runs };
  }, [rights.payroll]);

  const stats = useMemo(() => {
    if (!data) return null;
    const d = today();
    const in30 = new Date(Date.now() + 30 * 86400000).toLocaleDateString("en-CA");
    const active = data.employees.filter((e) => e.status !== "left");
    const names = Object.fromEntries(data.employees.map((e) => [e.id, e.full_name]));
    const onLeave = data.leave.filter((l) => l.status === "approved" && l.start_date <= d && l.end_date >= d);
    const counts = Object.fromEntries(ATT.map((s) => [s, data.att.filter((a) => a.status === s).length])) as Record<AttendanceStatus, number>;
    return {
      active, names, onLeave, counts,
      notMarked: Math.max(0, active.length - data.att.length),
      pending: data.leave.filter((l) => l.status === "pending").length,
      ending: active.filter((e) => e.contract_end && e.contract_end >= d && e.contract_end <= in30)
        .sort((a, b) => (a.contract_end ?? "").localeCompare(b.contract_end ?? "")),
      run: data.runs.find((r) => r.period_month.slice(0, 7) === d.slice(0, 7)) ?? null,
    };
  }, [data]);

  return (
    <div>
      <HrHeader title={t.hrPortal.title} subtitle={t.hrPortal.subtitle} />
      {error && <Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert>}
      {!stats ? (!error && <Spinner />) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <StatCard to="/hr/employees" label={t.hrPortal.headcount} value={stats.active.length} icon={<Users className="h-4 w-4" />} />
            <StatCard to="/hr/leave" label={t.hrPortal.onLeaveToday} value={stats.onLeave.length} icon={<CalendarOff className="h-4 w-4" />} tone="blue" />
            <StatCard to="/hr/leave?status=pending" label={t.hrPortal.pendingLeave} value={stats.pending} icon={<ClipboardCheck className="h-4 w-4" />} tone={stats.pending ? "amber" : "green"} />
            <StatCard to="/hr/employees" label={t.hrPortal.contractsEnding} value={stats.ending.length} icon={<CalendarClock className="h-4 w-4" />} tone={stats.ending.length ? "red" : "green"} />
            {rights.payroll && (
              <StatCard to="/hr/payroll" label={t.hrPortal.payrollThisMonth} value={stats.run ? money(stats.run.total_net) : "—"} icon={<Wallet className="h-4 w-4" />}
                tone="slate" hint={stats.run ? <StatusBadge value={stats.run.status} /> : t.hrPortal.noPayrollYet} />
            )}
          </div>
          <Section title={t.hrPortal.attendanceToday}>
            <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-5">
              {ATT.map((s) => (
                <Link key={s} to="/hr/attendance" className="rounded-lg bg-neutral-50 px-3 py-2 transition-colors hover:bg-primary-soft/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
                  <p className="text-neutral-500">{t.hrPortal.attendanceStatus[s]}</p>
                  <p className="font-display text-xl font-bold tabular-nums">{stats.counts[s]}</p>
                </Link>
              ))}
              <Link to="/hr/attendance" className="rounded-lg bg-neutral-50 px-3 py-2 transition-colors hover:bg-primary-soft/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
                <p className="text-neutral-500">{t.hrPortal.notMarked}</p>
                <p className="font-display text-xl font-bold tabular-nums">{stats.notMarked}</p>
              </Link>
            </div>
          </Section>
          <div className="grid gap-4 lg:grid-cols-2">
            <Section title={t.hrPortal.onLeaveToday} flush>
              <ul className="divide-y divide-neutral-100">
                {stats.onLeave.map((l) => (
                  <li key={l.id}>
                    <Link to="/hr/leave" className="flex items-center justify-between gap-3 px-4 py-3 text-sm transition-colors hover:bg-primary-soft/30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
                      <span className="font-medium text-neutral-900">{stats.names[l.employee_id] ?? l.employee?.full_name ?? "—"}</span>
                      <span className="text-neutral-500">{leaveTypeLabel(t, l.leave_type)} · {formatDate(l.start_date, locale)} – {formatDate(l.end_date, locale)}</span>
                    </Link>
                  </li>
                ))}
                {stats.onLeave.length === 0 && <li className="px-4 py-6 text-center text-sm text-neutral-500">{t.hrPortal.nobodyOnLeave}</li>}
              </ul>
            </Section>
            <Section title={t.hrPortal.contractsEnding} flush>
              <ul className="divide-y divide-neutral-100">
                {stats.ending.map((e) => (
                  <li key={e.id}>
                    <Link to={`/hr/employees?emp=${e.id}`} className="flex items-center justify-between gap-3 px-4 py-3 text-sm transition-colors hover:bg-primary-soft/30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
                      <span><span className="font-medium text-neutral-900">{e.full_name}</span> <span className="text-neutral-500">· {e.job_title}</span></span>
                      <Badge tone="red">{formatDate(e.contract_end, locale)}</Badge>
                    </Link>
                  </li>
                ))}
                {stats.ending.length === 0 && <li className="px-4 py-6 text-center text-sm text-neutral-500">{t.hrPortal.noContractsEnding}</li>}
              </ul>
            </Section>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- employees

export function EmployeesPage() {
  const { t } = useI18n();
  const rights = hrRights(useAuth());
  const [editing, setEditing] = useState<Employee | "new" | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [params, setParams] = useSearchParams();
  const focusId = params.get("emp");
  const { data, error, loading, reload } = useLoad(loadEmployees);

  // Arriving from the dashboard ("contract ending"): open that employee (HR / owner) or highlight the row (read-only).
  useEffect(() => {
    if (!focusId || !data) return;
    const e = data.find((x) => x.id === focusId);
    if (e && rights.manage) setEditing(e);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId, data]);
  const closeModal = () => { setEditing(null); if (focusId) setParams({}, { replace: true }); };

  const columns: Column<Employee>[] = [
    { key: "full_name", label: t.hrPortal.fullName, primary: true },
    { key: "employee_no", label: t.hrPortal.employeeNo, hideOnMobile: true, pdfMinWidth: "95px" },
    { key: "job_title", label: t.hrPortal.jobTitle },
    { key: "department", label: t.hrPortal.department, hideOnMobile: true },
    { key: "phone", label: t.common.phone, hideOnMobile: true },
    { key: "hire_date", label: t.hrPortal.startDate, kind: "date", hideOnMobile: true },
    { key: "contract_type", label: t.hrPortal.contractType, value: (e) => contractLabel(t, e.contract_type) },
    { key: "contract_end", label: t.hrPortal.contractEnd, kind: "date", hideOnMobile: true },
    ...(rights.manage ? [
      { key: "base_salary", label: t.hrPortal.basicSalary, kind: "money", align: "right" },
      { key: "allowances", label: t.hrPortal.allowances, kind: "money", align: "right", hideOnMobile: true },
    ] as Column<Employee>[] : []),
    { key: "annual_leave_days", label: t.hrPortal.annualLeaveDays, kind: "number", align: "right", hideOnMobile: true },
    { key: "manager_name", label: t.hrPortal.manager, hideOnMobile: true },
    { key: "status", label: t.common.status, kind: "status" },
  ];

  return (
    <div>
      <HrHeader title={t.nav.employees} subtitle={t.hrPortal.employeesSubtitle}
        actions={rights.manage && <Button onClick={() => setEditing("new")}><Plus className="h-4 w-4" /> {t.hrPortal.newEmployee}</Button>} />
      <MsgBox msg={msg} />
      {error && <div className="mb-4"><Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert></div>}
      {loading && !data ? <Spinner /> : (
        <DataTable rows={data ?? []} rowKey={(e) => e.id} columns={columns} exportName="employees" selectedKey={focusId}
          onRowClick={rights.manage ? (e) => setEditing(e) : undefined}
          filters={[{ key: "status", label: t.common.status, options: ["active", "on_leave", "left"].map((v) => ({ value: v, label: t.status[v as keyof typeof t.status] })) }]} />
      )}
      {editing && (
        <EmployeeModal employee={editing === "new" ? null : editing} employees={data ?? []} onClose={closeModal}
          onSaved={async (stay) => { setMsg({ tone: "success", text: t.hrPortal.saved }); await reload(); if (!stay) closeModal(); }} />
      )}
    </div>
  );
}

function EmployeeModal({ employee, employees, onClose, onSaved }: {
  employee: Employee | null; employees: Employee[]; onClose: () => void; onSaved: (stay: boolean) => Promise<void>;
}) {
  const { t } = useI18n();
  const isOwner = useAuth().hasRole("owner"); // only the owner links or changes sign-in accounts
  const [f, setF] = useState({
    full_name: employee?.full_name ?? "", job_title: employee?.job_title ?? "", department: employee?.department ?? "",
    phone: employee?.phone ?? "", hire_date: employee?.hire_date ?? today(), contract_type: (employee?.contract_type ?? "permanent") as ContractType,
    contract_end: employee?.contract_end ?? "", base_salary: String(employee?.base_salary ?? ""), allowances: String(employee?.allowances ?? 0),
    annual_leave_days: String(employee?.annual_leave_days ?? 24), manager_id: employee?.manager_id ?? "", user_id: employee?.user_id ?? "",
    status: employee?.status ?? "active",
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // New employee: the owner can invite them by email so they set their own password (no trip to Staff & roles).
  const [giveLogin, setGiveLogin] = useState(false);
  const [loginEmail, setLoginEmail] = useState("");
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  // Contract rules: permanent = no end date (cleared and locked); fixed term = end date required; casual = optional.
  const setContractType = (e: { target: { value: string } }) => {
    const v = e.target.value as ContractType;
    setF((x) => ({ ...x, contract_type: v, contract_end: v === "permanent" ? "" : x.contract_end }));
  };
  // Shown when the saved record is inconsistent (permanent but with an end date); saving clears it.
  const permanentWithEnd = f.contract_type === "permanent" && f.contract_end !== "";
  // Linked sign-in account: ask before replacing or removing an existing link.
  const setLogin = (e: { target: { value: string } }) => {
    const next = e.target.value;
    if (employee?.user_id && next !== employee.user_id) {
      const nameOf = (id: string) => { const l = logins?.find((x) => x.id === id); return l ? `${l.full_name} (${l.email})` : "—"; };
      const msg = next ? fmt(t.hrPortal.changeLoginConfirm, { from: nameOf(employee.user_id), to: nameOf(next) }) : fmt(t.hrPortal.removeLoginConfirm, { from: nameOf(employee.user_id) });
      if (!window.confirm(msg)) return;
    }
    setF((x) => ({ ...x, user_id: next }));
  };
  const { data: logins } = useLoad(async () =>
    must(await supabase.from("profiles").select("id, full_name, email").eq("is_active", true).order("full_name")) as Array<{ id: string; full_name: string; email: string }>);
  const linked = new Set(employees.filter((e) => e.id !== employee?.id && e.user_id).map((e) => e.user_id));

  async function save(e: FormEvent) {
    e.preventDefault();
    if (f.contract_type === "fixed_term" && !f.contract_end) return setErr(t.hrPortal.endDateRequired);
    setBusy(true);
    setErr(null);
    const row = {
      full_name: f.full_name.trim(), job_title: f.job_title.trim(), department: f.department.trim() || null, phone: f.phone.trim() || null,
      hire_date: f.hire_date, contract_type: f.contract_type, contract_end: f.contract_type === "permanent" ? null : f.contract_end || null, base_salary: Number(f.base_salary || 0),
      allowances: Number(f.allowances || 0), annual_leave_days: Number(f.annual_leave_days || 0), manager_id: f.manager_id || null,
      status: f.status,
      ...(isOwner ? { user_id: f.user_id || null } : {}), // HR never sends the sign-in link
    };
    const wantsInvite = !employee && isOwner && giveLogin && loginEmail.trim() !== "";
    const res = employee
      ? await supabase.from("employees").update(row).eq("id", employee.id)
      : wantsInvite ? await supabase.from("employees").insert(row).select("id").single() : await supabase.from("employees").insert(row);
    if (!res.error && wantsInvite) {
      const newId = (res.data as unknown as { id: string } | null)?.id;
      const inv = await callAdmin({
        action: "invite", email: loginEmail.trim(), full_name: row.full_name, phone: row.phone ?? "", roles: ["employee"],
        redirect_to: `${window.location.origin}/reset-password`,
      });
      if (inv.error || !inv.user_id || !newId) {
        setBusy(false);
        await onSaved(true); // the employee is saved; only the invite failed
        return setErr(fmt(t.hrPortal.inviteFailed, { msg: inv.error === "__missing__" ? t.staff.functionMissing : inv.error ?? "" }));
      }
      const link = await supabase.from("employees").update({ user_id: inv.user_id }).eq("id", newId);
      if (link.error) { setBusy(false); await onSaved(true); return setErr(link.error.message); }
    }
    setBusy(false);
    if (res.error) return setErr(res.error.code === "23505" && /user_id/.test(res.error.message) ? t.hrPortal.loginTaken : res.error.message);
    await onSaved(false);
  }

  return (
    <Modal open wide title={employee ? t.hrPortal.editEmployee : t.hrPortal.newEmployee} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="emp-form" loading={busy}>{t.app.save}</Button></>}>
      <form id="emp-form" onSubmit={save} className="grid gap-3 sm:grid-cols-2">
        {err && <div className="sm:col-span-2"><Alert tone="error">{err}</Alert></div>}
        {permanentWithEnd && <div className="sm:col-span-2"><Alert tone="warning">{t.hrPortal.permanentHasEnd}</Alert></div>}
        <Field label={t.hrPortal.fullName} htmlFor="e-name"><Input id="e-name" required value={f.full_name} onChange={set("full_name")} /></Field>
        <Field label={t.hrPortal.jobTitle} htmlFor="e-job"><Input id="e-job" required value={f.job_title} onChange={set("job_title")} /></Field>
        <Field label={t.hrPortal.department} htmlFor="e-dep"><Input id="e-dep" value={f.department} onChange={set("department")} /></Field>
        <Field label={t.common.phone} htmlFor="e-phone"><Input id="e-phone" type="tel" value={f.phone} onChange={set("phone")} /></Field>
        <Field label={t.hrPortal.startDate} htmlFor="e-start"><Input id="e-start" type="date" required min={notPast(employee?.hire_date)} value={f.hire_date} onChange={set("hire_date")} /></Field>
        <Field label={t.hrPortal.employeeStatus} htmlFor="e-status">
          <Select id="e-status" value={f.status} onChange={set("status")}>
            {(["active", "on_leave", "left"] as const).map((s) => <option key={s} value={s}>{t.status[s]}</option>)}
          </Select>
        </Field>
        <Field label={t.hrPortal.contractType} htmlFor="e-ct">
          <Select id="e-ct" value={f.contract_type} onChange={setContractType}>
            {(["permanent", "fixed_term", "casual"] as const).map((c) => <option key={c} value={c}>{contractLabel(t, c)}</option>)}
          </Select>
        </Field>
        <Field label={f.contract_type === "fixed_term" ? `${t.hrPortal.contractEnd} *` : t.hrPortal.contractEnd} htmlFor="e-end"
          hint={f.contract_type === "permanent" ? t.hrPortal.permanentNoEnd : undefined}>
          <Input id="e-end" type="date" required={f.contract_type === "fixed_term"} disabled={f.contract_type === "permanent"} min={notPast(employee?.contract_end)}
            value={f.contract_end} onChange={set("contract_end")} />
        </Field>
        <Field label={t.hrPortal.basicSalary} htmlFor="e-sal"><Input id="e-sal" type="number" min="0" step="0.01" required inputMode="decimal" value={f.base_salary} onChange={set("base_salary")} /></Field>
        <Field label={t.hrPortal.allowances} htmlFor="e-allow"><Input id="e-allow" type="number" min="0" step="0.01" inputMode="decimal" value={f.allowances} onChange={set("allowances")} /></Field>
        <Field label={t.hrPortal.annualLeaveDays} htmlFor="e-leave"><Input id="e-leave" type="number" min="0" step="0.5" inputMode="decimal" value={f.annual_leave_days} onChange={set("annual_leave_days")} /></Field>
        <Field label={t.hrPortal.manager} htmlFor="e-mgr">
          <Select id="e-mgr" value={f.manager_id} onChange={set("manager_id")}>
            <option value="">{t.hrPortal.noManager}</option>
            {employees.filter((x) => x.id !== employee?.id && ((x.status !== "left" && isManagerial(x)) || x.id === f.manager_id)).map((x) => <option key={x.id} value={x.id}>{x.full_name}</option>)}
          </Select>
        </Field>
        {isOwner && !employee && (
          <div className="space-y-2 rounded-xl border border-neutral-200 p-3 sm:col-span-2">
            <label className="flex items-center gap-2 text-sm font-medium text-neutral-800">
              <input type="checkbox" className="h-4 w-4 rounded border-neutral-300 text-primary" checked={giveLogin} onChange={(e) => setGiveLogin(e.target.checked)} />
              {t.hrPortal.giveLogin}
            </label>
            {giveLogin && (
              <Field label={t.common.email} htmlFor="e-login-email" hint={t.hrPortal.giveLoginHint}>
                <Input id="e-login-email" type="email" required value={loginEmail} onChange={(e) => setLoginEmail(e.target.value)} />
              </Field>
            )}
          </div>
        )}
        <div className="sm:col-span-2">
          <Field label={t.hrPortal.login} htmlFor="e-login" hint={isOwner ? t.hrPortal.loginHint : t.hrPortal.loginOwnerOnly}>
            <Select id="e-login" value={f.user_id} onChange={setLogin} disabled={!isOwner}>
              <option value="">{t.hrPortal.noLogin}</option>
              {(logins ?? []).filter((l) => !linked.has(l.id)).map((l) => <option key={l.id} value={l.id}>{l.full_name} · {l.email}</option>)}
            </Select>
          </Field>
        </div>
      </form>
      <div className="mt-5 border-t border-neutral-100 pt-4">
        <h3 className="mb-1 text-sm font-semibold text-neutral-900">{t.hrPortal.documents}</h3>
        <p className="mb-3 text-xs text-neutral-500">{t.hrPortal.docsPrivate}</p>
        {employee ? <EmployeeDocuments employeeId={employee.id} /> : <p className="text-sm text-neutral-500">{t.hrPortal.saveFirst}</p>}
      </div>
    </Modal>
  );
}

function EmployeeDocuments({ employeeId }: { employeeId: string }) {
  const { t, locale } = useI18n();
  const auth = useAuth();
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("id");
  const [file, setFile] = useState<File | null>(null);
  const [fileKey, setFileKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { data, reload } = useLoad(async () => must(await supabase.from("documents")
    .select("id, title, category, updated_at, versions:document_versions(version_no, storage_path, file_name)")
    .eq("employee_id", employeeId).order("updated_at", { ascending: false })) as Array<{
      id: string; title: string; category: string; updated_at: string; versions: Array<{ version_no: number; storage_path: string; file_name: string }>;
    }>, [employeeId]);

  async function upload(e: FormEvent) {
    e.preventDefault();
    if (!file || !auth.session) return;
    setBusy(true);
    setErr(null);
    try {
      await uploadDocument({ projectId: null, employeeId, title: title.trim() || file.name, category, file, share: false, userId: auth.session.user.id });
      setTitle("");
      setFile(null);
      setFileKey((k) => k + 1);
      await reload();
    } catch (x) {
      setErr(errText(x));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      {err && <Alert tone="error">{err}</Alert>}
      <ul className="divide-y divide-neutral-100 rounded-lg border border-neutral-100">
        {(data ?? []).map((d) => {
          const v = [...d.versions].sort((a, b) => b.version_no - a.version_no)[0];
          return (
            <li key={d.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
              <span className="min-w-0">
                <span className="font-medium text-neutral-900">{d.title}</span>{" "}
                <span className="text-neutral-500">· {(t.hrPortal.docCategories as Record<string, string>)[d.category] ?? d.category} · {formatDate(d.updated_at, locale)}</span>
              </span>
              {v && <Button size="sm" variant="secondary" onClick={() => void openSigned("documents", v.storage_path)}><FileText className="h-4 w-4" /> {t.common.open}</Button>}
            </li>
          );
        })}
        {data && data.length === 0 && <li className="px-3 py-3 text-sm text-neutral-500">{t.hrPortal.noDocuments}</li>}
      </ul>
      <form onSubmit={upload} className="grid gap-2 sm:grid-cols-[1fr_10rem_1fr_auto] sm:items-end">
        <Field label={t.hrPortal.docTitle} htmlFor="doc-title"><Input id="doc-title" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label={t.hrPortal.docCategory} htmlFor="doc-cat">
          <Select id="doc-cat" value={category} onChange={(e) => setCategory(e.target.value)}>
            {Object.entries(t.hrPortal.docCategories).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        <Field label={t.hrPortal.upload} htmlFor="doc-file">
          <Input key={fileKey} id="doc-file" type="file" required accept="image/*,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
        <Button type="submit" loading={busy} disabled={!file}><Upload className="h-4 w-4" /> {busy ? t.hrPortal.uploading : t.hrPortal.upload}</Button>
      </form>
    </div>
  );
}

// ---------------------------------------------------------------- attendance

export function AttendancePage() {
  const { t, locale } = useI18n();
  const rights = hrRights(useAuth());
  const [day, setDay] = useState(today());
  const [msg, setMsg] = useState<Msg>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const month = { from: monthStartOf(day), to: monthEndOf(day) };
  const { data, error, loading, reload, setData } = useLoad(async () => {
    const [employees, att] = await Promise.all([loadEmployees(), loadAttendance(month.from, month.to)]);
    return { employees: employees.filter((e) => e.status !== "left" && e.hire_date <= day), att };
  }, [month.from, month.to, day]);

  const todayMap = useMemo(() => Object.fromEntries((data?.att ?? []).filter((a) => a.work_date === day).map((a) => [a.employee_id, a.status])), [data, day]);
  const summary = useMemo(() => {
    const s: Record<string, Record<AttendanceStatus, number>> = {};
    for (const a of data?.att ?? []) {
      s[a.employee_id] ??= { present: 0, absent: 0, late: 0, leave: 0 };
      s[a.employee_id][a.status] += 1;
    }
    return s;
  }, [data]);

  async function mark(rows: Array<{ employee_id: string; status: AttendanceStatus }>) {
    if (!rows.length) return;
    setSaving(rows.length === 1 ? rows[0].employee_id : "all");
    setMsg(null);
    const { error } = await supabase.from("staff_attendance")
      .upsert(rows.map((r) => ({ ...r, work_date: day })), { onConflict: "employee_id,work_date" });
    setSaving(null);
    if (error) return setMsg({ tone: "error", text: error.message });
    // Update in place so the list does not jump on a phone.
    setData((d) => d && ({
      ...d,
      att: [...d.att.filter((a) => !(a.work_date === day && rows.some((r) => r.employee_id === a.employee_id))),
        ...rows.map((r) => ({ id: `${r.employee_id}-${day}`, employee_id: r.employee_id, work_date: day, status: r.status, note: null }))],
    }));
    if (rows.length > 1) setMsg({ tone: "success", text: t.hrPortal.attendanceSaved });
  }

  const unmarked = (data?.employees ?? []).filter((e) => !todayMap[e.id]);

  return (
    <div>
      <HrHeader title={t.nav.attendance} subtitle={t.hrPortal.attendanceSubtitle} />
      <MsgBox msg={msg} />
      {error && <div className="mb-4"><Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert></div>}
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Field label={t.hrPortal.day} htmlFor="att-day">
          <Input id="att-day" type="date" value={day} min={notPast()} onChange={(e) => e.target.value && setDay(e.target.value)} className="w-44" />
        </Field>
        {rights.manage && unmarked.length > 0 && (
          <Button variant="secondary" loading={saving === "all"} onClick={() => void mark(unmarked.map((e) => ({ employee_id: e.id, status: "present" })))}>
            <Check className="h-4 w-4" /> {t.hrPortal.markAllPresent} ({unmarked.length})
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={() => void reload()}><RefreshCw className="h-4 w-4" /></Button>
      </div>
      {loading && !data ? <Spinner /> : (
        <div className="space-y-4">
          <ul className="divide-y divide-neutral-100 rounded-xl border border-neutral-200 bg-surface">
            {(data?.employees ?? []).map((e) => (
              <li key={e.id} className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="font-medium text-neutral-900">{e.full_name}</p>
                  <p className="text-xs text-neutral-500">{e.job_title}{todayMap[e.id] ? "" : ` · ${t.hrPortal.notMarked}`}</p>
                </div>
                <div className="grid grid-cols-4 gap-1.5 sm:flex">
                  {ATT.map((s) => (
                    <button key={s} type="button" disabled={!rights.manage || saving === e.id}
                      onClick={() => void mark([{ employee_id: e.id, status: s }])}
                      aria-pressed={todayMap[e.id] === s}
                      className={cn("min-h-[44px] rounded-lg border px-3 text-sm font-semibold transition-colors disabled:cursor-not-allowed",
                        todayMap[e.id] === s ? attTone[s] : "border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50",
                        !rights.manage && todayMap[e.id] !== s && "opacity-50")}>
                      {t.hrPortal.attendanceStatus[s]}
                    </button>
                  ))}
                </div>
              </li>
            ))}
            {data && data.employees.length === 0 && <li className="px-4 py-6 text-center text-sm text-neutral-500">{t.common.noResults}</li>}
          </ul>
          <Section title={`${t.hrPortal.monthSummary} · ${monthLabel(day, locale)}`}>
            <DataTable rows={data?.employees ?? []} rowKey={(e) => e.id} searchable={false} compact exportName="attendance-month"
              columns={[
                { key: "full_name", label: t.hrPortal.employee, primary: true },
                { key: "present", label: t.hrPortal.presentDays, align: "right", value: (e) => summary[e.id]?.present ?? 0 },
                { key: "absent", label: t.hrPortal.absentDays, align: "right", value: (e) => summary[e.id]?.absent ?? 0 },
                { key: "late", label: t.hrPortal.lateDays, align: "right", value: (e) => summary[e.id]?.late ?? 0 },
                { key: "leave", label: t.hrPortal.leaveDays, align: "right", value: (e) => summary[e.id]?.leave ?? 0 },
              ]} />
          </Section>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- leave

export function LeavePage() {
  const { t, locale } = useI18n();
  const auth = useAuth();
  const rights = hrRights(auth);
  const [tab, setTab] = useState<"requests" | "balances">("requests");
  const statusParam = useSearchParams()[0].get("status"); // dashboard card "waiting for decision" links here with ?status=pending
  const [msg, setMsg] = useState<Msg>(null);
  const [rejecting, setRejecting] = useState<{ step: string; leave: Leave } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const { data, error, loading, reload } = useLoad(async () => {
    const [leave, employees, balances, me] = await Promise.all([loadLeave(), loadEmployees(), loadBalances(), myEmployeeId()]);
    const steps = await loadLeaveSteps(leave.filter((l) => l.status === "pending").map((l) => l.id));
    return { leave, employees, balances, me, steps };
  });
  const names = useMemo(() => Object.fromEntries((data?.employees ?? []).map((e) => [e.id, e.full_name])), [data]);
  const team = useMemo(() => new Set((data?.employees ?? []).filter((e) => data?.me && e.manager_id === data.me).map((e) => e.id)), [data]);
  const mayDecide = (l: Leave) => Boolean(data?.steps[l.id]) && l.employee_id !== data?.me && (rights.manage || auth.hasRole("hr") || team.has(l.employee_id));

  async function decide(step: string, approve: boolean, comment?: string) {
    setBusy(step);
    setMsg(null);
    try {
      await rpc("decide_approval", { p_approval: step, p_approve: approve, p_comment: comment ?? null });
      setMsg({ tone: "success", text: t.hrPortal.decided });
      setRejecting(null);
      await reload();
    } catch (e) {
      setMsg({ tone: "error", text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <PageHeader title={t.nav.leave} subtitle={t.hrPortal.leaveSubtitle} actions={<LiveBadge />} />
      <HrTabs />
      <MsgBox msg={msg} />
      {error && <div className="mb-4"><Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert></div>}
      <div className="mb-4">
        <Tabs value={tab} onChange={setTab} tabs={[
          { key: "requests", label: t.hrPortal.requests, count: data?.leave.filter((l) => l.status === "pending").length },
          { key: "balances", label: t.hrPortal.balances },
        ]} />
      </div>
      {loading && !data ? <Spinner /> : tab === "requests" ? (
        <DataTable rows={data?.leave ?? []} rowKey={(l) => l.id} exportName="leave-requests" initialFilters={statusParam ? { status: statusParam } : undefined}
          filters={[{ key: "status", label: t.common.status, options: ["pending", "approved", "rejected", "cancelled"].map((v) => ({ value: v, label: t.status[v as keyof typeof t.status] })) }]}
          columns={[
            { key: "employee", label: t.hrPortal.employee, primary: true, value: (l) => names[l.employee_id] ?? l.employee?.full_name ?? "—" },
            { key: "leave_type", label: t.hrPortal.leaveType, value: (l) => leaveTypeLabel(t, l.leave_type) },
            { key: "dates", label: t.hrPortal.dates, value: (l) => `${formatDate(l.start_date, locale)} – ${formatDate(l.end_date, locale)}` },
            { key: "days", label: t.hrPortal.days, align: "right", value: (l) => daysBetween(l.start_date, l.end_date) },
            { key: "reason", label: t.hrPortal.reason, hideOnMobile: true },
            { key: "status", label: t.common.status, kind: "status" },
            { key: "actions", label: t.common.actions, actions: true, value: () => "", render: (l) => {
              const step = data?.steps[l.id];
              if (l.status !== "pending" || !step) return null;
              if (!mayDecide(l)) return <span className="text-xs text-neutral-400">{t.hrPortal.notYours}</span>;
              return (
                <div className="flex flex-wrap gap-1.5">
                  <Button size="sm" loading={busy === step} onClick={() => void decide(step, true)}><Check className="h-4 w-4" /> {t.hrPortal.approve}</Button>
                  <Button size="sm" variant="secondary" onClick={() => setRejecting({ step, leave: l })}><X className="h-4 w-4" /> {t.hrPortal.reject}</Button>
                </div>
              );
            } },
          ]} />
      ) : (
        <DataTable rows={data?.balances ?? []} rowKey={(b) => b.employee_id} exportName="leave-balances"
          columns={[
            { key: "full_name", label: t.hrPortal.employee, primary: true },
            { key: "entitlement", label: t.hrPortal.entitlement, kind: "number", align: "right" },
            { key: "taken", label: t.hrPortal.taken, kind: "number", align: "right" },
            { key: "pending", label: t.hrPortal.pendingDays, kind: "number", align: "right" },
            { key: "remaining", label: t.hrPortal.remaining, align: "right", value: (b) => b.remaining,
              render: (b) => <span className={cn("font-semibold tabular-nums", b.remaining <= 0 && "text-red-600")}>{b.remaining}</span> },
          ]} />
      )}
      {rejecting && <RejectModal busy={busy === rejecting.step} onClose={() => setRejecting(null)}
        onReject={(reason) => void decide(rejecting.step, false, reason)} />}
    </div>
  );
}

function RejectModal({ busy, onClose, onReject }: { busy: boolean; onClose: () => void; onReject: (reason: string) => void }) {
  const { t } = useI18n();
  const [reason, setReason] = useState("");
  return (
    <Modal open title={t.hrPortal.reject} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button>
        <Button variant="danger" loading={busy} disabled={!reason.trim()} onClick={() => onReject(reason.trim())}>{t.hrPortal.reject}</Button></>}>
      <Field label={t.hrPortal.rejectReason} htmlFor="rej-reason">
        <Textarea id="rej-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
    </Modal>
  );
}

// ---------------------------------------------------------------- payroll

function usePayslipPrinter() {
  const { t, locale } = useI18n();
  const { money, settings } = useCompany();
  return (line: PayLine, runNo = "") => printPayslip(line, {
    title: fmt(t.hrPortal.payslipTitle, { name: line.employee_name ?? "", month: monthLabel(line.period_month, locale) }),
    subtitle: fmt(t.hrPortal.payslipFor, { company: settings.company.name || "Hangool", month: monthLabel(line.period_month, locale), no: runNo }),
    item: t.hrPortal.item, amount: t.hrPortal.amount, basic: t.hrPortal.basicSalary, allowances: t.hrPortal.allowances,
    absences: `${t.hrPortal.absences}${line.absent_days ? ` (${fmt(t.hrPortal.absentDaysN, { n: line.absent_days })})` : ""}`,
    advances: t.hrPortal.advancesCol, other: t.hrPortal.otherDeductions, net: t.hrPortal.net, note: t.hrPortal.note,
  }, money);
}

export function PayrollPage() {
  const { t, locale } = useI18n();
  const { money } = useCompany();
  const rights = hrRights(useAuth());
  const [month, setMonth] = useState(() => {
    const d = new Date();
    d.setDate(1);
    d.setMonth(d.getMonth() - 1);
    return d.toLocaleDateString("en-CA").slice(0, 7);
  });
  const [selected, setSelected] = useState<string | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [adjusting, setAdjusting] = useState<PayLine | null>(null);
  const print = usePayslipPrinter();
  const runs = useLoad(() => loadRuns());
  const run = runs.data?.find((r) => r.id === selected) ?? runs.data?.[0] ?? null;
  const lines = useLoad(async () => (run ? loadRunLines(run.id) : []), [run?.id, run?.status, run?.total_net]);

  async function act(key: string, fn: () => Promise<unknown>, ok: string) {
    setBusy(key);
    setMsg(null);
    try {
      const r = await fn();
      if (typeof r === "string" && key === "prepare") setSelected(r);
      setMsg({ tone: "success", text: ok });
      await runs.reload();
    } catch (e) {
      setMsg({ tone: "error", text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  const banner = run && ({
    draft: null,
    pending: <Alert tone="info">{t.hrPortal.waitingOwner}</Alert>,
    approved: <Alert tone="success">{t.hrPortal.approvedWaitingFinance}</Alert>,
    paid: <Alert tone="success">{fmt(t.hrPortal.paidOn, { date: formatDate(run.paid_at, locale) })}</Alert>,
    rejected: <Alert tone="error">{fmt(t.hrPortal.rejectedBecause, { reason: run.rejection_reason ?? "—" })}</Alert>,
  } as Record<Run["status"], ReactNode>)[run.status];

  return (
    <div>
      <HrHeader title={t.nav.payroll} subtitle={t.hrPortal.payrollSubtitle} />
      <MsgBox msg={msg} />
      {runs.error && <div className="mb-4"><Alert tone="error">{fmt(t.common.loadError, { msg: runs.error })}</Alert></div>}
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Field label={t.hrPortal.month} htmlFor="pay-month"><Input id="pay-month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="w-44" /></Field>
        <Button loading={busy === "prepare"} disabled={!month}
          onClick={() => void act("prepare", () => rpc("hr_prepare_payroll", { p_month: `${month}-01` }), t.hrPortal.prepared)}>
          <ClipboardCheck className="h-4 w-4" /> {t.hrPortal.prepare}
        </Button>
        <p className="text-xs text-neutral-500">{t.hrPortal.ownerApprovesNote}</p>
      </div>
      {runs.loading && !runs.data ? <Spinner /> : !runs.data?.length ? (
        <EmptyState icon={<Wallet className="h-6 w-6" />} title={t.hrPortal.noRuns} />
      ) : (
        <div className="space-y-4">
          <DataTable rows={runs.data} rowKey={(r) => r.id} selectedKey={run?.id} onRowClick={(r) => setSelected(r.id)} searchable={false} compact pageSize={6}
            columns={[
              { key: "period_month", label: t.hrPortal.month, primary: true, value: (r) => monthLabel(r.period_month, locale) },
              { key: "run_no", label: t.hrPortal.runNo, hideOnMobile: true },
              { key: "employee_count", label: t.hrPortal.staffCount, kind: "number", align: "right" },
              { key: "total_net", label: t.hrPortal.totalNet, kind: "money", align: "right" },
              { key: "status", label: t.common.status, kind: "status" },
            ]} />
          {run && (
            <Section title={`${monthLabel(run.period_month, locale)} · ${run.run_no}`}
              actions={<div className="flex flex-wrap gap-2">
                {(run.status === "draft" || run.status === "rejected") && (
                  <Button size="sm" variant="secondary" loading={busy === "rebuild"}
                    onClick={() => window.confirm(t.hrPortal.rebuildConfirm) && void act("rebuild", () => rpc("hr_prepare_payroll", { p_month: run.period_month }), t.hrPortal.prepared)}>
                    <RefreshCw className="h-4 w-4" /> {t.hrPortal.rebuild}
                  </Button>
                )}
                {run.status === "draft" && rights.submit && (
                  <Button size="sm" loading={busy === "submit"}
                    onClick={() => window.confirm(t.hrPortal.submitConfirm) && void act("submit", () => rpc("hr_submit_payroll", { p_run: run.id }), t.hrPortal.submitted)}>
                    <Send className="h-4 w-4" /> {t.hrPortal.submit}
                  </Button>
                )}
              </div>}>
              <div className="space-y-3">
                {banner}
                <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
                  {[[t.hrPortal.basic, run.total_basic], [t.hrPortal.allowances, run.total_allowances], [t.hrPortal.deductions, run.total_deductions], [t.hrPortal.totalNet, run.total_net]].map(([k, v]) => (
                    <div key={String(k)} className="rounded-lg bg-neutral-50 px-3 py-2"><p className="text-neutral-500">{k}</p><p className="font-display text-lg font-bold tabular-nums">{money(Number(v))}</p></div>
                  ))}
                </div>
                {lines.loading && !lines.data ? <Spinner /> : (
                  <DataTable rows={lines.data ?? []} rowKey={(l) => l.id} exportName={`payroll-${run.period_month.slice(0, 7)}`} compact
                    columns={[
                      { key: "employee_name", label: t.hrPortal.employee, primary: true },
                      { key: "gross", label: t.hrPortal.basic, kind: "money", align: "right" },
                      { key: "allowances", label: t.hrPortal.allowances, kind: "money", align: "right", hideOnMobile: true },
                      { key: "absence_deduction", label: t.hrPortal.absences, align: "right", value: (l) => l.absence_deduction,
                        render: (l) => <span className="tabular-nums">{money(l.absence_deduction)}{l.absent_days ? <span className="block text-xs text-neutral-500">{fmt(t.hrPortal.absentDaysN, { n: l.absent_days })}</span> : null}</span> },
                      { key: "advance_deduction", label: t.hrPortal.advancesCol, kind: "money", align: "right" },
                      { key: "other_deduction", label: t.hrPortal.otherDeductions, kind: "money", align: "right", hideOnMobile: true },
                      { key: "net", label: t.hrPortal.net, align: "right", value: (l) => l.net, render: (l) => <span className="font-semibold tabular-nums">{money(l.net)}</span> },
                      { key: "actions", label: t.common.actions, value: () => "", render: (l) => (
                        <div className="flex gap-1">
                          {run.status === "draft" && <Button size="sm" variant="secondary" onClick={() => setAdjusting(l)}><Pencil className="h-4 w-4" /> {t.hrPortal.adjust}</Button>}
                          <Button size="sm" variant="ghost" onClick={() => print(l, run.run_no)} aria-label={t.hrPortal.payslip}><Printer className="h-4 w-4" /> {t.hrPortal.payslip}</Button>
                        </div>
                      ) },
                    ]} />
                )}
              </div>
            </Section>
          )}
        </div>
      )}
      {adjusting && <AdjustModal line={adjusting} onClose={() => setAdjusting(null)}
        onSaved={async () => { setAdjusting(null); setMsg({ tone: "success", text: t.hrPortal.saved }); await runs.reload(); }} />}
    </div>
  );
}

function AdjustModal({ line, onClose, onSaved }: { line: PayLine; onClose: () => void; onSaved: () => Promise<void> }) {
  const { t } = useI18n();
  const [other, setOther] = useState(String(line.other_deduction || ""));
  const [note, setNote] = useState(line.note ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await rpc("hr_set_payroll_line", { p_line: line.id, p_other_deduction: Number(other || 0), p_note: note });
      await onSaved();
    } catch (x) {
      setErr(errText(x));
      setBusy(false);
    }
  }
  return (
    <Modal open title={fmt(t.hrPortal.adjustTitle, { name: line.employee_name ?? "" })} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="adj-form" loading={busy}>{t.app.save}</Button></>}>
      <form id="adj-form" onSubmit={save} className="space-y-3">
        {err && <Alert tone="error">{err}</Alert>}
        <Field label={t.hrPortal.otherDeductions} htmlFor="adj-other"><Input id="adj-other" type="number" min="0" step="0.01" inputMode="decimal" value={other} onChange={(e) => setOther(e.target.value)} /></Field>
        <Field label={t.hrPortal.note} htmlFor="adj-note"><Input id="adj-note" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- advances

export function AdvancesPage() {
  const { t, locale } = useI18n();
  const auth = useAuth();
  const [adding, setAdding] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const { data, error, loading, reload } = useLoad(async () => {
    const [advances, employees] = await Promise.all([loadAdvances(), loadEmployees()]);
    return { advances, employees };
  });
  const names = useMemo(() => Object.fromEntries((data?.employees ?? []).map((e) => [e.id, e.full_name])), [data]);

  async function remove(id: string) {
    if (!window.confirm(t.hrPortal.deleteAdvanceConfirm)) return;
    const { error } = await supabase.from("salary_advances").delete().eq("id", id);
    if (error) return setMsg({ tone: "error", text: error.message });
    await reload();
  }

  return (
    <div>
      <HrHeader title={t.nav.advances} subtitle={t.hrPortal.advancesSubtitle}
        actions={<Button onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> {t.hrPortal.newAdvance}</Button>} />
      <MsgBox msg={msg} />
      {error && <div className="mb-4"><Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert></div>}
      {loading && !data ? <Spinner /> : (
        <DataTable rows={data?.advances ?? []} rowKey={(a) => a.id} exportName="salary-advances"
          columns={[
            { key: "advance_date", label: t.common.date, kind: "date" },
            { key: "employee", label: t.hrPortal.employee, primary: true, value: (a) => names[a.employee_id] ?? a.employee?.full_name ?? "—" },
            { key: "amount", label: t.common.amount, kind: "money", align: "right" },
            { key: "reason", label: t.hrPortal.reason, hideOnMobile: true },
            { key: "advance_no", label: t.common.reference, hideOnMobile: true },
            { key: "run", label: t.hrPortal.deductedIn, value: (a) => (a.run ? monthLabel(a.run.period_month, locale) : t.hrPortal.notDeducted),
              render: (a) => (a.run ? <Badge tone="green">{monthLabel(a.run.period_month, locale)}</Badge> : <Badge tone="amber">{t.hrPortal.notDeducted}</Badge>) },
            { key: "actions", label: t.common.actions, value: () => "", render: (a) => (!a.payroll_run_id
              ? <Button size="sm" variant="ghost" onClick={() => void remove(a.id)} aria-label={t.common.delete}><Trash2 className="h-4 w-4" /></Button> : null) },
          ]} />
      )}
      {adding && data && <AdvanceModal employees={data.employees} userId={auth.session?.user.id ?? ""} onClose={() => setAdding(false)}
        onSaved={async () => { setAdding(false); setMsg({ tone: "success", text: t.hrPortal.advanceSaved }); await reload(); }} />}
    </div>
  );
}

function AdvanceModal({ employees, userId, onClose, onSaved }: { employees: Employee[]; userId: string; onClose: () => void; onSaved: () => Promise<void> }) {
  const { t } = useI18n();
  const [f, setF] = useState({ employee_id: "", amount: "", advance_date: today(), reason: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    const { error } = await supabase.from("salary_advances").insert({
      employee_id: f.employee_id, amount: Number(f.amount), advance_date: f.advance_date, reason: f.reason.trim() || null, recorded_by: userId,
    });
    if (error) { setBusy(false); return setErr(error.message); }
    await onSaved();
  }
  return (
    <Modal open title={t.hrPortal.newAdvance} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="adv-form" loading={busy}>{t.app.save}</Button></>}>
      <form id="adv-form" onSubmit={save} className="space-y-3">
        {err && <Alert tone="error">{err}</Alert>}
        <Field label={t.hrPortal.employee} htmlFor="adv-emp">
          <Select id="adv-emp" required value={f.employee_id} onChange={(e) => setF({ ...f, employee_id: e.target.value })}>
            <option value="" disabled>—</option>
            {employees.filter((x) => x.status !== "left").map((x) => <option key={x.id} value={x.id}>{x.full_name}</option>)}
          </Select>
        </Field>
        <Field label={t.common.amount} htmlFor="adv-amt"><Input id="adv-amt" type="number" min="0.01" step="0.01" required inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        <Field label={t.common.date} htmlFor="adv-date"><Input id="adv-date" type="date" required min={notPast()} value={f.advance_date} onChange={(e) => setF({ ...f, advance_date: e.target.value })} /></Field>
        <Field label={t.hrPortal.reason} htmlFor="adv-reason"><Input id="adv-reason" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- Finance: pay approved payroll

export function FinancePayrollPage() {
  const { t, locale } = useI18n();
  const { money } = useCompany();
  const [selected, setSelected] = useState<string | null>(null);
  const [paying, setPaying] = useState<Run | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const runs = useLoad(() => loadRuns(["approved", "paid"]));
  const run = runs.data?.find((r) => r.id === selected) ?? runs.data?.[0] ?? null;
  const list = useLoad(async () => (run ? must(await supabase.from("payroll_pay_list")
    .select("id, employee_name, employee_no, phone, net, status").eq("run_id", run.id).order("employee_name")) as Array<{
      id: string; employee_name: string; employee_no: string | null; phone: string | null; net: number; status: string;
    }> : []), [run?.id, run?.status]);
  const waiting = (runs.data ?? []).filter((r) => r.status === "approved");

  return (
    <div>
      <PageHeader title={t.nav.payroll} subtitle={t.hrPortal.financeSubtitle} actions={<LiveBadge />} />
      <MsgBox msg={msg} />
      {runs.error && <div className="mb-4"><Alert tone="error">{fmt(t.common.loadError, { msg: runs.error })}</Alert></div>}
      {runs.loading && !runs.data ? <Spinner /> : (
        <div className="space-y-4">
          {waiting.length === 0 && <Alert tone="info">{t.hrPortal.nothingToPay}</Alert>}
          <DataTable rows={runs.data ?? []} rowKey={(r) => r.id} selectedKey={run?.id} onRowClick={(r) => setSelected(r.id)} searchable={false} compact
            columns={[
              { key: "period_month", label: t.hrPortal.month, primary: true, value: (r) => monthLabel(r.period_month, locale) },
              { key: "run_no", label: t.hrPortal.runNo, hideOnMobile: true },
              { key: "employee_count", label: t.hrPortal.staffCount, kind: "number", align: "right" },
              { key: "total_net", label: t.hrPortal.totalNet, kind: "money", align: "right" },
              { key: "status", label: t.common.status, kind: "status" },
              { key: "actions", label: t.common.actions, value: () => "", render: (r) => (r.status === "approved"
                ? <Button size="sm" onClick={(e) => { e.stopPropagation(); setPaying(r); }}><Banknote className="h-4 w-4" /> {t.hrPortal.payRun}</Button>
                : <span className="text-xs text-neutral-500">{formatDate(r.paid_at, locale)}</span>) },
            ]} />
          {run && (
            <Section title={`${t.hrPortal.payList} · ${monthLabel(run.period_month, locale)}`}>
              <DataTable rows={list.data ?? []} rowKey={(l) => l.id} exportName={`pay-list-${run.period_month.slice(0, 7)}`} compact
                columns={[
                  { key: "employee_name", label: t.hrPortal.employee, primary: true },
                  { key: "employee_no", label: t.hrPortal.employeeNo, hideOnMobile: true },
                  { key: "phone", label: t.common.phone },
                  { key: "net", label: t.hrPortal.net, align: "right", value: (l) => Number(l.net), render: (l) => money(Number(l.net)) },
                  { key: "status", label: t.common.status, kind: "status" },
                ]} />
            </Section>
          )}
        </div>
      )}
      {paying && <PayRunModal run={paying} onClose={() => setPaying(null)}
        onPaid={async () => { setPaying(null); setMsg({ tone: "success", text: t.hrPortal.paid }); await runs.reload(); }} />}
    </div>
  );
}

function PayRunModal({ run, onClose, onPaid }: { run: Run; onClose: () => void; onPaid: () => Promise<void> }) {
  const { t, locale } = useI18n();
  const { money } = useCompany();
  const [bank, setBank] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { data: banks } = useLoad(async () => must(await supabase.from("bank_accounts").select("id, name, kind").eq("is_active", true).order("name")) as Array<{ id: string; name: string; kind: string }>);
  async function pay() {
    setBusy(true);
    setErr(null);
    try {
      await rpc("finance_pay_payroll", { p_run: run.id, p_bank_account: bank || null });
      await onPaid();
    } catch (x) {
      setErr(errText(x));
      setBusy(false);
    }
  }
  return (
    <Modal open title={fmt(t.hrPortal.payRunTitle, { month: monthLabel(run.period_month, locale) })} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button loading={busy} onClick={() => void pay()}><Banknote className="h-4 w-4" /> {t.hrPortal.payRun}</Button></>}>
      <div className="space-y-3">
        {err && <Alert tone="error">{err}</Alert>}
        <p className="text-sm text-neutral-700">{fmt(t.hrPortal.payConfirm, { amount: money(run.total_net), n: run.employee_count })}</p>
        <Field label={t.hrPortal.payFrom} htmlFor="pay-bank">
          <Select id="pay-bank" value={bank} onChange={(e) => setBank(e.target.value)}>
            <option value="">{t.hrPortal.defaultBank}</option>
            {(banks ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
      </div>
    </Modal>
  );
}
