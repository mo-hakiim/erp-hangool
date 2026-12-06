import type { ReactNode } from "react";
import { Link, Navigate, Outlet, useLocation } from "react-router-dom";
import { ShieldOff } from "lucide-react";
import { homePathFor, useAuth, type AuthContextValue } from "@/auth/AuthProvider";
import { useI18n } from "@/i18n";
import { Spinner } from "@/components/ui";
import type { Access } from "./nav";

/** Signed in, 2FA passed (if set up), and 2FA set up if the company requires it. */
export function RequireAuth() {
  const auth = useAuth();
  const location = useLocation();
  const { t } = useI18n();
  if (auth.status === "loading") return <div className="min-h-dvh"><Spinner label={t.app.loading} /></div>;
  if (auth.status === "signedOut") return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  if (auth.status === "needsMfa") return <Navigate to="/mfa" replace />;
  if (auth.status === "needsMfaSetup") return <Navigate to="/mfa/setup" replace />;
  if (auth.status === "needsPasswordChange") return <Navigate to="/new-password" replace />;
  return <Outlet />;
}

/** Page-level role guard: shows "You don't have access" instead of the page. */
export function Guard({ allow, children }: { allow: Access; children: ReactNode }) {
  const auth = useAuth();
  return allow(auth) ? <>{children}</> : <NoAccess />;
}

export function NoAccess() {
  const { t } = useI18n();
  const auth = useAuth();
  return (
    <div className="mx-auto flex max-w-md flex-col items-center py-16 text-center">
      <div className="mb-4 rounded-full bg-red-50 p-4 text-red-600"><ShieldOff className="h-8 w-8" aria-hidden /></div>
      <h1 className="text-xl font-semibold text-neutral-900">{t.guard.title}</h1>
      <p className="mt-2 text-sm text-neutral-600">{t.guard.body}</p>
      <Link to={homePathFor(auth.roles)} className="mt-6 text-sm font-medium text-primary hover:underline">{t.guard.goHome}</Link>
    </div>
  );
}

export function NotFound() {
  const { t } = useI18n();
  const auth = useAuth();
  return (
    <div className="mx-auto max-w-md py-16 text-center">
      <p className="text-5xl font-semibold text-neutral-300">404</p>
      <h1 className="mt-4 text-xl font-semibold text-neutral-900">{t.guard.notFoundTitle}</h1>
      <p className="mt-2 text-sm text-neutral-600">{t.guard.notFoundBody}</p>
      <Link to={homePathFor(auth.roles)} className="mt-6 inline-block text-sm font-medium text-primary hover:underline">{t.guard.goHome}</Link>
    </div>
  );
}

export function HomeRedirect() {
  const auth = useAuth();
  return <Navigate to={homePathFor(auth.roles)} replace />;
}

/**
 * Where a non-owner lands when they open an owner address (e.g. an older notification link such as
 * /owner/approvals?id=…): the same screen in their own portal, if there is one.
 */
export function ownerPathFallback(path: string, a: Pick<AuthContextValue, "hasRole">): string | null {
  if (a.hasRole("general_manager", "project_manager")) {
    const m = path.replace(/^\/owner/, "/manager");
    return /^\/manager(\/(projects(\/[^/]+)?|approvals|requests))?\/?$/.test(m) ? m : null;
  }
  if (a.hasRole("site_engineer") && path === "/owner/approvals") return "/engineering/approvals";
  if (a.hasRole("finance", "accountant")) {
    if (path === "/owner/approvals") return "/finance/expenses";
    if (path === "/owner" || path === "/owner/finance") return "/finance";
  }
  if (a.hasRole("hr")) {
    if (path === "/owner/approvals") return "/hr/leave";
    if (path === "/owner" || path === "/owner/hr") return "/hr";
  }
  if (a.hasRole("marketing", "real_estate_officer")) {
    if (path === "/owner" || path === "/owner/marketing") return a.hasRole("marketing") ? "/marketing" : "/marketing/listings";
    if (path === "/owner/real-estate") return "/marketing/listings";
  }
  return null;
}

/** Owner portal pages: the owner only. Others are sent to their own portal's copy of the page, or see "no access". */
export function OwnerOnly({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const location = useLocation();
  if (auth.hasRole("owner")) return <>{children}</>;
  const target = ownerPathFallback(location.pathname, auth);
  return target ? <Navigate to={target + location.search} replace /> : <NoAccess />;
}
