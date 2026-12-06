// Approval step rules shared by the Approvals page and the rules tests. The database decides; these only
// choose what to show.
import type { RoleCode } from "@/auth/AuthProvider";

/** Final owner steps the general manager never decides, whatever his approval limit. */
export const OWNER_ONLY_TYPES = ["payroll", "stage_completion", "boq", "variation"];

/** Step 1 of a stage completion: a project manager or site engineer of the project (or the general manager). */
export function isPmOrEngineerStep(type: string, role: RoleCode | string | undefined | null) {
  return type === "stage_completion" && role === "project_manager";
}

type StepText = { roles: Record<string, string>; approvals: { pmOrEngineer: string } };

export function stepLabel(t: StepText, type: string, role: RoleCode | string) {
  return isPmOrEngineerStep(type, role) ? t.approvals.pmOrEngineer : (t.roles[role] ?? role);
}
