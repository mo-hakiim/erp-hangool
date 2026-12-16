// Procurement portal (/procurement): dashboard, purchase requests, purchase orders (with receiving) and suppliers.
// The general manager, Finance and the storekeeper open the same pages read-only; the database enforces it.
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Ban, Check, ClipboardList, FileText, PackageCheck, Pencil, Plus, ShoppingCart, Truck, Wallet, X } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/auth/AuthProvider";
import { fmt, useI18n } from "@/i18n";
import { formatDate, notPast } from "@/lib/format";
import { useCompany } from "@/features/settings/CompanySettings";
import { Alert, Button, Field, Input, PageHeader, Spinner } from "@/components/ui";
import { InfoGrid, LiveBadge, Modal, Section, Select, StatCard, StatusBadge, Textarea, Toggle, statusLabel } from "@/components/blocks";
import { DataTable } from "@/components/DataTable";
import { BarChartCard } from "@/components/charts";
import { useLoad } from "@/owner/useQuery";
import {
  loadItems, loadMovements, loadOrders, loadProjects, loadRequests, loadSuppliers, monthStartIso, projectLabel, supplyRights,
  type PurchaseOrder, type PurchaseRequest, type Supplier,
} from "./supply";
import { LineEditor, RequestModal, SupplyTabs, unitLabel, type Line } from "./supplyUi";

const OPEN_REQUEST = ["submitted", "pm_approved", "sourcing"];
const TO_DELIVER = ["approved", "ordered", "partially_delivered"];
type Msg = { tone: "success" | "error"; text: string } | null;

function useRights() {
  return supplyRights(useAuth());
}

// ---------------------------------------------------------------- dashboard

export function ProcurementDashboard() {
  const { t } = useI18n();
  const { money } = useCompany();
  const { data, error } = useLoad(async () => {
    const yearStart = new Date(new Date().getFullYear(), 0, 1).toISOString();
    const [requests, orders, moves, suppliers] = await Promise.all([loadRequests(), loadOrders(), loadMovements({ since: yearStart }), loadSuppliers()]);
    return { requests, orders, moves: moves.filter((m) => m.purchase_order_id && m.direction === "in"), suppliers };
  });
  const stats = useMemo(() => {
    if (!data) return null;
    const month = monthStartIso();
    const toDeliver = data.orders.filter((o) => TO_DELIVER.includes(o.status));
    const names = new Map(data.suppliers.map((s) => [s.id, s.name]));
    const bySupplier = new Map<string, number>();
    for (const m of data.moves) if (m.supplier_id) bySupplier.set(m.supplier_id, (bySupplier.get(m.supplier_id) ?? 0) + m.value);
    return {
      openRequests: data.requests.filter((r) => OPEN_REQUEST.includes(r.status)),
      toDeliver, toDeliverValue: toDeliver.reduce((s, o) => s + o.total_amount - o.received_value, 0),
      waiting: data.orders.filter((o) => o.status === "waiting"),
      spentMonth: data.moves.filter((m) => m.moved_at >= month).reduce((s, m) => s + m.value, 0),
      top: [...bySupplier.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id, v]) => ({ name: names.get(id) ?? "—", value: Math.round(v) })),
    };
  }, [data]);

  return (
    <div>
      <PageHeader title={t.supply.procurementTitle} subtitle={t.supply.procurementSubtitle} actions={<LiveBadge />} />
      <SupplyTabs portal="procurement" />
      {error && <Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert>}
      {!stats ? (!error && <Spinner />) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard label={t.supply.openRequests} value={stats.openRequests.length} icon={<ClipboardList className="h-4 w-4" />} tone="amber" />
            <StatCard label={t.supply.waitingDelivery} value={stats.toDeliver.length} hint={money(stats.toDeliverValue)} icon={<Truck className="h-4 w-4" />} tone="blue" />
            <StatCard label={t.supply.spentThisMonth} value={money(stats.spentMonth)} hint={t.supply.receivedValue} icon={<Wallet className="h-4 w-4" />} tone="red" />
            <StatCard label={t.supply.waitingApproval} value={stats.waiting.length} hint={money(stats.waiting.reduce((s, o) => s + o.total_amount, 0))} icon={<ShoppingCart className="h-4 w-4" />} tone="amber" />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Section title={t.supply.topSuppliers}>
              {stats.top.length === 0 ? <p className="text-sm text-neutral-500">{t.common.noResults}</p>
                : <BarChartCard data={stats.top} x="name" series={[{ key: "value", label: t.supply.receivedValue }]} money horizontal height={220} />}
            </Section>
            <Section title={t.supply.openRequests} flush>
              <ul className="divide-y divide-neutral-100">
                {stats.openRequests.slice(0, 6).map((r) => (
                  <li key={r.id}>
                    <Link to={`/procurement/requests?id=${r.id}`} className="flex items-start justify-between gap-3 px-4 py-3 text-sm transition-colors hover:bg-primary-soft/30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
                      <div className="min-w-0">
                        <p className="font-medium text-neutral-900">{r.request_no} · {projectLabel(r.project) ?? t.supply.warehouse}</p>
                        <p className="truncate text-neutral-500">{r.summary}</p>
                      </div>
                      <div className="text-right"><StatusBadge value={r.status} /><p className="mt-1 text-xs text-neutral-500">{formatDate(r.needed_by)}</p></div>
                    </Link>
                  </li>
                ))}
                {stats.openRequests.length === 0 && <li className="px-4 py-6 text-center text-sm text-neutral-500">{t.common.noResults}</li>}
              </ul>
            </Section>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- purchase requests

export function PurchaseRequestsPage() {
  const { t } = useI18n();
  const rights = useRights();
  const [msg, setMsg] = useState<Msg>(null);
  const [adding, setAdding] = useState(false);
  const [ordering, setOrdering] = useState<PurchaseRequest | null>(null);
  const { data, error, loading, reload } = useLoad(loadRequests);
  const rows = data ?? [];
  const [params, setParams] = useSearchParams();
  const openId = params.get("id");
  const openReq = rows.find((r) => r.id === openId) ?? null;
  const setOpen = (id: string | null) => setParams(id ? { id } : {}, { replace: true });

  async function review(r: PurchaseRequest, status: "sourcing" | "rejected") {
    let note: string | null = null;
    if (status === "rejected") {
      note = window.prompt(t.supply.rejectReason);
      if (!note?.trim()) return;
    }
    const { error: err } = await supabase.rpc("review_purchase_request", { p_request: r.id, p_status: status, p_note: note });
    setMsg(err ? { tone: "error", text: err.message } : { tone: "success", text: status === "rejected" ? t.supply.requestRejected : t.supply.requestAccepted });
    await reload();
  }

  return (
    <div>
      <PageHeader title={t.nav.purchaseRequests} subtitle={t.supply.requestsSubtitle} actions={<LiveBadge />} />
      <SupplyTabs portal="procurement" />
      {msg && <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      {error && <div className="mb-4"><Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert></div>}
      {loading && !data ? <Spinner /> : (
        <DataTable rows={rows} rowKey={(r) => r.id} exportName="purchase-requests" onRowClick={(r) => setOpen(r.id)} selectedKey={openId}
          columns={[
            { key: "request_no", label: t.supply.requestNo, primary: true },
            { key: "project", label: t.common.project, value: (r) => projectLabel(r.project) ?? t.supply.warehouse },
            { key: "summary", label: t.supply.items },
            { key: "needed_by", label: t.supply.neededBy, kind: "date" },
            { key: "requester", label: t.supply.requestedBy, hideOnMobile: true },
            { key: "status", label: t.common.status, kind: "status" },
            ...(rights.buy ? [{ key: "actions", label: t.common.actions, value: () => "", render: (r: PurchaseRequest) => (
              <div className="flex flex-wrap gap-1">
                {["submitted", "pm_approved"].includes(r.status) && <Button size="sm" variant="secondary" onClick={() => void review(r, "sourcing")}><Check className="h-4 w-4" /> {t.supply.accept}</Button>}
                {OPEN_REQUEST.includes(r.status) && <Button size="sm" onClick={() => setOrdering(r)}><FileText className="h-4 w-4" /> {t.supply.createPo}</Button>}
                {OPEN_REQUEST.includes(r.status) && <Button size="sm" variant="ghost" onClick={() => void review(r, "rejected")} aria-label={t.supply.reject}><X className="h-4 w-4 text-red-600" /></Button>}
              </div>
            ) }] : []),
          ]}
          filters={[{ key: "status", label: t.common.status, options: ["submitted", "sourcing", "ordered", "delivered", "rejected"].map((s) => ({ value: s, label: statusLabel(t, s) })) }]}
          toolbar={rights.request && <Button size="sm" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> {t.supply.newRequest}</Button>}
          emptyTitle={t.common.noResults} />
      )}
      {openReq && <RequestDetailModal req={openReq} onClose={() => setOpen(null)} />}
      {adding && <RequestModal onClose={() => setAdding(false)} onSaved={async () => { setAdding(false); setMsg({ tone: "success", text: t.supply.requestSent }); await reload(); }} />}
      {ordering && (
        <PoModal request={ordering} onClose={() => setOrdering(null)}
          onSaved={async (text) => { setOrdering(null); setMsg({ tone: "success", text }); await reload(); }} />
      )}
    </div>
  );
}

function RequestDetailModal({ req, onClose }: { req: PurchaseRequest; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Modal open wide onClose={onClose} title={`${t.supply.requestNo} ${req.request_no}`} footer={<Button variant="secondary" onClick={onClose}>{t.app.close}</Button>}>
      <div className="space-y-4">
        <InfoGrid items={[
          { label: t.common.project, value: projectLabel(req.project) ?? t.supply.warehouse },
          { label: t.common.status, value: <StatusBadge value={req.status} /> },
          { label: t.supply.requestedBy, value: req.requester },
          { label: t.supply.neededBy, value: formatDate(req.needed_by) },
          ...(req.notes ? [{ label: t.common.notes, value: req.notes }] : []),
        ]} />
        <div className="overflow-hidden rounded-xl border border-neutral-200">
          <table className="min-w-full divide-y divide-neutral-100 text-sm">
            <thead className="bg-neutral-50 text-left text-[11px] font-bold uppercase tracking-wider text-neutral-500">
              <tr><th className="px-3 py-2">{t.supply.item}</th><th className="px-3 py-2 text-right">{t.common.quantity}</th></tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {req.lines.map((l) => (
                <tr key={l.id}><td className="px-3 py-2">{l.item?.name ?? "—"}</td><td className="px-3 py-2 text-right tabular-nums">{l.quantity} {unitLabel(t, l.item?.unit ?? "")}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- purchase orders

export function PurchaseOrdersPage() {
  const { t } = useI18n();
  const rights = useRights();
  const [params, setParams] = useSearchParams();
  const [msg, setMsg] = useState<Msg>(null);
  const [adding, setAdding] = useState(false);
  const { data, error, loading, reload } = useLoad(loadOrders);
  const rows = data ?? [];
  const openId = params.get("id");
  const open = rows.find((r) => r.id === openId) ?? null;
  const setOpen = (id: string | null) => setParams(id ? { id } : {}, { replace: true });

  return (
    <div>
      <PageHeader title={t.nav.purchaseOrders} subtitle={t.supply.ordersSubtitle} actions={<LiveBadge />} />
      <SupplyTabs portal="procurement" />
      {msg && <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      {error && <div className="mb-4"><Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert></div>}
      {loading && !data ? <Spinner /> : (
        <DataTable rows={rows} rowKey={(r) => r.id} exportName="purchase-orders" onRowClick={(r) => setOpen(r.id)} selectedKey={openId}
          columns={[
            { key: "po_number", label: t.supply.poNumber, primary: true },
            { key: "supplier", label: t.supply.supplier },
            { key: "project", label: t.common.project, value: (r) => projectLabel(r.project) ?? t.supply.warehouse, hideOnMobile: true },
            { key: "total_amount", label: t.common.total, kind: "money" },
            { key: "received_value", label: t.supply.received, kind: "money", hideOnMobile: true },
            { key: "expected_at", label: t.supply.expected, kind: "date", hideOnMobile: true },
            { key: "status", label: t.common.status, kind: "status" },
          ]}
          filters={[{ key: "status", label: t.common.status, options: ["waiting", "approved", "partially_delivered", "delivered", "rejected", "cancelled"].map((s) => ({ value: s, label: statusLabel(t, s) })) }]}
          toolbar={rights.buy && <Button size="sm" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> {t.supply.newPo}</Button>}
          emptyTitle={t.common.noResults} />
      )}
      {adding && <PoModal onClose={() => setAdding(false)} onSaved={async (text) => { setAdding(false); setMsg({ tone: "success", text }); await reload(); }} />}
      {open && <PoDetailModal po={open} canBuy={rights.buy} onClose={() => setOpen(null)}
        onChanged={async (text) => { setMsg({ tone: "success", text }); await reload(); }} />}
    </div>
  );
}

function PoModal({ request, onClose, onSaved }: { request?: PurchaseRequest; onClose: () => void; onSaved: (msg: string) => void }) {
  const { t } = useI18n();
  const auth = useAuth();
  const { money, settings } = useCompany();
  const lists = useLoad(async () => {
    const [items, suppliers, projects] = await Promise.all([loadItems(), loadSuppliers(), loadProjects()]);
    return { items, suppliers: suppliers.filter((s) => s.is_active), projects };
  });
  const [supplier, setSupplier] = useState("");
  const [project, setProject] = useState(request?.project_id ?? "");
  const [expected, setExpected] = useState(request?.needed_by ?? "");
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<Line[]>(
    request?.lines.map((l) => ({ item_id: l.inventory_item_id, quantity: String(l.quantity), unit_price: "" })) ?? [{ item_id: "", quantity: "", unit_price: "" }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const total = lines.reduce((s, l) => s + Number(l.quantity || 0) * Number(l.unit_price || 0), 0);
  const above = total > settings.expenseLimit && !auth.hasRole("owner");

  // Prices start at each item's average cost once the item list is in.
  const items = lists.data?.items;
  useEffect(() => {
    if (!items) return;
    setLines((ls) => ls.map((l) => (l.item_id && !l.unit_price ? { ...l, unit_price: String(items.find((i) => i.id === l.item_id)?.unit_cost ?? 0) } : l)));
  }, [items]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { data: id, error: err } = await supabase.rpc("create_purchase_order", {
      p_supplier: supplier, p_project: project || null, p_request: request?.id ?? null, p_expected: expected || null, p_notes: notes,
      p_items: lines.map((l) => ({ item_id: l.item_id, quantity: Number(l.quantity), unit_price: Number(l.unit_price) })),
    });
    setBusy(false);
    if (err) { setError(err.message); return; }
    const st = await supabase.from("purchase_orders").select("status, po_number").eq("id", id as string).maybeSingle();
    const po = st.data as { status: string; po_number: string } | null;
    onSaved(fmt(po?.status === "waiting" ? t.supply.poWaiting : t.supply.poApproved, { po: po?.po_number ?? "" }));
  }

  return (
    <Modal open wide onClose={onClose} title={request ? fmt(t.supply.poFromRequest, { no: request.request_no }) : t.supply.newPo}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="po-form" loading={busy}>{t.supply.createPo}</Button></>}>
      <form id="po-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {error && <div className="sm:col-span-2"><Alert tone="error">{error}</Alert></div>}
        <Field label={t.supply.supplier} htmlFor="po-supplier">
          <Select id="po-supplier" required value={supplier} onChange={(e) => setSupplier(e.target.value)}>
            <option value="">{t.supply.chooseSupplier}</option>
            {lists.data?.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}{s.materials ? ` · ${s.materials}` : ""}</option>)}
          </Select>
        </Field>
        <Field label={t.common.project} htmlFor="po-project">
          <Select id="po-project" value={project} onChange={(e) => setProject(e.target.value)}>
            <option value="">{t.supply.warehouse}</option>
            {lists.data?.projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
          </Select>
        </Field>
        <Field label={`${t.supply.expected} (${t.common.optional})`} htmlFor="po-expected">
          <Input id="po-expected" type="date" min={notPast()} value={expected} onChange={(e) => setExpected(e.target.value)} />
        </Field>
        <Field label={`${t.common.notes} (${t.common.optional})`} htmlFor="po-notes">
          <Input id="po-notes" maxLength={200} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        <div className="sm:col-span-2">
          <p className="mb-1.5 text-sm font-semibold text-neutral-700">{t.supply.itemsQtyPrice}</p>
          <LineEditor lines={lines} setLines={setLines} items={lists.data?.items ?? []} withPrice />
        </div>
        <div className="flex items-center justify-between rounded-xl bg-neutral-50 px-4 py-3 sm:col-span-2">
          <span className="text-sm font-semibold text-neutral-700">{t.common.total}</span>
          <span className="font-display text-lg font-bold tabular-nums">{money(total)}</span>
        </div>
        {above && <div className="sm:col-span-2"><Alert tone="warning">{fmt(t.supply.poAboveLimit, { amount: money(settings.expenseLimit) })}</Alert></div>}
      </form>
    </Modal>
  );
}

function PoDetailModal({ po, canBuy, onClose, onChanged }: { po: PurchaseOrder; canBuy: boolean; onClose: () => void; onChanged: (msg: string) => void }) {
  const { t } = useI18n();
  const { money } = useCompany();
  const [receiving, setReceiving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canReceive = canBuy && TO_DELIVER.includes(po.status);
  const canCancel = canBuy && ["waiting", "approved", "ordered"].includes(po.status);

  async function cancel() {
    if (!window.confirm(t.supply.cancelPoConfirm)) return;
    const { error: err } = await supabase.rpc("cancel_purchase_order", { p_po: po.id });
    if (err) setError(err.message); else { onChanged(t.supply.poCancelled); onClose(); }
  }

  return (
    <Modal open wide onClose={onClose} title={`${t.supply.poNumber} ${po.po_number}`}
      footer={<>
        {canCancel && <Button variant="secondary" onClick={() => void cancel()}><Ban className="h-4 w-4" /> {t.supply.cancelPo}</Button>}
        {canReceive && <Button onClick={() => setReceiving(true)}><PackageCheck className="h-4 w-4" /> {t.supply.receive}</Button>}
        <Button variant="secondary" onClick={onClose}>{t.app.close}</Button>
      </>}>
      <div className="space-y-4">
        {error && <Alert tone="error">{error}</Alert>}
        {po.status === "waiting" && <Alert tone="warning">{t.supply.poWaitingHint}</Alert>}
        <InfoGrid items={[
          { label: t.supply.supplier, value: po.supplier },
          { label: t.common.project, value: projectLabel(po.project) ?? t.supply.warehouse },
          { label: t.common.status, value: <StatusBadge value={po.status} /> },
          { label: t.supply.expected, value: formatDate(po.expected_at) },
          { label: t.common.total, value: money(po.total_amount) },
          { label: t.supply.received, value: money(po.received_value) },
          ...(po.notes ? [{ label: t.common.notes, value: po.notes }] : []),
        ]} />
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b text-left text-xs uppercase text-neutral-500">
              <th className="py-2 pr-2">{t.supply.item}</th><th className="py-2 pr-2 text-right">{t.supply.ordered}</th>
              <th className="py-2 pr-2 text-right">{t.supply.received}</th><th className="py-2 pr-2 text-right">{t.supply.unitPrice}</th><th className="py-2 text-right">{t.common.total}</th>
            </tr></thead>
            <tbody>
              {po.lines.map((l) => (
                <tr key={l.id} className="border-b border-neutral-100">
                  <td className="py-2 pr-2">{l.item?.name} <span className="text-neutral-400">({unitLabel(t, l.item?.unit ?? "")})</span></td>
                  <td className="py-2 pr-2 text-right tabular-nums">{l.quantity}</td>
                  <td className="py-2 pr-2 text-right tabular-nums">{l.qty_received}</td>
                  <td className="py-2 pr-2 text-right tabular-nums">{money(l.unit_price)}</td>
                  <td className="py-2 text-right tabular-nums">{money(l.line_total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {receiving && <ReceiveModal po={po} onClose={() => setReceiving(false)} onSaved={() => { setReceiving(false); onChanged(t.supply.received_ok); onClose(); }} />}
    </Modal>
  );
}

function ReceiveModal({ po, onClose, onSaved }: { po: PurchaseOrder; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n();
  const open = po.lines.filter((l) => l.quantity > l.qty_received);
  const [qty, setQty] = useState<Record<string, string>>(Object.fromEntries(open.map((l) => [l.id, String(l.quantity - l.qty_received)])));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { error: err } = await supabase.rpc("receive_purchase_order", {
      p_po: po.id, p_note: note, p_lines: open.map((l) => ({ po_item_id: l.id, quantity: Number(qty[l.id] || 0) })),
    });
    setBusy(false);
    if (err) setError(err.message); else onSaved();
  }

  return (
    <Modal open onClose={onClose} title={fmt(t.supply.receiveTitle, { po: po.po_number })}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="rcv-form" loading={busy}>{t.supply.confirmReceived}</Button></>}>
      <form id="rcv-form" onSubmit={submit} className="space-y-3">
        {error && <Alert tone="error">{error}</Alert>}
        <p className="text-sm text-neutral-600">{t.supply.receiveHint}</p>
        {open.map((l) => (
          <Field key={l.id} htmlFor={`rcv-${l.id}`} label={`${l.item?.name ?? ""} · ${fmt(t.supply.remaining, { n: l.quantity - l.qty_received, unit: unitLabel(t, l.item?.unit ?? "") })}`}>
            <Input id={`rcv-${l.id}`} type="number" min="0" max={l.quantity - l.qty_received} step="any" inputMode="decimal"
              value={qty[l.id] ?? ""} onChange={(e) => setQty((x) => ({ ...x, [l.id]: e.target.value }))} />
          </Field>
        ))}
        <Field label={`${t.supply.deliveryNote} (${t.common.optional})`} htmlFor="rcv-note"><Input id="rcv-note" maxLength={160} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- suppliers

export function SuppliersPage() {
  const { t } = useI18n();
  const rights = useRights();
  const [editing, setEditing] = useState<Supplier | "new" | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const { data, error, loading, reload } = useLoad(loadSuppliers);

  return (
    <div>
      <PageHeader title={t.nav.suppliers} subtitle={t.supply.suppliersSubtitle} actions={<LiveBadge />} />
      <SupplyTabs portal="procurement" />
      {msg && <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      {error && <div className="mb-4"><Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert></div>}
      {loading && !data ? <Spinner /> : (
        <DataTable rows={data ?? []} rowKey={(r) => r.id} exportName="suppliers" onRowClick={rights.buy ? (r) => setEditing(r) : undefined}
          columns={[
            { key: "name", label: t.common.name, primary: true },
            { key: "phone", label: t.common.phone },
            { key: "materials", label: t.supply.materials },
            { key: "payment_terms", label: t.supply.paymentTerms, hideOnMobile: true },
            { key: "contact_name", label: t.supply.contact, hideOnMobile: true },
            { key: "is_active", label: t.common.status, value: (r) => (r.is_active ? statusLabel(t, "active") : statusLabel(t, "inactive")),
              render: (r) => <StatusBadge value={r.is_active ? "active" : "inactive"} /> },
            ...(rights.buy ? [{ key: "edit", label: t.common.actions, value: () => "", render: (r: Supplier) => (
              <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setEditing(r); }} aria-label={t.common.edit}><Pencil className="h-4 w-4" /></Button>
            ) }] : []),
          ]}
          toolbar={rights.buy && <Button size="sm" onClick={() => setEditing("new")}><Plus className="h-4 w-4" /> {t.supply.addSupplier}</Button>}
          emptyTitle={t.common.noResults} />
      )}
      {editing && <SupplierModal supplier={editing === "new" ? null : editing} onClose={() => setEditing(null)}
        onSaved={async () => { setEditing(null); setMsg({ tone: "success", text: t.supply.supplierSaved }); await reload(); }} />}
    </div>
  );
}

function SupplierModal({ supplier, onClose, onSaved }: { supplier: Supplier | null; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n();
  const [f, setF] = useState({
    name: supplier?.name ?? "", phone: supplier?.phone ?? "", contact_name: supplier?.contact_name ?? "", email: supplier?.email ?? "",
    materials: supplier?.materials ?? "", payment_terms: supplier?.payment_terms ?? "", notes: supplier?.notes ?? "", is_active: supplier?.is_active ?? true,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const row = { ...f, name: f.name.trim(), phone: f.phone.trim() || null, contact_name: f.contact_name.trim() || null, email: f.email.trim() || null,
      materials: f.materials.trim() || null, payment_terms: f.payment_terms.trim() || null, notes: f.notes.trim() || null };
    const res = supplier ? await supabase.from("suppliers").update(row).eq("id", supplier.id).select("id") : await supabase.from("suppliers").insert(row).select("id");
    setBusy(false);
    if (res.error) setError(res.error.message);
    else if (!res.data?.length) setError(t.supply.notAllowed);
    else onSaved();
  }

  return (
    <Modal open onClose={onClose} title={supplier ? t.supply.editSupplier : t.supply.addSupplier}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="sup-form" loading={busy}>{t.app.save}</Button></>}>
      <form id="sup-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {error && <div className="sm:col-span-2"><Alert tone="error">{error}</Alert></div>}
        <div className="sm:col-span-2"><Field label={t.common.name} htmlFor="sup-name"><Input id="sup-name" required maxLength={120} value={f.name} onChange={set("name")} /></Field></div>
        <Field label={t.common.phone} htmlFor="sup-phone"><Input id="sup-phone" type="tel" maxLength={40} value={f.phone} onChange={set("phone")} /></Field>
        <Field label={`${t.supply.contact} (${t.common.optional})`} htmlFor="sup-contact"><Input id="sup-contact" maxLength={80} value={f.contact_name} onChange={set("contact_name")} /></Field>
        <div className="sm:col-span-2"><Field label={t.supply.materials} htmlFor="sup-materials" hint={t.supply.materialsHint}><Input id="sup-materials" maxLength={200} value={f.materials} onChange={set("materials")} /></Field></div>
        <Field label={t.supply.paymentTerms} htmlFor="sup-terms"><Input id="sup-terms" maxLength={80} placeholder={t.supply.termsPlaceholder} value={f.payment_terms} onChange={set("payment_terms")} /></Field>
        <Field label={`${t.common.email} (${t.common.optional})`} htmlFor="sup-email"><Input id="sup-email" type="email" maxLength={120} value={f.email} onChange={set("email")} /></Field>
        <div className="sm:col-span-2"><Field label={`${t.common.notes} (${t.common.optional})`} htmlFor="sup-notes"><Textarea id="sup-notes" maxLength={500} value={f.notes} onChange={set("notes")} /></Field></div>
        <div className="flex items-center gap-3 sm:col-span-2">
          <Toggle id="sup-active" checked={f.is_active} onChange={(v) => setF((x) => ({ ...x, is_active: v }))} label={t.supply.activeSupplier} />
          <label htmlFor="sup-active" className="text-sm text-neutral-700">{t.supply.activeSupplier}</label>
        </div>
      </form>
    </Modal>
  );
}
