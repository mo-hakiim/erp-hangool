// Supabase Edge Function: pay-invoice  (NOT deployed yet — ready for Sifalo Pay hosted checkout)
//
// Request:  { invoice_id, return_url }   (called by the client portal's "Pay now" button)
// Response: { checkout_url }             (the app redirects the client there)
//
// To switch on later:
//   1. Store the gateway keys as secrets (never in the repo or frontend):
//        npx supabase secrets set SIFALO_API_KEY=... SIFALO_API_SECRET=... --project-ref bsashnlrwflpiwcnmlxh
//   2. Fill in createCheckout() below with Sifalo Pay's hosted-checkout API.
//   3. Add a webhook / callback function that marks the payment "confirmed" (insert into public.payments
//      with gateway_ref) once Sifalo confirms it. The database then updates the invoice and the ledger.
//   4. Deploy: npx supabase functions deploy pay-invoice --project-ref bsashnlrwflpiwcnmlxh --use-api
//   5. Set VITE_ONLINE_PAYMENTS=on in Vercel.
import { createClient } from "jsr:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

async function createCheckout(_invoice: { id: string; invoice_no: string; amount: number; amount_paid: number }, _returnUrl: string): Promise<string | null> {
  // TODO: call Sifalo Pay hosted checkout with Deno.env.get("SIFALO_API_KEY") etc. and return its URL.
  return null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  // Read the invoice AS THE CALLER: RLS guarantees a client can only load their own, non-draft invoices.
  const asCaller = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } }, auth: { persistSession: false },
  });
  const body = await req.json().catch(() => ({}));
  const { data: invoice } = await asCaller.from("invoices")
    .select("id, invoice_no, amount, amount_paid, status").eq("id", String(body.invoice_id ?? "")).maybeSingle();
  if (!invoice) return json({ error: "Invoice not found" }, 404);
  if (invoice.status === "paid" || invoice.status === "cancelled") return json({ error: "This invoice is not payable" }, 400);

  const url = await createCheckout(invoice, String(body.return_url ?? ""));
  if (!url) return json({ error: "Online payment is not configured yet" }, 501);
  return json({ checkout_url: url });
});
