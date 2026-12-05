// Supabase Edge Function: public-lead
// The public website's contact form posts here (no key, no login). Deployed with JWT verification off.
//
//   POST https://<project-ref>.supabase.co/functions/v1/public-lead
//   JSON or form data: { name, phone?, email?, message?, interest?, source?, listing_id?,
//                        company_website (honeypot: must stay empty), started_at (ms timestamp when the form opened) }
//   -> 200 { ok: true }  ·  400 { error }  ·  429 { error: "Too many messages, please try again later." }
//
// Spam protection: hidden honeypot field, minimum fill time (3 s), body size limit, allowed origins, and a
// per-visitor / daily rate limit enforced in the database (submit_public_lead). The visitor's address is stored
// only as a keyed hash. The service_role key (provided to Edge Functions by Supabase) is used for exactly one
// call, submit_public_lead, which nobody else may run; it never leaves this function.
import { createClient } from "jsr:@supabase/supabase-js@2";

const DEFAULT_ORIGINS = [
  "https://hangooldevelopment.com",
  "https://www.hangooldevelopment.com",
  "http://localhost:3000",
  "http://localhost:5173",
];
const allowed = (Deno.env.get("LEAD_ALLOWED_ORIGINS")?.split(",").map((s) => s.trim()).filter(Boolean)) ?? DEFAULT_ORIGINS;

function corsFor(origin: string | null): Record<string, string> {
  const h: Record<string, string> = {
    "Access-Control-Allow-Headers": "content-type, x-client-info, apikey, authorization",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
  if (origin && allowed.includes(origin)) h["Access-Control-Allow-Origin"] = origin;
  return h;
}

const MAX_BODY = 10_000;
const MIN_FILL_MS = 3_000;

async function hashIp(ip: string) {
  const secret = Deno.env.get("LEAD_HASH_SALT") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "hangool";
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(ip));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  const cors = corsFor(origin);
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  // Browsers always send Origin on cross-site POSTs: refuse sites that are not ours.
  if (origin && !allowed.includes(origin)) return json({ error: "Origin not allowed" }, 403);

  const raw = await req.text();
  if (raw.length > MAX_BODY) return json({ error: "Message is too long" }, 413);

  let body: Record<string, unknown> = {};
  try {
    const type = req.headers.get("Content-Type") ?? "";
    body = type.includes("application/json") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
  } catch {
    return json({ error: "Invalid request" }, 400);
  }

  // Honeypot / too-fast submissions: answer "ok" so bots learn nothing, but save nothing.
  const started = Number(body.started_at);
  const elapsed = Date.now() - started;
  if (str(body.company_website, 200) || !Number.isFinite(started) || elapsed < MIN_FILL_MS || elapsed > 86_400_000) {
    return json({ ok: true });
  }

  const ip = (req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0] ?? "").trim() || "unknown";
  const listing = str(body.listing_id, 40);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await admin.rpc("submit_public_lead", {
    p_name: str(body.name, 120),
    p_phone: str(body.phone, 25) || null,
    p_email: str(body.email, 160) || null,
    p_message: str(body.message, 2000) || null,
    p_interest: str(body.interest, 30) || null,
    p_source: str(body.source, 20) || null,
    p_listing: UUID.test(listing) ? listing : null,
    p_ip_hash: await hashIp(ip),
  });
  if (error) {
    if (error.message.includes("rate_limited")) return json({ error: "Too many messages, please try again later." }, 429);
    // Validation messages from the database are safe to show; anything else is generic.
    const known = /Please give|not valid|too long/.test(error.message);
    return json({ error: known ? error.message : "Could not send your message, please try again." }, known ? 400 : 500);
  }
  return json({ ok: true });
});
