// Engineering portal (/engineering): site engineer (phone-first), quantity surveyor (BOQ) and architect (drawings).
// The owner and general manager see every tab; Finance reads the BOQ and variations. Every rule is enforced
// again by the database (RLS, triggers and functions in migration 1100), so these pages only hide what a role cannot use.
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, NavLink } from "react-router-dom";
import {
  AlertTriangle, Camera, CheckCircle2, ClipboardList, CloudSun, Download, Eye, EyeOff, FilePlus2, FileText, HardHat,
  Loader2, Lock, MessageSquare, Pencil, Plus, Send, Share2, Trash2, Upload, UserPlus, Users,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/auth/AuthProvider";
import { fmt, useI18n } from "@/i18n";
import { cn, formatDate, notPast } from "@/lib/format";
import { exportCsv, exportPdf } from "@/lib/export";
import { useCompany } from "@/features/settings/CompanySettings";
import { Alert, Badge, Button, EmptyState, Field, Input, PageHeader, Spinner } from "@/components/ui";
import { LiveBadge, Modal, ProgressBar, Section, Select, StatCard, StatusBadge, Textarea } from "@/components/blocks";
import { must, useLoad } from "@/owner/useQuery";
import { PhotosPanel, compressImage, openSigned, safeName, setShared } from "@/owner/projectAdmin";
import { LineEditor, unitLabel, type Line } from "./supplyUi";
import { UNITS, type Item } from "./supply";
import {
  engRights, loadEngStages, loadStockItems, todayIso, uidShort, useEngProject, type EngProject, type EngStage,
} from "./engineering";

type Msg = { tone: "success" | "error"; text: string } | null;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------------------------------------------------------------- shared pieces

function EngTabs() {
  const { t } = useI18n();
  const r = engRights(useAuth());
  const tabs = [
    { to: "/engineering", label: t.nav.myProjects, end: true, show: true },
    { to: "/engineering/log", label: t.nav.siteLog, show: r.site },
    { to: "/engineering/progress", label: t.nav.progress, show: r.site },
    { to: "/engineering/photos", label: t.nav.sitePhotos, show: r.site },
    { to: "/engineering/materials", label: t.nav.materials, show: r.site },
    { to: "/engineering/labour", label: t.nav.labour, show: r.site },
    { to: "/engineering/issues", label: t.nav.snags, show: r.site },
    { to: "/engineering/boq", label: t.nav.boq, show: r.boqRead },
    { to: "/engineering/variations", label: t.nav.variations, show: r.boqRead },
    { to: "/engineering/boq-actual", label: t.nav.boqActual, show: r.boqRead },
    { to: "/engineering/drawings", label: t.nav.drawings, show: r.design },
  ].filter((x) => x.show);
  return (
    <div className="-mx-4 mb-5 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <nav className="inline-flex min-w-full gap-1 border-b border-neutral-200" aria-label={t.nav.engineering}>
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

/** Page frame: header, tabs and the project picker; children get the chosen project. */
function EngPage({ title, subtitle, children, actions, onlyActive }: {
  title: string; subtitle?: string; actions?: (p: EngProject) => ReactNode; onlyActive?: boolean; children: (p: EngProject) => ReactNode;
}) {
  const { t } = useI18n();
  const { projects, current, select, loading, error } = useEngProject(onlyActive);
  return (
    <div>
      <PageHeader title={title} subtitle={subtitle} actions={<LiveBadge />} />
      <EngTabs />
      {error && <Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert>}
      {loading && !projects.length ? <Spinner /> : !current ? (
        <EmptyState icon={<HardHat className="h-8 w-8" />} title={t.eng.noProjects} body={t.eng.noProjectsBody} />
      ) : (
        <>
          <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
            <div className="w-full sm:max-w-md">
              <label htmlFor="eng-project" className="mb-1 block text-xs font-semibold uppercase tracking-wide text-neutral-500">{t.common.project}</label>
              <Select id="eng-project" value={current.id} onChange={(e) => select(e.target.value)}>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
              </Select>
            </div>
            {actions && <div className="flex flex-wrap gap-2">{actions(current)}</div>}
          </div>
          {children(current)}
        </>
      )}
    </div>
  );
}

function MsgBox({ msg }: { msg: Msg }) {
  return msg ? <div className="mb-4"><Alert tone={msg.tone}>{msg.text}</Alert></div> : null;
}

/** Signed URLs for private photo files (1 hour). */
function useSignedUrls(paths: string[]) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const key = paths.join("|");
  useEffect(() => {
    if (!paths.length) return;
    supabase.storage.from("project-photos").createSignedUrls(paths, 3600).then(({ data }) =>
      setUrls(Object.fromEntries((data ?? []).filter((x) => x.signedUrl).map((x) => [x.path as string, x.signedUrl]))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return urls;
}

async function uploadPhoto(projectId: string, file: File) {
  const blob = await compressImage(file);
  const path = `${projectId}/${Date.now()}-${uidShort()}.jpg`;
  const up = await supabase.storage.from("project-photos").upload(path, blob, { contentType: blob.type || "image/jpeg" });
  if (up.error) throw new Error(up.error.message);
  return path;
}

function Thumbs({ paths }: { paths: string[] }) {
  const urls = useSignedUrls(paths);
  if (!paths.length) return null;
  return (
    // A wrapping grid (4 across, 3 on very small phones) so every photo fits the screen; no sideways scrolling.
    <div className="mt-2 grid grid-cols-3 gap-2 min-[380px]:grid-cols-4">
      {paths.map((p) => urls[p]
        ? <a key={p} href={urls[p]} target="_blank" rel="noreferrer" className="block min-w-0"><img src={urls[p]} alt="" loading="lazy" className="aspect-square w-full rounded-lg object-cover" /></a>
        : <div key={p} className="flex aspect-square w-full items-center justify-center rounded-lg bg-neutral-100"><Loader2 className="h-4 w-4 animate-spin text-neutral-400" /></div>)}
    </div>
  );
}

// ---------------------------------------------------------------- home: my projects

export function EngineeringHome() {
  const { t, locale } = useI18n();
  const auth = useAuth();
  const r = engRights(auth);
  const { projects, loading, error } = useEngProject();
  const name = auth.profile?.full_name?.split(" ")[0] ?? "";
  const links = [
    { to: "/engineering/log", label: t.eng.newLog, icon: ClipboardList, show: r.site },
    { to: "/engineering/progress", label: t.nav.progress, icon: CheckCircle2, show: r.site },
    { to: "/engineering/photos", label: t.nav.sitePhotos, icon: Camera, show: r.site },
    { to: "/engineering/issues", label: t.eng.newIssue, icon: AlertTriangle, show: r.site },
    { to: "/engineering/boq", label: t.nav.boq, icon: FileText, show: r.boqRead },
    { to: "/engineering/variations", label: t.nav.variations, icon: FilePlus2, show: r.boqRead },
    { to: "/engineering/drawings", label: t.nav.drawings, icon: FileText, show: r.design },
  ].filter((x) => x.show);
  return (
    <div>
      <PageHeader title={fmt(t.home.welcome, { name })} subtitle={t.eng.subtitle} actions={<LiveBadge />} />
      <EngTabs />
      {error && <Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert>}
      <div className="mb-5 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {links.slice(0, 4).map((l) => (
          <Link key={l.to} to={l.to} className="flex min-h-[64px] items-center gap-3 rounded-xl border border-neutral-200 bg-surface p-3 text-sm font-semibold text-neutral-800 shadow-card active:scale-[0.98]">
            <span className="rounded-lg bg-primary/10 p-2 text-primary"><l.icon className="h-5 w-5" /></span>{l.label}
          </Link>
        ))}
      </div>
      <Section title={t.nav.myProjects} flush>
        {loading && !projects.length ? <div className="p-4"><Spinner /></div> : !projects.length ? (
          <EmptyState icon={<HardHat className="h-8 w-8" />} title={t.eng.noProjects} body={t.eng.noProjectsBody} />
        ) : (
          <ul className="divide-y divide-neutral-100">
            {projects.map((p) => (
              <li key={p.id} className="p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-neutral-900">{p.name}</p>
                    <p className="text-xs text-neutral-500">{p.code}{p.location ? ` · ${p.location}` : ""}{p.manager_name ? ` · ${t.eng.manager}: ${p.manager_name}` : ""}</p>
                  </div>
                  <StatusBadge value={p.status} />
                </div>
                <div className="mt-3 flex items-center gap-3">
                  <div className="flex-1"><ProgressBar value={p.progress_pct} /></div>
                  <span className="w-10 text-right text-sm font-semibold tabular-nums">{p.progress_pct}%</span>
                </div>
                <p className="mt-1 text-xs text-neutral-600">
                  {t.eng.currentStage}: <span className="font-semibold">{p.current_stage ?? t.eng.allDone}</span>
                  {p.end_date ? ` · ${t.common.end}: ${formatDate(p.end_date, locale)}` : ""}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {r.site && <Link className="inline-flex min-h-[40px] items-center justify-center rounded-xl border border-primary/30 bg-primary-soft/50 px-3.5 text-sm font-semibold text-primary shadow-sm transition-colors hover:bg-primary-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary" to={`/engineering/log?p=${p.id}`}>{t.nav.siteLog}</Link>}
                  {r.site && <Link className="inline-flex min-h-[40px] items-center justify-center rounded-xl border border-primary/30 bg-primary-soft/50 px-3.5 text-sm font-semibold text-primary shadow-sm transition-colors hover:bg-primary-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary" to={`/engineering/progress?p=${p.id}`}>{t.nav.progress}</Link>}
                  {r.boqRead && <Link className="inline-flex min-h-[40px] items-center justify-center rounded-xl border border-primary/30 bg-primary-soft/50 px-3.5 text-sm font-semibold text-primary shadow-sm transition-colors hover:bg-primary-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary" to={`/engineering/boq?p=${p.id}`}>{t.nav.boq}</Link>}
                  {r.design && <Link className="inline-flex min-h-[40px] items-center justify-center rounded-xl border border-primary/30 bg-primary-soft/50 px-3.5 text-sm font-semibold text-primary shadow-sm transition-colors hover:bg-primary-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary" to={`/engineering/drawings?p=${p.id}`}>{t.nav.drawings}</Link>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------- daily site log

type Report = {
  id: string; report_date: string; weather: string | null; workers_present: number; progress: string; problems: string | null;
  photo_paths: string[]; visible_to_client: boolean; stage_id: string | null; author: { full_name: string } | null;
};
const WEATHERS = ["sunny", "cloudy", "rainy", "windy", "hot"] as const;

export function SiteLogPage() {
  const { t } = useI18n();
  return (
    <EngPage title={t.eng.logTitle} subtitle={t.eng.logSubtitle}>
      {(p) => <SiteLog project={p} />}
    </EngPage>
  );
}

function SiteLog({ project }: { project: EngProject }) {
  const { t, locale } = useI18n();
  const auth = useAuth();
  const r = engRights(auth);
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const { data, loading, reload } = useLoad(async () => must(await supabase.from("daily_reports")
    .select("id, report_date, weather, workers_present, progress, problems, photo_paths, visible_to_client, stage_id, author:profiles!daily_reports_author_id_fkey(full_name)")
    .eq("project_id", project.id).order("report_date", { ascending: false }).order("created_at", { ascending: false }).limit(60)) as unknown as Report[], [project.id]);
  const stages = useLoad(() => loadEngStages(project.id), [project.id]);

  async function toggle(rep: Report) {
    const res = await supabase.from("daily_reports").update({ visible_to_client: !rep.visible_to_client }).eq("id", rep.id);
    if (res.error) setMsg({ tone: "error", text: res.error.message }); else await reload();
  }

  return (
    <>
      <MsgBox msg={msg} />
      <Button className="mb-4 w-full sm:w-auto" onClick={() => setOpen(true)}><Plus className="h-4 w-4" /> {t.eng.newLog}</Button>
      {loading && !data ? <Spinner /> : !data?.length ? <EmptyState icon={<ClipboardList className="h-8 w-8" />} title={t.eng.noLogs} /> : (
        <ul className="space-y-3">
          {data.map((rep) => (
            <li key={rep.id} className="rounded-xl border border-neutral-200 bg-surface p-4 shadow-card">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-semibold text-neutral-900">{formatDate(rep.report_date, locale)}</p>
                  <p className="text-xs text-neutral-500">
                    {rep.weather ? `${(t.eng.weathers as Record<string, string>)[rep.weather] ?? rep.weather} · ` : ""}
                    {rep.workers_present} {t.eng.workers.toLowerCase()}
                    {rep.stage_id ? ` · ${stages.data?.find((s) => s.id === rep.stage_id)?.name ?? ""}` : ""}
                    {rep.author ? ` · ${fmt(t.eng.by, { name: rep.author.full_name })}` : ""}
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  <Badge tone={rep.visible_to_client ? "green" : "slate"}>{rep.visible_to_client ? t.portalAdmin.shownToClient : t.portalAdmin.hiddenFromClient}</Badge>
                  {r.canShare && (
                    <button onClick={() => toggle(rep)} className="rounded-lg p-1.5 text-neutral-500 hover:bg-neutral-100"
                      aria-label={rep.visible_to_client ? t.portalAdmin.hide : t.portalAdmin.show} title={rep.visible_to_client ? t.portalAdmin.hide : t.portalAdmin.show}>
                      {rep.visible_to_client ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  )}
                </div>
              </div>
              <p className="mt-2 whitespace-pre-line text-sm text-neutral-800">{rep.progress}</p>
              {rep.problems && <p className="mt-2 whitespace-pre-line rounded-lg bg-amber-50 p-2 text-sm text-amber-900"><AlertTriangle className="mr-1 inline h-4 w-4" />{rep.problems}</p>}
              <Thumbs paths={rep.photo_paths} />
            </li>
          ))}
        </ul>
      )}
      {open && <LogModal project={project} stages={stages.data ?? []} onClose={() => setOpen(false)}
        onSaved={async () => { setOpen(false); setMsg({ tone: "success", text: t.eng.logSaved }); await reload(); }} />}
    </>
  );
}

function LogModal({ project, stages, onClose, onSaved }: { project: EngProject; stages: EngStage[]; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n();
  const auth = useAuth();
  const [date, setDate] = useState(todayIso());
  const [weather, setWeather] = useState<string>("sunny");
  const [workers, setWorkers] = useState("");
  const firstStage = stages.find((s) => s.status === "in_progress");
  const [stage, setStage] = useState(firstStage?.id ?? "");
  // The stage's progress % in this log: the stage is set to it when the report is saved.
  const [pct, setPct] = useState(firstStage ? String(firstStage.progress_pct) : "");
  const [done, setDone] = useState("");
  const chosen = stages.find((s) => s.id === stage);
  const trackProgress = !!chosen && chosen.status !== "verified";
  const [problems, setProblems] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!auth.session) return;
    setBusy(true);
    setError(null);
    try {
      const paths: string[] = [];
      for (const f of files) paths.push(await uploadPhoto(project.id, f));
      const res = await supabase.from("daily_reports").insert({
        project_id: project.id, stage_id: stage || null, author_id: auth.session.user.id, report_date: date, weather,
        workers_present: Number(workers || 0), progress: done.trim(), problems: problems.trim() || null, photo_paths: paths,
        stage_progress_pct: trackProgress && pct !== "" ? Math.max(0, Math.min(100, Math.round(Number(pct)))) : null,
        client_id: crypto.randomUUID(),
      });
      if (res.error) throw new Error(res.error.message);
      onSaved();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={`${t.eng.newLog} · ${project.code}`}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="log-form" loading={busy}>{t.eng.saveLog}</Button></>}>
      <form id="log-form" onSubmit={submit} className="grid gap-4">
        {error && <Alert tone="error">{error}</Alert>}
        <div className="grid grid-cols-2 gap-3">
          <Field label={t.common.date} htmlFor="log-date"><Input id="log-date" type="date" required value={date} min={notPast()} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label={t.eng.workersCount} htmlFor="log-workers"><Input id="log-workers" type="number" min="0" max="999" inputMode="numeric" required value={workers} onChange={(e) => setWorkers(e.target.value)} /></Field>
        </div>
        <fieldset>
          <legend className="mb-1.5 text-sm font-semibold text-neutral-700"><CloudSun className="mr-1 inline h-4 w-4" />{t.eng.weather}</legend>
          <div className="flex flex-wrap gap-2">
            {WEATHERS.map((w) => (
              <button type="button" key={w} onClick={() => setWeather(w)} aria-pressed={weather === w}
                className={cn("min-h-[40px] rounded-full border px-3 text-sm font-semibold", weather === w ? "border-primary bg-primary text-white" : "border-neutral-300 text-neutral-700")}>
                {(t.eng.weathers as Record<string, string>)[w]}
              </button>
            ))}
          </div>
        </fieldset>
        {stages.length > 0 && (
          <Field label={`${t.eng.stage} (${t.common.optional})`} htmlFor="log-stage">
            <Select id="log-stage" value={stage} onChange={(e) => { setStage(e.target.value); setPct(String(stages.find((s) => s.id === e.target.value)?.progress_pct ?? "")); }}>
              <option value="">{t.eng.noStage}</option>
              {stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
        )}
        {trackProgress && (
          <Field label={t.eng.stageProgressPct} htmlFor="log-pct" hint={t.eng.stageProgressHint}>
            <Input id="log-pct" type="number" min="0" max="100" step="1" inputMode="numeric" required value={pct} onChange={(e) => setPct(e.target.value)} />
          </Field>
        )}
        <Field label={t.eng.workDone} htmlFor="log-done"><Textarea id="log-done" required rows={3} maxLength={2000} value={done} onChange={(e) => setDone(e.target.value)} /></Field>
        <Field label={`${t.eng.problems} (${t.common.optional})`} htmlFor="log-problems"><Textarea id="log-problems" rows={2} maxLength={2000} value={problems} onChange={(e) => setProblems(e.target.value)} /></Field>
        <Field label={t.eng.addPhotos} htmlFor="log-photos" hint={t.eng.photosHidden}>
          <Input id="log-photos" type="file" accept="image/*" capture="environment" multiple className="pt-1.5" onChange={(e) => setFiles(Array.from(e.target.files ?? []))} />
        </Field>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- stage progress

export function ProgressPage() {
  const { t } = useI18n();
  return (
    <EngPage title={t.eng.progressTitle} subtitle={t.eng.progressSubtitle}>
      {(p) => <StageProgress project={p} />}
    </EngPage>
  );
}

function StageProgress({ project }: { project: EngProject }) {
  const { t, locale } = useI18n();
  const { data, loading, reload } = useLoad(() => loadEngStages(project.id), [project.id]);
  const [edits, setEdits] = useState<Record<string, { pct: number; status: string }>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<Msg>(null);

  async function save(s: EngStage) {
    const e = edits[s.id];
    if (!e) return;
    setBusy(s.id);
    setMsg(null);
    const res = await supabase.rpc("set_stage_progress", { p_stage: s.id, p_pct: e.pct, p_status: e.status });
    setBusy(null);
    if (res.error) return setMsg({ tone: "error", text: res.error.message });
    setEdits(({ [s.id]: _, ...rest }) => rest);
    setMsg({ tone: "success", text: t.eng.progressSaved });
    await reload();
  }

  return (
    <>
      <MsgBox msg={msg} />
      <p className="mb-3 text-xs text-neutral-500">{t.eng.verifiedNote}</p>
      {loading && !data ? <Spinner /> : (
        <ul className="space-y-3">
          {(data ?? []).map((s) => {
            const e = edits[s.id] ?? { pct: s.progress_pct, status: s.status };
            const locked = s.status === "verified";
            const set = (patch: Partial<typeof e>) => setEdits((all) => ({ ...all, [s.id]: { ...e, ...patch } }));
            return (
              <li key={s.id} className="rounded-xl border border-neutral-200 bg-surface p-4 shadow-card">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-semibold text-neutral-900">{s.seq}. {s.name}</p>
                  <StatusBadge value={s.status} />
                </div>
                <p className="text-xs text-neutral-500">{s.planned_start ? formatDate(s.planned_start, locale) : "—"} → {s.planned_end ? formatDate(s.planned_end, locale) : "—"}</p>
                <div className="mt-3 flex items-center gap-3">
                  <input type="range" min={0} max={100} step={5} value={e.pct} disabled={locked} aria-label={t.common.progress}
                    onChange={(ev) => set({ pct: Number(ev.target.value), status: Number(ev.target.value) > 0 && e.status === "pending" ? "in_progress" : e.status })}
                    className="h-2 flex-1 accent-[rgb(var(--primary))]" />
                  <span className="w-12 text-right text-sm font-semibold tabular-nums">{e.pct}%</span>
                </div>
                {!locked && (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {(["pending", "in_progress", "done"] as const).map((st) => (
                      <button key={st} type="button" onClick={() => set({ status: st, pct: st === "done" ? 100 : e.pct })} aria-pressed={e.status === st}
                        className={cn("min-h-[40px] rounded-full border px-3 text-sm font-semibold", e.status === st ? "border-primary bg-primary text-white" : "border-neutral-300 text-neutral-700")}>
                        {t.status[st]}
                      </button>
                    ))}
                    <Button size="sm" className="ml-auto" disabled={!edits[s.id]} loading={busy === s.id} onClick={() => save(s)}>{t.eng.saveProgress}</Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

// ---------------------------------------------------------------- site photos

export function SitePhotosPage() {
  const { t } = useI18n();
  const r = engRights(useAuth());
  return (
    <EngPage title={t.eng.photosTitle} subtitle={t.eng.photosHidden}>
      {(p) => <PhotosPanel projectId={p.id} canShare={r.canShare} />}
    </EngPage>
  );
}

// ---------------------------------------------------------------- material requests

type MatRequest = {
  id: string; request_no: string | null; status: string; needed_by: string | null; notes: string | null; created_at: string;
  items: Array<{ id: string; inventory_item_id: string; quantity: number }>;
};

export function MaterialsPage() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [tick, setTick] = useState(0);
  return (
    <EngPage title={t.eng.materialsTitle} subtitle={t.eng.materialsSubtitle} onlyActive
      actions={() => <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" /> {t.eng.newRequest}</Button>}>
      {(p) => (
        <>
          <MsgBox msg={msg} />
          <MaterialList project={p} tick={tick} />
          {open && <MaterialModal project={p} onClose={() => setOpen(false)}
            onSaved={() => { setOpen(false); setTick((x) => x + 1); setMsg({ tone: "success", text: t.supply.requestSent }); }} />}
        </>
      )}
    </EngPage>
  );
}

function MaterialList({ project, tick }: { project: EngProject; tick: number }) {
  const { t, locale } = useI18n();
  const items = useLoad(loadStockItems);
  const { data, loading } = useLoad(async () => must(await supabase.from("material_requests")
    .select("id, request_no, status, needed_by, notes, created_at, items:request_items(id, inventory_item_id, quantity)")
    .eq("project_id", project.id).order("created_at", { ascending: false }).limit(50)) as MatRequest[], [project.id, tick]);
  const byId = useMemo(() => new Map((items.data ?? []).map((i) => [i.id, i])), [items.data]);
  if (loading && !data) return <Spinner />;
  if (!data?.length) return <EmptyState icon={<ClipboardList className="h-8 w-8" />} title={t.eng.noRequests} />;
  return (
    <ul className="space-y-3">
      {data.map((m) => (
        <li key={m.id} className="rounded-xl border border-neutral-200 bg-surface p-4 shadow-card">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="font-semibold text-neutral-900">{m.request_no ?? "—"}</p>
              <p className="text-xs text-neutral-500">{t.eng.requested} {formatDate(m.created_at, locale)}{m.needed_by ? ` · ${t.eng.neededBy} ${formatDate(m.needed_by, locale)}` : ""}</p>
            </div>
            <StatusBadge value={m.status} />
          </div>
          <ul className="mt-2 text-sm text-neutral-700">
            {m.items.map((l) => {
              const it = byId.get(l.inventory_item_id);
              return <li key={l.id}>• {it?.name ?? "…"} — <span className="tabular-nums">{Number(l.quantity).toLocaleString(locale)}</span> {it ? unitLabel(t, it.unit) : ""}</li>;
            })}
          </ul>
          {m.notes && <p className="mt-1 text-xs text-neutral-500">{m.notes}</p>}
        </li>
      ))}
    </ul>
  );
}

function MaterialModal({ project, onClose, onSaved }: { project: EngProject; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n();
  const items = useLoad(loadStockItems);
  const [lines, setLines] = useState<Line[]>([{ item_id: "", quantity: "" }]);
  const [neededBy, setNeededBy] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // LineEditor expects inventory items; site staff only get names and units (no costs).
  const asItems = (items.data ?? []).map((i) => ({ ...i, unit_cost: 0 })) as unknown as Item[];

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await supabase.rpc("create_purchase_request", {
      p_project: project.id, p_needed_by: neededBy || null, p_notes: notes,
      p_items: lines.map((l) => ({ item_id: l.item_id, quantity: Number(l.quantity) })),
    });
    setBusy(false);
    if (res.error) setError(res.error.message); else onSaved();
  }

  return (
    <Modal open wide onClose={onClose} title={`${t.eng.newRequest} · ${project.code}`}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="mat-form" loading={busy}>{t.supply.sendRequest}</Button></>}>
      <form id="mat-form" onSubmit={submit} className="grid gap-4">
        {error && <Alert tone="error">{error}</Alert>}
        <LineEditor lines={lines} setLines={setLines} items={asItems} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={`${t.eng.neededBy} (${t.common.optional})`} htmlFor="mat-needed"><Input id="mat-needed" type="date" min={todayIso()} value={neededBy} onChange={(e) => setNeededBy(e.target.value)} /></Field>
          <Field label={`${t.common.notes} (${t.common.optional})`} htmlFor="mat-notes"><Input id="mat-notes" maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- day-labourer attendance

type Labourer = { id: string; name: string; phone: string | null; trade: string | null; is_active: boolean };
type Att = { id: string; labourer_id: string; present: boolean };

export function LabourPage() {
  const { t } = useI18n();
  return (
    <EngPage title={t.eng.labourTitle} subtitle={t.eng.labourSubtitle} onlyActive>
      {(p) => <Labour project={p} />}
    </EngPage>
  );
}

function Labour({ project }: { project: EngProject }) {
  const { t } = useI18n();
  const auth = useAuth();
  const [date, setDate] = useState(todayIso());
  const [adding, setAdding] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const labourers = useLoad(async () => must(await supabase.from("eng_labourers").select("id, name, phone, trade, is_active").eq("is_active", true).order("name")) as Labourer[]);
  const att = useLoad(async () => must(await supabase.from("site_attendance").select("id, labourer_id, present")
    .eq("project_id", project.id).eq("work_date", date).not("labourer_id", "is", null)) as Att[], [project.id, date]);
  const byLab = useMemo(() => new Map((att.data ?? []).map((a) => [a.labourer_id, a])), [att.data]);

  async function mark(l: Labourer, present: boolean) {
    if (!auth.session) return;
    setBusy(l.id);
    setMsg(null);
    const cur = byLab.get(l.id);
    const res = cur
      ? await supabase.from("site_attendance").update({ present }).eq("id", cur.id)
      : await supabase.from("site_attendance").insert({ project_id: project.id, labourer_id: l.id, recorded_by: auth.session.user.id, work_date: date, present, client_id: crypto.randomUUID() });
    setBusy(null);
    if (res.error) setMsg({ tone: "error", text: res.error.message }); else await att.reload();
  }

  const presentCount = (att.data ?? []).filter((a) => a.present).length;
  return (
    <>
      <MsgBox msg={msg} />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Field label={t.common.date} htmlFor="lab-date"><Input id="lab-date" type="date" value={date} min={notPast()} onChange={(e) => setDate(e.target.value)} /></Field>
        <Badge tone="green" className="mb-2"><Users className="mr-1 inline h-3.5 w-3.5" />{fmt(t.eng.presentCount, { n: presentCount })}</Badge>
        <Button variant="secondary" className="ml-auto" onClick={() => setAdding(true)}><UserPlus className="h-4 w-4" /> {t.eng.addLabourer}</Button>
      </div>
      {labourers.loading && !labourers.data ? <Spinner /> : !labourers.data?.length ? <EmptyState icon={<Users className="h-8 w-8" />} title={t.eng.noLabourers} /> : (
        <ul className="divide-y divide-neutral-100 rounded-xl border border-neutral-200 bg-surface">
          {labourers.data.map((l) => {
            const a = byLab.get(l.id);
            return (
              <li key={l.id} className="flex items-center justify-between gap-2 p-3">
                <div className="min-w-0">
                  <p className="truncate font-semibold text-neutral-900">{l.name}</p>
                  <p className="text-xs text-neutral-500">{l.trade ?? "—"}{a ? "" : ` · ${t.eng.notMarked}`}</p>
                </div>
                <div className="flex gap-1.5">
                  <button disabled={busy === l.id} onClick={() => mark(l, true)} aria-pressed={a?.present === true}
                    className={cn("min-h-[44px] rounded-lg border px-3 text-sm font-semibold", a?.present === true ? "border-green-600 bg-green-600 text-white" : "border-neutral-300 text-neutral-700")}>{t.eng.present}</button>
                  <button disabled={busy === l.id} onClick={() => mark(l, false)} aria-pressed={a?.present === false}
                    className={cn("min-h-[44px] rounded-lg border px-3 text-sm font-semibold", a?.present === false ? "border-red-600 bg-red-600 text-white" : "border-neutral-300 text-neutral-700")}>{t.eng.absent}</button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {adding && <AddLabourer onClose={() => setAdding(false)} onSaved={async () => { setAdding(false); await labourers.reload(); }} />}
    </>
  );
}

function AddLabourer({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [trade, setTrade] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const res = await supabase.rpc("add_site_labourer", { p_name: name, p_phone: phone || null, p_trade: trade || null });
    setBusy(false);
    if (res.error) setError(res.error.message); else onSaved();
  }
  return (
    <Modal open onClose={onClose} title={t.eng.addLabourer}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="lab-form" loading={busy}>{t.app.save}</Button></>}>
      <form id="lab-form" onSubmit={submit} className="grid gap-3">
        {error && <Alert tone="error">{error}</Alert>}
        <Field label={t.eng.labourerName} htmlFor="lab-name"><Input id="lab-name" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={`${t.common.phone} (${t.common.optional})`} htmlFor="lab-phone"><Input id="lab-phone" type="tel" maxLength={30} value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
        <Field label={`${t.eng.trade} (${t.common.optional})`} htmlFor="lab-trade"><Input id="lab-trade" maxLength={40} value={trade} onChange={(e) => setTrade(e.target.value)} /></Field>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- issues / snags

type Issue = {
  id: string; title: string; description: string | null; location: string | null; status: "open" | "in_progress" | "fixed";
  photo_path: string | null; fixed_at: string | null; created_at: string; reporter: { full_name: string } | null;
};

export function IssuesPage() {
  const { t } = useI18n();
  return (
    <EngPage title={t.eng.issuesTitle} subtitle={t.eng.issuesSubtitle}>
      {(p) => <Issues project={p} />}
    </EngPage>
  );
}

function Issues({ project }: { project: EngProject }) {
  const { t, locale } = useI18n();
  const [filter, setFilter] = useState<"active" | "fixed" | "all">("active");
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const { data, loading, reload } = useLoad(async () => must(await supabase.from("site_issues")
    .select("id, title, description, location, status, photo_path, fixed_at, created_at, reporter:profiles!site_issues_reported_by_fkey(full_name)")
    .eq("project_id", project.id).order("created_at", { ascending: false })) as unknown as Issue[], [project.id]);
  const rows = (data ?? []).filter((i) => filter === "all" || (filter === "fixed" ? i.status === "fixed" : i.status !== "fixed"));
  const urls = useSignedUrls(rows.map((i) => i.photo_path).filter(Boolean) as string[]);

  async function setStatus(i: Issue, status: Issue["status"]) {
    const res = await supabase.from("site_issues").update({ status }).eq("id", i.id);
    if (res.error) setMsg({ tone: "error", text: res.error.message }); else await reload();
  }

  return (
    <>
      <MsgBox msg={msg} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {(["active", "fixed", "all"] as const).map((f) => (
          <button key={f} onClick={() => setFilter(f)} aria-pressed={filter === f}
            className={cn("min-h-[40px] rounded-full border px-3 text-sm font-semibold", filter === f ? "border-primary bg-primary text-white" : "border-neutral-300 text-neutral-700")}>
            {f === "active" ? `${t.status.open} / ${t.status.in_progress}` : f === "fixed" ? t.status.fixed : t.common.all}
          </button>
        ))}
        <Button className="ml-auto" onClick={() => setOpen(true)}><Plus className="h-4 w-4" /> {t.eng.newIssue}</Button>
      </div>
      {loading && !data ? <Spinner /> : !rows.length ? <EmptyState icon={<CheckCircle2 className="h-8 w-8" />} title={t.eng.noIssues} /> : (
        <ul className="space-y-3">
          {rows.map((i) => (
            <li key={i.id} className="flex gap-3 rounded-xl border border-neutral-200 bg-surface p-3 shadow-card">
              {i.photo_path && (urls[i.photo_path]
                ? <a href={urls[i.photo_path]} target="_blank" rel="noreferrer"><img src={urls[i.photo_path]} alt="" className="h-20 w-20 shrink-0 rounded-lg object-cover" /></a>
                : <div className="h-20 w-20 shrink-0 rounded-lg bg-neutral-100" />)}
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-2">
                  <p className="font-semibold text-neutral-900">{i.title}</p>
                  <StatusBadge value={i.status} />
                </div>
                <p className="text-xs text-neutral-500">{formatDate(i.created_at, locale)}{i.location ? ` · ${i.location}` : ""}{i.reporter ? ` · ${fmt(t.eng.by, { name: i.reporter.full_name })}` : ""}</p>
                {i.description && <p className="mt-1 text-sm text-neutral-700">{i.description}</p>}
                {i.fixed_at && <p className="mt-1 text-xs font-semibold text-green-700">{fmt(t.eng.fixedOn, { date: formatDate(i.fixed_at, locale) })}</p>}
                <div className="mt-2 flex flex-wrap gap-2">
                  {i.status === "open" && <Button size="sm" variant="secondary" onClick={() => setStatus(i, "in_progress")}>{t.eng.markInProgress}</Button>}
                  {i.status !== "fixed" && <Button size="sm" onClick={() => setStatus(i, "fixed")}><CheckCircle2 className="h-4 w-4" /> {t.eng.markFixed}</Button>}
                  {i.status === "fixed" && <Button size="sm" variant="ghost" onClick={() => setStatus(i, "open")}>{t.eng.reopen}</Button>}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {open && <IssueModal project={project} onClose={() => setOpen(false)} onSaved={async () => { setOpen(false); await reload(); }} />}
    </>
  );
}

function IssueModal({ project, onClose, onSaved }: { project: EngProject; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n();
  const auth = useAuth();
  const [title, setTitle] = useState("");
  const [location, setLocation] = useState("");
  const [description, setDescription] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!auth.session) return;
    setBusy(true);
    setError(null);
    try {
      const photo = file ? await uploadPhoto(project.id, file) : null;
      const res = await supabase.from("site_issues").insert({
        project_id: project.id, title: title.trim(), location: location.trim() || null, description: description.trim() || null,
        photo_path: photo, reported_by: auth.session.user.id,
      });
      if (res.error) throw new Error(res.error.message);
      onSaved();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open onClose={onClose} title={t.eng.newIssue}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="issue-form" loading={busy}>{t.app.save}</Button></>}>
      <form id="issue-form" onSubmit={submit} className="grid gap-3">
        {error && <Alert tone="error">{error}</Alert>}
        <Field label={t.eng.issueTitle} htmlFor="is-title"><Input id="is-title" required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label={`${t.eng.issueLocation} (${t.common.optional})`} htmlFor="is-loc"><Input id="is-loc" maxLength={80} value={location} onChange={(e) => setLocation(e.target.value)} /></Field>
        <Field label={`${t.common.description} (${t.common.optional})`} htmlFor="is-desc"><Textarea id="is-desc" rows={3} maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        <Field label={`${t.eng.photo} (${t.common.optional})`} htmlFor="is-photo">
          <Input id="is-photo" type="file" accept="image/*" capture="environment" className="pt-1.5" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- BOQ

type BoqItem = {
  id: string; section: string; description: string; unit: string; quantity: number; unit_price: number; amount: number;
  status: string; boq_version: number; inventory_item_id: string | null; stage_id: string | null;
};

export function BoqPage() {
  const { t } = useI18n();
  return (
    <EngPage title={t.eng.boqTitle} subtitle={t.eng.boqSubtitle}>
      {(p) => <Boq project={p} />}
    </EngPage>
  );
}

function groupBySection<T extends { section: string }>(rows: T[]) {
  const m = new Map<string, T[]>();
  for (const r of rows) m.set(r.section, [...(m.get(r.section) ?? []), r]);
  return [...m.entries()];
}

function Boq({ project }: { project: EngProject }) {
  const { t, locale } = useI18n();
  const { money } = useCompany();
  const r = engRights(useAuth());
  const [editing, setEditing] = useState<BoqItem | "new" | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);
  const { data, loading, reload } = useLoad(async () => {
    const [items, vars] = await Promise.all([
      supabase.from("boq_items").select("id, section, description, unit, quantity, unit_price, amount, status, boq_version, inventory_item_id, stage_id")
        .eq("project_id", project.id).neq("status", "superseded").order("section").order("created_at"),
      supabase.from("change_requests").select("id, variation_no, title, cost_impact").eq("project_id", project.id).eq("is_variation", true).in("status", ["approved", "applied"]),
    ]);
    const all = must(items) as BoqItem[];
    const version = Math.max(1, ...all.map((i) => i.boq_version));
    // Once a BOQ version is approved, the project's BOQ is locked (the database refuses edits).
    const locked = all.some((i) => i.status === "approved");
    return { items: all.filter((i) => i.boq_version === version), version, locked, variations: must(vars) as Array<{ id: string; variation_no: string; title: string; cost_impact: number }> };
  }, [project.id]);

  const total = (data?.items ?? []).reduce((s, i) => s + Number(i.amount), 0);
  const varTotal = (data?.variations ?? []).reduce((s, v) => s + Number(v.cost_impact ?? 0), 0);
  const groups = groupBySection(data?.items ?? []);
  const locked = !!data?.locked;
  const editable = r.boqWrite && !locked;
  const allApproved = !!data?.items.length && data.items.every((i) => i.status === "approved");

  const head = [t.eng.section, t.eng.item, t.common.unit, t.common.quantity, t.eng.rate, t.common.total];
  const exportRows = () => [
    ...(data?.items ?? []).map((i) => [i.section, i.description, unitLabel(t, i.unit), String(i.quantity), String(i.unit_price), String(i.amount)]),
    ["", t.eng.boqTotal, "", "", "", total.toFixed(2)],
    ...(data?.variations ?? []).map((v) => [t.nav.variations, `${v.variation_no} ${v.title}`, "", "", "", String(v.cost_impact)]),
    ["", t.eng.grandTotal, "", "", "", (total + varTotal).toFixed(2)],
  ];

  async function remove(i: BoqItem) {
    if (!window.confirm(t.eng.deleteItemConfirm)) return;
    const res = await supabase.from("boq_items").delete().eq("id", i.id);
    if (res.error) setMsg({ tone: "error", text: res.error.message }); else await reload();
  }
  async function submit() {
    if (!data) return;
    setBusy(true);
    setMsg(null);
    const res = await supabase.rpc("request_approval", {
      p_type: "boq", p_entity_table: "boq", p_entity_id: project.id, p_title: `BOQ v${data.version}: ${project.name}`,
      p_amount: null, p_ref_version: data.version, p_link: `/engineering/boq?p=${project.id}`,
    });
    setBusy(false);
    setMsg(res.error ? { tone: "error", text: res.error.message } : { tone: "success", text: t.eng.boqSent });
  }

  return (
    <>
      <MsgBox msg={msg} />
      {locked && (
        <div className="mb-4"><Alert tone="info">
          <p className="font-semibold">{t.eng.boqLocked}</p>
          <p className="mt-1">{t.eng.boqLockedHelp}</p>
          {r.boqWrite && <Link to={`/engineering/variations?p=${project.id}`} className="mt-2 inline-block font-medium text-primary hover:underline">{t.eng.goVariations} →</Link>}
        </Alert></div>
      )}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {data && <Badge tone="slate">{fmt(t.eng.version, { n: data.version })}</Badge>}
        {locked ? <Badge tone="green"><Lock className="mr-1 inline h-3 w-3" />{t.eng.boqLocked}</Badge>
          : !editable && <Badge tone="blue">{t.eng.readOnly}</Badge>}
        <div className="ml-auto flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" disabled={!data?.items.length} onClick={() => exportCsv(`boq-${project.code}`, head, exportRows())}><Download className="h-4 w-4" /> CSV</Button>
          <Button variant="secondary" size="sm" disabled={!data?.items.length} onClick={() => exportPdf(`${t.eng.boqTitle} — ${project.code} ${project.name}`, head, exportRows())}><FileText className="h-4 w-4" /> PDF</Button>
          {editable && <Button size="sm" variant="secondary" disabled={!data?.items.length || allApproved} loading={busy} onClick={submit}><Send className="h-4 w-4" /> {t.eng.submitBoq}</Button>}
          {editable && <Button size="sm" onClick={() => setEditing("new")}><Plus className="h-4 w-4" /> {t.eng.addItem}</Button>}
        </div>
      </div>
      {loading && !data ? <Spinner /> : !data?.items.length ? <EmptyState icon={<FileText className="h-8 w-8" />} title={t.eng.noBoq} /> : (
        <div className="space-y-4">
          {groups.map(([section, items]) => (
            <Section key={section} title={section} flush>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-neutral-50 text-left text-xs uppercase tracking-wide text-neutral-500">
                    <tr><th className="px-3 py-2">{t.eng.item}</th><th className="px-3 py-2">{t.common.unit}</th><th className="px-3 py-2 text-right">{t.common.quantity}</th>
                      <th className="px-3 py-2 text-right">{t.eng.rate}</th><th className="px-3 py-2 text-right">{t.common.total}</th><th className="px-3 py-2" /></tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-100">
                    {items.map((i) => (
                      <tr key={i.id}>
                        <td className="px-3 py-2">{i.description} {i.status !== "draft" && <StatusBadge value={i.status} />}</td>
                        <td className="px-3 py-2">{unitLabel(t, i.unit)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{Number(i.quantity).toLocaleString(locale)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{money(Number(i.unit_price))}</td>
                        <td className="px-3 py-2 text-right font-semibold tabular-nums">{money(Number(i.amount))}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-right">
                          {editable && i.status !== "approved" && (
                            <>
                              <button className="rounded p-1 text-neutral-500 hover:bg-neutral-100" aria-label={t.common.edit} onClick={() => setEditing(i)}><Pencil className="h-4 w-4" /></button>
                              {i.status === "draft" && <button className="rounded p-1 text-red-600 hover:bg-red-50" aria-label={t.common.delete} onClick={() => remove(i)}><Trash2 className="h-4 w-4" /></button>}
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                    <tr className="bg-neutral-50 font-semibold"><td className="px-3 py-2" colSpan={4}>{t.eng.sectionTotal}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{money(items.reduce((s, i) => s + Number(i.amount), 0))}</td><td /></tr>
                  </tbody>
                </table>
              </div>
            </Section>
          ))}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <StatCard label={t.eng.boqTotal} value={money(total)} />
            <StatCard label={t.eng.approvedVariations} value={money(varTotal)} tone="amber" />
            <StatCard label={t.eng.grandTotal} value={money(total + varTotal)} tone="green" />
          </div>
        </div>
      )}
      {editing && data && <BoqItemModal project={project} item={editing === "new" ? null : editing} version={data.version}
        sections={groups.map(([s]) => s)} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await reload(); }} />}
    </>
  );
}

const OTHER_ITEM = "__other__";

function BoqItemModal({ project, item, version, sections, onClose, onSaved }: {
  project: EngProject; item: BoqItem | null; version: number; sections: string[]; onClose: () => void; onSaved: () => void;
}) {
  const { t } = useI18n();
  const auth = useAuth();
  const stock = useLoad(loadStockItems);
  const stages = useLoad(() => loadEngStages(project.id), [project.id]);
  const [f, setF] = useState({
    section: item?.section ?? sections[0] ?? "", description: item?.description ?? "", unit: item?.unit ?? "m3",
    quantity: item ? String(item.quantity) : "", unit_price: item ? String(item.unit_price) : "",
    inventory_item_id: item?.inventory_item_id ?? "", stage_id: item?.stage_id ?? "",
  });
  const [custom, setCustom] = useState(!!item && !item.inventory_item_id); // typed-in item (labour, subcontract…) instead of a stock item
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!auth.session) return;
    if (!f.description.trim()) return setError(t.eng.chooseItem);
    setBusy(true);
    setError(null);
    const row = {
      section: f.section.trim() || "General", description: f.description.trim(), unit: f.unit, quantity: Number(f.quantity),
      unit_price: Number(f.unit_price), inventory_item_id: f.inventory_item_id || null, stage_id: f.stage_id || null,
    };
    const res = item
      ? await supabase.from("boq_items").update({ ...row, status: "draft" }).eq("id", item.id)
      : await supabase.from("boq_items").insert({ ...row, project_id: project.id, boq_version: version, prepared_by: auth.session.user.id });
    setBusy(false);
    if (res.error) setError(res.error.message); else onSaved();
  }

  return (
    <Modal open wide onClose={onClose} title={item ? t.eng.editItem : t.eng.addItem}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="boq-form" loading={busy}>{t.app.save}</Button></>}>
      <form id="boq-form" onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
        {error && <div className="sm:col-span-2"><Alert tone="error">{error}</Alert></div>}
        <Field label={t.eng.section} htmlFor="boq-section">
          <Input id="boq-section" list="boq-sections" required maxLength={60} value={f.section} onChange={set("section")} />
          <datalist id="boq-sections">{sections.map((s) => <option key={s} value={s} />)}</datalist>
        </Field>
        <Field label={`${t.eng.stage} (${t.common.optional})`} htmlFor="boq-stage">
          <Select id="boq-stage" value={f.stage_id} onChange={set("stage_id")}>
            <option value="">{t.eng.noStage}</option>
            {(stages.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
        <div className="sm:col-span-2">
          <Field label={t.eng.item} htmlFor="boq-item" hint={f.inventory_item_id ? t.eng.itemFromStock : undefined}>
            <Select id="boq-item" required value={f.inventory_item_id || (custom ? OTHER_ITEM : "")} onChange={(e) => {
              const v = e.target.value;
              if (v === OTHER_ITEM) { setCustom(true); setF((x) => ({ ...x, inventory_item_id: "", description: x.inventory_item_id ? "" : x.description })); return; }
              const it = stock.data?.find((x) => x.id === v);
              setCustom(false);
              setF((x) => ({ ...x, inventory_item_id: v, unit: it?.unit ?? x.unit, description: it?.name ?? "" }));
            }}>
              <option value="">{t.eng.chooseItem}</option>
              {(stock.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              <option value={OTHER_ITEM}>{t.eng.otherItem}</option>
            </Select>
          </Field>
        </div>
        {custom && (
          <div className="sm:col-span-2">
            <Field label={t.eng.itemName} htmlFor="boq-desc"><Input id="boq-desc" required maxLength={200} value={f.description} onChange={set("description")} /></Field>
          </div>
        )}
        <Field label={t.common.unit} htmlFor="boq-unit">
          <Select id="boq-unit" value={f.unit} onChange={set("unit")} disabled={!!f.inventory_item_id}>
            {[...new Set([...UNITS, "lump_sum", "day", f.unit])].map((u) => <option key={u} value={u}>{unitLabel(t, u)}</option>)}
          </Select>
        </Field>
        <Field label={t.common.quantity} htmlFor="boq-qty"><Input id="boq-qty" type="number" min="0" step="any" inputMode="decimal" required value={f.quantity} onChange={set("quantity")} /></Field>
        <Field label={t.eng.rate} htmlFor="boq-rate"><Input id="boq-rate" type="number" min="0" step="0.01" inputMode="decimal" required value={f.unit_price} onChange={set("unit_price")} /></Field>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- variations

type Variation = {
  id: string; variation_no: string | null; title: string; description: string; kind: string | null; cost_impact: number | null;
  days_impact: number | null; status: string; submitted_at: string | null; created_at: string;
  lines: Array<{ id: string; section: string; description: string; unit: string; quantity: number; unit_price: number; amount: number }>;
};

export function VariationsPage() {
  const { t } = useI18n();
  return (
    <EngPage title={t.eng.variationsTitle} subtitle={t.eng.variationsSubtitle}>
      {(p) => <Variations project={p} />}
    </EngPage>
  );
}

function Variations({ project }: { project: EngProject }) {
  const { t, locale } = useI18n();
  const { money } = useCompany();
  const r = engRights(useAuth());
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const { data, loading, reload } = useLoad(async () => must(await supabase.from("change_requests")
    .select("id, variation_no, title, description, kind, cost_impact, days_impact, status, submitted_at, created_at, lines:variation_items(id, section, description, unit, quantity, unit_price, amount)")
    .eq("project_id", project.id).eq("is_variation", true).order("created_at", { ascending: false })) as Variation[], [project.id]);

  async function send(v: Variation) {
    setBusy(v.id);
    setMsg(null);
    const res = await supabase.rpc("submit_variation", { p_id: v.id });
    setBusy(null);
    if (res.error) setMsg({ tone: "error", text: res.error.message });
    else { setMsg({ tone: "success", text: t.eng.variationSent }); await reload(); }
  }
  async function remove(v: Variation) {
    if (!window.confirm(t.eng.deleteItemConfirm)) return;
    const res = await supabase.from("variation_items").delete().eq("change_request_id", v.id);
    if (res.error) setMsg({ tone: "error", text: res.error.message }); else await reload();
  }

  return (
    <>
      <MsgBox msg={msg} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {!r.boqWrite && <Badge tone="blue">{t.eng.readOnly}</Badge>}
        {r.boqWrite && <Button className="ml-auto" onClick={() => setOpen(true)}><Plus className="h-4 w-4" /> {t.eng.newVariation}</Button>}
      </div>
      {loading && !data ? <Spinner /> : !data?.length ? <EmptyState icon={<FilePlus2 className="h-8 w-8" />} title={t.eng.noVariations} /> : (
        <ul className="space-y-3">
          {data.map((v) => (
            <li key={v.id} className="rounded-xl border border-neutral-200 bg-surface p-4 shadow-card">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-semibold text-neutral-900">{v.variation_no} · {v.title}</p>
                  <p className="text-xs text-neutral-500">
                    {v.kind ? (t.eng.kinds as Record<string, string>)[v.kind] : ""} · {formatDate(v.created_at, locale)}
                    {v.submitted_at ? ` · ${fmt(t.eng.sentOn, { date: formatDate(v.submitted_at, locale) })}` : ""}
                    {v.days_impact ? ` · +${v.days_impact} ${t.common.days.toLowerCase()}` : ""}
                  </p>
                </div>
                <div className="text-right">
                  <StatusBadge value={v.status === "priced" ? "pending" : v.status === "open" ? "draft" : v.status} />
                  <p className="mt-1 font-semibold tabular-nums">{money(Number(v.cost_impact ?? 0))}</p>
                </div>
              </div>
              <p className="mt-2 text-sm text-neutral-700">{v.description}</p>
              {v.lines.length > 0 && (
                <ul className="mt-2 space-y-0.5 text-xs text-neutral-600">
                  {v.lines.map((l) => <li key={l.id}>• [{l.section}] {l.description} — {Number(l.quantity).toLocaleString(locale)} {unitLabel(t, l.unit)} × {money(Number(l.unit_price))} = <span className="font-semibold">{money(Number(l.amount))}</span></li>)}
                </ul>
              )}
              {r.boqWrite && v.status === "open" && (
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" loading={busy === v.id} disabled={!v.lines.length} onClick={() => send(v)}><Send className="h-4 w-4" /> {t.eng.submitVariation}</Button>
                  {v.lines.length > 0 && <Button size="sm" variant="ghost" onClick={() => remove(v)}><Trash2 className="h-4 w-4 text-red-600" /> {t.eng.lines}</Button>}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {open && <VariationModal project={project} onClose={() => setOpen(false)} onSaved={async () => { setOpen(false); await reload(); }} />}
    </>
  );
}

type VarLine = { section: string; description: string; unit: string; quantity: string; unit_price: string };

function VariationModal({ project, onClose, onSaved }: { project: EngProject; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n();
  const { money } = useCompany();
  const auth = useAuth();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [kind, setKind] = useState("added");
  const [days, setDays] = useState("");
  const [lines, setLines] = useState<VarLine[]>([{ section: "", description: "", unit: "m2", quantity: "", unit_price: "" }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const total = lines.reduce((s, l) => s + Number(l.quantity || 0) * Number(l.unit_price || 0), 0);
  const setLine = (i: number, patch: Partial<VarLine>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!auth.session) return;
    setBusy(true);
    setError(null);
    // The id is made here: the new row is read back by its access rule only after the request.
    const id = crypto.randomUUID();
    const cr = await supabase.from("change_requests").insert({
      id, project_id: project.id, requested_by: auth.session.user.id, title: title.trim(), description: description.trim(),
      kind, days_impact: days ? Number(days) : null, is_variation: true,
    });
    if (cr.error) { setBusy(false); return setError(cr.error.message); }
    const li = await supabase.from("variation_items").insert(lines.map((l) => ({
      change_request_id: id, section: l.section.trim() || "General", description: l.description.trim(), unit: l.unit,
      quantity: Number(l.quantity), unit_price: Number(l.unit_price),
    })));
    setBusy(false);
    if (li.error) setError(li.error.message); else onSaved();
  }

  return (
    <Modal open wide onClose={onClose} title={`${t.eng.newVariation} · ${project.code}`}
      footer={<><span className="mr-auto self-center text-sm font-semibold">{t.common.total}: {money(total)}</span>
        <Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="var-form" loading={busy}>{t.app.save}</Button></>}>
      <form id="var-form" onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
        {error && <div className="sm:col-span-2"><Alert tone="error">{error}</Alert></div>}
        <div className="sm:col-span-2"><Field label={t.common.name} htmlFor="var-title"><Input id="var-title" required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} /></Field></div>
        <Field label={t.eng.kind} htmlFor="var-kind">
          <Select id="var-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
            {Object.entries(t.eng.kinds).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        <Field label={`${t.eng.days} (${t.common.optional})`} htmlFor="var-days"><Input id="var-days" type="number" min="0" max="999" value={days} onChange={(e) => setDays(e.target.value)} /></Field>
        <div className="sm:col-span-2"><Field label={t.common.description} htmlFor="var-desc"><Textarea id="var-desc" required rows={2} maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} /></Field></div>
        <div className="space-y-2 sm:col-span-2">
          <p className="text-sm font-semibold text-neutral-700">{t.eng.lines}</p>
          <p className="text-xs text-neutral-500">{t.eng.omittedHint}</p>
          {lines.map((l, i) => (
            <div key={i} className="grid grid-cols-12 gap-2 rounded-xl border border-neutral-100 p-2">
              <Input className="col-span-12 sm:col-span-3" placeholder={t.eng.section} aria-label={t.eng.section} maxLength={60} value={l.section} onChange={(e) => setLine(i, { section: e.target.value })} />
              <Input className="col-span-12 sm:col-span-4" required placeholder={t.eng.item} aria-label={t.eng.item} maxLength={200} value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} />
              <Select className="col-span-4 sm:col-span-1" aria-label={t.common.unit} value={l.unit} onChange={(e) => setLine(i, { unit: e.target.value })}>
                {[...UNITS, "lump_sum", "day"].map((u) => <option key={u} value={u}>{unitLabel(t, u)}</option>)}
              </Select>
              <Input className="col-span-3 sm:col-span-2" type="number" step="any" required placeholder={t.common.quantity} aria-label={t.common.quantity} value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} />
              <Input className="col-span-3 sm:col-span-1" type="number" min="0" step="0.01" required placeholder={t.eng.rate} aria-label={t.eng.rate} value={l.unit_price} onChange={(e) => setLine(i, { unit_price: e.target.value })} />
              <Button type="button" variant="ghost" size="sm" className="col-span-2 sm:col-span-1" disabled={lines.length === 1} aria-label={t.common.delete}
                onClick={() => setLines(lines.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4 text-red-600" /></Button>
            </div>
          ))}
          <Button type="button" variant="secondary" size="sm" onClick={() => setLines([...lines, { section: lines[lines.length - 1]?.section ?? "", description: "", unit: "m2", quantity: "", unit_price: "" }])}>
            <Plus className="h-4 w-4" /> {t.eng.addLine}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- BOQ vs actual

type ActualLine = { section: string; description: string; unit: string; is_material: boolean; planned_qty: number; planned_cost: number; actual_qty: number; actual_cost: number };
type Actual = { lines: ActualLine[]; budget: number; boq_total: number; variations_total: number; materials_sent: number; actual_cost: number };

export function BoqActualPage() {
  const { t } = useI18n();
  return (
    <EngPage title={t.eng.actualTitle} subtitle={t.eng.actualSubtitle}>
      {(p) => <BoqActual project={p} />}
    </EngPage>
  );
}

function BoqActual({ project }: { project: EngProject }) {
  const { t, locale } = useI18n();
  const { money } = useCompany();
  const { data, loading, error } = useLoad(async () => must(await supabase.rpc("boq_vs_actual", { p_project: project.id })) as Actual, [project.id]);
  if (error) return <Alert tone="error">{fmt(t.common.loadError, { msg: error })}</Alert>;
  if (loading && !data) return <Spinner />;
  if (!data) return null;
  const n = (v: number) => Number(v).toLocaleString(locale, { maximumFractionDigits: 2 });
  const head = [t.eng.section, t.eng.item, t.common.unit, `${t.eng.planned} (${t.common.quantity})`, `${t.eng.actual} (${t.common.quantity})`, `${t.eng.planned} (${t.eng.cost})`, `${t.eng.actual} (${t.eng.cost})`];
  const rows = data.lines.map((l) => [l.section === "Not in BOQ" ? t.eng.notInBoq : l.section, l.description, unitLabel(t, l.unit), n(l.planned_qty), n(l.actual_qty), String(l.planned_cost), String(l.actual_cost)]);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <StatCard label={t.eng.budget} value={money(Number(data.budget))} />
        <StatCard label={t.eng.boqTotal} value={money(Number(data.boq_total))} tone="blue" />
        <StatCard label={t.eng.approvedVariations} value={money(Number(data.variations_total))} tone="amber" />
        <StatCard label={t.eng.materialsSent} value={money(Number(data.materials_sent))} />
        <StatCard label={t.eng.projectCost} value={money(Number(data.actual_cost))}
          tone={Number(data.actual_cost) > Number(data.boq_total) + Number(data.variations_total) ? "red" : "green"} />
      </div>
      <Section title={t.eng.actualTitle} flush actions={
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" onClick={() => exportCsv(`boq-vs-actual-${project.code}`, head, rows)}><Download className="h-4 w-4" /> CSV</Button>
          <Button size="sm" variant="secondary" onClick={() => exportPdf(`${t.eng.actualTitle} — ${project.code}`, head, rows)}><FileText className="h-4 w-4" /> PDF</Button>
        </div>}>
        {!data.lines.length ? <EmptyState title={t.eng.noBoq} /> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-neutral-50 text-left text-xs uppercase tracking-wide text-neutral-500">
                <tr><th className="px-3 py-2">{t.eng.item}</th><th className="px-3 py-2 text-right">{t.eng.planned}</th><th className="px-3 py-2 text-right">{t.eng.actual}</th>
                  <th className="px-3 py-2">{t.common.progress}</th><th className="px-3 py-2 text-right">{t.eng.planned} ({t.eng.cost})</th><th className="px-3 py-2 text-right">{t.eng.actual} ({t.eng.cost})</th></tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {data.lines.map((l, i) => {
                  const pct = l.planned_qty > 0 ? Math.round((l.actual_qty / l.planned_qty) * 100) : l.actual_qty > 0 ? 100 : 0;
                  const over = l.planned_qty > 0 && l.actual_qty > l.planned_qty;
                  return (
                    <tr key={i}>
                      <td className="px-3 py-2"><p className="font-medium">{l.description}</p><p className="text-xs text-neutral-500">{l.section === "Not in BOQ" ? t.eng.notInBoq : l.section}</p></td>
                      <td className="px-3 py-2 text-right tabular-nums">{n(l.planned_qty)} {unitLabel(t, l.unit)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{l.is_material ? `${n(l.actual_qty)} ${unitLabel(t, l.unit)}` : "—"}</td>
                      <td className="min-w-[120px] px-3 py-2">{l.is_material && <div className="flex items-center gap-2"><div className="flex-1"><ProgressBar value={Math.min(pct, 100)} tone={over ? "red" : "brand"} /></div><span className={cn("text-xs tabular-nums", over && "font-semibold text-red-600")}>{pct}%</span></div>}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{money(Number(l.planned_cost))}</td>
                      <td className={cn("px-3 py-2 text-right tabular-nums", Number(l.actual_cost) > Number(l.planned_cost) && "font-semibold text-red-600")}>{l.is_material ? money(Number(l.actual_cost)) : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------- drawings

type Drawing = {
  id: string; title: string; discipline: string | null; drawing_status: "draft" | "for_review" | "approved"; current_version: number; updated_at: string;
  versions: Array<{ id: string; version_no: number; storage_path: string; file_name: string; created_at: string; note: string | null }>;
  access: Array<{ role: { code: string } | null }>;
};
type Comment = { id: string; body: string; version_no: number | null; created_at: string; author: { full_name: string } | null };

export function DrawingsPage() {
  const { t } = useI18n();
  const [upload, setUpload] = useState(false);
  const [tick, setTick] = useState(0);
  return (
    <EngPage title={t.eng.drawingsTitle} subtitle={t.eng.drawingsSubtitle}
      actions={() => <Button onClick={() => setUpload(true)}><Upload className="h-4 w-4" /> {t.eng.newDrawing}</Button>}>
      {(p) => (
        <>
          <Drawings project={p} tick={tick} />
          {upload && <DrawingUpload project={p} onClose={() => setUpload(false)} onSaved={() => { setUpload(false); setTick((x) => x + 1); }} />}
        </>
      )}
    </EngPage>
  );
}

function Drawings({ project, tick }: { project: EngProject; tick: number }) {
  const { t, locale } = useI18n();
  const r = engRights(useAuth());
  const [msg, setMsg] = useState<Msg>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [versionFor, setVersionFor] = useState<Drawing | null>(null);
  const { data, loading, reload } = useLoad(async () => must(await supabase.from("documents")
    .select("id, title, discipline, drawing_status, current_version, updated_at, versions:document_versions(id, version_no, storage_path, file_name, created_at, note), access:document_access(role:roles(code))")
    .eq("project_id", project.id).eq("category", "drawing").order("updated_at", { ascending: false })) as unknown as Drawing[], [project.id, tick]);

  const shared = (d: Drawing) => d.access.some((a) => a.role?.code === "client");
  async function setStatus(d: Drawing, s: Drawing["drawing_status"]) {
    setMsg(null);
    const res = await supabase.from("documents").update({ drawing_status: s }).eq("id", d.id);
    if (res.error) setMsg({ tone: "error", text: res.error.message }); else await reload();
  }
  async function toggleShare(d: Drawing) {
    setMsg(null);
    try { await setShared(d.id, !shared(d)); await reload(); } catch (e) { setMsg({ tone: "error", text: errText(e) }); }
  }

  return (
    <>
      <MsgBox msg={msg} />
      {loading && !data ? <Spinner /> : !data?.length ? <EmptyState icon={<FileText className="h-8 w-8" />} title={t.eng.noDrawings} /> : (
        <ul className="space-y-3">
          {data.map((d) => {
            const versions = [...d.versions].sort((a, b) => b.version_no - a.version_no);
            const latest = versions[0];
            return (
              <li key={d.id} className="rounded-xl border border-neutral-200 bg-surface p-4 shadow-card">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold text-neutral-900">{d.title} <span className="text-xs font-normal text-neutral-500">v{d.current_version}</span></p>
                    <p className="text-xs text-neutral-500">{d.discipline ? (t.eng.disciplines as Record<string, string>)[d.discipline] ?? d.discipline : "—"} · {formatDate(d.updated_at, locale)}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    <StatusBadge value={d.drawing_status} />
                    <Badge tone={shared(d) ? "green" : "slate"}>{shared(d) ? t.eng.sharedClient : t.eng.notShared}</Badge>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  {latest && <Button size="sm" variant="secondary" onClick={() => openSigned("documents", latest.storage_path)}><Download className="h-4 w-4" /> {latest.file_name}</Button>}
                  <Button size="sm" variant="secondary" onClick={() => setVersionFor(d)}><Upload className="h-4 w-4" /> {t.eng.newVersion}</Button>
                  {d.drawing_status === "draft" && <Button size="sm" variant="secondary" onClick={() => setStatus(d, "for_review")}><Send className="h-4 w-4" /> {t.eng.sendForReview}</Button>}
                  {d.drawing_status === "for_review" && !r.canShare && <Button size="sm" variant="ghost" onClick={() => setStatus(d, "draft")}>{t.eng.backToDraft}</Button>}
                  {r.canShare && d.drawing_status !== "approved" && <Button size="sm" onClick={() => setStatus(d, "approved")}><CheckCircle2 className="h-4 w-4" /> {t.eng.approve}</Button>}
                  {r.canShare && d.drawing_status !== "draft" && <Button size="sm" variant="ghost" onClick={() => setStatus(d, "draft")}>{t.eng.backToDraft}</Button>}
                  {d.drawing_status === "approved" && <Button size="sm" variant={shared(d) ? "ghost" : "primary"} onClick={() => toggleShare(d)}><Share2 className="h-4 w-4" /> {shared(d) ? t.eng.unshareClient : t.eng.shareClient}</Button>}
                  <Button size="sm" variant="ghost" onClick={() => setOpenId(openId === d.id ? null : d.id)}><MessageSquare className="h-4 w-4" /> {t.eng.comments}</Button>
                </div>
                {d.drawing_status !== "approved" && <p className="mt-2 text-xs text-neutral-500">{t.eng.shareOnlyApproved}</p>}
                {openId === d.id && (
                  <div className="mt-3 grid gap-4 border-t border-neutral-100 pt-3 sm:grid-cols-2">
                    <div>
                      <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-neutral-500">{t.eng.versions}</p>
                      <ul className="space-y-1 text-sm">
                        {versions.map((v) => (
                          <li key={v.id}><button className="text-left text-primary hover:underline" onClick={() => openSigned("documents", v.storage_path)}>v{v.version_no} · {v.file_name}</button>
                            <span className="text-xs text-neutral-500"> · {formatDate(v.created_at, locale)}{v.note ? ` · ${v.note}` : ""}</span></li>
                        ))}
                      </ul>
                    </div>
                    <DrawingComments drawing={d} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {versionFor && <DrawingUpload project={project} drawing={versionFor} onClose={() => setVersionFor(null)} onSaved={async () => { setVersionFor(null); await reload(); }} />}
    </>
  );
}

function DrawingComments({ drawing }: { drawing: Drawing }) {
  const { t, locale } = useI18n();
  const auth = useAuth();
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { data, reload } = useLoad(async () => must(await supabase.from("drawing_comments")
    .select("id, body, version_no, created_at, author:profiles!drawing_comments_author_id_fkey(full_name)")
    .eq("document_id", drawing.id).order("created_at")) as unknown as Comment[], [drawing.id]);
  async function send(e: FormEvent) {
    e.preventDefault();
    if (!auth.session || !body.trim()) return;
    const res = await supabase.from("drawing_comments").insert({ document_id: drawing.id, version_no: drawing.current_version, author_id: auth.session.user.id, body: body.trim() });
    if (res.error) return setError(res.error.message);
    setBody("");
    setError(null);
    await reload();
  }
  return (
    <div>
      <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-neutral-500">{t.eng.comments}</p>
      {!data?.length ? <p className="text-sm text-neutral-500">{t.eng.noComments}</p> : (
        <ul className="mb-2 space-y-2">
          {data.map((c) => (
            <li key={c.id} className="rounded-lg bg-neutral-50 p-2 text-sm">
              <p className="text-neutral-800">{c.body}</p>
              <p className="text-xs text-neutral-500">{c.author?.full_name ?? "—"} · v{c.version_no ?? "?"} · {formatDate(c.created_at, locale)}</p>
            </li>
          ))}
        </ul>
      )}
      {error && <div className="mb-2"><Alert tone="error">{error}</Alert></div>}
      <form onSubmit={send} className="flex gap-2">
        <Input aria-label={t.eng.addComment} placeholder={t.eng.addComment} maxLength={1000} value={body} onChange={(e) => setBody(e.target.value)} />
        <Button type="submit" size="sm" aria-label={t.eng.send}><Send className="h-4 w-4" /></Button>
      </form>
    </div>
  );
}

function DrawingUpload({ project, drawing, onClose, onSaved }: { project: EngProject; drawing?: Drawing; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n();
  const auth = useAuth();
  const [title, setTitle] = useState("");
  const [discipline, setDiscipline] = useState("architectural");
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!file || !auth.session) return;
    setBusy(true);
    setError(null);
    try {
      const userId = auth.session.user.id;
      // The id is made here: reading a just-inserted document back in the same request is refused by its access rule.
      const docId = drawing?.id ?? crypto.randomUUID();
      if (!drawing) {
        const ins = await supabase.from("documents").insert({ id: docId, project_id: project.id, title: title.trim(), category: "drawing", discipline, created_by: userId });
        if (ins.error) throw new Error(ins.error.message);
      }
      const version = (drawing?.current_version ?? 0) + 1;
      const path = `${docId}/${version}-${safeName(file.name)}`;
      const up = await supabase.storage.from("documents").upload(path, file, { contentType: file.type || undefined, upsert: false });
      if (up.error) throw new Error(up.error.message);
      const ver = await supabase.from("document_versions").insert({
        document_id: docId, version_no: version, storage_path: path, file_name: file.name, mime_type: file.type || null,
        size_bytes: file.size, uploaded_by: userId, note: note.trim() || null,
      });
      if (ver.error) throw new Error(ver.error.message);
      onSaved();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={drawing ? `${t.eng.newVersion} · ${drawing.title}` : t.eng.newDrawing}
      footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button type="submit" form="drw-form" loading={busy}><Upload className="h-4 w-4" /> {t.app.save}</Button></>}>
      <form id="drw-form" onSubmit={submit} className="grid gap-3">
        {error && <Alert tone="error">{error}</Alert>}
        {drawing ? <Alert tone="info">{t.eng.newVersionNote}</Alert> : (
          <>
            <Field label={t.common.name} htmlFor="drw-title"><Input id="drw-title" required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
            <Field label={t.eng.discipline} htmlFor="drw-disc">
              <Select id="drw-disc" value={discipline} onChange={(e) => setDiscipline(e.target.value)}>
                {Object.entries(t.eng.disciplines).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </Select>
            </Field>
          </>
        )}
        <Field label={t.eng.file} htmlFor="drw-file"><Input id="drw-file" type="file" required accept=".pdf,.dwg,.dxf,image/*" className="pt-1.5" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
        <Field label={`${t.common.notes} (${t.common.optional})`} htmlFor="drw-note"><Input id="drw-note" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </form>
    </Modal>
  );
}
