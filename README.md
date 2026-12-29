# ECL — Emergency Loan System

A single-user emergency loan ledger for a small lender. Record loans, payments, and operating expenses, and let ECL compute weekly interest, weekly or monthly installment schedules, and the ₱100/day overdue penalty automatically. Every entry is saved straight into an Excel workbook, and a full monthly report workbook can be downloaded at any time.

There is no login, no user accounts, and no access control. Run ECL locally on your own computer, or deploy it to **Vercel** (the workbook is stored in Vercel Blob) / Docker / Render (the workbook is stored on disk).

---

## Features

- **Loans** — borrower name, loan date, due date, principal, **weekly** interest rate (defaults to **15%**), term in weeks (defaults to **4**), payment frequency (**weekly** by default, or **monthly**), notes, and an optional loan-related expense.
- **Automatic computations** — weekly interest, total interest, total repayable, frequency-aware installment amount and count, days overdue, accrued penalty, penalty outstanding, and running balance.
- **Payments** — recording a payment automatically reduces the balance and updates the installment schedule. Payments clear any accrued penalty first, then principal & interest. Overpayments are rejected. Editing or deleting a payment recalculates everything.
- **Installment schedule** — each loan gets a weekly or monthly plan. Every installment shows its target date, amount, amount covered, remaining amount, and **Paid / Partial / Unpaid** status. Use **Pay** on an installment to prefill the payment form; the loan drawer and Excel export track paid and unpaid installments and the remaining balance.
- **Overdue penalty** — ₱100 per calendar day once a loan is past its due date and still has a balance. Penalties stop the moment the loan is fully paid.
- **Expenses** — operating expenses (rent, utilities, supplies, transportation, processing fees, repairs, salaries, marketing, other) plus automatic loan-related expenses from the Loans sheet.
- **Dashboard** — portfolio snapshot, collections this month, recent payments, overdue loans, and a 6-month trend.
- **Monthly report** — cash-basis report per month (loans released, collections, expenses, net cash flow, portfolio as of month end) with month navigation.
- **Excel download** — a six-sheet workbook for the selected month, built with the same layout as the master workbook.
- **Excel-as-database** — `data/ECL-Database.xlsx` is the durable store (on Vercel: `ECL-Database.xlsx` in a Vercel Blob store). It is read at startup and rewritten after every save.
- **Automatic backups** — the previous version is copied to `data/backups` (on Vercel: `backups/` in the Blob store) before each save (latest 20 kept).
- **Responsive UI** — works on desktop and mobile browsers, keyboard-friendly, with inline validation messages.

---

## Quick start

**Requirements:** [Node.js](https://nodejs.org/) **24** recommended (minimum 22.13, where the built-in `node:sqlite` module works without flags) and npm.

```bash
npm install
npm start
```

Then open **http://localhost:3000** in your browser.

| Command | What it does |
| --- | --- |
| `npm start` | Starts ECL on port 3000. |
| `npm run dev` | Starts ECL and restarts it automatically when source files change. |
| `npm test` | Runs the automated test suite (78 tests). |

On Windows you can also double-click **`start.bat`**, which installs dependencies on first run and then starts ECL.

On first start, ECL creates `data/ECL-Database.xlsx` with the six report/register sheets and opens on an empty dashboard.

---

## How the Excel database works

`data/ECL-Database.xlsx` is the database:

1. **Startup** — ECL reads the `Loans`, `Payments`, and `Expenses` sheets into an in-memory working ledger (in-memory SQLite, never stored as a separate database file).
2. **Every change** — creating, editing, or deleting a loan, payment, or expense writes directly into the workbook. The full workbook is rebuilt from the ledger and saved atomically (temp file + rename), and the previous version is copied to `data/backups` first.
3. **Failure safety** — if the change cannot be computed or saved (validation error, workbook locked in Excel, read-only file), the in-memory ledger is rolled back so memory and Excel never disagree. A locked workbook returns an error such as *“The Excel database "ECL-Database.xlsx" is open in another program or is read-only. Close it in Excel and try again - this change was not saved.”*
4. **Backups** — `data/backups/ECL-Database-<timestamp>.xlsx`, newest 20 kept.

### When deployed on Vercel (Vercel Blob)

Vercel Functions have a read-only filesystem, so on Vercel ECL stores the same `ECL-Database.xlsx` workbook in a **Vercel Blob** store instead of `data/` (with `@vercel/blob`). Nothing else changes: the workbook is still the database of record, and the in-memory SQLite ledger is still rebuilt from it.

- **Startup / reads** — each serverless instance downloads the workbook on its first use and imports it into its ledger. Before later reads and writes it asks Blob whether the workbook changed (`If-None-Match` + ETag; `304 Not Modified` means the cached ledger is still current, so nothing is downloaded).
- **Writes** — a change is applied in the ledger, the new workbook is uploaded with an `If-Match` ETag precondition, and only then is the SQLite change committed. If another instance saved first, the upload is refused, the ledger change is rolled back, the newest workbook is downloaded and the change is retried (up to 5 attempts, then HTTP `409`). No updates are silently overwritten.
- **Backups** — the previous workbook version is copied to `backups/ECL-Database-<timestamp>-<random>.xlsx` in the same Blob store (latest 20 kept, oldest deleted).
- **If Blob is missing/misconfigured** — opening the app in a browser shows a one-time setup page (HTTP `503`) with the exact steps to connect a Blob store; API calls and curl receive a clear JSON error explaining what to fix instead of a generic failure page.

### Workbook sheets

| Sheet | Purpose | Read back on startup? |
| --- | --- | --- |
| `Overview` | Portfolio snapshot, status breakdown, 12-month trend, top borrowers. | No — regenerated on each save. |
| `Monthly Report` | Report for the selected month (current month for the master workbook). | No — regenerated on each save. |
| `Loans` | Loan register — 20 columns (A–T) with loan inputs, payment frequency, and computed loan columns. | **Yes — the input columns in A–T are the source of truth for loans.** |
| `Payments` | Payment register. | **Yes — payment records.** |
| `Expenses` | Operating and loan-related expenses. | **Yes — manual operating expense rows.** |
| `Payment Schedule` | Weekly and monthly installment plans across all loans with amounts, covered, remaining, and status. | No — regenerated on each save. |

Header rows sit on **row 5** of the `Loans`, `Payments`, and `Expenses` sheets (rows 1–3 are the banner and row 4 is a spacer). The `Payment Schedule` sheet has an extra note row, so its header is on row 6. Data rows start on the row after the header, followed by a totals row (`TOTALS`, `TOTAL`, `TOTAL EXPENSES`).

### Input columns read back on startup

| Sheet | Columns read back |
| --- | --- |
| `Loans` | Loan ID, Borrower Name, Loan Date, Due Date, Loan Amount, Rate (%), Term (Weeks), Payment Frequency (optional — older sheets without this column import as weekly), Penalty / Day, Loan Expense, Notes, Date Recorded |
| `Payments` | Payment ID, Payment Date, Loan ID, Amount Paid, Payment Notes, Date Recorded |
| `Expenses` | Expense ID, Expense Date, Category, Description, Source, Amount, Date Recorded |

All other columns (interest, totals, installment, balances, status, days overdue, linked borrower, etc.) are computed by ECL and rewritten with fresh values on the next save.

### Editing the workbook by hand

You can edit the input cells in Excel while ECL is **stopped**, and the changes are imported the next time ECL starts:

- Edit any input cell in `Loans`, `Payments`, or `Expenses` (for example, rename a borrower or correct an amount).
- Add a new row and **leave the ID blank** — ECL assigns the next ID after the current highest (for example `LN-0004`, `PM-0012`, `EX-0003`).
- A blank Rate (%), Term (Weeks), Payment Frequency, or Penalty / Day uses the defaults: 15% weekly, 4 weeks, weekly, ₱100. An older `Loans` sheet without the `Payment Frequency` column imports every loan as weekly.
- Payments reference their loan through the **Loan ID** column (for example `LN-0001`) and must point to a loan that exists in the `Loans` sheet.
- Expense rows with an ID starting with `AUTO-` or with Source `Loan-related` are treated as generated loan expense rows and skipped — loan expenses are always derived from the `Loans` sheet.
- Rows that are invalid (missing borrower, bad date, negative amount, unknown loan, etc.) are skipped and reported as warnings in the terminal at startup. Valid rows are still imported.
- `Date Recorded` is preserved when it is a valid date; otherwise the current time is used.
- The sheet names and header rows must stay as they are. If the workbook is missing a sheet or required header, ECL refuses to start and asks you to restore a backup instead of guessing.
- The workbook is rewritten in canonical form the next time ECL saves a change (so manual formatting/extra notes on computed columns do not survive; edit input columns only).

**Important:** do not keep the workbook open in Excel while entering data in ECL. Excel locks the file and ECL's save will be refused with a clear message; close Excel and try again.

**Important:** with a local workbook (or shared disk), run only one ECL process against it at a time — two processes would overwrite each other's changes. On Vercel, serverless instances coordinate through ETag-checked Blob writes instead.

### Restoring a backup

1. Stop ECL.
2. Copy the desired file from `data/backups/` over `data/ECL-Database.xlsx` (keep a copy of the current file first if you want).
3. Start ECL again.

If the workbook is corrupt, missing required sheets, or missing required columns, ECL reports the problem on startup and exits; restore a backup to recover.

---

## Calculation rules

| Rule | Formula |
| --- | --- |
| Weekly interest | `principal × weekly rate ÷ 100` (rate defaults to 15% **per week**) |
| Total interest | `weekly interest × term weeks` (term defaults to 4 weeks) |
| Total repayable | `principal + total interest` |
| Installments | Weekly: one per week (`term weeks` total). Monthly: `ceil(term weeks ÷ 4)` (4 weeks = 1 month, minimum 1). |
| Installment amount | `total repayable ÷ installment count`; any rounding remainder is placed on the final installment so the schedule sums exactly to the total repayable. |
| Schedule target dates | Weekly rows are spread across the loan term; monthly rows step by calendar month from the loan date (clamped to month end). The final installment always falls on the loan's due date. |
| Installment tracking | Payments cover installments oldest-first on the principal & interest balance. Each row is `Paid` when covered in full, `Partial` when partly covered, otherwise `Unpaid`; `remaining = amount − covered`. |
| Overdue penalty | `₱100 × calendar days after the due date` while any balance remains. Not charged on the due date itself, and not per installment target date. |
| Payment allocation | Penalty first, then principal & interest. |
| Overpayment | Rejected: a payment cannot exceed the amount due on its payment date (including accrued penalty). |
| Loan expense | A cost shouldered by the lender for releasing the loan. It is **not** added to the borrower's balance; it appears under Expenses as a `Loan-related expense` dated on the loan date. |
| Paid status | A loan becomes `Paid` automatically when payments cover the penalty and principal & interest in full. |
| Rounding | All money values are rounded to centavos (2 decimals). |

**Worked example:** a ₱15,000 loan at 12% weekly interest for 5 weeks earns `₱15,000 × 12% = ₱1,800` per week → `₱9,000` total interest → `₱24,000` total repayable. Weekly payments: 5 installments of `₱4,800`. Monthly payments: 2 installments (`ceil(5 ÷ 4)`) of `₱12,000` each.

Balances are computed **as of a date**, so viewing a loan in the past (or previewing a payment with a past payment date) shows the penalty accrued up to that date only. The installment schedule is an indicative guide: recording any payment immediately updates paid/partial/unpaid rows and the remaining balance.

### Monthly report

The monthly report is **cash-basis** for the selected month:

- **Loans released** — loans with a loan date inside the month (count, principal disbursed, interest, total receivable, loan-related expenses).
- **Collections** — payments received inside the month (total, split into penalty, principal portion, and interest portion using the loan's principal-to-total ratio on the non-penalty amount).
- **Expenses** — operating expenses dated inside the month plus loan-related expenses from loans dated inside the month, grouped by category.
- **Net cash flow** — `collections − principal released − total expenses`.
- **Portfolio as of period end** — outstanding balance (base + accrued penalty), active/overdue/paid counts. For the current month the portfolio is as of today; for past months it is as of the last day of the month; future months show no activity.

### Excel download

**Download Excel** (sidebar) or **Download Excel report** (Reports page) exports the selected month as `ECL-Loan-Report-YYYY-MM.xlsx`. The workbook contains six sheets — `Overview`, `Monthly Report`, `Loans`, `Payments`, `Expenses`, `Payment Schedule` — with the month's report values plus the full all-time registers. The downloaded file has the same layout as the master workbook, so it can also serve as a backup copy of the inputs.

---

## Configuration

| Environment variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port. |
| `HOST` | `127.0.0.1` (`0.0.0.0` when `NODE_ENV=production`) | Interface to bind. `127.0.0.1` keeps local runs reachable only from this computer; production hosts and Docker containers bind `0.0.0.0` so the platform proxy or other devices can reach ECL (there is no authentication). |
| `ECL_DATA_FILE` | `<app>/data/ECL-Database.xlsx` | Path to the Excel workbook used as the database in `file` mode. A relative path is resolved from the folder where you start the app. On hosts with a mounted disk, point this at the disk (for example `/var/data/ECL-Database.xlsx`). |
| `NODE_ENV` | _(unset)_ | Set to `production` on hosted deployments (already set in the `Dockerfile`). |
| `ECL_STORAGE` | _(auto)_ | Storage backend: `file`, `blob`, or `memory`. Auto-detected: `blob` on Vercel (`VERCEL=1`), otherwise `file`. |
| `ECL_BLOB_PATHNAME` | `ECL-Database.xlsx` | Pathname of the master workbook inside the Vercel Blob store. |
| `ECL_BLOB_ACCESS` | `private` | Access mode of the Vercel Blob store: `private` (recommended) or `public`. Must match the store's access mode. |
| `BLOB_READ_WRITE_TOKEN` | _(set by Vercel)_ | Vercel Blob credentials. Vercel adds this (or `BLOB_STORE_ID` + OIDC token) when you connect a Blob store to the project; do not set it by hand. |

Example (PowerShell):

```powershell
$env:PORT = '3010'
$env:ECL_DATA_FILE = 'D:\Ledgers\ECL-2026.xlsx'
npm start
```

---

## Deployment

There are two supported ways to host ECL:

- **Vercel (included, no server to manage):** the workbook lives in a **Vercel Blob** store. Use this for the URL you open in Chrome.
- **A long-running Node.js server with a persistent disk** (Docker, Render, Railway, Fly.io, a VPS): the workbook lives on disk at `ECL_DATA_FILE`.

### Option 1 — Vercel + Vercel Blob

The repository includes everything Vercel needs: Vercel's Express preset detects `server.js` (which exports a callable request handler for the serverless runtime), and `@vercel/blob` stores the workbook durably because Vercel's filesystem is read-only.

**One-time setup in the Vercel dashboard:**

1. Open your project at [vercel.com/dashboard](https://vercel.com/dashboard) (the project linked to `Rusell-jay/ECL`, e.g. `ecl-ruby.vercel.app`).
2. Open the **Storage** tab → **Create Database** → choose **Blob**. Name it (for example `ecl-data`) and choose **Private** access, then **Connect** it to this project. Vercel automatically adds the Blob environment variables (`BLOB_STORE_ID` + OIDC, or `BLOB_READ_WRITE_TOKEN`) to the project — you do not need to copy any keys.
3. Make sure the project runs **Node.js 24.x** (Project → Settings → General → Node.js Version). `package.json` already declares `"engines": { "node": "24.x" }`.
4. Go to **Deployments** → latest deployment → **⋯ → Redeploy** (or push any commit to `main`; Vercel redeploys automatically).
5. Open https://ecl-ruby.vercel.app in Chrome. The first request creates `ECL-Database.xlsx` in the Blob store. (Until the Blob store is connected and the app redeployed, the URL shows a short setup page with these same steps instead of an error.)
6. If Vercel asks for a login (Vercel Authentication / Deployment Protection), go to Project → Settings → **Deployment Protection** and disable **Vercel Authentication / Standard Protection** for this project, or share a **Shareable Link**.

Notes:

- **Existing data:** to bring your local workbook along, open the Blob store in the Vercel dashboard and upload your `data/ECL-Database.xlsx` with the exact pathname `ECL-Database.xlsx` (overwrite the auto-created empty one) *before* entering new data, then reload the app. Every workbook is validated before use; a corrupt or non-ECL file is rejected with a clear error so you can restore a backup.
- **Public store instead of Private?** If you created the Blob store with Public access, add `ECL_BLOB_ACCESS=public` under Project → Settings → Environment Variables and redeploy. Private is recommended because the workbook contains borrower names and loan amounts.
- **Backups** live in the same Blob store under `backups/ECL-Database-<timestamp>-<random>.xlsx` (latest 20). To restore one, download it from the Blob store and overwrite `ECL-Database.xlsx`.
- **Optional overrides:** `ECL_BLOB_PATHNAME` (default `ECL-Database.xlsx`) and `ECL_STORAGE` (`blob`, `file`, `memory`).
- **Usage:** every save uploads the full workbook (roughly 20–40 KB) plus a backup copy; reading only downloads when the workbook changed on another instance (`304` otherwise). That is tiny for Vercel Blob, but check your Vercel plan's Blob quota/free tier.
- **Troubleshooting:** errors from the app are shown as JSON with a plain message (e.g. *“Vercel Blob is not configured…”* → the Blob store is not connected; *“Vercel Blob refused access…”* → store access mismatch, set `ECL_BLOB_ACCESS`; *“could not be used”* → the workbook in Blob is corrupt, restore a backup). For details open Vercel → Project → **Logs** (Runtime Logs) and filter by `/api/meta` or `server.js`.
- Anyone with the deployment URL can view and edit records (ECL has no login by design). Keep the URL private or rely on Vercel Deployment Protection if you need access control.

### Option 2 — Render (Blueprint included)

The repository contains [`render.yaml`](render.yaml) and a [`Dockerfile`](Dockerfile). Render builds the Docker image, runs `node server.js`, and mounts a 1 GB persistent disk at `/var/data`.

1. Push this repository to GitHub (already done).
2. In the [Render Dashboard](https://dashboard.render.com/), choose **New → Blueprint** and select the `Rusell-jay/ECL` repository.
3. Review the service (`ecl-system`) and click **Apply**. Render builds the image and gives you an `https://ecl-system-….onrender.com` URL.
4. Open the URL and start recording loans.

What the blueprint sets up:

| Setting | Value |
| --- | --- |
| Runtime | Docker (`Dockerfile`, Node 24) |
| Persistent disk | `ecl-data`, 1 GB, mounted at `/var/data` |
| `ECL_DATA_FILE` | `/var/data/ECL-Database.xlsx` |
| `HOST` | `0.0.0.0` |
| Health check | `/api/meta` |
| Plan | `starter` — Render persistent disks require a **paid** instance type; free instances use an ephemeral filesystem and would lose the workbook on every restart or deploy |

Your data then lives on the disk:

- Excel database: `/var/data/ECL-Database.xlsx`
- Backups (latest 20): `/var/data/backups/`

Keep the service at **one instance** (the default). Do not enable autoscaling or multiple replicas: each process has its own in-memory ledger over the same workbook.

### Option 3 — Railway, Fly.io, or any Docker host / VPS

Build and run the included `Dockerfile` with a volume mounted at `/var/data`:

```bash
docker build -t ecl-system .
docker run -d --name ecl -p 3000:3000 -v ecl-data:/var/data ecl-system
```

- **Railway:** create a project from the GitHub repo, let it build the `Dockerfile`, add a **Volume** mounted at `/var/data` (service → Settings → Volumes), and deploy. `HOST`, `PORT` and `ECL_DATA_FILE` are already set in the image; Railway's `PORT` is picked up automatically.
- **Fly.io:** `fly launch` from the repo, add a volume (`fly volumes create ecl_data --size 1`), mount it at `/var/data` in `fly.toml`, and set `ECL_DATA_FILE=/var/data/ECL-Database.xlsx` (already the image default) and `HOST=0.0.0.0`.
- **Any VPS:** clone the repo, run the Docker command above (or run `npm ci --omit=dev` with `NODE_ENV=production`, `HOST=0.0.0.0`, `ECL_DATA_FILE=/var/data/ECL-Database.xlsx` behind a reverse proxy such as Nginx/Caddy), and back up `/var/data/ECL-Database.xlsx`.

Requirements for every host:

- Node.js **24** recommended (the Docker image and Vercel use Node 24, which includes the built-in `node:sqlite` module without flags; 22.13+ also works).
- A **persistent volume/disk** mounted wherever `ECL_DATA_FILE` points — without it, data is lost on the next deploy or restart.
- **One instance only** (no replicas / autoscaling).
- If the platform makes the URL public, remember ECL has no login by design — anyone with the link can view and edit records. Put access control in front of it at the proxy or platform level if you need privacy.

---

## Testing

```bash
npm test
```

The suite uses Node's built-in test runner (`node --test`) and runs 78 tests across seven files:

| File | Coverage |
| --- | --- |
| `tests/loan-engine.test.js` | Weekly interest, weekly/monthly installments, penalties, payment allocation, settlement, schedules, schedule summaries. |
| `tests/validation.test.js` | Input validation and normalization for loans, payments, and expenses. |
| `tests/api.test.js` | HTTP API: meta, loans, payments, previews, expenses, filters, reports, dashboard, Excel export, error handling. Uses an in-memory ledger, so no workbook is written. |
| `tests/excel-db.test.js` | Excel-as-database: workbook creation, persistence across restarts, updates/deletes, manual edits imported with warnings, payment-frequency import and legacy fallback, write serialization, locked-workbook rollback (HTTP 409), corrupt/non-ECL workbook rejection, backup pruning. |
| `tests/excel.test.js` | Export workbook layout: sheets, headers, totals rows, merged labels, penalty allocation, weekly/monthly schedule statuses and amounts. |
| `tests/blob-db.test.js` | Vercel Blob storage (in-memory fake SDK): workbook creation, persistence across serverless instances, freshness between instances, stale-ETag retry without lost updates, 409 after repeated conflicts, paginated backup pruning, missing/corrupt workbook recovery, access/credential/outage errors, and the callable handler export of `server.js`. |
| `tests/blob-sdk.test.js` | Same storage paths against the real `@vercel/blob` SDK with a stubbed `fetch`: request headers (`If-Match`/`If-None-Match`), `304` handling, `412` conflict retry, paginated `list`/`del` backups, access errors. |

`tests/helpers.js` and `tests/blob-fake.js` are shared test helpers (app boot client and fake Blob SDK).

---

## Project structure

```text
ECL SYSTEM/
├── server.js              Express app + API routes + Vercel/serverless handler export
├── package.json
├── start.bat              Windows one-click start
├── vercel.json            Bundles public/** into the Vercel function
├── Dockerfile             Production image (Node 24, volume at /var/data)
├── .dockerignore
├── render.yaml            Render Blueprint (web service + persistent disk)
├── public/                Frontend (no build step)
│   ├── index.html
│   ├── css/base.css, pages.css
│   └── js/core.js, main.js, dashboard.js, loans.js, payments.js, expenses.js, reports.js
├── src/
│   ├── db.js              In-memory SQLite schema (node:sqlite)
│   ├── loan-engine.js     Interest, penalties, payment allocation, schedules
│   ├── validation.js      Input validation, peso formatting, month parsing
│   ├── store.js           Data access, imports, monthly report data, export bundle
│   ├── reports.js         Dashboard, trends, monthly report, enriched payments
│   ├── excel.js           Six-sheet workbook builder (ExcelJS)
│   ├── excel-db.js        Reads/writes the master workbook, atomic saves, backups
│   ├── blob-db.js         Vercel Blob storage: ETag sync, conditional saves, backups
│   ├── dates.js           Date helpers
│   └── errors.js          AppError
├── tests/                 node:test suites
└── data/                  Created at runtime, excluded from git
    ├── ECL-Database.xlsx  The database
    └── backups/           Previous versions (latest 20)
```

---

## API reference

All endpoints return JSON except `/api/export`, which returns an `.xlsx` file. Validation failures return HTTP `400` with `{ "error": "...", "errors": { "field": "message" } }`. A locked/read-only workbook returns `409` (as do repeated concurrent-write conflicts on Vercel Blob). If Vercel Blob is not connected or refuses access, requests return `503` with a message explaining what to fix.

| Method | Endpoint | Description |
| --- | --- | --- |
| GET | `/api/meta` | Defaults (including `default_payment_frequency` and `payment_frequencies`), expense categories, today, current month, storage info. |
| GET | `/api/months` | Months that have data, plus the current month. |
| GET | `/api/dashboard` | Dashboard summary, status breakdown, upcoming installments, recent payments, 6-month trend. |
| GET | `/api/loans?status=&search=` | Loan list with counts (`all`, `active`, `overdue`, `paid`). |
| POST | `/api/loans` | Create a loan. Accepts `payment_frequency` (`weekly` or `monthly`; defaults to `weekly`). |
| GET | `/api/loans/:id?asOf=YYYY-MM-DD` | Loan detail with computed balance, penalties, payments, `schedule`, and `schedule_summary`. |
| PUT | `/api/loans/:id` | Update loan terms (including `payment_frequency`). |
| DELETE | `/api/loans/:id` | Delete a loan, its payments, and its loan-linked expense. |
| GET | `/api/loans/:id/preview?date=YYYY-MM-DD` | Penalty/amount due on a date, plus installment details and `schedule_summary`, for the payment form. |
| POST | `/api/loans/:id/payments` | Record a payment against a loan. |
| GET | `/api/payments?month=&search=` | Payment list with count and total. |
| PUT | `/api/payments/:id` | Edit a payment. |
| DELETE | `/api/payments/:id` | Delete a payment. |
| GET | `/api/expenses?month=&search=` | Expenses (operating + loan-related) with summary. |
| POST | `/api/expenses` | Create an operating expense. |
| PUT | `/api/expenses/:id` | Update an operating expense. |
| DELETE | `/api/expenses/:id` | Delete an operating expense. |
| GET | `/api/reports/monthly?month=YYYY-MM` | Monthly report. |
| GET | `/api/export?month=YYYY-MM` | Download the six-sheet Excel report. |

`month` accepts `YYYY-MM` or `all` (list endpoints); the report and export endpoints require `YYYY-MM` (defaults to the current month).

---

## Tech stack

- **Backend:** Node.js 24 (`engines: 24.x`), Express 5, built-in `node:sqlite` (in-memory only), ExcelJS, `@vercel/blob`
- **Frontend:** vanilla HTML, CSS, and JavaScript — no build step, no framework
- **Storage:** a single Excel workbook (`data/ECL-Database.xlsx` on disk, or `ECL-Database.xlsx` in a Vercel Blob store on Vercel) plus rotating backups (latest 20)
- **Deployment:** Vercel Express preset + `@vercel/blob`, or Docker/Render with a persistent volume
- **Tests:** `node:test` + `node:assert/strict`

## Notes and limitations

- Single user by design; no authentication, roles, or passwords.
- Amounts are in Philippine Pesos (₱).
- Keep the workbook closed in Excel while ECL is running (local/Docker `file` mode).
- The in-memory SQLite database is a working copy only; it disappears when ECL stops and is rebuilt from the workbook on the next start. The workbook is the source of truth.
- On Vercel the workbook is stored in Vercel Blob, so the deployment needs a Blob store connected to the project (see [Deployment](#deployment)). Without one the app responds with a clear `503` message instead of a generic server error.
- On Vercel, each serverless instance may briefly keep its own cached copy of the ledger, but it checks the Blob ETag before every read and write; writes from stale instances are rejected and retried, never silently overwritten.
- Other serverless platforms without a persistent disk (Netlify Functions, Cloudflare Pages) are not supported out of the box; use Vercel, Render, Railway, Fly.io, a VPS, or run locally.
