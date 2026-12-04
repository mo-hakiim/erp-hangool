// Finance and General Manager portals: who may touch staff, progress, money and settings.
import { test } from "node:test";
import assert from "node:assert/strict";
import { inTx, U, P, C } from "./helpers.mjs";

const denied = (r) => Boolean(r.error) || r.rowCount === 0;

async function account(db, code = "5500") {
  await db.admin();
  return (await db.one("select id from chart_of_accounts where code = $1", [code])).id;
}

async function recordExpense(db, who, amount, project = null) {
  const acct = await account(db);
  await db.as(who);
  return db.attempt("select public.record_expense(current_date, $1, $2, 'Test expense', $3, 'cash', null) as id", [acct, project, amount]);
}

async function setLimits(db, expense, manager) {
  await db.admin();
  await db.q("update settings set value = to_jsonb($1::numeric) where key = 'expense_approval_limit'", [expense]);
  await db.q("update settings set value = to_jsonb($1::numeric) where key = 'manager_approval_limit'", [manager]);
}

test("finance cannot touch staff, roles, project progress or milestones", () =>
  inTx(async (db) => {
    await db.as("finance");
    assert.ok(denied(await db.attempt("insert into user_roles (user_id, role_id) select $1, id from roles where code = 'owner'", [U.finance])));
    assert.ok(denied(await db.attempt("select public.admin_set_role($1, 'finance', false)", [U.gm])));
    assert.ok(denied(await db.attempt("update user_roles set revoked_at = now() where user_id = $1", [U.gm])));
    assert.ok(denied(await db.attempt("update profiles set is_active = false where id = $1", [U.engineer])));
    assert.ok(denied(await db.attempt("update profiles set full_name = 'x' where id = $1", [U.engineer])));
    assert.ok(denied(await db.attempt("update stages set progress_pct = 99 where project_id = $1", [P.villa])));
    assert.ok(denied(await db.attempt("insert into stages (project_id, name, seq) values ($1, 'x', 99)", [P.villa])));
    assert.ok(denied(await db.attempt("delete from stages where project_id = $1", [P.villa])));
    assert.ok(denied(await db.attempt("update projects set status = 'on_hold', end_date = current_date where id = $1", [P.villa])));
    assert.ok(denied(await db.attempt("insert into project_members (project_id, user_id, role_id) select $1, $2, id from roles where code = 'site_engineer'", [P.villa, U.engineer2])));
    assert.ok(denied(await db.attempt("update settings set value = '1' where key = 'expense_approval_limit'")));
  }));

test("finance does the money work: invoices, payments, receipts, overdue check", () =>
  inTx(async (db) => {
    await db.as("finance");
    const inv = await db.attempt(
      "insert into invoices (project_id, client_id, invoice_type, amount, due_date, status, created_by) values ($1, $2, 'extra', 500, current_date - 1, 'pending', $3) returning id",
      [P.villa, C.A, U.finance]);
    assert.equal(inv.error, null);
    const pay = await db.attempt(
      "insert into payments (client_id, project_id, invoice_id, recorded_by, payment_type, amount, method, status) values ($1, $2, $3, $4, 'extra', 200, 'zaad', 'confirmed') returning id",
      [C.A, P.villa, inv.rows[0].id, U.finance]);
    assert.equal(pay.error, null);
    const rct = await db.attempt("insert into receipts (payment_id, issued_by) values ($1, $2) returning receipt_no", [pay.rows[0].id, U.finance]);
    assert.equal(rct.error, null);
    assert.ok(rct.rows[0].receipt_no, "receipt number is automatic");
    assert.equal((await db.attempt("select public.finance_mark_overdue()")).error, null);
    // Receipt files may go on any project; other kinds of documents may not.
    assert.equal((await db.attempt("insert into documents (project_id, title, category, created_by) values ($1, 'r', 'receipt', $2)", [P.villa, U.finance])).error, null);
    assert.ok(denied(await db.attempt("insert into documents (project_id, title, category, created_by) values ($1, 'c', 'contract', $2)", [P.villa, U.finance])));
  }));

test("expense limit: small expenses are paid at once, big ones wait for the owner", () =>
  inTx(async (db) => {
    await setLimits(db, 1000, 0);
    const small = await recordExpense(db, "finance", 400, P.villa);
    assert.equal(small.error, null);
    const big = await recordExpense(db, "finance", 3000);
    assert.equal(big.error, null);
    await db.admin();
    assert.equal((await db.one("select status from expenses where id = $1", [small.rows[0].id])).status, "paid");
    assert.equal((await db.one("select status from expenses where id = $1", [big.rows[0].id])).status, "pending");
    const steps = await db.q("select a.id, r.code from approvals a join roles r on r.id = a.required_role_id where entity_id = $1", [big.rows[0].id]);
    assert.deepEqual(steps.map((s) => s.code), ["owner"]);
    // Finance cannot approve, change the amount, or mark it paid before approval.
    await db.as("finance");
    assert.ok((await db.attempt("select public.decide_approval($1, true)", [steps[0].id])).error);
    assert.ok((await db.attempt("update expenses set amount = 10 where id = $1", [big.rows[0].id])).error);
    assert.ok((await db.attempt("update expenses set status = 'paid' where id = $1", [big.rows[0].id])).error);
    await db.as("owner");
    assert.equal((await db.attempt("select public.decide_approval($1, true)", [steps[0].id])).error, null);
    await db.as("finance");
    assert.equal((await db.attempt("update expenses set status = 'paid' where id = $1", [big.rows[0].id])).error, null);
  }));

test("general manager cannot create or edit money records", () =>
  inTx(async (db) => {
    await db.as("gm");
    assert.ok((await db.count("invoices")) > 0, "can read invoices");
    assert.ok(denied(await db.attempt("insert into invoices (project_id, client_id, amount, status) values ($1, $2, 100, 'pending')", [P.villa, C.A])));
    assert.ok(denied(await db.attempt("update invoices set amount = 1")));
    assert.ok(denied(await db.attempt("insert into payments (client_id, project_id, payment_type, amount, method, status) values ($1, $2, 'other', 10, 'cash', 'confirmed')", [C.A, P.villa])));
    assert.ok(denied(await db.attempt("update payments set amount = 1")));
    assert.ok(denied(await db.attempt("insert into receipts (payment_id, issued_by) select id, $1 from payments limit 1", [U.gm])));
    assert.ok(denied(await db.attempt("update expenses set description = 'x'")));
    assert.ok(denied(await db.attempt("delete from expenses")));
    assert.ok(denied(await db.attempt("insert into expenses (account_id, project_id, description, amount, recorded_by) select id, $1, 'x', 10, $2 from chart_of_accounts where code = '5500'", [P.villa, U.gm])));
    assert.ok((await db.attempt("select public.finance_mark_overdue()")).error);
    assert.ok(denied(await db.attempt("insert into journal_entries (memo) values ('x')")));
    assert.ok(denied(await db.attempt("insert into supplier_payments (supplier_id, recorded_by, amount, method) select id, $1, 10, 'cash' from suppliers limit 1", [U.gm])));
    assert.equal(await db.count("payroll", "employee_id is distinct from public.my_employee_id()"), 0, "no payroll for the general manager except their own");
    const exp = await recordExpense(db, "gm", 10);
    assert.ok(exp.error, "record_expense refused");
  }));

test("general manager runs projects, the team and client requests", () =>
  inTx(async (db) => {
    await db.as("gm");
    assert.equal((await db.attempt("update projects set location = 'Hargeisa' where id = $1", [P.villa])).rowCount, 1);
    assert.equal((await db.attempt("update stages set progress_pct = 55 where id = (select id from stages where project_id = $1 order by seq limit 1)", [P.villa])).rowCount, 1);
    assert.equal((await db.attempt("insert into project_members (project_id, user_id, role_id) select $1, $2, id from roles where code = 'site_engineer'", [P.school, U.engineer2])).error, null);
    assert.ok((await db.count("user_roles")) > 3, "sees staff roles");
    assert.ok(denied(await db.attempt("insert into user_roles (user_id, role_id) select $1, id from roles where code = 'owner'", [U.gm])));
    assert.ok((await db.attempt("select public.admin_staff_list()")).error, "no account management");
  }));

test("general manager decides owner steps only up to the manager limit", () =>
  inTx(async (db) => {
    await setLimits(db, 100, 2000);
    const mid = await recordExpense(db, "finance", 1500);
    const big = await recordExpense(db, "finance", 4000);
    await db.admin();
    const step = async (e) => (await db.one("select id from approvals where entity_id = $1", [e.rows[0].id])).id;
    const sMid = await step(mid), sBig = await step(big);
    await db.as("gm");
    assert.match(String((await db.attempt("select public.decide_approval($1, true)", [sBig])).error?.message), /owner/);
    assert.equal((await db.attempt("select public.decide_approval($1, true)", [sMid])).error, null);
    await db.admin();
    assert.equal((await db.one("select status from expenses where id = $1", [mid.rows[0].id])).status, "approved");
    assert.equal((await db.one("select status from expenses where id = $1", [big.rows[0].id])).status, "pending");
    // Limit 0 switches it off.
    await setLimits(db, 100, 0);
    await db.as("gm");
    assert.ok((await db.attempt("select public.decide_approval($1, true)", [sBig])).error);
  }));

test("only the owner sees owner-only settings", () =>
  inTx(async (db) => {
    await db.admin();
    await db.q("insert into settings (key, value) values ('owner_only_test', '\"secret\"')");
    for (const who of ["finance", "gm", "engineer"]) {
      await db.as(who);
      assert.equal(await db.count("settings", "key = 'owner_only_test'"), 0, `${who} must not see it`);
      assert.equal(await db.count("settings", "key = 'expense_approval_limit'"), 1);
      assert.ok(denied(await db.attempt("update settings set value = '0' where key = 'manager_approval_limit'")));
    }
    await db.as("clientA");
    assert.equal(await db.count("settings", "key not in ('company','currency')"), 0);
    await db.as("owner");
    assert.equal(await db.count("settings", "key = 'owner_only_test'"), 1);
  }));

test("clients are still limited to their own data", () =>
  inTx(async (db) => {
    await db.as("clientA");
    assert.equal(await db.count("invoices", "client_id <> $1", [C.A]), 0);
    assert.equal(await db.count("payments", "client_id <> $1", [C.A]), 0);
    assert.equal(await db.count("expenses"), 0);
    assert.equal(await db.count("approvals", "requested_by <> $1", [U.clientA]), 0);
    assert.ok((await recordExpense(db, "clientA", 10)).error);
  }));

test("issued invoices keep their amount; paid ones cannot be cancelled; drafts can change", () =>
  inTx(async (db) => {
    await db.as("finance");
    const draft = (await db.one("insert into invoices (project_id, client_id, amount, status) values ($1, $2, 100, 'draft') returning id", [P.villa, C.A])).id;
    assert.equal((await db.attempt("update invoices set amount = 150 where id = $1", [draft])).error, null);
    assert.equal((await db.attempt("update invoices set status = 'pending' where id = $1", [draft])).error, null);
    assert.ok((await db.attempt("update invoices set amount = 999 where id = $1", [draft])).error, "issued amount is fixed");
    assert.ok((await db.attempt("update invoices set status = 'draft' where id = $1", [draft])).error, "no going back to draft");
    assert.equal((await db.attempt("update invoices set due_date = current_date + 30 where id = $1", [draft])).error, null);
    await db.q("insert into payments (client_id, project_id, invoice_id, recorded_by, payment_type, amount, method, status) values ($1, $2, $3, $4, 'other', 50, 'cash', 'confirmed')", [C.A, P.villa, draft, U.finance]);
    assert.ok((await db.attempt("update invoices set status = 'cancelled' where id = $1", [draft])).error, "has a payment");
  }));
