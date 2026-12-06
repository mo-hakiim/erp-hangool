// General Manager portal (/manager): dashboard, team assignments and the read-only finance view.
// Projects, requests and approvals reuse the owner screens (see App.tsx).
import { useMemo, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, CheckSquare, HardHat, MessagesSquare, Plus, Trash2, UserPlus } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth, type RoleCode } from "@/auth/AuthProvider";
import { fmt, useI18n } from "@/i18n";
import { Alert, Badge, Button, Field, PageHeader, Spinner } from "@/components/ui";
import { LiveBadge, Modal, Section, Select, StatCard, StatusBadge, Tabs } from "@/components/blocks";
import { DataTable } from "@/components/DataTable";
import { must, useLoad } from "@/owner/useQuery";
import { InvoicesView, MoneyCards, PaymentsView, ProjectFinancesView } from "./FinancePages";

// ---------------------------------------------------------------- dashboard

export function ManagerDashboard() {
  const { t } = useI18n();
  const navigate = useNavigate();
  // A project manager sees only his own projects and the approvals he may decide (the database limits the rows);
  // company-wide client requests and the finance summary are for the general manager and owner.
  const full = useAuth().hasRole("owner", "general_manager");
  const { data, error } = useLoad(async () => {
    const [projects, approvals, requests] = await Promise.all([
      supabase.from("project_summary").select("project_id, code, name, status, progress_pct, end_date, is_delayed").in("status", ["design", "boq", "active"]).order("end_date", { nullsFirst: false }),
      supabase.from("approval_requests").select("request_group", { count: "exact", head: true }).eq("overall_status", "pending"),
      supabase.from("complaints").select("id", { count: "exact", head: true }).in("status", ["open", "in_progress"]),
    ]);
    if (approvals.error) throw new Error(approvals.error.message);
    if (requests.error) throw new Error(requests.error.message);
    return { projects: must(projects) as Array<Record<string, unknown>>, approvals: approvals.count ?? 0, requests: requests.count ?? 0 };
  });

  return (
    <div>
      <PageHeader title={t.staffPortal.managerTitle} subtitle={t.staffPortal.managerSubtitle} actions={<LiveBadge />} />
      {error && <div className="mb-4"><Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert></div>}
      {!data ? <Spinner /> : (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard label={t.overview.activeProjects} value={data.projects.length} icon={<HardHat className="h-4 w-4" />} tone="blue" />
            <StatCard label={t.staffPortal.behindSchedule} value={data.projects.filter((p) => p.is_delayed).length} icon={<AlertTriangle className="h-4 w-4" />} tone="red" />
            <StatCard label={t.staffPortal.pendingApprovals} value={data.approvals} icon={<CheckSquare className="h-4 w-4" />} tone="amber"
              hint={<button className="font-medium text-primary hover:underline" onClick={() => navigate("/manager/approvals")}>{t.common.open}</button>} />
            {full && <StatCard label={t.staffPortal.openRequests} value={data.requests} icon={<MessagesSquare className="h-4 w-4" />} tone="green"
              hint={<button className="font-medium text-primary hover:underline" onClick={() => navigate("/manager/requests")}>{t.common.open}</button>} />}
          </div>
          <Section title={t.staffPortal.activeProjectsProgress} flush>
            <div className="p-4">
              <DataTable rows={data.projects} rowKey={(r) => r.project_id as string} searchable={false} pageSize={8}
                onRowClick={(r) => navigate(`/manager/projects/${r.project_id}`)}
                columns={[
                  { key: "name", label: t.projects.name, primary: true, value: (r) => `${r.code} · ${r.name}` },
                  { key: "status", label: t.common.status, render: (r) => (
                    <div className="flex flex-wrap gap-1"><StatusBadge value={r.status as string} />{Boolean(r.is_delayed) && <StatusBadge value="overdue" />}</div>
                  ), value: (r) => r.status as string },
                  { key: "progress_pct", label: t.common.progress, kind: "progress" },
                  { key: "end_date", label: t.projects.endDate, kind: "date", hideOnMobile: true },
                ]} emptyTitle={t.common.noResults} />
            </div>
          </Section>
          {full && (
            <div>
              <h2 className="mb-3 font-display text-sm font-semibold text-neutral-900">{t.staffPortal.monthSummaryReadOnly}</h2>
              <MoneyCards live={false} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- team

const PROJECT_ROLES: RoleCode[] = ["project_manager", "site_engineer", "site_supervisor", "qs", "architect"];

type Person = { id: string; name: string; email: string; roles: Array<{ id: string; code: RoleCode }> };
type Assignment = { id: string; project_id: string; user_id: string; role_code: RoleCode; project: string };

export function TeamPage() {
  const { t } = useI18n();
  const auth = useAuth();
  const canAssign = auth.can("projects", true);
  const [assignFor, setAssignFor] = useState<Person | null>(null);
  const [msg, setMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const { data, error, loading, reload } = useLoad(async () => {
    const [roles, members, projects] = await Promise.all([
      supabase.from("user_roles").select("user_id, role:roles!inner(id, code, is_staff), profile:profiles!user_roles_user_id_fkey(full_name, email, is_active)").is("revoked_at", null).eq("roles.is_staff", true),
      supabase.from("project_members").select("id, project_id, user_id, role:roles(code)"),
      supabase.from("projects").select("id, code, name").order("code", { ascending: false }),
    ]);
    const proj = new Map((must(projects) as Array<{ id: string; code: string; name: string }>).map((p) => [p.id, `${p.code} · ${p.name}`]));
    const people = new Map<string, Person>();
    for (const r of must(roles) as unknown as Array<{ user_id: string; role: { id: string; code: RoleCode }; profile: { full_name: string; email: string; is_active: boolean } | null }>) {
      if (!r.profile?.is_active) continue;
      const p = people.get(r.user_id) ?? { id: r.user_id, name: r.profile.full_name, email: r.profile.email, roles: [] };
      p.roles.push({ id: r.role.id, code: r.role.code });
      people.set(r.user_id, p);
    }
    const assignments = (must(members) as unknown as Array<{ id: string; project_id: string; user_id: string; role: { code: RoleCode } | null }>)
      .map((m) => ({ id: m.id, project_id: m.project_id, user_id: m.user_id, role_code: m.role?.code ?? "employee", project: proj.get(m.project_id) ?? "—" } as Assignment));
    return { people: [...people.values()].sort((a, b) => a.name.localeCompare(b.name)), assignments, projects: [...proj.entries()].map(([id, label]) => ({ id, label })) };
  });

  const byUser = useMemo(() => {
    const m = new Map<string, Assignment[]>();
    for (const a of data?.assignments ?? []) m.set(a.user_id, [...(m.get(a.user_id) ?? []), a]);
    return m;
  }, [data]);

  async function remove(a: Assignment) {
    if (!window.confirm(t.staffPortal.removeAssignmentConfirm)) return;
    const { error: e } = await supabase.from("project_members").delete().eq("id", a.id);
    setMsg(e ? { tone: "error", text: e.message } : { tone: "success", text: t.portalAdmin.saved });
    await reload();
  }

  return (
    <div>
      <PageHeader title={t.staffPortal.teamTitle} subtitle={t.staffPortal.teamSubtitle} actions={<LiveBadge />} />
      {msg && <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      {error && <div className="mb-4"><Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert></div>}
      {loading && !data ? <Spinner /> : (
        <DataTable rows={data?.people ?? []} rowKey={(r) => r.id} searchPlaceholder={t.staffPortal.searchPeople}
          columns={[
            { key: "name", label: t.common.name, primary: true, render: (r) => (
              <div className="min-w-0"><p className="font-medium text-neutral-900">{r.name}</p><p className="truncate text-xs text-neutral-500">{r.email}</p></div>
            ), value: (r) => `${r.name} ${r.email}` },
            { key: "roles", label: t.staffPortal.roles, value: (r) => r.roles.map((x) => t.roles[x.code]).join(", "), render: (r) => (
              <div className="flex flex-wrap gap-1">{r.roles.map((x) => <Badge key={x.code}>{t.roles[x.code]}</Badge>)}</div>
            ) },
            { key: "projects", label: t.staffPortal.assignedProjects, value: (r) => (byUser.get(r.id) ?? []).map((a) => a.project).join(", "), render: (r) => {
              const list = byUser.get(r.id) ?? [];
              return list.length === 0 ? <span className="text-xs text-neutral-400">—</span> : (
                <ul className="space-y-1">
                  {list.map((a) => (
                    <li key={a.id} className="flex items-center gap-1 text-xs">
                      <span className="truncate">{a.project}</span><Badge>{t.roles[a.role_code]}</Badge>
                      {canAssign && <button onClick={() => remove(a)} className="rounded p-0.5 text-red-600 hover:bg-red-50" aria-label={t.staffPortal.removeAssignment}><Trash2 className="h-3.5 w-3.5" /></button>}
                    </li>
                  ))}
                </ul>
              );
            } },
            { key: "assign", label: t.common.actions, value: () => "", render: (r) => canAssign && r.roles.some((x) => PROJECT_ROLES.includes(x.code)) ? (
              <Button size="sm" variant="secondary" onClick={() => setAssignFor(r)}><UserPlus className="h-4 w-4" /> {t.staffPortal.assign}</Button>
            ) : null },
          ]}
          filters={[{ key: "roles", label: t.staffPortal.roles, options: PROJECT_ROLES.map((c) => ({ value: c, label: t.roles[c] })), match: (r, v) => r.roles.some((x) => x.code === v) }]}
          emptyTitle={t.common.noResults} />
      )}
      {assignFor && data && <AssignModal person={assignFor} projects={data.projects} onClose={() => setAssignFor(null)}
        onSaved={async () => { setAssignFor(null); setMsg({ tone: "success", text: t.portalAdmin.saved }); await reload(); }} />}
    </div>
  );
}

function AssignModal({ person, projects, onClose, onSaved }: { person: Person; projects: Array<{ id: string; label: string }>; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n();
  const roles = person.roles.filter((r) => PROJECT_ROLES.includes(r.code));
  const [project, setProject] = useState("");
  const [role, setRole] = useState(roles[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { error: err } = await supabase.from("project_members").insert({ project_id: project, user_id: person.id, role_id: role });
    setBusy(false);
    if (err) return setError(err.code === "23505" ? t.staffPortal.alreadyAssigned : err.message);
    onSaved();
  }

  return (
    <Modal open onClose={onClose} title={`${t.staffPortal.assign} · ${person.name}`}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="assign-form" loading={busy}><Plus className="h-4 w-4" /> {t.staffPortal.assign}</Button></>}>
      <form id="assign-form" onSubmit={submit} className="grid gap-4">
        {error && <Alert tone="error">{error}</Alert>}
        <Field label={t.common.project} htmlFor="as-project">
          <Select id="as-project" required value={project} onChange={(e) => setProject(e.target.value)}>
            <option value="">{t.staffPortal.chooseProject}</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </Select>
        </Field>
        <Field label={t.staffPortal.projectRole} htmlFor="as-role">
          <Select id="as-role" required value={role} onChange={(e) => setRole(e.target.value)}>
            {roles.map((r) => <option key={r.id} value={r.id}>{t.roles[r.code]}</option>)}
          </Select>
        </Field>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- finance (read-only)

export function ManagerFinancePage() {
  const { t } = useI18n();
  const [tab, setTab] = useState<"invoices" | "payments" | "projects">("invoices");
  return (
    <div>
      <PageHeader title={t.staffPortal.financeViewTitle} subtitle={t.staffPortal.financeViewSubtitle} actions={<><LiveBadge /><Badge tone="blue">{t.staffPortal.viewOnly}</Badge></>} />
      <Tabs tabs={[
        { key: "invoices", label: t.finance.tabInvoices },
        { key: "payments", label: t.finance.tabPayments },
        { key: "projects", label: t.staffPortal.projectFinancesTitle },
      ]} value={tab} onChange={setTab} />
      {tab === "invoices" && <InvoicesView />}
      {tab === "payments" && <PaymentsView />}
      {tab === "projects" && <ProjectFinancesView linkBase="/manager/projects" />}
    </div>
  );
}
