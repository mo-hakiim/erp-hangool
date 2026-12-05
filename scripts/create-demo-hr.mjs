// Demo data for the HR portal (test project only). Safe to re-run.
//   * 8 employees (7 linked to the @hangooldevelopment.com demo logins, 1 driver without a login);
//     the general manager's team: site engineer, architect, storekeeper and driver;
//   * one month of attendance (last month, Saturday–Thursday) plus this month so far;
//   * 2 leave requests: the site engineer's (approved by the general manager, his team) and Finance's (pending for HR);
//   * 1 salary advance (driver), deducted by the payroll run;
//   * last month's payroll run, done as the real demo accounts through the same functions the app uses:
//     prepared and submitted by HR → approved by the owner → paid by Finance (Salaries / Bank).
// Run node scripts/create-demo-staff.mjs first (it creates the demo accounts, including hr@).
//
//   node scripts/create-demo-hr.mjs
import { connect } from "./db.mjs";

const MAIN_BANK = "b1000000-0000-4000-8000-000000000001";
// no, email, name, job, department, salary, allowances, contract, contract end (days from today), manager no, phone
const EMPLOYEES = [
  ["EMP-HG-001", "manager@hangooldevelopment.com", "Hangool General Manager", "General manager", "Management", 2400, 300, "permanent", null, null, "+252 63 450 0001"],
  ["EMP-HG-002", "finance@hangooldevelopment.com", "Hangool Finance", "Finance officer", "Finance", 1300, 150, "permanent", null, "EMP-HG-001", "+252 63 450 0002"],
  ["EMP-HG-003", "hr@hangooldevelopment.com", "Hangool HR", "HR officer", "HR", 1100, 120, "permanent", null, "EMP-HG-001", "+252 63 450 0003"],
  ["EMP-HG-004", "engineering@hangooldevelopment.com", "Hangool Site Engineer", "Site engineer", "Construction", 1500, 200, "permanent", null, "EMP-HG-001", "+252 63 450 0004"],
  ["EMP-HG-005", "procurement@hangooldevelopment.com", "Hangool Procurement", "Procurement officer", "Supply", 1000, 100, "permanent", null, "EMP-HG-001", "+252 63 450 0005"],
  ["EMP-HG-006", "store@hangooldevelopment.com", "Hangool Storekeeper", "Storekeeper", "Supply", 750, 80, "fixed_term", 120, "EMP-HG-001", "+252 63 450 0006"],
  ["EMP-HG-007", "architect@hangooldevelopment.com", "Hangool Architect", "Architect", "Design", 1400, 150, "fixed_term", 20, "EMP-HG-001", "+252 63 450 0007"],
  ["EMP-HG-008", null, "Cabdi Warsame (driver)", "Driver", "Construction", 450, 60, "casual", 25, "EMP-HG-001", "+252 63 450 0008"],
];
// Absent / late days in the attendance month (day of month).
const ABSENT = { "EMP-HG-004": [6], "EMP-HG-008": [11, 24] };
const LATE = { "EMP-HG-006": [4, 12, 26], "EMP-HG-008": [3] };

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
    const r = await fn(id);
    await db.query("commit");
    return r;
  } catch (e) {
    await db.query("rollback");
    throw e;
  }
}
const iso = (d) => d.toISOString().slice(0, 10);
const addDays = (d, n) => new Date(d.getTime() + n * 86400000);

try {
  const now = new Date();
  const todayIso = now.toLocaleDateString("en-CA");
  const month = new Date(Date.UTC(now.getFullYear(), now.getMonth() - 1, 1)); // last month
  const monthIso = iso(month);
  const monthEnd = new Date(Date.UTC(now.getFullYear(), now.getMonth(), 0));
  const day = (n) => iso(new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), n)));

  // ---------------------------------------------------------------- employees (as HR)
  const ids = {};
  const users = {};
  for (const [, email] of EMPLOYEES) if (email) users[email] = await userId(email); // read before switching to the HR user
  await as("hr@hangooldevelopment.com", async () => {
    for (const [no, email, name, job, dep, salary, allow, contract, endIn, , phone] of EMPLOYEES) {
      const user = email ? users[email] : null;
      const row = [name, job, dep, salary, allow, contract, endIn == null ? null : iso(addDays(now, endIn)), phone, user,
        iso(addDays(now, -400 - Number(no.slice(-1)) * 90))];
      const [found] = await q("select id from public.employees where employee_no = $1", [no]);
      if (found) {
        await q(`update public.employees set full_name = $2, job_title = $3, department = $4, base_salary = $5, allowances = $6,
                   contract_type = $7, contract_end = $8, phone = $9, user_id = $10, hire_date = $11, status = 'active' where id = $1`, [found.id, ...row]);
        ids[no] = found.id;
      } else {
        const [r] = await q(`insert into public.employees (full_name, job_title, department, base_salary, allowances, contract_type, contract_end,
                               phone, user_id, hire_date, employee_no, annual_leave_days) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, 24) returning id`, [...row, no]);
        ids[no] = r.id;
      }
    }
    for (const [no, , , , , , , , , mgr] of EMPLOYEES) {
      await q("update public.employees set manager_id = $2 where id = $1", [ids[no], mgr ? ids[mgr] : null]);
    }
  });
  console.log(`employees: ${EMPLOYEES.length} (general manager's team: engineer, architect, storekeeper, driver)`);

  // ---------------------------------------------------------------- attendance (as HR): last month + this month so far
  const [run0] = await q("select status from public.payroll_runs where period_month = $1", [monthIso]);
  const monthLocked = run0 && !["draft", "rejected"].includes(run0.status);
  await as("hr@hangooldevelopment.com", async () => {
    let n = 0;
    for (let d = new Date(month); iso(d) <= todayIso; d = addDays(d, 1)) {
      if (d.getUTCDay() === 5) continue; // Friday off
      if (monthLocked && d <= monthEnd) continue; // last month is already paid: leave its sheet as it was
      const inMonth = d <= monthEnd;
      for (const [no] of EMPLOYEES) {
        const dom = d.getUTCDate();
        const status = inMonth && ABSENT[no]?.includes(dom) ? "absent" : inMonth && LATE[no]?.includes(dom) ? "late" : "present";
        await q(`insert into public.staff_attendance (employee_id, work_date, status) values ($1, $2, $3)
                 on conflict (employee_id, work_date) do update set status = excluded.status where public.staff_attendance.status <> 'leave'`,
          [ids[no], iso(d), status]);
        n++;
      }
    }
    console.log(`attendance: ${n} day marks`);
  });

  // ---------------------------------------------------------------- leave
  const REASON_ENG = "Demo: family visit in Burco";
  const REASON_FIN = "Demo: brother's wedding";
  const [engLeave] = await q("select id, status from public.leave_requests where employee_id = $1 and reason = $2", [ids["EMP-HG-004"], REASON_ENG]);
  if (!engLeave) {
    const leaveId = await as("engineering@hangooldevelopment.com", async () =>
      (await q("select public.request_leave('annual', $1, $2, $3) as id", [day(17), day(19), REASON_ENG]))[0].id);
    const [step] = await q("select id from public.approvals where entity_table = 'leave_requests' and entity_id = $1 and status = 'pending'", [leaveId]);
    await as("manager@hangooldevelopment.com", () => q("select public.decide_approval($1, true, 'Enjoy the visit')", [step.id]));
    console.log("leave 1: site engineer, annual, approved by the general manager (his team)");
  } else console.log(`leave 1: already there (${engLeave.status})`);
  const [finLeave] = await q("select id, status from public.leave_requests where employee_id = $1 and reason = $2", [ids["EMP-HG-002"], REASON_FIN]);
  if (!finLeave) {
    await as("finance@hangooldevelopment.com", () =>
      q("select public.request_leave('annual', $1, $2, $3)", [iso(addDays(now, 9)), iso(addDays(now, 11)), REASON_FIN]));
    console.log("leave 2: Finance, annual, waiting for HR");
  } else console.log(`leave 2: already there (${finLeave.status})`);

  // ---------------------------------------------------------------- advance
  const ADV = "Demo: rent advance";
  const [adv] = await q("select id from public.salary_advances where employee_id = $1 and reason = $2", [ids["EMP-HG-008"], ADV]);
  if (!adv) {
    await as("hr@hangooldevelopment.com", (me) => q("insert into public.salary_advances (employee_id, amount, advance_date, reason, recorded_by) values ($1, 100, $2, $3, $4)",
      [ids["EMP-HG-008"], day(10), ADV, me]));
    console.log("advance: 100 to the driver");
  } else console.log("advance: already there");

  // ---------------------------------------------------------------- payroll run: HR → owner → Finance
  let [run] = await q("select id, status from public.payroll_runs where period_month = $1", [monthIso]);
  if (!run || run.status === "draft" || run.status === "rejected") {
    const runId = await as("hr@hangooldevelopment.com", async () => {
      const [{ id }] = await q("select public.hr_prepare_payroll($1) as id", [monthIso]);
      await q("select public.hr_submit_payroll($1)", [id]);
      return id;
    });
    run = { id: runId, status: "pending" };
    console.log("payroll: prepared and submitted by HR");
  }
  if (run.status === "pending") {
    const [step] = await q("select id from public.approvals where entity_table = 'payroll_runs' and entity_id = $1 and status = 'pending'", [run.id]);
    await as("owner@hangooldevelopment.com", () => q("select public.decide_approval($1, true, 'Approved')", [step.id]));
    run.status = "approved";
    console.log("payroll: approved by the owner");
  }
  if (run.status === "approved") {
    await as("finance@hangooldevelopment.com", () => q("select public.finance_pay_payroll($1, $2)", [run.id, MAIN_BANK]));
    console.log("payroll: paid by Finance (Salaries / Bank booked)");
  }
  const [r] = await q("select run_no, employee_count, total_net, status from public.payroll_runs where id = $1", [run.id]);
  console.log(`payroll ${r.run_no}: ${r.employee_count} staff, net ${r.total_net}, ${r.status}`);
} finally {
  await db.end();
}
