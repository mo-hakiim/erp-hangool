import { useMemo, useState, type FormEvent } from "react";
import { notPast } from "@/lib/format";
import { useAuth } from "@/auth/AuthProvider";
import { usePortalBase } from "@/app/nav";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, CheckCircle2, HardHat, Plus, UserPlus } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { fmt, useI18n } from "@/i18n";
import { useCompany } from "@/features/settings/CompanySettings";
import { Alert, Button, Field, Input, PageHeader, Spinner } from "@/components/ui";
import { LiveBadge, Modal, Select, StatCard, StatusBadge, statusLabel } from "@/components/blocks";
import { DataTable, type Column } from "@/components/DataTable";
import { must, useLoad } from "./useQuery";
import { NewClientModal } from "./NewClientModal";

export type ProjectRow = {
  project_id: string; code: string; name: string; status: string; client_id: string; manager_id: string | null;
  start_date: string | null; end_date: string | null; contract_value: number; budget: number; stage_count: number;
  progress_pct: number; stage_budget: number; invoiced: number; collected: number; actual_cost: number; is_delayed: boolean;
  client_name: string; manager_name: string; location: string | null;
};

const NEW_CLIENT = "__new_client__";
const PROJECT_STATUSES = ["design", "boq", "active", "on_hold", "handed_over", "cancelled"];

export async function loadManagers() {
  const rows = must(await supabase.from("user_roles")
    .select("user_id, role:roles!inner(code), profile:profiles!user_roles_user_id_fkey(full_name, is_active)")
    .eq("roles.code", "project_manager").is("revoked_at", null));
  const list = (rows as unknown as Array<{ user_id: string; profile: { full_name: string; is_active: boolean } | null }>)
    .filter((r) => r.profile?.is_active)
    .map((r) => ({ id: r.user_id, name: r.profile!.full_name }));
  return list.sort((a, b) => a.name.localeCompare(b.name));
}

export function ProjectsPage() {
  const { t } = useI18n();
  const { money } = useCompany();
  const navigate = useNavigate();
  const base = usePortalBase();
  const canEdit = useAuth().hasRole("owner", "general_manager"); // new projects: owner and general manager only
  const [creating, setCreating] = useState(false);
  const [newClient, setNewClient] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const isOwner = useAuth().hasRole("owner"); // client accounts are created by the owner

  const { data, error, loading, reload } = useLoad(async () => {
    const [summary, projects, clients, profiles] = await Promise.all([
      supabase.from("project_summary").select("*").order("code", { ascending: false }),
      supabase.from("projects").select("id, location"),
      supabase.from("clients").select("id, name"),
      supabase.from("profiles").select("id, full_name"),
    ]);
    const cl = new Map(must(clients).map((c) => [c.id, c.name]));
    const pr = new Map(must(profiles).map((p) => [p.id, p.full_name]));
    const loc = new Map(must(projects).map((p) => [p.id, p.location]));
    return (must(summary) as ProjectRow[]).map((r) => ({
      ...r, contract_value: Number(r.contract_value), budget: Number(r.budget), invoiced: Number(r.invoiced),
      collected: Number(r.collected), actual_cost: Number(r.actual_cost), stage_budget: Number(r.stage_budget),
      client_name: cl.get(r.client_id) ?? "—", manager_name: r.manager_id ? pr.get(r.manager_id) ?? "—" : "—",
      location: loc.get(r.project_id) ?? null,
    }));
  });

  const rows = data ?? [];
  const stats = useMemo(() => ({
    active: rows.filter((r) => r.status === "active").length,
    delayed: rows.filter((r) => r.is_delayed).length,
    done: rows.filter((r) => r.status === "handed_over").length,
    value: rows.filter((r) => r.status !== "cancelled").reduce((s, r) => s + r.contract_value, 0),
  }), [rows]);

  const columns: Column<ProjectRow>[] = [
    { key: "name", label: t.projects.name, primary: true, render: (r) => (
      <div className="min-w-0">
        <p className="font-medium text-neutral-900">{r.name}</p>
        <p className="text-xs text-neutral-500">{r.code}{r.location ? ` · ${r.location}` : ""}</p>
      </div>
    ), value: (r) => `${r.name} ${r.code} ${r.location ?? ""}` },
    { key: "client_name", label: t.common.client },
    { key: "manager_name", label: t.projects.manager, hideOnMobile: true },
    { key: "status", label: t.common.status, render: (r) => (
      <div className="flex flex-wrap items-center gap-1"><StatusBadge value={r.status} />{r.is_delayed && <StatusBadge value="overdue" />}</div>
    ), value: (r) => statusLabel(t, r.status) },
    { key: "progress_pct", label: t.common.progress, kind: "progress" },
    { key: "contract_value", label: t.projects.contractValue, kind: "money" },
    { key: "end_date", label: t.projects.endDate, kind: "date", hideOnMobile: true },
  ];

  return (
    <div>
      <PageHeader
        title={t.projects.title}
        subtitle={t.projects.subtitle}
        actions={<><LiveBadge />{canEdit && <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> {t.projects.new}</Button>}
          {isOwner && <Button variant="secondary" onClick={() => setNewClient(true)}><UserPlus className="h-4 w-4" /> {t.projects.newClient}</Button>}</>}
      />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label={t.overview.activeProjects} value={stats.active} icon={<HardHat className="h-4 w-4" />} tone="blue" />
        <StatCard label={t.overview.delayedProjects} value={stats.delayed} icon={<AlertTriangle className="h-4 w-4" />} tone="red" />
        <StatCard label={t.overview.completedProjects} value={stats.done} icon={<CheckCircle2 className="h-4 w-4" />} tone="green" />
        <StatCard label={t.projects.contractValue} value={money(stats.value, { compact: true })} tone="amber" />
      </div>
      {notice && <div className="mb-4"><Alert tone="success">{notice}</Alert></div>}
      {error && <div className="mb-4"><Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert></div>}
      {loading && !data ? <Spinner /> : (
        <DataTable
          rows={rows}
          columns={columns}
          rowKey={(r) => r.project_id}
          onRowClick={(r) => navigate(`${base}/projects/${r.project_id}`)}
          searchPlaceholder={t.projects.searchPlaceholder}
          filters={[
            { key: "status", label: t.common.status, options: PROJECT_STATUSES.map((s) => ({ value: s, label: statusLabel(t, s) })) },
            { key: "delayed", label: t.projects.delayed, options: [{ value: "yes", label: t.projects.onlyDelayed }], match: (r, v) => v !== "yes" || r.is_delayed },
          ]}
          exportName="projects"
          emptyTitle={t.common.noResults}
        />
      )}
      {newClient && <NewClientModal onClose={() => setNewClient(false)}
        onCreated={(c) => { setNewClient(false); setNotice(fmt(t.projects.clientCreated, { name: c.name })); }} />}
      {creating && <ProjectModal onClose={() => setCreating(false)} onSaved={async (id) => { setCreating(false); await reload(); navigate(`${base}/projects/${id}`); }} />}
    </div>
  );
}

export type EditableProject = {
  id: string; name: string; client_id: string; manager_id: string | null; location: string | null; start_date: string | null;
  end_date: string | null; contract_value: number; budget: number; status: string; description: string | null;
};

/** New project, or edit one (the client is changed with "Change client" on the project page). */
export function ProjectModal({ project, onClose, onSaved }: { project?: EditableProject; onClose: () => void; onSaved: (id: string) => void }) {
  const open = true;
  const { t } = useI18n();
  const { settings } = useCompany();
  const isOwner = useAuth().hasRole("owner");
  const [addingClient, setAddingClient] = useState(false);
  const [form, setForm] = useState({
    name: project?.name ?? "", client_id: project?.client_id ?? "", manager_id: project?.manager_id ?? "", location: project?.location ?? "",
    start_date: project?.start_date ?? "", end_date: project?.end_date ?? "", contract_value: project ? String(project.contract_value) : "",
    budget: project ? String(project.budget) : "", status: project?.status ?? "design", description: project?.description ?? "",
  });
  const [defaultStages, setDefaultStages] = useState(!project);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lists = useLoad(async () => {
    if (!open) return { clients: [], managers: [] };
    const [clients, managers] = await Promise.all([supabase.from("clients").select("id, name").order("name"), loadManagers()]);
    return { clients: must(clients), managers };
  }, [open]);

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const pickClient = (e: { target: { value: string } }) => {
    if (e.target.value === NEW_CLIENT) setAddingClient(true);
    else set("client_id")(e);
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const fields = {
      name: form.name.trim(), manager_id: form.manager_id || null, location: form.location.trim() || null,
      start_date: form.start_date || null, end_date: form.end_date || null, status: form.status,
      contract_value: Number(form.contract_value || 0), budget: Number(form.budget || 0), description: form.description.trim() || null,
    };
    if (project) {
      const { error } = await supabase.from("projects").update(fields).eq("id", project.id);
      setBusy(false);
      if (error) return setError(error.message);
      return onSaved(project.id);
    }
    const { data, error } = await supabase.from("projects").insert({ ...fields, client_id: form.client_id }).select("id, code").single();
    if (error || !data) { setBusy(false); return setError(error?.message ?? t.app.errorTitle); }
    if (defaultStages) {
      const { error: sErr } = await supabase.rpc("create_default_stages", { p_project: data.id });
      if (sErr) { setBusy(false); return setError(sErr.message); }
    }
    setBusy(false);
    onSaved(data.id);
  }

  return (
    <Modal open={open} onClose={onClose} title={project ? t.staffPortal.editProject : t.projects.createTitle} wide
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="create-project" loading={busy}>{project ? t.app.save : busy ? t.common.creating : t.common.create}</Button></>}>
      <form id="create-project" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {error && <div className="sm:col-span-2"><Alert tone="error">{error}</Alert></div>}
        {lists.data && lists.data.clients.length === 0 && <div className="sm:col-span-2"><Alert tone="warning">{t.projects.noClients}</Alert></div>}
        <div className="sm:col-span-2">
          <Field label={t.projects.name} htmlFor="p-name"><Input id="p-name" required value={form.name} onChange={set("name")} /></Field>
        </div>
        <Field label={t.common.client} htmlFor="p-client">
          <Select id="p-client" required value={form.client_id} onChange={pickClient} disabled={!!project}>
            <option value="">{t.projects.chooseClient}</option>
            {lists.data?.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            {isOwner && !project && <option value={NEW_CLIENT}>{t.projects.createNewClient}</option>}
          </Select>
        </Field>
        <Field label={t.projects.manager} htmlFor="p-manager">
          <Select id="p-manager" value={form.manager_id} onChange={set("manager_id")}>
            <option value="">{t.projects.noManager}</option>
            {lists.data?.managers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </Select>
        </Field>
        <Field label={t.common.location} htmlFor="p-loc"><Input id="p-loc" value={form.location} onChange={set("location")} /></Field>
        <Field label={t.common.status} htmlFor="p-status">
          <Select id="p-status" value={form.status} onChange={set("status")}>
            {PROJECT_STATUSES.filter((s) => project || (s !== "cancelled" && s !== "active")).map((s) => <option key={s} value={s}>{statusLabel(t, s)}</option>)}
          </Select>
        </Field>
        <Field label={t.projects.startDate} htmlFor="p-start"><Input id="p-start" type="date" min={notPast(project?.start_date)} value={form.start_date} onChange={set("start_date")} /></Field>
        <Field label={t.projects.endDate} htmlFor="p-end"><Input id="p-end" type="date" min={form.start_date && form.start_date > notPast() ? form.start_date : notPast(project?.end_date)} value={form.end_date} onChange={set("end_date")} /></Field>
        <Field label={t.projects.contractValue} htmlFor="p-value"><Input id="p-value" type="number" min="0" step="0.01" inputMode="decimal" value={form.contract_value} onChange={set("contract_value")} /></Field>
        <Field label={t.projects.budget} htmlFor="p-budget"><Input id="p-budget" type="number" min="0" step="0.01" inputMode="decimal" value={form.budget} onChange={set("budget")} /></Field>
        <div className="sm:col-span-2"><Field label={t.common.description} htmlFor="p-desc"><Input id="p-desc" maxLength={500} value={form.description} onChange={set("description")} /></Field></div>
        {!project && <label className="flex items-center gap-2 text-sm text-neutral-700 sm:col-span-2">
          <input type="checkbox" className="h-4 w-4 rounded border-neutral-300 text-primary" checked={defaultStages} onChange={(e) => setDefaultStages(e.target.checked)} />
          {fmt(t.projects.defaultStages, { names: settings.stageNames.join(", ") })}
        </label>}
      </form>
      {addingClient && <NewClientModal onClose={() => setAddingClient(false)}
        onCreated={async (c) => { setAddingClient(false); await lists.reload(); setForm((f) => ({ ...f, client_id: c.id })); }} />}
    </Modal>
  );
}

