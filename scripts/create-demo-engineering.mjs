// Demo data for the Engineering portal (test project only). Safe to re-run: each part is skipped once it exists.
// Everything is done through Supabase signed in as the real demo accounts (engineer@, boq@, architect@,
// manager@, owner@ — password DEMO_STAFF_PASSWORD in .env.local), so Row Level Security, triggers and the
// Approvals Center apply exactly as in the app.
//   * the site engineer is assigned to the two demo projects;
//   * daily logs with photos, stage progress, site photos (one shown to the client by the manager), day-labourer
//     attendance, a material request and two snags;
//   * a BOQ in sections (linked to stock items so "BOQ vs actual" compares with what Inventory sent);
//   * one variation sent by the QS and approved in the Approvals Center (manager within his limit, else owner);
//   * a drawing with two versions, management comments, approved and shared with the client.
// Run node scripts/create-demo-staff.mjs, create-demo-client.mjs and create-demo-supply.mjs first.
//
//   node scripts/create-demo-engineering.mjs
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { connect, loadEnv } from "./db.mjs";

const FAMILY_HOUSE = "Family house — Jigjiga Yar (demo)";
const VILLA = "f0000000-0000-4000-8000-000000000001"; // "Axmed family villa" (seed)
const D = "@hangooldevelopment.com";

loadEnv();
const password = process.env.DEMO_STAFF_PASSWORD;
if (!password) { console.error("Set DEMO_STAFF_PASSWORD in .env.local"); process.exit(1); }

const db = await connect();
const q = async (sql, params) => (await db.query(sql, params)).rows;

/** A tiny one-page PDF with a few lines of text (stands in for a drawing). */
function pdf(lines) {
  const text = lines.map((l, i) => `BT /F1 ${i === 0 ? 16 : 11} Tf 60 ${760 - i * 22} Td (${l.replace(/[()\\]/g, "")}) Tj ET`).join("\n");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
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

const clients = {};
/** A Supabase client signed in as one demo account (cached). */
async function as(name) {
  if (clients[name]) return clients[name];
  const sb = createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const r = await sb.auth.signInWithPassword({ email: name + D, password });
  if (r.error) throw new Error(`${name}${D} sign-in failed: ${r.error.message} (run node scripts/create-demo-staff.mjs)`);
  clients[name] = { sb, id: r.data.user.id };
  return clients[name];
}
const ok = (res, what) => { if (res.error) throw new Error(`${what}: ${res.error.message}`); return res.data; };
const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);

try {
  const [house] = await q("select id from public.projects where name = $1", [FAMILY_HOUSE]);
  if (!house) throw new Error(`"${FAMILY_HOUSE}" not found: run node scripts/create-demo-client.mjs first`);
  const projects = [house.id, VILLA];

  // ---------------------------------------------------------------- assignments (as admin: the team is set by the manager)
  for (const [email, role] of [["engineer", "site_engineer"], ["boq", "qs"], ["architect", "architect"]]) {
    const [u] = await q("select id from auth.users where lower(email) = lower($1)", [email + D]);
    if (!u) throw new Error(`${email}${D} does not exist: run node scripts/create-demo-staff.mjs first`);
    for (const p of projects) {
      await q(`insert into public.project_members (project_id, user_id, role_id) select $1, $2, id from public.roles where code = $3
               on conflict do nothing`, [p, u.id, role]);
    }
  }

  const eng = await as("engineer");
  const mgr = await as("manager");

  // ---------------------------------------------------------------- stage progress
  const stages = ok(await eng.sb.from("eng_stages").select("id, seq, name, status, progress_pct").eq("project_id", house.id).order("seq"), "stages");
  const current = stages.find((s) => s.status === "in_progress") ?? stages.find((s) => s.status === "pending");
  if (current && current.progress_pct < 60) {
    ok(await eng.sb.rpc("set_stage_progress", { p_stage: current.id, p_pct: 60, p_status: "in_progress" }), "progress");
    console.log(`progress: ${current.name} → 60%`);
  }

  // ---------------------------------------------------------------- site photos + daily logs
  const [{ n: logCount }] = await q("select count(*)::int n from public.daily_reports where project_id = $1 and author_id = $2", [house.id, eng.id]);
  if (logCount === 0) {
    const photo = async (file, tag) => {
      const path = `${house.id}/eng-${tag}-${file}`;
      ok(await eng.sb.storage.from("project-photos").upload(path, readFileSync(new URL(`./demo-assets/${file}`, import.meta.url)), { contentType: "image/webp", upsert: false }), "photo upload");
      return path;
    };
    const p1 = await photo("site-photo-1.webp", "log");
    const logs = [
      { d: 2, weather: "sunny", workers: 14, done: "Ground floor blockwork finished on the north and east walls. Lintels cast over two windows.", problems: null, photos: [p1] },
      { d: 1, weather: "windy", workers: 11, done: "Blockwork on the south wall up to 1.8 m. Scaffolding moved to the west side.", problems: "Cement delivery came 3 hours late; mixer idle in the morning.", photos: [] },
      { d: 0, weather: "hot", workers: 12, done: "Column C3 and C4 formwork fixed. Electrician marked conduit routes.", problems: "Small crack seen at column C3 base — logged as a snag.", photos: [] },
    ];
    for (const l of logs) {
      ok(await eng.sb.from("daily_reports").insert({
        project_id: house.id, stage_id: current?.id ?? null, author_id: eng.id, report_date: daysAgo(l.d), weather: l.weather,
        workers_present: l.workers, progress: l.done, problems: l.problems, photo_paths: l.photos, client_id: crypto.randomUUID(),
      }), "daily log");
    }
    // Site photos: uploaded by the engineer (hidden), one shown to the client by the general manager.
    const p2 = await photo("site-photo-2.webp", "site");
    const p3 = await photo("site-photo-1.webp", "site");
    const id1 = crypto.randomUUID(), id2 = crypto.randomUUID();
    ok(await eng.sb.from("project_photos").insert([
      { id: id1, project_id: house.id, storage_path: p2, caption: "Scaffolding on the west side", taken_at: daysAgo(1), uploaded_by: eng.id },
      { id: id2, project_id: house.id, storage_path: p3, caption: "Column C3 formwork (internal)", taken_at: daysAgo(0), uploaded_by: eng.id },
    ]), "site photos");
    ok(await mgr.sb.from("project_photos").update({ visible_to_client: true }).eq("id", id1), "show photo to client");
    console.log("daily logs: 3, site photos: 2 (1 shown to the client by the manager)");
  }

  // ---------------------------------------------------------------- snags
  const [{ n: issueCount }] = await q("select count(*)::int n from public.site_issues where project_id = $1", [house.id]);
  if (issueCount === 0) {
    const id = crypto.randomUUID();
    ok(await eng.sb.from("site_issues").insert([
      { project_id: house.id, title: "Hairline crack at column C3 base", location: "Ground floor, grid C3", description: "Check before casting the next lift.", status: "open", reported_by: eng.id },
      { project_id: house.id, title: "Window opening 5 cm too narrow", location: "Bedroom 2", description: null, status: "in_progress", reported_by: eng.id },
      { project_id: house.id, title: "Rebar cover too small on beam B2", location: "First floor slab", description: null, status: "open", reported_by: eng.id },
    ]), "snags");
    ok(await eng.sb.from("site_issues").update({ status: "fixed" }).eq("project_id", house.id).eq("title", "Rebar cover too small on beam B2"), "fix snag");
    console.log("snags: 3 (1 fixed)");
  }

  // ---------------------------------------------------------------- day labourers + attendance today
  const crew = [["Cali Xasan (demo)", "mason"], ["Faarax Muuse (demo)", "steel fixer"], ["Hodan Jaamac (demo)", "helper"]];
  const known = ok(await eng.sb.from("eng_labourers").select("id, name"), "labourers");
  for (const [name, trade] of crew) {
    let lab = known.find((l) => l.name === name);
    if (!lab) lab = { id: ok(await eng.sb.rpc("add_site_labourer", { p_name: name, p_phone: null, p_trade: trade }), "add labourer"), name };
    const [done] = await q("select 1 from public.site_attendance where project_id = $1 and labourer_id = $2 and work_date = current_date", [house.id, lab.id]);
    if (!done) {
      ok(await eng.sb.from("site_attendance").insert({ project_id: house.id, labourer_id: lab.id, recorded_by: eng.id, work_date: daysAgo(0),
        present: name !== "Hodan Jaamac (demo)", client_id: crypto.randomUUID() }), "attendance");
    }
  }
  console.log("labour attendance: 3 labourers marked for today");

  // ---------------------------------------------------------------- material request (normal procurement flow)
  const items = ok(await eng.sb.from("eng_stock_items").select("id, name, unit"), "stock items");
  const byName = (n) => items.find((i) => i.name === n);
  const [mr] = await q("select 1 from public.material_requests where project_id = $1 and requested_by = $2", [house.id, eng.id]);
  if (!mr && byName("Concrete block 20 cm") && byName("Cement 42.5N")) {
    ok(await eng.sb.rpc("create_purchase_request", { p_project: house.id, p_needed_by: daysAgo(-4), p_notes: "First floor walls",
      p_items: [{ item_id: byName("Concrete block 20 cm").id, quantity: 1200 }, { item_id: byName("Cement 42.5N").id, quantity: 60 }] }), "material request");
    console.log("material request: sent to Procurement");
  }

  // ---------------------------------------------------------------- BOQ (QS)
  const qs = await as("boq");
  const [{ n: boqCount }] = await q("select count(*)::int n from public.boq_items where project_id = $1", [house.id]);
  if (boqCount === 0) {
    const stageBySeq = (n) => stages.find((s) => s.seq === n)?.id ?? null;
    const lines = [
      ["Substructure", "Excavation for footings", "m3", 48, 6, null, 1],
      ["Substructure", "Cement for footings and ground beams", "bag", 260, 7.5, "Cement 42.5N", 1],
      ["Substructure", "Rebar 12 mm for footings", "bar", 180, 9.8, "Rebar 12 mm", 1],
      ["Frame", "Rebar 16 mm for columns and beams", "bar", 140, 16.5, "Rebar 16 mm", 2],
      ["Frame", "Concrete for columns (labour and plant)", "m3", 22, 45, null, 2],
      ["Walls", "Concrete block 20 cm", "piece", 6500, 0.65, "Concrete block 20 cm", 3],
      ["Walls", "Sand for mortar and plaster", "m3", 30, 18, "Sand", 3],
      ["Finishes", "Floor tiles 60×60", "m2", 160, 11, "Floor tiles 60×60", 5],
      ["Finishes", "Paint white 20 L", "bucket", 24, 38, "Paint white 20 L", 5],
    ];
    ok(await qs.sb.from("boq_items").insert(lines.map(([section, description, unit, quantity, unit_price, item, seq]) => ({
      project_id: house.id, section, description, unit, quantity, unit_price, inventory_item_id: item ? byName(item)?.id ?? null : null,
      stage_id: stageBySeq(seq), prepared_by: qs.id, boq_version: 1,
    }))), "BOQ");
    console.log(`BOQ: ${lines.length} items in 4 sections`);
  }

  // ---------------------------------------------------------------- variation through the Approvals Center
  const VAR_TITLE = "Extra boundary wall on the east side (demo)";
  const [v] = await q("select id, status from public.change_requests where project_id = $1 and title = $2", [house.id, VAR_TITLE]);
  if (!v) {
    const id = crypto.randomUUID();
    ok(await qs.sb.from("change_requests").insert({ id, project_id: house.id, requested_by: qs.id, title: VAR_TITLE, kind: "added",
      description: "Client asked for 18 m of 2.4 m high boundary wall with a pedestrian gate.", days_impact: 6, is_variation: true }), "variation");
    ok(await qs.sb.from("variation_items").insert([
      { change_request_id: id, section: "External works", description: "Strip footing excavation and concrete", unit: "m3", quantity: 7, unit_price: 70 },
      { change_request_id: id, section: "External works", description: "Block wall 20 cm incl. mortar", unit: "m2", quantity: 43, unit_price: 14 },
      { change_request_id: id, section: "External works", description: "Steel pedestrian gate", unit: "piece", quantity: 1, unit_price: 260 },
    ]), "variation lines");
    ok(await qs.sb.rpc("submit_variation", { p_id: id }), "submit variation");
    const [step] = await q("select id, amount from public.approvals where entity_id = $1 and status = 'pending'", [id]);
    const tryDecide = async (who) => (await (await as(who)).sb.rpc("decide_approval", { p_approval: step.id, p_approve: true, p_comment: "Agreed with the client — go ahead." })).error;
    const byManager = !(await tryDecide("manager"));
    if (!byManager) ok({ error: await tryDecide("owner") }, "owner approval");
    console.log(`variation: ${VAR_TITLE} (USD ${step.amount}) approved by the ${byManager ? "general manager (within his limit)" : "owner"}`);
  }

  // ---------------------------------------------------------------- drawing with two versions (architect)
  const arch = await as("architect");
  const DRAWING = "Ground floor plan (demo)";
  const [dr] = await q("select id from public.documents where project_id = $1 and title = $2", [house.id, DRAWING]);
  if (!dr) {
    const docId = crypto.randomUUID();
    ok(await arch.sb.from("documents").insert({ id: docId, project_id: house.id, title: DRAWING, category: "drawing", discipline: "architectural", created_by: arch.id }), "drawing");
    const upload = async (n, lines, note) => {
      const path = `${docId}/${n}-ground-floor-plan-v${n}.pdf`;
      const bytes = pdf(lines);
      ok(await arch.sb.storage.from("documents").upload(path, bytes, { contentType: "application/pdf", upsert: false }), "drawing upload");
      ok(await arch.sb.from("document_versions").insert({ document_id: docId, version_no: n, storage_path: path, file_name: `ground-floor-plan-v${n}.pdf`,
        mime_type: "application/pdf", size_bytes: bytes.length, uploaded_by: arch.id, note }), "drawing version");
    };
    await upload(1, ["Hangool Construction — Family house, Jigjiga Yar", "GROUND FLOOR PLAN — v1 (DEMO)", "Living 5.2 x 4.8 m · Kitchen 3.6 x 3.2 m · 2 bedrooms", "Stairs on the west wall"], "First issue");
    ok(await arch.sb.from("documents").update({ drawing_status: "for_review" }).eq("id", docId), "send for review");
    ok(await mgr.sb.from("drawing_comments").insert({ document_id: docId, version_no: 1, author_id: mgr.id, body: "Move the stairs 1 m to the left so the kitchen door opens fully." }), "comment");
    await upload(2, ["Hangool Construction — Family house, Jigjiga Yar", "GROUND FLOOR PLAN — v2 (DEMO)", "Stairs moved 1 m left; kitchen door now opens fully", "Living 5.2 x 4.8 m · Kitchen 3.6 x 3.2 m · 2 bedrooms"], "Stairs moved as requested");
    ok(await arch.sb.from("documents").update({ drawing_status: "for_review" }).eq("id", docId), "send v2 for review");
    ok(await mgr.sb.from("drawing_comments").insert({ document_id: docId, version_no: 2, author_id: mgr.id, body: "Good — approved. You can share it with the client." }), "comment v2");
    ok(await mgr.sb.from("documents").update({ drawing_status: "approved" }).eq("id", docId), "approve drawing");
    const [role] = await q("select id from public.roles where code = 'client'");
    ok(await arch.sb.from("document_access").insert({ document_id: docId, role_id: role.id }), "share drawing");
    console.log(`drawing: ${DRAWING} — 2 versions, 2 comments, approved and shared with the client`);
  }

  for (const c of Object.values(clients)) await c.sb.auth.signOut();
  console.log("engineering demo ready (engineer@, boq@, architect@ — password DEMO_STAFF_PASSWORD).");
} finally {
  await db.end();
}
