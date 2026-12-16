// Pieces shared by the Procurement and Inventory portals: sub-navigation, item lines, purchase request form.
import { useState, type FormEvent } from "react";
import { NavLink } from "react-router-dom";
import { Plus, Trash2 } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useI18n } from "@/i18n";
import { cn, notPast } from "@/lib/format";
import { Alert, Button, Field, Input } from "@/components/ui";
import { Modal, Select, Textarea } from "@/components/blocks";
import { useLoad } from "@/owner/useQuery";
import { loadItems, loadProjects, type Item } from "./supply";

type Dict = ReturnType<typeof useI18n>["t"];
export const unitLabel = (t: Dict, unit: string) => (t.supply.units as Record<string, string>)[unit] ?? unit;

/** Tabs across the top of every portal page (also the way around on a phone). */
export function SupplyTabs({ portal }: { portal: "procurement" | "inventory" }) {
  const { t } = useI18n();
  const tabs = portal === "procurement"
    ? [
      { to: "/procurement", label: t.nav.dashboard, end: true },
      { to: "/procurement/requests", label: t.nav.purchaseRequests },
      { to: "/procurement/orders", label: t.nav.purchaseOrders },
      { to: "/procurement/suppliers", label: t.nav.suppliers },
    ]
    : [
      { to: "/inventory", label: t.nav.dashboard, end: true },
      { to: "/inventory/items", label: t.nav.items },
      { to: "/inventory/movements", label: t.nav.stockMovements },
      { to: "/inventory/projects", label: t.nav.projectMaterials },
    ];
  return (
    <div className="-mx-4 mb-5 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <nav className="inline-flex min-w-full gap-1 border-b border-neutral-200" aria-label={portal === "procurement" ? t.nav.procurement : t.nav.inventory}>
        {tabs.map((tab) => (
          <NavLink key={tab.to} to={tab.to} end={tab.end}
            className={({ isActive }) => cn("-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-semibold transition-colors",
              isActive ? "border-gold text-primary" : "border-transparent text-neutral-500 hover:border-neutral-300 hover:text-neutral-800")}>
            {tab.label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

export type Line = { item_id: string; quantity: string; unit_price?: string };

/** Editable list of item + quantity (+ unit price) rows. */
export function LineEditor({ lines, setLines, items, withPrice }: {
  lines: Line[]; setLines: (l: Line[]) => void; items: Item[]; withPrice?: boolean;
}) {
  const { t } = useI18n();
  const set = (i: number, patch: Partial<Line>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  return (
    <div className="space-y-2">
      {lines.map((l, i) => {
        const item = items.find((x) => x.id === l.item_id);
        return (
          <div key={i} className="grid grid-cols-12 items-end gap-2 rounded-xl border border-neutral-100 p-2 sm:border-0 sm:p-0">
            <div className={withPrice ? "col-span-12 sm:col-span-6" : "col-span-12 sm:col-span-8"}>
              <label className="sr-only" htmlFor={`line-item-${i}`}>{t.supply.item}</label>
              <Select id={`line-item-${i}`} required value={l.item_id} onChange={(e) => {
                const it = items.find((x) => x.id === e.target.value);
                set(i, { item_id: e.target.value, ...(withPrice && !l.unit_price && it ? { unit_price: String(it.unit_cost) } : {}) });
              }}>
                <option value="">{t.supply.chooseItem}</option>
                {items.map((x) => <option key={x.id} value={x.id}>{x.name} ({unitLabel(t, x.unit)})</option>)}
              </Select>
            </div>
            <div className={withPrice ? "col-span-5 sm:col-span-2" : "col-span-9 sm:col-span-3"}>
              <label className="sr-only" htmlFor={`line-qty-${i}`}>{t.common.quantity}</label>
              <Input id={`line-qty-${i}`} type="number" min="0.001" step="any" inputMode="decimal" required placeholder={item ? unitLabel(t, item.unit) : t.common.quantity}
                value={l.quantity} onChange={(e) => set(i, { quantity: e.target.value })} />
            </div>
            {withPrice && (
              <div className="col-span-5 sm:col-span-3">
                <label className="sr-only" htmlFor={`line-price-${i}`}>{t.supply.unitPrice}</label>
                <Input id={`line-price-${i}`} type="number" min="0" step="0.01" inputMode="decimal" required placeholder={t.supply.unitPrice}
                  value={l.unit_price ?? ""} onChange={(e) => set(i, { unit_price: e.target.value })} />
              </div>
            )}
            <div className="col-span-2 sm:col-span-1">
              <Button type="button" variant="ghost" size="sm" disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label={t.common.delete}>
                <Trash2 className="h-4 w-4 text-red-600" />
              </Button>
            </div>
          </div>
        );
      })}
      <Button type="button" variant="secondary" size="sm" onClick={() => setLines([...lines, { item_id: "", quantity: "", unit_price: withPrice ? "" : undefined }])}>
        <Plus className="h-4 w-4" /> {t.supply.addLine}
      </Button>
    </div>
  );
}

/** New purchase request (procurement, general manager, storekeeper, owner). */
export function RequestModal({ initial, onClose, onSaved }: { initial?: Line[]; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n();
  const lists = useLoad(async () => ({ items: await loadItems(), projects: await loadProjects() }));
  const [project, setProject] = useState("");
  const [neededBy, setNeededBy] = useState("");
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<Line[]>(initial ?? [{ item_id: "", quantity: "" }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { error: err } = await supabase.rpc("create_purchase_request", {
      p_project: project || null, p_needed_by: neededBy || null, p_notes: notes,
      p_items: lines.map((l) => ({ item_id: l.item_id, quantity: Number(l.quantity) })),
    });
    setBusy(false);
    if (err) setError(err.message); else onSaved();
  }

  return (
    <Modal open wide onClose={onClose} title={t.supply.newRequest}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="req-form" loading={busy}>{t.supply.sendRequest}</Button></>}>
      <form id="req-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {error && <div className="sm:col-span-2"><Alert tone="error">{error}</Alert></div>}
        <Field label={t.common.project} htmlFor="req-project">
          <Select id="req-project" value={project} onChange={(e) => setProject(e.target.value)}>
            <option value="">{t.supply.warehouse}</option>
            {lists.data?.projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
          </Select>
        </Field>
        <Field label={`${t.supply.neededBy} (${t.common.optional})`} htmlFor="req-needed">
          <Input id="req-needed" type="date" min={notPast()} value={neededBy} onChange={(e) => setNeededBy(e.target.value)} />
        </Field>
        <div className="sm:col-span-2">
          <p className="mb-1.5 text-sm font-semibold text-neutral-700">{t.supply.items}</p>
          <LineEditor lines={lines} setLines={setLines} items={lists.data?.items ?? []} />
        </div>
        <div className="sm:col-span-2">
          <Field label={`${t.common.notes} (${t.common.optional})`} htmlFor="req-notes">
            <Textarea id="req-notes" maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </div>
      </form>
    </Modal>
  );
}
