import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import {
  ArrowRight, Banknote, CalendarDays, Check, CheckCircle2, Circle, Clock, Download, FileText, ImageOff, Loader2,
  Mail, MapPin, MessageCircle, Phone, Receipt, Send, Wallet,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { fmt, useI18n } from "@/i18n";
import { cn, formatDate, timeAgo } from "@/lib/format";
import { useAuth } from "@/auth/AuthProvider";
import { useCompany } from "@/features/settings/CompanySettings";
import { Alert, Button, Card, EmptyState, Field, Input, Spinner } from "@/components/ui";
import { Modal, ProgressBar, Select, StatusBadge, Textarea } from "@/components/blocks";
import { AccountPage } from "@/pages/AccountPage";
import { invoiceState, signedUrl, totals, useClientData, type ClientData, type ClientInvoice } from "./ClientData";
import { startOnlinePayment } from "./payments";

export const HANGOOL_WHATSAPP = "25263637888"; // +252 63 637888
const waLink = (text: string) => `https://wa.me/${HANGOOL_WHATSAPP}?text=${encodeURIComponent(text)}`;

// ---------------------------------------------------------------- shared pieces

function Page({ title, intro, children }: { title: string; intro?: string; children: ReactNode }) {
  return (
    <div className="space-y-5">
      <div>
        <div className="mb-2 h-1 w-10 rounded-full bg-gold" aria-hidden />
        <h1 className="text-2xl font-bold text-neutral-900">{title}</h1>
        {intro && <p className="mt-1 text-sm text-neutral-500">{intro}</p>}
      </div>
      {children}
    </div>
  );
}

/** Renders children with the loaded data, or a spinner / error with retry. */
function WithData({ children }: { children: (d: ClientData) => ReactNode }) {
  const { t } = useI18n();
  const { data, error, loading, reload } = useClientData();
  if (loading && !data) return <Spinner label={t.app.loading} />;
  if (error || !data) {
    return (
      <Card className="p-5">
        <Alert tone="error">{t.client.loadError}</Alert>
        <Button className="mt-4 h-12 w-full" onClick={() => reload()}>{t.client.retry}</Button>
      </Card>
    );
  }
  return <>{children(data)}</>;
}

function BigNumber({ label, value, tone, icon }: { label: string; value: string; tone: "green" | "gold" | "ink"; icon: ReactNode }) {
  const ring = { green: "bg-primary-soft text-primary", gold: "bg-gold-soft text-gold-fg", ink: "bg-neutral-100 text-neutral-700" }[tone];
  return (
    <Card className="flex items-center gap-4 p-4">
      <span className={cn("flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl", ring)}>{icon}</span>
      <div className="min-w-0">
        <p className="text-xs font-bold uppercase tracking-wide text-neutral-500">{label}</p>
        <p className="truncate font-display text-2xl font-bold tabular-nums text-neutral-900">{value}</p>
      </div>
    </Card>
  );
}

function InvoicePill({ state }: { state: ReturnType<typeof invoiceState>["key"] }) {
  const { t } = useI18n();
  const style = { paid: "bg-emerald-50 text-emerald-800 ring-emerald-200", unpaid: "bg-amber-50 text-amber-800 ring-amber-200",
    partial: "bg-amber-50 text-amber-800 ring-amber-200", overdue: "bg-red-50 text-red-800 ring-red-200" }[state];
  return <span className={cn("inline-flex items-center rounded-full px-2.5 py-1 text-xs font-bold ring-1 ring-inset", style)}>{t.client.invoiceStatus[state]}</span>;
}

/** Opens a private file in a new tab through a short-lived signed link. */
function useOpenFile() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const open = async (bucket: "documents" | "project-photos", path: string) => {
    setBusy(path);
    setError(false);
    const win = window.open("", "_blank"); // opened during the tap so phones don't block it
    try {
      const url = await signedUrl(bucket, path);
      if (win) win.location.href = url; else window.location.href = url;
    } catch {
      win?.close();
      setError(true);
    } finally {
      setBusy(null);
    }
  };
  return { open, busy, error };
}

// ---------------------------------------------------------------- Home

export function ClientHome() {
  const { t, locale } = useI18n();
  const { money } = useCompany();
  const auth = useAuth();
  return (
    <WithData>{(d) => {
      const sum = totals(d);
      const next = d.invoices.map((i) => ({ i, s: invoiceState(i) })).filter((x) => x.s.key !== "paid")
        .sort((a, b) => (a.i.due_date ?? "9999").localeCompare(b.i.due_date ?? "9999"))[0];
      const first = (d.client?.name || auth.profile?.full_name || "").split(" ")[0] ?? "";
      return (
        <Page title={fmt(t.client.hello, { name: first })} intro={t.client.welcome}>
          <div className="grid gap-3 sm:grid-cols-3">
            <BigNumber label={t.client.contractValue} value={money(sum.contract)} tone="ink" icon={<FileText className="h-6 w-6" />} />
            <BigNumber label={t.client.paid} value={money(sum.paid)} tone="green" icon={<CheckCircle2 className="h-6 w-6" />} />
            <BigNumber label={t.client.balance} value={money(sum.balance)} tone="gold" icon={<Wallet className="h-6 w-6" />} />
          </div>

          <Card className="p-4">
            <p className="text-xs font-bold uppercase tracking-wide text-neutral-500">{t.client.nextPayment}</p>
            {next ? (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-display text-xl font-bold tabular-nums text-neutral-900">{money(next.s.left)}</p>
                  <p className="text-sm text-neutral-600">{next.i.invoice_no}{next.i.due_date ? ` · ${fmt(t.client.dueOn, { date: formatDate(next.i.due_date, locale) })}` : ""}</p>
                </div>
                <div className="flex items-center gap-2">
                  <InvoicePill state={next.s.key} />
                  <Link to="/client/payments" className="inline-flex h-11 items-center gap-1 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-fg">{t.client.nav.payments} <ArrowRight className="h-4 w-4" /></Link>
                </div>
              </div>
            ) : <p className="mt-2 text-sm text-neutral-600">{t.client.nothingDue}</p>}
          </Card>

          <section>
            <h2 className="mb-3 text-lg font-bold text-neutral-900">{t.client.yourProjects}</h2>
            {d.projects.length === 0 ? <Card><EmptyState icon={<HardHatIcon />} title={t.client.noProject} /></Card> : (
              <ul className="space-y-3">
                {d.projects.map((p) => (
                  <li key={p.id}>
                    <Link to={`/client/project/${p.id}`} className="block">
                      <Card className="p-4 transition-shadow active:shadow-lift">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="truncate font-display text-base font-bold text-neutral-900">{p.name}</p>
                            <p className="truncate text-sm text-neutral-500">{p.location ?? p.code}</p>
                          </div>
                          <StatusBadge value={p.status} />
                        </div>
                        <div className="mt-3"><ProgressBar value={p.progress_pct} /></div>
                        <p className="mt-2 flex items-center gap-1 text-sm font-semibold text-primary">{t.client.viewProject} <ArrowRight className="h-4 w-4" /></p>
                      </Card>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </Page>
      );
    }}</WithData>
  );
}

const HardHatIcon = () => <FileText className="h-8 w-8" />;

// ---------------------------------------------------------------- Project

export function ClientProjectPage() {
  const { t, locale } = useI18n();
  const { id } = useParams();
  return (
    <WithData>{(d) => {
      const project = d.projects.find((p) => p.id === id) ?? d.projects[0];
      if (!project) return <Page title={t.client.nav.project}><Card><EmptyState title={t.client.noProject} /></Card></Page>;
      const stages = d.stages.filter((s) => s.project_id === project.id);
      const photos = d.photos.filter((p) => p.project_id === project.id);
      return (
        <Page title={project.name} intro={project.location ?? project.code}>
          {d.projects.length > 1 && (
            <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1">
              {d.projects.map((p) => (
                <Link key={p.id} to={`/client/project/${p.id}`}
                  className={cn("whitespace-nowrap rounded-full border px-4 py-2 text-sm font-semibold", p.id === project.id ? "border-primary bg-primary text-primary-fg" : "border-neutral-200 bg-surface text-neutral-700")}>
                  {p.name}
                </Link>
              ))}
            </div>
          )}

          <Card className="space-y-4 p-4">
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm font-semibold text-neutral-600">{t.client.status}</span>
              <StatusBadge value={project.status} />
            </div>
            <div>
              <div className="mb-1.5 flex items-baseline justify-between">
                <span className="text-sm font-semibold text-neutral-600">{t.client.progress}</span>
                <span className="font-display text-2xl font-bold tabular-nums text-primary">{project.progress_pct}%</span>
              </div>
              <div className="h-3 overflow-hidden rounded-full bg-neutral-100" role="progressbar" aria-valuenow={project.progress_pct} aria-valuemin={0} aria-valuemax={100}>
                <div className="h-full rounded-full bg-gradient-to-r from-primary to-gold" style={{ width: `${project.progress_pct}%` }} />
              </div>
            </div>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div className="rounded-xl bg-neutral-50 p-3">
                <dt className="flex items-center gap-1 text-xs font-bold uppercase text-neutral-500"><CalendarDays className="h-3.5 w-3.5" />{t.client.started}</dt>
                <dd className="mt-1 font-semibold text-neutral-900">{project.start_date ? formatDate(project.start_date, locale) : t.client.notSet}</dd>
              </div>
              <div className="rounded-xl bg-neutral-50 p-3">
                <dt className="flex items-center gap-1 text-xs font-bold uppercase text-neutral-500"><CalendarDays className="h-3.5 w-3.5" />{t.client.expectedFinish}</dt>
                <dd className="mt-1 font-semibold text-neutral-900">{project.end_date ? formatDate(project.end_date, locale) : t.client.notSet}</dd>
              </div>
            </dl>
          </Card>

          <section>
            <h2 className="mb-3 text-lg font-bold text-neutral-900">{t.client.milestones}</h2>
            <Card className="p-2">
              <ol>
                {stages.map((s, i) => {
                  const state = s.status === "done" || s.status === "verified" ? "done" : s.status === "in_progress" ? "now" : "next";
                  return (
                    <li key={s.id} className="flex gap-3 p-3">
                      <div className="flex flex-col items-center">
                        <span className={cn("flex h-8 w-8 items-center justify-center rounded-full",
                          state === "done" ? "bg-primary text-primary-fg" : state === "now" ? "bg-gold text-gold-fg" : "bg-neutral-100 text-neutral-400")}>
                          {state === "done" ? <Check className="h-4 w-4" /> : state === "now" ? <Clock className="h-4 w-4" /> : <Circle className="h-4 w-4" />}
                        </span>
                        {i < stages.length - 1 && <span className={cn("mt-1 w-0.5 flex-1", state === "done" ? "bg-primary" : "bg-neutral-200")} />}
                      </div>
                      <div className="min-w-0 flex-1 pb-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="font-semibold capitalize text-neutral-900">{s.name}</p>
                          <span className={cn("text-xs font-bold", state === "done" ? "text-primary" : state === "now" ? "text-amber-700" : "text-neutral-400")}>
                            {state === "done" ? t.client.milestoneDone : state === "now" ? t.client.milestoneNow : t.client.milestoneNext}
                          </span>
                        </div>
                        {(s.planned_start || s.planned_end) && (
                          <p className="text-xs text-neutral-500">{fmt(t.client.milestoneDates, { start: formatDate(s.planned_start, locale), end: formatDate(s.completed_at ?? s.planned_end, locale) })}</p>
                        )}
                        {state === "now" && <div className="mt-2"><ProgressBar value={s.progress_pct} /></div>}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </Card>
          </section>

          <section>
            <h2 className="mb-3 text-lg font-bold text-neutral-900">{t.client.photos}</h2>
            <PhotoGrid photos={photos} />
          </section>
        </Page>
      );
    }}</WithData>
  );
}

function PhotoGrid({ photos }: { photos: ClientData["photos"] }) {
  const { t, locale } = useI18n();
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [big, setBig] = useState<string | null>(null);
  const key = photos.map((p) => p.storage_path).join("|");
  useEffect(() => {
    if (!photos.length) return;
    let alive = true;
    supabase.storage.from("project-photos").createSignedUrls(photos.map((p) => p.storage_path), 3600).then(({ data }) => {
      if (!alive || !data) return;
      setUrls(Object.fromEntries(data.filter((x) => x.signedUrl).map((x) => [x.path as string, x.signedUrl])));
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (photos.length === 0) return <Card><EmptyState icon={<ImageOff className="h-8 w-8" />} title={t.client.noPhotos} /></Card>;
  const bigPhoto = photos.find((p) => p.id === big);
  return (
    <>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {photos.map((p) => (
          <li key={p.id}>
            <button onClick={() => setBig(p.id)} className="block w-full overflow-hidden rounded-2xl bg-neutral-100 text-left shadow-card">
              {urls[p.storage_path]
                ? <img src={urls[p.storage_path]} alt={p.caption ?? ""} loading="lazy" className="aspect-square w-full object-cover" />
                : <div className="flex aspect-square items-center justify-center"><Loader2 className="h-5 w-5 animate-spin text-neutral-400" /></div>}
              <div className="bg-surface px-3 py-2">
                {p.caption && <p className="truncate text-sm font-semibold text-neutral-800">{p.caption}</p>}
                <p className="text-xs text-neutral-500">{formatDate(p.taken_at, locale)}</p>
              </div>
            </button>
          </li>
        ))}
      </ul>
      <Modal open={!!bigPhoto} onClose={() => setBig(null)} title={bigPhoto?.caption || formatDate(bigPhoto?.taken_at, locale)} wide>
        {bigPhoto && urls[bigPhoto.storage_path] && <img src={urls[bigPhoto.storage_path]} alt={bigPhoto.caption ?? ""} className="w-full rounded-xl" />}
      </Modal>
    </>
  );
}

// ---------------------------------------------------------------- Payments

export function ClientPaymentsPage() {
  const { t, locale } = useI18n();
  const { money } = useCompany();
  const [paying, setPaying] = useState<ClientInvoice | null>(null);
  const files = useOpenFile();
  return (
    <WithData>{(d) => {
      const sum = totals(d);
      const docPath = (id: string | null) => d.documents.find((x) => x.id === id)?.file?.storage_path;
      return (
        <Page title={t.client.nav.payments}>
          <div className="grid grid-cols-3 gap-2">
            {[[t.client.contractValue, sum.contract], [t.client.paid, sum.paid], [t.client.balance, sum.balance]].map(([l, v]) => (
              <Card key={l as string} className="p-3">
                <p className="text-[11px] font-bold uppercase leading-tight text-neutral-500">{l}</p>
                <p className="mt-1 truncate font-display text-base font-bold tabular-nums text-neutral-900 sm:text-xl">{money(v as number)}</p>
              </Card>
            ))}
          </div>

          <section>
            <h2 className="mb-3 text-lg font-bold text-neutral-900">{t.client.invoices}</h2>
            {d.invoices.length === 0 ? <Card><EmptyState title={t.client.noInvoices} /></Card> : (
              <ul className="space-y-3">
                {d.invoices.map((inv) => {
                  const s = invoiceState(inv);
                  return (
                    <li key={inv.id}>
                      <Card className={cn("p-4", s.key === "overdue" && "border-red-200")}>
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="font-display text-xl font-bold tabular-nums text-neutral-900">{money(inv.amount)}</p>
                            <p className="truncate text-sm text-neutral-600">{inv.description || inv.invoice_no}</p>
                            <p className="text-xs text-neutral-500">{inv.invoice_no}{inv.due_date ? ` · ${fmt(t.client.dueOn, { date: formatDate(inv.due_date, locale) })}` : ""}</p>
                          </div>
                          <InvoicePill state={s.key} />
                        </div>
                        {s.key !== "paid" && (
                          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-neutral-100 pt-3">
                            <p className="text-sm text-neutral-700">
                              {inv.amount_paid > 0 ? fmt(t.client.paidOf, { paid: money(inv.amount_paid), total: money(inv.amount) }) + " · " : ""}
                              <span className="font-semibold">{fmt(t.client.left, { amount: money(s.left) })}</span>
                            </p>
                            <Button className="h-12 w-full sm:w-auto" onClick={() => setPaying(inv)}><Banknote className="h-5 w-5" /> {t.client.payNow}</Button>
                          </div>
                        )}
                      </Card>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section>
            <h2 className="mb-3 text-lg font-bold text-neutral-900">{t.client.history}</h2>
            {files.error && <div className="mb-3"><Alert tone="error">{t.client.fileError}</Alert></div>}
            {d.payments.length === 0 ? <Card><EmptyState title={t.client.noPayments} /></Card> : (
              <Card>
                <ul className="divide-y divide-neutral-100">
                  {d.payments.map((p) => {
                    const path = docPath(p.receipt?.document_id ?? null);
                    return (
                      <li key={p.id} className="flex items-center gap-3 p-4">
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary-soft text-primary"><CheckCircle2 className="h-5 w-5" /></span>
                        <div className="min-w-0 flex-1">
                          <p className="font-semibold tabular-nums text-neutral-900">{money(p.amount)}</p>
                          <p className="truncate text-xs text-neutral-500">
                            {formatDate(p.paid_at, locale)} · {p.method.replace("_", " ")}{p.receipt ? ` · ${t.client.receipt} ${p.receipt.receipt_no}` : ""}
                          </p>
                        </div>
                        {path && (
                          <button onClick={() => files.open("documents", path)} className="flex h-11 w-11 items-center justify-center rounded-xl text-primary hover:bg-primary-soft/60" aria-label={t.client.downloadReceipt}>
                            {files.busy === path ? <Loader2 className="h-5 w-5 animate-spin" /> : <Receipt className="h-5 w-5" />}
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </Card>
            )}
          </section>
          {paying && <PayModal invoice={paying} onClose={() => setPaying(null)} />}
        </Page>
      );
    }}</WithData>
  );
}

function PayModal({ invoice, onClose }: { invoice: ClientInvoice; onClose: () => void }) {
  const { t } = useI18n();
  const { money, settings } = useCompany();
  const [state, setState] = useState<"checking" | "manual" | "error">("checking");
  const [err, setErr] = useState("");
  const left = invoiceState(invoice).left;
  useEffect(() => {
    let alive = true;
    startOnlinePayment(invoice.id).then((r) => {
      if (!alive) return;
      if (r.kind === "redirect") window.location.href = r.url;
      else if (r.kind === "error") { setErr(r.message); setState("error"); }
      else setState("manual");
    });
    return () => { alive = false; };
  }, [invoice.id]);
  const { zaad_merchant, edahab_merchant } = settings.company;
  return (
    <Modal open onClose={onClose} title={fmt(t.client.payTitle, { no: invoice.invoice_no })}>
      {state === "checking" ? <Spinner label={t.client.payRedirecting} /> : (
        <div className="space-y-4">
          {state === "error" && <Alert tone="error">{err}</Alert>}
          <p className="font-display text-2xl font-bold tabular-nums text-neutral-900">{money(left)}</p>
          <Alert tone="info"><p className="font-semibold">{t.client.payComingSoon}</p><p className="mt-1">{t.client.payHow}</p></Alert>
          {(zaad_merchant || edahab_merchant) && (
            <dl className="grid gap-2">
              {zaad_merchant && <div className="flex items-center justify-between rounded-xl bg-neutral-50 px-4 py-3"><dt className="text-sm text-neutral-600">{t.client.zaad}</dt><dd className="font-display text-lg font-bold tabular-nums">{zaad_merchant}</dd></div>}
              {edahab_merchant && <div className="flex items-center justify-between rounded-xl bg-neutral-50 px-4 py-3"><dt className="text-sm text-neutral-600">{t.client.edahab}</dt><dd className="font-display text-lg font-bold tabular-nums">{edahab_merchant}</dd></div>}
            </dl>
          )}
          <p className="text-sm text-neutral-600">{fmt(t.client.payReference, { no: invoice.invoice_no })}</p>
          <a href={waLink(fmt(t.client.payWhatsappText, { no: invoice.invoice_no, amount: money(left) }))} target="_blank" rel="noreferrer"
            className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#25D366] text-sm font-bold text-white">
            <MessageCircle className="h-5 w-5" /> {t.client.payWhatsapp}
          </a>
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- Documents

export function ClientDocumentsPage() {
  const { t, locale } = useI18n();
  const files = useOpenFile();
  return (
    <WithData>{(d) => (
      <Page title={t.client.nav.documents} intro={t.client.documentsIntro}>
        {files.error && <Alert tone="error">{t.client.fileError}</Alert>}
        {d.documents.length === 0 ? <Card><EmptyState icon={<FileText className="h-8 w-8" />} title={t.client.noDocuments} /></Card> : (
          <Card>
            <ul className="divide-y divide-neutral-100">
              {d.documents.map((doc) => (
                <li key={doc.id} className="flex items-center gap-3 p-4">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gold-soft text-gold-fg">
                    {doc.category === "receipt" ? <Receipt className="h-5 w-5" /> : <FileText className="h-5 w-5" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold text-neutral-900">{doc.title}</p>
                    <p className="truncate text-xs text-neutral-500">
                      {t.client.docCategory[doc.category as keyof typeof t.client.docCategory] ?? doc.category} · {formatDate(doc.updated_at, locale)}
                    </p>
                  </div>
                  {doc.file && (
                    <Button variant="secondary" className="h-11 shrink-0" onClick={() => files.open("documents", doc.file!.storage_path)}>
                      {files.busy === doc.file.storage_path ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                      <span className="hidden sm:inline">{t.client.open}</span>
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        )}
      </Page>
    )}</WithData>
  );
}

// ---------------------------------------------------------------- Requests

export function ClientRequestsPage() {
  const { t } = useI18n();
  const { reload } = useClientData();
  return (
    <WithData>{(d) => (
      <Page title={t.client.nav.requests} intro={t.client.requestsIntro}>
        <RequestForm data={d} onSent={reload} />
        <section>
          <h2 className="mb-3 text-lg font-bold text-neutral-900">{t.client.yourRequests}</h2>
          {d.requests.length === 0 ? <Card><EmptyState title={t.client.noRequests} /></Card> : (
            <ul className="space-y-3">
              {d.requests.map((r) => (
                <li key={r.id}>
                  <Card className="p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold uppercase tracking-wide text-neutral-500">{t.client.kinds[r.kind as keyof typeof t.client.kinds] ?? r.kind} · {timeAgo(r.created_at, t)}</span>
                      <span className={cn("rounded-full px-2.5 py-1 text-xs font-bold ring-1 ring-inset",
                        r.status === "resolved" || r.status === "closed" ? "bg-emerald-50 text-emerald-800 ring-emerald-200" : r.status === "in_progress" ? "bg-sky-50 text-sky-800 ring-sky-200" : "bg-amber-50 text-amber-800 ring-amber-200")}>
                        {t.client.requestStatus[r.status as keyof typeof t.client.requestStatus] ?? r.status}
                      </span>
                    </div>
                    <p className="mt-2 font-semibold text-neutral-900">{r.subject}</p>
                    <p className="mt-1 whitespace-pre-line text-sm text-neutral-600">{r.description}</p>
                    {r.staff_reply ? (
                      <div className="mt-3 rounded-xl bg-primary-soft/60 p-3">
                        <p className="text-xs font-bold uppercase tracking-wide text-primary">{t.client.reply}</p>
                        <p className="mt-1 whitespace-pre-line text-sm text-neutral-800">{r.staff_reply}</p>
                      </div>
                    ) : <p className="mt-3 text-xs text-neutral-400">{t.client.awaitingReply}</p>}
                  </Card>
                </li>
              ))}
            </ul>
          )}
        </section>
      </Page>
    )}</WithData>
  );
}

function RequestForm({ data, onSent }: { data: ClientData; onSent: () => Promise<void> }) {
  const { t } = useI18n();
  const [kind, setKind] = useState("question");
  const [projectId, setProjectId] = useState(data.projects[0]?.id ?? "");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!data.client) return;
    setBusy(true);
    setMsg(null);
    const { error } = await supabase.from("complaints").insert({
      client_id: data.client.id, project_id: projectId || null, kind, subject: subject.trim(), description: message.trim(),
    });
    setBusy(false);
    if (error) return setMsg({ tone: "error", text: error.message });
    setSubject(""); setMessage(""); setKind("question");
    setMsg({ tone: "success", text: t.client.sent });
    await onSent();
  }

  return (
    <Card className="p-4">
      <h2 className="mb-3 text-lg font-bold text-neutral-900">{t.client.newRequest}</h2>
      <form onSubmit={submit} className="space-y-4">
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t.client.kind} htmlFor="rq-kind">
            <Select id="rq-kind" className="h-12" value={kind} onChange={(e) => setKind(e.target.value)}>
              {(["question", "change_request", "complaint"] as const).map((k) => <option key={k} value={k}>{t.client.kinds[k]}</option>)}
            </Select>
          </Field>
          {data.projects.length > 1 && (
            <Field label={t.client.forProject} htmlFor="rq-project">
              <Select id="rq-project" className="h-12" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                {data.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
          )}
        </div>
        <Field label={t.client.subject} htmlFor="rq-subject">
          <Input id="rq-subject" className="h-12" required maxLength={120} placeholder={t.client.subjectPlaceholder} value={subject} onChange={(e) => setSubject(e.target.value)} />
        </Field>
        <Field label={t.client.message} htmlFor="rq-message">
          <Textarea id="rq-message" required rows={4} maxLength={2000} placeholder={t.client.messagePlaceholder} value={message} onChange={(e) => setMessage(e.target.value)} />
        </Field>
        <Button type="submit" className="h-12 w-full" loading={busy}><Send className="h-4 w-4" /> {busy ? t.client.sending : t.client.send}</Button>
      </form>
    </Card>
  );
}

// ---------------------------------------------------------------- Contact

export function ClientContactPage() {
  const { t } = useI18n();
  const { settings } = useCompany();
  const c = settings.company;
  const big = "flex min-h-14 w-full items-center gap-3 rounded-2xl px-4 text-base font-bold";
  return (
    <Page title={t.client.contactTitle} intro={t.client.contactIntro}>
      <a href={waLink(t.client.whatsappText)} target="_blank" rel="noreferrer" className={cn(big, "bg-[#25D366] text-white shadow-card")}>
        <MessageCircle className="h-6 w-6" /> <span className="flex-1">{t.client.whatsapp}</span> <span className="text-sm font-semibold opacity-90">+252 63 637888</span>
      </a>
      {c.phone && (
        <a href={`tel:${c.phone.replace(/\s+/g, "")}`} className={cn(big, "border border-neutral-200 bg-surface text-neutral-900 shadow-card")}>
          <Phone className="h-6 w-6 text-primary" /> <span className="flex-1">{t.client.call}</span> <span className="text-sm font-semibold text-neutral-600">{c.phone}</span>
        </a>
      )}
      {c.email && (
        <a href={`mailto:${c.email}`} className={cn(big, "border border-neutral-200 bg-surface text-neutral-900 shadow-card")}>
          <Mail className="h-6 w-6 text-primary" /> <span className="flex-1">{t.client.email}</span> <span className="truncate text-sm font-semibold text-neutral-600">{c.email}</span>
        </a>
      )}
      {c.address && (
        <Card className="flex items-start gap-3 p-4">
          <MapPin className="mt-0.5 h-6 w-6 shrink-0 text-primary" />
          <div><p className="text-xs font-bold uppercase text-neutral-500">{t.client.office}</p><p className="font-semibold text-neutral-900">{c.name}</p><p className="text-sm text-neutral-600">{c.address}</p></div>
        </Card>
      )}
    </Page>
  );
}

// ---------------------------------------------------------------- Profile (details + change password)

export function ClientProfilePage() {
  return <AccountPage />;
}

export function useClientTotals() {
  const { data } = useClientData();
  return useMemo(() => (data ? totals(data) : null), [data]);
}
