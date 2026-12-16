// Finance portal (/finance). The General Manager reuses the invoice, payment and project-finance
// views read-only: every edit button is shown only with finance write rights, and the database refuses the rest.
import { useMemo, useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, Banknote, CalendarClock, Check, Download, Paperclip, Pencil, Plus, Trash2, Wallet } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/auth/AuthProvider";
import { fmt, useI18n } from "@/i18n";
import { formatDate, notPast } from "@/lib/format";
import { exportPdf } from "@/lib/export";
import { useCompany } from "@/features/settings/CompanySettings";
import { Alert, Badge, Button, Field, Input, PageHeader, Spinner } from "@/components/ui";
import { LiveBadge, Modal, Section, Select, StatCard, StatusBadge, statusLabel } from "@/components/blocks";
import { DataTable, type Column } from "@/components/DataTable";
import { BarChartCard, brandColor } from "@/components/charts";
import { must, useLoad } from "@/owner/useQuery";
import { InvoiceModal, MilestoneInvoiceModal, PaymentModal, uploadDocument, type InvoiceRecord } from "@/owner/projectAdmin";
import { loadClientBalances, loadMoneySummary, loadMonthlyIncomeExpense, loadProjectMoney, type ProjectMoney } from "./financeData";

/** Finance write rights (owner and Finance). The General Manager only reads. */
export function useCanEditMoney() {
  return useAuth().can("finance", true);
}

function useMonthLabel() {
  const { locale } = useI18n();
  return (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString(locale, { month: "short", year: "2-digit" });
}

/** Opens the newest version of a document in a new tab (window first, so popup blockers allow it). */
async function openDocument(docId: string) {
  const win = window.open("", "_blank");
  const v = await supabase.from("document_versions").select("storage_path").eq("document_id", docId)
    .order("version_no", { ascending: false }).limit(1).maybeSingle();
  const path = (v.data as { storage_path: string } | null)?.storage_path;
  const signed = path ? await supabase.storage.from("documents").createSignedUrl(path, 600) : null;
  if (signed?.data?.signedUrl && win) win.location.href = signed.data.signedUrl; else win?.close();
}

const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null);

// ---------------------------------------------------------------- dashboard

export function MoneyCards({ live = true }: { live?: boolean }) {
  const { t } = useI18n();
  const { money } = useCompany();
  const label = useMonthLabel();
  const { data, error } = useLoad(loadMoneySummary);
  if (error) return <Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert>;
  if (!data) return <Spinner />;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <StatCard label={t.staffPortal.moneyIn} value={money(data.moneyIn)} hint={t.staffPortal.thisMonth} icon={<ArrowDownLeft className="h-4 w-4" />} tone="green" live={live} />
        <StatCard label={t.staffPortal.moneyOut} value={money(data.moneyOut)} hint={t.staffPortal.thisMonth} icon={<ArrowUpRight className="h-4 w-4" />} tone="red" />
        <StatCard label={t.staffPortal.outstanding} value={money(data.outstanding)} icon={<Wallet className="h-4 w-4" />} tone="amber" />
        <StatCard label={t.staffPortal.overdueInvoices} value={data.overdueCount} hint={money(data.overdueAmount)} icon={<AlertTriangle className="h-4 w-4" />} tone="red" />
        <StatCard label={t.staffPortal.cashPosition} value={money(data.cash)} icon={<Banknote className="h-4 w-4" />} tone="blue" />
      </div>
      <Section title={t.staffPortal.inOut6m}>
        <BarChartCard money data={data.months.map((m) => ({ name: label(m.month), in: m.in, out: m.out }))} x="name"
          series={[{ key: "in", label: t.staffPortal.moneyIn, color: brandColor("primary") }, { key: "out", label: t.staffPortal.moneyOut, color: brandColor("gold") }]} />
      </Section>
    </div>
  );
}

export function FinanceDashboard() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const overdue = useLoad(async () => must(await supabase.from("invoices")
    .select("id, invoice_no, amount, amount_paid, due_date, client:clients(name), project:projects(code)")
    .eq("status", "overdue").order("due_date").limit(8)) as unknown as Array<Record<string, unknown>>);
  return (
    <div>
      <PageHeader title={t.staffPortal.financeTitle} subtitle={t.staffPortal.financeSubtitle} />
      <MoneyCards />
      <div className="mt-4">
        <Section title={t.staffPortal.overdueList} flush actions={<Button size="sm" variant="ghost" onClick={() => navigate("/finance/invoices")}>{t.common.viewAll}</Button>}>
          <div className="p-4">
            <DataTable rows={overdue.data ?? []} rowKey={(r) => r.id as string} searchable={false} pageSize={8} emptyTitle={t.staffPortal.noOverdue}
              columns={[
                { key: "invoice_no", label: t.finance.invoiceNo, primary: true },
                { key: "client", label: t.common.client, value: (r) => one(r.client as { name: string })?.name ?? "—" },
                { key: "project", label: t.common.project, value: (r) => one(r.project as { code: string })?.code ?? "—", hideOnMobile: true },
                { key: "due_date", label: t.finance.dueDate, kind: "date" },
                { key: "due", label: t.staffPortal.outstanding, kind: "money", value: (r) => Number(r.amount) - Number(r.amount_paid) },
              ]} />
          </div>
        </Section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- invoices

type InvoiceRow = InvoiceRecord & { issue_date: string | null; project_label: string; client_name: string; balance: number };

export function InvoicesView() {
  const { t } = useI18n();
  const canEdit = useCanEditMoney();
  const [editing, setEditing] = useState<InvoiceRow | "new" | null>(null);
  const [msg, setMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [marking, setMarking] = useState(false);
  // ?milestone=<stage id> comes from the "Milestone due" notification: open the pre-filled milestone invoice.
  const [params, setParams] = useSearchParams();
  const milestoneStage = canEdit ? params.get("milestone") : null;
  const closeMilestone = () => { const p = new URLSearchParams(params); p.delete("milestone"); setParams(p, { replace: true }); };
  const { data, error, loading, reload } = useLoad(async () => {
    const rows = must(await supabase.from("invoices")
      .select("id, invoice_no, project_id, client_id, stage_id, invoice_type, description, amount, amount_paid, issue_date, due_date, status, project:projects(code, name), client:clients(name)")
      .order("created_at", { ascending: false }));
    return (rows as unknown as Array<Record<string, unknown>>).map((r) => {
      const p = one(r.project as { code: string; name: string }), c = one(r.client as { name: string });
      return { ...(r as unknown as InvoiceRecord), issue_date: r.issue_date as string | null, amount: Number(r.amount), amount_paid: Number(r.amount_paid),
        project_label: p ? `${p.code} · ${p.name}` : "—", client_name: c?.name ?? "—", balance: Number(r.amount) - Number(r.amount_paid) } as InvoiceRow;
    });
  });
  const rows = data ?? [];
  const options = (key: "project_id" | "client_id", label: (r: InvoiceRow) => string) =>
    [...new Map(rows.map((r) => [r[key], label(r)])).entries()].map(([value, l]) => ({ value, label: l })).sort((a, b) => a.label.localeCompare(b.label));

  async function markOverdue() {
    setMarking(true);
    const { data: n, error: e } = await supabase.rpc("finance_mark_overdue");
    setMarking(false);
    setMsg(e ? { tone: "error", text: e.message } : { tone: "success", text: fmt(t.staffPortal.markedOverdue, { n: Number(n ?? 0) }) });
    await reload();
  }

  const columns: Column<InvoiceRow>[] = [
    { key: "invoice_no", label: t.finance.invoiceNo, primary: true },
    { key: "client_name", label: t.common.client },
    { key: "project_label", label: t.common.project, hideOnMobile: true },
    { key: "amount", label: t.common.amount, kind: "money" },
    { key: "balance", label: t.staffPortal.outstanding, kind: "money" },
    { key: "due_date", label: t.finance.dueDate, kind: "date", hideOnMobile: true },
    { key: "status", label: t.common.status, kind: "status" },
  ];
  if (canEdit) columns.push({ key: "edit", label: t.common.actions, value: () => "", render: (r) => r.status === "paid" || r.status === "cancelled" ? null : (
    <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setEditing(r); }} aria-label={t.common.edit}><Pencil className="h-4 w-4" /></Button>
  ) });

  return (
    <div>
      {msg && <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      {error && <div className="mb-4"><Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert></div>}
      {loading && !data ? <Spinner /> : (
        <DataTable rows={rows} columns={columns} rowKey={(r) => r.id} exportName="invoices" searchPlaceholder={t.staffPortal.searchInvoices}
          filters={[
            { key: "project_id", label: t.common.project, options: options("project_id", (r) => r.project_label) },
            { key: "client_id", label: t.common.client, options: options("client_id", (r) => r.client_name) },
            { key: "status", label: t.common.status, options: ["draft", "pending", "partially_paid", "overdue", "paid", "cancelled"].map((s) => ({ value: s, label: statusLabel(t, s) })) },
          ]}
          toolbar={canEdit && (
            <>
              <Button size="sm" variant="secondary" onClick={markOverdue} loading={marking}><CalendarClock className="h-4 w-4" /> {t.staffPortal.markOverdue}</Button>
              <Button size="sm" onClick={() => setEditing("new")}><Plus className="h-4 w-4" /> {t.portalAdmin.newInvoice}</Button>
            </>
          )}
          emptyTitle={t.common.noResults} />
      )}
      {milestoneStage && <MilestoneInvoiceModal stageId={milestoneStage} onClose={closeMilestone}
        onSaved={async () => { closeMilestone(); setMsg({ tone: "success", text: t.portalAdmin.saved }); await reload(); }} />}
      {editing && <InvoiceModal invoice={editing === "new" ? undefined : editing} onClose={() => setEditing(null)}
        onSaved={async () => { setEditing(null); setMsg({ tone: "success", text: t.portalAdmin.saved }); await reload(); }} />}
    </div>
  );
}

export function InvoicesPage() {
  const { t } = useI18n();
  return <div><PageHeader title={t.staffPortal.invoicesTitle} subtitle={t.staffPortal.invoicesSubtitle} actions={<LiveBadge />} /><InvoicesView /></div>;
}

// ---------------------------------------------------------------- payments & receipts

type PaymentRow = {
  id: string; amount: number; method: string; paid_at: string | null; status: string; client_name: string; project_label: string;
  invoice_no: string; receipt: { receipt_no: string; issued_at: string; document_id: string | null } | null;
};

export function PaymentsView() {
  const { t, locale } = useI18n();
  const { money, settings } = useCompany();
  const canEdit = useCanEditMoney();
  const [adding, setAdding] = useState(false);
  const { data, error, loading, reload } = useLoad(async () => {
    const rows = must(await supabase.from("payments")
      .select("id, amount, method, paid_at, status, project:projects(code, name), client:clients(name), invoice:invoices(invoice_no), receipt:receipts(receipt_no, issued_at, document_id)")
      .order("paid_at", { ascending: false, nullsFirst: false }));
    return (rows as unknown as Array<Record<string, unknown>>).map((r) => {
      const p = one(r.project as { code: string; name: string });
      return {
        id: r.id as string, amount: Number(r.amount), method: r.method as string, paid_at: r.paid_at as string | null, status: r.status as string,
        client_name: one(r.client as { name: string })?.name ?? "—", project_label: p ? `${p.code} · ${p.name}` : "—",
        invoice_no: one(r.invoice as { invoice_no: string })?.invoice_no ?? "—", receipt: one(r.receipt as PaymentRow["receipt"]),
      } as PaymentRow;
    });
  });

  function receiptPdf(r: PaymentRow) {
    if (!r.receipt) return;
    const methods = t.portalAdmin.methods as Record<string, string>;
    exportPdf(`${t.staffPortal.receiptTitle} ${r.receipt.receipt_no}`, [t.staffPortal.field, t.staffPortal.value], [
      [t.finance.receiptNo, r.receipt.receipt_no],
      [t.common.date, formatDate(r.paid_at ?? r.receipt.issued_at, locale)],
      [t.staffPortal.receivedFrom, r.client_name],
      [t.common.project, r.project_label],
      [t.finance.invoiceNo, r.invoice_no],
      [t.common.method, methods[r.method] ?? r.method],
      [t.common.amount, money(r.amount)],
    ], [settings.company.name, settings.company.phone, settings.company.address].filter(Boolean).join(" · "));
  }

  const methods = t.portalAdmin.methods as Record<string, string>;
  return (
    <div>
      {error && <div className="mb-4"><Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert></div>}
      {loading && !data ? <Spinner /> : (
        <DataTable rows={data ?? []} rowKey={(r) => r.id} exportName="payments" searchPlaceholder={t.staffPortal.searchPayments}
          columns={[
            { key: "receipt_no", label: t.finance.receiptNo, primary: true, value: (r) => r.receipt?.receipt_no ?? "—" },
            { key: "paid_at", label: t.portalAdmin.paidAt, kind: "date" },
            { key: "client_name", label: t.common.client },
            { key: "project_label", label: t.common.project, hideOnMobile: true },
            { key: "invoice_no", label: t.finance.invoiceNo, hideOnMobile: true },
            { key: "method", label: t.common.method, value: (r) => methods[r.method] ?? r.method },
            { key: "amount", label: t.common.amount, kind: "money" },
            { key: "status", label: t.common.status, kind: "status" },
            { key: "files", label: t.staffPortal.receipt, value: () => "", render: (r) => r.receipt ? (
              <div className="flex gap-1">
                <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); receiptPdf(r); }} title={t.staffPortal.receiptPdf} aria-label={t.staffPortal.receiptPdf}><Download className="h-4 w-4" /></Button>
                {r.receipt.document_id && <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); void openDocument(r.receipt!.document_id!); }} title={t.staffPortal.receiptFile} aria-label={t.staffPortal.receiptFile}><Paperclip className="h-4 w-4" /></Button>}
              </div>
            ) : <span className="text-xs text-neutral-400">{t.staffPortal.noReceipt}</span> },
          ]}
          filters={[{ key: "method", label: t.common.method, options: Object.entries(methods).map(([value, label]) => ({ value, label })) }]}
          toolbar={canEdit && <Button size="sm" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> {t.portalAdmin.recordPayment}</Button>}
          emptyTitle={t.common.noResults} />
      )}
      {adding && <PaymentModal onClose={() => setAdding(false)} onSaved={async () => { setAdding(false); await reload(); }} />}
    </div>
  );
}

export function PaymentsPage() {
  const { t } = useI18n();
  return <div><PageHeader title={t.staffPortal.paymentsTitle} subtitle={t.staffPortal.paymentsSubtitle} actions={<LiveBadge />} /><PaymentsView /></div>;
}

// ---------------------------------------------------------------- expenses

type ExpenseRow = {
  id: string; expense_date: string; description: string; amount: number; method: string; status: string; recorded_by: string;
  document_id: string | null; category: string; scope: string; project_id: string | null; recorder: string;
};

export function ExpensesPage() {
  const { t } = useI18n();
  const auth = useAuth();
  const { money, settings } = useCompany();
  const canEdit = useCanEditMoney();
  const [adding, setAdding] = useState(false);
  const [msg, setMsg] = useState<{ tone: "success" | "error" | "info"; text: string } | null>(null);
  const { data, error, loading, reload } = useLoad(async () => {
    const rows = must(await supabase.from("expenses")
      .select("id, expense_date, description, amount, method, status, recorded_by, document_id, project_id, account:chart_of_accounts(code, name), project:projects(code, name), recorder:profiles(full_name)")
      .order("expense_date", { ascending: false }).order("created_at", { ascending: false }));
    return (rows as unknown as Array<Record<string, unknown>>).map((r) => {
      const a = one(r.account as { code: string; name: string }), p = one(r.project as { code: string; name: string });
      return {
        ...(r as unknown as ExpenseRow), amount: Number(r.amount), category: a?.name ?? "—",
        scope: p ? `${p.code} · ${p.name}` : t.staffPortal.office, recorder: one(r.recorder as { full_name: string })?.full_name ?? "—",
      } as ExpenseRow;
    });
  });
  const rows = data ?? [];

  async function act(r: ExpenseRow, kind: "paid" | "delete") {
    if (kind === "delete" && !window.confirm(t.staffPortal.deleteExpenseConfirm)) return;
    const res = kind === "paid"
      ? await supabase.from("expenses").update({ status: "paid" }).eq("id", r.id)
      : await supabase.from("expenses").delete().eq("id", r.id);
    setMsg(res.error ? { tone: "error", text: res.error.message } : null);
    await reload();
  }

  const thisMonth = new Date().toISOString().slice(0, 7);
  const monthTotal = rows.filter((r) => r.expense_date.startsWith(thisMonth) && r.status === "paid").reduce((s, r) => s + r.amount, 0);
  const waiting = rows.filter((r) => r.status === "pending");

  return (
    <div>
      <PageHeader title={t.staffPortal.expensesTitle} subtitle={fmt(t.staffPortal.expensesSubtitle, { amount: money(settings.expenseLimit) })} actions={<LiveBadge />} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-3">
        <StatCard label={t.staffPortal.paidThisMonth} value={money(monthTotal)} tone="red" />
        <StatCard label={t.staffPortal.waitingOwner} value={waiting.length} hint={money(waiting.reduce((s, r) => s + r.amount, 0))} tone="amber" />
        <StatCard label={t.staffPortal.expenseLimit} value={money(settings.expenseLimit)} hint={t.staffPortal.setByOwner} />
      </div>
      {msg && <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      {error && <div className="mb-4"><Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert></div>}
      {loading && !data ? <Spinner /> : (
        <DataTable rows={rows} rowKey={(r) => r.id} exportName="expenses" searchPlaceholder={t.staffPortal.searchExpenses}
          columns={[
            { key: "expense_date", label: t.common.date, kind: "date" },
            { key: "description", label: t.common.description, primary: true },
            { key: "category", label: t.common.category },
            { key: "scope", label: t.staffPortal.projectOrOffice, hideOnMobile: true },
            { key: "amount", label: t.common.amount, kind: "money" },
            { key: "status", label: t.common.status, render: (r) => (
              <div className="flex flex-wrap items-center gap-1"><StatusBadge value={r.status} />{r.status === "pending" && <span className="text-xs text-amber-700">{t.staffPortal.waitingOwnerShort}</span>}</div>
            ), value: (r) => statusLabel(t, r.status) },
            { key: "actions", label: t.common.actions, value: () => "", render: (r) => (
              <div className="flex gap-1">
                {r.document_id && <Button size="sm" variant="ghost" onClick={() => void openDocument(r.document_id!)} title={t.staffPortal.attachment} aria-label={t.staffPortal.attachment}><Paperclip className="h-4 w-4" /></Button>}
                {canEdit && r.status === "approved" && <Button size="sm" variant="secondary" onClick={() => act(r, "paid")}><Check className="h-4 w-4" /> {t.staffPortal.markPaid}</Button>}
                {r.status === "pending" && (r.recorded_by === auth.session?.user.id || auth.hasRole("owner")) && (
                  <Button size="sm" variant="ghost" onClick={() => act(r, "delete")} aria-label={t.common.delete}><Trash2 className="h-4 w-4 text-red-600" /></Button>
                )}
              </div>
            ) },
          ]}
          filters={[
            { key: "status", label: t.common.status, options: ["pending", "approved", "paid", "rejected"].map((s) => ({ value: s, label: statusLabel(t, s) })) },
            { key: "category", label: t.common.category, options: [...new Set(rows.map((r) => r.category))].sort().map((c) => ({ value: c, label: c })) },
            { key: "scope", label: t.staffPortal.projectOrOffice, options: [...new Set(rows.map((r) => r.scope))].sort().map((c) => ({ value: c, label: c })) },
          ]}
          toolbar={canEdit && <Button size="sm" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> {t.staffPortal.recordExpense}</Button>}
          emptyTitle={t.common.noResults} />
      )}
      {adding && <ExpenseModal onClose={() => setAdding(false)} onSaved={async (text) => { setAdding(false); setMsg({ tone: "success", text }); await reload(); }} />}
    </div>
  );
}

function ExpenseModal({ onClose, onSaved }: { onClose: () => void; onSaved: (msg: string) => void }) {
  const { t } = useI18n();
  const auth = useAuth();
  const { money, settings } = useCompany();
  const lists = useLoad(async () => {
    const [accounts, projects] = await Promise.all([
      supabase.from("chart_of_accounts").select("id, code, name").eq("type", "expense").eq("is_active", true).order("code"),
      supabase.from("projects").select("id, code, name").order("code", { ascending: false }),
    ]);
    return { accounts: must(accounts) as Array<{ id: string; code: string; name: string }>, projects: must(projects) as Array<{ id: string; code: string; name: string }> };
  });
  const [f, setF] = useState({ account: "", project: "", description: "", amount: "", date: new Date().toISOString().slice(0, 10), method: "cash" });
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const above = Number(f.amount) > settings.expenseLimit && !auth.hasRole("owner");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!auth.session) return;
    setBusy(true);
    setError(null);
    try {
      const documentId = file
        ? await uploadDocument({ projectId: f.project || null, title: `${t.staffPortal.expense} · ${f.description.trim()}`, category: "expense", file, share: false, userId: auth.session.user.id })
        : null;
      const { data: id, error: err } = await supabase.rpc("record_expense", {
        p_date: f.date, p_account: f.account, p_project: f.project || null, p_description: f.description.trim(),
        p_amount: Number(f.amount), p_method: f.method, p_document: documentId,
      });
      if (err) throw new Error(err.message);
      const st = await supabase.from("expenses").select("status").eq("id", id as string).maybeSingle();
      onSaved((st.data as { status: string } | null)?.status === "pending" ? t.staffPortal.expenseWaiting : t.staffPortal.expensePaid);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={t.staffPortal.recordExpense}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="exp-form" loading={busy}>{t.app.save}</Button></>}>
      <form id="exp-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {error && <div className="sm:col-span-2"><Alert tone="error">{error}</Alert></div>}
        <Field label={t.common.category} htmlFor="exp-cat">
          <Select id="exp-cat" required value={f.account} onChange={set("account")}>
            <option value="">{t.staffPortal.chooseCategory}</option>
            {lists.data?.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
        </Field>
        <Field label={t.staffPortal.projectOrOffice} htmlFor="exp-project">
          <Select id="exp-project" value={f.project} onChange={set("project")}>
            <option value="">{t.staffPortal.office}</option>
            {lists.data?.projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
          </Select>
        </Field>
        <div className="sm:col-span-2"><Field label={t.common.description} htmlFor="exp-desc"><Input id="exp-desc" required maxLength={160} value={f.description} onChange={set("description")} /></Field></div>
        <Field label={t.common.amount} htmlFor="exp-amount"><Input id="exp-amount" type="number" min="0.01" step="0.01" required inputMode="decimal" value={f.amount} onChange={set("amount")} /></Field>
        <Field label={t.common.date} htmlFor="exp-date"><Input id="exp-date" type="date" min={notPast()} required value={f.date} onChange={set("date")} /></Field>
        <Field label={t.common.method} htmlFor="exp-method">
          <Select id="exp-method" value={f.method} onChange={set("method")}>
            {(["cash", "bank", "zaad", "edahab", "evc"] as const).map((m) => <option key={m} value={m}>{t.portalAdmin.methods[m]}</option>)}
          </Select>
        </Field>
        <Field label={`${t.staffPortal.attachment} (${t.common.optional})`} htmlFor="exp-file"><Input id="exp-file" type="file" accept="application/pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="pt-1.5" /></Field>
        {above && <div className="sm:col-span-2"><Alert tone="warning">{fmt(t.staffPortal.aboveLimit, { amount: money(settings.expenseLimit) })}</Alert></div>}
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- project finances

export function ProjectFinancesView({ linkBase }: { linkBase?: string }) {
  const { t } = useI18n();
  const { money } = useCompany();
  const navigate = useNavigate();
  const { data, error, loading } = useLoad(loadProjectMoney);
  const rows = data ?? [];
  const total = useMemo(() => rows.reduce((s, r) => ({ budget: s.budget + r.budget, actual: s.actual + r.actual_cost, invoiced: s.invoiced + r.invoiced, collected: s.collected + r.collected }),
    { budget: 0, actual: 0, invoiced: 0, collected: 0 }), [rows]);
  return (
    <div>
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label={t.projects.budget} value={money(total.budget)} />
        <StatCard label={t.staffPortal.actualSpending} value={money(total.actual)} tone="red" />
        <StatCard label={t.projects.invoiced} value={money(total.invoiced)} tone="blue" />
        <StatCard label={t.projects.collected} value={money(total.collected)} hint={`${t.staffPortal.outstanding}: ${money(total.invoiced - total.collected)}`} tone="green" />
      </div>
      {error && <div className="mb-4"><Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert></div>}
      {loading && !data ? <Spinner /> : (
        <DataTable<ProjectMoney> rows={rows} rowKey={(r) => r.project_id} exportName="project-finances"
          onRowClick={linkBase ? (r) => navigate(`${linkBase}/${r.project_id}`) : undefined}
          columns={[
            { key: "name", label: t.common.project, primary: true, value: (r) => `${r.code} · ${r.name}` },
            { key: "client", label: t.common.client, hideOnMobile: true },
            { key: "budget", label: t.projects.budget, kind: "money" },
            { key: "actual_cost", label: t.staffPortal.actualSpending, kind: "money", render: (r) => (
              <span className={r.budget > 0 && r.actual_cost > r.budget ? "font-semibold text-red-600" : undefined}>{money(r.actual_cost)}</span>
            ) },
            { key: "remaining", label: t.staffPortal.budgetLeft, kind: "money", hideOnMobile: true },
            { key: "invoiced", label: t.projects.invoiced, kind: "money" },
            { key: "collected", label: t.staffPortal.paid, kind: "money" },
            { key: "balance", label: t.common.balance, kind: "money" },
          ]}
          filters={[{ key: "status", label: t.common.status, options: ["design", "boq", "active", "on_hold", "handed_over", "cancelled"].map((s) => ({ value: s, label: statusLabel(t, s) })) }]}
          emptyTitle={t.common.noResults} />
      )}
    </div>
  );
}

export function ProjectFinancesPage() {
  const { t } = useI18n();
  return <div><PageHeader title={t.staffPortal.projectFinancesTitle} subtitle={t.staffPortal.projectFinancesSubtitle} actions={<LiveBadge />} /><ProjectFinancesView linkBase="/finance/projects" /></div>;
}

// ---------------------------------------------------------------- reports

export function FinanceReportsPage() {
  const { t } = useI18n();
  const { money } = useCompany();
  const label = useMonthLabel();
  const monthly = useLoad(() => loadMonthlyIncomeExpense(12));
  const clients = useLoad(loadClientBalances);
  return (
    <div>
      <PageHeader title={t.staffPortal.reportsTitle} subtitle={t.staffPortal.reportsSubtitle} actions={<LiveBadge />} />
      <div className="space-y-4">
        <Section title={t.staffPortal.monthlySummary} flush>
          <div className="space-y-4 p-4">
            {monthly.error && <Alert tone="error">{fmt(t.common.loadError, { msg: monthly.error })}</Alert>}
            {monthly.data ? (
              <>
                <BarChartCard money height={220} x="name" data={monthly.data.map((m) => ({ name: label(m.month), income: m.income, expense: m.expense }))}
                  series={[{ key: "income", label: t.finance.income, color: brandColor("primary") }, { key: "expense", label: t.finance.expenses, color: brandColor("gold") }]} />
                <DataTable rows={[...monthly.data].reverse()} rowKey={(r) => r.month} searchable={false} pageSize={12} exportName="monthly-income-expense"
                  columns={[
                    { key: "month", label: t.staffPortal.month, primary: true, value: (r) => label(r.month) },
                    { key: "income", label: t.finance.income, kind: "money" },
                    { key: "expense", label: t.finance.expenses, kind: "money" },
                    { key: "net", label: t.finance.net, kind: "money" },
                  ]} />
              </>
            ) : <Spinner />}
          </div>
        </Section>
        <Section title={t.staffPortal.clientBalances} flush>
          <div className="p-4">
            {clients.error && <Alert tone="error">{fmt(t.common.loadError, { msg: clients.error })}</Alert>}
            {clients.data ? (
              <DataTable rows={clients.data} rowKey={(r) => r.client_id} exportName="outstanding-by-client"
                columns={[
                  { key: "client", label: t.common.client, primary: true },
                  { key: "invoices", label: t.staffPortal.invoiceCount, kind: "number", hideOnMobile: true },
                  { key: "invoiced", label: t.projects.invoiced, kind: "money" },
                  { key: "paid", label: t.staffPortal.paid, kind: "money" },
                  { key: "outstanding", label: t.staffPortal.outstanding, kind: "money" },
                  { key: "overdue", label: t.status.overdue, kind: "money", render: (r) => r.overdue > 0 ? <Badge tone="red">{money(r.overdue)}</Badge> : "—" },
                ]} emptyTitle={t.common.noResults} />
            ) : <Spinner />}
          </div>
        </Section>
      </div>
    </div>
  );
}


// ---------------------------------------------------------------- supplier payables (from received purchase orders)

type PayableRow = {
  id: string; amount: number; status: string; method: string; created_at: string; paid_at: string | null; notes: string | null;
  supplier: string; po: string;
};

export function PayablesPage() {
  const { t } = useI18n();
  const { money } = useCompany();
  const canEdit = useCanEditMoney();
  const [paying, setPaying] = useState<PayableRow | null>(null);
  const [msg, setMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const { data, error, loading, reload } = useLoad(async () => {
    const rows = must(await supabase.from("supplier_payments")
      .select("id, amount, status, method, created_at, paid_at, notes, supplier:suppliers(name), po:purchase_orders(po_number)")
      .order("created_at", { ascending: false }));
    return (rows as unknown as Array<Record<string, unknown>>).map((r) => ({
      ...(r as unknown as PayableRow), amount: Number(r.amount),
      supplier: one(r.supplier as { name: string })?.name ?? "—", po: one(r.po as { po_number: string })?.po_number ?? "—",
    }));
  });
  const rows = data ?? [];
  const toPay = rows.filter((r) => r.status === "approved");
  const month = new Date().toISOString().slice(0, 7);
  const paidMonth = rows.filter((r) => r.status === "paid" && (r.paid_at ?? "").startsWith(month)).reduce((s, r) => s + r.amount, 0);

  return (
    <div>
      <PageHeader title={t.nav.payables} subtitle={t.supply.payablesSubtitle} actions={<LiveBadge />} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-3">
        <StatCard label={t.supply.toPay} value={money(toPay.reduce((s, r) => s + r.amount, 0))} hint={fmt(t.supply.billsCount, { n: toPay.length })} tone="amber" />
        <StatCard label={t.staffPortal.paidThisMonth} value={money(paidMonth)} tone="green" />
      </div>
      {msg && <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      {error && <div className="mb-4"><Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert></div>}
      {loading && !data ? <Spinner /> : (
        <DataTable rows={rows} rowKey={(r) => r.id} exportName="supplier-payables"
          columns={[
            { key: "created_at", label: t.common.date, kind: "date" },
            { key: "supplier", label: t.supply.supplier, primary: true },
            { key: "po", label: t.supply.poNumber },
            { key: "amount", label: t.common.amount, kind: "money" },
            { key: "status", label: t.common.status, kind: "status" },
            { key: "paid_at", label: t.supply.paidOn, kind: "date", hideOnMobile: true },
            ...(canEdit ? [{ key: "actions", label: t.common.actions, value: () => "", render: (r: PayableRow) => r.status === "approved" && (
              <Button size="sm" variant="secondary" onClick={() => setPaying(r)}><Check className="h-4 w-4" /> {t.staffPortal.markPaid}</Button>
            ) }] : []),
          ]}
          filters={[{ key: "status", label: t.common.status, options: ["pending", "approved", "paid", "rejected"].map((s) => ({ value: s, label: statusLabel(t, s) })) }]}
          emptyTitle={t.common.noResults} />
      )}
      {paying && <PayModal row={paying} onClose={() => setPaying(null)}
        onSaved={async (err) => { setPaying(null); setMsg(err ? { tone: "error", text: err } : { tone: "success", text: t.supply.payableRecorded }); await reload(); }} />}
    </div>
  );
}

function PayModal({ row, onClose, onSaved }: { row: PayableRow; onClose: () => void; onSaved: (error: string | null) => void }) {
  const { t } = useI18n();
  const { money } = useCompany();
  const [method, setMethod] = useState("bank");
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const res = await supabase.from("supplier_payments").update({ status: "paid", method, paid_at: new Date().toISOString() }).eq("id", row.id).select("id");
    setBusy(false);
    onSaved(res.error ? res.error.message : res.data?.length ? null : t.supply.notAllowed);
  }
  return (
    <Modal open onClose={onClose} title={t.staffPortal.markPaid}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="pay-form" loading={busy}>{t.staffPortal.markPaid}</Button></>}>
      <form id="pay-form" onSubmit={submit} className="space-y-4">
        <p className="text-sm text-neutral-700">{fmt(t.supply.payLine, { supplier: row.supplier, po: row.po, amount: money(row.amount) })}</p>
        <Field label={t.common.method} htmlFor="pay-method">
          <Select id="pay-method" value={method} onChange={(e) => setMethod(e.target.value)}>
            {(["bank", "cash", "zaad", "edahab", "evc"] as const).map((m) => <option key={m} value={m}>{t.portalAdmin.methods[m]}</option>)}
          </Select>
        </Field>
      </form>
    </Modal>
  );
}
