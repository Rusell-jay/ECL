'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ExcelJS = require('exceljs');
const { withApp, addDays } = require('./helpers');
const { readMasterWorkbook } = require('../src/excel-db');

const SHEETS = ['Overview', 'Monthly Report', 'Loans', 'Payments', 'Expenses', 'Payment Schedule'];

function isoFromCell(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

async function loadBuffer(buffer) {
  assert.equal(buffer.subarray(0, 2).toString('utf8'), 'PK', 'xlsx files start with a ZIP header');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  return workbook;
}

/** Collect data rows from a register sheet, keyed by the first cell (ID column). */
function rowsById(ws, startRow) {
  const rows = new Map();
  let total = null;
  for (let r = startRow; r <= ws.rowCount; r += 1) {
    const id = ws.getCell(r, 1).value;
    if (id === null || id === undefined || id === '') continue;
    const values = [];
    for (let c = 1; c <= ws.columnCount; c += 1) values.push(ws.getCell(r, c).value);
    if (/^(totals?|grand total)\b/i.test(String(id))) {
      total = { row: r, values, rowRef: ws.getRow(r) };
    } else {
      rows.set(String(id), { row: r, values });
    }
  }
  return { rows, total };
}

async function buildLedger(api) {
  const { data: meta } = await api.get('/api/meta');
  const today = meta.today;

  // Loan 1: ₱5,000 at 15% weekly for 5 weeks → ₱3,750 interest, ₱8,750 total, ₱1,750/week.
  // Overdue by 10 days → ₱1,000 penalty; a ₱700 payment clears penalty first.
  const overdueLoan = (
    await api.post('/api/loans', {
      borrower_name: 'Jose Reyes',
      loan_date: addDays(today, -30),
      due_date: addDays(today, -10),
      principal: 5000,
      term_weeks: 5,
      loan_expense: 125,
      notes: 'Overdue account',
    })
  ).data;
  await api.post(`/api/loans/${overdueLoan.id}/payments`, {
    payment_date: today,
    amount: 700,
    note: 'Penalty payment',
  });

  // Loan 2: current, ₱4,000 at 15% weekly for 4 weeks → ₱2,400 interest, ₱6,400 total, ₱1,600 weekly.
  // ₱2,900 covers week 1 in full + ₱1,300 of week 2.
  const currentLoan = (
    await api.post('/api/loans', {
      borrower_name: 'Maria Santos',
      loan_date: today,
      due_date: addDays(today, 28),
      principal: 4000,
      term_weeks: 4,
    })
  ).data;
  await api.post(`/api/loans/${currentLoan.id}/payments`, {
    payment_date: today,
    amount: 2900,
    note: 'Two weeks plus partial',
  });

  await api.post('/api/expenses', {
    expense_date: today,
    category: 'Utilities',
    description: 'Electric bill',
    amount: 800.5,
  });

  return { meta, today, overdueLoan, currentLoan };
}

describe('Excel export workbook', () => {
  test('an empty ledger exports six sheets with placeholders and no totals rows, and round-trips as an empty master workbook', async () => {
    await withApp(async ({ api }) => {
      const { data: meta } = await api.get('/api/meta');
      const res = await api.get(`/api/export?month=${meta.current_month}`);
      assert.equal(res.status, 200);
      const workbook = await loadBuffer(res.buffer);
      assert.deepEqual(workbook.worksheets.map((ws) => ws.name), SHEETS);

      const registerMessages = {
        Loans: /^No loans recorded yet/,
        Payments: /^No payments recorded yet/,
        Expenses: /^No expenses recorded yet/,
      };
      for (const [name, pattern] of Object.entries(registerMessages)) {
        const ws = workbook.getWorksheet(name);
        assert.equal(ws.getCell('A5').value.length > 0, true, `${name} has a header row at row 5`);
        assert.match(String(ws.getCell('A6').value), pattern);
        assert.equal(ws.getCell('A7').value, null, `${name} has no totals row before any data`);
      }

      // The schedule sheet carries an extra note row, so its header is at row 6.
      const scheduleSheet = workbook.getWorksheet('Payment Schedule');
      assert.equal(scheduleSheet.getCell('A6').value, 'Loan ID');
      assert.match(String(scheduleSheet.getCell('A7').value), /^No installment schedules yet/);
      assert.equal(scheduleSheet.getCell('A8').value, null);

      // The empty export is still a valid ECL master workbook: reading it back
      // with the database importer must not produce warnings or placeholder records.
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecl-export-'));
      try {
        const file = path.join(dir, 'export.xlsx');
        fs.writeFileSync(file, res.buffer);
        const loaded = await readMasterWorkbook(file);
        assert.deepEqual(loaded, { loans: [], payments: [], expenses: [], warnings: [] });
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  test('populated export keeps labels, totals, penalty allocation and schedule statuses intact', async () => {
    await withApp(async ({ api }) => {
      const { meta, today } = await buildLedger(api);
      const res = await api.get(`/api/export?month=${meta.current_month}`);
      assert.equal(res.status, 200);
      const workbook = await loadBuffer(res.buffer);
      assert.deepEqual(workbook.worksheets.map((ws) => ws.name), SHEETS);

      /* ---- Loans ---- */
      const loansSheet = workbook.getWorksheet('Loans');
      const loans = rowsById(loansSheet, 6);
      assert.deepEqual([...loans.rows.keys()].sort(), ['LN-0001', 'LN-0002']);

      const jose = loans.rows.get('LN-0001').values;
      assert.equal(jose[1], 'Jose Reyes');
      assert.equal(isoFromCell(jose[2]), addDays(today, -30));
      assert.equal(isoFromCell(jose[3]), addDays(today, -10));
      assert.equal(jose[4], 5000); // principal
      assert.equal(jose[5], 15); // weekly rate
      assert.equal(jose[6], 3750); // total interest (₱750/week × 5)
      assert.equal(jose[7], 8750); // total repayable
      assert.equal(jose[8], 5); // term weeks
      assert.equal(jose[9], 'Weekly');
      assert.equal(jose[10], 1750); // weekly installment
      assert.equal(jose[11], 100); // penalty / day
      assert.equal(jose[12], 700); // paid to date
      assert.equal(jose[13], 300); // penalty outstanding
      assert.equal(jose[14], 9050); // balance outstanding
      assert.equal(jose[15], 125); // loan expense
      assert.equal(jose[16], 'Overdue');
      assert.equal(jose[17], 10); // days overdue
      assert.equal(jose[18], 'Overdue account');

      const maria = loans.rows.get('LN-0002').values;
      assert.equal(maria[1], 'Maria Santos');
      assert.equal(maria[4], 4000);
      assert.equal(maria[5], 15);
      assert.equal(maria[6], 2400);
      assert.equal(maria[7], 6400);
      assert.equal(maria[8], 4);
      assert.equal(maria[9], 'Weekly');
      assert.equal(maria[10], 1600);
      assert.equal(maria[11], 100);
      assert.equal(maria[12], 2900);
      assert.equal(maria[13], 0);
      assert.equal(maria[14], 3500);
      assert.equal(maria[15], 0);
      assert.equal(maria[16], 'Active');
      assert.equal(maria[17], 0);
      assert.equal(maria[18], '—');

      assert.ok(loans.total, 'Loans has a totals row');
      assert.equal(loans.total.values[0], 'TOTALS', 'merged label cell keeps the TOTALS text');
      assert.equal(loans.total.values[4], 9000); // principal
      assert.equal(loans.total.values[6], 6150); // interest
      assert.equal(loans.total.values[7], 15150); // total repayable
      assert.equal(loans.total.values[12], 3600); // paid
      assert.equal(loans.total.values[13], 300); // penalty outstanding
      assert.equal(loans.total.values[14], 12550); // balance outstanding
      assert.equal(loans.total.values[15], 125); // loan expense

      /* ---- Payments ---- */
      const paymentsSheet = workbook.getWorksheet('Payments');
      const payments = rowsById(paymentsSheet, 6);
      assert.deepEqual([...payments.rows.keys()].sort(), ['PM-0001', 'PM-0002']);

      const firstPayment = payments.rows.get('PM-0001').values;
      assert.equal(isoFromCell(firstPayment[1]), today);
      assert.equal(firstPayment[2], 'LN-0001');
      assert.equal(firstPayment[3], 'Jose Reyes');
      assert.equal(firstPayment[4], 700);
      assert.equal(firstPayment[5], 700); // applied to penalty
      assert.equal(firstPayment[6], 0); // applied to principal & interest
      assert.equal(firstPayment[7], 'Penalty payment');

      const secondPayment = payments.rows.get('PM-0002').values;
      assert.equal(secondPayment[2], 'LN-0002');
      assert.equal(secondPayment[4], 2900);
      assert.equal(secondPayment[5], 0);
      assert.equal(secondPayment[6], 2900);
      assert.equal(secondPayment[7], 'Two weeks plus partial');

      assert.equal(payments.total.values[0], 'TOTAL', 'merged label cell keeps the TOTAL text');
      assert.equal(payments.total.values[4], 3600);
      assert.equal(payments.total.values[5], 700);
      assert.equal(payments.total.values[6], 2900);

      /* ---- Expenses ---- */
      const expensesSheet = workbook.getWorksheet('Expenses');
      const expenses = rowsById(expensesSheet, 6);
      assert.deepEqual([...expenses.rows.keys()].sort(), ['AUTO-LN-0001', 'EX-0001']);

      const operating = expenses.rows.get('EX-0001').values;
      assert.equal(isoFromCell(operating[1]), today);
      assert.equal(operating[2], 'Utilities');
      assert.equal(operating[3], 'Electric bill');
      assert.equal(operating[4], 'Operating');
      assert.equal(operating[5], '—');
      assert.equal(operating[6], '—');
      assert.equal(operating[7], 800.5);

      const linked = expenses.rows.get('AUTO-LN-0001').values;
      assert.equal(isoFromCell(linked[1]), addDays(today, -30), 'loan expenses are dated on the loan date');
      assert.equal(linked[2], 'Loan-related expense');
      assert.equal(linked[4], 'Loan-related');
      assert.equal(linked[5], 'LN-0001');
      assert.equal(linked[6], 'Jose Reyes');
      assert.equal(linked[7], 125);

      assert.ok(expenses.total, 'Expenses has a totals row');
      assert.equal(
        expenses.total.values[0],
        'TOTAL EXPENSES',
        'merged label cell keeps the TOTAL EXPENSES text (slave cells must not overwrite the master)',
      );
      assert.equal(expenses.total.values[7], 925.5);

      /* ---- Payment Schedule ---- */
      const scheduleSheet = workbook.getWorksheet('Payment Schedule');
      assert.match(String(scheduleSheet.getCell('A5').value), /^Note: The schedule is an indicative guide/);
      assert.equal(scheduleSheet.getCell('A6').value, 'Loan ID');
      assert.equal(scheduleSheet.getCell('B6').value, 'Borrower');
      const schedule = rowsById(scheduleSheet, 7);
      assert.equal(schedule.total.values[0], 'TOTAL');
      // 5 weekly rows for Jose + 4 for Maria.
      assert.equal(scheduleSheet.getCell('C6').value, 'Frequency');
      assert.equal(scheduleSheet.getCell('J6').value, 'Final Due Date');
      const scheduleRows = [];
      for (let r = 7; r < schedule.total.row; r += 1) {
        const values = [];
        for (let c = 1; c <= 10; c += 1) values.push(scheduleSheet.getCell(r, c).value);
        scheduleRows.push(values);
      }
      assert.equal(scheduleRows.length, 9);

      const joseSchedule = scheduleRows.filter((row) => row[0] === 'LN-0001');
      assert.equal(joseSchedule.length, 5);
      assert.deepEqual(joseSchedule.map((row) => row[2]), ['Weekly', 'Weekly', 'Weekly', 'Weekly', 'Weekly']);
      assert.deepEqual(joseSchedule.map((row) => row[3]), [1, 2, 3, 4, 5]);
      assert.deepEqual(joseSchedule.map((row) => row[5]), [1750, 1750, 1750, 1750, 1750]);
      // The ₱700 payment went entirely to penalty, so no installment is covered yet.
      assert.deepEqual(joseSchedule.map((row) => row[6]), [0, 0, 0, 0, 0]);
      assert.deepEqual(joseSchedule.map((row) => row[7]), [1750, 1750, 1750, 1750, 1750]);
      assert.deepEqual(joseSchedule.map((row) => row[8]), ['Unpaid', 'Unpaid', 'Unpaid', 'Unpaid', 'Unpaid']);
      assert.equal(isoFromCell(joseSchedule[4][4]), addDays(today, -10)); // final installment = due date
      assert.equal(isoFromCell(joseSchedule[0][9]), addDays(today, -10)); // final due date column

      const mariaSchedule = scheduleRows.filter((row) => row[0] === 'LN-0002');
      assert.equal(mariaSchedule.length, 4);
      assert.deepEqual(mariaSchedule.map((row) => row[2]), ['Weekly', 'Weekly', 'Weekly', 'Weekly']);
      assert.deepEqual(mariaSchedule.map((row) => row[5]), [1600, 1600, 1600, 1600]);
      assert.deepEqual(mariaSchedule.map((row) => row[6]), [1600, 1300, 0, 0]);
      assert.deepEqual(mariaSchedule.map((row) => row[7]), [0, 300, 1600, 1600]);
      assert.deepEqual(mariaSchedule.map((row) => row[8]), ['Paid', 'Partial', 'Unpaid', 'Unpaid']);
      assert.equal(isoFromCell(mariaSchedule[3][4]), addDays(today, 28));
      assert.equal(isoFromCell(mariaSchedule[0][9]), addDays(today, 28));

      assert.equal(schedule.total.values[5], 5 * 1750 + 4 * 1600);
      assert.equal(schedule.total.values[6], 2900);
      assert.equal(schedule.total.values[7], 5 * 1750 + 4 * 1600 - 2900);

      /* ---- Overview ---- */
      const overview = workbook.getWorksheet('Overview');
      assert.match(overview.getCell('A1').value, /EMERGENCY LOAN SYSTEM/);
      assert.ok(String(overview.getCell('A2').value).includes('Loan Portfolio'));
      const overviewRows = new Map();
      for (let r = 1; r <= overview.rowCount; r += 1) {
        const label = overview.getCell(r, 1).value;
        if (typeof label === 'string' && label.trim()) overviewRows.set(label.trim(), r);
      }
      const snapshot = (label) => {
        const row = overviewRows.get(label);
        assert.ok(row, `Overview contains the "${label}" snapshot row`);
        return overview.getCell(row, 2).value;
      };
      assert.equal(snapshot('Outstanding portfolio'), 12550);
      assert.equal(snapshot('Open loans'), 2);
      assert.equal(snapshot('All-time collections'), 3600);
      // Collections ₱3,600 − principal released ₱9,000 − all expenses ₱925.50.
      assert.equal(snapshot('Net cash position (all-time)'), -6325.5);

      /* ---- Monthly Report ---- */
      const reportSheet = workbook.getWorksheet('Monthly Report');
      assert.ok(String(reportSheet.getCell('A2').value).includes('Monthly'));
      const reportText = [];
      reportSheet.eachRow((row) => {
        row.eachCell((cell) => {
          if (typeof cell.value === 'string') reportText.push(cell.value);
          if (cell.value && typeof cell.value === 'object' && Array.isArray(cell.value.richText)) {
            reportText.push(cell.value.richText.map((part) => part.text).join(''));
          }
        });
      });
      const allReportText = reportText.join(' | ');
      assert.match(allReportText, /Net cash flow/i);
      assert.match(allReportText, /Collections/i);
      assert.match(allReportText, /Expenses/i);
    });
  });
});
