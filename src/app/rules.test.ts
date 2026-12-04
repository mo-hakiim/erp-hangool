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
  });
});
