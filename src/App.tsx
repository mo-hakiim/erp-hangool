import { lazy, Suspense, type ReactNode } from "react";
import { Spinner } from "@/components/ui";
import { BrowserRouter, Navigate, Outlet, Route, Routes } from "react-router-dom";
import { AuthProvider } from "@/auth/AuthProvider";
import { ForcePasswordPage, ForgotPasswordPage, LoginPage, MfaChallengePage, MfaSetupPage, ResetPasswordPage } from "@/auth/pages";
import { AppShell } from "@/app/AppShell";
import { Guard, HomeRedirect, NotFound, OwnerOnly, RequireAuth } from "@/app/guards";
import { access, navItems, type Access, type NavItem } from "@/app/nav";
import { AccountPage } from "@/pages/AccountPage";
import { NotificationsPage } from "@/pages/NotificationsPage";
import { StaffHomePage } from "@/pages/HomePages";
import { ClientLayout } from "@/client/ClientLayout";
import { ClientContactPage, ClientDocumentsPage, ClientHome, ClientPaymentsPage, ClientProfilePage, ClientProjectPage, ClientRequestsPage } from "@/client/pages";
const OverviewPage = lazy(() => import("@/owner/OverviewPage").then((m) => ({ default: m.OverviewPage })));
const ProjectsPage = lazy(() => import("@/owner/ProjectsPage").then((m) => ({ default: m.ProjectsPage })));
const ProjectDetailPage = lazy(() => import("@/owner/ProjectDetailPage").then((m) => ({ default: m.ProjectDetailPage })));
const ApprovalsPage = lazy(() => import("@/owner/ApprovalsPage").then((m) => ({ default: m.ApprovalsPage })));
const FinancePage = lazy(() => import("@/owner/FinancePage").then((m) => ({ default: m.FinancePage })));
const CrmPage = lazy(() => import("@/owner/CrmPage").then((m) => ({ default: m.CrmPage })));
const ReportsPage = lazy(() => import("@/owner/ReportsPage").then((m) => ({ default: m.ReportsPage })));
const DocumentsPage = lazy(() => import("@/owner/DocumentsPage").then((m) => ({ default: m.DocumentsPage })));
const StaffPage = lazy(() => import("@/owner/StaffPage").then((m) => ({ default: m.StaffPage })));
const AuditPage = lazy(() => import("@/owner/AuditPage").then((m) => ({ default: m.AuditPage })));
const RequestsPage = lazy(() => import("@/owner/RequestsPage").then((m) => ({ default: m.RequestsPage })));
const fin = () => import("@/staff/FinancePages");
const mgr = () => import("@/staff/ManagerPages");
const FinanceDashboard = lazy(() => fin().then((m) => ({ default: m.FinanceDashboard })));
const InvoicesPage = lazy(() => fin().then((m) => ({ default: m.InvoicesPage })));
const PaymentsPage = lazy(() => fin().then((m) => ({ default: m.PaymentsPage })));
const ExpensesPage = lazy(() => fin().then((m) => ({ default: m.ExpensesPage })));
const ProjectFinancesPage = lazy(() => fin().then((m) => ({ default: m.ProjectFinancesPage })));
const FinanceReportsPage = lazy(() => fin().then((m) => ({ default: m.FinanceReportsPage })));
const ManagerDashboard = lazy(() => mgr().then((m) => ({ default: m.ManagerDashboard })));
const TeamPage = lazy(() => mgr().then((m) => ({ default: m.TeamPage })));
const ManagerFinancePage = lazy(() => mgr().then((m) => ({ default: m.ManagerFinancePage })));
const PayablesPage = lazy(() => fin().then((m) => ({ default: m.PayablesPage })));
const proc = () => import("@/staff/ProcurementPages");
const inv = () => import("@/staff/InventoryPages");
const ProcurementDashboard = lazy(() => proc().then((m) => ({ default: m.ProcurementDashboard })));
const PurchaseRequestsPage = lazy(() => proc().then((m) => ({ default: m.PurchaseRequestsPage })));
const PurchaseOrdersPage = lazy(() => proc().then((m) => ({ default: m.PurchaseOrdersPage })));
const SuppliersPage = lazy(() => proc().then((m) => ({ default: m.SuppliersPage })));
const InventoryDashboard = lazy(() => inv().then((m) => ({ default: m.InventoryDashboard })));
const ItemsPage = lazy(() => inv().then((m) => ({ default: m.ItemsPage })));
const MovementsPage = lazy(() => inv().then((m) => ({ default: m.MovementsPage })));
const ProjectMaterialsPage = lazy(() => inv().then((m) => ({ default: m.ProjectMaterialsPage })));
const hr = () => import("@/staff/HrPages");
const HrDashboard = lazy(() => hr().then((m) => ({ default: m.HrDashboard })));
const EmployeesPage = lazy(() => hr().then((m) => ({ default: m.EmployeesPage })));
const AttendancePage = lazy(() => hr().then((m) => ({ default: m.AttendancePage })));
const LeavePage = lazy(() => hr().then((m) => ({ default: m.LeavePage })));
const PayrollPage = lazy(() => hr().then((m) => ({ default: m.PayrollPage })));
const AdvancesPage = lazy(() => hr().then((m) => ({ default: m.AdvancesPage })));
const FinancePayrollPage = lazy(() => hr().then((m) => ({ default: m.FinancePayrollPage })));
const eng = () => import("@/staff/EngineeringPages");
const EngineeringHome = lazy(() => eng().then((m) => ({ default: m.EngineeringHome })));
const SiteLogPage = lazy(() => eng().then((m) => ({ default: m.SiteLogPage })));
const ProgressPage = lazy(() => eng().then((m) => ({ default: m.ProgressPage })));
const SitePhotosPage = lazy(() => eng().then((m) => ({ default: m.SitePhotosPage })));
const MaterialsPage = lazy(() => eng().then((m) => ({ default: m.MaterialsPage })));
const LabourPage = lazy(() => eng().then((m) => ({ default: m.LabourPage })));
const IssuesPage = lazy(() => eng().then((m) => ({ default: m.IssuesPage })));
const BoqPage = lazy(() => eng().then((m) => ({ default: m.BoqPage })));
const VariationsPage = lazy(() => eng().then((m) => ({ default: m.VariationsPage })));
const BoqActualPage = lazy(() => eng().then((m) => ({ default: m.BoqActualPage })));
const DrawingsPage = lazy(() => eng().then((m) => ({ default: m.DrawingsPage })));
const mkt = () => import("@/staff/MarketingPages");
const MarketingDashboard = lazy(() => mkt().then((m) => ({ default: m.MarketingDashboard })));
const LeadsPage = lazy(() => mkt().then((m) => ({ default: m.LeadsPage })));
const ListingsPage = lazy(() => mkt().then((m) => ({ default: m.ListingsPage })));
const WebsitePage = lazy(() => mkt().then((m) => ({ default: m.WebsitePage })));
const SettingsPage = lazy(() => import("@/owner/SettingsPage").then((m) => ({ default: m.SettingsPage })));

// Owner portal screens. Every route uses the same access rule as its menu item.
const ownerScreens: Partial<Record<NavItem["key"], ReactNode>> = {
  overview: <OverviewPage />, projects: <ProjectsPage />, approvals: <ApprovalsPage />, finance: <FinancePage />,
  clients: <CrmPage />,
  reports: <ReportsPage />, documents: <DocumentsPage />, requests: <RequestsPage />,
  staff: <StaffPage />, audit: <AuditPage />, settings: <SettingsPage />,
};
const ownerRoutes = navItems.filter((i) => i.path.startsWith("/owner") && ownerScreens[i.key]);

const lazyPage = (node: ReactNode) => <Suspense fallback={<Spinner />}>{node}</Suspense>;
/** A portal: every page under it needs the same access (checked here and again by the database). */
const portal = (allow: Access) => <Guard allow={allow}><Outlet /></Guard>;

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />
          <Route path="/mfa" element={<MfaChallengePage />} />
          <Route path="/mfa/setup" element={<MfaSetupPage />} />
          <Route path="/new-password" element={<ForcePasswordPage />} />

          <Route element={<RequireAuth />}>
            {/* Client portal: its own mobile-first layout; only client accounts get in. */}
            <Route path="client" element={<ClientLayout />}>
              <Route index element={<ClientHome />} />
              <Route path="project" element={<ClientProjectPage />} />
              <Route path="project/:id" element={<ClientProjectPage />} />
              <Route path="payments" element={<ClientPaymentsPage />} />
              <Route path="documents" element={<ClientDocumentsPage />} />
              <Route path="requests" element={<ClientRequestsPage />} />
              <Route path="contact" element={<ClientContactPage />} />
              <Route path="profile" element={<ClientProfilePage />} />
              <Route path="*" element={<Navigate to="/client" replace />} />
            </Route>
            <Route element={<AppShell />}>
              <Route index element={<HomeRedirect />} />
              <Route path="home" element={<Guard allow={access.staff}><StaffHomePage /></Guard>} />
              <Route path="notifications" element={<NotificationsPage />} />
              <Route path="account" element={<AccountPage />} />
              {ownerRoutes.map((item) => (
                <Route key={item.path} path={item.path.slice(1)} element={<OwnerOnly>{lazyPage(ownerScreens[item.key])}</OwnerOnly>} />
              ))}
              <Route path="owner/projects/:id" element={<OwnerOnly>{lazyPage(<ProjectDetailPage />)}</OwnerOnly>} />
              <Route path="owner/hr" element={<Navigate to="/hr" replace />} />
              <Route path="owner/marketing" element={<Navigate to="/marketing" replace />} />
              <Route path="owner/real-estate" element={<Navigate to="/marketing/listings" replace />} />
              <Route path="owner/*" element={<OwnerOnly><NotFound /></OwnerOnly>} />

              {/* Finance portal: finance and the owner. */}
              <Route path="finance" element={portal(access.financePortal)}>
                <Route index element={lazyPage(<FinanceDashboard />)} />
                <Route path="invoices" element={lazyPage(<InvoicesPage />)} />
                <Route path="payments" element={lazyPage(<PaymentsPage />)} />
                <Route path="expenses" element={lazyPage(<ExpensesPage />)} />
                <Route path="projects" element={lazyPage(<ProjectFinancesPage />)} />
                <Route path="projects/:id" element={lazyPage(<ProjectDetailPage />)} />
                <Route path="payables" element={lazyPage(<PayablesPage />)} />
                <Route path="reports" element={lazyPage(<FinanceReportsPage />)} />
                <Route path="payroll" element={<Guard allow={access.financePayroll}>{lazyPage(<FinancePayrollPage />)}</Guard>} />
                <Route path="*" element={<NotFound />} />
              </Route>

              {/* General manager portal: the general manager and the owner. */}
              <Route path="manager" element={portal(access.managerPortal)}>
                <Route index element={lazyPage(<ManagerDashboard />)} />
                <Route path="projects" element={lazyPage(<ProjectsPage />)} />
                <Route path="projects/:id" element={lazyPage(<ProjectDetailPage />)} />
                <Route path="requests" element={<Guard allow={access.managerFull}>{lazyPage(<RequestsPage />)}</Guard>} />
                <Route path="approvals" element={lazyPage(<ApprovalsPage />)} />
                <Route path="team" element={<Guard allow={access.managerFull}>{lazyPage(<TeamPage />)}</Guard>} />
                <Route path="finance" element={<Guard allow={access.managerFull}>{lazyPage(<ManagerFinancePage />)}</Guard>} />
                <Route path="*" element={<NotFound />} />
              </Route>

              {/* Procurement and Inventory: procurement, storekeeper, general manager, Finance and the owner
                  (each writes only what the database allows). */}
              <Route path="hr" element={portal(access.hrPortal)}>
                <Route index element={lazyPage(<HrDashboard />)} />
                <Route path="employees" element={lazyPage(<EmployeesPage />)} />
                <Route path="attendance" element={lazyPage(<AttendancePage />)} />
                <Route path="leave" element={lazyPage(<LeavePage />)} />
                <Route path="payroll" element={<Guard allow={access.hrPayroll}>{lazyPage(<PayrollPage />)}</Guard>} />
                <Route path="advances" element={<Guard allow={access.hrPayroll}>{lazyPage(<AdvancesPage />)}</Guard>} />
                <Route path="*" element={<NotFound />} />
              </Route>

              <Route path="procurement" element={portal(access.supplyPortal)}>
                <Route index element={lazyPage(<ProcurementDashboard />)} />
                <Route path="requests" element={lazyPage(<PurchaseRequestsPage />)} />
                <Route path="orders" element={lazyPage(<PurchaseOrdersPage />)} />
                <Route path="suppliers" element={lazyPage(<SuppliersPage />)} />
                <Route path="*" element={<NotFound />} />
              </Route>
              <Route path="inventory" element={portal(access.supplyPortal)}>
                <Route index element={lazyPage(<InventoryDashboard />)} />
                <Route path="items" element={lazyPage(<ItemsPage />)} />
                <Route path="movements" element={lazyPage(<MovementsPage />)} />
                <Route path="projects" element={lazyPage(<ProjectMaterialsPage />)} />
                <Route path="*" element={<NotFound />} />
              </Route>

              {/* Engineering: site engineer (his projects), quantity surveyor, architect, general manager, owner;
                  Finance reads the BOQ and variations. Each section has its own guard; the database checks again. */}
              <Route path="engineering" element={portal(access.engineeringPortal)}>
                <Route index element={lazyPage(<EngineeringHome />)} />
                <Route path="log" element={<Guard allow={access.engSite}>{lazyPage(<SiteLogPage />)}</Guard>} />
                <Route path="progress" element={<Guard allow={access.engSite}>{lazyPage(<ProgressPage />)}</Guard>} />
                <Route path="photos" element={<Guard allow={access.engSite}>{lazyPage(<SitePhotosPage />)}</Guard>} />
                <Route path="materials" element={<Guard allow={access.engSite}>{lazyPage(<MaterialsPage />)}</Guard>} />
                <Route path="labour" element={<Guard allow={access.engSite}>{lazyPage(<LabourPage />)}</Guard>} />
                <Route path="issues" element={<Guard allow={access.engSite}>{lazyPage(<IssuesPage />)}</Guard>} />
                <Route path="boq" element={<Guard allow={access.engBoq}>{lazyPage(<BoqPage />)}</Guard>} />
                <Route path="variations" element={<Guard allow={access.engBoq}>{lazyPage(<VariationsPage />)}</Guard>} />
                <Route path="boq-actual" element={<Guard allow={access.engBoq}>{lazyPage(<BoqActualPage />)}</Guard>} />
                <Route path="drawings" element={<Guard allow={access.engDesign}>{lazyPage(<DrawingsPage />)}</Guard>} />
                <Route path="approvals" element={<Guard allow={access.engApprovals}>{lazyPage(<ApprovalsPage />)}</Guard>} />
                <Route path="*" element={<NotFound />} />
              </Route>
              {/* Marketing: marketing officer, general manager and owner. The public website reads only the pub_* views. */}
              <Route path="marketing" element={portal(access.marketingPortal)}>
                <Route index element={<Guard allow={access.marketingFull}>{lazyPage(<MarketingDashboard />)}</Guard>} />
                <Route path="leads" element={lazyPage(<LeadsPage />)} />
                <Route path="listings" element={lazyPage(<ListingsPage />)} />
                <Route path="website" element={<Guard allow={access.marketingFull}>{lazyPage(<WebsitePage />)}</Guard>} />
                <Route path="*" element={<NotFound />} />
              </Route>
              <Route path="*" element={<NotFound />} />
            </Route>
          </Route>
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}
