// Inventory portal (/inventory): dashboard with low-stock alerts, items, stock movements, materials per project.
// Built to work on a phone at the warehouse. Procurement, the general manager and Finance read it only.
import { useMemo, useState, type FormEvent } from "react";
import { AlertTriangle, ArrowDownLeft, ArrowLeftRight, ArrowUpRight, Boxes, ClipboardPlus, Pencil, Plus, SlidersHorizontal, Wallet } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/auth/AuthProvider";
import { fmt, useI18n } from "@/i18n";
import { useCompany } from "@/features/settings/CompanySettings";
import { Alert, Badge, Button, Field, Input, PageHeader, Spinner } from "@/components/ui";
import { LiveBadge, Modal, Section, Select, StatCard, StatusBadge, statusLabel } from "@/components/blocks";
import { DataTable, type Column } from "@/components/DataTable";
import { useLoad } from "@/owner/useQuery";
import {
  UNITS, addCategory, isLow, loadCategories, loadItems, loadMovements, loadProjects, materialsByProject, projectLabel, supplyRights,
  type Item, type Movement, type ProjectMaterials,
} from "./supply";
import { RequestModal, SupplyTabs, unitLabel, type Line } from "./supplyUi";

type Msg = { tone: "success" | "error"; text: string } | null;

function useMovementColumns(): Column<Movement>[] {
  const { t, locale } = useI18n();
  const kind = (m: Movement) => (m.direction === "adjust" ? (m.quantity < 0 ? t.supply.adjustDown : t.supply.adjustUp)
    : m.direction === "in" ? (m.purchase_order_id ? t.supply.inFromPo : m.project_id ? t.supply.returnFromSite : t.supply.manualIn)
    : m.direction === "out" ? t.supply.outToSite : t.supply.transfer);
  return [
    { key: "moved_at", label: t.common.date, kind: "datetime" },
    { key: "item", label: t.supply.item, primary: true, value: (m) => m.item?.name ?? "—" },
    { key: "direction", label: t.supply.movement, value: kind },
    { key: "quantity", label: t.common.quantity, align: "right", value: (m) => m.quantity,
      render: (m) => <span className="tabular-nums">{m.quantity.toLocaleString(locale)} {unitLabel(t, m.item?.unit ?? "")}</span> },
    { key: "project", label: t.common.project, value: (m) => (m.direction === "transfer"
      ? `${projectLabel(m.from) ?? "—"} → ${projectLabel(m.project) ?? "—"}` : projectLabel(m.project) ?? "") },
    { key: "value", label: t.supply.value, kind: "money", hideOnMobile: true },
    { key: "note", label: t.supply.reason, hideOnMobile: true },
    { key: "recorder", label: t.supply.recordedBy, hideOnMobile: true },
    { key: "status", label: t.common.status, value: (m) => (m.status === "applied" ? "" : statusLabel(t, m.status)),
      render: (m) => (m.status === "applied" ? <span className="text-neutral-400">—</span> : <StatusBadge value={m.status} />) },
  ];
}

// ---------------------------------------------------------------- dashboard

export function InventoryDashboard() {
  const { t } = useI18n();
  const { money } = useCompany();
  const rights = supplyRights(useAuth());
  const [requesting, setRequesting] = useState<Line[] | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const { data, error } = useLoad(async () => {
    const [items, moves] = await Promise.all([loadItems(), loadMovements({ limit: 12 })]);
    return { items, moves };
  });
  const columns = useMovementColumns();
  const stats = useMemo(() => {
    if (!data) return null;
    const week = new Date(Date.now() - 7 * 86400000).toISOString();
    return {
      value: data.items.reduce((s, i) => s + i.qty_on_hand * i.unit_cost, 0),
      low: data.items.filter(isLow),
      week: data.moves.filter((m) => m.moved_at >= week).length,
    };
  }, [data]);

  return (
    <div>
      <PageHeader title={t.supply.inventoryTitle} subtitle={t.supply.inventorySubtitle} actions={<LiveBadge />} />
      <SupplyTabs portal="inventory" />
      {msg && <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      {error && <Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert>}
      {!stats || !data ? (!error && <Spinner />) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard label={t.supply.itemsCount} value={data.items.length} icon={<Boxes className="h-4 w-4" />} />
            <StatCard label={t.supply.stockValue} value={money(stats.value)} icon={<Wallet className="h-4 w-4" />} tone="blue" />
            <StatCard label={t.supply.lowStock} value={stats.low.length} icon={<AlertTriangle className="h-4 w-4" />} tone={stats.low.length ? "red" : "green"} />
            <StatCard label={t.supply.movesThisWeek} value={stats.week} icon={<ArrowLeftRight className="h-4 w-4" />} tone="amber" />
          </div>
          <Section title={t.supply.lowStockAlerts} flush>
            <ul className="divide-y divide-neutral-100">
              {stats.low.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="font-medium text-neutral-900">{i.name}</p>
                    <p className="text-neutral-500">{fmt(t.supply.lowLine, { qty: i.qty_on_hand, min: i.reorder_level ?? 0, unit: unitLabel(t, i.unit) })}</p>
                  </div>
                  {rights.request && (
                    <Button size="sm" variant="secondary" onClick={() => setRequesting([{ item_id: i.id, quantity: String(Math.max(1, (i.reorder_level ?? 0) * 2 - i.qty_on_hand)) }])}>
                      <ClipboardPlus className="h-4 w-4" /> {t.supply.requestMore}
                    </Button>
                  )}
                </li>
              ))}
              {stats.low.length === 0 && <li className="px-4 py-6 text-center text-sm text-neutral-500">{t.supply.noLowStock}</li>}
            </ul>
          </Section>
          <Section title={t.supply.recentMovements} flush>
            <div className="p-3"><DataTable rows={data.moves} rowKey={(m) => m.id} columns={columns} searchable={false} pageSize={12} compact emptyTitle={t.common.noResults} /></div>
          </Section>
        </div>
      )}
      {requesting && <RequestModal initial={requesting} onClose={() => setRequesting(null)}
        onSaved={() => { setRequesting(null); setMsg({ tone: "success", text: t.supply.requestSent }); }} />}
    </div>
  );
}

// ---------------------------------------------------------------- items

export function ItemsPage() {
  const { t, locale } = useI18n();
  const { money } = useCompany();
  const rights = supplyRights(useAuth());
  const [editing, setEditing] = useState<Item | "new" | null>(null);
  const [requesting, setRequesting] = useState<Line[] | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const { data, error, loading, reload } = useLoad(loadItems);

  return (
    <div>
      <PageHeader title={t.nav.items} subtitle={t.supply.itemsSubtitle} actions={<LiveBadge />} />
      <SupplyTabs portal="inventory" />
      {msg && <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      {error && <div className="mb-4"><Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert></div>}
      {loading && !data ? <Spinner /> : (
        <DataTable rows={data ?? []} rowKey={(r) => r.id} exportName="inventory-items" onRowClick={rights.stock ? (r) => setEditing(r) : undefined}
          columns={[
            { key: "name", label: t.supply.item, primary: true, render: (r) => (
              <span className="inline-flex flex-wrap items-center gap-1.5">{r.name}{isLow(r) && <Badge tone="red">{t.supply.low}</Badge>}</span>
            ) },
            { key: "sku", label: t.supply.sku, hideOnMobile: true },
            { key: "category", label: t.common.category, hideOnMobile: true },
            { key: "qty_on_hand", label: t.supply.onHand, align: "right",
              render: (r) => <span className="tabular-nums">{r.qty_on_hand.toLocaleString(locale)} {unitLabel(t, r.unit)}</span> },
            { key: "reorder_level", label: t.supply.minLevel, kind: "number", align: "right" },
            { key: "unit_cost", label: t.supply.avgCost, kind: "money", align: "right" },
            { key: "value", label: t.supply.value, align: "right", value: (r) => r.qty_on_hand * r.unit_cost, render: (r) => money(r.qty_on_hand * r.unit_cost), hideOnMobile: true },
            { key: "actions", label: t.common.actions, value: () => "", render: (r) => (
              <div className="flex gap-1" onClick={(e) => e.stopPropagation()}>
                {rights.request && isLow(r) && <Button size="sm" variant="secondary" onClick={() => setRequesting([{ item_id: r.id, quantity: String(Math.max(1, (r.reorder_level ?? 0) * 2 - r.qty_on_hand)) }])}>
                  <ClipboardPlus className="h-4 w-4" /> {t.supply.requestMore}
                </Button>}
                {rights.stock && <Button size="sm" variant="ghost" onClick={() => setEditing(r)} aria-label={t.common.edit}><Pencil className="h-4 w-4" /></Button>}
              </div>
            ) },
          ]}
          filters={[
            { key: "low", label: t.supply.lowStock, options: [{ value: "low", label: t.supply.lowOnly }], match: (r, v) => v !== "low" || isLow(r) },
            { key: "category", label: t.common.category, options: [...new Set((data ?? []).map((r) => r.category).filter(Boolean) as string[])].sort().map((c) => ({ value: c, label: c })) },
          ]}
          toolbar={rights.stock && <Button size="sm" onClick={() => setEditing("new")}><Plus className="h-4 w-4" /> {t.supply.addItem}</Button>}
          emptyTitle={t.common.noResults} />
      )}
      {editing && <ItemModal item={editing === "new" ? null : editing} onClose={() => setEditing(null)}
        onSaved={async () => { setEditing(null); setMsg({ tone: "success", text: t.supply.itemSaved }); await reload(); }} />}
      {requesting && <RequestModal initial={requesting} onClose={() => setRequesting(null)}
        onSaved={() => { setRequesting(null); setMsg({ tone: "success", text: t.supply.requestSent }); }} />}
    </div>
  );
}

const NEW_CATEGORY = "__new__";

function ItemModal({ item, onClose, onSaved }: { item: Item | null; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n();
  const cats = useLoad(async () => loadCategories(await loadItems()));
  const [newCat, setNewCat] = useState("");
  const [f, setF] = useState({
    name: item?.name ?? "", sku: item?.sku ?? "", category: item?.category ?? "", unit: item?.unit ?? "bag", location: item?.location ?? "",
    reorder_level: item?.reorder_level == null ? "" : String(item.reorder_level), unit_cost: item ? String(item.unit_cost) : "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const category = f.category === NEW_CATEGORY ? newCat.trim() : f.category.trim();
    if (f.category === NEW_CATEGORY && !category) { setBusy(false); setError(t.supply.categoryRequired); return; }
    if (f.category === NEW_CATEGORY) {
      try { await addCategory(category); } catch (err) { setBusy(false); setError((err as Error).message); return; }
    }
    const row: Record<string, unknown> = {
      name: f.name.trim(), category: category || null, unit: f.unit, location: f.location.trim() || null,
      reorder_level: f.reorder_level === "" ? null : Number(f.reorder_level),
    };
    if (f.sku.trim()) row.sku = f.sku.trim();
    if (!item) row.unit_cost = Number(f.unit_cost || 0); // average cost then follows deliveries
    const res = item ? await supabase.from("inventory_items").update(row).eq("id", item.id).select("id") : await supabase.from("inventory_items").insert(row).select("id");
    setBusy(false);
    if (res.error) setError(res.error.message);
    else if (!res.data?.length) setError(t.supply.notAllowed);
    else onSaved();
  }

  return (
    <Modal open onClose={onClose} title={item ? t.supply.editItem : t.supply.addItem}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="item-form" loading={busy}>{t.app.save}</Button></>}>
      <form id="item-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {error && <div className="sm:col-span-2"><Alert tone="error">{error}</Alert></div>}
        <div className="sm:col-span-2"><Field label={t.common.name} htmlFor="it-name"><Input id="it-name" required maxLength={120} value={f.name} onChange={set("name")} /></Field></div>
        <Field label={t.common.unit} htmlFor="it-unit">
          <Select id="it-unit" value={f.unit} onChange={set("unit")}>
            {[...new Set([...UNITS, f.unit])].map((u) => <option key={u} value={u}>{unitLabel(t, u)}</option>)}
          </Select>
        </Field>
        <Field label={t.supply.minLevel} htmlFor="it-min" hint={t.supply.minLevelHint}><Input id="it-min" type="number" min="0" step="any" inputMode="decimal" value={f.reorder_level} onChange={set("reorder_level")} /></Field>
        <Field label={`${t.common.category} (${t.common.optional})`} htmlFor="it-cat">
          <Select id="it-cat" value={f.category} onChange={set("category")}>
            <option value="">{t.supply.noCategory}</option>
            {[...new Set([...(cats.data ?? []), ...(f.category && f.category !== NEW_CATEGORY ? [f.category] : [])])].map((c) => <option key={c} value={c}>{c}</option>)}
            <option value={NEW_CATEGORY}>{t.supply.newCategory}</option>
          </Select>
        </Field>
        {f.category === NEW_CATEGORY && (
          <Field label={t.supply.newCategoryName} htmlFor="it-newcat">
            <Input id="it-newcat" autoFocus required maxLength={60} placeholder={t.supply.categoryPlaceholder} value={newCat} onChange={(e) => setNewCat(e.target.value)} />
          </Field>
        )}
        <Field label={`${t.common.location} (${t.common.optional})`} htmlFor="it-loc"><Input id="it-loc" maxLength={60} value={f.location} onChange={set("location")} /></Field>
        <Field label={`${t.supply.sku} (${t.common.optional})`} htmlFor="it-sku" hint={item ? undefined : t.supply.skuHint}><Input id="it-sku" maxLength={40} value={f.sku} onChange={set("sku")} /></Field>
        {!item && <Field label={t.supply.startCost} htmlFor="it-cost" hint={t.supply.startCostHint}><Input id="it-cost" type="number" min="0" step="0.01" inputMode="decimal" value={f.unit_cost} onChange={set("unit_cost")} /></Field>}
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- movements

type Kind = "out" | "in" | "transfer" | "adjust";

export function MovementsPage() {
  const { t } = useI18n();
  const rights = supplyRights(useAuth());
  const [recording, setRecording] = useState<Kind | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const { data, error, loading, reload } = useLoad(() => loadMovements());
  const columns = useMovementColumns();

  return (
    <div>
      <PageHeader title={t.nav.stockMovements} subtitle={t.supply.movementsSubtitle} actions={<LiveBadge />} />
      <SupplyTabs portal="inventory" />
      {rights.stock && (
        <div className="mb-4 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
          <Button onClick={() => setRecording("out")}><ArrowUpRight className="h-4 w-4" /> {t.supply.outToSite}</Button>
          <Button variant="secondary" onClick={() => setRecording("in")}><ArrowDownLeft className="h-4 w-4" /> {t.supply.stockIn}</Button>
          <Button variant="secondary" onClick={() => setRecording("transfer")}><ArrowLeftRight className="h-4 w-4" /> {t.supply.transfer}</Button>
          <Button variant="secondary" onClick={() => setRecording("adjust")}><SlidersHorizontal className="h-4 w-4" /> {t.supply.adjustment}</Button>
        </div>
      )}
      {msg && <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      {error && <div className="mb-4"><Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert></div>}
      {loading && !data ? <Spinner /> : (
        <DataTable rows={data ?? []} rowKey={(m) => m.id} exportName="stock-movements" columns={columns}
          filters={[
            { key: "direction", label: t.supply.movement, options: (["in", "out", "transfer", "adjust"] as const).map((d) => ({ value: d, label: statusLabel(t, d) })) },
            { key: "status", label: t.common.status, options: ["pending", "rejected"].map((s) => ({ value: s, label: statusLabel(t, s) })) },
          ]}
          emptyTitle={t.common.noResults} />
      )}
      {recording && <MovementModal kind={recording} onClose={() => setRecording(null)}
        onSaved={async (text) => { setRecording(null); setMsg({ tone: "success", text }); await reload(); }} />}
    </div>
  );
}

function MovementModal({ kind, onClose, onSaved }: { kind: Kind; onClose: () => void; onSaved: (msg: string) => void }) {
  const { t } = useI18n();
  const auth = useAuth();
  const { money, settings } = useCompany();
  const lists = useLoad(async () => ({ items: await loadItems(), projects: await loadProjects() }));
  const [f, setF] = useState({ item: "", qty: "", project: "", from: "", note: "", sign: "-1" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const item = lists.data?.items.find((i) => i.id === f.item);
  const value = item ? Number(f.qty || 0) * item.unit_cost : 0;
  const needsApproval = kind === "adjust" && !auth.hasRole("owner") && value > settings.stockAdjustLimit;
  const removing = kind === "out" || (kind === "adjust" && f.sign === "-1");
  const onHand = item?.qty_on_hand ?? 0;
  const tooMuch = !!item && removing && Number(f.qty) > onHand;
  const stockMsg = (qty: number, unit: string) => fmt(t.supply.notEnoughStock, { qty: qty.toLocaleString(), unit: unitLabel(t, unit) });
  const title = { out: t.supply.outToSite, in: t.supply.stockIn, transfer: t.supply.transfer, adjust: t.supply.adjustment }[kind];

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    if (tooMuch && item) { setBusy(false); setError(stockMsg(item.qty_on_hand, item.unit)); return; } // never reaches the database
    const qty = Number(f.qty) * (kind === "adjust" ? Number(f.sign) : 1);
    const { data: id, error: err } = await supabase.rpc("record_stock_movement", {
      p_item: f.item, p_direction: kind, p_quantity: qty, p_project: f.project || null,
      p_from_project: kind === "transfer" ? f.from || null : null, p_note: f.note,
    });
    setBusy(false);
    if (err) {
      // Friendly text instead of the raw database message.
      setError(/not enough stock|qty_on_hand|check constraint|violates/i.test(err.message) && item ? stockMsg(item.qty_on_hand, item.unit) : err.message);
      return;
    }
    const st = await supabase.from("stock_movements").select("status").eq("id", id as string).maybeSingle();
    onSaved((st.data as { status: string } | null)?.status === "pending" ? t.supply.adjustWaiting : t.supply.movementSaved);
  }

  const projectSelect = (id: string, label: string, k: "project" | "from", required: boolean, emptyLabel: string) => (
    <Field label={label} htmlFor={id}>
      <Select id={id} required={required} value={f[k]} onChange={set(k)}>
        <option value="">{emptyLabel}</option>
        {lists.data?.projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
      </Select>
    </Field>
  );

  return (
    <Modal open onClose={onClose} title={title}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="mv-form" loading={busy} disabled={tooMuch}>{t.app.save}</Button></>}>
      <form id="mv-form" onSubmit={submit} className="grid gap-4">
        {error && <Alert tone="error">{error}</Alert>}
        <p className="text-sm text-neutral-600">{{ out: t.supply.outHint, in: t.supply.inHint, transfer: t.supply.transferHint, adjust: t.supply.adjustHint }[kind]}</p>
        <Field label={t.supply.item} htmlFor="mv-item">
          <Select id="mv-item" required value={f.item} onChange={set("item")}>
            <option value="">{t.supply.chooseItem}</option>
            {lists.data?.items.map((i) => <option key={i.id} value={i.id}>{i.name} · {i.qty_on_hand} {unitLabel(t, i.unit)}</option>)}
          </Select>
        </Field>
        {kind === "adjust" && (
          <Field label={t.supply.adjustType} htmlFor="mv-sign">
            <Select id="mv-sign" value={f.sign} onChange={set("sign")}>
              <option value="-1">{t.supply.adjustDown}</option>
              <option value="1">{t.supply.adjustUp}</option>
            </Select>
          </Field>
        )}
        <Field label={item ? `${t.common.quantity} (${unitLabel(t, item.unit)})` : t.common.quantity} htmlFor="mv-qty">
          <Input id="mv-qty" type="number" min="0.001" step="any" inputMode="decimal" required value={f.qty} onChange={set("qty")} />
        </Field>
        {kind === "out" && projectSelect("mv-project", t.supply.toProject, "project", true, t.supply.chooseProject)}
        {kind === "in" && projectSelect("mv-project", t.supply.returnedFrom, "project", false, t.supply.notFromSite)}
        {kind === "transfer" && <>
          {projectSelect("mv-from", t.supply.fromProject, "from", true, t.supply.chooseProject)}
          {projectSelect("mv-project", t.supply.toProject, "project", true, t.supply.chooseProject)}
        </>}
        <Field label={kind === "in" || kind === "adjust" ? t.supply.reason : `${t.supply.reason} (${t.common.optional})`} htmlFor="mv-note">
          <Input id="mv-note" required={kind === "in" || kind === "adjust"} maxLength={160} value={f.note} onChange={set("note")}
            placeholder={kind === "adjust" ? t.supply.adjustPlaceholder : undefined} />
        </Field>
        {tooMuch && item && <Alert tone="error">{stockMsg(item.qty_on_hand, item.unit)}</Alert>}
        {item && Number(f.qty) > 0 && <p className="text-sm text-neutral-600">{fmt(t.supply.valueLine, { value: money(value) })}</p>}
        {needsApproval && <Alert tone="warning">{fmt(t.supply.adjustAboveLimit, { amount: money(settings.stockAdjustLimit) })}</Alert>}
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- per project

export function ProjectMaterialsPage() {
  const { t } = useI18n();
  const { money } = useCompany();
  const [open, setOpen] = useState<ProjectMaterials | null>(null);
  const { data, error, loading } = useLoad(async () => materialsByProject(await loadMovements()));
  const columns = useMovementColumns();
  const rows = data ?? [];

  return (
    <div>
      <PageHeader title={t.nav.projectMaterials} subtitle={t.supply.projectsSubtitle} actions={<LiveBadge />} />
      <SupplyTabs portal="inventory" />
      {error && <div className="mb-4"><Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert></div>}
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-3">
        <StatCard label={t.supply.materialsValue} value={money(rows.reduce((s, r) => s + r.value, 0))} tone="blue" />
        <StatCard label={t.supply.projectsSupplied} value={rows.length} />
      </div>
      {loading && !data ? <Spinner /> : (
        <DataTable rows={rows} rowKey={(r) => r.project_id} exportName="materials-by-project" onRowClick={setOpen}
          columns={[
            { key: "project", label: t.common.project, primary: true },
            { key: "moves", label: t.supply.movesCount, value: (r) => r.moves.length, kind: "number" },
            { key: "value", label: t.supply.materialsValue, kind: "money" },
          ]}
          emptyTitle={t.common.noResults} />
      )}
      {open && (
        <Modal open wide onClose={() => setOpen(null)} title={open.project}>
          <DataTable rows={open.moves} rowKey={(m) => m.id} columns={columns} searchable={false} exportName="project-materials" emptyTitle={t.common.noResults} />
        </Modal>
      )}
    </div>
  );
}
