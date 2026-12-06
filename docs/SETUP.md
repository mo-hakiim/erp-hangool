# Hangool ERP — setup

## 1. Database (Supabase)

You need a Supabase project (`hangool-erp`). Everything below uses only the SQL editor or the
`scripts/db.mjs` helper on your computer.

### Option A — SQL editor (no tools needed)
1. Supabase dashboard → **SQL editor** → New query.
2. Paste all of `supabase/schema.sql` → **Run**. It is safe to run again later (after updates).
3. Test project only: paste `supabase/seed.sql` → **Run** to load demo data and demo logins.
4. Optional but recommended: **Database → Extensions → pg_cron** on, then run `schema.sql` once more
   so the daily "mark overdue invoices" job is scheduled.

### Option B — from your computer
1. Copy `.env.example` to `.env.local` and set `SUPABASE_DB_URL`
   (dashboard → **Connect** → *Session pooler* → URI, with your database password).
   `.env.local` is git-ignored — never commit it.
2. `npm install`
3. `npm run db:apply` — builds `supabase/schema.sql` from `supabase/migrations/` and runs it.
4. `npm run db:seed` — demo data (test project only).
5. `npm run db:test` — security and approval tests. Each test runs in a transaction that is rolled back,
   so nothing is left behind. They need the seed data.

### Auth settings (dashboard → Authentication)
- **Providers → Email**: enabled. Turn **off** "Allow new users to sign up" — staff and clients are
  invited by the owner only.
- **Multi-Factor**: enable **TOTP**. Once a staff member has verified a TOTP factor, the database
  refuses their data until they sign in with the code (session `aal2`).
- **URL configuration**: set the Site URL to the app address and add `/reset-password` as a redirect URL.

- **Require 2FA for all staff** (optional): set `require_staff_2fa` to `true` in the `settings`
  table (the Settings screen in stage 3 has a switch). Staff without 2FA are then sent to the setup
  screen right after signing in. Clients are never forced.

## 2. App (React + Vite)

1. `.env.local` (git-ignored) needs `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`
   (dashboard → Project Settings → API; the publishable / anon key is meant for browsers).
2. `npm install` then `npm run dev` → http://localhost:5173
3. Supabase → Authentication → URL configuration: add `http://localhost:5173/reset-password`
   and, later, `https://<your-vercel-domain>/reset-password` to the redirect URLs so password-reset
   emails land on the reset screen.
4. **Vercel**: import the repo, framework "Vite", build `npm run build`, output `dist`, and add the two
   `VITE_…` variables in Project → Settings → Environment Variables. `vercel.json` sends every route
   to the app.

## 3. Edge Function `admin-staff` (Staff & roles: invite, switch off / on)

The function uses the `service_role` key, which Supabase gives to every Edge Function automatically
(`SUPABASE_SERVICE_ROLE_KEY`). You do **not** add it anywhere — not in `.env.local`, not in the repo,
not in Vercel. The function first checks that the caller is the owner, and does every database write
as the owner (so RLS and the audit log still apply). Only the Auth admin calls (invite, ban) use the key.

Deploy it once (either way works):

- **Dashboard**: Edge Functions → *Deploy a new function* → *Via editor* → name it `admin-staff` →
  paste `supabase/functions/admin-staff/index.ts` → *Deploy*. Keep "Verify JWT" **on**.
- **CLI** (from the repo folder):
  ```
  npx supabase login
  npx supabase functions deploy admin-staff --project-ref <your-project-ref>
  ```

Then, in Authentication → URL configuration, make sure `/reset-password` on your app address is an
allowed redirect URL — invite emails send people there to choose their password.

**Invite emails and custom email (SMTP).** Supabase's built-in email only delivers to members of your own Supabase
team (and only a few per hour), so an invite may never reach a real client or staff member. Until you set up
custom SMTP (Authentication → Emails → SMTP settings), create people with a **temporary password** (the default).
For real use, set up your own SMTP under Authentication → Emails (Supabase's built-in sender is
rate-limited and meant for testing).

Until the function is deployed, the Staff & roles screen still lists people and changes roles
(those go through the database directly); inviting and switching accounts off show a clear message.

## 4. What is live and what is sample data (Owner portal)

| Screen | Data |
|---|---|
| Projects (list, create, detail, stages add / edit / delete (add / delete: owner only) / request completion, BOQ, reports, documents, financials) | **Live** |
| Approvals Center (pending, history, approve, reject with reason) | **Live** |
| Notifications (bell, page, mark as read, live updates) | **Live** |
| Staff & roles (list, roles, invite, switch off / on) | **Live** (invite / switch off need the Edge Function) |
| Audit log (filters, before / after) | **Live** |
| Settings (company, two-approval limit, currency, require 2FA, default stages) | **Live** |
| Overview | Sample data, except *Pending approvals* and *Latest notifications* (live) |
| Procurement, Inventory (open the live portals `/procurement` and `/inventory`) | **Live** |
| HR (opens the live portal `/hr`) | **Live** |
| Engineering (opens the live portal `/engineering`) | **Live** |
| Marketing and Real estate (open the live portal `/marketing`) | **Live** |
| Reports (financial, projects, procurement, inventory, HR, marketing; PDF / CSV) | **Live** |
| Finance, Clients & CRM, Documents | Sample data |

Every sample card or page shows a purple **Demo data** badge. All sample values live in one file,
`src/demo/ownerDemo.ts`; to make a screen live, replace its import from that file with a Supabase
query that returns the same shape (the tables already exist — see `docs/erd.md`).

### Demo staff accounts (@hangooldevelopment.com)
`node scripts/create-demo-staff.mjs` creates or refreshes 10 confirmed staff accounts (Owner, General
manager, Site engineer, Quantity surveyor, Architect, Marketing, Finance, Procurement, Storekeeper, HR) without sending any email.
Their shared password is `DEMO_STAFF_PASSWORD` in `.env.local` (git-ignored, never commit it).

### Demo logins (seed only)
All demo users share the test password written at the top of `supabase/seed.sql`.
Emails are `owner@demo.hangool.test`, `finance@demo.hangool.test`, `client.a@demo.hangool.test`, etc.
Delete these users (Authentication → Users) before real use.

### Making the first real owner
1. Authentication → Users → **Invite user** with the owner's email.
2. SQL editor:
   ```sql
   insert into public.user_roles (user_id, role_id)
   select u.id, r.id from auth.users u, public.roles r
   where u.email = 'OWNER-EMAIL-HERE' and r.code = 'owner';
   ```
After that, the owner adds everyone else from **Staff & Roles** in the app.

## Security model (short)
- Row Level Security is on for every table. Policies use `role_permissions`
  (role × area → read/write, all/assigned projects). The owner can do everything.
- Project roles (PM, engineers, supervisor, QS, architect) only see projects where they are the manager
  or a project member. Clients only see their own client record, projects and what is shared with them.
- Approval-only statuses (approved/verified/rejected …) can only be set by `decide_approval`.
  Nobody can approve their own request: that step is skipped and the next approver decides; if every
  step is skipped, the owner (or the general manager, if the requester is the owner) decides. Exception: step 1
  of a stage completion is never skipped — another project manager / site engineer of the project, or the
  general manager, decides it (see section 11).
  Payments, purchases and expenses above `payment_two_approval_threshold` need finance **and** owner,
  and one person cannot approve two steps of the same request.
- The `service_role` key is never used in the app or stored in the repo. It exists only as a
  Supabase Edge Function secret (stage 2/3, Staff & Roles invitations).

## 5. Client portal (`/client`)

Hangool's customers sign in at the same address. A client account (role `client`, linked to a row in
`clients`) always lands on `/client` and is sent back there from any staff page; Row Level Security
limits every query and every file to that client's own projects.

**What the client sees:** home (contract value, amount paid, balance), project progress + milestones +
site photos, invoices (paid / unpaid / overdue) with "Pay now", payment history with receipts,
documents shared with them, requests (questions / change requests / complaints) with Hangool's
replies, contact (WhatsApp +252 63 637888, company phone and email from Settings), profile.

**Staff side (owner / general manager):**
- *Staff & roles → Invite person*, tick **Client**: create a new client record or link an existing one.
  Choose **Set a temporary password** (no email; the client must choose their own password at first
  sign-in) or **Send an invite email**.
- *Project page*: Change client · Stages (progress / milestones) · Photos (upload, show / hide for the
  client) · Documents (upload, share with the client) · Financials (New invoice, Record payment with an
  optional receipt file — the receipt number is automatic).
- *Client requests*: read, reply and set the status. New requests notify the owner and general manager.
- *Settings*: ZAAD / eDahab merchant numbers shown next to unpaid invoices.

**Online payment later (Sifalo Pay):** `supabase/functions/pay-invoice` is a ready stub (not deployed).
Put the gateway keys in Supabase secrets, finish `createCheckout()`, add a confirmation webhook, deploy,
then set `VITE_ONLINE_PAYMENTS=on` in Vercel. No payment keys ever go in the frontend.

**Demo client (test project):** `node scripts/create-demo-client.mjs` creates
`client.demo@hangooldevelopment.com` (password: `DEMO_CLIENT_PASSWORD` in `.env.local`) with a project,
5 milestones, 3 invoices (paid / overdue / unpaid), 2 photos, a contract and a receipt.

**Deploying the updated `admin-staff` function** (needed for temporary passwords and new client records):
```
npx supabase login
.scriptsdeploy-functions.ps1   (or the two commands below)
npx supabase functions deploy admin-staff --project-ref bsashnlrwflpiwcnmlxh --use-api --yes
```

## 6. Finance portal (`/finance`) and General Manager portal (`/manager`)

Each role lands on its own portal after signing in; the owner keeps `/owner` and may open both portals by address.
Every rule below is enforced by Row Level Security (migration `20261204000800_staff_portals.sql`), not just hidden buttons.

**Finance** — Dashboard (money in / out this month, outstanding, overdue, cash position, 6-month chart) · Invoices
(filter, create, edit, "Mark overdue") · Payments & receipts (record a payment, automatic receipt number, attach the
receipt file, receipt as PDF) · Expenses (category, project or office, attachment) · Project finances (budget vs actual,
invoiced, paid, balance) · Reports (monthly income / expenses, outstanding by client; PDF and CSV).
Finance cannot manage staff or roles, or change projects, stages or progress.

**General manager** — Dashboard (active projects and progress, behind schedule, pending approvals, open requests,
this month's money read-only) · Projects (create, edit, client, stages, photos, documents) · Client requests ·
Approvals · Team (assign staff to projects; no accounts or roles) · Finance (invoices, payments, project finances,
view only). Read-only for HR, procurement, inventory, marketing and real estate; no payroll (except their own payslips).

**Settings (owner)** — *Expense approval limit*: expenses Finance records at or below it are paid at once; above it they
wait for the owner in the Approvals Center, then Finance marks them paid. *General manager approval limit*: the general
manager may decide owner approvals up to this amount (0 = off); bigger ones stay with the owner.

**Invoice rule** — an issued invoice keeps its amount, kind, project and client (it is already in the ledger): cancel it
and issue a new one. An invoice with payments cannot be cancelled. Drafts can be changed freely.

Demo logins: `finance@hangooldevelopment.com` and `manager@hangooldevelopment.com` (from `scripts/create-demo-staff.mjs`,
password `DEMO_STAFF_PASSWORD` in `.env.local`).

## 7. Procurement portal (`/procurement`) and Inventory portal (`/inventory`)

Building materials from suppliers → warehouse → project sites. Migration `20261205000900_procurement_inventory.sql`;
every rule is enforced by Row Level Security and database functions, not just hidden buttons.

**Procurement** — Dashboard (open requests, orders waiting for delivery, this month's spending, top suppliers) · Purchase
requests (accept, reject with a reason, turn into a PO) · Purchase orders (items, quantities, unit prices, total; receive
full or partial deliveries; cancel before delivery) · Suppliers (name, phone, materials, payment terms, notes).

**Inventory (storekeeper, works on a phone)** — Dashboard (stock value, low-stock alerts with *Request more*, recent
movements) · Items (unit, quantity, minimum level, average cost) · Stock movements (send to site, stock in with a reason
or as a return from a site, transfer between projects, damaged / lost adjustments) · Materials by project.

**How it connects**
- *Purchase requests* come from procurement, the general manager, the storekeeper (low stock) and site staff for their projects.
- *PO approval*: at or below the **expense approval limit** a PO is approved at once; above it, it waits in the Approvals
  Center for the owner — the general manager may decide it within the **general manager approval limit**.
- *Receiving* puts the items into stock at the PO price (average cost updates), books Inventory / Accounts payable and
  creates an approved supplier payable. Finance pays it under **Finance → Supplier payables** (procurement cannot pay).
- *Send to site* books Materials cost on that project / Inventory, so the project's actual cost includes materials used.
  Transfers move the cost between projects; returns from a site lower it.
- *Adjustments* worth more than the **stock adjustment approval limit** (Settings) wait for the owner before stock changes.
- Stock quantity and average cost change only through movements; nobody edits them directly.

**Who can do what**: Procurement — suppliers, requests, POs, receiving; inventory read-only. Storekeeper — items and
movements; POs read-only. General manager — read-only, plus purchase requests and approvals within his limit. Finance —
read-only, plus paying the payables. Owner — everything. Clients — nothing.

**Demo** (test project): `node scripts/create-demo-staff.mjs` (adds `procurement@hangooldevelopment.com` and
`store@hangooldevelopment.com`, password `DEMO_STAFF_PASSWORD` in `.env.local`), then `node scripts/create-demo-supply.mjs`
(3 suppliers, 10 materials, and one full flow: request → PO → owner approval → delivery → stock out to the
"Family house — Jigjiga Yar (demo)" project).

## 8. HR portal (`/hr`) and payroll

Migration `20261205001000_hr_payroll.sql`. Every rule is enforced by Row Level Security and database functions, not just
hidden buttons. HR lands on `/hr`; the owner opens it from *HR* in the owner menu; the general manager from *HR (view only)*.

**Screens** — Dashboard (headcount, on leave today, leave waiting, contracts ending in 30 days, this month's payroll) ·
Employees (role, department, phone, start date, contract type and end, salary, allowances, annual leave days, manager,
sign-in account, and private documents — ID copy, contract — in the `documents` bucket) · Attendance (one tap per person:
present / absent / late / leave, built for a phone; separate from `site_attendance`, which stays for day labourers) ·
Leave (requests, approve / reject, balances) · Payroll (monthly runs, line adjustments, payslip PDF) · Salary advances.
*Finance → Payroll* pays approved runs. *My account* gives every staff member **My payslips**, **My leave** (request,
cancel, balance) and **My attendance**.

**Payroll** — HR prepares a month: basic + allowances − absences (basic ÷ 30 per absent day; approved *unpaid* leave
counts as absent, late does not) − salary advances not yet deducted = net. HR may add another deduction with a note,
rebuild the run, then send it to the owner. **Only the owner** approves payroll in the Approvals Center — the general
manager limit never applies, and the owner cannot submit a run (so someone else always prepares it). Finance then pays
the run, which books **one** entry Salaries (5200) / Bank for the run total and notifies every employee that their
payslip is ready. A rejected run goes back to HR with the owner's reason. Advances are linked to the run that deducts
them and are then fixed.

**Leave** — staff request it from *My account* (annual leave cannot exceed the remaining balance; dates cannot overlap).
HR decides; the general manager decides for **his own team** (employees whose *Manager* is him). Approved leave fills
the attendance sheet with *leave* for those days.

**Who can do what**
| Role | Can |
|---|---|
| HR | Employees, attendance, leave, advances, payroll preparation. Cannot approve payroll, pay it, change roles or create logins. |
| Owner | Everything; the only one who approves payroll. |
| Finance (and accountant) | Approved / paid run totals and the pay list (name, staff no., phone, net); pays runs. No employee records, documents or salary lines. |
| General manager | Employees without salaries, attendance and leave (read-only); decides leave for his team. No payroll. |
| Every staff member | Only their own payslips (approved / paid), leave, attendance, advances and documents. |
| Clients | Nothing. |

Employee documents are visible only to HR, the owner and that employee (not the general manager or Finance).

**Demo** (test project): `node scripts/create-demo-staff.mjs` (adds `hr@hangooldevelopment.com`, password
`DEMO_STAFF_PASSWORD` in `.env.local`), then `node scripts/create-demo-hr.mjs`: 8 employees (7 linked to the
@hangooldevelopment.com logins), last month's attendance plus this month so far, 2 leave requests (one approved by the
general manager, one waiting for HR), 1 advance, and last month's payroll prepared by HR, approved by the owner and paid
by Finance. The test project also holds the seed's "(demo)" employees used by `npm run db:test`, so the HR lists show them too.

## 9. Engineering portal (`/engineering`)

Migration `20261205001100_engineering.sql`. Site engineers, quantity surveyors and architects land on `/engineering`; the
owner and general manager open it from *Engineering* in their menu; Finance from *BOQ & variations (view only)*. Every rule
is enforced by Row Level Security, triggers and database functions, not just hidden tabs.

**Site engineer (phone-first, only projects he is assigned to)** — My projects (progress, current stage) · Daily site log
(date, weather, workers, work done, problems/delays, photos) · Progress (stage % and status pending / in progress / done;
*verified* stays with the Approvals Center; the client portal reads it) · Site photos · Material requests (the normal
purchase request flow into Procurement) · Day-labourer attendance (`site_attendance`) · Issues & snags (open → in
progress → fixed, with a photo).

**Quantity surveyor** — Bill of quantities per project in sections (item, unit, quantity, rate, total; CSV and PDF; can be
sent for approval) · Variations (added / changed / omitted work with lines and cost, sent to the Approvals Center) · BOQ vs
actual (planned quantities and cost against materials Inventory sent to the site, and the project's actual cost).

**Architect** — Drawings per project as documents with versions; status draft → for review → approved; comments from the
owner / general manager; "Share with client" only for approved drawings.

**Rules**
| Role | Can |
|---|---|
| Site engineer | Site work on his assigned projects only. No money: reads projects and stages only through the views `eng_projects` / `eng_stages` (no budgets, contract values or milestone amounts); no invoices, payments, expenses, BOQ rates, purchase orders, stock costs, labour rates or money documents (receipts, invoices, contracts). Cannot approve anything. |
| Quantity surveyor | BOQ and variations on every project; projects and costs read-only; no payments or ledger. |
| Architect | Drawings on every project; no money (no projects table, BOQ or variations). |
| General manager / owner | Everything here. Variations: one owner step, decided by the owner only (since migration 1400 the general manager limit no longer applies to variations, BOQs or stage completions). Only they approve drawings and show photos / daily logs to the client. |
| Finance | BOQ and variations read-only. |
| Clients | Only what is shared: approved drawings shared with them, photos and daily logs management showed, stage progress. Never snags, comments or BOQ. |

- Photos and daily logs uploaded by anyone except the owner / general manager are always hidden from the client until one of
  them ticks "Show to client" (also on the owner's project page for project managers).
- A new drawing version from the architect goes back to draft and is unshared until it is approved again.
- Labourers added by site staff get a day rate of 0; HR or the project manager sets the rate.

**Demo** (test project): `node scripts/create-demo-staff.mjs` (creates `engineer@`, `boq@` and `architect@hangooldevelopment.com`
— an older `engineering@` account is renamed to `engineer@` — password `DEMO_STAFF_PASSWORD` in `.env.local`), then
`node scripts/create-demo-engineering.mjs` (after `create-demo-client.mjs` and `create-demo-supply.mjs`). It assigns the
engineer to "Family house — Jigjiga Yar (demo)" and "Axmed family villa", then signed in as the real accounts adds 3 daily logs,
stage progress, 2 site photos (one shown to the client by the manager), labour attendance, a material request, 3 snags, a
9-item BOQ in 4 sections, one variation approved in the Approvals Center, and a drawing with two versions, comments, approved
and shared with the client.

## 10. Marketing portal (`/marketing`), the public website and live Reports

Migration `20261205001200_marketing.sql`. Marketing lands on `/marketing`; the owner opens it from *Marketing* and *Real
estate* in the owner menu, the general manager from *Marketing*. Every rule is enforced by Row Level Security and database
functions, not just hidden tabs.

**Screens** — Dashboard (new leads this month, open leads, signed this month, available listings, leads by source and by
status) · Leads (name, phone, email, source: website / WhatsApp / Facebook / TikTok / walk-in / referral / phone, what they
want, status new → contacted → visiting → signed / lost, notes, budget, linked listing; **Make client** on a signed lead
creates the client record and asks the owner to create the login in *Staff & roles*, as for any client) · Listings (title,
location, type, sale / rent, price, rent, size, bedrooms, bathrooms, photos, status available / reserved / sold, *published*;
the inquiries linked to each listing) · Website content (projects, gallery photos, YouTube videos, news — each with a
*published* switch).

**Who can do what**
| Role | Can |
|---|---|
| Marketing | Leads, listings and website content: read and write everything. No money (no invoices, payments, expenses, ledger, contracts, sale / rent agreements, rent payments, payroll, purchase orders, stock costs or project budgets / costs) and no staff records except their own. Cannot delete leads. |
| General manager / owner | Everything here, including deleting leads. |
| Real estate officer | Leads and listings (as before), no marketing portal. |
| Finance and everyone else | Nothing here (Finance still sees clients, for invoices). |
| Public (the website, not signed in) | Read only published content through the `pub_*` views; send leads only through the `public-lead` Edge Function. |

### For the public website (hangooldevelopment.com, repo `mo-hakiim/hangool`)

Read-only views (published rows and safe columns only; the anon role has no access to any table):

| View | Columns |
|---|---|
| `pub_projects` | `id, slug, title, location, category, summary, body, cover_url, year, sort_order, published_at` |
| `pub_gallery` | `id, title, photo_url, sort_order, created_at, project_slug` |
| `pub_videos` | `id, title, description, youtube_url, youtube_id, sort_order, created_at` |
| `pub_news` | `id, slug, title, summary, body, cover_url, published_at` |
| `pub_listings` | `id, title, property_type, listing_type, location, description, price, rent_amount, bedrooms, bathrooms, size_sqm, photo_urls, status, updated_at` |

Photos are public files in the `website` storage bucket (full addresses are stored in `cover_url`, `photo_url`, `photo_urls`).

The site reads them with the project URL and the **publishable / anon key** (meant for browsers; it can only read these
views). Never put the service_role key in the website.

```js
// npm i @supabase/supabase-js
import { createClient } from "@supabase/supabase-js";
const supabase = createClient("https://bsashnlrwflpiwcnmlxh.supabase.co", "<publishable / anon key>");

const { data: projects } = await supabase.from("pub_projects").select("*").order("sort_order");
const { data: listings } = await supabase.from("pub_listings").select("*").eq("status", "available").order("updated_at", { ascending: false });
const { data: videos } = await supabase.from("pub_videos").select("title, youtube_id").order("sort_order");
// Without the library: GET https://bsashnlrwflpiwcnmlxh.supabase.co/rest/v1/pub_news?select=*&order=published_at.desc
//                      with headers  apikey: <anon key>   Authorization: Bearer <anon key>
```

**Contact form → lead** (no key needed): `POST https://bsashnlrwflpiwcnmlxh.supabase.co/functions/v1/public-lead`

```js
// Put two hidden fields in the form: company_website (honeypot — leave empty, hide it with CSS) and started_at.
const startedAt = Date.now();               // when the page / form opened
async function send(form) {
  const res = await fetch("https://bsashnlrwflpiwcnmlxh.supabase.co/functions/v1/public-lead", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: form.name.value, phone: form.phone.value, email: form.email.value, message: form.message.value,
      interest: "construction",             // or property_buy / property_rent / other (optional)
      listing_id: form.dataset.listingId,   // optional: id from pub_listings for "ask about this property"
      source: "website",                    // optional: website / facebook / tiktok / whatsapp (e.g. from ?utm_source=)
      company_website: form.company_website.value, started_at: startedAt,
    }),
  });
  return res.ok ? "Thank you, we will call you soon." : (await res.json()).error;   // 400 invalid, 429 too many
}
```

Spam protection: hidden honeypot field, at least 3 seconds to fill in, 10 KB size limit, allowed origins
(`hangooldevelopment.com`, `www.hangooldevelopment.com` and localhost; change with the function secret
`LEAD_ALLOWED_ORIGINS`, comma-separated), and a database rate limit (3 per visitor per 10 minutes, 10 per visitor a day,
300 a day in total). Visitors are stored only as a keyed hash. New leads arrive as source *Website* (or the given source)
and notify Marketing and the general manager.

Deploy: `.\scripts\deploy-functions.ps1` (deploys `admin-staff` and `public-lead`; `public-lead` runs with JWT
verification off because the website has no login — it protects itself as above and uses the service_role key, which
Supabase gives the function, only to call `submit_public_lead`, which no one else may run).

### Reports (owner)

*Reports* reads the live tables: Financial (income and expenses by account from the posted ledger, outstanding and overdue
invoices), Projects (progress, budget, actual cost, invoiced, collected), Procurement (purchase orders and spending by
supplier), Inventory (quantity, average cost and stock value), HR (headcount and on leave by department, approved / paid
payroll totals) and Marketing (leads by source and status, conversion). Money, orders, payroll months and leads follow
the chosen period (today, last 7 days, this month); projects, stock and headcount are as of today. *Export Excel* (CSV)
and *Export PDF* include the summary figures.

**Demo** (test project): `node scripts/create-demo-staff.mjs` (`marketing@hangooldevelopment.com`, password
`DEMO_STAFF_PASSWORD` in `.env.local`), then `node scripts/create-demo-marketing.mjs`: 3 published listings with photos,
6 leads (website, WhatsApp, Facebook, TikTok, walk-in, referral; two linked to listings, one signed and ready to become a
client), 3 published website projects, 2 gallery photos, 1 video and 1 news article.

## 11. Stage completion, milestones, BOQ lock and roles (migration 1400)

Every rule below is enforced in the database (functions, triggers and RLS); the screens only show it.

**Completion gate.** A stage can be sent for completion (*Request completion approval* on the project's Stages tab, or
`request_stage_completion(stage)`) only when it has:
- BOQ items linked to the stage,
- materials issued or sent to it (an applied stock issue to the stage, or a material request for the stage that is
  *delivered* or *issued*),
- at least one site log (daily report) for the stage.

If something is missing the screen lists it, and `request_approval('stage_completion', …)` refuses it too. **Only the
owner** can override, with a written reason: `request_stage_completion(stage, reason)`. The audit log records who,
when, what was missing and the reason (`audit_log.new_values->>'event' = 'completion_gate_override'`).

**Approval steps of a stage completion.**
1. *Project manager or Site engineer*: a project manager or site engineer assigned to the project (manager or project
   member), or the general manager. The person who requested it can never decide it — the step is not skipped for them.
   Site engineers find it under **Approvals** in the Engineering portal.
2. *Owner*: only the owner (the general manager approval limit does not apply).

**Milestone due → Finance.** When the stage is fully approved (verified), every active Finance and Accountant user gets one
in-app notification *Milestone due* with a **Create invoice** button. It opens `/finance/invoices?milestone=<stage>`:
project, stage and amount are read from the stage (`create_milestone_invoice`) and the amount cannot be typed. Finance has no
approval step. Duplicates are impossible: one notification per person per stage (unique index) and one active milestone
invoice per stage (unique index); pressing the button again returns the same invoice. Any milestone invoice linked to a
stage always carries that stage's milestone amount.

**BOQ.** The BOQ goes PM → owner in the Approvals Center (the owner decides; never the general manager). Once approved the
project's BOQ is **locked**: no one can add, change or delete its lines (the BOQ screens show *BOQ approved — locked*).
Later changes are **variations** (Engineering → Variations): separate lines, approved by the owner, the original BOQ stays as
it is. A project can only become **Active** after its BOQ is approved (projects that were already Active stay as they are).

**Stages.** Only the owner adds or deletes stages. The general manager, project manager and quantity surveyor still edit
dates and budgets as before (`set_stage_amounts`); milestone amounts stay owner / Finance only. New projects still get their
default stages. The stage list keeps its warnings when milestones do not add up to the contract value or budgets to the
project budget.

**Roles without a portal.** The invite form and role picker label them *Coming soon* and they cannot be ticked;
`admin_set_role` refuses them (`roles.has_portal = false`). Today that is only **Employee**. Accountant (Finance portal),
Project manager (Manager portal), Site supervisor (Engineering, site work) and Real estate officer (listings and inquiries)
have portals. Taking a coming-soon role away from someone who already has it still works.

