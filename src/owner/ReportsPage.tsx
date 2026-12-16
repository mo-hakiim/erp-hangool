import { useMemo, useState } from "react";
import { BarChart3, Boxes, Download, FileText, HardHat, Megaphone, ShoppingCart, Users, type LucideIcon } from "lucide-react";
import { fmt, useI18n } from "@/i18n";
import { cn } from "@/lib/format";
import { exportCsv, exportPdf } from "@/lib/export";
import { useCompany } from "@/features/settings/CompanySettings";
import { Alert, Button, Card, PageHeader, Spinner } from "@/components/ui";
import { LiveBadge, Section, statusLabel } from "@/components/blocks";
import { useLoad } from "@/owner/useQuery";
import { LEAD_SOURCES, LEAD_STATUSES } from "@/staff/marketing";
import { financeReport, hrExtra, hrReport, inventoryReport, listingsReport, marketingReport, procurementExtra, procurementReport, projectReport, rangeFor, stockMovementsReport } from "./reportsData";

type Cat = "financial" | "project" | "procurement" | "inventory" | "hr" | "marketing";
type Period = "daily" | "weekly" | "monthly";
const icons: Record<Cat, LucideIcon> = { financial: BarChart3, project: HardHat, procurement: ShoppingCart, inventory: Boxes, hr: Users, marketing: Megaphone };

/** One report: summary figures (shown as cards and in the export) and a table. */
type Report = { summary: Array<[string, string]>; head: string[]; rows: string[][] };

export function ReportsPage() {
  const { t, locale } = useI18n();
  const { money } = useCompany();
  const [cat, setCat] = useState<Cat>("financial");
  const [period, setPeriod] = useState<Period>("monthly");

  const range = useMemo(() => rangeFor(period), [period]);
  const periodLabel = useMemo(() => {
    const d = (iso: string, o: Intl.DateTimeFormatOptions) => new Date(`${iso}T12:00:00`).toLocaleDateString(locale, o);
    if (period === "daily") return d(range.to, { dateStyle: "full" });
    if (period === "weekly") return `${d(range.from, { day: "numeric", month: "short" })} – ${d(range.to, { day: "numeric", month: "short", year: "numeric" })}`;
    return d(range.to, { month: "long", year: "numeric" });
  }, [period, range, locale]);

  const { data: loaded, error, loading } = useLoad(async (): Promise<Report & { cat: Cat }> => {
    const m = (v: number) => money(v);
    const r = t.reports;
    const num = (v: number) => v.toLocaleString(locale);
    const S = (k: string, v: string): [string, string] => [k, v];
    const out = async (): Promise<Report> => {
      switch (cat) {
        case "financial": {
          const f = await financeReport(range);
          const inc = f.accounts.filter((a) => a.type === "income"), exp = f.accounts.filter((a) => a.type === "expense");
          const margin = f.income > 0 ? `${Math.round(((f.income - f.expenses) / f.income) * 100)}%` : "—";
          return {
            summary: [S(r.income, m(f.income)), S(r.expenses, m(f.expenses)), S(r.net, m(f.income - f.expenses)), S(r.margin, margin),
              S(r.paymentsReceived, `${m(f.received)} · ${f.receivedCount}`), S(r.invoicesIssued, `${m(f.invoicesIssuedAmount)} · ${f.invoicesIssued}`),
              S(r.outstanding, m(f.outstanding)), S(r.overdue, m(f.overdue))],
            head: [t.common.reference, t.common.name, t.common.type, t.common.amount, r.share],
            rows: [
              ...inc.map((a) => [a.code, a.name, r.income, m(a.amount), f.income ? `${Math.round((a.amount / f.income) * 100)}%` : "—"]),
              ...(inc.length ? [["", `${r.totalRow} ${r.income}`, "", m(f.income), ""]] : []),
              ...exp.map((a) => [a.code, a.name, r.expenses, m(a.amount), f.expenses ? `${Math.round((a.amount / f.expenses) * 100)}%` : "—"]),
              ...(exp.length ? [["", `${r.totalRow} ${r.expenses}`, "", m(f.expenses), ""]] : []),
              ...(f.accounts.length ? [["", r.net, "", m(f.income - f.expenses), ""]] : []),
            ],
          };
        }
        case "project": {
          const p = await projectReport();
          const sum = (k: "budget" | "actual" | "invoiced" | "collected" | "contract") => p.reduce((s, x) => s + x[k], 0);
          const live = p.filter((x) => !["cancelled", "handed_over"].includes(x.status));
          const avg = live.length ? Math.round(live.reduce((s, x) => s + x.progress, 0) / live.length) : 0;
          return {
            summary: [S(r.projectsCount, String(p.length)), S(r.activeProjects, String(p.filter((x) => x.status === "active").length)),
              S(r.delayedProjects, String(p.filter((x) => x.delayed).length)), S(r.avgProgress, `${avg}%`),
              S(r.contractValue, m(sum("contract"))), S(r.budget, m(sum("budget"))), S(r.actual, m(sum("actual"))),
              S(r.overBudget, String(p.filter((x) => x.budget > 0 && x.actual > x.budget).length)),
              S(r.invoiced, m(sum("invoiced"))), S(r.collected, m(sum("collected"))), S(r.stillToCollect, m(sum("invoiced") - sum("collected")))],
            head: [t.common.project, t.common.status, t.common.progress, r.contractValue, r.budget, r.actual, r.remaining, r.invoiced, r.collected, r.endDate],
            rows: p.map((x) => [`${x.code} · ${x.name}`, statusLabel(t, x.status) + (x.delayed ? ` · ${statusLabel(t, "overdue")}` : ""), `${x.progress}%`,
              m(x.contract), m(x.budget), m(x.actual), m(x.budget - x.actual), m(x.invoiced), m(x.collected), x.endDate || "—"]),
          };
        }
        case "procurement": {
          const [o, ex] = await Promise.all([procurementReport(range), procurementExtra(range)]);
          const bySupplier = new Map<string, number>();
          for (const x of o) bySupplier.set(x.supplier, (bySupplier.get(x.supplier) ?? 0) + x.amount);
          const top = [...bySupplier.entries()].sort((a, b) => b[1] - a[1])[0];
          const count = (st: string) => o.filter((x) => x.status === st).length;
          const total = o.reduce((s, x) => s + x.amount, 0);
          return {
            summary: [S(r.spent, m(total)), S(r.poCount, String(o.length)), S(r.avgOrder, o.length ? m(total / o.length) : "—"),
              S(r.requestsRaised, String(ex.requests)), S(r.requestsOpen, String(ex.openRequests)),
              S(statusLabel(t, "delivered"), String(count("delivered"))), S(r.awaitingDelivery, String(o.filter((x) => ["approved", "ordered", "partially_delivered", "waiting"].includes(x.status)).length)),
              S(r.suppliersUsed, String(bySupplier.size)), ...(top ? [S(r.topSupplier, `${top[0]} (${m(top[1])})`)] : [])],
            head: [t.procurement.poNumber, t.common.date, r.supplier, t.common.project, t.common.amount, t.common.status],
            rows: [...o.map((x) => [x.po, x.date, x.supplier, x.project, m(x.amount), statusLabel(t, x.status)]),
              ...(o.length ? [[r.totalRow, "", "", "", m(total), ""]] : [])],
          };
        }
        case "inventory": {
          const [s, mv] = await Promise.all([inventoryReport(), stockMovementsReport(range)]);
          return {
            summary: [S(r.stockValue, m(s.reduce((a, x) => a + x.value, 0))), S(t.common.count, String(s.length)), S(statusLabel(t, "low"), String(s.filter((x) => x.low).length)),
              S(r.outOfStock, String(s.filter((x) => x.qty <= 0).length)),
              S(r.stockIn, `${mv.in.count} · ${m(mv.in.value)}`), S(r.stockOut, `${mv.out.count} · ${m(mv.out.value)}`),
              S(r.adjustments, `${mv.adjust.count} · ${m(mv.adjust.value)}`), S(r.transfers, String(mv.transfer.count))],
            head: [r.item, r.category, r.onHand, r.minLevel, r.unitCost, r.stockValue],
            rows: s.map((x) => [x.name + (x.low ? ` (${statusLabel(t, "low")})` : ""), x.category || "—", `${num(x.qty)} ${x.unit}`, x.min == null ? "—" : num(x.min), m(x.cost), m(x.value)]),
          };
        }
        case "hr": {
          const [h, ex] = await Promise.all([hrReport(range), hrExtra(range)]);
          const head = h.departments.reduce((s, d) => s + d.headcount, 0);
          const onLeave = h.departments.reduce((s, d) => s + d.onLeave, 0);
          return {
            summary: [S(r.headcount, String(head)), S(r.onLeave, String(onLeave)), S(r.newHires, String(ex.newHires)),
              S(r.daysPresent, String(ex.present)), S(r.daysAbsent, String(ex.absent)), S(r.daysLate, String(ex.late)), S(r.daysLeave, String(ex.leaveDays)),
              S(r.leaveRequests, `${ex.leaveApproved} ${statusLabel(t, "approved").toLowerCase()} · ${ex.leavePending} ${statusLabel(t, "pending").toLowerCase()}`),
              S(r.advances, `${ex.advances} · ${m(ex.advancesAmount)}`),
              ...h.runs.map((x) => S(`${r.payrollRun} ${x.month} (${statusLabel(t, x.status)})`, `${m(x.net)} · ${x.employees} ${r.employees.toLowerCase()}`))],
            head: [r.department, r.headcount, r.onLeave],
            rows: [...h.departments.map((d) => [d.department, String(d.headcount), String(d.onLeave)]), [r.totalRow, String(head), String(onLeave)]],
          };
        }
        case "marketing": {
          const [leads, listings] = await Promise.all([marketingReport(range), listingsReport()]);
          const cell = (src: string | null, st: string | null) => leads.filter((l) => (!src || l.source === src) && (!st || l.status === st)).length;
          const sources = LEAD_SOURCES.filter((s) => cell(s, null) > 0);
          const signed = cell(null, "signed"), lost = cell(null, "lost");
          const open = cell(null, "new") + cell(null, "contacted") + cell(null, "visiting");
          const lst = (st: string) => listings.filter((l) => l.status === st).length;
          return {
            summary: [S(r.newLeads, String(leads.length)), S(r.openLeads, String(open)), S(statusLabel(t, "signed"), String(signed)), S(statusLabel(t, "lost"), String(lost)),
              S(t.marketing.conversion, signed + lost ? `${Math.round((signed / (signed + lost)) * 100)}% ${t.crm.ofClosedLeads.split(" (")[0]}` : "—"),
              S(r.listingsTotal, String(listings.length)), S(statusLabel(t, "available"), String(lst("available"))),
              S(statusLabel(t, "reserved"), String(lst("reserved"))), S(statusLabel(t, "sold"), String(lst("sold"))), S(statusLabel(t, "rented"), String(lst("rented")))],
            head: [r.source, ...LEAD_STATUSES.map((s) => statusLabel(t, s)), t.common.total],
            rows: [...sources.map((s) => [t.mkt.sources[s], ...LEAD_STATUSES.map((st) => String(cell(s, st))), String(cell(s, null))]),
              ...(leads.length ? [[r.totalRow, ...LEAD_STATUSES.map((st) => String(cell(null, st))), String(leads.length)]] : [])],
          };
        }
      }
    };
    return { ...(await out()), cat };
  }, [cat, range, t, money, locale]);
  // While another category is loading, never show the previous one's figures.
  const report = loaded && loaded.cat === cat ? loaded : null;

  const title = `${t.reports.categories[cat]} — ${t.reports[period]}`;
  const subtitle = fmt(t.reports.generatedFor, { period: periodLabel });
  const summaryText = (report?.summary ?? []).map(([k, v]) => `${k}: ${v}`).join(" · ");
  function csv() {
    if (!report) return;
    // Summary lines first, then an empty line, then the table.
    const width = report.head.length;
    const pad = (cells: string[]) => [...cells, ...Array(Math.max(0, width - cells.length)).fill("")];
    exportCsv(`report-${cat}-${period}-${range.to}`, pad([title, subtitle]), [...report.summary.map(([k, v]) => pad([k, v])), pad([]), report.head, ...report.rows]);
  }

  return (
    <div>
      <PageHeader title={t.reports.title} subtitle={t.reports.subtitle} actions={<LiveBadge />} />
      <div className="mb-5 inline-flex rounded-lg border border-neutral-200 bg-white p-1" role="tablist">
        {(["daily", "weekly", "monthly"] as const).map((p) => (
          <button key={p} role="tab" aria-selected={period === p} onClick={() => setPeriod(p)}
            className={cn("rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors", period === p ? "bg-primary text-primary-fg shadow-sm" : "text-neutral-600 hover:bg-neutral-100")}>{t.reports[p]}</button>
        ))}
      </div>
      <ul className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {(Object.keys(icons) as Cat[]).map((c) => {
          const Icon = icons[c];
          return (
            <li key={c}>
              <button onClick={() => setCat(c)} className="h-full w-full text-left">
                <Card className={cn("h-full p-4 transition-colors hover:border-primary/40", cat === c && "border-gold ring-1 ring-gold")}>
                  <Icon className="h-5 w-5 text-primary" />
                  <p className="mt-2 font-medium text-neutral-900">{t.reports.categories[c]}</p>
                  <p className="mt-0.5 text-xs text-neutral-500">{t.reports.descriptions[c]}</p>
                </Card>
              </button>
            </li>
          );
        })}
      </ul>
      <Section title={`${t.reports.preview}: ${title}`} live actions={
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" disabled={!report} onClick={csv}><Download className="h-4 w-4" /> {t.reports.exportExcel}</Button>
          <Button size="sm" disabled={!report} onClick={() => report && exportPdf(title, report.head, report.rows, `${subtitle}${summaryText ? ` — ${summaryText}` : ""}`)}><FileText className="h-4 w-4" /> {t.reports.exportPdf}</Button>
        </div>
      }>
        <p className="mb-1 text-sm text-neutral-500">{subtitle}</p>
        <p className="mb-3 text-xs text-neutral-400">{t.reports.periodNote}</p>
        {error && <Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert>}
        {loading && !report ? <Spinner /> : report && (
          <div className={cn(loading && "opacity-60")}>
            <dl className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              {report.summary.map(([k, v]) => (
                <div key={k} className="rounded-lg border border-neutral-100 bg-neutral-50 px-3 py-2">
                  <dt className="text-xs font-medium text-neutral-500">{k}</dt>
                  <dd className="mt-0.5 font-display text-base font-bold tabular-nums text-neutral-900">{v}</dd>
                </div>
              ))}
            </dl>
            {!report.rows.length ? <p className="py-6 text-center text-sm text-neutral-500">{t.reports.noData}</p> : (
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-neutral-100 text-sm">
                  <thead className="bg-neutral-50"><tr>{report.head.map((h) => <th key={h} className="whitespace-nowrap px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-neutral-500">{h}</th>)}</tr></thead>
                  <tbody className="divide-y divide-neutral-100">
                    {report.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={cn("whitespace-nowrap px-3 py-2", j === 0 ? "font-medium text-neutral-900" : "text-neutral-700")}>{c}</td>)}</tr>)}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </Section>
    </div>
  );
}
