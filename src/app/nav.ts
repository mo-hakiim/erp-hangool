import type { LucideIcon } from "lucide-react";
import {
  LayoutDashboard, HardHat, CheckSquare, Wallet, Users, ShoppingCart, Boxes, UserCheck, Building2,
  Megaphone, MessagesSquare, BarChart3, FileText, Bell, ShieldCheck, ScrollText, Settings, Home, UserCircle,
  Receipt, HandCoins, PiggyBank, UsersRound, ClipboardList, FileText as FileTextIcon, Truck, ArrowLeftRight, MapPinned, Landmark,
  CalendarCheck, CalendarOff, Globe, Target, BadgeDollarSign, Banknote, Ruler, Camera, ClipboardCheck, PencilRuler, Construction, Calculator, FilePlus2, TriangleAlert,
} from "lucide-react";
import { useLocation } from "react-router-dom";
import type { AuthContextValue, RoleCode } from "@/auth/AuthProvider";
import type { Dictionary } from "@/i18n/en";

/** Who may open a page. Used by the sidebar (hide) and the route guard (block). */
export type Access = (a: AuthContextValue) => boolean;

/** Roles that have no portal yet: shown as "Coming soon" and cannot be given (roles.has_portal in the database). */
export const COMING_SOON_ROLES: RoleCode[] = ["employee"];

const ownerOnly: Access = (a) => a.hasRole("owner");
export const access = {
  everyone: (() => true) as Access,
  staff: ((a) => a.isStaff) as Access,
  ownerOnly,
  /** Pages of a portal: its own role, and the owner (who has full access everywhere). */
  financePortal: ((a) => a.hasRole("owner", "finance", "accountant")) as Access,
  /** Payroll inside the Finance portal: Finance and the owner only (the accountant has no payroll access). */
  financePayroll: ((a) => a.hasRole("owner", "finance")) as Access,
  managerPortal: ((a) => a.hasRole("owner", "general_manager", "project_manager")) as Access,
  /** Company-wide manager pages (team, finance view, client requests): not for the project manager. */
  managerFull: ((a) => a.hasRole("owner", "general_manager")) as Access,
  /** Procurement and Inventory: their own role writes; the owner, general manager, Finance and the other store role read. */
  supplyPortal: ((a) => a.hasRole("owner", "procurement", "storekeeper", "general_manager", "finance")) as Access,
  /** Menus: the owner keeps the owner menu, so the portal menus are only for the portal's role. */
  financeMenu: ((a) => a.hasRole("finance", "accountant") && !a.hasRole("owner")) as Access,
  financePayrollMenu: ((a) => a.hasRole("finance") && !a.hasRole("owner")) as Access,
  managerMenu: ((a) => a.hasRole("general_manager") && !a.hasRole("owner")) as Access,
  /** Project manager (without a wider role): dashboard, his projects and the approvals he may decide. */
  pmMenu: ((a) => a.hasRole("project_manager") && !a.hasRole("owner", "general_manager")) as Access,
  procurementMenu: ((a) => a.hasRole("procurement") && !a.hasRole("owner", "general_manager", "finance")) as Access,
  inventoryMenu: ((a) => a.hasRole("storekeeper") && !a.hasRole("owner", "general_manager", "finance", "procurement")) as Access,
  /** The general manager and Finance get one read-only entry for each of the two portals. */
  supplyViewMenu: ((a) => a.hasRole("general_manager", "finance") && !a.hasRole("owner")) as Access,
  /** HR portal: HR and the owner edit; the general manager reads (employees without salaries, attendance, leave). */
  hrPortal: ((a) => a.hasRole("owner", "hr", "general_manager")) as Access,
  /** Payroll and advances: HR and the owner only (never the general manager). */
  hrPayroll: ((a) => a.hasRole("owner", "hr")) as Access,
  hrMenu: ((a) => a.hasRole("hr") && !a.hasRole("owner", "general_manager", "finance", "procurement", "storekeeper")) as Access,
  /** Engineering portal. Section guards below; the database limits the site engineer to his projects and hides money. */
  engineeringPortal: ((a) => a.hasRole("owner", "general_manager", "site_engineer", "site_supervisor", "qs", "architect", "finance")) as Access,
  engSite: ((a) => a.hasRole("owner", "general_manager", "site_engineer", "site_supervisor")) as Access,
  engBoq: ((a) => a.hasRole("owner", "general_manager", "qs", "finance")) as Access,
  engDesign: ((a) => a.hasRole("owner", "general_manager", "architect")) as Access,
  /** Approvals in the engineering portal: site engineers decide step 1 of stage completions on their projects. */
  engApprovals: ((a) => a.hasRole("owner", "general_manager", "site_engineer")) as Access,
  engApprovalsMenu: ((a) => a.hasRole("site_engineer") && !a.hasRole("owner", "general_manager", "project_manager")) as Access,
  siteMenu: ((a) => a.hasRole("site_engineer", "site_supervisor") && !a.hasRole("owner", "general_manager")) as Access,
  qsMenu: ((a) => a.hasRole("qs") && !a.hasRole("owner", "general_manager")) as Access,
  architectMenu: ((a) => a.hasRole("architect") && !a.hasRole("owner", "general_manager")) as Access,
  engineeringMenu: ((a) => a.hasRole("site_engineer", "site_supervisor", "qs", "architect") && !a.hasRole("owner", "general_manager")) as Access,
  /** Marketing portal: marketing writes leads, listings and website content; the general manager and owner too. */
  marketingPortal: ((a) => a.hasRole("owner", "general_manager", "marketing", "real_estate_officer")) as Access,
  /** Dashboard and website content: not for the real estate officer (listings and inquiries only). */
  marketingFull: ((a) => a.hasRole("owner", "general_manager", "marketing")) as Access,
  realEstateMenu: ((a) => a.hasRole("real_estate_officer") && !a.hasRole("owner", "general_manager", "marketing")) as Access,
  marketingMenu: ((a) => a.hasRole("marketing") && !a.hasRole("owner", "general_manager")) as Access,
  financeBoqMenu: ((a) => a.hasRole("finance") && !a.hasRole("owner", "general_manager", "qs")) as Access,
  otherStaff: ((a) => a.isStaff && !a.hasRole("owner", "general_manager", "finance", "procurement", "storekeeper", "hr", "site_engineer", "site_supervisor", "qs", "architect", "marketing", "accountant", "project_manager", "real_estate_officer")) as Access,
  clientOnly: ((a) => a.isClient && !a.isStaff) as Access,
};

/** "/manager" on manager pages, "/finance" on Finance pages, "/owner" otherwise: lets the shared project screens link inside their portal. */
export function usePortalBase() {
  const p = useLocation().pathname;
  return p.startsWith("/manager") ? "/manager" : p.startsWith("/finance") ? "/finance" : "/owner";
}

export type NavItem = {
  key: keyof Dictionary["nav"];
  path: string;
  icon: LucideIcon;
  allow: Access;
  group: "main" | "business" | "admin";
};

export const navItems: NavItem[] = [
  // Owner / CEO portal (owner only; the general manager and finance have their own portals)
  { key: "overview", path: "/owner", icon: LayoutDashboard, allow: ownerOnly, group: "main" },
  { key: "projects", path: "/owner/projects", icon: HardHat, allow: ownerOnly, group: "main" },
  { key: "approvals", path: "/owner/approvals", icon: CheckSquare, allow: ownerOnly, group: "main" },
  { key: "finance", path: "/owner/finance", icon: Wallet, allow: ownerOnly, group: "business" },
  { key: "clients", path: "/owner/clients", icon: Users, allow: ownerOnly, group: "business" },
  { key: "procurement", path: "/procurement", icon: ShoppingCart, allow: ownerOnly, group: "business" },
  { key: "inventory", path: "/inventory", icon: Boxes, allow: ownerOnly, group: "business" },
  { key: "hr", path: "/hr", icon: UserCheck, allow: ownerOnly, group: "business" },
  { key: "engineering", path: "/engineering", icon: Construction, allow: ownerOnly, group: "business" },
  { key: "realEstate", path: "/marketing/listings", icon: Building2, allow: ownerOnly, group: "business" },
  { key: "marketing", path: "/marketing", icon: Megaphone, allow: ownerOnly, group: "business" },
  { key: "reports", path: "/owner/reports", icon: BarChart3, allow: ownerOnly, group: "business" },
  { key: "documents", path: "/owner/documents", icon: FileText, allow: ownerOnly, group: "business" },
  { key: "requests", path: "/owner/requests", icon: MessagesSquare, allow: ownerOnly, group: "main" },
  { key: "staff", path: "/owner/staff", icon: ShieldCheck, allow: ownerOnly, group: "admin" },
  { key: "audit", path: "/owner/audit", icon: ScrollText, allow: ownerOnly, group: "admin" },
  { key: "settings", path: "/owner/settings", icon: Settings, allow: ownerOnly, group: "admin" },
  // Finance portal
  { key: "dashboard", path: "/finance", icon: LayoutDashboard, allow: access.financeMenu, group: "main" },
  { key: "invoices", path: "/finance/invoices", icon: Receipt, allow: access.financeMenu, group: "main" },
  { key: "payments", path: "/finance/payments", icon: HandCoins, allow: access.financeMenu, group: "main" },
  { key: "expenses", path: "/finance/expenses", icon: Wallet, allow: access.financeMenu, group: "main" },
  { key: "projectFinances", path: "/finance/projects", icon: PiggyBank, allow: access.financeMenu, group: "business" },
  { key: "payables", path: "/finance/payables", icon: Landmark, allow: access.financeMenu, group: "main" },
  { key: "payroll", path: "/finance/payroll", icon: Banknote, allow: access.financePayrollMenu, group: "main" },
  { key: "reports", path: "/finance/reports", icon: BarChart3, allow: access.financeMenu, group: "business" },
  // General manager portal
  { key: "dashboard", path: "/manager", icon: LayoutDashboard, allow: access.managerMenu, group: "main" },
  { key: "projects", path: "/manager/projects", icon: HardHat, allow: access.managerMenu, group: "main" },
  { key: "requests", path: "/manager/requests", icon: MessagesSquare, allow: access.managerMenu, group: "main" },
  { key: "approvals", path: "/manager/approvals", icon: CheckSquare, allow: access.managerMenu, group: "main" },
  { key: "team", path: "/manager/team", icon: UsersRound, allow: access.managerMenu, group: "business" },
  { key: "financeView", path: "/manager/finance", icon: Wallet, allow: access.managerMenu, group: "business" },
  { key: "hrView", path: "/hr", icon: UserCheck, allow: access.managerMenu, group: "business" },
  { key: "engineering", path: "/engineering", icon: Construction, allow: access.managerMenu, group: "business" },
  { key: "marketing", path: "/marketing", icon: Megaphone, allow: access.managerMenu, group: "business" },
  { key: "boqView", path: "/engineering/boq", icon: Calculator, allow: access.financeBoqMenu, group: "business" },
  // Project manager: the manager portal, limited to his own projects
  { key: "dashboard", path: "/manager", icon: LayoutDashboard, allow: access.pmMenu, group: "main" },
  { key: "projects", path: "/manager/projects", icon: HardHat, allow: access.pmMenu, group: "main" },
  { key: "approvals", path: "/manager/approvals", icon: CheckSquare, allow: access.pmMenu, group: "main" },
  // HR portal (HR officer)
  { key: "dashboard", path: "/hr", icon: LayoutDashboard, allow: access.hrMenu, group: "main" },
  { key: "employees", path: "/hr/employees", icon: Users, allow: access.hrMenu, group: "main" },
  { key: "attendance", path: "/hr/attendance", icon: CalendarCheck, allow: access.hrMenu, group: "main" },
  { key: "leave", path: "/hr/leave", icon: CalendarOff, allow: access.hrMenu, group: "main" },
  { key: "payroll", path: "/hr/payroll", icon: Wallet, allow: access.hrMenu, group: "main" },
  { key: "advances", path: "/hr/advances", icon: BadgeDollarSign, allow: access.hrMenu, group: "main" },
  // Procurement portal (procurement officer)
  { key: "dashboard", path: "/procurement", icon: LayoutDashboard, allow: access.procurementMenu, group: "main" },
  { key: "purchaseRequests", path: "/procurement/requests", icon: ClipboardList, allow: access.procurementMenu, group: "main" },
  { key: "purchaseOrders", path: "/procurement/orders", icon: FileTextIcon, allow: access.procurementMenu, group: "main" },
  { key: "suppliers", path: "/procurement/suppliers", icon: Truck, allow: access.procurementMenu, group: "main" },
  { key: "inventoryView", path: "/inventory", icon: Boxes, allow: access.procurementMenu, group: "business" },
  // Inventory portal (storekeeper)
  { key: "dashboard", path: "/inventory", icon: LayoutDashboard, allow: access.inventoryMenu, group: "main" },
  { key: "items", path: "/inventory/items", icon: Boxes, allow: access.inventoryMenu, group: "main" },
  { key: "stockMovements", path: "/inventory/movements", icon: ArrowLeftRight, allow: access.inventoryMenu, group: "main" },
  { key: "projectMaterials", path: "/inventory/projects", icon: MapPinned, allow: access.inventoryMenu, group: "main" },
  { key: "ordersView", path: "/procurement/orders", icon: FileTextIcon, allow: access.inventoryMenu, group: "business" },
  // General manager and Finance: read-only entries
  { key: "procurementView", path: "/procurement", icon: ShoppingCart, allow: access.supplyViewMenu, group: "business" },
  { key: "inventoryView", path: "/inventory", icon: Boxes, allow: access.supplyViewMenu, group: "business" },
  // Engineering portal (site engineer, quantity surveyor, architect)
  { key: "myProjects", path: "/engineering", icon: HardHat, allow: access.engineeringMenu, group: "main" },
  { key: "approvals", path: "/engineering/approvals", icon: CheckSquare, allow: access.engApprovalsMenu, group: "main" },
  { key: "siteLog", path: "/engineering/log", icon: ClipboardCheck, allow: access.siteMenu, group: "main" },
  { key: "progress", path: "/engineering/progress", icon: Ruler, allow: access.siteMenu, group: "main" },
  { key: "sitePhotos", path: "/engineering/photos", icon: Camera, allow: access.siteMenu, group: "main" },
  { key: "materials", path: "/engineering/materials", icon: ClipboardList, allow: access.siteMenu, group: "main" },
  { key: "labour", path: "/engineering/labour", icon: Users, allow: access.siteMenu, group: "main" },
  { key: "snags", path: "/engineering/issues", icon: TriangleAlert, allow: access.siteMenu, group: "main" },
  { key: "boq", path: "/engineering/boq", icon: Calculator, allow: access.qsMenu, group: "main" },
  { key: "variations", path: "/engineering/variations", icon: FilePlus2, allow: access.qsMenu, group: "main" },
  { key: "boqActual", path: "/engineering/boq-actual", icon: BarChart3, allow: access.qsMenu, group: "main" },
  { key: "drawings", path: "/engineering/drawings", icon: PencilRuler, allow: access.architectMenu, group: "main" },
  // Marketing portal (marketing officer)
  { key: "dashboard", path: "/marketing", icon: LayoutDashboard, allow: access.marketingMenu, group: "main" },
  { key: "leads", path: "/marketing/leads", icon: Target, allow: access.marketingMenu, group: "main" },
  { key: "listings", path: "/marketing/listings", icon: Building2, allow: access.marketingMenu, group: "main" },
  { key: "website", path: "/marketing/website", icon: Globe, allow: access.marketingMenu, group: "main" },
  // Real estate officer: listings and inquiries only
  { key: "listings", path: "/marketing/listings", icon: Building2, allow: access.realEstateMenu, group: "main" },
  { key: "leads", path: "/marketing/leads", icon: Target, allow: access.realEstateMenu, group: "main" },
  // Other staff and clients (their full portals come in later phases)
  { key: "home", path: "/home", icon: Home, allow: access.otherStaff, group: "main" },
  { key: "home", path: "/client", icon: Home, allow: access.clientOnly, group: "main" },
  // Everyone
  { key: "notifications", path: "/notifications", icon: Bell, allow: access.everyone, group: "main" },
  { key: "account", path: "/account", icon: UserCircle, allow: access.everyone, group: "admin" },
];

export function visibleNav(a: AuthContextValue) {
  return navItems.filter((i) => i.allow(a));
}
