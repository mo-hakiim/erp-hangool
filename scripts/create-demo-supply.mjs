// Demo data for the Procurement and Inventory portals (test project only). Safe to re-run.
//   * 3 suppliers (the seed's, with materials, terms and notes filled in) and 10 common materials;
//   * one full flow, done as the real demo accounts through the same database functions the app uses:
//     purchase request (general manager) → accepted and ordered (procurement) → approved (owner) →
//     received (procurement: stock in + payable for Finance) → sent to the project (storekeeper) →
//     the project's actual cost includes the materials.
// Run node scripts/create-demo-staff.mjs first (it creates the demo accounts).
//
//   node scripts/create-demo-supply.mjs
import { connect } from "./db.mjs";

const MARK = "Demo flow: slab for the family house";
const PROJECT_NAME = "Family house — Jigjiga Yar (demo)";
const SUPPLIERS = [
  { id: "a1000000-0000-4000-8000-000000000001", materials: "Cement, sand, gravel", terms: "30 days", notes: "Delivers to Hargeisa sites within 2 days." },
  { id: "a1000000-0000-4000-8000-000000000002", materials: "Rebar, binding wire, steel sections", terms: "On delivery", notes: "Price changes weekly — confirm before ordering." },
  { id: "a1000000-0000-4000-8000-000000000003", materials: "Blocks, tiles, PVC pipes", terms: "15 days", notes: "Minimum order 500 blocks." },
];
// sku, name, category, unit, starting cost, minimum level, opening stock
const MATERIALS = [
  ["CEM-425", "Cement 42.5N", "Cement", "bag", 7.5, 200],
  ["STL-12", "Rebar 12 mm", "Steel", "bar", 9.8, 150],
  ["STL-16", "Rebar 16 mm", "Steel", "bar", 16.5, 80],
  ["BLK-20", "Concrete block 20 cm", "Blocks", "piece", 0.65, 2000],
  ["SND-01", "Sand", "Aggregates", "m3", 18, 20],
  ["PNT-WH", "Paint white 20 L", "Finishing", "bucket", 38, 15],
  ["GRV-34", "Gravel 3/4\"", "Aggregates", "m3", 24, 15, 40],
  ["TIL-60", "Floor tiles 60×60", "Tiles", "m2", 11, 100, 60],
  ["WIR-BD", "Binding wire", "Steel", "kg", 1.6, 50, 180],
  ["PVC-4", "PVC pipe 4\"", "Plumbing", "piece", 6.5, 30, 45],
];

const db = await connect();
const q = async (sql, params) => (await db.query(sql, params)).rows;
const userId = async (email) => {
  const [u] = await q("select id from auth.users where lower(email) = lower($1)", [email]);
  if (!u) throw new Error(`${email} does not exist: run node scripts/create-demo-staff.mjs first`);
  return u.id;
};
/** Run fn as a signed-in user, inside one transaction (Row Level Security and the functions' checks apply). */
async function as(email, fn) {
  const id = await userId(email);
  await db.query("begin");
  try {
    await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: id, role: "authenticated", aal: "aal2" })]);
    await db.query("set local role authenticated");
    const r = await fn();
    await db.query("commit");
    return r;
  } catch (e) {
    await db.query("rollback");
    throw e;
  }
}

try {
  // ---------------------------------------------------------------- suppliers and materials (as admin)
  for (const s of SUPPLIERS) {
    await q("update public.suppliers set materials = $2, payment_terms = $3, notes = $4, is_active = true where id = $1", [s.id, s.materials, s.terms, s.notes]);
  }
  const newItems = [];
  for (const [sku, name, category, unit, cost, min, opening] of MATERIALS) {
    const [row] = await q("select id from public.inventory_items where sku = $1", [sku]);
    if (row) {
      await q("update public.inventory_items set unit = $2, reorder_level = $3 where id = $1", [row.id, unit, min]);
    } else {
      const [ins] = await q(
        "insert into public.inventory_items (sku, name, category, unit, location, unit_cost, reorder_level) values ($1, $2, $3, $4, 'Main yard', $5, $6) returning id",
        [sku, name, category, unit, cost, min]);
      newItems.push({ id: ins.id, opening });
    }
  }
  if (newItems.length) {
    await as("store@hangooldevelopment.com", async () => {
      for (const it of newItems) await q("select public.record_stock_movement($1, 'in', $2, null, null, 'Opening stock')", [it.id, it.opening]);
    });
  }
  console.log(`suppliers: ${SUPPLIERS.length} · materials: ${MATERIALS.length} (${newItems.length} new)`);

  // ---------------------------------------------------------------- one full flow
  const [done] = await q("select id from public.material_requests where notes = $1", [MARK]);
  if (done) {
    console.log("demo flow already there — nothing else to do");
  } else {
    const [project] = await q("select id from public.projects where name = $1", [PROJECT_NAME]);
    if (!project) throw new Error(`Project "${PROJECT_NAME}" not found: run node scripts/create-demo-client.mjs first`);
    const item = async (sku) => (await q("select id from public.inventory_items where sku = $1", [sku]))[0].id;
    const cement = await item("CEM-425"), rebar = await item("STL-12"), wire = await item("WIR-BD");

    // 1. The general manager requests materials for the project.
    const requestId = await as("manager@hangooldevelopment.com", async () =>
      (await q("select public.create_purchase_request($1, current_date + 7, $2, $3::jsonb) as id", [project.id, MARK,
        JSON.stringify([{ item_id: cement, quantity: 300 }, { item_id: rebar, quantity: 120 }, { item_id: wire, quantity: 40 }])]))[0].id);
    console.log("1. purchase request created by the general manager");

    // 2. Procurement accepts it and orders from the cement supplier (above the limits, so it needs the owner).
    const poId = await as("procurement@hangooldevelopment.com", async () => {
      await q("select public.review_purchase_request($1, 'sourcing')", [requestId]);
      return (await q("select public.create_purchase_order($1, $2, $3, current_date + 3, 'Deliver to site gate', $4::jsonb) as id", [
        SUPPLIERS[0].id, project.id, requestId,
        JSON.stringify([{ item_id: cement, quantity: 300, unit_price: 7.8 }, { item_id: rebar, quantity: 120, unit_price: 10.2 }, { item_id: wire, quantity: 40, unit_price: 1.7 }])]))[0].id;
    });
    const [po] = await q("select po_number, total_amount, status from public.purchase_orders where id = $1", [poId]);
    console.log(`2. ${po.po_number} for ${po.total_amount}: ${po.status}`);

    // 3. The owner approves it in the Approvals Center.
    if (po.status === "waiting") {
      const [step] = await q("select id from public.approvals where entity_id = $1 and status = 'pending'", [poId]);
      await as("owner@hangooldevelopment.com", () => q("select public.decide_approval($1, true, 'OK for the slab')", [step.id]));
      console.log("3. approved by the owner");
    }

    // 4. Procurement receives the delivery: stock goes in and Finance gets a payable.
    await as("procurement@hangooldevelopment.com", async () => {
      const lines = await q("select id, quantity from public.purchase_order_items where purchase_order_id = $1", [poId]);
      await q("select public.receive_purchase_order($1, $2::jsonb, 'Delivery note 0412')", [poId,
        JSON.stringify(lines.map((l) => ({ po_item_id: l.id, quantity: Number(l.quantity) })))]);
    });
    console.log("4. delivered: stock in, payable created for Finance");

    // 5. The storekeeper sends part of it to the site.
    await as("store@hangooldevelopment.com", async () => {
      await q("select public.record_stock_movement($1, 'out', 180, $2, null, 'Slab pour, day 1')", [cement, project.id]);
      await q("select public.record_stock_movement($1, 'out', 80, $2, null, 'Slab reinforcement')", [rebar, project.id]);
      await q("select public.record_stock_movement($1, 'out', 25, $2)", [wire, project.id]);
    });
    const [cost] = await q("select actual_cost from public.project_summary where project_id = $1", [project.id]);
    console.log(`5. sent to the project — its actual cost is now ${cost.actual_cost}`);
  }
} finally {
  await db.end();
}
