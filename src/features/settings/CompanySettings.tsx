import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { supabase } from "@/lib/supabase";
import { useI18n } from "@/i18n";

export type CompanyInfo = { name: string; phone: string; email: string; address: string; tax_id: string; logo_url: string | null; zaad_merchant?: string; edahab_merchant?: string };
export type CompanySettings = {
  company: CompanyInfo;
  currency: { code: string; symbol: string };
  threshold: number;
  expenseLimit: number;
  managerLimit: number;
  stockAdjustLimit: number;
  require2fa: boolean;
  helpUrl: string;
  stageNames: string[];
};

const defaults: CompanySettings = {
  company: { name: "Hangool Construction", phone: "", email: "", address: "", tax_id: "", logo_url: null },
  currency: { code: "USD", symbol: "$" },
  threshold: 5000,
  expenseLimit: 1000,
  managerLimit: 0,
  stockAdjustLimit: 200,
  require2fa: false,
  helpUrl: "",
  stageNames: ["foundation", "columns", "walls", "roof", "finishing"],
};

export function parseSettings(rows: Array<{ key: string; value: unknown }>): CompanySettings {
  const m = new Map(rows.map((r) => [r.key, r.value]));
  return {
    company: { ...defaults.company, ...((m.get("company") as Partial<CompanyInfo>) ?? {}) },
    currency: { ...defaults.currency, ...((m.get("currency") as Partial<CompanySettings["currency"]>) ?? {}) },
    threshold: Number(m.get("payment_two_approval_threshold") ?? defaults.threshold),
    expenseLimit: Number(m.get("expense_approval_limit") ?? defaults.expenseLimit),
    managerLimit: Number(m.get("manager_approval_limit") ?? defaults.managerLimit),
    stockAdjustLimit: Number(m.get("stock_adjust_approval_limit") ?? defaults.stockAdjustLimit),
    require2fa: m.get("require_staff_2fa") === true,
    helpUrl: typeof m.get("help_playlist_url") === "string" ? (m.get("help_playlist_url") as string).trim() : "",
    stageNames: Array.isArray(m.get("default_stage_names")) ? (m.get("default_stage_names") as string[]) : defaults.stageNames,
  };
}

type Ctx = { settings: CompanySettings; reload: () => Promise<void>; money: (n: number | null | undefined, opts?: { compact?: boolean }) => string };
const SettingsContext = createContext<Ctx | null>(null);

export function CompanySettingsProvider({ children }: { children: ReactNode }) {
  const { locale } = useI18n();
  const [settings, setSettings] = useState<CompanySettings>(defaults);

  const reload = useCallback(async () => {
    const { data } = await supabase.from("settings").select("key, value");
    if (data) setSettings(parseSettings(data));
  }, []);
  useEffect(() => { void reload(); }, [reload]);

  const money = useCallback((n: number | null | undefined, opts?: { compact?: boolean }) => {
    if (n == null || Number.isNaN(n)) return "—";
    const code = settings.currency.code;
    try {
      return new Intl.NumberFormat(locale, {
        style: "currency", currency: code, currencyDisplay: "narrowSymbol", maximumFractionDigits: opts?.compact ? 1 : 0,
        notation: opts?.compact ? "compact" : "standard",
      }).format(n);
    } catch {
      return `${settings.currency.symbol}${Math.round(n).toLocaleString(locale)}`;
    }
  }, [settings.currency, locale]);

  const value = useMemo(() => ({ settings, reload, money }), [settings, reload, money]);
  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useCompany() {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error("useCompany must be used inside CompanySettingsProvider");
  return ctx;
}
