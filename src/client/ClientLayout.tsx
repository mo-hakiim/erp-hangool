import { useEffect, useRef, useState } from "react";
import { Link, NavLink, Navigate, Outlet, useLocation } from "react-router-dom";
import { FileText, HardHat, Home, LogOut, MessageSquareText, MoreVertical, Phone, UserCircle, Wallet } from "lucide-react";
import { homePathFor, useAuth } from "@/auth/AuthProvider";
import { access } from "@/app/nav";
import { useI18n } from "@/i18n";
import { cn, initials } from "@/lib/format";
import { Logo } from "@/components/Logo";
import { CompanySettingsProvider } from "@/features/settings/CompanySettings";
import { ClientDataProvider } from "./ClientData";

const tabs = [
  { to: "/client", key: "home", icon: Home, end: true },
  { to: "/client/project", key: "project", icon: HardHat },
  { to: "/client/payments", key: "payments", icon: Wallet },
  { to: "/client/documents", key: "documents", icon: FileText },
  { to: "/client/requests", key: "requests", icon: MessageSquareText },
] as const;

/** Client portal shell. Only client accounts get in; staff are sent to their own home page. */
export function ClientLayout() {
  const auth = useAuth();
  const { t } = useI18n();
  const location = useLocation();
  useEffect(() => { window.scrollTo(0, 0); }, [location.pathname]);
  if (!access.clientOnly(auth)) return <Navigate to={homePathFor(auth.roles)} replace />;

  return (
    <CompanySettingsProvider>
      <ClientDataProvider>
        <div className="min-h-dvh bg-neutral-50 pb-[calc(4.5rem+env(safe-area-inset-bottom))] md:pb-10">
          <header className="sticky top-0 z-30 border-b border-neutral-200/80 bg-surface/95 backdrop-blur-md">
            <div className="mx-auto flex h-16 max-w-3xl items-center justify-between gap-3 px-4">
              <Link to="/client" aria-label={t.client.nav.home}><Logo className="h-9" /></Link>
              <MoreMenu />
            </div>
            <nav className="mx-auto hidden max-w-3xl gap-1 px-4 pb-2 md:flex" aria-label={t.client.portal}>
              {tabs.map((tab) => (
                <NavLink key={tab.to} to={tab.to} end={"end" in tab}
                  className={({ isActive }) => cn("flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold transition-colors",
                    isActive ? "bg-primary text-primary-fg" : "text-neutral-600 hover:bg-primary-soft/60 hover:text-primary")}>
                  <tab.icon className="h-4 w-4" aria-hidden /> {t.client.nav[tab.key]}
                </NavLink>
              ))}
            </nav>
          </header>

          <main className="mx-auto w-full max-w-3xl px-4 py-5">
            <Outlet />
          </main>

          {/* bottom tab bar on phones: big tap targets */}
          <nav className="fixed inset-x-0 bottom-0 z-30 border-t border-neutral-200 bg-surface pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_16px_-8px_rgb(var(--primary-dark)/0.15)] md:hidden" aria-label={t.client.portal}>
            <ul className="grid grid-cols-5">
              {tabs.map((tab) => (
                <li key={tab.to}>
                  <NavLink to={tab.to} end={"end" in tab}
                    className={({ isActive }) => cn("flex h-16 flex-col items-center justify-center gap-1 text-[11px] font-semibold",
                      isActive ? "text-primary" : "text-neutral-500")}>
                    {({ isActive }) => (
                      <>
                        <span className={cn("flex h-7 w-12 items-center justify-center rounded-full transition-colors", isActive && "bg-primary-soft")}>
                          <tab.icon className="h-5 w-5" aria-hidden />
                        </span>
                        {t.client.nav[tab.key]}
                      </>
                    )}
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
        </div>
      </ClientDataProvider>
    </CompanySettingsProvider>
  );
}

function MoreMenu() {
  const { t } = useI18n();
  const auth = useAuth();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const location = useLocation();
  useEffect(() => setOpen(false), [location.pathname]);
  useEffect(() => {
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", close); };
  }, []);
  const name = auth.profile?.full_name || auth.profile?.email || "";
  const item = "flex min-h-12 items-center gap-3 px-4 text-sm font-semibold text-neutral-700 hover:bg-neutral-50";

  return (
    <div className="relative" ref={ref}>
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={t.client.nav.more}
        className="flex h-11 items-center gap-2 rounded-full pl-1 pr-2 hover:bg-neutral-100">
        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-primary text-xs font-bold text-gold">{initials(name)}</span>
        <MoreVertical className="h-5 w-5 text-neutral-500" />
      </button>
      {open && (
        <div className="absolute right-0 top-12 z-50 w-64 overflow-hidden rounded-2xl border border-neutral-200 bg-surface shadow-lift">
          <div className="border-b border-neutral-100 px-4 py-3">
            <p className="truncate text-sm font-bold text-neutral-900">{name}</p>
            <p className="truncate text-xs text-neutral-500">{auth.profile?.email}</p>
          </div>
          <Link to="/client/contact" className={item}><Phone className="h-5 w-5 text-primary" /> {t.client.nav.contact}</Link>
          <Link to="/client/profile" className={item}><UserCircle className="h-5 w-5 text-primary" /> {t.client.nav.profile}</Link>
          <button onClick={() => auth.signOut()} className={cn(item, "w-full text-red-700 hover:bg-red-50")}><LogOut className="h-5 w-5" /> {t.client.signOut}</button>
        </div>
      )}
    </div>
  );
}
