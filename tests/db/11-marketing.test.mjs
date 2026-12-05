// Marketing portal: leads, listings, website content and the public lead form — who may see and do what.
import { test } from "node:test";
import assert from "node:assert/strict";
import { inTx, U } from "./helpers.mjs";

const denied = (r) => Boolean(r.error) || r.rowCount === 0;
const PUB = ["pub_projects", "pub_gallery", "pub_videos", "pub_news", "pub_listings"];
const WEB = ["web_projects", "web_gallery", "web_videos", "web_news"];

/** One published and one hidden row of each kind of website content, plus a published and a hidden listing. */
async function content(db) {
  await db.admin();
  const one = async (sql, params) => (await db.one(sql, params)).id;
  return {
    projShown: await one("insert into web_projects (title, slug, summary, published) values ('Masalaha villa (test)', 'test-masalaha-villa', 'Done', true) returning id"),
    projHidden: await one("insert into web_projects (title, slug, published) values ('Secret tower (test)', 'test-secret-tower', false) returning id"),
    photoShown: await one("insert into web_gallery (title, photo_url, published) values ('Front (test)', 'https://x.test/a.jpg', true) returning id"),
    photoHidden: await one("insert into web_gallery (title, photo_url, published) values ('Draft (test)', 'https://x.test/b.jpg', false) returning id"),
    videoShown: await one("insert into web_videos (title, youtube_url, published) values ('Tour (test)', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', true) returning id"),
    videoHidden: await one("insert into web_videos (title, youtube_url, published) values ('Hidden (test)', 'https://youtu.be/dQw4w9WgXcQ', false) returning id"),
    newsShown: await one("insert into web_news (title, slug, published) values ('We opened (test)', 'test-we-opened', true) returning id"),
    newsHidden: await one("insert into web_news (title, slug, published) values ('Not yet (test)', 'test-not-yet', false) returning id"),
    listShown: await one("insert into properties (title, property_type, location, price, bedrooms, size_sqm, status, published) values ('Villa for sale (test)', 'villa', 'Hargeisa', 120000, 4, 300, 'available', true) returning id"),
    listHidden: await one("insert into properties (title, property_type, price, status, published) values ('Off the books (test)', 'house', 50000, 'available', false) returning id"),
  };
}

async function asService(db) {
  await db.admin();
  await db.q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "service_role" })]);
  await db.q("set local role service_role");
}

const submit = (db, args = {}) => db.attempt(
  "select public.submit_public_lead($1, $2, $3, $4, $5, $6, $7, $8) as id",
  [args.name ?? "Web visitor (test)", args.phone ?? "+252 63 400 0000", args.email ?? null, args.message ?? "I want a villa",
   args.interest ?? null, args.source ?? null, args.listing ?? null, args.ip ?? "a".repeat(64)]);

test("public (anon) reads only published content and listings through the pub_* views", () =>
  inTx(async (db) => {
    const c = await content(db);
    await db.anon();
    const ids = async (v) => (await db.q(`select id from ${v}`)).map((r) => r.id);
    assert.ok((await ids("pub_projects")).includes(c.projShown));
    assert.ok(!(await ids("pub_projects")).includes(c.projHidden), "hidden project must not be public");
    assert.ok(!(await ids("pub_gallery")).includes(c.photoHidden), "hidden photo must not be public");
    assert.ok(!(await ids("pub_videos")).includes(c.videoHidden), "hidden video must not be public");
    assert.ok(!(await ids("pub_news")).includes(c.newsHidden), "hidden news must not be public");
    assert.ok((await ids("pub_listings")).includes(c.listShown));
    assert.ok(!(await ids("pub_listings")).includes(c.listHidden), "hidden listing must not be public");
    assert.equal((await db.one("select youtube_id from pub_videos where id = $1", [c.videoShown])).youtube_id, "dQw4w9WgXcQ");
    const cols = Object.keys((await db.q("select * from pub_listings where id = $1", [c.listShown]))[0]);
    for (const k of ["project_id", "published", "created_at"]) assert.ok(!cols.includes(k), `pub_listings hides ${k}`);
    assert.ok(cols.includes("bedrooms") && cols.includes("photo_urls"));
  }));

test("public (anon) cannot read tables, leads or the lead log, nor write anything", () =>
  inTx(async (db) => {
    await content(db);
    await db.anon();
    for (const t of [...WEB, "leads", "properties", "property_units", "clients", "public_lead_log", "follow_ups", "invoices", "employees"]) {
      const r = await db.attempt(`select count(*)::int n from ${t}`);
      assert.ok(r.error || r.rows[0].n === 0, `anon must not read ${t}`);
    }
    assert.ok(denied(await db.attempt("insert into leads (name, phone) values ('Spam', '1')")), "anon cannot insert leads directly");
    assert.ok(denied(await db.attempt("insert into web_news (title, slug, published) values ('x', 'x', true)")), "anon cannot add content");
    assert.ok((await submit(db)).error, "anon cannot call submit_public_lead (only the Edge Function can)");
    assert.ok(denied(await db.attempt("insert into pub_news (title, slug) values ('x', 'x')")), "views are read-only");
  }));

test("signed-in staff and clients cannot call the public lead function either", () =>
  inTx(async (db) => {
    for (const who of ["marketing", "owner", "clientA"]) {
      await db.as(who);
      assert.ok((await submit(db)).error, `${who} must not call submit_public_lead`);
    }
  }));

test("public lead form: saves a website lead, links only published listings, notifies marketing, rate-limits", () =>
  inTx(async (db) => {
    const c = await content(db);
    await asService(db);
    const ok = await submit(db, { listing: c.listShown, email: "visitor@example.com", ip: "b".repeat(64) });
    assert.equal(ok.error, null, ok.error?.message);
    await db.admin();
    const lead = await db.one("select * from leads where id = $1", [ok.rows[0].id]);
    assert.equal(lead.source, "website");
    assert.equal(lead.status, "new");
    assert.equal(lead.property_id, c.listShown);
    assert.equal(lead.interest, "property_buy");
    assert.ok((await db.count("notifications", "user_id = $1 and entity_id = $2", [U.marketing, lead.id])) === 1, "marketing is notified");
    assert.equal(await db.count("public_lead_log", "lead_id = $1", [lead.id]), 1);

    await asService(db);
    const hidden = await submit(db, { listing: c.listHidden, ip: "c".repeat(64), source: "tiktok" });
    assert.equal(hidden.error, null, hidden.error?.message);
    await db.admin();
    const h = await db.one("select property_id, source from leads where id = $1", [hidden.rows[0].id]);
    assert.equal(h.property_id, null, "an unpublished listing is never linked");
    assert.equal(h.source, "tiktok");

    await asService(db);
    assert.match((await submit(db, { name: "  ", ip: "d".repeat(64) })).error?.message ?? "", /name/);
    assert.match((await submit(db, { phone: "", email: null, ip: "d".repeat(64) })).error?.message ?? "", /phone number or an email/);
    assert.match((await submit(db, { phone: "call me <script>", ip: "d".repeat(64) })).error?.message ?? "", /not valid/);
    assert.ok((await submit(db, { ip: "short" })).error, "a visitor key is required");

    // Same visitor: 3 in 10 minutes, the 4th is refused.
    const ip = "e".repeat(64);
    for (let i = 0; i < 3; i++) assert.equal((await submit(db, { ip })).error, null);
    assert.match((await submit(db, { ip })).error?.message ?? "", /rate_limited/);
    assert.equal((await submit(db, { ip: "f".repeat(64) })).error, null, "another visitor still gets through");
  }));

test("marketing: full access to leads, listings and website content", () =>
  inTx(async (db) => {
    const c = await content(db);
    await db.as("marketing");
    for (const t of WEB) assert.ok((await db.count(t)) >= 2, `marketing reads hidden and published ${t}`);
    const add = await db.attempt("insert into web_videos (title, youtube_url) values ('New (test)', 'https://youtu.be/abcdefghijk') returning id");
    assert.equal(add.error, null, add.error?.message);
    assert.ok(!denied(await db.attempt("update web_projects set published = true where id = $1", [c.projHidden])));
    assert.ok(!denied(await db.attempt("delete from web_news where id = $1", [c.newsHidden])));
    await db.admin();
    assert.ok((await db.one("select published_at from web_projects where id = $1", [c.projHidden])).published_at, "publishing stamps the date");

    await db.as("marketing");
    assert.ok(!denied(await db.attempt("update properties set status = 'reserved', published = false where id = $1", [c.listShown])));
    const prop = await db.attempt("insert into properties (title, property_type, bedrooms) values ('New listing (test)', 'apartment', 2) returning id");
    assert.equal(prop.error, null, prop.error?.message);
    assert.ok(denied(await db.attempt("update web_videos set youtube_url = 'https://evil.test/x' where id = $1", [add.rows[0].id])), "only YouTube links");

    const lead = await db.attempt("insert into leads (name, phone, source, status, notes, property_id) values ('Walk-in (test)', '+252 63 1', 'tiktok', 'new', 'Wants 3 bed', $1) returning id", [c.listShown]);
    assert.equal(lead.error, null, lead.error?.message);
    const id = lead.rows[0].id;
    assert.ok((await db.attempt("select public.convert_lead_to_client($1)", [id])).error, "only a signed lead becomes a client");
    assert.ok(!denied(await db.attempt("update leads set status = 'signed' where id = $1", [id])));
    const conv = await db.attempt("select public.convert_lead_to_client($1) as client_id", [id]);
    assert.equal(conv.error, null, conv.error?.message);
    const again = await db.one("select public.convert_lead_to_client($1) as client_id", [id]);
    assert.equal(again.client_id, conv.rows[0].client_id, "converting twice returns the same client");
    await db.admin();
    const client = await db.one("select name, phone, lead_id, user_id from clients where id = $1", [conv.rows[0].client_id]);
    assert.equal(client.lead_id, id);
    assert.equal(client.user_id, null, "the login is created later by the owner");
    assert.equal(await db.count("notifications", "user_id = $1 and entity_id = $2", [U.owner, conv.rows[0].client_id]), 1, "owner is asked to create the login");
    await db.as("marketing");
    assert.ok(denied(await db.attempt("delete from leads where id = $1", [id])), "only management deletes leads");
  }));

test("marketing sees no money, staff or project costs", () =>
  inTx(async (db) => {
    await db.admin();
    const ads = (await db.one("select id from chart_of_accounts where code = '5600'")).id;
    await db.as("marketing");
    for (const t of ["invoices", "payments", "expenses", "receipts", "supplier_payments", "journal_entries", "journal_lines", "projects",
                     "project_summary", "contracts", "sale_agreements", "rental_agreements", "rent_payments", "payroll_runs", "purchase_orders", "inventory_items", "stock_movements", "boq_items", "labour_payments", "bank_accounts"]) {
      const r = await db.attempt(`select count(*)::int n from ${t}`);
      assert.ok(r.error || r.rows[0].n === 0, `marketing must not read ${t}`);
    }
    // Only their own employee record, payslips and advances (if any), never anyone else's.
    assert.ok((await db.count("employees")) <= 1);
    for (const t of ["payroll", "salary_advances"]) {
      assert.equal(await db.count(t, "employee_id is distinct from public.my_employee_id()"), 0, `marketing sees only their own ${t}`);
    }
    assert.ok(denied(await db.attempt("insert into expenses (account_id, description, amount, recorded_by) values ($1, 'Facebook ads', 10, $2)", [ads, U.marketing])), "no expenses");
  }));

test("Finance and other roles: no leads and no website content; the general manager has everything", () =>
  inTx(async (db) => {
    const c = await content(db);
    for (const who of ["finance", "accountant", "hr", "procurement", "store", "engineer", "qs", "architect", "employee", "clientA"]) {
      await db.as(who);
      assert.equal(await db.count("leads"), 0, `${who} must not read leads`);
      assert.equal(await db.count("follow_ups"), 0, `${who} must not read follow-ups`);
      for (const t of WEB) assert.equal(await db.count(t), 0, `${who} must not read ${t}`);
      assert.ok(denied(await db.attempt("update web_projects set published = true where id = $1", [c.projHidden])), `${who} cannot publish`);
      assert.ok(denied(await db.attempt("update properties set published = true where id = $1", [c.listHidden])), `${who} cannot change listings`);
    }
    await db.as("finance");
    assert.ok((await db.count("clients")) > 0, "Finance still sees clients (for invoices)");

    await db.as("gm");
    assert.ok((await db.count("leads")) > 0);
    assert.ok(!denied(await db.attempt("update web_projects set published = true where id = $1", [c.projHidden])), "general manager publishes");
    assert.ok(!denied(await db.attempt("update properties set price = 99000 where id = $1", [c.listShown])), "general manager edits listings");
    const lead = await db.one("select id from leads limit 1");
    assert.ok(!denied(await db.attempt("update leads set notes = 'Called back' where id = $1", [lead.id])), "general manager works leads");
    assert.ok(!denied(await db.attempt("delete from leads where id = $1", [lead.id])), "management deletes leads");
    assert.ok((await db.count("contracts")) >= 0);
  }));

test("website photos: marketing uploads to the public bucket; other staff cannot", () =>
  inTx(async (db) => {
    await db.as("marketing");
    const up = await db.attempt("insert into storage.objects (bucket_id, name, owner) values ('website', 'listings/test-photo.jpg', $1)", [U.marketing]);
    assert.equal(up.error, null, up.error?.message);
    for (const who of ["finance", "hr", "clientA"]) {
      await db.as(who);
      assert.ok(denied(await db.attempt("insert into storage.objects (bucket_id, name, owner) values ('website', $1, $2)", [`listings/${who}.jpg`, U[who]])), `${who} cannot upload`);
    }
    await db.anon();
    assert.equal(await db.count("storage.objects", "bucket_id = 'website'"), 0, "the public cannot list the bucket");
    await db.admin();
    assert.equal((await db.one("select public from storage.buckets where id = 'website'")).public, true);
    assert.equal((await db.one("select public from storage.buckets where id = 'documents'")).public, false, "other buckets stay private");
  }));

