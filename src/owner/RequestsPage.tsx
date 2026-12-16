import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Inbox } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/auth/AuthProvider";
import { fmt, useI18n } from "@/i18n";
import { cn, timeAgo } from "@/lib/format";
import { Alert, Badge, Button, Card, EmptyState, Field, PageHeader, Spinner } from "@/components/ui";
import { LiveBadge, Select, StatusBadge, Tabs, Textarea } from "@/components/blocks";
import { must, useLoad } from "./useQuery";

type Req = {
  id: string; kind: string; subject: string; description: string; status: string; staff_reply: string | null;
  replied_at: string | null; created_at: string; client: { name: string; phone: string | null } | null; project: { name: string } | null;
};
const STATUSES = ["open", "in_progress", "resolved", "closed"] as const;

/** Requests clients send from the portal (stored in the complaints table). */
export function RequestsPage() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState<"open" | "done">("open");
  const [selected, setSelected] = useState<string | null>(params.get("id"));

  const { data, error, loading, reload } = useLoad(async () => must(await supabase.from("complaints")
    .select("id, kind, subject, description, status, staff_reply, replied_at, created_at, client:clients(name, phone), project:projects(name)")
    .order("created_at", { ascending: false }).limit(500)) as unknown as Req[]);

  const all = data ?? [];
  const isOpen = (r: Req) => r.status === "open" || r.status === "in_progress";
  const list = all.filter((r) => (view === "open" ? isOpen(r) : !isOpen(r)));
  const current = all.find((r) => r.id === selected) ?? null;
  useEffect(() => { const id = params.get("id"); if (id) setSelected(id); }, [params]);
  // Arriving from a client's page: show the tab the linked request lives in.
  useEffect(() => {
    const id = params.get("id"), r = id ? all.find((x) => x.id === id) : null;
    if (r) setView(isOpen(r) ? "open" : "done");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, params]);

  return (
    <div>
      <PageHeader title={t.portalAdmin.requestsTitle} subtitle={t.portalAdmin.requestsSubtitle} actions={<LiveBadge />} />
      <Tabs value={view} onChange={(v) => { setView(v); setSelected(null); }} tabs={[
        { key: "open", label: t.client.requestStatus.open, count: all.filter(isOpen).length },
        { key: "done", label: t.client.requestStatus.resolved },
      ]} />
      {error && <div className="mb-4"><Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert></div>}
      {loading && !data ? <Spinner /> : (
        <div className="grid gap-4 lg:grid-cols-5">
          <Card className="lg:col-span-2">
            {list.length === 0 ? <EmptyState icon={<Inbox className="h-8 w-8" />} title={t.portalAdmin.noRequests} /> : (
              <ul className="divide-y divide-neutral-100">
                {list.map((r) => (
                  <li key={r.id}>
                    <button onClick={() => { setSelected(r.id); setParams({ id: r.id }, { replace: true }); }}
                      className={cn("flex w-full flex-col gap-1 px-4 py-3 text-left transition-colors hover:bg-primary-soft/30", selected === r.id && "bg-primary-soft/50")}>
                      <span className="font-semibold text-neutral-900">{r.subject}</span>
                      <span className="flex flex-wrap items-center gap-2 text-xs text-neutral-500">
                        <Badge>{t.client.kinds[r.kind as keyof typeof t.client.kinds] ?? r.kind}</Badge>
                        {r.client?.name} · {timeAgo(r.created_at, t)}
                        <StatusBadge value={r.status} />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <div className="lg:col-span-3">
            {current ? <RequestDetail key={current.id} req={current} onSaved={reload} /> : <Card className="hidden lg:block"><EmptyState title={t.portalAdmin.selectRequest} /></Card>}
          </div>
        </div>
      )}
    </div>
  );
}

function RequestDetail({ req, onSaved }: { req: Req; onSaved: () => Promise<void> }) {
  const { t, locale } = useI18n();
  const auth = useAuth();
  const [reply, setReply] = useState(req.staff_reply ?? "");
  const [status, setStatus] = useState(req.status === "open" && !req.staff_reply ? "resolved" : req.status);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  async function save() {
    setBusy(true);
    setMsg(null);
    const changedReply = reply.trim() !== (req.staff_reply ?? "");
    const { error } = await supabase.from("complaints").update({
      status,
      ...(changedReply ? { staff_reply: reply.trim() || null, replied_at: reply.trim() ? new Date().toISOString() : null, replied_by: reply.trim() ? auth.session?.user.id : null } : {}),
      resolved_at: status === "resolved" || status === "closed" ? new Date().toISOString() : null,
    }).eq("id", req.id);
    setBusy(false);
    if (error) return setMsg({ tone: "error", text: error.message });
    setMsg({ tone: "success", text: t.portalAdmin.saved });
    await onSaved();
  }

  return (
    <Card className="space-y-4 p-5">
      <div>
        <Badge>{t.client.kinds[req.kind as keyof typeof t.client.kinds] ?? req.kind}</Badge>
        <h2 className="mt-2 text-lg font-bold text-neutral-900">{req.subject}</h2>
        <p className="text-sm text-neutral-500">
          {t.portalAdmin.from} <span className="font-semibold text-neutral-700">{req.client?.name}</span>
          {req.client?.phone ? ` · ${req.client.phone}` : ""}{req.project ? ` · ${req.project.name}` : ""}
          {" · "}{new Date(req.created_at).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })}
        </p>
      </div>
      <p className="whitespace-pre-line rounded-xl bg-neutral-50 p-4 text-sm text-neutral-800">{req.description}</p>
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      <Field label={t.portalAdmin.replyLabel} htmlFor="rq-reply">
        <Textarea id="rq-reply" rows={4} value={reply} onChange={(e) => setReply(e.target.value)} placeholder={t.portalAdmin.replyPlaceholder} />
      </Field>
      {req.replied_at && <p className="text-xs text-neutral-500">{fmt(t.portalAdmin.replied, { when: timeAgo(req.replied_at, t) })}</p>}
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t.common.status} htmlFor="rq-status">
          <Select id="rq-status" value={status} onChange={(e) => setStatus(e.target.value)} className="w-48">
            {STATUSES.map((s) => <option key={s} value={s}>{t.client.requestStatus[s]}</option>)}
          </Select>
        </Field>
        <Button onClick={save} loading={busy}>{t.portalAdmin.sendReply}</Button>
      </div>
    </Card>
  );
}
