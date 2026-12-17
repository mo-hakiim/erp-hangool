// Staff tools on the project page that feed the client portal:
// site photos, documents, invoices, payments + receipts, and the project's client.
import { useEffect, useState, type FormEvent } from "react";
import { Camera, Download, Eye, EyeOff, FilePlus2, Loader2, Plus, Trash2, Upload, UserRoundCog } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/auth/AuthProvider";
import { fmt, useI18n } from "@/i18n";
import { formatDate, notPast } from "@/lib/format";
import { useCompany } from "@/features/settings/CompanySettings";
import { Alert, Badge, Button, EmptyState, Field, Input, Spinner } from "@/components/ui";
import { Modal, Section, Select } from "@/components/blocks";
import { must, useLoad } from "./useQuery";

export const safeName = (n: string) => n.normalize("NFKD").replace(/[^\w.-]+/g, "_").slice(-80) || "file";
const uid = () => Math.random().toString(36).slice(2, 10);

/** Shrink big phone photos before upload (max 1600px, JPEG) so they load fast on clients' phones. */
export async function compressImage(file: File): Promise<Blob> {
  if (!file.type.startsWith("image/") || file.size < 350_000) return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((res) => canvas.toBlob((b) => res(b ?? file), "image/jpeg", 0.82));
  } catch {
    return file;
  }
}

export async function openSigned(bucket: "documents" | "project-photos", path: string) {
  const win = window.open("", "_blank");
  const { data } = await supabase.storage.from(bucket).createSignedUrl(path, 600);
  if (data?.signedUrl && win) win.location.href = data.signedUrl; else win?.close();
}

/** Saves the file to the device (the browser's download), instead of showing it in a tab. */
export async function downloadSigned(bucket: "documents" | "project-photos", path: string, fileName: string) {
  const { data } = await supabase.storage.from(bucket).createSignedUrl(path, 600, { download: fileName });
  if (!data?.signedUrl) return;
  const a = document.createElement("a");
  a.href = data.signedUrl;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** Creates a document (+ version 1 + file) on a project or an employee; optionally shares it with the client role. */
export async function uploadDocument(opts: { projectId: string | null; employeeId?: string | null; title: string; category: string; file: File; share: boolean; userId: string }) {
  // The id is made here: reading a just-inserted document back in the same request is refused by its access rule.
  const doc = { id: crypto.randomUUID() };
  const { error } = await supabase.from("documents")
    .insert({ id: doc.id, project_id: opts.projectId, employee_id: opts.employeeId ?? null, title: opts.title, category: opts.category, created_by: opts.userId });
  if (error) throw new Error(error.message);
  const path = `${doc.id}/1-${safeName(opts.file.name)}`;
  const up = await supabase.storage.from("documents").upload(path, opts.file, { contentType: opts.file.type || undefined, upsert: false });
  if (up.error) throw new Error(up.error.message);
  const ver = await supabase.from("document_versions").insert({
    document_id: doc.id, version_no: 1, storage_path: path, file_name: opts.file.name, mime_type: opts.file.type || null,
    size_bytes: opts.file.size, uploaded_by: opts.userId,
  });
  if (ver.error) throw new Error(ver.error.message);
  if (opts.share) await setShared(doc.id, true);
  return doc.id as string;
}

async function clientRoleId() {
  return (must(await supabase.from("roles").select("id").eq("code", "client").single()) as { id: string }).id;
}

export async function setShared(docId: string, on: boolean) {
  const roleId = await clientRoleId();
  const res = on
    ? await supabase.from("document_access").insert({ document_id: docId, role_id: roleId })
    : await supabase.from("document_access").delete().eq("document_id", docId).eq("role_id", roleId);
  if (res.error) throw new Error(res.error.message);
}

// ---------------------------------------------------------------- photos

type Photo = { id: string; storage_path: string; caption: string | null; taken_at: string; visible_to_client: boolean };

/** canShare: only the owner and general manager may show photos to the client (the database enforces it too). */
export function PhotosPanel({ projectId, canShare = true }: { projectId: string; canShare?: boolean }) {
  const { t, locale } = useI18n();
  const auth = useAuth();
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [caption, setCaption] = useState("");
  const [share, setShare] = useState(canShare);
  const [files, setFiles] = useState<FileList | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { data, loading, reload } = useLoad(async () => must(await supabase.from("project_photos")
    .select("id, storage_path, caption, taken_at, visible_to_client").eq("project_id", projectId).order("taken_at", { ascending: false })) as Photo[], [projectId]);

  useEffect(() => {
    if (!data?.length) return;
    supabase.storage.from("project-photos").createSignedUrls(data.map((p) => p.storage_path), 3600).then(({ data: s }) =>
      setUrls(Object.fromEntries((s ?? []).filter((x) => x.signedUrl).map((x) => [x.path as string, x.signedUrl]))));
  }, [data]);

  async function upload(e: FormEvent) {
    e.preventDefault();
    if (!files?.length || !auth.session) return;
    setBusy(true);
    setError(null);
    try {
      for (const f of Array.from(files)) {
        const blob = await compressImage(f);
        const path = `${projectId}/${Date.now()}-${uid()}.jpg`;
        const up = await supabase.storage.from("project-photos").upload(path, blob, { contentType: blob.type || "image/jpeg" });
        if (up.error) throw new Error(up.error.message);
        const ins = await supabase.from("project_photos").insert({ project_id: projectId, storage_path: path, caption: caption.trim() || null, visible_to_client: share, uploaded_by: auth.session.user.id });
        if (ins.error) throw new Error(ins.error.message);
      }
      setCaption(""); setFiles(null);
      const input = document.getElementById("ph-files") as HTMLInputElement | null;
      if (input) input.value = "";
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function toggle(p: Photo) {
    const r = await supabase.from("project_photos").update({ visible_to_client: !p.visible_to_client }).eq("id", p.id);
    if (r.error) setError(r.error.message); else await reload();
  }
  async function remove(p: Photo) {
    if (!window.confirm(t.portalAdmin.deletePhotoConfirm)) return;
    const r = await supabase.from("project_photos").delete().eq("id", p.id);
    if (r.error) return setError(r.error.message);
    await supabase.storage.from("project-photos").remove([p.storage_path]);
    await reload();
  }

  return (
    <Section title={t.projects.tabPhotos} live>
      <form onSubmit={upload} className="mb-5 grid gap-3 rounded-xl border border-dashed border-neutral-300 bg-neutral-50 p-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <Field label={t.portalAdmin.uploadPhotos} htmlFor="ph-files">
          <Input id="ph-files" type="file" accept="image/*" multiple required onChange={(e) => setFiles(e.target.files)} className="pt-1.5" />
        </Field>
        <Field label={t.portalAdmin.caption} htmlFor="ph-caption">
          <Input id="ph-caption" value={caption} maxLength={120} onChange={(e) => setCaption(e.target.value)} />
        </Field>
        <div className="flex flex-col gap-2">
          {canShare && (
            <label className="flex items-center gap-2 text-sm font-medium text-neutral-700">
              <input type="checkbox" className="h-4 w-4" checked={share} onChange={(e) => setShare(e.target.checked)} /> {t.portalAdmin.showToClient}
            </label>
          )}
          <Button type="submit" loading={busy}><Upload className="h-4 w-4" /> {busy ? t.portalAdmin.uploading : t.portalAdmin.uploadPhotos}</Button>
        </div>
      </form>
      {error && <div className="mb-4"><Alert tone="error">{error}</Alert></div>}
      {loading && !data ? <Spinner /> : !data?.length ? <EmptyState icon={<Camera className="h-8 w-8" />} title={t.projects.noPhotos} /> : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {data.map((p) => (
            <li key={p.id} className="overflow-hidden rounded-xl border border-neutral-200 bg-surface">
              {urls[p.storage_path] ? <img src={urls[p.storage_path]} alt={p.caption ?? ""} className="aspect-square w-full object-cover" loading="lazy" />
                : <div className="flex aspect-square items-center justify-center bg-neutral-100"><Loader2 className="h-5 w-5 animate-spin text-neutral-400" /></div>}
              <div className="space-y-1 p-2">
                <p className="truncate text-xs font-semibold text-neutral-800">{p.caption || formatDate(p.taken_at, locale)}</p>
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <Badge tone={p.visible_to_client ? "green" : "slate"} className="max-w-full">{p.visible_to_client ? t.portalAdmin.shownToClient : t.portalAdmin.hiddenFromClient}</Badge>
                  <div className="flex shrink-0">
                    {canShare && <button onClick={() => toggle(p)} className="rounded-lg p-1.5 text-neutral-500 hover:bg-neutral-100" title={p.visible_to_client ? t.portalAdmin.hide : t.portalAdmin.show} aria-label={p.visible_to_client ? t.portalAdmin.hide : t.portalAdmin.show}>
                      {p.visible_to_client ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>}
                    <button onClick={() => remove(p)} className="rounded-lg p-1.5 text-red-600 hover:bg-red-50" title={t.portalAdmin.deletePhoto} aria-label={t.portalAdmin.deletePhoto}><Trash2 className="h-4 w-4" /></button>
                  </div>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------- documents

const DOC_CATEGORIES = ["contract", "drawing", "receipt", "permit", "report", "invoice", "general"] as const;

type Doc = { id: string; title: string; category: string; updated_at: string; versions: Array<{ version_no: number; storage_path: string; file_name: string }>; access: Array<{ role: { code: string } | null }> };

export function DocumentsPanel({ projectId }: { projectId: string }) {
  const { t, locale } = useI18n();
  const auth = useAuth();
  // Hidden from the client unless it is a contract (the person can still tick the box).
  const [form, setForm] = useState({ title: "", category: "general", share: false });
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { data, loading, reload } = useLoad(async () => must(await supabase.from("documents")
    .select("id, title, category, updated_at, versions:document_versions(version_no, storage_path, file_name), access:document_access(role:roles(code))")
    .eq("project_id", projectId).order("updated_at", { ascending: false })) as unknown as Doc[], [projectId]);

  async function upload(e: FormEvent) {
    e.preventDefault();
    if (!file || !auth.session) return;
    setBusy(true);
    setError(null);
    try {
      await uploadDocument({ projectId, title: form.title.trim() || file.name, category: form.category, file, share: form.share, userId: auth.session.user.id });
      setForm({ title: "", category: form.category, share: form.category === "contract" });
      setFile(null);
      const input = document.getElementById("doc-file") as HTMLInputElement | null;
      if (input) input.value = "";
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const shared = (d: Doc) => d.access.some((a) => a.role?.code === "client");
  async function toggle(d: Doc) {
    try { await setShared(d.id, !shared(d)); await reload(); } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  }

  return (
    <Section title={t.projects.tabDocuments} live>
      <form onSubmit={upload} className="mb-5 grid gap-3 rounded-xl border border-dashed border-neutral-300 bg-neutral-50 p-4 sm:grid-cols-2 lg:grid-cols-[1.2fr_1fr_1fr_auto] lg:items-end">
        <Field label={t.portalAdmin.docFile} htmlFor="doc-file">
          <Input id="doc-file" type="file" required onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="pt-1.5" />
        </Field>
        <Field label={t.portalAdmin.docTitle} htmlFor="doc-title">
          <Input id="doc-title" value={form.title} maxLength={140} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} />
        </Field>
        <Field label={t.portalAdmin.docCategory} htmlFor="doc-cat">
          <Select id="doc-cat" value={form.category} onChange={(e) => setForm((f) => ({ ...f, category: e.target.value, share: e.target.value === "contract" }))}>
            {DOC_CATEGORIES.map((c) => <option key={c} value={c}>{t.client.docCategory[c]}</option>)}
          </Select>
        </Field>
        <div className="flex flex-col gap-2">
          <label className="flex items-center gap-2 text-sm font-medium text-neutral-700">
            <input type="checkbox" className="h-4 w-4" checked={form.share} onChange={(e) => setForm((f) => ({ ...f, share: e.target.checked }))} /> {t.portalAdmin.showToClient}
          </label>
          <Button type="submit" loading={busy}><FilePlus2 className="h-4 w-4" /> {busy ? t.portalAdmin.uploading : t.portalAdmin.uploadDocument}</Button>
        </div>
      </form>
      {error && <div className="mb-4"><Alert tone="error">{error}</Alert></div>}
      {loading && !data ? <Spinner /> : !data?.length ? <EmptyState title={t.projects.noDocuments} /> : (
        <ul className="divide-y divide-neutral-100">
          {data.map((d) => {
            const v = [...d.versions].sort((a, b) => b.version_no - a.version_no)[0];
            return (
              <li key={d.id} className="flex flex-wrap items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold text-neutral-900">{d.title}</p>
                  <p className="text-xs text-neutral-500">{t.client.docCategory[d.category as keyof typeof t.client.docCategory] ?? d.category} · {formatDate(d.updated_at, locale)}{v ? ` · ${v.file_name}` : ""}</p>
                </div>
                <button onClick={() => toggle(d)} title={shared(d) ? t.portalAdmin.hide : t.portalAdmin.show}>
                  <Badge tone={shared(d) ? "green" : "slate"}>{shared(d) ? t.portalAdmin.sharedWithClient : t.portalAdmin.hiddenFromClient}</Badge>
                </button>
                {v && <Button size="sm" variant="secondary" onClick={() => openSigned("documents", v.storage_path)}><Eye className="h-4 w-4" /> {t.portalAdmin.view}</Button>}
                {v && <Button size="sm" variant="secondary" onClick={() => downloadSigned("documents", v.storage_path, v.file_name)}><Download className="h-4 w-4" /> {t.portalAdmin.download}</Button>}
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------- invoices & payments
// Used on the project page (fixed project) and in the Finance portal (project picked in the form).

type Inv = { id: string; invoice_no: string; invoice_type: string; amount: number; amount_paid: number; status: string };
export type InvoiceRecord = Inv & { project_id: string; client_id: string; stage_id: string | null; description: string | null; due_date: string | null };
type ProjectOption = { id: string; code: string; name: string; client_id: string };

/** Projects to choose from in money forms (only loaded when no project is fixed). */
function useProjectOptions(enabled: boolean) {
  return useLoad(async () => (enabled
    ? must(await supabase.from("projects").select("id, code, name, client_id").order("code", { ascending: false })) as ProjectOption[]
    : []), [enabled]);
}

function ProjectPicker({ id, value, onChange, projects }: { id: string; value: string; onChange: (v: string) => void; projects: ProjectOption[] }) {
  const { t } = useI18n();
  return (
    <Field label={t.common.project} htmlFor={id}>
      <Select id={id} required value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t.staffPortal.chooseProject}</option>
        {projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
      </Select>
    </Field>
  );
}

export function FinanceActions({ projectId, clientId, stages, invoices, onChanged }: {
  projectId: string; clientId: string; stages: Array<{ id: string; name: string }>; invoices: Inv[]; onChanged: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState<"invoice" | "payment" | null>(null);
  return (
    <div className="flex flex-wrap gap-2">
      <Button onClick={() => setOpen("invoice")}><Plus className="h-4 w-4" /> {t.portalAdmin.newInvoice}</Button>
      <Button variant="secondary" onClick={() => setOpen("payment")}><Plus className="h-4 w-4" /> {t.portalAdmin.recordPayment}</Button>
      {open === "invoice" && <InvoiceModal projectId={projectId} clientId={clientId} stages={stages} onClose={() => setOpen(null)} onSaved={async () => { setOpen(null); await onChanged(); }} />}
      {open === "payment" && <PaymentModal projectId={projectId} clientId={clientId} invoices={invoices} onClose={() => setOpen(null)} onSaved={async () => { setOpen(null); await onChanged(); }} />}
    </div>
  );
}

/**
 * New or edit invoice. Rules: amount and kind can change only while the invoice is a draft (an issued invoice is
 * already in the ledger); an issued invoice keeps its amount and can be cancelled only if nothing was paid.
 */
export function InvoiceModal({ projectId, clientId, stages, invoice, onClose, onSaved }: {
  projectId?: string; clientId?: string; stages?: Array<{ id: string; name: string; milestone_amount?: number }>; invoice?: InvoiceRecord;
  onClose: () => void; onSaved: () => void;
}) {
  const { t } = useI18n();
  const auth = useAuth();
  const fixed = Boolean(projectId || invoice);
  const projects = useProjectOptions(!fixed);
  const [f, setF] = useState({
    project: invoice?.project_id ?? projectId ?? "", kind: invoice?.invoice_type ?? "milestone", description: invoice?.description ?? "",
    amount: invoice ? String(invoice.amount) : "", due: invoice?.due_date ?? "", stage: invoice?.stage_id ?? "",
    issue: invoice?.status ?? "pending",
  });
  const stageList = useLoad(async () => {
    if (stages && f.project === projectId && stages.every((s) => "milestone_amount" in s)) return stages;
    if (!f.project) return [];
    return must(await supabase.from("stages").select("id, name, milestone_amount").eq("project_id", f.project).order("seq")) as Array<{ id: string; name: string; milestone_amount?: number }>;
  }, [f.project]);
  // A milestone invoice linked to a stage always carries the stage's milestone amount (the database sets it).
  const stageMilestone = f.kind === "milestone" && f.stage
    ? (stageList.data as Array<{ id: string; milestone_amount?: number }> | null)?.find((s) => s.id === f.stage)?.milestone_amount
    : undefined;
  const amountFromStage = stageMilestone != null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const draft = !invoice || invoice.status === "draft";
  const canCancel = invoice && invoice.status !== "cancelled" && Number(invoice.amount_paid) === 0;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const common = { description: f.description.trim() || null, due_date: f.due || null, stage_id: f.stage || null };
    let res;
    if (invoice) {
      res = await supabase.from("invoices").update(draft
        ? { ...common, invoice_type: f.kind, amount: amountFromStage ? Number(stageMilestone) : Number(f.amount), status: f.issue }
        : { ...common, ...(f.issue === "cancelled" ? { status: "cancelled" } : {}) }).eq("id", invoice.id);
    } else {
      const client = clientId ?? projects.data?.find((p) => p.id === f.project)?.client_id;
      res = await supabase.from("invoices").insert({
        ...common, project_id: f.project, client_id: client, invoice_type: f.kind, amount: amountFromStage ? Number(stageMilestone) : Number(f.amount),
        status: f.issue, created_by: auth.session?.user.id,
      });
    }
    setBusy(false);
    if (res.error) return setError(res.error.message);
    onSaved();
  }

  return (
    <Modal open onClose={onClose} title={invoice ? `${t.staffPortal.editInvoice} · ${invoice.invoice_no}` : t.portalAdmin.newInvoice}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="inv-form" loading={busy}>{t.app.save}</Button></>}>
      <form id="inv-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {error && <div className="sm:col-span-2"><Alert tone="error">{error}</Alert></div>}
        {!fixed && <div className="sm:col-span-2"><ProjectPicker id="inv-project" value={f.project} onChange={(v) => setF((x) => ({ ...x, project: v, stage: "" }))} projects={projects.data ?? []} /></div>}
        {invoice && !draft && <div className="sm:col-span-2"><Alert tone="info">{t.staffPortal.issuedLocked}</Alert></div>}
        <Field label={t.portalAdmin.invoiceKind} htmlFor="inv-kind">
          <Select id="inv-kind" value={f.kind} onChange={set("kind")} disabled={!draft}>
            {(["deposit", "milestone", "extra"] as const).map((k) => <option key={k} value={k}>{t.portalAdmin.kinds[k]}</option>)}
          </Select>
        </Field>
        <Field label={t.portalAdmin.stage} htmlFor="inv-stage">
          <Select id="inv-stage" value={f.stage} onChange={set("stage")}>
            <option value="">{t.portalAdmin.noStage}</option>
            {(stageList.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
        <div className="sm:col-span-2"><Field label={t.common.description} htmlFor="inv-desc"><Input id="inv-desc" value={f.description} maxLength={160} onChange={set("description")} /></Field></div>
        <Field label={t.common.amount} htmlFor="inv-amount"><Input id="inv-amount" type="number" min="0.01" step="0.01" required inputMode="decimal"
          value={amountFromStage ? String(stageMilestone) : f.amount} onChange={set("amount")} disabled={!draft || amountFromStage} readOnly={amountFromStage} /></Field>
        <Field label={t.finance.dueDate} htmlFor="inv-due"><Input id="inv-due" type="date" min={notPast()} value={f.due} onChange={set("due")} /></Field>
        <div className="space-y-2 sm:col-span-2">
          {draft && (["pending", "draft"] as const).map((v) => (
            <label key={v} className="flex items-center gap-2 text-sm text-neutral-700">
              <input type="radio" name="inv-issue" className="h-4 w-4" checked={f.issue === v} onChange={() => setF((x) => ({ ...x, issue: v }))} />
              {v === "pending" ? t.portalAdmin.issueNow : t.portalAdmin.keepDraft}
            </label>
          ))}
          {!draft && canCancel && (
            <label className="flex items-center gap-2 text-sm text-red-700">
              <input type="checkbox" className="h-4 w-4" checked={f.issue === "cancelled"} onChange={(e) => setF((x) => ({ ...x, issue: e.target.checked ? "cancelled" : invoice!.status }))} />
              {t.staffPortal.cancelInvoice}
            </label>
          )}
        </div>
      </form>
    </Modal>
  );
}

/**
 * The invoice for a stage's milestone, opened from the "Milestone due" notification. Project, client and amount
 * are read from the approved stage by the database (create_milestone_invoice); nobody types the amount, and
 * opening it twice returns the same invoice.
 */
export function MilestoneInvoiceModal({ stageId, onClose, onSaved }: { stageId: string; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n();
  const { money } = useCompany();
  const { data, loading, error: loadError } = useLoad(async () => {
    const st = must(await supabase.from("stages").select("id, name, status, milestone_amount, project:projects(code, name)").eq("id", stageId).maybeSingle()) as
      { id: string; name: string; status: string; milestone_amount: number; project: { code: string; name: string } | null } | null;
    const inv = must(await supabase.from("invoices").select("invoice_no").eq("stage_id", stageId).eq("invoice_type", "milestone").neq("status", "cancelled").limit(1)) as Array<{ invoice_no: string }>;
    return { st, existing: inv[0]?.invoice_no ?? null };
  }, [stageId]);
  const [due, setDue] = useState("");
  const [description, setDescription] = useState("");
  const [issue, setIssue] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = !!data?.st && data.st.status === "verified" && !data.existing;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await supabase.rpc("create_milestone_invoice", {
      p_stage: stageId, p_due_date: due || null, p_description: description.trim() || null, p_issue: issue,
    });
    setBusy(false);
    if (res.error) return setError(res.error.message);
    onSaved();
  }

  return (
    <Modal open onClose={onClose} title={t.portalAdmin.milestoneInvoice}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button>
        <Button type="submit" form="ms-inv-form" loading={busy} disabled={!ready}>{t.portalAdmin.createInvoice}</Button></>}>
      {loading && !data ? <Spinner /> : (
        <form id="ms-inv-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
          {(error || loadError) && <div className="sm:col-span-2"><Alert tone="error">{error ?? loadError}</Alert></div>}
          {data?.existing && <div className="sm:col-span-2"><Alert tone="info">{fmt(t.portalAdmin.milestoneExists, { no: data.existing })}</Alert></div>}
          {data?.st && data.st.status !== "verified" && <div className="sm:col-span-2"><Alert tone="warning">{t.portalAdmin.milestoneNotReady}</Alert></div>}
          <div className="sm:col-span-2"><p className="text-xs text-neutral-500">{t.portalAdmin.milestoneFromStage}</p></div>
          <Field label={t.common.project} htmlFor="ms-project"><Input id="ms-project" readOnly disabled value={data?.st?.project ? `${data.st.project.code} · ${data.st.project.name}` : ""} /></Field>
          <Field label={t.portalAdmin.stage} htmlFor="ms-stage"><Input id="ms-stage" readOnly disabled value={data?.st?.name ?? ""} /></Field>
          <Field label={t.common.amount} htmlFor="ms-amount"><Input id="ms-amount" readOnly disabled value={data?.st ? money(Number(data.st.milestone_amount)) : ""} /></Field>
          <Field label={t.finance.dueDate} htmlFor="ms-due"><Input id="ms-due" type="date" min={notPast()} value={due} onChange={(e) => setDue(e.target.value)} /></Field>
          <div className="sm:col-span-2"><Field label={t.common.description} htmlFor="ms-desc"><Input id="ms-desc" maxLength={160} value={description} placeholder={data?.st ? `Milestone: ${data.st.name}` : ""} onChange={(e) => setDescription(e.target.value)} /></Field></div>
          <div className="space-y-2 sm:col-span-2">
            {[true, false].map((v) => (
              <label key={String(v)} className="flex items-center gap-2 text-sm text-neutral-700">
                <input type="radio" name="ms-issue" className="h-4 w-4" checked={issue === v} onChange={() => setIssue(v)} />
                {v ? t.portalAdmin.issueNow : t.portalAdmin.keepDraft}
              </label>
            ))}
          </div>
        </form>
      )}
    </Modal>
  );
}

export function PaymentModal({ projectId, clientId, invoices, onClose, onSaved }: {
  projectId?: string; clientId?: string; invoices?: Inv[]; onClose: () => void; onSaved: () => void;
}) {
  const { t } = useI18n();
  const auth = useAuth();
  const { money } = useCompany();
  const projects = useProjectOptions(!projectId);
  const [project, setProject] = useState(projectId ?? "");
  const invList = useLoad(async () => {
    if (invoices && project === projectId) return invoices;
    if (!project) return [];
    return (must(await supabase.from("invoices").select("id, invoice_no, invoice_type, amount, amount_paid, status").eq("project_id", project)) as Inv[])
      .map((i) => ({ ...i, amount: Number(i.amount), amount_paid: Number(i.amount_paid) }));
  }, [project]);
  const open = (invList.data ?? []).filter((i) => i.status !== "cancelled" && i.status !== "draft" && i.amount_paid < i.amount);
  const [f, setF] = useState({ invoice: "", amount: "", method: "zaad", paidAt: new Date().toISOString().slice(0, 10) });
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));

  // Pre-select the first open invoice once the list is known.
  useEffect(() => {
    const first = open[0];
    setF((x) => ({ ...x, invoice: first?.id ?? "", amount: first ? String(first.amount - first.amount_paid) : "" }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invList.data]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!auth.session) return;
    setBusy(true);
    setError(null);
    try {
      const client = clientId ?? projects.data?.find((p) => p.id === project)?.client_id;
      const inv = open.find((i) => i.id === f.invoice);
      const pay = await supabase.from("payments").insert({
        client_id: client, project_id: project, invoice_id: inv?.id ?? null, recorded_by: auth.session.user.id,
        payment_type: inv ? (inv.invoice_type === "deposit" ? "deposit" : inv.invoice_type === "extra" ? "extra" : "milestone") : "other",
        amount: Number(f.amount), method: f.method, paid_at: new Date(f.paidAt).toISOString(), status: "confirmed",
      }).select("id").single();
      if (pay.error || !pay.data) throw new Error(pay.error?.message ?? "Payment not saved");
      let documentId: string | null = null;
      if (file) {
        documentId = await uploadDocument({ projectId: project, title: `${t.client.receipt} · ${inv?.invoice_no ?? f.paidAt}`, category: "receipt", file, share: true, userId: auth.session.user.id });
      }
      const rc = await supabase.from("receipts").insert({ payment_id: pay.data.id, issued_by: auth.session.user.id, document_id: documentId });
      if (rc.error) throw new Error(rc.error.message);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={t.portalAdmin.recordPayment}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="pay-form" loading={busy}>{t.app.save}</Button></>}>
      <form id="pay-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {error && <div className="sm:col-span-2"><Alert tone="error">{error}</Alert></div>}
        {!projectId && <div className="sm:col-span-2"><ProjectPicker id="pay-project" value={project} onChange={setProject} projects={projects.data ?? []} /></div>}
        <div className="sm:col-span-2">
          <Field label={t.portalAdmin.invoice} htmlFor="pay-inv">
            <Select id="pay-inv" value={f.invoice} onChange={(e) => {
              const inv = open.find((i) => i.id === e.target.value);
              setF((x) => ({ ...x, invoice: e.target.value, amount: inv ? String(inv.amount - inv.amount_paid) : x.amount }));
            }}>
              <option value="">{t.portalAdmin.noInvoice}</option>
              {open.map((i) => <option key={i.id} value={i.id}>{i.invoice_no} · {money(i.amount - i.amount_paid)}</option>)}
            </Select>
          </Field>
        </div>
        <Field label={t.common.amount} htmlFor="pay-amount"><Input id="pay-amount" type="number" min="0.01" step="0.01" required inputMode="decimal" value={f.amount} onChange={set("amount")} /></Field>
        <Field label={t.portalAdmin.paidAt} htmlFor="pay-date"><Input id="pay-date" type="date" required min={notPast()} value={f.paidAt} onChange={set("paidAt")} /></Field>
        <Field label={t.portalAdmin.method} htmlFor="pay-method">
          <Select id="pay-method" value={f.method} onChange={set("method")}>
            {(["zaad", "edahab", "evc", "sifalo_pay", "bank", "cash"] as const).map((m) => <option key={m} value={m}>{t.portalAdmin.methods[m]}</option>)}
          </Select>
        </Field>
        <Field label={t.portalAdmin.receiptFile} htmlFor="pay-file"><Input id="pay-file" type="file" accept="application/pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="pt-1.5" /></Field>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- client of the project

export function ChangeClient({ projectId, clientId, onChanged }: { projectId: string; clientId: string; onChanged: () => Promise<void> }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(clientId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const clients = useLoad(async () => (open ? must(await supabase.from("clients").select("id, name").order("name")) : []), [open]);

  async function save() {
    setBusy(true);
    setError(null);
    const { error } = await supabase.from("projects").update({ client_id: value }).eq("id", projectId);
    setBusy(false);
    if (error) return setError(error.message);
    setOpen(false);
    await onChanged();
  }

  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}><UserRoundCog className="h-4 w-4" /> {t.portalAdmin.changeClient}</Button>
      <Modal open={open} onClose={() => setOpen(false)} title={t.portalAdmin.changeClient}
        footer={<><Button variant="secondary" onClick={() => setOpen(false)}>{t.app.cancel}</Button><Button onClick={save} loading={busy} disabled={value === clientId}>{t.app.save}</Button></>}>
        {error && <div className="mb-3"><Alert tone="error">{error}</Alert></div>}
        <Field label={t.common.client} htmlFor="cc-client">
          <Select id="cc-client" value={value} onChange={(e) => setValue(e.target.value)}>
            {clients.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
      </Modal>
    </>
  );
}

