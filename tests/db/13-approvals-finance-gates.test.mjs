// Completion gate and owner override, milestone due -> Finance (one notification, one invoice), BOQ lock,
// Active only after BOQ approval, owner-only stages, step 1 = project manager or site engineer, no self-approval,
// roles without a portal.
import { test } from "node:test";
import assert from "node:assert/strict";
import { inTx, U, P, C } from "./helpers.mjs";

const stageOf = async (db, project, seq) => (await db.one("select id from stages where project_id = $1 and seq = $2", [project, seq])).id;
const denied = (r) => r.error != null || r.rowCount === 0;
const msg = (r) => String(r.error?.message ?? "");

async function decide(db, who, step, approve = true, comment = null) {
  await db.as(who);
  return db.attempt("select public.decide_approval($1, $2, $3)", [step, approve, comment]);
}
async function stepsOf(db, group) {
  await db.admin();
  return db.q(`select a.id, r.code as role, a.status from approvals a join roles r on r.id = a.required_role_id
               where request_group = $1 order by step_order`, [group]);
}
/** Test data for the gate (as admin): a site log and / or materials issued to the stage. */
async function addLog(db, project, stage) {
  await db.admin();
  await db.q(`insert into daily_reports (project_id, stage_id, author_id, report_date, progress)
              values ($1, $2, $3, current_date, 'Gate test log')`, [project, stage, U.engineer]);
}
async function addMaterials(db, project, stage) {
  await db.admin();
  await db.q(`insert into material_requests (project_id, stage_id, requested_by, status)
              values ($1, $2, $3, 'issued')`, [project, stage, U.engineer]);
}
async function clearPending(db, stage) {
  await db.admin();
  await db.q("update approvals set status = 'cancelled' where entity_table = 'stages' and entity_id = $1 and status = 'pending'", [stage]);
}

test("gate: a stage without BOQ items, materials or a site log cannot be sent for completion", () =>
  inTx(async (db) => {
    // Commercial block stage 3 has BOQ items but no materials and no site log.
    const st = await stageOf(db, P.block, 3);
    await clearPending(db, st);
    await db.as("pm2");
    assert.deepEqual((await db.one("select public.stage_completion_gaps($1) as g", [st])).g, ["materials", "site_log"]);
    let r = await db.attempt("select public.request_stage_completion($1)", [st]);
    assert.match(msg(r), /Missing: materials issued or sent to the stage, at least one site log/);
    // the direct route is gated too
    r = await db.attempt("select public.request_approval('stage_completion', 'stages', $1, 'x')", [st]);
    assert.match(msg(r), /cannot be sent for completion yet/);

    await addLog(db, P.block, st);
    await db.as("pm2");
    assert.match(msg(await db.attempt("select public.request_stage_completion($1)", [st])), /Missing: materials issued or sent to the stage$/);

    await addMaterials(db, P.block, st);
    await db.as("pm2");
    assert.deepEqual((await db.one("select public.stage_completion_gaps($1) as g", [st])).g, []);
    assert.equal((await db.attempt("select public.request_stage_completion($1)", [st])).error, null);

    // School stage 5: logs and materials but no BOQ items -> BOQ is missing.
    await db.admin();
    const school = await stageOf(db, P.school, 5);
    await clearPending(db, school);
    await addLog(db, P.school, school);
    await addMaterials(db, P.school, school);
    await db.as("pm");
    assert.match(msg(await db.attempt("select public.request_stage_completion($1)", [school])), /Missing: BOQ items$/);

    // an applied stock issue to the stage also counts as materials
    await db.admin();
    const sb = await stageOf(db, P.block, 4);
    await addLog(db, P.block, sb);
    const item = await db.one("select id from inventory_items order by sku limit 1");
    await db.q("insert into stock_movements (item_id, direction, quantity, unit_cost, recorded_by) values ($1, 'in', 5, 1, $2)", [item.id, U.store]);
    await db.q(`insert into stock_movements (item_id, direction, quantity, project_id, stage_id, recorded_by)
                values ($1, 'out', 1, $2, $3, $4)`, [item.id, P.block, sb, U.store]);
    await db.as("pm2");
    assert.deepEqual((await db.one("select public.stage_completion_gaps($1) as g", [sb])).g, []);
  }));

test("gate override: owner only, with a written reason, recorded in the audit log", () =>
  inTx(async (db) => {
    const st = await stageOf(db, P.block, 5);
    await clearPending(db, st);
    // non-owners cannot override, even with a reason
    for (const who of ["pm2", "gm"]) {
      await db.as(who);
      assert.match(msg(await db.attempt("select public.request_stage_completion($1, 'Client is waiting')", [st])), /Only the owner can override/);
    }
    // the owner needs a reason
    await db.as("owner");
    assert.match(msg(await db.attempt("select public.request_stage_completion($1, '   ')", [st])), /Missing:/);
    const r = await db.attempt("select public.request_stage_completion($1, 'Materials came from the client') as g", [st]);
    assert.equal(r.error, null, msg(r));
    const g = r.rows[0].g;
    await db.admin();
    const log = await db.one(`select actor_id, old_values, new_values, created_at from audit_log
      where table_name = 'stages' and record_id = $1 and new_values->>'event' = 'completion_gate_override'`, [st]);
    assert.equal(log.actor_id, U.owner);
    assert.deepEqual(log.old_values.missing, ["materials", "site_log"]);
    assert.equal(log.new_values.reason, "Materials came from the client");
    assert.equal(log.new_values.request_group, g);
    assert.ok(log.created_at);
    // the override does not leak: the next request on another incomplete stage is gated again
    const other = await stageOf(db, P.block, 4);
    await db.as("pm2");
    assert.match(msg(await db.attempt("select public.request_approval('stage_completion', 'stages', $1, 'x')", [other])), /Missing:/);
  }));

test("approving the stage notifies Finance once and makes at most one milestone invoice", () =>
  inTx(async (db) => {
    const st = await stageOf(db, P.block, 3);
    await clearPending(db, st);
    await addLog(db, P.block, st);
    await addMaterials(db, P.block, st);
    await db.as("pm2");
    const g = (await db.one("select public.request_stage_completion($1) as g", [st])).g;
    const steps = await stepsOf(db, g);
    // the requester's own project-manager step is not skipped: someone else decides it
    assert.deepEqual(steps.map((s) => [s.role, s.status]), [["project_manager", "pending"], ["owner", "pending"]]);
    assert.match(msg(await decide(db, "pm2", steps[0].id)), /own request/);
    assert.equal((await decide(db, "gm", steps[0].id)).error, null);
    // the general manager cannot decide the owner's final step
    await db.admin();
    await db.q("update settings set value = '999999999' where key = 'manager_approval_limit'");
    assert.ok((await decide(db, "gm", steps[1].id)).error, "only the owner decides the last step");
    await db.admin();
    assert.equal(await db.count("notifications", "type = 'milestone_due' and entity_id = $1", [st]), 0, "nothing before the owner");
    assert.equal((await decide(db, "owner", steps[1].id)).error, null);
    // approving again is refused
    assert.match(msg(await decide(db, "owner", steps[1].id)), /already decided/);

    await db.admin();
    // every active Finance / accountant user, once each, and nobody else
    const notes = await db.q(`select n.user_id, n.link, public.user_has_role(n.user_id, 'finance') or public.user_has_role(n.user_id, 'accountant') as fin
                              from notifications n where n.type = 'milestone_due' and n.entity_id = $1`, [st]);
    const ids = notes.map((n) => n.user_id);
    assert.ok(ids.includes(U.finance) && ids.includes(U.accountant));
    assert.ok(notes.every((n) => n.fin), "only Finance and the accountant");
    assert.equal(new Set(ids).size, ids.length, "one each");
    assert.ok(notes.every((n) => n.link === `/finance/invoices?milestone=${st}`));
    await db.q("select public._notify_milestone_due($1)", [st]);
    assert.equal(await db.count("notifications", "type = 'milestone_due' and entity_id = $1", [st]), notes.length, "no duplicates");

    // Finance presses the button twice: one invoice, amount read from the stage
    await db.as("finance");
    const a = await db.one("select (public.create_milestone_invoice($1)).* ", [st]);
    const b = await db.one("select (public.create_milestone_invoice($1, current_date + 14, 'again', true)).* ", [st]);
    assert.equal(a.id, b.id);
    assert.equal(Number(a.amount), 28000);
    assert.equal(a.project_id, P.block);
    await db.admin();
    assert.equal(await db.count("invoices", "stage_id = $1 and invoice_type = 'milestone'", [st]), 1);
    // a second milestone invoice for the same stage is refused, even typed by hand
    await db.as("finance");
    assert.ok((await db.attempt(
      "insert into invoices (project_id, stage_id, client_id, invoice_type, amount) values ($1, $2, $3, 'milestone', 5)",
      [P.block, st, C.B])).error);
    // other roles cannot create it
    await db.as("gm");
    assert.match(msg(await db.attempt("select public.create_milestone_invoice($1)", [st])), /Only the owner and Finance/);
    // a stage that is not approved yet cannot be invoiced this way
    await db.as("finance");
    assert.match(msg(await db.attempt("select public.create_milestone_invoice($1)", [await stageOf(db, P.block, 5)])), /not approved/);
  }));

test("nobody types a milestone amount: it always comes from the stage", () =>
  inTx(async (db) => {
    const st = await stageOf(db, P.villa, 4);
    await db.as("finance");
    const r = await db.one(
      "insert into invoices (project_id, stage_id, client_id, invoice_type, amount) values ($1, $2, $3, 'milestone', 1) returning id, amount",
      [P.villa, st, C.A]);
    assert.equal(Number(r.amount), 17000);
    await db.q("update invoices set amount = 5 where id = $1", [r.id]);
    assert.equal(Number((await db.one("select amount from invoices where id = $1", [r.id])).amount), 17000);
  }));

test("BOQ: locked after approval (variations only); project Active only with an approved BOQ", () =>
  inTx(async (db) => {
    // The villa BOQ is approved: no direct edits for anyone, the owner included.
    const line = await db.one("select id from boq_items where project_id = $1 and status = 'approved' limit 1", [P.villa]);
    for (const who of ["qs", "owner", "gm"]) {
      await db.as(who);
      let r = await db.attempt("update boq_items set quantity = quantity + 1 where id = $1", [line.id]);
      assert.ok(denied(r), `${who} update`);
      r = await db.attempt("insert into boq_items (project_id, description, unit, quantity, unit_price, prepared_by) values ($1, 'late', 'm', 1, 1, $2)", [P.villa, U[who]]);
      assert.ok(denied(r), `${who} insert`);
      if (r.error) assert.match(msg(r), /approved and locked/);
      assert.ok(denied(await db.attempt("delete from boq_items where id = $1", [line.id])), `${who} delete`);
    }
    // variations still work and leave the original lines untouched
    await db.admin();
    const before = await db.one("select count(*)::int n, sum(amount)::numeric s from boq_items where project_id = $1", [P.villa]);
    await db.as("qs");
    const cr = await db.one("insert into change_requests (project_id, requested_by, title, description, kind, is_variation) values ($1, $2, 'More wall', 'Extra', 'added', true) returning id", [P.villa, U.qs]);
    await db.q("insert into variation_items (change_request_id, description, unit, quantity, unit_price) values ($1, 'Block wall', 'm2', 10, 12)", [cr.id]);
    const g = (await db.one("select public.submit_variation($1) as g", [cr.id])).g;
    // the owner decides the variation, not the general manager (whatever his limit)
    const [step] = await stepsOf(db, g);
    assert.ok((await decide(db, "gm", step.id)).error, "gm cannot approve a variation");
    assert.equal((await decide(db, "owner", step.id)).error, null);
    await db.admin();
    const after = await db.one("select count(*)::int n, sum(amount)::numeric s from boq_items where project_id = $1", [P.villa]);
    assert.deepEqual(after, before);

    // The block BOQ is a draft: it can still be edited.
    await db.as("qs");
    assert.equal((await db.attempt("insert into boq_items (project_id, description, unit, quantity, unit_price, prepared_by) values ($1, 'x', 'm', 1, 1, $2)", [P.block, U.qs])).error, null);

    // Active needs an approved BOQ (school has none; the block's is approved here by the engine)
    await db.as("owner");
    await db.q("update projects set status = 'boq' where id in ($1, $2)", [P.school, P.block]);
    assert.match(msg(await db.attempt("update projects set status = 'active' where id = $1", [P.school])), /approve the BOQ/);
    assert.match(msg(await db.attempt(
      "insert into projects (client_id, code, name, status) values ($1, 'T-ACT-1', 'Active at birth', 'active')", [C.A])), /approve the BOQ/);
    await db.admin();
    await db.q("select set_config('app.approval_engine', 'on', true)");
    await db.q("update boq_items set status = 'approved' where project_id = $1", [P.block]);
    await db.q("select set_config('app.approval_engine', 'off', true)");
    await db.as("owner");
    assert.equal((await db.attempt("update projects set status = 'active' where id = $1", [P.block])).error, null);
    await db.as("qs");
    assert.match(msg(await db.attempt("insert into boq_items (project_id, description, unit, quantity, unit_price, prepared_by) values ($1, 'y', 'm', 1, 1, $2)", [P.block, U.qs])), /approved and locked/);
  }));

test("only the owner adds or deletes stages; default stages still work for a new project", () =>
  inTx(async (db) => {
    const st = await stageOf(db, P.school, 5);
    for (const who of ["gm", "pm", "pm2", "qs", "engineer", "finance"]) {
      await db.as(who);
      assert.ok(denied(await db.attempt("insert into stages (project_id, name, seq) values ($1, 'extra', 90)", [P.school])), `${who} add`);
      assert.ok(denied(await db.attempt("delete from stages where id = $1", [st])), `${who} delete`);
    }
    await db.as("owner");
    const added = await db.attempt("insert into stages (project_id, name, seq) values ($1, 'extra', 90) returning id", [P.school]);
    assert.equal(added.error, null, msg(added));
    assert.equal((await db.attempt("delete from stages where id = $1", [added.rows[0].id])).rowCount, 1);
    // the project manager can still edit an existing stage (dates)
    await db.as("pm");
    assert.equal((await db.attempt("update stages set planned_end = current_date + 30 where id = $1", [st])).rowCount, 1);
    // default stages for a fresh project created by the general manager
    await db.admin();
    const p = await db.one("insert into projects (client_id, code, name) values ($1, 'T-DEF-1', 'Defaults') returning id", [C.A]);
    await db.as("gm");
    assert.equal((await db.one("select public.create_default_stages($1) as n", [p.id])).n > 0, true);
    await db.as("engineer");
    assert.ok((await db.attempt("select public.create_default_stages($1)", [p.id])).error, "not for everybody");
  }));

test("step 1: project manager or site engineer of the project; the requester never approves their own step", () =>
  inTx(async (db) => {
    // Villa stage 3 already has BOQ items, materials issued and site logs.
    const st = await stageOf(db, P.villa, 3);
    await clearPending(db, st);
    await db.as("engineer");
    assert.deepEqual((await db.one("select public.stage_completion_gaps($1) as g", [st])).g, []);
    const g = (await db.one("select public.request_stage_completion($1) as g", [st])).g;
    const steps = await stepsOf(db, g);
    assert.deepEqual(steps.map((s) => [s.role, s.status]), [["project_manager", "pending"], ["owner", "pending"]]);
    assert.match(msg(await decide(db, "engineer", steps[0].id)), /own request/);
    // a site engineer of another project cannot; once assigned to this project, he can
    assert.match(msg(await decide(db, "engineer2", steps[0].id)), /project manager or site engineer assigned/);
    await db.admin();
    await db.q("insert into project_members (project_id, user_id, role_id) select $1, $2, id from roles where code = 'site_engineer'", [P.villa, U.engineer2]);
    // the site engineer can see the request now
    await db.as("engineer2");
    assert.ok((await db.count("approvals", "request_group = $1", [g])) > 0);
    // other roles on the project (supervisor, QS) still cannot
    assert.ok((await decide(db, "supervisor", steps[0].id)).error);
    assert.equal((await decide(db, "engineer2", steps[0].id)).error, null);
    assert.ok((await decide(db, "engineer2", steps[1].id)).error, "not the owner step");
    assert.equal((await decide(db, "owner", steps[1].id)).error, null);
    await db.admin();
    assert.equal((await db.one("select status from stages where id = $1", [st])).status, "verified");

    // A project manager requesting: step 1 waits for someone else (not skipped), and he cannot decide it.
    const st2 = await stageOf(db, P.villa, 5);
    await clearPending(db, st2);
    await addLog(db, P.villa, st2);
    await addMaterials(db, P.villa, st2);
    await db.as("pm");
    const g2 = (await db.one("select public.request_stage_completion($1) as g", [st2])).g;
    const s2 = await stepsOf(db, g2);
    assert.equal(s2[0].status, "pending");
    assert.match(msg(await decide(db, "pm", s2[0].id)), /own request/);
    assert.equal((await decide(db, "engineer", s2[0].id)).error, null);
  }));

test("roles without a portal are coming soon and cannot be granted", () =>
  inTx(async (db) => {
    await db.admin();
    const roles = await db.q("select code from roles where not has_portal order by code");
    assert.deepEqual(roles.map((r) => r.code), ["employee"]);
    await db.as("owner");
    assert.match(msg(await db.attempt("select public.admin_set_role($1, 'employee', true)", [U.engineer2])), /coming soon/);
    for (const r of ["accountant", "project_manager", "site_supervisor", "real_estate_officer"]) {
      assert.equal((await db.attempt("select public.admin_set_role($1, $2, true)", [U.engineer2, r])).error, null, r);
    }
    // removing it from someone who already has it still works
    assert.equal((await db.attempt("select public.admin_set_role($1, 'employee', false)", [U.employee])).error, null);
  }));
