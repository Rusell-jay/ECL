# ECL — Emergency Loan System

A single-user emergency loan ledger for a small lender. Record loans, payments, and operating expenses, and let ECL compute interest, weekly installments, and the ₱100/day overdue penalty automatically. Every entry is saved straight into an Excel workbook, and a full monthly report workbook can be downloaded at any time.

There is no login, no user accounts, and no access control — it is a local desktop-style tool that runs on your own computer.

---

## Features

- **Loans** — borrower name, loan date, due date, principal, interest rate (defaults to **15%**), term in weeks (defaults to **4**), notes, and an optional loan-related expense.
- **Automatic computations** — interest, total repayable, weekly installment, days overdue, accrued penalty, penalty outstanding, and running balance.
- **Payments** — recording a payment automatically reduces the balance. Payments clear any accrued penalty first, then principal & interest. Overpayments are rejected. Editing or deleting a payment recalculates everything.
- **Overdue penalty** — ₱100 per calendar day once a loan is past its due date and still has a balance. Penalties stop the moment the loan is fully paid.
- **Expenses** — operating expenses (rent, utilities, supplies, transportation, processing fees, repairs, salaries, marketing, other) plus automatic loan-related expenses from the Loans sheet.
- **Dashboard** — portfolio snapshot, collections this month, recent payments, overdue loans, and a 6-month trend.
- **Monthly report** — cash-basis report per month (loans released, collections, expenses, net cash flow, portfolio as of month end) with month navigation.
- **Excel download** — a six-sheet workbook for the selected month, built with the same layout as the master workbook.
- **Excel-as-database** — `data/ECL-Database.xlsx` is the durable store. It is read at startup and rewritten after every save.
- **Automatic backups** — the previous version is copied to `data/backups` before each save (latest 20 kept).
- **Responsive UI** — works on desktop and mobile browsers, keyboard-friendly, with inline validation messages.

---

## Quick start

**Requirements:** [Node.js](https://nodejs.org/) **22.5 or newer** (ECL uses the built-in `node:sqlite` module) and npm.

```bash
npm install
npm start
```

Then open **http://localhost:3000** in your browser.

| Command | What it does |
| --- | --- |
| `npm start` | Starts ECL on port 3000. |
| `npm run dev` | Starts ECL and restarts it automatically when source files change. |
| `npm test` | Runs the automated test suite (56 tests). |

On Windows you can also double-click **`start.bat`**, which installs dependencies on first run and then starts ECL.

On first start, ECL creates `data/ECL-Database.xlsx` with the six report/register sheets and opens on an empty dashboard.

---

## How the Excel database works

`data/ECL-Database.xlsx` is the database:

1. **Startup** — ECL reads the `Loans`, `Payments`, and `Expenses` sheets into an in-memory working ledger (in-memory SQLite, never stored as a separate database file).
2. **Every change** — creating, editing, or deleting a loan, payment, or expense writes directly into the workbook. The full workbook is rebuilt from the ledger and saved atomically (temp file + rename), and the previous version is copied to `data/backups` first.
3. **Failure safety** — if the change cannot be computed or saved (validation error, workbook locked in Excel, read-only file), the in-memory ledger is rolled back so memory and Excel never disagree. A locked workbook returns an error such as *“The Excel database "ECL-Database.xlsx" is open in another program or is read-only. Close it in Excel and try again - this change was not saved.”*
4. **Backups** — `data/backups/ECL-Database-<timestamp>.xlsx`, newest 20 kept.

### Workbook sheets

| Sheet | Purpose | Read back on startup? |
| --- | --- | --- |
| `Overview` | Portfolio snapshot, status breakdown, 12-month trend, top borrowers. | No — regenerated on each save. |
| `Monthly Report` | Report for the selected month (current month for the master workbook). | No — regenerated on each save. |
| `Loans` | Loan register — the loan inputs and computed loan columns. | **Yes — columns A–R are the source of truth for loans.** |
| `Payments` | Payment register. | **Yes — payment records.** |
| `Expenses` | Operating and loan-related expenses. | **Yes — manual operating expense rows.** |
| `Payment Schedule` | Weekly installment plan across all loans. | No — regenerated on each save. |

Header rows sit on **row 5** of the `Loans`, `Payments`, and `Expenses` sheets (rows 1–3 are the banner and row 4 is a spacer). The `Payment Schedule` sheet has an extra note row, so its header is on row 6. Data rows start on the row after the header, followed by a totals row (`TOTALS`, `TOTAL`, `TOTAL EXPENSES`).

### Input columns read back on startup

| Sheet | Columns read back |
| --- | --- |
| `Loans` | Loan ID, Borrower Name, Loan Date, Due Date, Loan Amount, Rate (%), Term (Weeks), Penalty / Day, Loan Expense, Notes, Date Recorded |
| `Payments` | Payment ID, Payment Date, Loan ID, Amount Paid, Payment Notes, Date Recorded |
| `Expenses` | Expense ID, Expense Date, Category, Description, Source, Amount, Date Recorded |

All other columns (interest, totals, balances, status, days overdue, weekly installment, linked borrower, etc.) are computed by ECL and rewritten with fresh values on the next save.

### Editing the workbook by hand

You can edit the input cells in Excel while ECL is **stopped**, and the changes are imported the next time ECL starts:

- Edit any input cell in `Loans`, `Payments`, or `Expenses` (for example, rename a borrower or correct an amount).
- Add a new row and **leave the ID blank** — ECL assigns the next ID after the current highest (for example `LN-0004`, `PM-0012`, `EX-0003`).
- A blank Rate (%), Term (Weeks), or Penalty / Day uses the defaults: 15%, 4 weeks, ₱100.
- Payments reference their loan through the **Loan ID** column (for example `LN-0001`) and must point to a loan that exists in the `Loans` sheet.
- Expense rows with an ID starting with `AUTO-` or with Source `Loan-related` are treated as generated loan expense rows and skipped — loan expenses are always derived from the `Loans` sheet.
- Rows that are invalid (missing borrower, bad date, negative amount, unknown loan, etc.) are skipped and reported as warnings in the terminal at startup. Valid rows are still imported.
- `Date Recorded` is preserved when it is a valid date; otherwise the current time is used.
- The sheet names and header rows must stay as they are. If the workbook is missing a sheet or required header, ECL refuses to start and asks you to restore a backup instead of guessing.
- The workbook is rewritten in canonical form the next time ECL saves a change (so manual formatting/extra notes on computed columns do not survive; edit input columns only).

**Important:** do not keep the workbook open in Excel while entering data in ECL. Excel locks the file and ECL's save will be refused with a clear message; close Excel and try again.

**Important:** run only one ECL process against a given workbook at a time. Two instances would overwrite each other's changes.

### Restoring a backup

1. Stop ECL.
2. Copy the desired file from `data/backups/` over `data/ECL-Database.xlsx` (keep a copy of the current file first if you want).
3. Start ECL again.

If the workbook is corrupt, missing required sheets, or missing required columns, ECL reports the problem on startup and exits; restore a backup to recover.

---

## Calculation rules

| Rule | Formula |
| --- | --- |
| Interest | `principal × rate ÷ 100` (rate defaults to 15%) |
| Total repayable | `principal + interest` |
| Weekly installment | `total repayable ÷ term weeks` (term defaults to 4 weeks) |
| Overdue penalty | `₱100 × calendar days after the due date` while any balance remains. Not charged on the due date itself. |
| Payment allocation | Penalty first, then principal & interest. |
| Overpayment | Rejected: a payment cannot exceed the amount due on its payment date (including accrued penalty). |
| Loan expense | A cost shouldered by the lender for releasing the loan. It is **not** added to the borrower's balance; it appears under Expenses as a `Loan-related expense` dated on the loan date. |
| Paid status | A loan becomes `Paid` automatically when payments cover the penalty and principal & interest in full. |
| Rounding | All money values are rounded to centavos (2 decimals). |

Balances are computed **as of a date**, so viewing a loan in the past (or previewing a payment with a past payment date) shows the penalty accrued up to that date only.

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
| `ECL_DATA_FILE` | `<app>/data/ECL-Database.xlsx` | Path to the Excel workbook used as the database. A relative path is resolved from the folder where you start the app. On hosts with a mounted disk, point this at the disk (for example `/var/data/ECL-Database.xlsx`). |
| `NODE_ENV` | _(unset)_ | Set to `production` on hosted deployments (already set in the `Dockerfile`). |

Example (PowerShell):

```powershell
$env:PORT = '3010'
$env:ECL_DATA_FILE = 'D:\Ledgers\ECL-2026.xlsx'
npm start
```

---

## Deployment

ECL needs a **long-running Node.js process** and a **persistent, writable disk** for `ECL-Database.xlsx`.

> **Vercel, Netlify, Cloudflare Pages and similar serverless platforms will not work.** Their functions have a read-only filesystem (except an ephemeral `/tmp`) and no persistent disk, so the workbook cannot be created or saved, and the deployment fails with `500 FUNCTION_INVOCATION_FAILED`. The app also keeps an in-memory working ledger that is rebuilt from the workbook per running instance, which assumes one long-lived server.

### Option 1 — Render (Blueprint included)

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

### Option 2 — Railway, Fly.io, or any Docker host / VPS

Build and run the included `Dockerfile` with a volume mounted at `/var/data`:

```bash
docker build -t ecl-system .
docker run -d --name ecl -p 3000:3000 -v ecl-data:/var/data ecl-system
```

- **Railway:** create a project from the GitHub repo, let it build the `Dockerfile`, add a **Volume** mounted at `/var/data` (service → Settings → Volumes), and deploy. `HOST`, `PORT` and `ECL_DATA_FILE` are already set in the image; Railway's `PORT` is picked up automatically.
- **Fly.io:** `fly launch` from the repo, add a volume (`fly volumes create ecl_data --size 1`), mount it at `/var/data` in `fly.toml`, and set `ECL_DATA_FILE=/var/data/ECL-Database.xlsx` (already the image default) and `HOST=0.0.0.0`.
- **Any VPS:** clone the repo, run the Docker command above (or run `npm ci --omit=dev` with `NODE_ENV=production`, `HOST=0.0.0.0`, `ECL_DATA_FILE=/var/data/ECL-Database.xlsx` behind a reverse proxy such as Nginx/Caddy), and back up `/var/data/ECL-Database.xlsx`.

Requirements for every host:

- Node.js **22.5+** (the Docker image uses Node 24, which includes the built-in `node:sqlite` module without flags).
- A **persistent volume/disk** mounted wherever `ECL_DATA_FILE` points — without it, data is lost on the next deploy or restart.
- **One instance only** (no replicas / autoscaling).
- If the platform makes the URL public, remember ECL has no login by design — anyone with the link can view and edit records. Put access control in front of it at the proxy or platform level if you need privacy.

---

## Testing

```bash
npm test
```

The suite uses Node's built-in test runner (`node --test`) and runs 56 tests across five files:

| File | Coverage |
| --- | --- |
| `tests/loan-engine.test.js` | Interest, weekly installment, penalties, payment allocation, settlement, schedules. |
| `tests/validation.test.js` | Input validation and normalization for loans, payments, and expenses. |
| `tests/api.test.js` | HTTP API: meta, loans, payments, previews, expenses, filters, reports, dashboard, Excel export, error handling. Uses an in-memory ledger, so no workbook is written. |
| `tests/excel-db.test.js` | Excel-as-database: workbook creation, persistence across restarts, updates/deletes, manual edits imported with warnings, write serialization, locked-workbook rollback (HTTP 409), corrupt/non-ECL workbook rejection, backup pruning. |
| `tests/excel.test.js` | Export workbook layout: sheets, headers, totals rows, merged labels, penalty allocation, schedule statuses. |

---

## Project structure

```text
ECL SYSTEM/
├── server.js              Express app factory + API routes + startup
├── package.json
├── start.bat              Windows one-click start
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
│   ├── dates.js           Date helpers
│   └── errors.js          AppError
├── tests/                 node:test suites
└── data/                  Created at runtime, excluded from git
    ├── ECL-Database.xlsx  The database
    └── backups/           Previous versions (latest 20)
```

---

## API reference

All endpoints return JSON except `/api/export`, which returns an `.xlsx` file. Validation failures return HTTP `400` with `{ "error": "...", "errors": { "field": "message" } }`. A locked/read-only workbook returns `409`.

| Method | Endpoint | Description |
| --- | --- | --- |
| GET | `/api/meta` | Defaults, expense categories, today, current month, storage info. |
| GET | `/api/months` | Months that have data, plus the current month. |
| GET | `/api/dashboard` | Dashboard summary, status breakdown, recent payments, 6-month trend. |
| GET | `/api/loans?status=&search=` | Loan list with counts (`all`, `active`, `overdue`, `paid`). |
| POST | `/api/loans` | Create a loan. |
| GET | `/api/loans/:id?asOf=YYYY-MM-DD` | Loan detail with computed balance, penalties, payments and schedule. |
| PUT | `/api/loans/:id` | Update loan terms. |
| DELETE | `/api/loans/:id` | Delete a loan, its payments, and its loan-linked expense. |
| GET | `/api/loans/:id/preview?date=YYYY-MM-DD` | Penalty/amount due on a date for the payment form. |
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

- **Backend:** Node.js 22.5+, Express 5, built-in `node:sqlite` (in-memory only), ExcelJS
- **Frontend:** vanilla HTML, CSS, and JavaScript — no build step, no framework
- **Storage:** a single Excel workbook (`data/ECL-Database.xlsx`) plus rotating backups
- **Tests:** `node:test` + `node:assert/strict`

## Notes and limitations

- Single user by design; no authentication, roles, or passwords.
- Amounts are in Philippine Pesos (₱).
- Keep the workbook closed in Excel while ECL is running.
- The in-memory SQLite database is a working copy only; it disappears when ECL stops and is rebuilt from the workbook on the next start. The workbook is the source of truth.
- Serverless hosts (Vercel, Netlify Functions, Cloudflare Pages) are not supported because they provide no persistent writable disk for the workbook. Use Render, Railway, Fly.io, a VPS, or run locally — see [Deployment](#deployment).
