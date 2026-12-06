import { describe, expect, it } from "vitest";
import { en } from "@/i18n/en";
import { so } from "@/i18n/so";
import { navItems } from "./nav";
import { ownerPathFallback } from "./guards";
import { homePathFor, type AuthContextValue, type RoleCode } from "@/auth/AuthProvider";

function keys(o: object, prefix = ""): string[] {
  return Object.entries(o).flatMap(([k, v]) => (typeof v === "string" ? [prefix + k] : keys(v, `${prefix}${k}.`)));
}

function fakeAuth(roles: RoleCode[], perms: string[] = []): AuthContextValue {
  return {
    status: "ready", session: null, profile: null, roles, permissions: perms.map((area) => ({ area, can_write: false, scope: "all" })),
    totpFactor: null, requireStaff2fa: false, blocked: null,
    isStaff: roles.some((r) => r !== "client"), isClient: roles.includes("client"),
    hasRole: (...c) => c.some((x) => roles.includes(x)),
    can: (a) => roles.includes("owner") || perms.includes(a),
    refresh: async () => {}, signOut: async () => {},
  };
}
const pathsFor = (a: AuthContextValue) => navItems.filter((i) => i.allow(a)).map((i) => i.path);

describe("translations", () => {
  it("Somali has exactly the same keys as English", () => {
    expect(keys(so).sort()).toEqual(keys(en).sort());
  });
  it("every menu item has a label", () => {
    for (const i of navItems) expect(en.nav[i.key]).toBeTruthy();
  });
});

describe("menu by role", () => {
  it("owner sees the whole owner portal including staff, audit and settings", () => {
    const p = pathsFor(fakeAuth(["owner"]));
    for (const x of ["/owner", "/owner/approvals", "/owner/staff", "/owner/audit", "/owner/settings", "/notifications"]) expect(p).toContain(x);
    expect(p).not.toContain("/home");
  });
  it("general manager sees the manager portal and nothing of the owner or finance portals", () => {
    const p = pathsFor(fakeAuth(["general_manager"], ["audit"]));
    for (const x of ["/manager", "/manager/projects", "/manager/requests", "/manager/approvals", "/manager/team", "/manager/finance"]) expect(p).toContain(x);
    expect(p.filter((x) => x.startsWith("/owner") || x.startsWith("/finance"))).toEqual([]);
    expect(p).not.toContain("/home");
  });
  it("finance sees the finance portal and nothing of the owner or manager portals", () => {
    const p = pathsFor(fakeAuth(["finance"]));
    for (const x of ["/finance", "/finance/invoices", "/finance/payments", "/finance/expenses", "/finance/projects", "/finance/reports"]) expect(p).toContain(x);
    expect(p.filter((x) => x.startsWith("/owner") || x.startsWith("/manager"))).toEqual([]);
    expect(p).not.toContain("/home");
  });
  it("the owner keeps the owner menu only (portal pages stay open to them by address)", () => {
    const p = pathsFor(fakeAuth(["owner"]));
    expect(p.filter((x) => x.startsWith("/finance") || x.startsWith("/manager"))).toEqual([]);
  });
  it("owner links in old notifications lead to the person's own portal", () => {
    const gm = fakeAuth(["general_manager"]), fin = fakeAuth(["finance"]), eng = fakeAuth(["site_engineer"]);
    expect(ownerPathFallback("/owner/approvals", gm)).toBe("/manager/approvals");
    expect(ownerPathFallback("/owner/projects/abc", gm)).toBe("/manager/projects/abc");
    expect(ownerPathFallback("/owner/staff", gm)).toBeNull();
    expect(ownerPathFallback("/owner/settings", gm)).toBeNull();
    expect(ownerPathFallback("/owner/approvals", fin)).toBe("/finance/expenses");
    expect(ownerPathFallback("/owner/staff", fin)).toBeNull();
    expect(ownerPathFallback("/owner", eng)).toBeNull();
  });
  it("other staff and clients see no owner screens", () => {
    for (const roles of [["site_engineer"], ["employee"], ["client"]] as RoleCode[][]) {
      const p = pathsFor(fakeAuth(roles));
      expect(p.filter((x) => x.startsWith("/owner"))).toEqual([]);
      expect(p).toContain("/notifications");
    }
    expect(pathsFor(fakeAuth(["client"]))).toContain("/client");
    expect(pathsFor(fakeAuth(["employee"]))).toContain("/home");
  });
  it("landing page follows the role", () => {
    expect(homePathFor(["owner"])).toBe("/owner");
    expect(homePathFor(["general_manager", "finance"])).toBe("/manager");
    expect(homePathFor(["finance"])).toBe("/finance");
    expect(homePathFor(["client"])).toBe("/client");
    expect(homePathFor(["site_engineer"])).toBe("/engineering");
    expect(homePathFor(["employee"])).toBe("/home");
    expect(homePathFor(["procurement"])).toBe("/procurement");
    expect(homePathFor(["storekeeper"])).toBe("/inventory");
  });
});

describe("procurement and inventory portals", () => {
  const supply = (x: string) => x.startsWith("/procurement") || x.startsWith("/inventory");
  it("procurement gets its portal plus a read-only inventory entry", () => {
    const p = pathsFor(fakeAuth(["procurement"]));
    for (const x of ["/procurement", "/procurement/requests", "/procurement/orders", "/procurement/suppliers", "/inventory"]) expect(p).toContain(x);
    expect(p).not.toContain("/inventory/movements");
    expect(p.filter((x) => x.startsWith("/owner") || x.startsWith("/finance") || x.startsWith("/manager"))).toEqual([]);
    expect(p).not.toContain("/home");
  });
  it("the storekeeper gets the inventory portal plus read-only purchase orders", () => {
    const p = pathsFor(fakeAuth(["storekeeper"]));
    for (const x of ["/inventory", "/inventory/items", "/inventory/movements", "/inventory/projects", "/procurement/orders"]) expect(p).toContain(x);
    expect(p).not.toContain("/procurement/suppliers");
    expect(p).not.toContain("/home");
  });
  it("the general manager and Finance get one read-only entry each; Finance also gets payables", () => {
    const gm = pathsFor(fakeAuth(["general_manager"])), fin = pathsFor(fakeAuth(["finance"]));
    expect(gm.filter(supply).sort()).toEqual(["/inventory", "/procurement"]);
    expect(fin.filter(supply).sort()).toEqual(["/inventory", "/procurement"]);
    expect(fin).toContain("/finance/payables");
  });
  it("the owner reaches both live portals from the owner menu; clients and site staff see neither", () => {
    expect(pathsFor(fakeAuth(["owner"])).filter(supply).sort()).toEqual(["/inventory", "/procurement"]);
    expect(pathsFor(fakeAuth(["client"])).filter(supply)).toEqual([]);
    expect(pathsFor(fakeAuth(["site_engineer"])).filter(supply)).toEqual([]);
  });
  it("the route guard lets in only the five supply roles", async () => {
    const { access } = await import("./nav");
    for (const r of ["owner", "procurement", "storekeeper", "general_manager", "finance"] as RoleCode[]) expect(access.supplyPortal(fakeAuth([r]))).toBe(true);
    for (const r of ["client", "site_engineer", "hr", "marketing", "employee"] as RoleCode[]) expect(access.supplyPortal(fakeAuth([r]))).toBe(false);
  });
});

describe("HR portal", () => {
  const hrPaths = (x: string) => x.startsWith("/hr");
  it("HR gets the whole HR portal and lands on it", () => {
    const p = pathsFor(fakeAuth(["hr"]));
    for (const x of ["/hr", "/hr/employees", "/hr/attendance", "/hr/leave", "/hr/payroll", "/hr/advances", "/account"]) expect(p).toContain(x);
    expect(p.filter((x) => x.startsWith("/owner") || x.startsWith("/finance") || x.startsWith("/manager"))).toEqual([]);
    expect(p).not.toContain("/home");
    expect(homePathFor(["hr"])).toBe("/hr");
  });
  it("the general manager gets one read-only HR entry and no payroll", async () => {
    const { access } = await import("./nav");
    const gm = fakeAuth(["general_manager"]);
    expect(pathsFor(gm).filter(hrPaths)).toEqual(["/hr"]);
    expect(access.hrPortal(gm)).toBe(true);
    expect(access.hrPayroll(gm)).toBe(false);
  });
  it("Finance pays payroll from its own portal and never opens the HR portal", async () => {
    const { access } = await import("./nav");
    const fin = fakeAuth(["finance"]);
    expect(pathsFor(fin)).toContain("/finance/payroll");
    expect(pathsFor(fin).filter(hrPaths)).toEqual([]);
    expect(access.hrPortal(fin)).toBe(false);
  });
  it("only owner, HR and the general manager pass the HR route guard; payroll only owner and HR", async () => {
    const { access } = await import("./nav");
    for (const r of ["owner", "hr", "general_manager"] as RoleCode[]) expect(access.hrPortal(fakeAuth([r]))).toBe(true);
    for (const r of ["finance", "client", "site_engineer", "employee", "procurement"] as RoleCode[]) expect(access.hrPortal(fakeAuth([r]))).toBe(false);
    for (const r of ["owner", "hr"] as RoleCode[]) expect(access.hrPayroll(fakeAuth([r]))).toBe(true);
    for (const r of ["general_manager", "finance", "employee"] as RoleCode[]) expect(access.hrPayroll(fakeAuth([r]))).toBe(false);
  });
  it("old owner links lead HR to the HR portal", () => {
    expect(ownerPathFallback("/owner/approvals", fakeAuth(["hr"]))).toBe("/hr/leave");
    expect(ownerPathFallback("/owner/staff", fakeAuth(["hr"]))).toBeNull();
  });
});

describe("engineering portal", () => {
  const engPaths = (x: string) => x.startsWith("/engineering");
  it("site engineers, QS and architects land on /engineering and see only their own tabs", () => {
    for (const r of ["site_engineer", "qs", "architect"] as RoleCode[]) expect(homePathFor([r])).toBe("/engineering");
    const eng = pathsFor(fakeAuth(["site_engineer"])).filter(engPaths);
    expect(eng).toEqual(expect.arrayContaining(["/engineering", "/engineering/log", "/engineering/progress", "/engineering/photos",
      "/engineering/materials", "/engineering/labour", "/engineering/issues"]));
    expect(eng.some((x) => /boq|variations|drawings/.test(x))).toBe(false);
    const qs = pathsFor(fakeAuth(["qs"])).filter(engPaths);
    expect(qs).toEqual(expect.arrayContaining(["/engineering/boq", "/engineering/variations", "/engineering/boq-actual"]));
    expect(qs.some((x) => /log|drawings|labour/.test(x))).toBe(false);
    const arch = pathsFor(fakeAuth(["architect"])).filter(engPaths);
    expect(arch).toEqual(["/engineering", "/engineering/drawings"]);
    for (const r of ["site_engineer", "qs", "architect"] as RoleCode[]) {
      const p = pathsFor(fakeAuth([r]));
      expect(p.filter((x) => /^\/(owner|manager|finance|hr|procurement|inventory)/.test(x))).toEqual([]);
      expect(p).not.toContain("/home");
    }
  });
  it("section guards follow the roles (no money pages for the site engineer or architect)", async () => {
    const { access } = await import("./nav");
    const can = (k: "engineeringPortal" | "engSite" | "engBoq" | "engDesign", r: RoleCode) => access[k](fakeAuth([r]));
    for (const r of ["owner", "general_manager", "site_engineer", "qs", "architect", "finance"] as RoleCode[]) expect(can("engineeringPortal", r)).toBe(true);
    for (const r of ["client", "hr", "procurement", "storekeeper", "marketing", "employee"] as RoleCode[]) expect(can("engineeringPortal", r)).toBe(false);
    expect(can("engSite", "site_engineer")).toBe(true);
    for (const r of ["qs", "architect", "finance"] as RoleCode[]) expect(can("engSite", r)).toBe(false);
    for (const r of ["qs", "finance", "general_manager", "owner"] as RoleCode[]) expect(can("engBoq", r)).toBe(true);
    for (const r of ["site_engineer", "architect"] as RoleCode[]) expect(can("engBoq", r)).toBe(false);
    expect(can("engDesign", "architect")).toBe(true);
    for (const r of ["site_engineer", "qs", "finance"] as RoleCode[]) expect(can("engDesign", r)).toBe(false);
  });
  it("owner, general manager and Finance get one engineering entry each", () => {
    expect(pathsFor(fakeAuth(["owner"])).filter(engPaths)).toEqual(["/engineering"]);
    expect(pathsFor(fakeAuth(["general_manager"])).filter(engPaths)).toEqual(["/engineering"]);
    expect(pathsFor(fakeAuth(["finance"])).filter(engPaths)).toEqual(["/engineering/boq"]);
  });
});

describe("marketing portal", () => {
  const mktPaths = (x: string) => x.startsWith("/marketing");
  it("marketing lands on /marketing and sees leads, listings and website content only", () => {
    expect(homePathFor(["marketing"])).toBe("/marketing");
    const p = pathsFor(fakeAuth(["marketing"]));
    expect(p.filter(mktPaths).sort()).toEqual(["/marketing", "/marketing/leads", "/marketing/listings", "/marketing/website"]);
    expect(p.filter((x) => /^\/(owner|manager|finance|hr|procurement|inventory|engineering)/.test(x))).toEqual([]);
    expect(p).not.toContain("/home");
  });
  it("owner and general manager get marketing entries; Finance and others none", () => {
    expect(pathsFor(fakeAuth(["owner"])).filter(mktPaths).sort()).toEqual(["/marketing", "/marketing/listings"]);
    expect(pathsFor(fakeAuth(["general_manager"])).filter(mktPaths)).toEqual(["/marketing"]);
    for (const r of ["finance", "hr", "procurement", "site_engineer", "client", "employee"] as RoleCode[]) {
      expect(pathsFor(fakeAuth([r])).filter(mktPaths)).toEqual([]);
    }
  });
  it("only owner, general manager and marketing pass the route guard", async () => {
    const { access } = await import("./nav");
    for (const r of ["owner", "general_manager", "marketing"] as RoleCode[]) expect(access.marketingPortal(fakeAuth([r]))).toBe(true);
    for (const r of ["finance", "accountant", "hr", "procurement", "storekeeper", "site_engineer", "qs", "architect", "client", "employee"] as RoleCode[]) {
      expect(access.marketingPortal(fakeAuth([r]))).toBe(false);
    }
  });
  it("old owner marketing links lead marketing to its portal", () => {
    expect(ownerPathFallback("/owner/marketing", fakeAuth(["marketing"]))).toBe("/marketing");
    expect(ownerPathFallback("/owner/real-estate", fakeAuth(["marketing"]))).toBe("/marketing/listings");
    expect(ownerPathFallback("/owner/finance", fakeAuth(["marketing"]))).toBeNull();
  });
});

describe("portals for accountant, project manager, site supervisor and real estate officer", () => {
  const portalRoots = /^\/(owner|manager|finance|hr|procurement|inventory|engineering|marketing)/;
  it("accountant lands in Finance, without payroll", async () => {
    const { access } = await import("./nav");
    expect(homePathFor(["accountant"])).toBe("/finance");
    const a = fakeAuth(["accountant"]);
    const p = pathsFor(a);
    expect(p).toContain("/finance");
    expect(p).toContain("/finance/invoices");
    expect(p).not.toContain("/finance/payroll");
    expect(p).not.toContain("/home");
    expect(access.financePortal(a)).toBe(true);
    expect(access.financePayroll(a)).toBe(false);
    expect(access.financePayroll(fakeAuth(["finance"]))).toBe(true);
  });
  it("project manager lands in the manager portal with projects and approvals only", async () => {
    const { access } = await import("./nav");
    expect(homePathFor(["project_manager"])).toBe("/manager");
    const a = fakeAuth(["project_manager"]);
    expect(pathsFor(a).filter((x) => portalRoots.test(x)).sort()).toEqual(["/manager", "/manager/approvals", "/manager/projects"]);
    expect(access.managerPortal(a)).toBe(true);
    expect(access.managerFull(a)).toBe(false);
    expect(access.managerFull(fakeAuth(["general_manager"]))).toBe(true);
    expect(pathsFor(a)).not.toContain("/home");
  });
  it("site supervisor gets the site engineer's engineering menu", async () => {
    const { access } = await import("./nav");
    expect(homePathFor(["site_supervisor"])).toBe("/engineering");
    const eng = (r: RoleCode) => pathsFor(fakeAuth([r])).filter((x) => x.startsWith("/engineering")).sort();
    // same menu, except Approvals: only site engineers decide step 1 of a stage completion
    expect(eng("site_supervisor")).toEqual(eng("site_engineer").filter((x) => x !== "/engineering/approvals"));
    expect(eng("site_supervisor")).toContain("/engineering/log");
    expect(access.engSite(fakeAuth(["site_supervisor"]))).toBe(true);
    expect(access.engBoq(fakeAuth(["site_supervisor"]))).toBe(false);
  });
  it("real estate officer sees listings and inquiries only", async () => {
    const { access } = await import("./nav");
    expect(homePathFor(["real_estate_officer"])).toBe("/marketing/listings");
    const a = fakeAuth(["real_estate_officer"]);
    expect(pathsFor(a).filter((x) => portalRoots.test(x)).sort()).toEqual(["/marketing/leads", "/marketing/listings"]);
    expect(access.marketingPortal(a)).toBe(true);
    expect(access.marketingFull(a)).toBe(false);
    expect(pathsFor(a)).not.toContain("/home");
  });
  it("only plain employees still land on the basic home page", () => {
    for (const r of ["accountant", "project_manager", "site_supervisor", "real_estate_officer"] as RoleCode[]) {
      expect(pathsFor(fakeAuth([r]))).not.toContain("/home");
    }
    expect(pathsFor(fakeAuth(["employee"]))).toContain("/home");
  });
  it("a project manager's old owner links lead to his portal", () => {
    expect(ownerPathFallback("/owner/approvals", fakeAuth(["project_manager"]))).toBe("/manager/approvals");
    expect(ownerPathFallback("/owner/projects/abc", fakeAuth(["project_manager"]))).toBe("/manager/projects/abc");
  });
});

describe("approvals, finance and roles (1400)", () => {
  it("roles without a portal are coming soon: only the plain employee", async () => {
    const { COMING_SOON_ROLES } = await import("./nav");
    expect(COMING_SOON_ROLES).toEqual(["employee"]);
    // every other staff role lands in a real portal
    for (const r of ["owner", "general_manager", "finance", "accountant", "hr", "procurement", "storekeeper", "project_manager",
      "site_engineer", "site_supervisor", "qs", "architect", "marketing", "real_estate_officer"] as RoleCode[]) {
      expect(homePathFor([r])).not.toBe("/home");
    }
    expect(homePathFor(["employee"])).toBe("/home");
  });
  it("step 1 of a stage completion is labelled 'Project manager or Site engineer'", async () => {
    const { stepLabel, isPmOrEngineerStep, OWNER_ONLY_TYPES } = await import("@/owner/approvalRules");
    expect(stepLabel(en, "stage_completion", "project_manager")).toBe("Project manager or Site engineer");
    expect(stepLabel(en, "material_request", "project_manager")).toBe(en.roles.project_manager);
    expect(stepLabel(en, "stage_completion", "owner")).toBe(en.roles.owner);
    expect(isPmOrEngineerStep("stage_completion", "project_manager")).toBe(true);
    expect(OWNER_ONLY_TYPES).toEqual(expect.arrayContaining(["stage_completion", "boq", "variation", "payroll"]));
  });
  it("site engineers get an Approvals page in the engineering portal; old owner links lead there", async () => {
    const { access } = await import("./nav");
    expect(pathsFor(fakeAuth(["site_engineer"]))).toContain("/engineering/approvals");
    expect(pathsFor(fakeAuth(["site_supervisor"]))).not.toContain("/engineering/approvals");
    expect(access.engApprovals(fakeAuth(["site_engineer"]))).toBe(true);
    expect(access.engApprovals(fakeAuth(["qs"]))).toBe(false);
    expect(ownerPathFallback("/owner/approvals", fakeAuth(["site_engineer"]))).toBe("/engineering/approvals");
  });
});
