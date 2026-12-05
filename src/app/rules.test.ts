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
    expect(pathsFor(fakeAuth(["site_engineer"]))).toContain("/home");
  });
  it("landing page follows the role", () => {
    expect(homePathFor(["owner"])).toBe("/owner");
    expect(homePathFor(["general_manager", "finance"])).toBe("/manager");
    expect(homePathFor(["finance"])).toBe("/finance");
    expect(homePathFor(["client"])).toBe("/client");
    expect(homePathFor(["site_engineer"])).toBe("/home");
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
