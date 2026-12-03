// Demo client for the client portal (test project only). Safe to re-run.
//   client.demo@hangooldevelopment.com — confirmed, no email sent; password = DEMO_CLIENT_PASSWORD in .env.local
//   one project with 5 milestones, 3 invoices (1 paid, 1 unpaid, 1 overdue), 2 site photos, a contract and a receipt.
// Rows are written with the database connection; files are uploaded through Supabase Storage signed in as the
// demo owner (so the storage rules are exercised).
//
//   node scripts/create-demo-client.mjs
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { connect, loadEnv } from "./db.mjs";

const EMAIL = "client.demo@hangooldevelopment.com";
const PROJECT_NAME = "Family house — Jigjiga Yar (demo)";
const OWNER = "00000000-0000-4000-8000-000000000001"; // owner@demo.hangool.test (seed)
const PM = "00000000-0000-4000-8000-000000000008";

loadEnv();
const password = process.env.DEMO_CLIENT_PASSWORD;
if (!password) { console.error("Set DEMO_CLIENT_PASSWORD in .env.local"); process.exit(1); }

/** A tiny one-page PDF with a few lines of text. */
function pdf(lines) {
  const text = lines.map((l, i) => `BT /F1 ${i === 0 ? 16 : 11} Tf 60 ${760 - i * 22} Td (${l.replace(/[()\\]/g, "")}) Tj ET`).join("\n");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, "latin1");
}

const db = await connect();
const q = async (sql, params) => (await db.query(sql, params)).rows;

// ---------------------------------------------------------------- account + client record
let [user] = await q("select id from auth.users where lower(email) = lower($1)", [EMAIL]);
if (!user) {
  [user] = await q(
    `insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
       raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token,
       email_change_token_new, email_change, email_change_token_current, phone_change, phone_change_token, reauthentication_token)
     values ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', $1,
       crypt($2, gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}', '{"full_name":"Amina Warsame (demo client)"}',
       now(), now(), '', '', '', '', '', '', '', '') returning id`, [EMAIL, password]);
  await q(`insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
           values (gen_random_uuid(), $1::uuid, $2::text, 'email', jsonb_build_object('sub', $2::text, 'email', $3::text, 'email_verified', true), now(), now(), now())`,
    [user.id, String(user.id), EMAIL]);
} else {
  await q("update auth.users set encrypted_password = crypt($2, gen_salt('bf')), banned_until = null where id = $1", [user.id, password]);
}
await q("update public.profiles set full_name = 'Amina Warsame (demo client)', phone = '+44 7700 900123', is_active = true, must_change_password = false where id = $1", [user.id]);
await q(`insert into public.user_roles (user_id, role_id, assigned_by) select $1, id, $2 from public.roles where code = 'client'
         and not exists (select 1 from public.user_roles x join public.roles r on r.id = x.role_id where x.user_id = $1 and r.code = 'client' and x.revoked_at is null)`, [user.id, OWNER]);
let [client] = await q("select id from public.clients where user_id = $1", [user.id]);
if (!client) {
  [client] = await q(`insert into public.clients (user_id, name, phone, email, address, notes)
    values ($1, 'Amina Warsame (demo client)', '+44 7700 900123', $2, 'London, UK (building in Hargeisa)', 'Demo client for the client portal') returning id`, [user.id, EMAIL]);
}

// ---------------------------------------------------------------- project, milestones, invoices, payment
let [project] = await q("select id from public.projects where name = $1", [PROJECT_NAME]);
if (!project) {
  await q("select set_config('app.approval_engine', 'on', false)");
  [project] = await q(`insert into public.projects (client_id, manager_id, name, location, description, contract_value, budget, status, start_date, end_date, created_by)
    values ($1, $2, $3, 'Jigjiga Yar, Hargeisa', 'Two-storey family house, 4 bedrooms', 60000, 52000, 'active', current_date - 95, current_date + 150, $4) returning id`,
    [client.id, PM, PROJECT_NAME, OWNER]);
  const st = [
    ["foundation", 1, -95, -60, 100, "verified", 15000],
    ["columns", 2, -60, -25, 100, "done", 12000],
    ["walls", 3, -25, 20, 45, "in_progress", 12000],
    ["roof", 4, 20, 70, 0, "pending", 12000],
    ["finishing", 5, 70, 150, 0, "pending", 9000],
  ];
  for (const [name, seq, s, e, prog, status, ms] of st) {
    await q(`insert into public.stages (project_id, name, seq, planned_start, planned_end, progress_pct, status, milestone_amount, completed_at)
      values ($1, $2, $3, current_date + $4::int, current_date + $5::int, $6, $7::public.stage_status, $8, case when $7 in ('done','verified') then current_date + $5::int end)`,
      [project.id, name, seq, s, e, prog, status, ms]);
  }
  await q("select set_config('app.approval_engine', 'off', false)");
  const stageId = async (seq) => (await q("select id from public.stages where project_id = $1 and seq = $2", [project.id, seq]))[0].id;

  const [deposit] = await q(`insert into public.invoices (project_id, stage_id, client_id, invoice_type, description, amount, issue_date, due_date, status, created_by)
    values ($1, $2, $3, 'deposit', 'Deposit — foundation', 15000, current_date - 100, current_date - 90, 'pending', $4) returning id, invoice_no`, [project.id, await stageId(1), client.id, OWNER]);
  await q(`insert into public.invoices (project_id, stage_id, client_id, invoice_type, description, amount, issue_date, due_date, status, created_by)
    values ($1, $2, $3, 'milestone', 'Milestone — columns', 12000, current_date - 30, current_date - 10, 'pending', $4)`, [project.id, await stageId(2), client.id, OWNER]);
  await q(`insert into public.invoices (project_id, stage_id, client_id, invoice_type, description, amount, issue_date, due_date, status, created_by)
    values ($1, $2, $3, 'milestone', 'Milestone — walls', 12000, current_date - 2, current_date + 20, 'pending', $4)`, [project.id, await stageId(3), client.id, OWNER]);
  const [pay] = await q(`insert into public.payments (client_id, project_id, invoice_id, recorded_by, payment_type, amount, method, paid_at, status)
    values ($1, $2, $3, $4, 'deposit', 15000, 'zaad', now() - interval '92 days', 'confirmed') returning id`, [client.id, project.id, deposit.id, OWNER]);
  await q("insert into public.receipts (payment_id, issued_by) values ($1, $2)", [pay.id, OWNER]);
  await q("select public.mark_overdue_invoices()");
  // A demo request with a reply, so the Requests screen is not empty.
  await q(`insert into public.complaints (client_id, project_id, kind, subject, description, status, staff_reply, replied_at, replied_by)
    values ($1, $2, 'question', 'Window colour', 'Can the window frames be dark grey instead of white?', 'resolved',
            'Yes — dark grey frames are possible at no extra cost. We will confirm with you before ordering.', now() - interval '3 days', $3)`,
    [client.id, project.id, OWNER]);
}

// ---------------------------------------------------------------- files (as the demo owner, through Storage)
const sb = createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_ANON_KEY, { auth: { persistSession: false } });
const seedPassword = readFileSync(new URL("../supabase/seed.sql", import.meta.url), "utf8").match(/password: (\S+)/)[1];
const signIn = await sb.auth.signInWithPassword({ email: "owner@demo.hangool.test", password: seedPassword });
if (signIn.error) throw new Error("Owner sign-in failed: " + signIn.error.message);

const [{ n: photoCount }] = await q("select count(*)::int n from public.project_photos where project_id = $1", [project.id]);
if (photoCount === 0) {
  const photos = [["site-photo-1.webp", "Walls going up on the ground floor", 6], ["site-photo-2.webp", "Front view — target finish", 1]];
  for (const [file, caption, daysAgo] of photos) {
    const path = `${project.id}/demo-${file}`;
    const up = await sb.storage.from("project-photos").upload(path, readFileSync(new URL(`./demo-assets/${file}`, import.meta.url)), { contentType: "image/webp", upsert: true });
    if (up.error) throw new Error("Photo upload: " + up.error.message);
    const ins = await sb.from("project_photos").insert({ project_id: project.id, storage_path: path, caption, taken_at: new Date(Date.now() - daysAgo * 864e5).toISOString().slice(0, 10), visible_to_client: true, uploaded_by: OWNER });
    if (ins.error) throw new Error("Photo row: " + ins.error.message);
  }
}

async function addDocument(title, category, fileName, bytes) {
  const [existing] = await q("select id from public.documents where project_id = $1 and title = $2", [project.id, title]);
  if (existing) return existing.id;
  const doc = { data: { id: crypto.randomUUID() } };
  const ins = await sb.from("documents").insert({ id: doc.data.id, project_id: project.id, title, category, created_by: OWNER });
  if (ins.error) throw new Error("Document row: " + ins.error.message);
  const path = `${doc.data.id}/1-${fileName}`;
  const up = await sb.storage.from("documents").upload(path, bytes, { contentType: "application/pdf", upsert: true });
  if (up.error) throw new Error("Document upload: " + up.error.message);
  const ver = await sb.from("document_versions").insert({ document_id: doc.data.id, version_no: 1, storage_path: path, file_name: fileName, mime_type: "application/pdf", size_bytes: bytes.length, uploaded_by: OWNER });
  if (ver.error) throw new Error("Document version: " + ver.error.message);
  const [role] = await q("select id from public.roles where code = 'client'");
  const acc = await sb.from("document_access").insert({ document_id: doc.data.id, role_id: role.id });
  if (acc.error) throw new Error("Document access: " + acc.error.message);
  return doc.data.id;
}

await addDocument("Construction contract — family house", "contract", "contract.pdf",
  pdf(["Hangool Construction & Real Estate", "Construction contract (DEMO)", "Client: Amina Warsame", "Project: Family house, Jigjiga Yar, Hargeisa", "Contract value: USD 60,000", "This is a sample document for the client portal."]));
const [rc] = await q(`select r.id, r.receipt_no, r.document_id from public.receipts r join public.payments p on p.id = r.payment_id where p.project_id = $1 limit 1`, [project.id]);
if (rc && !rc.document_id) {
  const docId = await addDocument(`Receipt ${rc.receipt_no}`, "receipt", "receipt.pdf",
    pdf(["Hangool Construction & Real Estate", `Receipt ${rc.receipt_no} (DEMO)`, "Received from: Amina Warsame", "Amount: USD 15,000 (deposit) via ZAAD", "Thank you for your payment."]));
  await q("update public.receipts set document_id = $2 where id = $1", [rc.id, docId]);
}
await sb.auth.signOut();

const [sum] = await q(`select (select sum(contract_value) from public.projects where client_id = $1)::numeric contract,
  (select coalesce(sum(amount),0) from public.payments where client_id = $1 and status = 'confirmed')::numeric paid,
  (select json_agg(json_build_object('no', invoice_no, 'amount', amount, 'status', status) order by due_date) from public.invoices where client_id = $1) invoices`, [client.id]);
console.log("demo client ready:", EMAIL);
console.log(JSON.stringify(sum));
await db.end();
