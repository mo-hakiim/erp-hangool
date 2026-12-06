// Portals for the remaining roles, stage money rules, general manager covering step 1, progress and its override.
import { test } from "node:test";
import assert from "node:assert/strict";
import { inTx, U, P } from "./helpers.mjs";

async function decide(db, who, step, approve = true, comment = null) {
  await db.as(who);
  return db.attempt("select public.decide_approval($1, $2, $3)", [step, approve, comment]);
}
const stageOf = async (db, project, seq = 1) => (await db.one("select id from stages where project_id = $1 and seq = $2", [project, seq])).id;
const denied = (r) => r.error != null || r.rowCount === 0;

test("general manager can decide step 1 of a stage completion, but not other project-manager steps", () =>
  inTx(async (db) => {
    await db.admin();
    await db.q("select set_config('app.approval_engine', 'off', true)");
    const stage = await stageOf(db, P.villa, 2);
    await db.q("update approvals set status = 'cancelled' where entity_table = 'stages' and entity_id = $1 and status = 'pending'", [stage]);
    await db.q("update stages set status = 'done', progress_pct = 100 where id = $1", [stage]);
    // the completion gate: BOQ items are seeded; add materials and a site log
    await db.q("insert into daily_reports (project_id, stage_id, author_id, report_date, progress) values ($1, $2, $3, current_date, 'Columns cast')", [P.villa, stage, U.engineer]);
    await db.q("insert into material_requests (project_id, stage_id, requested_by, status) values ($1, $2, $3, 'issued')", [P.villa, stage, U.engineer]);
    await db.as("engineer");
    const g = (await db.one("select public.request_approval('stage_completion', 'stages', $1, 'Stage test') as g", [stage])).g;
    await db.admin();
    const steps = await db.q(`select a.id, r.code as role, a.status from approvals a join roles r on r.id = a.required_role_id where request_group = $1 order by step_order`, [g]);
    assert.deepEqual(steps.map((s) => [s.role, s.status]), [["project_manager", "pending"], ["owner", "pending"]]);
    // an unrelated project manager still cannot; the general manager can
    assert.match(String((await decide(db, "pm2", steps[0].id)).error?.message), /assigned to this project/);
    assert.equal((await decide(db, "gm", steps[0].id)).error, null);
    // the same person cannot also do step 2; the owner can
    assert.ok((await decide(db, "gm", steps[1].id)).error, "gm cannot approve both steps");
    assert.equal((await decide(db, "owner", steps[1].id)).error, null);
    await db.admin();
    assert.equal((await db.one("select status from stages where id = $1", [stage])).status, "verified");

    // other project-manager steps (here a material request) stay with the project manager
    const mr = await db.one("select a.id from approvals a join roles r on r.id = a.required_role_id where a.entity_table = 'material_requests' and a.status = 'pending' and r.code = 'project_manager' limit 1");
    if (mr) assert.match(String((await decide(db, "gm", mr.id)).error?.message), /needs the project_manager role/);
  }));

test("stage amounts: milestones only owner/finance, budgets only owner/gm/project manager/qs", () =>
  inTx(async (db) => {
    await db.admin();
    const stage = await stageOf(db, P.block, 3);
    const set = async (who, b, m) => { await db.as(who); return db.attempt("select public.set_stage_amounts($1, $2, $3)", [stage, b, m]); };
    const cur = await db.one("select budget_amount b, milestone_amount m from stages where id = $1", [stage]);
    const B = Number(cur.b), M = Number(cur.m);

    // direct edits are refused for everybody signed in, the owner included
    for (const who of ["owner", "pm2", "gm"]) {
      await db.as(who);
      assert.ok(denied(await db.attempt("update stages set milestone_amount = 1 where id = $1", [stage])), `${who} direct milestone`);
      assert.ok(denied(await db.attempt("update stages set budget_amount = 1 where id = $1", [stage])), `${who} direct budget`);
    }
    await db.as("pm2");
    assert.ok((await db.attempt("insert into stages (project_id, name, seq, budget_amount) values ($1, 'x', 98, 5)", [P.block])).error, "no amounts on insert");

    // milestone: finance and owner only
    assert.match(String((await set("pm2", B, M + 10)).error?.message), /owner and Finance/);
    assert.match(String((await set("gm", B, M + 10)).error?.message), /owner and Finance/);
    assert.match(String((await set("qs", B, M + 10)).error?.message), /owner and Finance/);
    assert.match(String((await set("accountant", B, M + 10)).error?.message), /owner and Finance/);
    assert.equal((await set("finance", B, M + 10)).error, null);
    assert.match(String((await set("finance", B + 10, M + 10)).error?.message), /stage budgets/);
    // budget: gm, qs, the assigned project manager, owner
    assert.equal((await set("gm", B + 1, M + 10)).error, null);
    assert.equal((await set("qs", B + 2, M + 10)).error, null);
    assert.equal((await set("pm2", B + 3, M + 10)).error, null);
    assert.equal((await set("owner", B + 4, M + 20)).error, null);
    // people without those roles
    assert.ok((await set("engineer", B + 9, M)).error, "site engineer");
    assert.ok((await set("supervisor", B + 9, M)).error, "site supervisor");
    assert.ok((await set("marketing", B + 9, M)).error, "marketing");
    assert.ok((await set("clientA", B + 9, M)).error, "client");
    await db.admin();
    const now = await db.one("select budget_amount b, milestone_amount m from stages where id = $1", [stage]);
    assert.equal(Number(now.b), B + 4);
    assert.equal(Number(now.m), M + 20);
    // server-side logic (BOQ approval) is not blocked
    assert.equal((await db.attempt("update stages set budget_amount = 7 where id = $1", [stage])).error, null);
  }));

test("daily report progress updates the stage; managers override it and the audit log records it", () =>
  inTx(async (db) => {
    await db.admin();
    const m = await db.one("select project_id from project_members where user_id = $1 limit 1", [U.engineer]);
    const stage = await stageOf(db, m.project_id, 3);
    await db.q("update stages set status = 'pending', progress_pct = 0, completed_at = null where id = $1", [stage]);
    const report = async (who, pct) => {
      await db.as(who);
      return db.attempt(
        `insert into daily_reports (project_id, stage_id, author_id, report_date, progress, workers_present, stage_progress_pct, client_id)
         values ($1, $2, $3, current_date, 'work done', 5, $4, gen_random_uuid())`, [m.project_id, stage, U[who], pct]);
    };
    assert.equal((await report("engineer", 40)).error, null);
    await db.admin();
    let st = await db.one("select progress_pct, status from stages where id = $1", [stage]);
    assert.deepEqual([st.progress_pct, st.status], [40, "in_progress"]);
    assert.ok((await report("engineer", 140)).error, "over 100 refused");

    // a stage that belongs to another project is refused
    await db.admin();
    const other = await db.one("select id from stages where project_id <> $1 limit 1", [m.project_id]);
    await db.as("engineer");
    assert.ok((await db.attempt(
      `insert into daily_reports (project_id, stage_id, author_id, report_date, progress, workers_present, stage_progress_pct, client_id)
       values ($1, $2, $3, current_date, 'x', 1, 10, gen_random_uuid())`, [m.project_id, other.id, U.engineer])).error);

    // override: needs a reason and the right person
    const override = async (who, pct, reason) => { await db.as(who); return db.attempt("select public.override_stage_progress($1, $2, $3)", [stage, pct, reason]); };
    assert.match(String((await override("gm", 55, "  ")).error?.message), /reason/);
    assert.ok((await override("engineer", 55, "because")).error, "site engineer cannot override");
    assert.ok((await override("finance", 55, "because")).error, "finance cannot override");
    await db.admin();
    const pmOfStage = (await db.one("select manager_id from projects where id = $1", [m.project_id])).manager_id;
    const mgr = Object.entries(U).find(([, id]) => id === pmOfStage)?.[0] ?? "gm";
    assert.equal((await override(mgr === "pm" || mgr === "pm2" ? mgr : "gm", 55, "Measured on site")).error, null);
    assert.equal((await override("owner", 60, "Re-measured")).error, null);
    await db.admin();
    st = await db.one("select progress_pct from stages where id = $1", [stage]);
    assert.equal(st.progress_pct, 60);
    const log = await db.q(`select actor_id, old_values, new_values, created_at from audit_log
      where table_name = 'stages' and record_id = $1 and new_values->>'event' = 'progress_override' order by id`, [stage]);
    assert.equal(log.length, 2);
    assert.equal(log[0].old_values.progress_pct, 40);
    assert.equal(log[0].new_values.progress_pct, 55);
    assert.equal(log[0].new_values.reason, "Measured on site");
    assert.equal(log[1].old_values.progress_pct, 55);
    assert.equal(log[1].actor_id, U.owner);
    // a new report from the engineer makes his number current again
    assert.equal((await report("engineer", 70)).error, null);
    await db.admin();
    assert.equal((await db.one("select progress_pct from stages where id = $1", [stage])).progress_pct, 70);
  }));

test("site supervisor works like the site engineer: assigned projects, no money, no budgets", () =>
  inTx(async (db) => {
    await db.as("supervisor");
    assert.equal(await db.count("projects"), 0);
    assert.ok((await db.count("eng_projects")) > 0);
    for (const t of ["invoices", "payments", "journal_entries", "boq_items", "purchase_orders"]) assert.equal(await db.count(t), 0, t);
    const cols = Object.keys((await db.q("select * from eng_stages limit 1"))[0]);
    assert.ok(!cols.includes("budget_amount") && !cols.includes("milestone_amount"));
    assert.ok(denied(await db.attempt("update stages set progress_pct = 1")));
  }));

test("a project manager cannot change a project's contract value or budget", () =>
  inTx(async (db) => {
    await db.as("pm2");
    const name = await db.attempt("update projects set description = 'edited' where id = $1", [P.block]);
    assert.equal(name.error, null);
    assert.equal(name.rowCount, 1);
    assert.match(String((await db.attempt("update projects set contract_value = contract_value + 1 where id = $1", [P.block])).error?.message), /owner and general manager/);
    assert.match(String((await db.attempt("update projects set budget = budget + 1 where id = $1", [P.block])).error?.message), /owner and general manager/);
    await db.as("gm");
    assert.equal((await db.attempt("update projects set budget = budget + 1 where id = $1", [P.block])).error, null);
  }));
