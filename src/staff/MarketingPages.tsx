// Marketing portal (/marketing): leads, real estate listings and website content.
// Marketing, the general manager and the owner. Every rule is enforced again by the database (RLS and
// functions in migration 1200); the public website reads only the pub_* views.
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, NavLink, useSearchParams } from "react-router-dom";
import {
  Building2, CheckCircle2, Eye, EyeOff, Globe, ImagePlus, Inbox, MessageSquare, Pencil, Plus, Target, Trash2, UserPlus, Video, X,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/auth/AuthProvider";
import { fmt, useI18n } from "@/i18n";
import { cn, formatDate, timeAgo } from "@/lib/format";
import { useCompany } from "@/features/settings/CompanySettings";
import { Alert, Badge, Button, EmptyState, Field, Input, PageHeader, Spinner } from "@/components/ui";
import { LiveBadge, Modal, Section, Select, StatCard, StatusBadge, Tabs, Textarea, Toggle, statusLabel } from "@/components/blocks";
import { DataTable } from "@/components/DataTable";
import { BarChartCard, DonutChartCard } from "@/components/charts";
import { useLoad } from "@/owner/useQuery";
import {
  LEAD_INTERESTS, LEAD_SOURCES, LEAD_STATUSES, LISTING_STATUSES, LISTING_TYPES, PROPERTY_TYPES, countBy, loadLeads, loadListings,
  loadWebNews, loadWebPhotos, loadWebProjects, loadWebVideos, marketingRights, removeWebsitePhoto, slugify, uploadWebsitePhoto, youtubeId,
  type Lead, type Listing, type WebNews, type WebPhoto, type WebProject, type WebVideo,
} from "./marketing";

type Msg = { tone: "success" | "error"; text: string } | null;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const numOrNull = (s: string) => (s.trim() === "" ? null : Number(s));

function MsgBox({ msg }: { msg: Msg }) {
  return msg ? <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div> : null;
}

function MktTabs() {
  const { t } = useI18n();
  const tabs = [
    { to: "/marketing", label: t.nav.dashboard, end: true },
    { to: "/marketing/leads", label: t.nav.leads },
    { to: "/marketing/listings", label: t.nav.listings },
    { to: "/marketing/website", label: t.nav.website },
  ];
  return (
    <div className="-mx-4 mb-5 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <nav className="inline-flex min-w-full gap-1 border-b border-neutral-200" aria-label={t.nav.marketing}>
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

function MktPage({ title, subtitle, actions, children }: { title: string; subtitle: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <PageHeader title={title} subtitle={subtitle} actions={<div className="flex items-center gap-2"><LiveBadge />{actions}</div>} />
      <MktTabs />
      {children}
    </div>
  );
}

// ---------------------------------------------------------------- dashboard

export function MarketingDashboard() {
  const { t } = useI18n();
  const leads = useLoad(loadLeads);
  const listings = useLoad(loadListings);
  const monthStart = useMemo(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1).toISOString(); }, []);
  const rows = leads.data ?? [];
  const bySource = countBy(rows, (l) => l.source, LEAD_SOURCES).filter((x) => x.n > 0)
    .map((x) => ({ name: t.mkt.sources[x.key as keyof typeof t.mkt.sources] ?? x.key, value: x.n }));
  const byStatus = countBy(rows, (l) => l.status, LEAD_STATUSES).map((x) => ({ status: statusLabel(t, x.key), leads: x.n }));
  const thisMonth = rows.filter((l) => l.created_at >= monthStart);
  return (
    <MktPage title={t.mkt.dashTitle} subtitle={t.mkt.dashSubtitle}>
      {(leads.error || listings.error) && <Alert tone="error">{fmt(t.common.loadError, { msg: leads.error ?? listings.error ?? "" })}</Alert>}
      {leads.loading && !leads.data ? <Spinner /> : (
        <>
          <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard label={t.mkt.newLeads} value={thisMonth.length} icon={<Target className="h-4 w-4" />} tone="blue" />
            <StatCard label={t.mkt.openLeads} value={rows.filter((l) => ["new", "contacted", "visiting"].includes(l.status)).length} icon={<Inbox className="h-4 w-4" />} tone="amber" />
            <StatCard label={t.mkt.signedMonth} value={thisMonth.filter((l) => l.status === "signed").length} icon={<CheckCircle2 className="h-4 w-4" />} tone="green" />
            <StatCard label={t.mkt.availableListings} value={(listings.data ?? []).filter((p) => p.status === "available").length} icon={<Building2 className="h-4 w-4" />} />
          </div>
          <div className="grid gap-4 lg:grid-cols-3">
            <Section title={t.mkt.leadsBySource}>
              {bySource.length ? <DonutChartCard height={200} data={bySource} /> : <p className="text-sm text-neutral-500">{t.mkt.noLeads}</p>}
            </Section>
            <Section title={t.mkt.leadsByStatus} className="lg:col-span-2">
              <BarChartCard height={200} data={byStatus} x="status" series={[{ key: "leads", label: t.mkt.leadsTitle }]} />
            </Section>
          </div>
          <Section title={t.mkt.recentLeads} className="mt-4" flush actions={<Link to="/marketing/leads" className="text-sm font-semibold text-primary hover:underline">{t.common.viewAll}</Link>}>
            {!rows.length ? <p className="p-4 text-sm text-neutral-500">{t.mkt.noLeads}</p> : (
              <ul className="divide-y divide-neutral-100">
                {rows.slice(0, 6).map((l) => (
                  <li key={l.id}>
                    <Link to={`/marketing/leads?id=${l.id}`} className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-primary-soft/30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
                      <div className="min-w-0">
                        <p className="truncate font-medium text-neutral-900">{l.name}</p>
                        <p className="truncate text-xs text-neutral-500">{t.mkt.sources[l.source]} · {t.mkt.interests[l.interest]} · {timeAgo(l.created_at, t)}</p>
                      </div>
                      <StatusBadge value={l.status} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </>
      )}
    </MktPage>
  );
}

// ---------------------------------------------------------------- leads

export function LeadsPage() {
  const { t } = useI18n();
  const r = marketingRights(useAuth());
  const leads = useLoad(loadLeads);
  const listings = useLoad(loadListings);
  const [editing, setEditing] = useState<Lead | "new" | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [params, setParams] = useSearchParams();
  const focusId = params.get("id");
  // Arriving from the dashboard's latest leads: open that lead.
  useEffect(() => {
    const l = focusId ? leads.data?.find((x) => x.id === focusId) : null;
    if (l) setEditing(l);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId, leads.data]);
  const closeLead = () => { setEditing(null); if (focusId) setParams({}, { replace: true }); };
  const opt = <K extends string>(keys: readonly K[], label: (k: K) => string) => keys.map((k) => ({ value: k, label: label(k) }));

  return (
    <MktPage title={t.mkt.leadsTitle} subtitle={t.mkt.leadsSubtitle}
      actions={r.write && <Button onClick={() => setEditing("new")}><Plus className="h-4 w-4" /> {t.mkt.newLead}</Button>}>
      <MsgBox msg={msg} />
      {leads.error && <Alert tone="error">{fmt(t.common.loadError, { msg: leads.error })}</Alert>}
      {leads.loading && !leads.data ? <Spinner /> : (
        <DataTable rows={leads.data ?? []} rowKey={(l) => l.id} exportName="leads" onRowClick={(l) => setEditing(l)}
          emptyTitle={t.mkt.noLeads}
          filters={[
            { key: "source", label: t.mkt.source, options: opt(LEAD_SOURCES, (k) => t.mkt.sources[k]) },
            { key: "status", label: t.common.status, options: opt(LEAD_STATUSES, (k) => statusLabel(t, k)) },
          ]}
          columns={[
            { key: "name", label: t.common.name, primary: true, render: (l) => <span className="font-medium text-neutral-900">{l.name}{l.client && <Badge tone="green" className="ml-2">{t.mkt.isClient}</Badge>}</span>, value: (l) => l.name },
            { key: "phone", label: t.common.phone, value: (l) => l.phone ?? l.email ?? "" },
            { key: "source", label: t.mkt.source, render: (l) => t.mkt.sources[l.source] ?? l.source, value: (l) => t.mkt.sources[l.source] ?? l.source },
            { key: "interest", label: t.mkt.interest, hideOnMobile: true, render: (l) => <span>{t.mkt.interests[l.interest]}{l.property && <span className="block text-xs text-neutral-500">{l.property.title}</span>}</span>, value: (l) => `${t.mkt.interests[l.interest]} ${l.property?.title ?? ""}` },
            { key: "status", label: t.common.status, kind: "status" },
            { key: "created_at", label: t.mkt.received, kind: "date", hideOnMobile: true },
          ]} />
      )}
      {editing && (
        <LeadModal lead={editing === "new" ? null : editing} listings={listings.data ?? []} rights={r}
          onClose={closeLead}
          onSaved={async (text) => { closeLead(); setMsg(text ? { tone: "success", text } : null); await leads.reload(); }} />
      )}
    </MktPage>
  );
}

function LeadModal({ lead, listings, rights, onClose, onSaved }: {
  lead: Lead | null; listings: Listing[]; rights: ReturnType<typeof marketingRights>; onClose: () => void; onSaved: (msg?: string) => void;
}) {
  const { t } = useI18n();
  const [f, setF] = useState({
    name: lead?.name ?? "", phone: lead?.phone ?? "", email: lead?.email ?? "", source: lead?.source ?? "walk_in",
    interest: lead?.interest ?? "construction", status: lead?.status ?? "new", budget: lead?.budget != null ? String(lead.budget) : "",
    message: lead?.message ?? "", notes: lead?.notes ?? "", lost_reason: lead?.lost_reason ?? "", property_id: lead?.property_id ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!f.phone.trim() && !f.email.trim()) { setError(t.mkt.phoneOrEmail); return; }
    setBusy(true); setError(null);
    const row = {
      name: f.name.trim(), phone: f.phone.trim() || null, email: f.email.trim() || null, source: f.source, interest: f.interest,
      status: f.status, budget: numOrNull(f.budget), message: f.message.trim() || null, notes: f.notes.trim() || null,
      lost_reason: f.status === "lost" ? f.lost_reason.trim() || null : null, property_id: f.property_id || null,
    };
    const res = lead ? await supabase.from("leads").update(row).eq("id", lead.id) : await supabase.from("leads").insert(row);
    setBusy(false);
    if (res.error) setError(res.error.message); else onSaved(t.mkt.saved);
  }
  async function convert() {
    if (!lead || !confirm(fmt(t.mkt.convertConfirm, { name: lead.name }))) return;
    setBusy(true); setError(null);
    // Save any changes first (the status must be "signed").
    const up = await supabase.from("leads").update({ status: f.status, notes: f.notes.trim() || null }).eq("id", lead.id);
    const res = up.error ? up : await supabase.rpc("convert_lead_to_client", { p_lead: lead.id });
    setBusy(false);
    if (res.error) setError(res.error.message); else onSaved(t.mkt.converted);
  }
  async function remove() {
    if (!lead || !confirm(t.mkt.deleteLeadConfirm)) return;
    const res = await supabase.from("leads").delete().eq("id", lead.id);
    if (res.error) setError(res.error.message); else onSaved();
  }

  return (
    <Modal open wide onClose={onClose} title={lead ? `${t.mkt.editLead} — ${lead.name}` : t.mkt.newLead}
      footer={<>
        {lead && rights.deleteLeads && <Button variant="ghost" className="mr-auto text-red-600" onClick={remove}><Trash2 className="h-4 w-4" /> {t.common.delete}</Button>}
        {lead && rights.write && !lead.client && f.status === "signed" && <Button variant="secondary" onClick={convert} loading={busy}><UserPlus className="h-4 w-4" /> {t.mkt.convert}</Button>}
        <Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button>
        {rights.write && <Button type="submit" form="lead-form" loading={busy}>{t.app.save}</Button>}
      </>}>
      <form id="lead-form" onSubmit={save} className="grid gap-3 sm:grid-cols-2">
        {error && <div className="sm:col-span-2"><Alert tone="error">{error}</Alert></div>}
        {lead?.client && <div className="sm:col-span-2"><Alert tone="success">{t.mkt.converted}</Alert></div>}
        <Field label={t.common.name} htmlFor="ld-name"><Input id="ld-name" required maxLength={120} value={f.name} onChange={set("name")} /></Field>
        <Field label={t.common.phone} htmlFor="ld-phone"><Input id="ld-phone" type="tel" maxLength={25} value={f.phone} onChange={set("phone")} /></Field>
        <Field label={`${t.common.email} (${t.common.optional})`} htmlFor="ld-email"><Input id="ld-email" type="email" maxLength={160} value={f.email} onChange={set("email")} /></Field>
        <Field label={t.mkt.source} htmlFor="ld-source">
          <Select id="ld-source" value={f.source} onChange={set("source")}>{LEAD_SOURCES.map((s) => <option key={s} value={s}>{t.mkt.sources[s]}</option>)}</Select>
        </Field>
        <Field label={t.mkt.interest} htmlFor="ld-interest">
          <Select id="ld-interest" value={f.interest} onChange={set("interest")}>{LEAD_INTERESTS.map((s) => <option key={s} value={s}>{t.mkt.interests[s]}</option>)}</Select>
        </Field>
        <Field label={t.common.status} htmlFor="ld-status">
          <Select id="ld-status" value={f.status} onChange={set("status")}>{LEAD_STATUSES.map((s) => <option key={s} value={s}>{statusLabel(t, s)}</option>)}</Select>
        </Field>
        <Field label={`${t.mkt.listing} (${t.common.optional})`} htmlFor="ld-listing">
          <Select id="ld-listing" value={f.property_id} onChange={set("property_id")}>
            <option value="">{t.mkt.noListing}</option>
            {listings.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
          </Select>
        </Field>
        <Field label={`${t.mkt.budget} (${t.common.optional})`} htmlFor="ld-budget"><Input id="ld-budget" type="number" min={0} step="any" value={f.budget} onChange={set("budget")} /></Field>
        <div className="sm:col-span-2"><Field label={`${t.mkt.message} (${t.common.optional})`} htmlFor="ld-msg"><Textarea id="ld-msg" rows={2} maxLength={2000} value={f.message} onChange={set("message")} /></Field></div>
        <div className="sm:col-span-2"><Field label={`${t.mkt.notes} (${t.common.optional})`} htmlFor="ld-notes"><Textarea id="ld-notes" rows={3} maxLength={4000} value={f.notes} onChange={set("notes")} /></Field></div>
        {f.status === "lost" && <div className="sm:col-span-2"><Field label={t.mkt.lostReason} htmlFor="ld-lost"><Input id="ld-lost" maxLength={200} value={f.lost_reason} onChange={set("lost_reason")} /></Field></div>}
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- listings

export function ListingsPage() {
  const { t } = useI18n();
  const { money } = useCompany();
  const r = marketingRights(useAuth());
  const listings = useLoad(loadListings);
  const leads = useLoad(loadLeads);
  const [editing, setEditing] = useState<Listing | "new" | null>(null);
  const [inquiries, setInquiries] = useState<Listing | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const byListing = useMemo(() => {
    const m = new Map<string, Lead[]>();
    for (const l of leads.data ?? []) if (l.property_id) m.set(l.property_id, [...(m.get(l.property_id) ?? []), l]);
    return m;
  }, [leads.data]);

  async function togglePublished(p: Listing) {
    const res = await supabase.from("properties").update({ published: !p.published }).eq("id", p.id);
    if (res.error) setMsg({ tone: "error", text: res.error.message }); else await listings.reload();
  }

  return (
    <MktPage title={t.mkt.listingsTitle} subtitle={t.mkt.listingsSubtitle}
      actions={r.write && <Button onClick={() => setEditing("new")}><Plus className="h-4 w-4" /> {t.mkt.newListing}</Button>}>
      <MsgBox msg={msg} />
      {listings.error && <Alert tone="error">{fmt(t.common.loadError, { msg: listings.error })}</Alert>}
      {listings.loading && !listings.data ? <Spinner /> : !(listings.data ?? []).length ? (
        <EmptyState icon={<Building2 className="h-8 w-8" />} title={t.mkt.noListings} />
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {(listings.data ?? []).map((p) => {
            const n = byListing.get(p.id)?.length ?? 0;
            return (
              <li key={p.id} className="flex flex-col overflow-hidden rounded-xl border border-neutral-200 bg-surface shadow-card">
                {p.photo_urls[0] ? <img src={p.photo_urls[0]} alt="" className="h-40 w-full object-cover" loading="lazy" />
                  : <div className="flex h-40 items-center justify-center bg-neutral-100 text-neutral-400"><Building2 className="h-8 w-8" /></div>}
                <div className="flex flex-1 flex-col p-4">
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-semibold text-neutral-900">{p.title}</p>
                    <StatusBadge value={p.status} />
                  </div>
                  <p className="text-xs text-neutral-500">
                    {[t.mkt.propertyTypes[p.property_type as keyof typeof t.mkt.propertyTypes] ?? p.property_type, p.location,
                      p.bedrooms != null ? fmt(t.mkt.bedsShort, { n: p.bedrooms }) : null, p.size_sqm != null ? `${p.size_sqm} m²` : null].filter(Boolean).join(" · ")}
                  </p>
                  <p className="mt-1 font-display text-lg font-bold text-neutral-900">
                    {p.price != null ? money(p.price) : p.rent_amount != null ? `${money(p.rent_amount)} / ${t.mkt.rent.split("/")[1]?.trim() ?? ""}` : "—"}
                  </p>
                  <div className="mt-auto flex flex-wrap items-center gap-2 pt-3">
                    <label className="mr-auto flex items-center gap-2 text-xs font-semibold text-neutral-600">
                      {r.write ? <Toggle id={`pub-${p.id}`} checked={p.published} onChange={() => togglePublished(p)} label={t.mkt.published} />
                        : p.published ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                      {p.published ? t.status.published : t.status.hidden}
                    </label>
                    <Button size="sm" variant="secondary" onClick={() => setInquiries(p)}><MessageSquare className="h-4 w-4" /> {t.mkt.inquiries} ({n})</Button>
                    {r.write && <Button size="sm" variant="ghost" onClick={() => setEditing(p)} aria-label={t.common.edit}><Pencil className="h-4 w-4" /></Button>}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {editing && <ListingModal listing={editing === "new" ? null : editing} onClose={() => setEditing(null)}
        onSaved={async () => { setEditing(null); setMsg({ tone: "success", text: t.mkt.saved }); await listings.reload(); }} />}
      {inquiries && (
        <Modal open onClose={() => setInquiries(null)} title={fmt(t.mkt.inquiriesFor, { title: inquiries.title })}>
          {!(byListing.get(inquiries.id) ?? []).length ? <p className="text-sm text-neutral-500">{t.mkt.noInquiries}</p> : (
            <ul className="divide-y divide-neutral-100">
              {(byListing.get(inquiries.id) ?? []).map((l) => (
                <li key={l.id} className="flex items-start justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="font-medium text-neutral-900">{l.name}</p>
                    <p className="text-xs text-neutral-500">{[l.phone, l.email, t.mkt.sources[l.source], formatDate(l.created_at)].filter(Boolean).join(" · ")}</p>
                    {l.message && <p className="mt-1 text-sm text-neutral-700">{l.message}</p>}
                  </div>
                  <StatusBadge value={l.status} />
                </li>
              ))}
            </ul>
          )}
        </Modal>
      )}
    </MktPage>
  );
}

function ListingModal({ listing, onClose, onSaved }: { listing: Listing | null; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n();
  const [f, setF] = useState({
    title: listing?.title ?? "", property_type: listing?.property_type ?? "house", listing_type: listing?.listing_type ?? "sale",
    location: listing?.location ?? "", description: listing?.description ?? "", price: listing?.price != null ? String(listing.price) : "",
    rent_amount: listing?.rent_amount != null ? String(listing.rent_amount) : "", size_sqm: listing?.size_sqm != null ? String(listing.size_sqm) : "",
    bedrooms: listing?.bedrooms != null ? String(listing.bedrooms) : "", bathrooms: listing?.bathrooms != null ? String(listing.bathrooms) : "",
    status: listing?.status ?? "available", published: listing?.published ?? false,
  });
  const [photos, setPhotos] = useState<string[]>(listing?.photo_urls ?? []);
  const [removed, setRemoved] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const statuses = LISTING_STATUSES.includes(f.status as never) ? LISTING_STATUSES : [...LISTING_STATUSES, f.status];
  const types = PROPERTY_TYPES.includes(f.property_type as never) ? PROPERTY_TYPES : [...PROPERTY_TYPES, f.property_type];

  async function addPhotos(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true); setError(null);
    try {
      const urls: string[] = [];
      for (const file of Array.from(files).slice(0, 12)) urls.push(await uploadWebsitePhoto("listings", file));
      setPhotos((p) => [...p, ...urls]);
    } catch (e) { setError(fmt(t.mkt.uploadFailed, { msg: errText(e) })); }
    setBusy(false);
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    const row = {
      title: f.title.trim(), property_type: f.property_type, listing_type: f.listing_type, location: f.location.trim() || null,
      description: f.description.trim() || null, price: numOrNull(f.price), rent_amount: numOrNull(f.rent_amount), size_sqm: numOrNull(f.size_sqm),
      bedrooms: numOrNull(f.bedrooms), bathrooms: numOrNull(f.bathrooms), status: f.status, published: f.published, photo_urls: photos,
    };
    const res = listing ? await supabase.from("properties").update(row).eq("id", listing.id) : await supabase.from("properties").insert(row);
    if (res.error) { setBusy(false); setError(res.error.message); return; }
    await Promise.all(removed.map(removeWebsitePhoto));
    setBusy(false);
    onSaved();
  }

  return (
    <Modal open wide onClose={onClose} title={listing ? `${t.mkt.editListing} — ${listing.title}` : t.mkt.newListing}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="listing-form" loading={busy}>{t.app.save}</Button></>}>
      <form id="listing-form" onSubmit={save} className="grid gap-3 sm:grid-cols-2">
        {error && <div className="sm:col-span-2"><Alert tone="error">{error}</Alert></div>}
        <div className="sm:col-span-2"><Field label={t.mkt.title} htmlFor="li-title"><Input id="li-title" required maxLength={160} value={f.title} onChange={set("title")} /></Field></div>
        <Field label={t.common.location} htmlFor="li-loc"><Input id="li-loc" maxLength={120} value={f.location} onChange={set("location")} /></Field>
        <Field label={t.mkt.propertyType} htmlFor="li-type">
          <Select id="li-type" value={f.property_type} onChange={set("property_type")}>
            {types.map((s) => <option key={s} value={s}>{t.mkt.propertyTypes[s as keyof typeof t.mkt.propertyTypes] ?? s}</option>)}
          </Select>
        </Field>
        <Field label={t.mkt.listingType} htmlFor="li-for">
          <Select id="li-for" value={f.listing_type} onChange={set("listing_type")}>{LISTING_TYPES.map((s) => <option key={s} value={s}>{t.mkt.listingTypes[s]}</option>)}</Select>
        </Field>
        <Field label={t.common.status} htmlFor="li-status">
          <Select id="li-status" value={f.status} onChange={set("status")}>{statuses.map((s) => <option key={s} value={s}>{statusLabel(t, s)}</option>)}</Select>
        </Field>
        <Field label={`${t.mkt.price} (${t.common.optional})`} htmlFor="li-price"><Input id="li-price" type="number" min={0} step="any" value={f.price} onChange={set("price")} /></Field>
        <Field label={`${t.mkt.rent} (${t.common.optional})`} htmlFor="li-rent"><Input id="li-rent" type="number" min={0} step="any" value={f.rent_amount} onChange={set("rent_amount")} /></Field>
        <Field label={`${t.mkt.size} (${t.common.optional})`} htmlFor="li-size"><Input id="li-size" type="number" min={0} step="any" value={f.size_sqm} onChange={set("size_sqm")} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t.mkt.bedrooms} htmlFor="li-bed"><Input id="li-bed" type="number" min={0} max={100} value={f.bedrooms} onChange={set("bedrooms")} /></Field>
          <Field label={t.mkt.bathrooms} htmlFor="li-bath"><Input id="li-bath" type="number" min={0} max={100} value={f.bathrooms} onChange={set("bathrooms")} /></Field>
        </div>
        <div className="sm:col-span-2"><Field label={`${t.common.description} (${t.common.optional})`} htmlFor="li-desc"><Textarea id="li-desc" rows={3} maxLength={4000} value={f.description} onChange={set("description")} /></Field></div>
        <div className="sm:col-span-2">
          <p className="mb-1.5 text-sm font-medium text-neutral-700">{t.mkt.photos}</p>
          <div className="flex flex-wrap gap-2">
            {photos.map((u) => (
              <div key={u} className="relative">
                <img src={u} alt="" className="h-20 w-28 rounded-lg object-cover" />
                <button type="button" onClick={() => { setPhotos((p) => p.filter((x) => x !== u)); setRemoved((r) => [...r, u]); }}
                  className="absolute -right-1.5 -top-1.5 rounded-full bg-white p-0.5 text-red-600 shadow" aria-label={t.mkt.removePhoto}><X className="h-4 w-4" /></button>
              </div>
            ))}
            <label className="flex h-20 w-28 cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-neutral-300 text-xs text-neutral-500 hover:border-primary">
              <ImagePlus className="h-5 w-5" /> {t.mkt.addPhotos}
              <input type="file" accept="image/*" multiple className="sr-only" onChange={(e) => { void addPhotos(e.target.files); e.target.value = ""; }} />
            </label>
          </div>
        </div>
        <label className="flex items-center gap-3 sm:col-span-2">
          <Toggle id="li-pub" checked={f.published} onChange={(v) => setF((x) => ({ ...x, published: v }))} label={t.mkt.published} />
          <span className="text-sm font-medium text-neutral-700">{t.mkt.published}</span>
        </label>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- website content

type WebTab = "projects" | "gallery" | "videos" | "news";
type WebTable = "web_projects" | "web_gallery" | "web_videos" | "web_news";

export function WebsitePage() {
  const { t } = useI18n();
  const [tab, setTab] = useState<WebTab>("projects");
  const projects = useLoad(loadWebProjects);
  const photos = useLoad(loadWebPhotos);
  const videos = useLoad(loadWebVideos);
  const news = useLoad(loadWebNews);
  const [msg, setMsg] = useState<Msg>(null);
  const [editing, setEditing] = useState<{ tab: WebTab; row: unknown } | null>(null);
  const reloadAll = async () => { await Promise.all([projects.reload(), photos.reload(), videos.reload(), news.reload()]); };
  const error = projects.error ?? photos.error ?? videos.error ?? news.error;

  async function togglePublished(table: WebTable, id: string, published: boolean) {
    const res = await supabase.from(table).update({ published }).eq("id", id);
    if (res.error) setMsg({ tone: "error", text: res.error.message }); else await reloadAll();
  }
  async function remove(table: WebTable, id: string, files: Array<string | null>) {
    if (!confirm(t.mkt.deleteConfirm)) return;
    const res = await supabase.from(table).delete().eq("id", id);
    if (res.error) { setMsg({ tone: "error", text: res.error.message }); return; }
    await Promise.all(files.filter(Boolean).map((u) => removeWebsitePhoto(u!)));
    await reloadAll();
  }
  const newLabel = { projects: t.mkt.newProject, gallery: t.mkt.newPhoto, videos: t.mkt.newVideo, news: t.mkt.newArticle }[tab];
  const pub = (table: WebTable, row: { id: string; published: boolean }) => (
    <label className="flex items-center gap-2 text-xs font-semibold text-neutral-600">
      <Toggle id={`${table}-${row.id}`} checked={row.published} onChange={(v) => togglePublished(table, row.id, v)} label={t.mkt.publishedShort} />
      {row.published ? t.status.published : t.status.hidden}
    </label>
  );
  const rowActions = (onEdit: () => void, onDelete: () => void) => (
    <div className="flex gap-1">
      <Button size="sm" variant="ghost" onClick={onEdit} aria-label={t.common.edit}><Pencil className="h-4 w-4" /></Button>
      <Button size="sm" variant="ghost" onClick={onDelete} aria-label={t.common.delete}><Trash2 className="h-4 w-4 text-red-600" /></Button>
    </div>
  );

  return (
    <MktPage title={t.mkt.websiteTitle} subtitle={t.mkt.websiteSubtitle}
      actions={<Button onClick={() => setEditing({ tab, row: null })}><Plus className="h-4 w-4" /> {newLabel}</Button>}>
      <MsgBox msg={msg} />
      <div className="mb-4"><Alert tone="info"><Globe className="mr-1 inline h-4 w-4" />{t.mkt.publicNote}</Alert></div>
      {error && <Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert>}
      <Tabs value={tab} onChange={setTab} tabs={[
        { key: "projects", label: t.mkt.tabProjects, count: projects.data?.length },
        { key: "gallery", label: t.mkt.tabGallery, count: photos.data?.length },
        { key: "videos", label: t.mkt.tabVideos, count: videos.data?.length },
        { key: "news", label: t.mkt.tabNews, count: news.data?.length },
      ]} />

      {tab === "projects" && (projects.loading && !projects.data ? <Spinner /> : !projects.data?.length ? <EmptyState title={t.mkt.empty} /> : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {projects.data.map((p) => (
            <li key={p.id} className="overflow-hidden rounded-xl border border-neutral-200 bg-surface shadow-card">
              {p.cover_url ? <img src={p.cover_url} alt="" className="h-36 w-full object-cover" loading="lazy" /> : <div className="h-36 bg-neutral-100" />}
              <div className="p-4">
                <p className="font-semibold text-neutral-900">{p.title}</p>
                <p className="text-xs text-neutral-500">{[p.category, p.location, p.year].filter(Boolean).join(" · ")} · /{p.slug}</p>
                {p.summary && <p className="mt-1 line-clamp-2 text-sm text-neutral-700">{p.summary}</p>}
                <div className="mt-3 flex items-center justify-between">{pub("web_projects", p)}{rowActions(() => setEditing({ tab: "projects", row: p }), () => remove("web_projects", p.id, [p.cover_url]))}</div>
              </div>
            </li>
          ))}
        </ul>
      ))}

      {tab === "gallery" && (photos.loading && !photos.data ? <Spinner /> : !photos.data?.length ? <EmptyState title={t.mkt.empty} /> : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {photos.data.map((g) => (
            <li key={g.id} className="overflow-hidden rounded-xl border border-neutral-200 bg-surface shadow-card">
              <img src={g.photo_url} alt={g.title ?? ""} className="h-32 w-full object-cover" loading="lazy" />
              <div className="space-y-2 p-3">
                <p className="truncate text-sm font-medium text-neutral-900">{g.title || "—"}</p>
                <div className="flex items-center justify-between">{pub("web_gallery", g)}{rowActions(() => setEditing({ tab: "gallery", row: g }), () => remove("web_gallery", g.id, [g.photo_url]))}</div>
              </div>
            </li>
          ))}
        </ul>
      ))}

      {tab === "videos" && (videos.loading && !videos.data ? <Spinner /> : !videos.data?.length ? <EmptyState icon={<Video className="h-8 w-8" />} title={t.mkt.empty} /> : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {videos.data.map((v) => {
            const id = youtubeId(v.youtube_url);
            return (
              <li key={v.id} className="overflow-hidden rounded-xl border border-neutral-200 bg-surface shadow-card">
                {id ? <a href={v.youtube_url} target="_blank" rel="noreferrer"><img src={`https://i.ytimg.com/vi/${id}/hqdefault.jpg`} alt="" className="h-40 w-full object-cover" loading="lazy" /></a> : <div className="h-40 bg-neutral-100" />}
                <div className="p-4">
                  <p className="font-semibold text-neutral-900">{v.title}</p>
                  {v.description && <p className="mt-1 line-clamp-2 text-sm text-neutral-700">{v.description}</p>}
                  <div className="mt-3 flex items-center justify-between">{pub("web_videos", v)}{rowActions(() => setEditing({ tab: "videos", row: v }), () => remove("web_videos", v.id, []))}</div>
                </div>
              </li>
            );
          })}
        </ul>
      ))}

      {tab === "news" && (news.loading && !news.data ? <Spinner /> : !news.data?.length ? <EmptyState title={t.mkt.empty} /> : (
        <ul className="space-y-3">
          {news.data.map((n) => (
            <li key={n.id} className="flex gap-3 rounded-xl border border-neutral-200 bg-surface p-3 shadow-card">
              {n.cover_url && <img src={n.cover_url} alt="" className="h-20 w-28 shrink-0 rounded-lg object-cover" loading="lazy" />}
              <div className="min-w-0 flex-1">
                <p className="font-semibold text-neutral-900">{n.title}</p>
                <p className="text-xs text-neutral-500">/{n.slug}{n.published_at ? ` · ${formatDate(n.published_at)}` : ""}</p>
                {n.summary && <p className="mt-1 line-clamp-2 text-sm text-neutral-700">{n.summary}</p>}
                <div className="mt-2 flex items-center justify-between">{pub("web_news", n)}{rowActions(() => setEditing({ tab: "news", row: n }), () => remove("web_news", n.id, [n.cover_url]))}</div>
              </div>
            </li>
          ))}
        </ul>
      ))}

      {editing && (
        <WebModal tab={editing.tab} row={editing.row} projects={projects.data ?? []} onClose={() => setEditing(null)}
          onSaved={async () => { setEditing(null); setMsg({ tone: "success", text: t.mkt.saved }); await reloadAll(); }} />
      )}
    </MktPage>
  );
}

/** One form for the four kinds of website content. */
function WebModal({ tab, row, projects, onClose, onSaved }: {
  tab: WebTab; row: unknown; projects: WebProject[]; onClose: () => void; onSaved: () => void;
}) {
  const { t } = useI18n();
  const p = (tab === "projects" ? row : null) as WebProject | null;
  const g = (tab === "gallery" ? row : null) as WebPhoto | null;
  const v = (tab === "videos" ? row : null) as WebVideo | null;
  const n = (tab === "news" ? row : null) as WebNews | null;
  const existing = (p ?? g ?? v ?? n) as { id: string; published: boolean } | null;
  const [f, setF] = useState({
    title: p?.title ?? g?.title ?? v?.title ?? n?.title ?? "",
    slug: p?.slug ?? n?.slug ?? "",
    location: p?.location ?? "", category: p?.category ?? "", year: p?.year != null ? String(p.year) : "",
    summary: p?.summary ?? n?.summary ?? "", body: p?.body ?? n?.body ?? v?.description ?? "",
    youtube_url: v?.youtube_url ?? "", web_project_id: g?.web_project_id ?? "",
    sort_order: String(p?.sort_order ?? g?.sort_order ?? v?.sort_order ?? 0),
    published: existing?.published ?? false,
  });
  const [cover] = useState<string | null>(p?.cover_url ?? n?.cover_url ?? null);
  const [files, setFiles] = useState<File[]>([]);
  const [slugTouched, setSlugTouched] = useState(Boolean(existing));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const hasSlug = tab === "projects" || tab === "news";
  const hasCover = tab === "projects" || tab === "news";
  const title = existing ? t.common.edit : { projects: t.mkt.newProject, gallery: t.mkt.newPhoto, videos: t.mkt.newVideo, news: t.mkt.newArticle }[tab];

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const order = Number(f.sort_order) || 0;
      const one = async (table: WebTable, values: Record<string, unknown>) => {
        const res = existing ? await supabase.from(table).update(values).eq("id", existing.id) : await supabase.from(table).insert(values);
        if (res.error) throw new Error(res.error.message);
      };
      let coverUrl = cover;
      if (hasCover && files[0]) coverUrl = await uploadWebsitePhoto(tab, files[0]);
      if (tab === "projects") {
        await one("web_projects", { title: f.title.trim(), slug: f.slug, location: f.location.trim() || null, category: f.category.trim() || null,
          year: numOrNull(f.year), summary: f.summary.trim() || null, body: f.body.trim() || null, cover_url: coverUrl, sort_order: order, published: f.published });
      } else if (tab === "news") {
        await one("web_news", { title: f.title.trim(), slug: f.slug, summary: f.summary.trim() || null, body: f.body.trim() || null,
          cover_url: coverUrl, published: f.published });
      } else if (tab === "videos") {
        await one("web_videos", { title: f.title.trim(), youtube_url: f.youtube_url.trim(), description: f.body.trim() || null, sort_order: order, published: f.published });
      } else if (g) {
        await one("web_gallery", { title: f.title.trim() || null, web_project_id: f.web_project_id || null, sort_order: order, published: f.published });
      } else {
        // New gallery photos: one row per file.
        if (!files.length) throw new Error(t.mkt.addPhotos);
        for (const file of files.slice(0, 20)) {
          const url = await uploadWebsitePhoto("gallery", file);
          await one("web_gallery", { title: f.title.trim() || null, photo_url: url, web_project_id: f.web_project_id || null, sort_order: order, published: f.published });
        }
      }
      if (hasCover && files[0] && cover && cover !== coverUrl) await removeWebsitePhoto(cover);
      onSaved();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open wide onClose={onClose} title={title}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="web-form" loading={busy}>{t.app.save}</Button></>}>
      <form id="web-form" onSubmit={save} className="grid gap-3 sm:grid-cols-2">
        {error && <div className="sm:col-span-2"><Alert tone="error">{error}</Alert></div>}
        <div className="sm:col-span-2">
          <Field label={tab === "gallery" ? `${t.mkt.title} (${t.common.optional})` : t.mkt.title} htmlFor="w-title">
            <Input id="w-title" required={tab !== "gallery"} maxLength={tab === "news" ? 200 : 160} value={f.title}
              onChange={(e) => { const title = e.target.value; setF((x) => ({ ...x, title, slug: slugTouched ? x.slug : slugify(title) })); }} />
          </Field>
        </div>
        {hasSlug && (
          <div className="sm:col-span-2">
            <Field label={t.mkt.slug} htmlFor="w-slug" hint={t.mkt.slugHint}>
              <Input id="w-slug" required pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={80} value={f.slug}
                onChange={(e) => { setSlugTouched(true); setF((x) => ({ ...x, slug: e.target.value.toLowerCase() })); }} />
            </Field>
          </div>
        )}
        {tab === "projects" && (
          <>
            <Field label={`${t.common.location} (${t.common.optional})`} htmlFor="w-loc"><Input id="w-loc" maxLength={120} value={f.location} onChange={set("location")} /></Field>
            <Field label={`${t.common.category} (${t.common.optional})`} htmlFor="w-cat"><Input id="w-cat" maxLength={60} value={f.category} onChange={set("category")} /></Field>
            <Field label={`${t.mkt.year} (${t.common.optional})`} htmlFor="w-year"><Input id="w-year" type="number" min={1990} max={2100} value={f.year} onChange={set("year")} /></Field>
          </>
        )}
        {tab === "videos" && (
          <div className="sm:col-span-2">
            <Field label={t.mkt.youtubeUrl} htmlFor="w-yt" hint={t.mkt.youtubeHint}>
              <Input id="w-yt" type="url" required value={f.youtube_url} onChange={set("youtube_url")} />
            </Field>
          </div>
        )}
        {tab === "gallery" && (
          <Field label={`${t.mkt.project} (${t.common.optional})`} htmlFor="w-proj">
            <Select id="w-proj" value={f.web_project_id} onChange={set("web_project_id")}>
              <option value="">{t.mkt.noProject}</option>
              {projects.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
            </Select>
          </Field>
        )}
        {tab !== "news" && (
          <Field label={t.mkt.order} htmlFor="w-order"><Input id="w-order" type="number" value={f.sort_order} onChange={set("sort_order")} /></Field>
        )}
        {(tab === "projects" || tab === "news") && (
          <div className="sm:col-span-2"><Field label={`${t.mkt.summary} (${t.common.optional})`} htmlFor="w-sum"><Textarea id="w-sum" rows={2} maxLength={400} value={f.summary} onChange={set("summary")} /></Field></div>
        )}
        {tab !== "gallery" && (
          <div className="sm:col-span-2">
            <Field label={`${tab === "videos" ? t.common.description : t.mkt.body} (${t.common.optional})`} htmlFor="w-body">
              <Textarea id="w-body" rows={tab === "videos" ? 2 : 6} maxLength={20000} value={f.body} onChange={set("body")} />
            </Field>
          </div>
        )}
        {(hasCover || (tab === "gallery" && !g)) && (
          <div className="sm:col-span-2">
            <Field label={tab === "gallery" ? t.mkt.photos : `${t.mkt.cover} (${t.common.optional})`} htmlFor="w-file">
              <div className="flex items-center gap-3">
                {hasCover && cover && !files.length && <img src={cover} alt="" className="h-16 w-24 rounded-lg object-cover" />}
                <Input id="w-file" type="file" accept="image/*" multiple={tab === "gallery"} required={tab === "gallery"} className="pt-1.5"
                  onChange={(e) => setFiles(Array.from(e.target.files ?? []))} />
              </div>
            </Field>
          </div>
        )}
        {tab === "gallery" && g && <div className="sm:col-span-2"><img src={g.photo_url} alt="" className="h-32 rounded-lg object-cover" /></div>}
        <label className="flex items-center gap-3 sm:col-span-2">
          <Toggle id="w-pub" checked={f.published} onChange={(val) => setF((x) => ({ ...x, published: val }))} label={t.mkt.publishedShort} />
          <span className="text-sm font-medium text-neutral-700">{t.mkt.published}</span>
        </label>
      </form>
    </Modal>
  );
}
