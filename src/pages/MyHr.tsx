// "My account" for every staff member: My payslips, My leave (request / cancel, balance), My attendance.
// The database only ever returns the signed-in person's own rows.
import { useMemo, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { Plus, Printer } from "lucide-react";
import { fmt, useI18n } from "@/i18n";
import { cn, formatDate, notPast } from "@/lib/format";
import { useCompany } from "@/features/settings/CompanySettings";
import { Alert, Button, Card, Field, Input, Spinner } from "@/components/ui";
import { Modal, Select, StatusBadge, Tabs, Textarea } from "@/components/blocks";
import { useLoad } from "@/owner/useQuery";
import {
  daysBetween, loadAttendance, loadBalances, loadLeave, loadMyPayslips, monthEndOf, monthLabel, monthStartOf, myEmployeeId, printPayslip, rpc, today,
  type AttendanceStatus, type LeaveType,
} from "@/staff/hr";

type Tab = "payslips" | "leave" | "attendance";
const dot: Record<AttendanceStatus, string> = { present: "bg-emerald-500", absent: "bg-red-500", late: "bg-amber-500", leave: "bg-sky-500" };

export function MyHrCard() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const tab = (["payslips", "leave", "attendance"].includes(params.get("tab") ?? "") ? params.get("tab") : "payslips") as Tab;
  const me = useLoad(myEmployeeId);

  return (
    <Card className="p-5 sm:p-6">
      <div className="mb-4">
        <Tabs value={tab} onChange={(k) => setParams((p) => { p.set("tab", k); return p; }, { replace: true })} tabs={[
          { key: "payslips", label: t.hrPortal.myPayslips },
          { key: "leave", label: t.hrPortal.myLeave },
          { key: "attendance", label: t.hrPortal.myAttendance },
        ]} />
      </div>
      {me.loading ? <Spinner /> : !me.data ? (
        <Alert tone="info">{t.hrPortal.notLinked}</Alert>
      ) : tab === "payslips" ? <MyPayslips employeeId={me.data} />
        : tab === "leave" ? <MyLeave employeeId={me.data} />
        : <MyAttendance employeeId={me.data} />}
    </Card>
  );
}

function MyPayslips({ employeeId }: { employeeId: string }) {
  const { t, locale } = useI18n();
  const { money, settings } = useCompany();
  const { data, error, loading } = useLoad(() => loadMyPayslips(employeeId), [employeeId]);
  if (loading && !data) return <Spinner />;
  if (error) return <Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert>;
  if (!data?.length) return <p className="py-4 text-sm text-neutral-500">{t.hrPortal.noPayslips}</p>;
  return (
    <ul className="divide-y divide-neutral-100">
      {data.map((p) => (
        <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
          <div>
            <p className="font-medium text-neutral-900">{monthLabel(p.period_month, locale)}</p>
            <p className="text-xs text-neutral-500">
              {t.hrPortal.basic} {money(p.gross)} · {t.hrPortal.allowances} {money(p.allowances)} · {t.hrPortal.deductions} {money(p.deductions)}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <span className="font-display text-lg font-bold tabular-nums">{money(p.net)}</span>
            <StatusBadge value={p.status} />
            <Button size="sm" variant="secondary" onClick={() => printPayslip(p, {
              title: fmt(t.hrPortal.payslipTitle, { name: p.employee_name ?? "", month: monthLabel(p.period_month, locale) }),
              subtitle: fmt(t.hrPortal.payslipFor, { company: settings.company.name || "Hangool", month: monthLabel(p.period_month, locale), no: "" }),
              item: t.hrPortal.item, amount: t.hrPortal.amount, basic: t.hrPortal.basicSalary, allowances: t.hrPortal.allowances,
              absences: `${t.hrPortal.absences}${p.absent_days ? ` (${fmt(t.hrPortal.absentDaysN, { n: p.absent_days })})` : ""}`,
              advances: t.hrPortal.advancesCol, other: t.hrPortal.otherDeductions, net: t.hrPortal.net, note: t.hrPortal.note,
            }, money)}>
              <Printer className="h-4 w-4" /> {t.hrPortal.payslip}
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}

function MyLeave({ employeeId }: { employeeId: string }) {
  const { t, locale } = useI18n();
  const [asking, setAsking] = useState(false);
  const [msg, setMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const { data, error, loading, reload } = useLoad(async () => {
    const [leave, balances] = await Promise.all([loadLeave(employeeId), loadBalances()]);
    return { leave, balance: balances.find((b) => b.employee_id === employeeId) ?? null };
  }, [employeeId]);

  async function cancel(id: string) {
    if (!window.confirm(t.hrPortal.cancelLeaveConfirm)) return;
    try {
      await rpc("cancel_leave", { p_id: id });
      await reload();
    } catch (e) {
      setMsg({ tone: "error", text: e instanceof Error ? e.message : String(e) });
    }
  }

  if (loading && !data) return <Spinner />;
  return (
    <div className="space-y-3">
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      {error && <Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-neutral-700">{data?.balance ? fmt(t.hrPortal.annualLeft, { n: data.balance.remaining - data.balance.pending }) : ""}</p>
        <Button size="sm" onClick={() => setAsking(true)}><Plus className="h-4 w-4" /> {t.hrPortal.newLeave}</Button>
      </div>
      <ul className="divide-y divide-neutral-100">
        {(data?.leave ?? []).map((l) => (
          <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
            <div>
              <p className="font-medium text-neutral-900">
                {(t.hrPortal.leaveTypes as Record<string, string>)[l.leave_type]} · {daysBetween(l.start_date, l.end_date)} {t.hrPortal.days.toLowerCase()}
              </p>
              <p className="text-xs text-neutral-500">{formatDate(l.start_date, locale)} – {formatDate(l.end_date, locale)}{l.reason ? ` · ${l.reason}` : ""}</p>
            </div>
            <div className="flex items-center gap-2">
              <StatusBadge value={l.status} />
              {l.status === "pending" && <Button size="sm" variant="ghost" onClick={() => void cancel(l.id)}>{t.hrPortal.cancelLeave}</Button>}
            </div>
          </li>
        ))}
        {data && data.leave.length === 0 && <li className="py-4 text-sm text-neutral-500">{t.hrPortal.noLeave}</li>}
      </ul>
      {asking && <LeaveRequestModal onClose={() => setAsking(false)}
        onSent={async () => { setAsking(false); setMsg({ tone: "success", text: t.hrPortal.leaveSent }); await reload(); }} />}
    </div>
  );
}

function LeaveRequestModal({ onClose, onSent }: { onClose: () => void; onSent: () => Promise<void> }) {
  const { t } = useI18n();
  const [f, setF] = useState({ type: "annual" as LeaveType, start: today(), end: today(), reason: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function send(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await rpc("request_leave", { p_type: f.type, p_start: f.start, p_end: f.end, p_reason: f.reason });
      await onSent();
    } catch (x) {
      setErr(x instanceof Error ? x.message : String(x));
      setBusy(false);
    }
  }
  return (
    <Modal open title={t.hrPortal.newLeave} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="leave-form" loading={busy}>{t.hrPortal.requestLeave}</Button></>}>
      <form id="leave-form" onSubmit={send} className="grid gap-3 sm:grid-cols-2">
        {err && <div className="sm:col-span-2"><Alert tone="error">{err}</Alert></div>}
        <div className="sm:col-span-2">
          <Field label={t.hrPortal.leaveType} htmlFor="lv-type">
            <Select id="lv-type" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as LeaveType })}>
              {Object.entries(t.hrPortal.leaveTypes).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          </Field>
        </div>
        <Field label={t.common.start} htmlFor="lv-start">
          <Input id="lv-start" type="date" required min={notPast()} value={f.start} onChange={(e) => setF({ ...f, start: e.target.value, end: f.end < e.target.value ? e.target.value : f.end })} />
        </Field>
        <Field label={t.common.end} htmlFor="lv-end"><Input id="lv-end" type="date" required min={f.start && f.start > notPast() ? f.start : notPast()} value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field>
        <div className="sm:col-span-2">
          <Field label={t.hrPortal.reason} htmlFor="lv-reason"><Textarea id="lv-reason" rows={2} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
        </div>
      </form>
    </Modal>
  );
}

function MyAttendance({ employeeId }: { employeeId: string }) {
  const { t, locale } = useI18n();
  const [month, setMonth] = useState(today().slice(0, 7));
  const from = monthStartOf(`${month}-01`);
  const to = monthEndOf(`${month}-01`);
  const { data, error, loading } = useLoad(() => loadAttendance(from, to, employeeId), [from, to, employeeId]);
  const counts = useMemo(() => {
    const c: Record<AttendanceStatus, number> = { present: 0, absent: 0, late: 0, leave: 0 };
    for (const a of data ?? []) c[a.status] += 1;
    return c;
  }, [data]);
  return (
    <div className="space-y-3">
      <Field label={t.hrPortal.month} htmlFor="my-att-month">
        <Input id="my-att-month" type="month" value={month} max={today().slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} className="w-44" />
      </Field>
      {error && <Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert>}
      {loading && !data ? <Spinner /> : (
        <>
          <div className="grid grid-cols-4 gap-2 text-center text-sm">
            {(Object.keys(counts) as AttendanceStatus[]).map((s) => (
              <div key={s} className="rounded-lg bg-neutral-50 px-2 py-2">
                <p className="text-xs text-neutral-500">{t.hrPortal.attendanceStatus[s]}</p>
                <p className="font-display text-lg font-bold tabular-nums">{counts[s]}</p>
              </div>
            ))}
          </div>
          {data?.length ? (
            <ul className="divide-y divide-neutral-100 text-sm">
              {data.map((a) => (
                <li key={a.id} className="flex items-center justify-between py-2">
                  <span>{new Date(`${a.work_date}T00:00:00`).toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short" })}</span>
                  <span className="inline-flex items-center gap-2"><span className={cn("h-2.5 w-2.5 rounded-full", dot[a.status])} />{t.hrPortal.attendanceStatus[a.status]}</span>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-neutral-500">{t.hrPortal.noAttendance}</p>}
        </>
      )}
    </div>
  );
}
