// Procurement and Inventory portals: who may do what, and the full purchase → stock → project cost flow.
import { test } from "node:test";
import assert from "node:assert/strict";
import { inTx, U, P } from "./helpers.mjs";

const denied = (r) => Boolean(r.error) || r.rowCount === 0;
const CEMENT = "a2000000-0000-4000-8000-000000000001";
const SAND = "a2000000-0000-4000-8000-000000000005";
const SUPPLIER = "a1000000-0000-4000-8000-000000000001";

async function setLimits(db, { expense = 1000, manager = 2000, stock = 200 } = {}) {
  await db.admin();
  await db.q("update settings set value = to_jsonb($1::numeric) where key = 'expense_approval_limit'", [expense]);
  await db.q("update settings set value = to_jsonb($1::numeric) where key = 'manager_approval_limit'", [manager]);
  await db.q("update settings set value = to_jsonb($1::numeric) where key = 'stock_adjust_approval_limit'", [stock]);
}

const items = (...lines) => JSON.stringify(lines);

async function createPo(db, who, { qty = 10, price = 8, project = P.villa, request = null } = {}) {
  await db.as(who);
  return db.attempt("select public.create_purchase_order($1, $2, $3, current_date + 3, 'test', $4::jsonb) as id",
    [SUPPLIER, project, request, items({ item_id: CEMENT, quantity: qty, unit_price: price })]);
}

async function poStatus(db, id) {
  await db.admin();
  return (await db.one("select status from purchase_orders where id = $1", [id])).status;
}

async function qty(db, item) {
  await db.admin();
  return Number((await db.one("select qty_on_hand from inventory_items where id = $1", [item])).qty_on_hand);
}

async function actualCost(db, project) {
  await db.admin();
  return Number((await db.one("select actual_cost from project_summary where project_id = $1", [project])).actual_cost);
}

test("procurement runs suppliers, requests and POs, but cannot move stock, edit items or pay", () =>
  inTx(async (db) => {
    await setLimits(db);
    await db.as("procurement");
    assert.equal((await db.attempt("insert into suppliers (name, phone, materials) values ('New supplier', '1', 'Sand')")).error, null);
    assert.equal((await db.attempt("update suppliers set notes = 'good' where id = $1", [SUPPLIER])).rowCount, 1);
    const req = await db.attempt("select public.create_purchase_request($1, current_date + 5, null, $2::jsonb) as id",
      [P.villa, items({ item_id: CEMENT, quantity: 50 })]);
    assert.equal(req.error, null);
    assert.equal((await db.attempt("select public.review_purchase_request($1, 'sourcing')", [req.rows[0].id])).error, null);
    const po = await createPo(db, "procurement", { request: req.rows[0].id });
    assert.equal(po.error, null);
    // Inventory is read-only for procurement.
    assert.ok((await db.count("inventory_items")) > 0);
    assert.ok(denied(await db.attempt("insert into inventory_items (name, unit) values ('x', 'bag')")));
    assert.ok(denied(await db.attempt("update inventory_items set reorder_level = 1 where id = $1", [CEMENT])));
    assert.ok((await db.attempt("select public.record_stock_movement($1, 'in', 5, null, null, 'x')", [CEMENT])).error);
    assert.ok(denied(await db.attempt("insert into stock_movements (item_id, direction, quantity, recorded_by) values ($1, 'in', 5, $2)", [CEMENT, U.procurement])));
    // No payments, no direct status changes, no roles.
    assert.ok(denied(await db.attempt("insert into supplier_payments (supplier_id, recorded_by, amount, method) values ($1, $2, 10, 'cash')", [SUPPLIER, U.procurement])));
    assert.ok(denied(await db.attempt("update supplier_payments set status = 'paid'")));
    assert.ok(denied(await db.attempt("update purchase_orders set status = 'delivered' where id = $1", [po.rows[0].id])));
    assert.ok(denied(await db.attempt("insert into purchase_orders (supplier_id, created_by, total_amount) values ($1, $2, 1)", [SUPPLIER, U.procurement])));
    assert.ok(denied(await db.attempt("insert into user_roles (user_id, role_id) select $1, id from roles where code = 'owner'", [U.procurement])));
  }));

test("storekeeper manages items and stock but cannot buy, receive, pay or approve", () =>
  inTx(async (db) => {
    await setLimits(db);
    await db.as("store");
    const ins = await db.attempt("insert into inventory_items (name, unit, unit_cost, reorder_level, qty_on_hand) values ('Tiles 60x60', 'm2', 12, 50, 999) returning id, sku, qty_on_hand");
    assert.equal(ins.error, null);
    assert.ok(ins.rows[0].sku, "SKU is automatic");
    assert.equal(Number(ins.rows[0].qty_on_hand), 0, "new items start at 0; stock comes in through movements");
    assert.equal((await db.attempt("update inventory_items set reorder_level = 80, location = 'Yard B' where id = $1", [CEMENT])).rowCount, 1);
    assert.ok((await db.attempt("update inventory_items set qty_on_hand = 5000 where id = $1", [CEMENT])).error, "no direct stock edits");
    const before = await qty(db, CEMENT);
    await db.as("store");
    assert.equal((await db.attempt("select public.record_stock_movement($1, 'out', 10, $2)", [CEMENT, P.villa])).error, null);
    assert.equal(await qty(db, CEMENT), before - 10);
    // POs are read-only for the storekeeper.
    await db.as("store");
    assert.ok((await db.count("purchase_orders")) > 0, "sees purchase orders");
    assert.ok((await createPo(db, "store")).error, "cannot create POs");
    await db.as("store");
    assert.ok(denied(await db.attempt("update purchase_orders set status = 'cancelled'")));
    assert.ok(denied(await db.attempt("insert into suppliers (name) values ('x')")));
    assert.ok(denied(await db.attempt("update supplier_payments set status = 'paid'")));
    // Low stock: the storekeeper may raise a purchase request for the warehouse.
    assert.equal((await db.attempt("select public.create_purchase_request(null, null, 'Low stock', $1::jsonb)", [items({ item_id: SAND, quantity: 30 })])).error, null);
  }));

test("general manager reads procurement and inventory, creates requests, approves only within the limit", () =>
  inTx(async (db) => {
    await setLimits(db, { expense: 100, manager: 2000 });
    await db.as("gm");
    assert.ok((await db.count("purchase_orders")) > 0);
    assert.ok((await db.count("inventory_items")) > 0);
    assert.ok((await db.count("stock_movements")) > 0);
    assert.ok((await db.count("suppliers")) > 0);
    assert.equal((await db.attempt("select public.create_purchase_request($1, null, null, $2::jsonb)", [P.villa, items({ item_id: CEMENT, quantity: 20 })])).error, null);
    assert.ok((await createPo(db, "gm")).error, "no POs");
    await db.as("gm");
    assert.ok(denied(await db.attempt("insert into suppliers (name) values ('x')")));
    assert.ok(denied(await db.attempt("update suppliers set name = 'x'")));
    assert.ok(denied(await db.attempt("delete from suppliers")));
    assert.ok(denied(await db.attempt("insert into inventory_items (name, unit) values ('x', 'bag')")));
    assert.ok(denied(await db.attempt("update inventory_items set reorder_level = 1")));
    assert.ok((await db.attempt("select public.record_stock_movement($1, 'out', 1, $2)", [CEMENT, P.villa])).error);
    assert.ok((await db.attempt("select public.review_purchase_request(id, 'rejected', 'x') from material_requests limit 1")).error);

    const mid = await createPo(db, "procurement", { qty: 100, price: 15 });   // 1,500: within the manager limit
    const big = await createPo(db, "procurement", { qty: 100, price: 50 });   // 5,000: owner only
    assert.equal(await poStatus(db, mid.rows[0].id), "waiting");
    const step = async (id) => (await db.one("select a.id, r.code from approvals a join roles r on r.id = a.required_role_id where entity_id = $1", [id]));
    await db.admin();
    const sMid = await step(mid.rows[0].id), sBig = await step(big.rows[0].id);
    assert.equal(sMid.code, "owner", "one owner step");
    assert.equal(await db.count("approvals", "entity_id = $1", [mid.rows[0].id]), 1);
    await db.as("gm");
    assert.ok((await db.attempt("select public.decide_approval($1, true)", [sBig.id])).error);
    assert.equal((await db.attempt("select public.decide_approval($1, true)", [sMid.id])).error, null);
    assert.equal(await poStatus(db, mid.rows[0].id), "approved");
    assert.equal(await poStatus(db, big.rows[0].id), "waiting");
    await db.as("procurement");
    assert.ok((await db.attempt("select public.decide_approval($1, true)", [sBig.id])).error, "procurement cannot approve");
    await db.as("owner");
    assert.equal((await db.attempt("select public.decide_approval($1, true)", [sBig.id])).error, null);
    assert.equal(await poStatus(db, big.rows[0].id), "approved");
  }));

test("finance reads procurement and inventory, sees payables from deliveries and pays them", () =>
  inTx(async (db) => {
    await setLimits(db);
    const po = await createPo(db, "procurement", { qty: 10, price: 8 });
    assert.equal(await poStatus(db, po.rows[0].id), "approved", "at or below the expense limit: approved at once");
    await db.admin();
    const line = (await db.one("select id from purchase_order_items where purchase_order_id = $1", [po.rows[0].id])).id;
    await db.as("finance");
    assert.ok((await db.attempt("select public.receive_purchase_order($1, $2::jsonb)", [po.rows[0].id, JSON.stringify([{ po_item_id: line, quantity: 10 }])])).error);
    await db.as("procurement");
    const rec = await db.attempt("select public.receive_purchase_order($1, $2::jsonb) as id", [po.rows[0].id, JSON.stringify([{ po_item_id: line, quantity: 10 }])]);
    assert.equal(rec.error, null);
    await db.as("finance");
    assert.ok((await db.count("purchase_orders")) > 0);
    assert.ok((await db.count("stock_movements")) > 0);
    assert.ok((await db.count("inventory_items")) > 0);
    const pay = await db.one("select id, amount, status from supplier_payments where id = $1", [rec.rows[0].id]);
    assert.equal(Number(pay.amount), 80);
    assert.equal(pay.status, "approved");
    assert.ok((await createPo(db, "finance")).error, "no POs");
    await db.as("finance");
    assert.ok(denied(await db.attempt("insert into suppliers (name) values ('x')")));
    assert.ok(denied(await db.attempt("update inventory_items set reorder_level = 1")));
    assert.ok((await db.attempt("select public.record_stock_movement($1, 'out', 1, $2)", [CEMENT, P.villa])).error);
    assert.equal((await db.attempt("update supplier_payments set status = 'paid', method = 'zaad' where id = $1", [pay.id])).rowCount, 1);
  }));

test("clients see nothing of procurement or inventory and cannot use its functions", () =>
  inTx(async (db) => {
    await db.as("clientA");
    for (const t of ["suppliers", "inventory_items", "stock_movements", "purchase_orders", "purchase_order_items", "material_requests", "supplier_payments"]) {
      assert.equal(await db.count(t), 0, `${t} must be empty for a client`);
    }
    assert.ok((await db.attempt("select public.create_purchase_request($1, null, null, $2::jsonb)", [P.villa, items({ item_id: CEMENT, quantity: 1 })])).error);
    assert.ok((await db.attempt("select public.create_purchase_order($1, null, null, null, null, $2::jsonb)", [SUPPLIER, items({ item_id: CEMENT, quantity: 1, unit_price: 1 })])).error);
    assert.ok((await db.attempt("select public.record_stock_movement($1, 'out', 1, $2)", [CEMENT, P.villa])).error);
  }));

test("full flow: request → PO → approval → partial and full delivery → stock out → project cost", () =>
  inTx(async (db) => {
    await setLimits(db, { expense: 100, manager: 0 });
    await db.as("engineer");
    const req = await db.attempt("select public.create_purchase_request($1, current_date + 7, 'Slab', $2::jsonb) as id", [P.villa, items({ item_id: CEMENT, quantity: 200 })]);
    assert.equal(req.error, null, req.error?.message);
    await db.as("procurement");
    await db.q("select public.review_purchase_request($1, 'sourcing')", [req.rows[0].id]);
    const po = await createPo(db, "procurement", { qty: 200, price: 10, request: req.rows[0].id });
    assert.equal(po.error, null);
    const poId = po.rows[0].id;
    await db.admin();
    const line = (await db.one("select id from purchase_order_items where purchase_order_id = $1", [poId])).id;
    assert.equal(Number((await db.one("select total_amount from purchase_orders where id = $1", [poId])).total_amount), 2000);
    // Not approved yet: cannot receive.
    await db.as("procurement");
    assert.ok((await db.attempt("select public.receive_purchase_order($1, $2::jsonb)", [poId, JSON.stringify([{ po_item_id: line, quantity: 1 }])])).error);
    const step = (await db.one("select id from approvals where entity_id = $1 and status = 'pending'", [poId])).id;
    await db.as("owner");
    await db.q("select public.decide_approval($1, true)", [step]);

    const stock0 = await qty(db, CEMENT);
    await db.admin();
    const cost0 = Number((await db.one("select unit_cost from inventory_items where id = $1", [CEMENT])).unit_cost);
    await db.as("procurement");
    const r1 = await db.attempt("select public.receive_purchase_order($1, $2::jsonb) as id", [poId, JSON.stringify([{ po_item_id: line, quantity: 120 }])]);
    assert.equal(r1.error, null);
    assert.equal(await poStatus(db, poId), "partially_delivered");
    assert.equal(await qty(db, CEMENT), stock0 + 120);
    await db.admin();
    const avg = Number((await db.one("select unit_cost from inventory_items where id = $1", [CEMENT])).unit_cost);
    assert.equal(avg, Math.round(((stock0 * cost0 + 120 * 10) / (stock0 + 120)) * 100) / 100, "average cost updated");
    const inv = await db.one(`select sum(l.debit) as d from journal_lines l join journal_entries e on e.id = l.entry_id
      join chart_of_accounts a on a.id = l.account_id where a.code = '1200' and e.status = 'posted'
      and e.source_table = 'stock_movements' and e.source_id in (select id from stock_movements where purchase_order_id = $1)`, [poId]);
    assert.equal(Number(inv.d), 1200, "Inventory debited for the received value");
    assert.equal(Number((await db.one("select amount from supplier_payments where id = $1", [r1.rows[0].id])).amount), 1200);

    await db.as("procurement");
    assert.ok((await db.attempt("select public.receive_purchase_order($1, $2::jsonb)", [poId, JSON.stringify([{ po_item_id: line, quantity: 81 }])])).error, "not more than ordered");
    assert.equal((await db.attempt("select public.receive_purchase_order($1, $2::jsonb)", [poId, JSON.stringify([{ po_item_id: line, quantity: 80 }])])).error, null);
    assert.equal(await poStatus(db, poId), "delivered");
    await db.admin();
    assert.equal((await db.one("select status from material_requests where id = $1", [req.rows[0].id])).status, "delivered");
    assert.equal(Number((await db.one("select sum(amount) as s from supplier_payments where purchase_order_id = $1", [poId])).s), 2000);

    // Stock out to the project shows up as project cost; a transfer moves it to another project.
    const villa0 = await actualCost(db, P.villa), block0 = await actualCost(db, P.block);
    await db.as("store");
    assert.equal((await db.attempt("select public.record_stock_movement($1, 'out', 50, $2)", [CEMENT, P.villa])).error, null);
    await db.admin();
    const unit = Number((await db.one("select unit_cost from inventory_items where id = $1", [CEMENT])).unit_cost);
    assert.equal(await actualCost(db, P.villa), Math.round((villa0 + 50 * unit) * 100) / 100);
    await db.as("store");
    assert.equal((await db.attempt("select public.record_stock_movement($1, 'transfer', 10, $2, $3)", [CEMENT, P.block, P.villa])).error, null);
    assert.equal(await actualCost(db, P.block), Math.round((block0 + 10 * unit) * 100) / 100);
    assert.equal(await actualCost(db, P.villa), Math.round((villa0 + 40 * unit) * 100) / 100);
  }));

test("adjustments above the limit wait for the owner; small ones apply at once; reasons are required", () =>
  inTx(async (db) => {
    await setLimits(db, { stock: 100, manager: 0 });
    const q0 = await qty(db, CEMENT);
    await db.as("store");
    assert.ok((await db.attempt("select public.record_stock_movement($1, 'adjust', -2, null, null, '')", [CEMENT])).error, "reason required");
    assert.equal((await db.attempt("select public.record_stock_movement($1, 'adjust', -2, null, null, 'Torn bags')", [CEMENT])).error, null);
    assert.equal(await qty(db, CEMENT), q0 - 2);
    await db.as("store");
    const big = await db.attempt("select public.record_stock_movement($1, 'adjust', -100, null, null, 'Rain damage') as id", [CEMENT]);
    assert.equal(big.error, null);
    assert.equal(await qty(db, CEMENT), q0 - 2, "pending: stock unchanged");
    await db.admin();
    assert.equal((await db.one("select status from stock_movements where id = $1", [big.rows[0].id])).status, "pending");
    const step = await db.one("select a.id, r.code from approvals a join roles r on r.id = a.required_role_id where entity_id = $1", [big.rows[0].id]);
    assert.equal(step.code, "owner");
    await db.as("store");
    assert.ok((await db.attempt("select public.decide_approval($1, true)", [step.id])).error);
    await db.as("owner");
    assert.equal((await db.attempt("select public.decide_approval($1, true)", [step.id])).error, null);
    assert.equal(await qty(db, CEMENT), q0 - 102);
  }));
