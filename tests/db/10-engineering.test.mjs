// Engineering portal: site engineer, quantity surveyor (BOQ) and architect — who may see and do what.
import { test } from "node:test";
import assert from "node:assert/strict";
import { inTx, U, P, C } from "./helpers.mjs";

const denied = (r) => Boolean(r.error) || r.rowCount === 0;
const CEMENT = "a2000000-0000-4000-8000-000000000001";

async function stage(db, project, seq = 1) {
  await db.admin();
  return (await db.one("select id from stages where project_id = $1 order by seq offset $2 limit 1", [project, seq - 1])).id;
}

async function setManagerLimit(db, amount) {
  await db.admin();
  await db.q("update settings set value = to_jsonb($1::numeric) where key = 'manager_approval_limit'", [amount]);
}

/** A variation with one line, made by the QS on a project. Returns its id. */
async function makeVariation(db, project, amount, who = "qs") {
  await db.as(who);
  const cr = await db.attempt(
    "insert into change_requests (project_id, requested_by, title, description, kind, is_variation) values ($1, $2, 'Extra boundary wall', 'Client asked for 20 m more wall', 'added', true) returning id, variation_no",
    [project, U[who]]);
  assert.equal(cr.error, null, cr.error?.message);
  assert.ok(cr.rows[0].variation_no?.startsWith("VAR"), "variation number is automatic");
  const line = await db.attempt(
    "insert into variation_items (change_request_id, section, description, unit, quantity, unit_price) values ($1, 'Walls', 'Block wall 20cm', 'm2', $2, 10)",
    [cr.rows[0].id, amount / 10]);
  assert.equal(line.error, null, line.error?.message);
  return cr.rows[0].id;
}

async function pendingStep(db, entityId) {
  await db.admin();
  return (await db.one("select id from approvals where entity_id = $1 and status = 'pending'", [entityId]))?.id;
}

test("site engineer: only his projects, no money anywhere", () =>
  inTx(async (db) => {
    await db.admin();
    // A receipt document on his project must stay hidden from him.
    await db.q("insert into documents (project_id, title, category, created_by) values ($1, 'Receipt 1', 'receipt', $2)", [P.villa, U.owner]);
    await db.as("engineer");
    const mine = (await db.q("select id from eng_projects")).map((r) => r.id).sort();
    assert.deepEqual(mine, [P.villa, P.school].sort(), "only assigned projects");
    const cols = Object.keys((await db.q("select * from eng_projects limit 1"))[0]);
    for (const c of ["budget", "contract_value", "profit_pct"]) assert.ok(!cols.includes(c), `eng_projects hides ${c}`);
    const stageCols = Object.keys((await db.q("select * from eng_stages limit 1"))[0]);
    for (const c of ["budget_amount", "milestone_amount"]) assert.ok(!stageCols.includes(c), `eng_stages hides ${c}`);
    assert.equal(await db.count("eng_stages", "project_id = $1", [P.block]), 0);
    for (const table of ["projects", "stages", "invoices", "payments", "expenses", "boq_items", "change_requests", "variation_items",
                         "purchase_orders", "stock_movements", "labour_payments", "labourers", "supplier_payments", "journal_entries",
                         "project_summary", "inventory_items"]) {
      assert.equal(await db.count(table), 0, `engineer must not read ${table}`);
    }
    assert.equal(await db.count("documents", "category in ('receipt','expense','invoice','contract')"), 0, "no money documents");
    assert.ok((await db.attempt("select public.boq_vs_actual($1)", [P.villa])).error, "no BOQ costs");
    // But he can pick materials and labourers by name.
    assert.ok((await db.count("eng_stock_items")) > 0);
    assert.ok(!Object.keys((await db.q("select * from eng_stock_items limit 1"))[0]).includes("unit_cost"));
    assert.ok(!Object.keys((await db.q("select * from eng_labourers limit 1"))[0] ?? {}).includes("daily_rate"));
  }));

test("site engineer: daily log, progress, photos, materials, attendance and snags on his projects only", () =>
  inTx(async (db) => {
    await db.as("engineer");
    // Daily site log
    const log = await db.attempt(
      "insert into daily_reports (project_id, author_id, report_date, weather, workers_present, progress, problems, visible_to_client) values ($1, $2, current_date, 'Sunny', 12, 'Slab poured', 'Late cement', true) returning visible_to_client",
      [P.villa, U.engineer]);
    assert.equal(log.error, null, log.error?.message);
    assert.equal(log.rows[0].visible_to_client, false, "daily logs start hidden from the client");
    assert.ok((await db.attempt("insert into daily_reports (project_id, author_id, report_date, progress) values ($1, $2, current_date, 'x')", [P.block, U.engineer])).error);

    // Progress
    const s1 = await stage(db, P.villa, 3), sb = await stage(db, P.block, 1);
    await db.as("engineer");
    assert.equal((await db.attempt("select public.set_stage_progress($1, 45, 'in_progress')", [s1])).error, null);
    assert.equal((await db.one("select progress_pct, status from eng_stages where id = $1", [s1])).progress_pct, 45);
    assert.ok((await db.attempt("select public.set_stage_progress($1, 50, 'in_progress')", [sb])).error, "not another project");
    assert.ok((await db.attempt("select public.set_stage_progress($1, 100, 'verified')", [s1])).error, "cannot verify (approve)");
    assert.ok((await db.attempt("select public.set_stage_progress($1, 120, 'in_progress')", [s1])).error);
    assert.ok(denied(await db.attempt("update stages set progress_pct = 90 where id = $1", [s1])), "no direct stage edits");

    // Photos: always hidden from the client until management shows them.
    const ph = await db.attempt(
      "insert into project_photos (project_id, storage_path, caption, visible_to_client, uploaded_by) values ($1::uuid, $1::text || '/eng-test.jpg', 'Slab', true, $2) returning id, visible_to_client",
      [P.villa, U.engineer]);
    assert.equal(ph.error, null, ph.error?.message);
    assert.equal(ph.rows[0].visible_to_client, false);
    assert.ok((await db.attempt("update project_photos set visible_to_client = true where id = $1", [ph.rows[0].id])).error, "engineer cannot show photos");
    await db.as("clientA");
    assert.equal(await db.count("project_photos", "id = $1", [ph.rows[0].id]), 0, "client cannot see it yet");
    await db.as("gm");
    assert.equal((await db.attempt("update project_photos set visible_to_client = true where id = $1", [ph.rows[0].id])).rowCount, 1);
    await db.as("clientA");
    assert.equal(await db.count("project_photos", "id = $1", [ph.rows[0].id]), 1, "client sees it once shown");
    await db.as("engineer");
    assert.ok((await db.attempt("insert into project_photos (project_id, storage_path, uploaded_by) values ($1::uuid, $1::text || '/x.jpg', $2)", [P.block, U.engineer])).error);

    // Material requests through the normal procurement flow
    const mr = await db.attempt("select public.create_purchase_request($1, current_date + 3, 'Slab', $2::jsonb) as id",
      [P.villa, JSON.stringify([{ item_id: CEMENT, quantity: 40 }])]);
    assert.equal(mr.error, null, mr.error?.message);
    assert.equal(await db.count("material_requests", "id = $1", [mr.rows[0].id]), 1, "he follows his request");
    assert.ok((await db.attempt("select public.create_purchase_request($1, null, null, $2::jsonb)", [P.block, JSON.stringify([{ item_id: CEMENT, quantity: 1 }])])).error);

    // Day-labourer attendance
    const lab = await db.attempt("select public.add_site_labourer('Cali Mason (test)', null, 'mason') as id");
    assert.equal(lab.error, null, lab.error?.message);
    const att = await db.attempt("insert into site_attendance (project_id, labourer_id, recorded_by, work_date) values ($1, $2, $3, current_date)",
      [P.villa, lab.rows[0].id, U.engineer]);
    assert.equal(att.error, null, att.error?.message);
    assert.ok((await db.attempt("insert into site_attendance (project_id, labourer_id, recorded_by, work_date) values ($1, $2, $3, current_date)",
      [P.block, lab.rows[0].id, U.engineer])).error);

    // Snags
    const is = await db.attempt("insert into site_issues (project_id, title, reported_by) values ($1, 'Crack in column C3', $2) returning id", [P.villa, U.engineer]);
    assert.equal(is.error, null, is.error?.message);
    const fx = await db.attempt("update site_issues set status = 'fixed' where id = $1 returning fixed_at", [is.rows[0].id]);
    assert.ok(fx.rows[0].fixed_at, "fixed date is stamped");
    assert.ok((await db.attempt("insert into site_issues (project_id, title, reported_by) values ($1, 'x', $2)", [P.block, U.engineer])).error);
    assert.ok(denied(await db.attempt("delete from site_issues where id = $1", [is.rows[0].id])), "only management deletes");
    await db.as("engineer2");
    assert.equal(await db.count("site_issues", "id = $1", [is.rows[0].id]), 0, "other engineers do not see it");
    await db.as("clientA");
    assert.equal(await db.count("site_issues"), 0, "clients never see snags");
  }));

test("site engineer cannot approve anything", () =>
  inTx(async (db) => {
    await setManagerLimit(db, 0);
    const v = await makeVariation(db, P.villa, 500);
    await db.as("qs");
    await db.q("select public.submit_variation($1)", [v]);
    const step = await pendingStep(db, v);
    await db.as("engineer");
    assert.ok((await db.attempt("select public.decide_approval($1, true, null)", [step])).error);
    await db.admin();
    const anyStep = (await db.one("select id from approvals where status = 'pending' limit 1")).id;
    await db.as("engineer");
    assert.ok((await db.attempt("select public.decide_approval($1, true, null)", [anyStep])).error);
  }));

test("quantity surveyor: BOQ and variations on every project, costs read-only, no payments", () =>
  inTx(async (db) => {
    await db.as("qs");
    // Block is not one of his projects: BOQ is on all projects.
    const b = await db.attempt(
      "insert into boq_items (project_id, section, description, unit, quantity, unit_price, prepared_by, inventory_item_id) values ($1, 'Substructure', 'Cement for footings', 'bag', 300, 9.5, $2, $3) returning amount",
      [P.block, U.qs, CEMENT]);
    assert.equal(b.error, null, b.error?.message);
    assert.equal(Number(b.rows[0].amount), 2850);
    assert.ok((await db.count("projects")) >= 4, "reads every project");
    const r = await db.one("select public.boq_vs_actual($1) as r", [P.villa]);
    assert.ok(Array.isArray(r.r.lines) && "actual_cost" in r.r && "materials_sent" in r.r);
    // Read-only costs, never payments or ledger.
    assert.ok(denied(await db.attempt("update projects set budget = 1 where id = $1", [P.villa])));
    for (const table of ["invoices", "payments", "supplier_payments", "journal_entries", "expenses"]) {
      assert.equal(await db.count(table), 0, `qs must not read ${table}`);
    }
    assert.ok(denied(await db.attempt("insert into supplier_payments (supplier_id, recorded_by, amount, method) values ('a1000000-0000-4000-8000-000000000001', $1, 10, 'cash')", [U.qs])));
    assert.ok(denied(await db.attempt("insert into payments (invoice_id, project_id, client_id, amount, method, recorded_by) select id, project_id, client_id, 1, 'cash', $1 from invoices limit 1", [U.qs])));
    // Variations
    const v = await makeVariation(db, P.block, 800);
    await db.as("qs");
    assert.equal(Number((await db.one("select cost_impact from change_requests where id = $1", [v])).cost_impact), 800, "cost follows the lines");
    assert.ok((await db.attempt("update change_requests set status = 'approved' where id = $1", [v])).error, "cannot approve directly");
    assert.equal((await db.attempt("select public.submit_variation($1)", [v])).error, null);
    assert.ok(denied(await db.attempt("insert into variation_items (change_request_id, description, unit, quantity, unit_price) values ($1, 'late', 'm', 1, 1)", [v])),
      "no changes once sent");
    const step = await pendingStep(db, v);
    await db.as("qs");
    assert.ok((await db.attempt("select public.decide_approval($1, true, null)", [step])).error, "cannot approve own variation");
  }));

test("variations: only the owner approves them (the general manager cannot, even within his limit)", () =>
  inTx(async (db) => {
    await setManagerLimit(db, 1000);
    const small = await makeVariation(db, P.villa, 600);
    const big = await makeVariation(db, P.villa, 4000);
    await db.as("qs");
    await db.q("select public.submit_variation($1)", [small]);
    await db.q("select public.submit_variation($1)", [big]);
    await db.admin();
    const roles = await db.q("select r.code from approvals a join roles r on r.id = a.required_role_id where a.entity_id = $1", [small]);
    assert.deepEqual(roles.map((x) => x.code), ["owner"], "one owner step");
    const sSmall = await pendingStep(db, small), sBig = await pendingStep(db, big);
    await db.as("gm");
    assert.ok((await db.attempt("select public.decide_approval($1, true, 'OK')", [sSmall])).error, "within the limit: still the owner");
    assert.ok((await db.attempt("select public.decide_approval($1, true, null)", [sBig])).error, "above the limit");
    await db.as("owner");
    assert.equal((await db.attempt("select public.decide_approval($1, true, null)", [sSmall])).error, null);
    assert.equal((await db.attempt("select public.decide_approval($1, true, null)", [sBig])).error, null);
    await db.admin();
    assert.equal((await db.one("select status from change_requests where id = $1", [small])).status, "approved");
    assert.equal((await db.one("select status from change_requests where id = $1", [big])).status, "approved");
    await db.as("qs");
    const r = await db.one("select public.boq_vs_actual($1) as r", [P.villa]);
    assert.ok(Number(r.r.variations_total) >= 4600);
  }));

test("finance reads BOQ and variations but cannot change them", () =>
  inTx(async (db) => {
    const v = await makeVariation(db, P.villa, 300);
    await db.as("finance");
    assert.ok((await db.count("boq_items")) > 0);
    assert.equal(await db.count("change_requests", "id = $1", [v]), 1);
    assert.equal(await db.count("variation_items", "change_request_id = $1", [v]), 1);
    assert.ok(denied(await db.attempt("insert into boq_items (project_id, description, unit, quantity, unit_price, prepared_by) values ($1, 'x', 'm', 1, 1, $2)", [P.villa, U.finance])));
    assert.ok(denied(await db.attempt("update boq_items set quantity = 1")));
    assert.ok(denied(await db.attempt("update change_requests set title = 'x' where id = $1", [v])));
    assert.ok(denied(await db.attempt("insert into variation_items (change_request_id, description, unit, quantity, unit_price) values ($1, 'x', 'm', 1, 1)", [v])));
    assert.ok((await db.attempt("select public.submit_variation($1)", [v])).error);
  }));

test("architect: drawings with versions on every project, approval and sharing by management, no money", () =>
  inTx(async (db) => {
    await db.as("architect");
    for (const table of ["projects", "boq_items", "change_requests", "invoices", "payments", "expenses", "project_summary"]) {
      assert.equal(await db.count(table), 0, `architect must not read ${table}`);
    }
    assert.ok((await db.count("eng_projects", "id = $1", [P.block])) === 1, "sees every project");
    // Draft drawing on a project he is not assigned to.
    const doc = "d1000000-0000-4000-8000-0000000000e1";
    const ins = await db.attempt(
      "insert into documents (id, project_id, title, category, discipline, created_by, drawing_status) values ($1, $2, 'Ground floor plan', 'drawing', 'architectural', $3, 'approved')",
      [doc, P.block, U.architect]);
    assert.equal(ins.error, null, ins.error?.message);
    assert.equal((await db.one("select drawing_status from documents where id = $1", [doc])).drawing_status, "draft",
      "architects cannot create approved drawings");
    assert.equal((await db.attempt("insert into document_versions (document_id, version_no, storage_path, file_name, uploaded_by) values ($1::uuid, 1, $1::text || '/1-plan.pdf', 'plan.pdf', $2)", [doc, U.architect])).error, null);
    assert.equal((await db.attempt("update documents set drawing_status = 'for_review' where id = $1", [doc])).rowCount, 1);
    assert.ok((await db.attempt("update documents set drawing_status = 'approved' where id = $1", [doc])).error, "only management approves");
    const share = "insert into document_access (document_id, role_id) select $1, id from roles where code = 'client'";
    assert.ok((await db.attempt(share, [doc])).error, "cannot share before approval");

    // Management comments and approves.
    await db.as("gm");
    assert.equal((await db.attempt("insert into drawing_comments (document_id, version_no, author_id, body) values ($1, 1, $2, 'Move the stairs 1 m left')", [doc, U.gm])).error, null);
    assert.equal((await db.attempt("update documents set drawing_status = 'approved' where id = $1", [doc])).rowCount, 1);
    await db.as("architect");
    assert.equal(await db.count("drawing_comments", "document_id = $1", [doc]), 1, "architect reads the feedback");
    assert.equal((await db.attempt(share, [doc])).error, null, "approved drawings can be shared");
    await db.as("clientB"); // the block belongs to client B
    assert.equal(await db.count("documents", "id = $1", [doc]), 1, "client sees the shared, approved drawing");
    assert.equal(await db.count("drawing_comments"), 0, "clients never see internal comments");
    await db.as("clientA");
    assert.equal(await db.count("documents", "id = $1", [doc]), 0, "other clients do not");

    // A new version from the architect goes back to draft and is unshared.
    await db.as("architect");
    assert.equal((await db.attempt("insert into document_versions (document_id, version_no, storage_path, file_name, uploaded_by) values ($1::uuid, 2, $1::text || '/2-plan.pdf', 'plan-v2.pdf', $2)", [doc, U.architect])).error, null);
    await db.admin();
    const d = await db.one("select drawing_status, current_version from documents where id = $1", [doc]);
    assert.equal(d.drawing_status, "draft");
    assert.equal(d.current_version, 2);
    await db.as("clientB");
    assert.equal(await db.count("documents", "id = $1", [doc]), 0, "unshared again until re-approved");
    // The site engineer of the block may read drawings of his project, not comment or approve.
    await db.as("engineer2");
    assert.equal(await db.count("documents", "id = $1", [doc]), 1);
    assert.ok(denied(await db.attempt("insert into drawing_comments (document_id, author_id, body) values ($1, $2, 'x')", [doc, U.engineer2])));
    assert.ok(denied(await db.attempt("update documents set drawing_status = 'approved' where id = $1", [doc])));
  }));

test("general manager and owner see and manage everything in engineering; clients only what is shared", () =>
  inTx(async (db) => {
    await db.admin();
    const total = await db.count("projects");
    for (const who of ["gm", "owner"]) {
      await db.as(who);
      assert.equal(await db.count("eng_projects"), total);
      assert.equal((await db.attempt("insert into site_issues (project_id, title, reported_by) values ($1, 'Mgmt snag', $2)", [P.block, U[who]])).error, null);
      assert.equal((await db.attempt("insert into boq_items (project_id, description, unit, quantity, unit_price, prepared_by) values ($1, 'x', 'm', 1, 1, $2)", [P.block, U[who]])).error, null);
    }
    await db.as("clientA");
    for (const table of ["eng_projects", "eng_stages", "site_issues", "variation_items", "drawing_comments", "boq_items", "eng_labourers"]) {
      assert.equal(await db.count(table), 0, `client must not read ${table}`);
    }
    assert.equal(await db.count("project_photos", "not visible_to_client"), 0);
    assert.equal(await db.count("daily_reports", "not visible_to_client"), 0);
    assert.ok((await db.count("stages")) > 0, "client still sees progress");
    assert.equal(await db.count("documents", "category = 'drawing' and drawing_status <> 'approved'"), 0);
    assert.ok(C.A);
  }));
