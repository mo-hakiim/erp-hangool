// Client portal: a client reads only their own rows and files, can send requests, and cannot
// change money, progress, photos or documents. Uses the demo client from scripts/create-demo-client.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { inTx, U, C } from "./helpers.mjs";

const DEMO = "client.demo@hangooldevelopment.com";

async function demo(db) {
  await db.admin();
  const row = await db.one(
    `select u.id as user_id, c.id as client_id, p.id as project_id from auth.users u
     join clients c on c.user_id = u.id join projects p on p.client_id = c.id where u.email = $1 limit 1`, [DEMO]);
  assert.ok(row, "run scripts/create-demo-client.mjs first");
  return row;
}

test("the demo client sees exactly their own project, money, photos and documents", () =>
  inTx(async (db) => {
    const d = await demo(db);
    const own = {
      projects: await db.count("projects", "client_id = $1", [d.client_id]),
      invoices: await db.count("invoices", "client_id = $1 and status <> 'draft'", [d.client_id]),
      payments: await db.count("payments", "client_id = $1", [d.client_id]),
      photos: await db.count("project_photos", "project_id = $1 and visible_to_client", [d.project_id]),
    };
    await db.as(d.user_id);
    assert.equal(await db.count("projects"), own.projects);
    assert.equal(await db.count("projects", "client_id <> $1", [d.client_id]), 0);
    assert.equal(await db.count("invoices"), own.invoices);
    assert.equal(await db.count("payments"), own.payments);
    assert.equal(await db.count("project_photos"), own.photos);
    assert.ok(own.photos >= 1);
    assert.equal(await db.count("clients"), 1);
    assert.ok((await db.count("documents")) >= 2, "contract + receipt shared with the client");
    assert.equal(await db.count("documents", "project_id is distinct from $1", [d.project_id]), 0);
    assert.equal(await db.count("complaints", "client_id <> $1", [d.client_id]), 0);
    for (const t of ["employees", "journal_entries", "suppliers", "audit_log", "leads", "boq_items"]) {
      assert.equal(await db.count(t), 0, `client must not see ${t}`);
    }
  }));

test("hidden photos and other clients' files stay private (rows and storage)", () =>
  inTx(async (db) => {
    const d = await demo(db);
    await db.q("update project_photos set visible_to_client = false where id = (select id from project_photos where project_id = $1 limit 1)", [d.project_id]);
    const hidden = (await db.one("select storage_path from project_photos where project_id = $1 and not visible_to_client limit 1", [d.project_id])).storage_path;
    const shown = (await db.one("select storage_path from project_photos where project_id = $1 and visible_to_client limit 1", [d.project_id])).storage_path;
    await db.as(d.user_id);
    assert.equal(await db.count("storage.objects", "bucket_id = 'project-photos' and name = $1", [shown]), 1);
    assert.equal(await db.count("storage.objects", "bucket_id = 'project-photos' and name = $1", [hidden]), 0);
    assert.equal(await db.count("project_photos", "storage_path = $1", [hidden]), 0);
    // The other demo client cannot read the demo client's documents or photos.
    await db.as("clientA");
    assert.equal(await db.count("project_photos", "project_id = $1", [d.project_id]), 0);
    assert.equal(await db.count("storage.objects", "bucket_id in ('project-photos','documents') and name like $1", [`${d.project_id}/%`]), 0);
    assert.equal(await db.count("documents", "project_id = $1", [d.project_id]), 0);
  }));

test("clients cannot change money, progress, photos or documents", () =>
  inTx(async (db) => {
    const d = await demo(db);
    await db.as(d.user_id);
    const tries = [
      ["update invoices set amount = 1, status = 'paid'", 0],
      ["update payments set amount = 1", 0],
      ["update stages set progress_pct = 100", 0],
      ["update projects set contract_value = 1", 0],
      ["update project_photos set caption = 'x'", 0],
      ["update documents set title = 'x'", 0],
      ["delete from project_photos", 0],
    ];
    for (const [sql] of tries) {
      const r = await db.attempt(sql);
      assert.equal(r.rowCount, 0, sql);
    }
    for (const sql of [
      `insert into invoices (project_id, client_id, amount, status) values ('${d.project_id}', '${d.client_id}', 5, 'pending')`,
      `insert into payments (client_id, project_id, payment_type, amount, method, status) values ('${d.client_id}', '${d.project_id}', 'other', 5, 'cash', 'confirmed')`,
      `insert into project_photos (project_id, storage_path, uploaded_by) values ('${d.project_id}', '${d.project_id}/x.jpg', '${d.user_id}')`,
      `insert into documents (project_id, title, created_by) values ('${d.project_id}', 'x', '${d.user_id}')`,
    ]) {
      const r = await db.attempt(sql);
      assert.ok(r.error, `client must not: ${sql.slice(0, 40)}`);
    }
  }));

test("clients send requests (open, no reply) and the owner and manager are notified", () =>
  inTx(async (db) => {
    const d = await demo(db);
    await db.as(d.user_id);
    const ok = await db.attempt(
      "insert into complaints (client_id, project_id, kind, subject, description) values ($1, $2, 'change_request', 'Bigger kitchen', 'Please make the kitchen 1m wider') returning id",
      [d.client_id, d.project_id]);
    assert.equal(ok.error, null, ok.error?.message);
    const faked = await db.attempt(
      "insert into complaints (client_id, project_id, subject, description, status, staff_reply) values ($1, $2, 's', 'd', 'resolved', 'done')",
      [d.client_id, d.project_id]);
    assert.ok(faked.error, "a client cannot create an answered request");
    const other = await db.attempt("insert into complaints (client_id, subject, description) values ($1, 's', 'd')", [C.B]);
    assert.ok(other.error, "a client cannot file a request for another client");
    const edit = await db.attempt("update complaints set status = 'closed', staff_reply = 'x'");
    assert.equal(edit.rowCount, 0, "a client cannot change status or reply");

    await db.admin();
    const id = ok.rows[0].id;
    const notified = await db.q("select user_id from notifications where entity_table = 'complaints' and entity_id = $1", [id]);
    const ids = notified.map((n) => n.user_id);
    assert.ok(ids.includes(U.owner), "owner notified");
    assert.ok(ids.includes(U.gm), "general manager notified");
    assert.ok(!ids.includes(d.user_id), "the client is not notified of their own request");

    await db.as("owner");
    const reply = await db.attempt("update complaints set staff_reply = 'Yes, possible', status = 'resolved' where id = $1", [id]);
    assert.equal(reply.rowCount, 1);
  }));

test("temporary passwords: only the owner can require a change; the person can clear it", () =>
  inTx(async (db) => {
    const d = await demo(db);
    await db.as("gm");
    const gm = await db.attempt("update profiles set must_change_password = true where id = $1", [d.user_id]);
    assert.ok(gm.error || gm.rowCount === 0, "general manager cannot force a password change");
    await db.as("owner");
    assert.equal((await db.attempt("update profiles set must_change_password = true where id = $1", [d.user_id])).rowCount, 1);
    await db.as(d.user_id);
    assert.equal((await db.attempt("update profiles set must_change_password = false where id = $1", [d.user_id])).rowCount, 1);
    const again = await db.attempt("update profiles set must_change_password = true where id = $1", [d.user_id]);
    assert.ok(again.error, "a person cannot turn the flag back on");
  }));
