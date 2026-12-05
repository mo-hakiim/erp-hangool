// HR portal and payroll: who may see and do what, and the full payroll flow
// (HR prepares → owner approves → Finance pays → Salaries / Bank booked once).
import { test } from "node:test";
import assert from "node:assert/strict";
import { inTx, U } from "./helpers.mjs";

const denied = (r) => Boolean(r.error) || r.rowCount === 0;
const emp = (n) => `a8000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const E = { gm: emp(2), finance: emp(3), hr: emp(5), engineer: emp(9), employee: emp(15) };
const MONTH = "2030-06-01"; // far from any real run, so the tests never meet demo data

async function setManagerLimit(db, amount) {
  await db.admin();
  await db.q("update settings set value = to_jsonb($1::numeric) where key = 'manager_approval_limit'", [amount]);
}

/** As admin: attendance and an advance for the employee in MONTH; returns the employee's basic salary. */
async function setupMonth(db) {
  await db.admin();
  await db.q(`insert into staff_attendance (employee_id, work_date, status) values
                ($1, '2030-06-03', 'absent'), ($1, '2030-06-04', 'absent'), ($1, '2030-06-05', 'late'), ($1, '2030-06-06', 'present')
              on conflict (employee_id, work_date) do update set status = excluded.status`, [E.employee]);
  await db.q("insert into salary_advances (employee_id, amount, advance_date, reason, recorded_by) values ($1, 100, '2030-06-10', 'test', $2)",
    [E.employee, U.hr]);
  return Number((await db.one("select base_salary from employees where id = $1", [E.employee])).base_salary);
}

async function prepare(db) {
  await db.as("hr");
  const r = await db.attempt("select public.hr_prepare_payroll($1) as id", [MONTH]);
  assert.equal(r.error, null, r.error?.message);
  return r.rows[0].id;
}

async function pendingStep(db, run) {
  await db.admin();
  return (await db.one("select id from approvals where entity_table = 'payroll_runs' and entity_id = $1 and status = 'pending'", [run]))?.id;
}

async function runStatus(db, run) {
  await db.admin();
  return (await db.one("select status from payroll_runs where id = $1", [run])).status;
}

test("HR manages employees, attendance and advances, but cannot approve or pay payroll, change roles or record payments", () =>
  inTx(async (db) => {
    await db.as("hr");
    const ins = await db.attempt(`insert into employees (full_name, job_title, department, base_salary, allowances, contract_type, contract_end, annual_leave_days, manager_id)
      values ('Test Hire', 'Mason foreman', 'Construction', 700, 50, 'fixed_term', current_date + 20, 21, $1) returning id`, [E.gm]);
    assert.equal(ins.error, null, ins.error?.message);
    assert.equal((await db.attempt("update employees set allowances = 80 where id = $1", [ins.rows[0].id])).rowCount, 1);
    assert.ok((await db.count("employees")) > 5, "HR reads every employee");
    assert.equal((await db.attempt("insert into staff_attendance (employee_id, work_date, status) values ($1, '2030-01-02', 'present')", [E.engineer])).error, null);
    assert.equal((await db.attempt("update staff_attendance set status = 'late' where employee_id = $1 and work_date = '2030-01-02'", [E.engineer])).rowCount, 1);
    assert.equal((await db.attempt("insert into salary_advances (employee_id, amount, recorded_by) values ($1, 50, $2)", [E.engineer, U.hr])).error, null);
    // Employee documents: HR files them.
    assert.equal((await db.attempt("insert into documents (title, category, employee_id, created_by) values ('ID copy', 'id', $1, $2)",
      [E.engineer, U.hr])).error, null);

    const run = await prepare(db);
    await db.as("hr");
    assert.ok(denied(await db.attempt("update payroll_runs set status = 'approved' where id = $1", [run])), "no direct status changes");
    assert.ok(denied(await db.attempt("update payroll set status = 'paid' where run_id = $1", [run])));
    assert.ok(denied(await db.attempt("insert into payroll_runs (period_month, status) values ('2030-07-01', 'approved')")));
    assert.equal((await db.attempt("select public.hr_submit_payroll($1)", [run])).error, null);
    const step = await pendingStep(db, run);
    await db.as("hr");
    assert.ok((await db.attempt("select public.decide_approval($1, true)", [step])).error, "HR cannot approve payroll");
    assert.ok((await db.attempt("select public.finance_pay_payroll($1)", [run])).error, "HR cannot pay payroll");
    assert.ok(denied(await db.attempt("insert into user_roles (user_id, role_id) select $1, id from roles where code = 'owner'", [U.hr])));
    assert.ok(denied(await db.attempt("insert into payments (project_id, amount, method, recorded_by) select id, 10, 'cash', $1 from projects limit 1", [U.hr])));
    assert.ok(denied(await db.attempt("update profiles set is_active = false where id = $1", [U.engineer])));
  }));

test("payroll run: HR prepares and submits, only the owner approves, Finance pays and Salaries / Bank is booked once", () =>
  inTx(async (db) => {
    await setManagerLimit(db, 10000000); // the manager limit must not open payroll to the general manager
    const basic = await setupMonth(db);
    const run = await prepare(db);

    await db.admin();
    const line = await db.one("select * from payroll where run_id = $1 and employee_id = $2", [run, E.employee]);
    const allowances = Number(line.allowances);
    const absence = Math.round((basic / 30) * 2 * 100) / 100;
    assert.equal(Number(line.absent_days), 2, "absent days counted, late is not");
    assert.equal(Number(line.absence_deduction), absence);
    assert.equal(Number(line.advance_deduction), 100);
    assert.equal(Number(line.net), Math.round((basic + allowances - absence - 100) * 100) / 100);
    const totals = await db.one("select r.total_net, (select sum(net) from payroll where run_id = r.id) as sum_net, r.employee_count, (select count(*)::int from payroll where run_id = r.id) n from payroll_runs r where r.id = $1", [run]);
    assert.equal(Number(totals.total_net), Number(totals.sum_net));
    assert.equal(totals.employee_count, totals.n);
    assert.equal((await db.one("select payroll_run_id from salary_advances where employee_id = $1 and advance_date = '2030-06-10'", [E.employee])).payroll_run_id, run);

    // HR adjusts a line, rebuilding the run keeps the advance once.
    await db.as("hr");
    assert.equal((await db.attempt("select public.hr_set_payroll_line($1, 10, 'Uniform')", [line.id])).error, null);
    assert.ok((await db.attempt("select public.hr_set_payroll_line($1, 999999, null)", [line.id])).error, "deductions cannot exceed pay");

    // Finance sees nothing while it is a draft.
    await db.as("finance");
    assert.equal(await db.count("payroll_runs", "id = $1", [run]), 0);
    assert.equal(await db.count("payroll_pay_list", "run_id = $1", [run]), 0);

    // The owner cannot submit (they approve), HR submits.
    await db.as("owner");
    assert.ok((await db.attempt("select public.hr_submit_payroll($1)", [run])).error);
    await db.as("hr");
    assert.equal((await db.attempt("select public.hr_submit_payroll($1)", [run])).error, null);
    assert.equal(await runStatus(db, run), "pending");
    await db.as("hr");
    assert.ok((await db.attempt("select public.hr_set_payroll_line($1, 0, null)", [line.id])).error, "a submitted run is fixed");
    assert.ok((await db.attempt("select public.hr_prepare_payroll($1)", [MONTH])).error, "a submitted run cannot be rebuilt");

    const step = await pendingStep(db, run);
    for (const who of ["gm", "finance", "accountant"]) {
      await db.as(who);
      assert.ok((await db.attempt("select public.decide_approval($1, true)", [step])).error, `${who} cannot approve payroll`);
    }
    await db.as("finance");
    assert.ok((await db.attempt("select public.finance_pay_payroll($1)", [run])).error, "not before the owner approves");
    await db.as("owner");
    assert.equal((await db.attempt("select public.decide_approval($1, true)", [step])).error, null);
    assert.equal(await runStatus(db, run), "approved");

    // Finance: run totals and the pay list, no individual salary lines, no employee records.
    await db.as("finance");
    assert.equal(await db.count("payroll_runs", "id = $1", [run]), 1);
    assert.ok((await db.count("payroll_pay_list", "run_id = $1", [run])) >= 1);
    assert.equal(await db.count("payroll", "run_id = $1 and employee_id is distinct from public.my_employee_id()", [run]), 0,
      "only their own payslip line");
    assert.equal(await db.count("employees", "user_id is distinct from $1", [U.finance]), 0);
    const journalsBefore = await db.count("journal_entries", "source_table = 'payroll_runs' and source_id = $1", [run]);
    assert.equal((await db.attempt("select public.finance_pay_payroll($1)", [run])).error, null);
    assert.ok((await db.attempt("select public.finance_pay_payroll($1)", [run])).error, "cannot pay twice");
    assert.equal(await runStatus(db, run), "paid");

    await db.admin();
    assert.equal(journalsBefore, 0);
    const lines = await db.q(`select a.code, l.debit, l.credit from journal_entries j join journal_lines l on l.entry_id = j.id
                              join chart_of_accounts a on a.id = l.account_id where j.source_table = 'payroll_runs' and j.source_id = $1`, [run]);
    const net = Number((await db.one("select total_net from payroll_runs where id = $1", [run])).total_net);
    assert.equal(lines.length, 2, "one entry for the whole run");
    assert.equal(Number(lines.find((l) => l.code === "5200").debit), net);
    assert.equal(lines.reduce((s, l) => s + Number(l.credit), 0), net);
    assert.equal(await db.count("journal_entries", "source_table = 'payroll' and source_id in (select id from payroll where run_id = $1)", [run]), 0,
      "no extra entry per line");
    assert.equal(await db.count("payroll", "run_id = $1 and status <> 'paid'", [run]), 0);

    // The advance is now fixed; the employee sees the payslip.
    await db.as("hr");
    assert.ok(denied(await db.attempt("update salary_advances set amount = 1 where payroll_run_id = $1", [run])));
    assert.ok(denied(await db.attempt("delete from salary_advances where payroll_run_id = $1", [run])));
    await db.as("employee");
    assert.equal(await db.count("payroll", "run_id = $1", [run]), 1);
  }));

test("a rejected run goes back to HR to rebuild and submit again", () =>
  inTx(async (db) => {
    await setupMonth(db);
    const run = await prepare(db);
    await db.as("hr");
    await db.q("select public.hr_submit_payroll($1)", [run]);
    const step = await pendingStep(db, run);
    await db.as("owner");
    assert.ok((await db.attempt("select public.decide_approval($1, false)", [step])).error, "a reason is required");
    assert.equal((await db.attempt("select public.decide_approval($1, false, 'Check the absences')", [step])).error, null);
    assert.equal(await runStatus(db, run), "rejected");
    await db.admin();
    assert.equal((await db.one("select rejection_reason from payroll_runs where id = $1", [run])).rejection_reason, "Check the absences");
    const again = await prepare(db);
    assert.equal(again, run, "same run, rebuilt");
    assert.equal(await runStatus(db, run), "draft");
    await db.admin();
    assert.equal(await db.count("salary_advances", "payroll_run_id = $1", [run]), 1, "the advance is deducted once");
    await db.as("hr");
    assert.equal((await db.attempt("select public.hr_submit_payroll($1)", [run])).error, null);
  }));

test("general manager: reads employees (no salaries) and attendance, decides leave only for his team, no payroll", () =>
  inTx(async (db) => {
    await db.admin();
    await db.q("update employees set manager_id = $1 where id = $2", [E.gm, E.employee]);
    await db.q("update employees set manager_id = null where id = $1", [E.engineer]);
    await setupMonth(db);
    const run = await prepare(db);

    await db.as("gm");
    assert.ok((await db.count("hr_employee_list")) > 5);
    assert.equal(await db.count("hr_employee_list", "base_salary is not null or allowances is not null"), 0);
    assert.ok((await db.count("staff_attendance", "employee_id = $1", [E.employee])) >= 1);
    assert.ok(denied(await db.attempt("insert into staff_attendance (employee_id, work_date, status) values ($1, '2030-01-09', 'present')", [E.engineer])));
    assert.ok(denied(await db.attempt("update staff_attendance set status = 'present' where employee_id = $1", [E.employee])));
    assert.ok(denied(await db.attempt("update employees set job_title = 'x' where id = $1", [E.employee])));
    assert.ok(denied(await db.attempt("insert into salary_advances (employee_id, amount, recorded_by) values ($1, 5, $2)", [E.employee, U.gm])));
    assert.equal(await db.count("payroll_runs"), 0);
    assert.equal(await db.count("payroll_pay_list"), 0);
    assert.equal(await db.count("salary_advances", "employee_id <> $1", [E.gm]), 0);
    assert.equal(await db.count("payroll", "employee_id is distinct from public.my_employee_id()"), 0);
    assert.ok((await db.attempt("select public.hr_prepare_payroll($1)", [MONTH])).error);
    assert.ok((await db.attempt("select public.hr_submit_payroll($1)", [run])).error);

    // Team member's leave: the general manager decides it, and the days show as leave on the attendance sheet.
    await db.as("employee");
    const mine = await db.attempt("select public.request_leave('annual', '2030-08-03', '2030-08-05', 'Wedding') as id");
    assert.equal(mine.error, null, mine.error?.message);
    await db.admin();
    const s1 = (await db.one("select id from approvals where entity_id = $1 and status = 'pending'", [mine.rows[0].id])).id;
    await db.as("gm");
    assert.equal((await db.attempt("select public.decide_approval($1, true)", [s1])).error, null);
    await db.admin();
    assert.equal((await db.one("select status from leave_requests where id = $1", [mine.rows[0].id])).status, "approved");
    assert.equal(await db.count("staff_attendance", "employee_id = $1 and work_date between '2030-08-03' and '2030-08-05' and status = 'leave'", [E.employee]), 3);

    // Not his team: refused.
    await db.as("engineer");
    const other = await db.attempt("select public.request_leave('sick', '2030-08-10', '2030-08-11', 'Flu') as id");
    assert.equal(other.error, null, other.error?.message);
    await db.admin();
    const s2 = (await db.one("select id from approvals where entity_id = $1 and status = 'pending'", [other.rows[0].id])).id;
    await db.as("gm");
    assert.ok((await db.attempt("select public.decide_approval($1, true)", [s2])).error, "not his team");
    // HR decides it.
    await db.as("hr");
    assert.equal((await db.attempt("select public.decide_approval($1, false, 'Busy week')", [s2])).error, null);
    await db.admin();
    assert.equal((await db.one("select status from leave_requests where id = $1", [other.rows[0].id])).status, "rejected");
  }));

test("staff see only their own payslips, leave, attendance, advances and documents", () =>
  inTx(async (db) => {
    await setupMonth(db);
    const run = await prepare(db);
    await db.as("hr");
    const docId = "a8d00000-0000-4000-8000-000000000001";
    const doc = await db.attempt("insert into documents (id, title, category, employee_id, created_by) values ($3, 'Contract', 'contract', $1, $2)",
      [E.employee, U.hr, docId]);
    assert.equal(doc.error, null, doc.error?.message);
    doc.rows = [{ id: docId }];

    await db.as("employee");
    assert.equal(await db.count("payroll", "run_id = $1", [run]), 0, "draft payslips are not shown");
    assert.equal(await db.count("payroll", "employee_id <> public.my_employee_id()"), 0);
    assert.equal(await db.count("employees"), 1);
    assert.equal(await db.count("hr_employee_list"), 0);
    assert.equal(await db.count("staff_attendance", "employee_id <> public.my_employee_id()"), 0);
    assert.ok((await db.count("staff_attendance")) >= 1);
    assert.equal(await db.count("salary_advances", "employee_id <> public.my_employee_id()"), 0);
    assert.ok((await db.count("salary_advances")) >= 1);
    assert.equal(await db.count("payroll_runs"), 0);
    assert.equal(await db.count("payroll_pay_list"), 0);
    const bal = await db.q("select * from leave_balances(2030)");
    assert.equal(bal.length, 1);
    assert.equal(bal[0].employee_id, E.employee);
    assert.equal(await db.count("documents", "id = $1", [doc.rows[0].id]), 1, "own document");
    assert.ok(denied(await db.attempt("insert into staff_attendance (employee_id, work_date, status) values (public.my_employee_id(), '2030-01-05', 'present')")));
    assert.ok(denied(await db.attempt("insert into salary_advances (employee_id, amount, recorded_by) values (public.my_employee_id(), 5, $1)", [U.employee])));
    assert.ok((await db.attempt("select public.request_leave('annual', '2030-09-01', '2030-09-02', null, $1)", [E.engineer])).error,
      "cannot request leave for someone else");
    assert.ok((await db.attempt("select public.request_leave('annual', '2030-09-01', '2030-12-31')")).error, "more than the annual balance");
    const lv = await db.attempt("select public.request_leave('annual', '2030-09-01', '2030-09-02', 'Trip') as id");
    assert.equal(lv.error, null, lv.error?.message);
    assert.ok((await db.attempt("select public.request_leave('sick', '2030-09-02', '2030-09-03')")).error, "overlapping dates");
    assert.equal((await db.attempt("select public.cancel_leave($1)", [lv.rows[0].id])).error, null);
    await db.admin();
    assert.equal(await db.count("approvals", "entity_id = $1 and status = 'pending'", [lv.rows[0].id]), 0);

    // Others never see an employee's documents: not Finance, not the general manager, not colleagues.
    for (const who of ["finance", "gm", "engineer", "accountant"]) {
      await db.as(who);
      assert.equal(await db.count("documents", "id = $1", [doc.rows[0].id]), 0, `${who} must not see employee documents`);
      assert.ok(denied(await db.attempt("update documents set title = 'x' where id = $1", [doc.rows[0].id])));
    }
    await db.as("gm");
    assert.ok(denied(await db.attempt("delete from documents where id = $1", [doc.rows[0].id])));
  }));

test("clients see nothing of HR or payroll", () =>
  inTx(async (db) => {
    await setupMonth(db);
    await prepare(db);
    await db.as("clientA");
    for (const t of ["employees", "staff_attendance", "leave_requests", "payroll", "payroll_runs", "salary_advances",
                     "hr_employee_list", "payroll_pay_list"]) {
      assert.equal(await db.count(t), 0, `client → ${t}`);
    }
    assert.equal((await db.q("select * from leave_balances()")).length, 0);
    assert.ok((await db.attempt("select public.request_leave('annual', '2030-09-01', '2030-09-02')")).error);
    assert.ok((await db.attempt("select public.hr_prepare_payroll($1)", [MONTH])).error);
  }));
