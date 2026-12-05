// Engineering portal data: who may do what (mirrors the database rules) and the shared loaders.
// Engineering roles read projects and stages only through the money-free views eng_projects / eng_stages.
import { useEffect, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { supabase } from "@/lib/supabase";
import type { AuthContextValue } from "@/auth/AuthProvider";
import { must, useLoad } from "@/owner/useQuery";

export type EngProject = {
  id: string; code: string; name: string; location: string | null; status: string; start_date: string | null; end_date: string | null;
  manager_name: string | null; progress_pct: number; current_stage: string | null; stage_count: number; is_assigned: boolean;
};
export type EngStage = {
  id: string; project_id: string; name: string; seq: number; planned_start: string | null; planned_end: string | null;
  actual_start: string | null; completed_at: string | null; progress_pct: number; status: string;
};
export type StockItem = { id: string; sku: string | null; name: string; unit: string };

/** Page access. The database checks every action again; these only decide what is shown. */
export function engRights(a: AuthContextValue) {
  const mgmt = a.hasRole("owner", "general_manager");
  return {
    mgmt,
    site: mgmt || a.hasRole("site_engineer"),
    boqRead: mgmt || a.hasRole("qs", "finance"),
    boqWrite: mgmt || a.hasRole("qs"),
    design: mgmt || a.hasRole("architect"),
    /** Only the owner and general manager show photos / logs to the client and approve drawings. */
    canShare: mgmt,
  };
}

export async function loadEngProjects(): Promise<EngProject[]> {
  return must(await supabase.from("eng_projects")
    .select("id, code, name, location, status, start_date, end_date, manager_name, progress_pct, current_stage, stage_count, is_assigned")
    .order("code")) as EngProject[];
}

export async function loadEngStages(projectId: string): Promise<EngStage[]> {
  return must(await supabase.from("eng_stages")
    .select("id, project_id, name, seq, planned_start, planned_end, actual_start, completed_at, progress_pct, status")
    .eq("project_id", projectId).order("seq")) as EngStage[];
}

export async function loadStockItems(): Promise<StockItem[]> {
  return must(await supabase.from("eng_stock_items").select("id, sku, name, unit").order("name")) as StockItem[];
}

const KEY = "hangool_eng_project";

/**
 * The project the page is about: ?p=<id> in the address, else the last one used, else the first.
 * Site engineers only ever get their assigned projects (the view filters them).
 */
export function useEngProject(onlyActive = false) {
  const [params, setParams] = useSearchParams();
  const list = useLoad(loadEngProjects);
  const projects = useMemo(() => (list.data ?? []).filter((p) => !onlyActive || ["design", "boq", "active", "on_hold"].includes(p.status)), [list.data, onlyActive]);
  const wanted = params.get("p") ?? (typeof localStorage !== "undefined" ? localStorage.getItem(KEY) : null);
  const current = projects.find((p) => p.id === wanted) ?? projects[0] ?? null;
  useEffect(() => {
    if (current) try { localStorage.setItem(KEY, current.id); } catch { /* private mode */ }
  }, [current]);
  const select = (id: string) => {
    const next = new URLSearchParams(params);
    next.set("p", id);
    setParams(next, { replace: true });
  };
  return { projects, current, select, loading: list.loading, error: list.error };
}

export const todayIso = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};

export const uidShort = () => Math.random().toString(36).slice(2, 10);
