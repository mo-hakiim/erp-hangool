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
import { financeReport, hrReport, inventoryReport, marketingReport, procurementReport, projectReport, rangeFor } from "./reportsData";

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

  const { data: report, error, loading } = useLoad(async (): Promise<Report> => {
    const m = (v: number) => money(v);
    const r = t.reports;
    switch (cat) {
      case "financial": {
        const f = await financeReport(range);
        return {
          summary: [[r.income, m(f.income)], [r.expenses, m(f.expenses)], [r.net, m(f.income - f.expenses)], [r.outstanding, m(f.outstanding)], [r.overdue, m(f.overdue)]],
          head: [t.common.reference, t.common.name, t.common.type, t.common.amount],
          rows: f.accounts.map((a) => [a.code, a.name, a.type === "income" ? r.income : r.expenses, m(a.amount)]),
        };
      }
      case "project": {
        const p = await projectReport();
        const sum = (k: "budget" | "actual" | "invoiced" | "collected") => p.reduce((s, x) => s + x[k], 0);
        return {
          summary: [[r.budget, m(sum("budget"))], [r.actual, m(sum("actual"))], [r.invoiced, m(sum("invoiced"))], [r.collected, m(sum("collected"))]],
          head: [t.common.project, t.common.status, t.common.progress, r.budget, r.actual, r.remaining, r.invoiced, r.collected],
          rows: p.map((x) => [`${x.code} · ${x.name}`, statusLabel(t, x.status), `${x.progress}%`, m(x.budget), m(x.actual), m(x.budget - x.actual), m(x.invoiced), m(x.collected)]),
        };
      }
      case "procurement": {
        const o = await procurementReport(range);
        const bySupplier = new Map<string, number>();
        for (const x of o) bySupplier.set(x.supplier, (bySupplier.get(x.supplier) ?? 0) + x.amount);
        const top = [...bySupplier.entries()].sort((a, b) => b[1] - a[1])[0];
        return {
          summary: [[r.spent, m(o.reduce((s, x) => s + x.amount, 0))], [r.poCount, String(o.length)], ...(top ? [[r.supplier, `${top[0]} (${m(top[1])})`] as [string, string]] : [])],
          head: [t.procurement.poNumber, t.common.date, r.supplier, t.common.project, t.common.amount, t.common.status],
          rows: o.map((x) => [x.po, x.date, x.supplier, x.project, m(x.amount), statusLabel(t, x.status)]),
        };
      }
      case "inventory": {
        const s = await inventoryReport();
        return {
          summary: [[r.stockValue, m(s.reduce((a, x) => a + x.value, 0))], [t.common.count, String(s.length)], [statusLabel(t, "low"), String(s.filter((x) => x.low).length)]],
          head: [r.item, r.onHand, r.unitCost, r.stockValue],
          rows: s.map((x) => [x.name + (x.low ? ` (${statusLabel(t, "low")})` : ""), `${x.qty.toLocaleString(locale)} ${x.unit}`, m(x.cost), m(x.value)]),
        };
      }
      case "hr": {
        const h = await hrReport(range);
        const head = h.departments.reduce((s, d) => s + d.headcount, 0);
        return {
          summary: [[r.headcount, String(head)], [r.onLeave, String(h.departments.reduce((s, d) => s + d.onLeave, 0))],
            ...h.runs.map((x) => [`${r.payrollRun} ${x.month} (${statusLabel(t, x.status)})`, `${m(x.net)} · ${x.employees} ${r.employees.toLowerCase()}`] as [string, string])],
          head: [r.department, r.headcount, r.onLeave],
          rows: [...h.departments.map((d) => [d.department, String(d.headcount), String(d.onLeave)]), [r.totalRow, String(head), String(h.departments.reduce((s, d) => s + d.onLeave, 0))]],
        };
      }
      case "marketing": {
        const leads = await marketingReport(range);
        const cell = (src: string | null, st: string | null) => leads.filter((l) => (!src || l.source === src) && (!st || l.status === st)).length;
        const sources = LEAD_SOURCES.filter((s) => cell(s, null) > 0);
        const signed = cell(null, "signed");
        return {
          summary: [[r.leads, String(leads.length)], [statusLabel(t, "signed"), String(signed)],
            [t.marketing.conversion, leads.length ? `${Math.round((signed / leads.length) * 100)}%` : "—"]],
          head: [r.source, ...LEAD_STATUSES.map((s) => statusLabel(t, s)), t.common.total],
          rows: [...sources.map((s) => [t.mkt.sources[s], ...LEAD_STATUSES.map((st) => String(cell(s, st))), String(cell(s, null))]),
            ...(leads.length ? [[r.totalRow, ...LEAD_STATUSES.map((st) => String(cell(null, st))), String(leads.length)]] : [])],
        };
      }
    }
  }, [cat, range, t, money, locale]);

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
