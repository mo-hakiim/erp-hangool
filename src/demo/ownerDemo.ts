// ============================================================================
// ALL sample data for the Owner portal lives in this one file.
// Screens that import from here show a "Demo data" badge. To make a screen live, replace
// its import from this file with a Supabase query that returns the same shape.
// ============================================================================

const day = 86_400_000;
const iso = (offsetDays: number, hour = 9) => {
  const d = new Date(Date.now() + offsetDays * day);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};
const dateOnly = (offsetDays: number) => iso(offsetDays).slice(0, 10);
const months = (() => {
  const out: string[] = [];
  const now = new Date();
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    out.push(d.toLocaleString("en-GB", { month: "short" }));
  }
  return out;
})();

// ---------------------------------------------------------------- overview

const monthlyIncome = [62, 58, 71, 66, 80, 77, 85, 92, 88, 96, 104, 99].map((k) => k * 1000);
const monthlyExpense = [48, 47, 55, 52, 61, 60, 63, 70, 69, 72, 78, 74].map((k) => k * 1000);

export const overviewDemo = {
  kpis: {
    revenue: monthlyIncome.reduce((a, b) => a + b, 0),
    revenueTrend: 8,
    expenses: monthlyExpense.reduce((a, b) => a + b, 0),
    expensesTrend: 5,
    cash: 18_450,
    bank: 142_300,
    receivable: 64_900,
    payable: 27_350,
  },
  projects: { active: 7, completed: 23, delayed: 2 },
  projectProgress: [
    { name: "Axmed family villa", progress: 64, planned: 70 },
    { name: "Khadra commercial block", progress: 31, planned: 28 },
    { name: "Primary school extension", progress: 88, planned: 100 },
    { name: "Jigjiga Yar apartments B", progress: 45, planned: 50 },
    { name: "Masalaha clinic", progress: 12, planned: 10 },
    { name: "Shacab warehouse", progress: 73, planned: 75 },
  ],
  budgetVsActual: [
    { project: "Villa", budget: 73_900, actual: 47_100 },
    { project: "Comm. block", budget: 118_600, actual: 36_800 },
    { project: "School", budget: 55_300, actual: 52_900 },
    { project: "Apartments B", budget: 210_000, actual: 98_400 },
    { project: "Clinic", budget: 64_000, actual: 7_200 },
    { project: "Warehouse", budget: 41_500, actual: 30_100 },
  ],
  attendance: { present: 38, absent: 4, onLeave: 3, labourers: 61 },
  payroll: { total: 31_840, staff: 45, paid: 0, month: months[11] },
  construction: { onSchedule: 71, stagesDone: 4, avgProgress: 52 },
  realEstate: { occupancy: 83, rentCollected: 9_450, rentDue: 1_400, unitsSold: 3 },
  procurement: { openRequests: 6, awaitingDelivery: 3, ordersThisMonth: 11 },
  lowStock: [
    { item: "Rebar 16 mm", onHand: 38, reorder: 80, unit: "bar" },
    { item: "Cement 42.5N", onHand: 168, reorder: 200, unit: "bag" },
    { item: "Paint white 20 L", onHand: 6, reorder: 15, unit: "bucket" },
    { item: "Tile adhesive", onHand: 12, reorder: 40, unit: "bag" },
  ],
  monthly: months.map((m, i) => ({ month: m, income: monthlyIncome[i]!, expenses: monthlyExpense[i]!, profit: monthlyIncome[i]! - monthlyExpense[i]! })),
};

// ---------------------------------------------------------------- finance

export const financeDemo = {
  accounts: [
    { id: "a1", name: "Main bank account", kind: "bank", bank: "Bank (demo)", number: "****4410", balance: 118_900 },
    { id: "a2", name: "Projects bank account", kind: "bank", bank: "Bank (demo)", number: "****7731", balance: 23_400 },
    { id: "a3", name: "Office cash", kind: "cash", bank: "—", number: "—", balance: 6_250 },
    { id: "a4", name: "Site petty cash", kind: "cash", bank: "—", number: "—", balance: 2_100 },
    { id: "a5", name: "Zaad merchant", kind: "mobile_money", bank: "Mobile money", number: "****0090", balance: 10_100 },
  ],
  monthly: months.map((m, i) => ({ month: m, income: monthlyIncome[i]!, expenses: monthlyExpense[i]! })),
  expenseByCategory: [
    { name: "Materials", value: 412_000 },
    { name: "Labour", value: 198_000 },
    { name: "Salaries", value: 121_000 },
    { name: "Equipment & fuel", value: 38_500 },
    { name: "Transport", value: 21_200 },
    { name: "Office & admin", value: 18_900 },
    { name: "Marketing", value: 9_400 },
  ],
  transactions: [
    { id: "t1", date: iso(-1), description: "Milestone — Columns (Villa)", category: "Construction revenue", type: "income", project: "Axmed family villa", amount: 8_000 },
    { id: "t2", date: iso(-1), description: "Cement 200 bags", category: "Materials", type: "expense", project: "Khadra commercial block", amount: 1_500 },
    { id: "t3", date: iso(-2), description: "Labour wages week 47", category: "Labour", type: "expense", project: "Axmed family villa", amount: 2_340 },
    { id: "t4", date: iso(-3), description: "Rent — Jigjiga Yar A1, A2", category: "Rental income", type: "income", project: "—", amount: 700 },
    { id: "t5", date: iso(-4), description: "Generator fuel", category: "Equipment & fuel", type: "expense", project: "Primary school extension", amount: 320 },
    { id: "t6", date: iso(-5), description: "Deposit — Masalaha clinic", category: "Client deposits", type: "income", project: "Masalaha clinic", amount: 12_800 },
    { id: "t7", date: iso(-6), description: "Truck hire", category: "Transport", type: "expense", project: "Shacab warehouse", amount: 450 },
    { id: "t8", date: iso(-7), description: "Office rent", category: "Office & admin", type: "expense", project: "—", amount: 900 },
    { id: "t9", date: iso(-8), description: "Facebook ads — November", category: "Marketing", type: "expense", project: "—", amount: 300 },
    { id: "t10", date: iso(-9), description: "Steel bars 310", category: "Materials", type: "expense", project: "Khadra commercial block", amount: 3_038 },
    { id: "t11", date: iso(-10), description: "Plot 14 final payment", category: "Property sales", type: "income", project: "—", amount: 14_000 },
    { id: "t12", date: iso(-12), description: "Salaries October", category: "Salaries", type: "expense", project: "—", amount: 31_200 },
  ],
  receivable: [
    { id: "r1", client: "Axmed Cali", project: "Axmed family villa", current: 2_400, d30: 9_000, d60: 0, d90: 0 },
    { id: "r2", client: "Khadra Xuseen", project: "Khadra commercial block", current: 28_000, d30: 0, d60: 0, d90: 0 },
    { id: "r3", client: "Hargeisa Schools Trust", project: "Primary school extension", current: 0, d30: 0, d60: 7_400, d90: 0 },
    { id: "r4", client: "Masalaha Health Group", project: "Masalaha clinic", current: 12_800, d30: 0, d60: 0, d90: 0 },
    { id: "r5", client: "Ubax Trading", project: "Shacab warehouse", current: 0, d30: 2_300, d60: 0, d90: 3_000 },
  ],
  payable: [
    { id: "p1", supplier: "Berbera Cement Traders", current: 4_500, d30: 7_500, d60: 0, d90: 0, dueNext: dateOnly(6) },
    { id: "p2", supplier: "Hargeisa Steel & Iron", current: 3_900, d30: 0, d60: 0, d90: 0, dueNext: dateOnly(3) },
    { id: "p3", supplier: "Gacan Libaax Blocks", current: 1_850, d30: 2_100, d60: 0, d90: 0, dueNext: dateOnly(12) },
    { id: "p4", supplier: "Sahal Plumbing Supplies", current: 0, d30: 0, d60: 4_100, d90: 0, dueNext: dateOnly(-2) },
    { id: "p5", supplier: "Nuur Electrical", current: 3_400, d30: 0, d60: 0, d90: 0, dueNext: dateOnly(20) },
  ],
  invoices: [
    { id: "i1", no: "INV-2026-0141", client: "Axmed Cali", project: "Axmed family villa", type: "milestone", issue: dateOnly(-20), due: dateOnly(-5), amount: 17_000, paid: 8_000, status: "overdue" },
    { id: "i2", no: "INV-2026-0142", client: "Axmed Cali", project: "Axmed family villa", type: "extra", issue: dateOnly(-15), due: dateOnly(15), amount: 2_400, paid: 0, status: "pending" },
    { id: "i3", no: "INV-2026-0143", client: "Khadra Xuseen", project: "Khadra commercial block", type: "milestone", issue: dateOnly(-8), due: dateOnly(7), amount: 28_000, paid: 0, status: "pending" },
    { id: "i4", no: "INV-2026-0144", client: "Hargeisa Schools Trust", project: "Primary school extension", type: "milestone", issue: dateOnly(-55), due: dateOnly(-40), amount: 12_400, paid: 5_000, status: "overdue" },
    { id: "i5", no: "INV-2026-0145", client: "Masalaha Health Group", project: "Masalaha clinic", type: "deposit", issue: dateOnly(-6), due: dateOnly(4), amount: 12_800, paid: 12_800, status: "paid" },
    { id: "i6", no: "INV-2026-0146", client: "Ubax Trading", project: "Shacab warehouse", type: "milestone", issue: dateOnly(-100), due: dateOnly(-90), amount: 9_000, paid: 6_000, status: "overdue" },
    { id: "i7", no: "INV-2026-0147", client: "Ubax Trading", project: "Shacab warehouse", type: "extra", issue: dateOnly(-35), due: dateOnly(-25), amount: 2_300, paid: 0, status: "overdue" },
    { id: "i8", no: "INV-2026-0148", client: "Khadra Xuseen", project: "Khadra commercial block", type: "milestone", issue: "", due: "", amount: 28_000, paid: 0, status: "draft" },
    { id: "i9", no: "INV-2026-0139", client: "Axmed Cali", project: "Axmed family villa", type: "deposit", issue: dateOnly(-125), due: dateOnly(-115), amount: 17_000, paid: 17_000, status: "paid" },
    { id: "i10", no: "INV-2026-0140", client: "Axmed Cali", project: "Axmed family villa", type: "milestone", issue: dateOnly(-88), due: dateOnly(-78), amount: 17_000, paid: 17_000, status: "paid" },
    { id: "i11", no: "INV-2026-0137", client: "Khadra Xuseen", project: "Khadra commercial block", type: "deposit", issue: dateOnly(-65), due: dateOnly(-55), amount: 28_000, paid: 28_000, status: "paid" },
    { id: "i12", no: "INV-2026-0130", client: "Old client", project: "Boundary wall", type: "milestone", issue: dateOnly(-250), due: dateOnly(-240), amount: 9_000, paid: 0, status: "cancelled" },
  ],
  payments: [
    { id: "pm1", ref: "ZAAD-88231", date: iso(-3), client: "Axmed Cali", project: "Axmed family villa", method: "zaad", amount: 8_000, status: "confirmed" },
    { id: "pm2", ref: "BNK-55102", date: iso(-6), client: "Masalaha Health Group", project: "Masalaha clinic", method: "bank", amount: 12_800, status: "confirmed" },
    { id: "pm3", ref: "SIF-10293", date: iso(-1), client: "Khadra Xuseen", project: "Khadra commercial block", method: "sifalo_pay", amount: 5_000, status: "pending" },
    { id: "pm4", ref: "CASH-0441", date: iso(-35), client: "Hargeisa Schools Trust", project: "Primary school extension", method: "cash", amount: 5_000, status: "confirmed" },
    { id: "pm5", ref: "EDH-77310", date: iso(-60), client: "Khadra Xuseen", project: "Khadra commercial block", method: "edahab", amount: 28_000, status: "confirmed" },
    { id: "pm6", ref: "ZAAD-80022", date: iso(-80), client: "Axmed Cali", project: "Axmed family villa", method: "zaad", amount: 17_000, status: "confirmed" },
    { id: "pm7", ref: "EVC-31002", date: iso(-91), client: "Ubax Trading", project: "Shacab warehouse", method: "evc", amount: 6_000, status: "confirmed" },
  ],
  receipts: [
    { id: "rc1", no: "RCT-2026-0211", date: iso(-3), client: "Axmed Cali", method: "zaad", amount: 8_000, payment: "ZAAD-88231" },
    { id: "rc2", no: "RCT-2026-0210", date: iso(-6), client: "Masalaha Health Group", method: "bank", amount: 12_800, payment: "BNK-55102" },
    { id: "rc3", no: "RCT-2026-0207", date: iso(-35), client: "Hargeisa Schools Trust", method: "cash", amount: 5_000, payment: "CASH-0441" },
    { id: "rc4", no: "RCT-2026-0199", date: iso(-60), client: "Khadra Xuseen", method: "edahab", amount: 28_000, payment: "EDH-77310" },
    { id: "rc5", no: "RCT-2026-0190", date: iso(-80), client: "Axmed Cali", method: "zaad", amount: 17_000, payment: "ZAAD-80022" },
  ],
  pl: {
    revenue: [
      { label: "Construction revenue", amount: 812_000 },
      { label: "Rental income", amount: 38_400 },
      { label: "Property sales", amount: 127_000 },
    ],
    costOfWork: [
      { label: "Materials", amount: 412_000 },
      { label: "Labour", amount: 198_000 },
      { label: "Equipment & fuel", amount: 38_500 },
    ],
    operating: [
      { label: "Salaries", amount: 121_000 },
      { label: "Transport", amount: 21_200 },
      { label: "Office & admin", amount: 18_900 },
      { label: "Marketing", amount: 9_400 },
    ],
  },
  cashflow: (() => {
    let closing = 96_000;
    return months.map((m, i) => {
      const inflow = monthlyIncome[i]! + (i % 3 === 0 ? 9_000 : 0);
      const outflow = monthlyExpense[i]! + (i % 4 === 0 ? 6_000 : 0);
      const opening = closing;
      closing = opening + inflow - outflow;
      return { month: m, opening, inflow, outflow, closing };
    });
  })(),
};

// ---------------------------------------------------------------- CRM

export const crmDemo = {
  clients: [
    {
      id: "c1", name: "Axmed Cali", phone: "+252 63 410 0001", email: "axmed@example.com", address: "Masalaha, Hargeisa", since: dateOnly(-140),
      projects: [{ code: "PRJ-2026-0007", name: "Axmed family villa", status: "active", progress: 64 }, { code: "PRJ-2025-0031", name: "Boundary wall", status: "handed_over", progress: 100 }],
      contractValue: 94_000, paid: 50_000,
      contracts: [{ no: "CON-2026-0007", value: 85_000, signed: dateOnly(-125), status: "signed" }, { no: "CON-2025-0031", value: 9_000, signed: dateOnly(-305), status: "completed" }],
      payments: [{ date: iso(-3), amount: 8_000, method: "zaad" }, { date: iso(-80), amount: 17_000, method: "zaad" }, { date: iso(-120), amount: 17_000, method: "bank" }],
      complaints: [],
      messages: [{ from: "Axmed Cali", body: "When will the walls be finished?", date: iso(-2) }, { from: "Maxamed (PM)", body: "About two more weeks. Photos are in today's report.", date: iso(-2, 11) }],
    },
    {
      id: "c2", name: "Khadra Xuseen", phone: "+252 63 410 0002", email: "khadra@example.com", address: "Shacab, Hargeisa", since: dateOnly(-70),
      projects: [{ code: "PRJ-2026-0009", name: "Khadra commercial block", status: "active", progress: 31 }],
      contractValue: 140_000, paid: 33_000,
      contracts: [{ no: "CON-2026-0009", value: 140_000, signed: dateOnly(-65), status: "signed" }],
      payments: [{ date: iso(-1), amount: 5_000, method: "sifalo_pay" }, { date: iso(-60), amount: 28_000, method: "edahab" }],
      complaints: [{ id: "cm1", subject: "Noise in the evening", status: "open", date: iso(-4) }],
      messages: [{ from: "Khadra Xuseen", body: "Please send the updated BOQ.", date: iso(-5) }],
    },
    {
      id: "c3", name: "Hargeisa Schools Trust", phone: "+252 63 410 0009", email: "office@schools.example", address: "26 June, Hargeisa", since: dateOnly(-210),
      projects: [{ code: "PRJ-2026-0003", name: "Primary school extension", status: "active", progress: 88 }],
      contractValue: 62_000, paid: 42_200,
      contracts: [{ no: "CON-2026-0003", value: 62_000, signed: dateOnly(-205), status: "signed" }],
      payments: [{ date: iso(-35), amount: 5_000, method: "cash" }, { date: iso(-110), amount: 12_400, method: "bank" }],
      complaints: [{ id: "cm2", subject: "Delay on roof", status: "in_progress", date: iso(-12) }],
      messages: [],
    },
    {
      id: "c4", name: "Masalaha Health Group", phone: "+252 63 410 0012", email: "admin@clinic.example", address: "Masalaha, Hargeisa", since: dateOnly(-12),
      projects: [{ code: "PRJ-2026-0012", name: "Masalaha clinic", status: "active", progress: 12 }],
      contractValue: 64_000, paid: 12_800,
      contracts: [{ no: "CON-2026-0012", value: 64_000, signed: dateOnly(-10), status: "signed" }],
      payments: [{ date: iso(-6), amount: 12_800, method: "bank" }],
      complaints: [], messages: [],
    },
    {
      id: "c5", name: "Ubax Trading", phone: "+252 63 410 0015", email: "ubax@example.com", address: "Shacab, Hargeisa", since: dateOnly(-180),
      projects: [{ code: "PRJ-2026-0005", name: "Shacab warehouse", status: "active", progress: 73 }],
      contractValue: 46_000, paid: 33_700,
      contracts: [{ no: "CON-2026-0005", value: 46_000, signed: dateOnly(-175), status: "signed" }],
      payments: [{ date: iso(-91), amount: 6_000, method: "evc" }],
      complaints: [{ id: "cm3", subject: "Gate size different from drawing", status: "resolved", date: iso(-40) }],
      messages: [],
    },
  ],
  leads: [
    { id: "l1", name: "Ismaaciil Faarax", phone: "+252 63 410 0003", source: "website", status: "new", interest: "construction", budget: 60_000, assigned: "Deeqa", created: iso(-1) },
    { id: "l2", name: "Sucaad Maxamed", phone: "+252 63 410 0021", source: "whatsapp", status: "new", interest: "construction", budget: 45_000, assigned: "Deeqa", created: iso(0) },
    { id: "l3", name: "Fadumo Jaamac", phone: "+252 63 410 0004", source: "whatsapp", status: "contacted", interest: "property_rent", budget: 400, assigned: "Bashiir", created: iso(-6) },
    { id: "l4", name: "Cabdi Nuur", phone: "+252 63 410 0022", source: "referral", status: "contacted", interest: "construction", budget: 120_000, assigned: "Deeqa", created: iso(-9) },
    { id: "l5", name: "Mustafe Cabdi", phone: "+252 63 410 0005", source: "walk_in", status: "visiting", interest: "property_buy", budget: 95_000, assigned: "Bashiir", created: iso(-14) },
    { id: "l6", name: "Hodan Ciise", phone: "+252 63 410 0023", source: "facebook", status: "visiting", interest: "construction", budget: 70_000, assigned: "Deeqa", created: iso(-16) },
    { id: "l7", name: "Masalaha Health Group", phone: "+252 63 410 0012", source: "referral", status: "signed", interest: "construction", budget: 64_000, assigned: "Deeqa", created: iso(-30) },
    { id: "l8", name: "Khadra Xuseen", phone: "+252 63 410 0002", source: "referral", status: "signed", interest: "construction", budget: 140_000, assigned: "Deeqa", created: iso(-80) },
    { id: "l9", name: "Hibo Maxamuud", phone: "+252 63 410 0006", source: "facebook", status: "lost", interest: "construction", budget: 30_000, assigned: "Deeqa", created: iso(-40), lostReason: "Budget too low" },
    { id: "l10", name: "Warsame Yuusuf", phone: "+252 63 410 0024", source: "website", status: "lost", interest: "property_buy", budget: 50_000, assigned: "Bashiir", created: iso(-45), lostReason: "Bought elsewhere" },
  ],
};

// ---------------------------------------------------------------- documents

export const documentsDemo = [
  {
    id: "d1", title: "Building permit — villa", category: "permit", linkedTo: "Project · Axmed family villa", version: 2, updated: iso(-30), uploadedBy: "Maxamed (PM)", size: 820_000, expires: dateOnly(200),
    access: [{ who: "Project team", canEdit: true }, { who: "Client", canEdit: false }],
    versions: [{ v: 2, date: iso(-30), by: "Maxamed (PM)", note: "Stamped by municipality", size: 820_000 }, { v: 1, date: iso(-120), by: "Maxamed (PM)", note: "Application copy", size: 640_000 }],
  },
  {
    id: "d2", title: "Signed contract — commercial block", category: "contract", linkedTo: "Client · Khadra Xuseen", version: 1, updated: iso(-65), uploadedBy: "Owner", size: 1_400_000, expires: "",
    access: [{ who: "Owner", canEdit: true }, { who: "Finance", canEdit: false }, { who: "Client", canEdit: false }],
    versions: [{ v: 1, date: iso(-65), by: "Owner", note: "Signed by both parties", size: 1_400_000 }],
  },
  {
    id: "d3", title: "Architectural drawings set", category: "drawing", linkedTo: "Project · Masalaha clinic", version: 3, updated: iso(-4), uploadedBy: "Ilhaan (Architect)", size: 12_600_000, expires: "",
    access: [{ who: "Project team", canEdit: true }],
    versions: [{ v: 3, date: iso(-4), by: "Ilhaan (Architect)", note: "Client changes: bigger waiting room", size: 12_600_000 }, { v: 2, date: iso(-11), by: "Ilhaan (Architect)", note: "Structural review", size: 12_100_000 }, { v: 1, date: iso(-15), by: "Ilhaan (Architect)", note: "First issue", size: 11_800_000 }],
  },
  {
    id: "d4", title: "Employment contract — Xasan Cilmi", category: "contract", linkedTo: "Employee · Xasan Cilmi", version: 1, updated: iso(-500), uploadedBy: "Sahra (HR)", size: 310_000, expires: dateOnly(230),
    access: [{ who: "HR", canEdit: true }, { who: "Xasan Cilmi", canEdit: false }],
    versions: [{ v: 1, date: iso(-500), by: "Sahra (HR)", note: "", size: 310_000 }],
  },
  {
    id: "d5", title: "Supplier agreement — Berbera Cement", category: "contract", linkedTo: "Supplier · Berbera Cement Traders", version: 2, updated: iso(-90), uploadedBy: "Jaamac (Procurement)", size: 540_000, expires: dateOnly(20),
    access: [{ who: "Procurement", canEdit: true }, { who: "Finance", canEdit: false }],
    versions: [{ v: 2, date: iso(-90), by: "Jaamac (Procurement)", note: "New prices for 2026", size: 540_000 }, { v: 1, date: iso(-460), by: "Jaamac (Procurement)", note: "", size: 500_000 }],
  },
  {
    id: "d6", title: "Title deed — Plot 14", category: "certificate", linkedTo: "Property · Plot 14 — New Hargeisa", version: 1, updated: iso(-40), uploadedBy: "Bashiir (Real estate)", size: 960_000, expires: "",
    access: [{ who: "Real estate", canEdit: true }, { who: "Owner", canEdit: true }],
    versions: [{ v: 1, date: iso(-40), by: "Bashiir (Real estate)", note: "Transferred to buyer", size: 960_000 }],
  },
  {
    id: "d7", title: "Monthly site safety report — October", category: "report", linkedTo: "Project · Khadra commercial block", version: 1, updated: iso(-27), uploadedBy: "Muna (Engineer)", size: 2_200_000, expires: "",
    access: [{ who: "Project team", canEdit: true }],
    versions: [{ v: 1, date: iso(-27), by: "Muna (Engineer)", note: "", size: 2_200_000 }],
  },
  {
    id: "d8", title: "Company trade licence", category: "permit", linkedTo: "—", version: 4, updated: iso(-300), uploadedBy: "Owner", size: 450_000, expires: dateOnly(65),
    access: [{ who: "Owner", canEdit: true }, { who: "General manager", canEdit: false }],
    versions: [{ v: 4, date: iso(-300), by: "Owner", note: "Renewed 2026", size: 450_000 }],
  },
];
