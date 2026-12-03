// Online payment for client invoices.
//
// Today: ONLINE_PAYMENTS_ENABLED is false, so "Pay now" shows the manual instructions (eDahab / ZAAD / contact).
// Later (Sifalo Pay hosted checkout): deploy supabase/functions/pay-invoice, store the Sifalo keys ONLY as
// Supabase secrets, then set VITE_ONLINE_PAYMENTS=on in Vercel. No payment keys ever live in this frontend.
import { supabase } from "@/lib/supabase";

export const ONLINE_PAYMENTS_ENABLED = import.meta.env.VITE_ONLINE_PAYMENTS === "on";

export type StartPaymentResult =
  | { kind: "unavailable" }               // show manual instructions
  | { kind: "redirect"; url: string }     // go to the hosted checkout page
  | { kind: "error"; message: string };

export async function startOnlinePayment(invoiceId: string): Promise<StartPaymentResult> {
  if (!ONLINE_PAYMENTS_ENABLED) return { kind: "unavailable" };
  const { data, error } = await supabase.functions.invoke("pay-invoice", {
    body: { invoice_id: invoiceId, return_url: `${window.location.origin}/client/payments` },
  });
  if (error) return { kind: "error", message: error.message };
  const url = (data as { checkout_url?: string } | null)?.checkout_url;
  return url ? { kind: "redirect", url } : { kind: "unavailable" };
}
