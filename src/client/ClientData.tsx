// Everything the client portal shows, loaded once per visit.
// Row Level Security does the filtering: these queries only ever return the signed-in client's own rows.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { supabase } from "@/lib/supabase";

export type ClientProject = {
  id: string; code: string; name: string; location: string | null; status: string;
  start_date: string | null; end_date: string | null; contract_value: number; progress_pct: number;
};
export type ClientStage = {
  id: string; project_id: string; name: string; seq: number; status: string; progress_pct: number;
  planned_start: string | null; planned_end: string | null; completed_at: string | null;
};
export type ClientInvoice = {
  id: string; invoice_no: string; project_id: string; invoice_type: string; description: string | null;
  amount: number; amount_paid: number; issue_date: string | null; due_date: string | null; status: string;
};
export type ClientPayment = {
  id: string; project_id: string; invoice_id: string | null; amount: number; method: string; paid_at: string | null;
  status: string; receipt: { receipt_no: string; document_id: string | null } | null;
};
export type ClientDocument = {
  id: string; title: string; category: string; project_id: string | null; updated_at: string;
  file: { storage_path: string; file_name: string; mime_type: string | null } | null;
};
export type ClientPhoto = { id: string; project_id: string; storage_path: string; caption: string | null; taken_at: string };
export type ClientRequest = {
  id: string; project_id: string | null; kind: string; subject: string; description: string; status: string;
  staff_reply: string | null; replied_at: string | null; created_at: string;
};

export type ClientData = {
  client: { id: string; name: string; phone: string | null; email: string | null; address: string | null } | null;
  projects: ClientProject[];
  stages: ClientStage[];
  invoices: ClientInvoice[];
  payments: ClientPayment[];
  documents: ClientDocument[];
  photos: ClientPhoto[];
  requests: ClientRequest[];
};

/** Invoice as the client should see it: paid / unpaid / overdue (+ partly paid). */
export function invoiceState(inv: ClientInvoice, today = new Date().toISOString().slice(0, 10)) {
  const left = Math.max(0, inv.amount - inv.amount_paid);
  if (inv.status === "paid" || left === 0) return { key: "paid" as const, left: 0 };
  if (inv.status === "overdue" || (inv.due_date && inv.due_date < today)) return { key: "overdue" as const, left };
  if (inv.amount_paid > 0) return { key: "partial" as const, left };
  return { key: "unpaid" as const, left };
}

/** The three headline numbers. Paid = confirmed payments; balance = contract value − paid. */
export function totals(d: ClientData) {
  const contract = d.projects.reduce((s, p) => s + p.contract_value, 0);
  const paid = d.payments.filter((p) => p.status === "confirmed").reduce((s, p) => s + p.amount, 0);
  return { contract, paid, balance: Math.max(0, contract - paid) };
}

const num = (v: unknown) => Number(v ?? 0);

async function load(): Promise<ClientData> {
  const [client, projects, summary, stages, invoices, payments, documents, photos, requests] = await Promise.all([
    supabase.from("clients").select("id, name, phone, email, address").limit(1).maybeSingle(),
    supabase.from("projects").select("id, code, name, location, status, start_date, end_date, contract_value").order("start_date", { ascending: false }),
    supabase.from("project_summary").select("project_id, progress_pct"),
    supabase.from("stages").select("id, project_id, name, seq, status, progress_pct, planned_start, planned_end, completed_at").order("seq"),
    supabase.from("invoices").select("id, invoice_no, project_id, invoice_type, description, amount, amount_paid, issue_date, due_date, status")
      .neq("status", "cancelled").order("due_date", { ascending: true, nullsFirst: false }),
    supabase.from("payments").select("id, project_id, invoice_id, amount, method, paid_at, status, receipt:receipts(receipt_no, document_id)")
      .eq("status", "confirmed").order("paid_at", { ascending: false }),
    supabase.from("documents").select("id, title, category, project_id, updated_at, current_version, versions:document_versions(version_no, storage_path, file_name, mime_type)")
      .order("updated_at", { ascending: false }),
    supabase.from("project_photos").select("id, project_id, storage_path, caption, taken_at").eq("visible_to_client", true).order("taken_at", { ascending: false }),
    supabase.from("complaints").select("id, project_id, kind, subject, description, status, staff_reply, replied_at, created_at").order("created_at", { ascending: false }),
  ]);
  const firstError = [client, projects, summary, stages, invoices, payments, documents, photos, requests].find((r) => r.error)?.error;
  if (firstError) throw new Error(firstError.message);

  const progress = new Map((summary.data ?? []).map((s) => [s.project_id as string, num(s.progress_pct)]));
  return {
    client: client.data,
    projects: (projects.data ?? []).map((p) => ({ ...p, contract_value: num(p.contract_value), progress_pct: progress.get(p.id) ?? 0 })),
    stages: (stages.data ?? []).map((s) => ({ ...s, progress_pct: num(s.progress_pct) })),
    invoices: (invoices.data ?? []).map((i) => ({ ...i, amount: num(i.amount), amount_paid: num(i.amount_paid) })),
    payments: (payments.data ?? []).map((p) => {
      const r = p.receipt as unknown;
      const receipt = (Array.isArray(r) ? r[0] : r) as ClientPayment["receipt"] | undefined;
      return { ...p, amount: num(p.amount), receipt: receipt ?? null } as ClientPayment;
    }),
    documents: (documents.data ?? []).map((d) => {
      const versions = (d.versions as Array<{ version_no: number; storage_path: string; file_name: string; mime_type: string | null }>) ?? [];
      const latest = versions.sort((a, b) => b.version_no - a.version_no)[0];
      return { id: d.id, title: d.title, category: d.category, project_id: d.project_id, updated_at: d.updated_at,
        file: latest ? { storage_path: latest.storage_path, file_name: latest.file_name, mime_type: latest.mime_type } : null };
    }),
    photos: photos.data ?? [],
    requests: requests.data ?? [],
  };
}

type Ctx = { data: ClientData | null; error: string | null; loading: boolean; reload: () => Promise<void> };
const ClientDataContext = createContext<Ctx | null>(null);

export function ClientDataProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<ClientData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    setLoading(true);
    try { setData(await load()); setError(null); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  const value = useMemo(() => ({ data, error, loading, reload }), [data, error, loading, reload]);
  return <ClientDataContext.Provider value={value}>{children}</ClientDataContext.Provider>;
}

export function useClientData() {
  const ctx = useContext(ClientDataContext);
  if (!ctx) throw new Error("useClientData must be used inside ClientDataProvider");
  return ctx;
}

/** Short-lived link to a private file (the storage rules check the client may read it). */
export async function signedUrl(bucket: "documents" | "project-photos", path: string, seconds = 600) {
  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, seconds);
  if (error || !data) throw new Error(error?.message ?? "No link");
  return data.signedUrl;
}
