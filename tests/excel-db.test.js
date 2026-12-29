'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ExcelJS = require('exceljs');
const { bootApp, addDays } = require('./helpers');
const { createApp } = require('../server');
const { readMasterWorkbook, writeMasterWorkbook } = require('../src/excel-db');

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecl-xlsx-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function excelDate(iso) {
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function isoFromCell(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

async function addRecord(workbook, sheetName, rowNumber, values) {
  const ws = workbook.getWorksheet(sheetName);
  for (const [col, value] of Object.entries(values)) {
    ws.getCell(rowNumber, Number(col)).value = value;
  }
  return ws;
}

describe('Excel workbook as the database', () => {
  test('first start creates ECL-Database.xlsx with six sheets and empty placeholders; reading it back yields no warnings', async (t) => {
    const dir = makeTempDir(t);
    const file = path.join(dir, 'ECL-Database.xlsx');

    const app = await bootApp({ dataFile: file });
    try {
      assert.equal(fs.existsSync(file), true);
      assert.ok(fs.statSync(file).size > 5000);
      assert.equal(app.dataFile, file);
      const meta = (await app.api.get('/api/meta')).data;
      assert.deepEqual(meta.storage, { mode: 'excel', workbook_file: 'ECL-Database.xlsx' });
    } finally {
      await app.close();
    }

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(file);
    assert.deepEqual(workbook.worksheets.map((ws) => ws.name), [
      'Overview',
      'Monthly Report',
      'Loans',
      'Payments',
      'Expenses',
      'Payment Schedule',
    ]);
    assert.equal(workbook.getWorksheet('Loans').getCell('A5').value, 'Loan ID');
    assert.equal(workbook.getWorksheet('Loans').getCell('J5').value, 'Payment Frequency');
    assert.equal(workbook.getWorksheet('Loans').getCell('T5').value, 'Date Recorded');
    assert.match(workbook.getWorksheet('Loans').getCell('A6').value, /^No loans recorded yet/);
    const scheduleWs = workbook.getWorksheet('Payment Schedule');
    assert.equal(scheduleWs.getCell('A6').value, 'Loan ID');
    assert.equal(scheduleWs.getCell('C6').value, 'Frequency');
    assert.equal(scheduleWs.getCell('J6').value, 'Final Due Date');
    assert.match(scheduleWs.getCell('A7').value, /^No installment schedules yet/);
    assert.equal(workbook.getWorksheet('Payments').getCell('A5').value, 'Payment ID');
    assert.equal(workbook.getWorksheet('Payments').getCell('A6').value, 'No payments recorded yet.');
    assert.equal(workbook.getWorksheet('Expenses').getCell('A5').value, 'Expense ID');
    assert.equal(workbook.getWorksheet('Expenses').getCell('A6').value, 'No expenses recorded yet.');

    const loaded = await readMasterWorkbook(file);
    assert.deepEqual(loaded, { loans: [], payments: [], expenses: [], warnings: [] });

    // Reopening the prepared empty workbook is also quiet and starts empty.
    const reopened = await bootApp({ dataFile: file });
    try {
      const loans = await reopened.api.get('/api/loans');
      assert.deepEqual(loans.data.counts, { all: 0, active: 0, overdue: 0, paid: 0 });
    } finally {
      await reopened.close();
    }
  });

  test('loans, payments and expenses are written straight into the workbook and restored after a restart', async (t) => {
    const dir = makeTempDir(t);
    const file = path.join(dir, 'ECL-Database.xlsx');
    const backupsDir = path.join(dir, 'backups');

    const first = await bootApp({ dataFile: file });
    let today;
    let loanDate;
    let dueDate;
    let loan;
    try {
      today = (await first.api.get('/api/meta')).data.today;
      loanDate = addDays(today, -10);
      dueDate = addDays(today, 18);
      const created = await first.api.post('/api/loans', {
        borrower_name: 'Maria Santos',
        loan_date: loanDate,
        due_date: dueDate,
        principal: 10000,
        term_weeks: 4,
        loan_expense: 250,
        notes: 'First loan',
      });
      assert.equal(created.status, 201);
      loan = created.data;

      const paid = await first.api.post(`/api/loans/${loan.id}/payments`, {
        payment_date: today,
        amount: 1000,
        note: 'Partial payment',
      });
      assert.equal(paid.status, 201);
      assert.equal(paid.data.outstanding, 15000);

      const expense = await first.api.post('/api/expenses', {
        expense_date: today,
        category: 'Rent',
        description: 'Shop rent',
        amount: 3000,
      });
      assert.equal(expense.status, 201);
    } finally {
      await first.close();
    }

    // The workbook on disk holds the inputs immediately, before any restart.
    let workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(file);
    const loansSheet = workbook.getWorksheet('Loans');
    assert.equal(loansSheet.getCell('A6').value, 'LN-0001');
    assert.equal(loansSheet.getCell('B6').value, 'Maria Santos');
    assert.equal(isoFromCell(loansSheet.getCell('C6').value), loanDate);
    assert.equal(isoFromCell(loansSheet.getCell('D6').value), dueDate);
    assert.equal(loansSheet.getCell('E6').value, 10000);
    assert.equal(loansSheet.getCell('F6').value, 15);
    assert.equal(loansSheet.getCell('G6').value, 6000);
    assert.equal(loansSheet.getCell('H6').value, 16000);
    assert.equal(loansSheet.getCell('I6').value, 4);
    assert.equal(loansSheet.getCell('J6').value, 'Weekly');
    assert.equal(loansSheet.getCell('K6').value, 4000);
    assert.equal(loansSheet.getCell('L6').value, 100);
    assert.equal(loansSheet.getCell('M6').value, 1000);
    assert.equal(loansSheet.getCell('N6').value, 0);
    assert.equal(loansSheet.getCell('O6').value, 15000);
    assert.equal(loansSheet.getCell('P6').value, 250);
    assert.equal(loansSheet.getCell('Q6').value, 'Active');
    assert.equal(loansSheet.getCell('S6').value, 'First loan');
    assert.ok(loansSheet.getCell('T6').value, 'date recorded is written');
    assert.equal(loansSheet.getCell('A7').value, 'TOTALS');

    const paymentsSheet = workbook.getWorksheet('Payments');
    assert.equal(paymentsSheet.getCell('A6').value, 'PM-0001');
    assert.equal(isoFromCell(paymentsSheet.getCell('B6').value), today);
    assert.equal(paymentsSheet.getCell('C6').value, 'LN-0001');
    assert.equal(paymentsSheet.getCell('E6').value, 1000);
    assert.equal(paymentsSheet.getCell('H6').value, 'Partial payment');

    const expensesSheet = workbook.getWorksheet('Expenses');
    assert.equal(expensesSheet.getCell('A6').value, 'EX-0001');
    assert.equal(expensesSheet.getCell('C6').value, 'Rent');
    assert.equal(expensesSheet.getCell('D6').value, 'Shop rent');
    assert.equal(expensesSheet.getCell('F6').value, '—');
    assert.equal(expensesSheet.getCell('H6').value, 3000);
    assert.equal(expensesSheet.getCell('A7').value, 'AUTO-LN-0001');
    assert.equal(expensesSheet.getCell('E7').value, 'Loan-related');
    assert.equal(expensesSheet.getCell('H7').value, 250);
    assert.equal(expensesSheet.getCell('A8').value, 'TOTAL EXPENSES');
    assert.equal(expensesSheet.getCell('H8').value, 3250);
    assert.ok(fs.existsSync(backupsDir), 'previous versions are kept in data/backups');
    assert.ok(fs.readdirSync(backupsDir).length >= 1);

    // Restarting reads the workbook back into a brand-new in-memory ledger.
    const second = await bootApp({ dataFile: file });
    try {
      const loans = (await second.api.get('/api/loans')).data;
      assert.deepEqual(loans.counts, { all: 1, active: 1, overdue: 0, paid: 0 });
      const detail = (await second.api.get(`/api/loans/${loan.id}`)).data;
      assert.equal(detail.borrower_name, 'Maria Santos');
      assert.equal(detail.loan_date, loanDate);
      assert.equal(detail.due_date, dueDate);
      assert.equal(detail.principal, 10000);
      assert.equal(detail.interest_rate, 15);
      assert.equal(detail.term_weeks, 4);
      assert.equal(detail.payment_frequency, 'weekly');
      assert.equal(detail.weekly_interest, 1500);
      assert.equal(detail.interest_amount, 6000);
      assert.equal(detail.total_receivable, 16000);
      assert.equal(detail.installment_count, 4);
      assert.equal(detail.installment_amount, 4000);
      assert.equal(detail.schedule.length, 4);
      assert.equal(detail.schedule[0].status, 'partial');
      assert.equal(detail.schedule[0].covered_amount, 1000);
      assert.equal(detail.schedule_summary.remaining_amount, 15000);
      assert.equal(detail.loan_expense, 250);
      assert.equal(detail.notes, 'First loan');
      assert.equal(detail.outstanding, 15000);
      assert.equal(detail.payments.length, 1);
      assert.equal(detail.payments[0].id, 1);
      assert.equal(detail.payments[0].payment_date, today);
      assert.equal(detail.payments[0].amount, 1000);
      assert.equal(detail.payments[0].note, 'Partial payment');

      const payments = (await second.api.get('/api/payments')).data;
      assert.equal(payments.count, 1);
      assert.equal(payments.total, 1000);

      const expenses = (await second.api.get(`/api/expenses?month=${today.slice(0, 7)}`)).data;
      assert.equal(expenses.expenses.length, 2);
      assert.equal(expenses.summary.total, 3250);
      assert.equal(expenses.summary.manual, 3000);
      assert.equal(expenses.summary.loan_related, 250);

      // New records continue the numbering after the imported ones.
      const nextLoan = await second.api.post('/api/loans', {
        borrower_name: 'Jose Reyes',
        loan_date: addDays(today, -47),
        due_date: addDays(today, -12),
        principal: 5000,
        term_weeks: 5,
      });
      assert.equal(nextLoan.status, 201);
      assert.equal(nextLoan.data.id, 2);
      assert.equal(nextLoan.data.status, 'overdue');
      assert.equal(nextLoan.data.penalty_outstanding, 1200);
      const nextPayment = await second.api.post(`/api/loans/${nextLoan.data.id}/payments`, {
        payment_date: today,
        amount: 1000,
      });
      assert.equal(nextPayment.status, 201);
      assert.equal(nextPayment.data.payments[0].id, 2);
      assert.equal(nextPayment.data.outstanding, 8950);
      assert.equal(nextPayment.data.penalty_outstanding, 200);
    } finally {
      await second.close();
    }

    workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(file);
    const rows = workbook.getWorksheet('Loans');
    assert.equal(rows.getCell('A6').value, 'LN-0001');
    assert.equal(rows.getCell('A7').value, 'LN-0002');
    assert.equal(rows.getCell('B7').value, 'Jose Reyes');
    assert.equal(rows.getCell('J7').value, 'Weekly');
    assert.equal(rows.getCell('Q7').value, 'Overdue');
    assert.equal(rows.getCell('A8').value, 'TOTALS');
    const payRows = workbook.getWorksheet('Payments');
    assert.deepEqual([payRows.getCell('A6').value, payRows.getCell('A7').value].sort(), ['PM-0001', 'PM-0002']);
    for (const row of [6, 7]) {
      if (payRows.getCell('A' + row).value === 'PM-0002') {
        assert.equal(payRows.getCell('C' + row).value, 'LN-0002');
      }
    }
    assert.equal(payRows.getCell('A8').value, 'TOTAL');
  });

  test('updates and deletes rewrite the workbook and survive another restart', async (t) => {
    const dir = makeTempDir(t);
    const file = path.join(dir, 'ECL-Database.xlsx');

    const first = await bootApp({ dataFile: file });
    let today;
    let loan;
    let payment;
    let expense;
    try {
      today = (await first.api.get('/api/meta')).data.today;
      loan = (
        await first.api.post('/api/loans', {
          borrower_name: 'Maria Santos',
          loan_date: addDays(today, -10),
          due_date: addDays(today, 18),
          principal: 10000,
          term_weeks: 4,
        })
      ).data;
      payment = (
        await first.api.post(`/api/loans/${loan.id}/payments`, {
          payment_date: addDays(today, -2),
          amount: 1000,
          note: 'Initial',
        })
      ).data.payments[0];
      expense = (
        await first.api.post('/api/expenses', {
          expense_date: today,
          category: 'Utilities',
          description: 'Power bill',
          amount: 1250.5,
        })
      ).data;

      const updatedLoan = await first.api.put(`/api/loans/${loan.id}`, {
        borrower_name: 'Maria S. Santos',
        loan_date: addDays(today, -10),
        due_date: addDays(today, 18),
        principal: 12000,
        term_weeks: 4,
        loan_expense: 300,
        notes: 'Reloan updated',
      });
      assert.equal(updatedLoan.status, 200);
      const updatedPayment = await first.api.put(`/api/payments/${payment.id}`, {
        payment_date: addDays(today, -1),
        amount: 1500,
        note: 'Adjusted payment',
      });
      assert.equal(updatedPayment.status, 200);
      const updatedExpense = await first.api.put(`/api/expenses/${expense.id}`, {
        expense_date: today,
        category: 'Utilities',
        description: 'Power and water',
        amount: 1400,
      });
      assert.equal(updatedExpense.status, 200);

      // A temporary expense and a temporary second loan are created and deleted.
      const tempExpense = (
        await first.api.post('/api/expenses', {
          expense_date: today,
          category: 'Supplies',
          description: 'Temporary',
          amount: 50,
        })
      ).data;
      assert.equal((await first.api.del(`/api/expenses/${tempExpense.id}`)).status, 200);

      const tempLoan = (
        await first.api.post('/api/loans', {
          borrower_name: 'Temporary Borrower',
          loan_date: today,
          due_date: addDays(today, 28),
          principal: 1000,
        })
      ).data;
      assert.equal((await first.api.del(`/api/loans/${tempLoan.id}`)).status, 200);
    } finally {
      await first.close();
    }

    const reopened = await bootApp({ dataFile: file });
    try {
      const loans = (await reopened.api.get('/api/loans')).data;
      assert.equal(loans.counts.all, 1);
      const detail = (await reopened.api.get(`/api/loans/${loan.id}`)).data;
      assert.equal(detail.borrower_name, 'Maria S. Santos');
      assert.equal(detail.principal, 12000);
      assert.equal(detail.weekly_interest, 1800);
      assert.equal(detail.interest_amount, 7200);
      assert.equal(detail.total_receivable, 19200);
      assert.equal(detail.outstanding, 17700);
      assert.equal(detail.loan_expense, 300);
      assert.equal(detail.notes, 'Reloan updated');
      assert.equal(detail.payments.length, 1);
      assert.equal(detail.payments[0].amount, 1500);
      assert.equal(detail.payments[0].payment_date, addDays(today, -1));
      assert.equal(detail.payments[0].note, 'Adjusted payment');

      const expenses = (await reopened.api.get('/api/expenses?month=all')).data;
      assert.equal(expenses.expenses.length, 2);
      const manual = expenses.expenses.find((e) => e.source === 'manual');
      const linked = expenses.expenses.find((e) => e.source === 'loan');
      assert.equal(manual.description, 'Power and water');
      assert.equal(manual.amount, 1400);
      assert.equal(linked.loan_id, loan.id);
      assert.equal(linked.amount, 300);

      // The deleted records must not have leaked back in through the workbook.
      const payments = (await reopened.api.get('/api/payments')).data;
      assert.equal(payments.count, 1);
      assert.equal(payments.total, 1500);
    } finally {
      await reopened.close();
    }

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(file);
    assert.equal(workbook.getWorksheet('Loans').getCell('A7').value, 'TOTALS');
    assert.equal(workbook.getWorksheet('Loans').getCell('B6').value, 'Maria S. Santos');
    const paymentSheet = workbook.getWorksheet('Payments');
    assert.equal(paymentSheet.getCell('A7').value, 'TOTAL');
    assert.equal(paymentSheet.getCell('E6').value, 1500);
    const expenseSheet = workbook.getWorksheet('Expenses');
    // Manual row, linked row, then TOTAL EXPENSES — the temporary expense is gone.
    assert.equal(expenseSheet.getCell('A8').value, 'TOTAL EXPENSES');
    assert.equal(expenseSheet.getCell('H8').value, 1700);
  });

  test('manual edits in Excel while ECL is stopped are picked up on the next start', async (t) => {
    const dir = makeTempDir(t);
    const file = path.join(dir, 'ECL-Database.xlsx');

    const first = await bootApp({ dataFile: file });
    let today;
    try {
      today = (await first.api.get('/api/meta')).data.today;
      const loan = (
        await first.api.post('/api/loans', {
          borrower_name: 'Maria Santos',
          loan_date: addDays(today, -10),
          due_date: addDays(today, 18),
          principal: 10000,
          term_weeks: 4,
        })
      ).data;
      await first.api.post(`/api/loans/${loan.id}/payments`, {
        payment_date: addDays(today, -4),
        amount: 1000,
        note: 'Cash',
      });
      await first.api.post('/api/expenses', {
        expense_date: today,
        category: 'Rent',
        description: 'Shop rent',
        amount: 3000,
      });
    } finally {
      await first.close();
    }

    // Simulate the user editing the workbook by hand while ECL is not running.
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(file);

    // 1) Edit an existing loan: new name, principal, rate, notes.
    const loansSheet = workbook.getWorksheet('Loans');
    loansSheet.getCell('B6').value = 'Maria Santos-Dela Cruz';
    loansSheet.getCell('E6').value = 12000;
    loansSheet.getCell('F6').value = 20;
    loansSheet.getCell('S6').value = 'Edited in Excel';

    // 2) Append a brand-new loan with no Loan ID and blank Rate/Term/Frequency
    //    (the previous TOTALS row sits at row 7, so the new row lands at row 8).
    const newLoanRow = loansSheet.rowCount + 1;
    await addRecord(workbook, 'Loans', newLoanRow, {
      2: 'Pedro Penduko',
      3: excelDate(addDays(today, -3)),
      4: excelDate(addDays(today, 25)),
      5: 6000,
      16: 50,
      19: 'Walk-in borrower',
    });

    // 3) Append a payment for the new loan without a Payment ID.
    const paymentsSheet = workbook.getWorksheet('Payments');
    const newPaymentRow = paymentsSheet.rowCount + 1;
    await addRecord(workbook, 'Payments', newPaymentRow, {
      2: excelDate(addDays(today, -1)),
      3: 'LN-0002',
      5: 1500,
      8: 'Manual payment entry',
    });
    // 4) Rows with problems must be skipped with warnings, never crash or be imported.
    await addRecord(workbook, 'Payments', newPaymentRow + 1, {
      2: excelDate(today),
      3: 'LN-0999',
      5: 100,
    });
    await addRecord(workbook, 'Payments', newPaymentRow + 2, {
      2: excelDate(today),
      3: 'LN-0002',
      5: -50,
    });

    // 5) Append a manual operating expense with no Expense ID, plus an invalid row.
    const expensesSheet = workbook.getWorksheet('Expenses');
    const newExpenseRow = expensesSheet.rowCount + 1;
    await addRecord(workbook, 'Expenses', newExpenseRow, {
      2: excelDate(addDays(today, -2)),
      3: 'Transportation',
      4: 'Manual entry in Excel',
      5: 'Operating',
      8: 120.5,
    });
    await addRecord(workbook, 'Expenses', newExpenseRow + 1, {
      2: excelDate(today),
      3: 'Supplies',
      4: 'Negative amount row',
      8: -10,
    });

    await workbook.xlsx.writeFile(file);

    const loaded = await readMasterWorkbook(file);
    assert.equal(loaded.loans.length, 2);
    assert.equal(loaded.payments.length, 2);
    assert.equal(loaded.expenses.length, 2);
    const warningText = loaded.warnings.join('\n');
    assert.match(warningText, /Loans row 8: had no Loan ID, so LN-0002 was assigned\./);
    assert.match(warningText, /Payments row 8: had no Payment ID, so PM-0002 was assigned\./);
    assert.match(warningText, /Payments row 9: skipped \(loan LN-0999 does not exist in the Loans sheet\)\./);
    assert.match(warningText, /Payments row 10: skipped \(amount must be greater than zero\)\./);
    assert.match(warningText, /Expenses row 8: had no Expense ID, so EX-0002 was assigned\./);
    assert.match(warningText, /Expenses row 9: skipped \(amount must be greater than zero\)\./);
    assert.equal(loaded.loans[1].interest_rate, 15);
    assert.equal(loaded.loans[1].term_weeks, 4);
    assert.equal(loaded.loans[1].payment_frequency, 'weekly');
    assert.equal(loaded.loans[1].penalty_per_day, 100);
    assert.equal(loaded.loans[1].loan_expense, 50);
    assert.equal(loaded.loans[1].created_at <= new Date().toISOString(), true);

    const app = await bootApp({ dataFile: file });
    try {
      const loans = (await app.api.get('/api/loans')).data;
      assert.deepEqual(loans.counts, { all: 2, active: 2, overdue: 0, paid: 0 });

      const maria = (await app.api.get('/api/loans/1')).data;
      assert.equal(maria.borrower_name, 'Maria Santos-Dela Cruz');
      assert.equal(maria.principal, 12000);
      assert.equal(maria.interest_rate, 20);
      assert.equal(maria.weekly_interest, 2400);
      assert.equal(maria.interest_amount, 9600);
      assert.equal(maria.total_receivable, 21600);
      assert.equal(maria.outstanding, 20600);
      assert.equal(maria.notes, 'Edited in Excel');
      assert.equal(maria.payments.length, 1);
      assert.equal(maria.payments[0].amount, 1000);

      const pedro = (await app.api.get('/api/loans/2')).data;
      assert.equal(pedro.borrower_name, 'Pedro Penduko');
      assert.equal(pedro.principal, 6000);
      assert.equal(pedro.interest_rate, 15);
      assert.equal(pedro.weekly_interest, 900);
      assert.equal(pedro.interest_amount, 3600);
      assert.equal(pedro.total_receivable, 9600);
      assert.equal(pedro.term_weeks, 4);
      assert.equal(pedro.payment_frequency, 'weekly');
      assert.equal(pedro.loan_expense, 50);
      assert.equal(pedro.notes, 'Walk-in borrower');
      assert.equal(pedro.payments.length, 1);
      assert.equal(pedro.payments[0].amount, 1500);
      assert.equal(pedro.payments[0].payment_date, addDays(today, -1));
      assert.equal(pedro.payments[0].note, 'Manual payment entry');
      assert.equal(pedro.outstanding, 8100);

      const expenses = (await app.api.get('/api/expenses?month=all')).data;
      assert.equal(expenses.expenses.length, 3);
      const manualDescriptions = expenses.expenses.filter((e) => e.source === 'manual').map((e) => e.description).sort();
      assert.deepEqual(manualDescriptions, ['Manual entry in Excel', 'Shop rent']);
      const manualEntry = expenses.expenses.find((e) => e.description === 'Manual entry in Excel');
      assert.equal(manualEntry.category, 'Transportation');
      assert.equal(manualEntry.amount, 120.5);
      assert.equal(manualEntry.expense_date, addDays(today, -2));
      const linked = expenses.expenses.find((e) => e.source === 'loan');
      assert.equal(linked.loan_id, 2);
      assert.equal(linked.amount, 50);

      // Records created after the import continue the numbering (no collisions).
      const another = await app.api.post('/api/loans', {
        borrower_name: 'Ana Cruz',
        loan_date: today,
        due_date: addDays(today, 28),
        principal: 2000,
      });
      assert.equal(another.status, 201);
      assert.equal(another.data.id, 3);
    } finally {
      await app.close();
    }

    // The invalid manual rows are cleaned out after the next save, while the
    // valid manual rows are rewritten in canonical form.
    const after = new ExcelJS.Workbook();
    await after.xlsx.readFile(file);
    const payRows = after.getWorksheet('Payments');
    assert.deepEqual([payRows.getCell('A6').value, payRows.getCell('A7').value].sort(), ['PM-0001', 'PM-0002']);
    assert.equal(payRows.getCell('A8').value, 'TOTAL');
    const expRows = after.getWorksheet('Expenses');
    const ids = [];
    for (let row = 6; row <= expRows.rowCount; row += 1) {
      ids.push(expRows.getCell(row, 1).value);
    }
    assert.deepEqual(ids, ['EX-0001', 'EX-0002', 'AUTO-LN-0002', 'TOTAL EXPENSES']);
  });

  test('writes are serialized, and a workbook that cannot be saved returns 409 and rolls the change back', async (t) => {
    const dir = makeTempDir(t);
    const file = path.join(dir, 'ECL-Database.xlsx');

    const app = await bootApp({ dataFile: file });
    try {
      const today = (await app.api.get('/api/meta')).data.today;

      // Concurrent writes are queued: every loan is stored and gets a unique ID.
      const results = await Promise.all(
        ['Ana Cruz', 'Jose Reyes', 'Maria Santos'].map((name) =>
          app.api.post('/api/loans', {
            borrower_name: name,
            loan_date: addDays(today, -2),
            due_date: addDays(today, 26),
            principal: 5000,
          }),
        ),
      );
      assert.deepEqual(results.map((r) => r.status), [201, 201, 201]);
      assert.deepEqual(results.map((r) => r.data.id).sort(), [1, 2, 3]);

      let loans = (await app.api.get('/api/loans')).data;
      assert.equal(loans.counts.all, 3);

      // Simulate the workbook being locked by another program: the target path
      // becomes a non-empty folder so Windows refuses to replace it.
      fs.rmSync(file);
      fs.mkdirSync(file);
      fs.writeFileSync(path.join(file, 'locked.txt'), 'lock');

      const blocked = await app.api.post('/api/loans', {
        borrower_name: 'Blocked Borrower',
        loan_date: today,
        due_date: addDays(today, 28),
        principal: 1000,
      });
      assert.equal(blocked.status, 409);
      assert.match(blocked.data.error, /open in another program or is read-only/);
      assert.match(blocked.data.error, /was not saved/);

      // The in-memory ledger was rolled back and agrees with what is on disk.
      loans = (await app.api.get('/api/loans')).data;
      assert.equal(loans.counts.all, 3);
      assert.equal(loans.loans.some((l) => l.borrower_name === 'Blocked Borrower'), false);

      // Once the lock is gone, the next write succeeds and recreates the workbook.
      fs.rmSync(file, { recursive: true, force: true });
      const retried = await app.api.post('/api/loans', {
        borrower_name: 'Unblocked Borrower',
        loan_date: today,
        due_date: addDays(today, 28),
        principal: 1000,
      });
      assert.equal(retried.status, 201);
      assert.equal(fs.existsSync(file), true);
      assert.equal(fs.statSync(file).isFile(), true);
    } finally {
      await app.close();
    }

    const reopened = await bootApp({ dataFile: file });
    try {
      const loans = (await reopened.api.get('/api/loans')).data;
      assert.equal(loans.counts.all, 4);
      assert.deepEqual(
        loans.loans.map((l) => l.borrower_name).sort(),
        ['Ana Cruz', 'Jose Reyes', 'Maria Santos', 'Unblocked Borrower'],
      );
    } finally {
      await reopened.close();
    }
  });

  test('imports payment frequency, exports monthly schedules, and falls back to weekly for legacy or invalid cells', async (t) => {
    const dir = makeTempDir(t);
    const file = path.join(dir, 'ECL-Database.xlsx');

    const app = await bootApp({ dataFile: file });
    let today;
    try {
      today = (await app.api.get('/api/meta')).data.today;
      const monthly = await app.api.post('/api/loans', {
        borrower_name: 'Ana Cruz',
        loan_date: today,
        due_date: addDays(today, 56),
        principal: 10000,
        term_weeks: 8,
        payment_frequency: 'monthly',
      });
      assert.equal(monthly.status, 201);
      const weekly = await app.api.post('/api/loans', {
        borrower_name: 'Ben Torres',
        loan_date: addDays(today, -1),
        due_date: addDays(today, 27),
        principal: 5000,
        term_weeks: 4,
      });
      assert.equal(weekly.status, 201);
    } finally {
      await app.close();
    }

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(file);
    const loansSheet = workbook.getWorksheet('Loans');
    assert.equal(loansSheet.getCell('J5').value, 'Payment Frequency');
    assert.equal(loansSheet.getCell('A6').value, 'LN-0001');
    assert.equal(loansSheet.getCell('J6').value, 'Monthly');
    assert.equal(loansSheet.getCell('G6').value, 12000);
    assert.equal(loansSheet.getCell('H6').value, 22000);
    assert.equal(loansSheet.getCell('K6').value, 11000);
    assert.equal(loansSheet.getCell('A7').value, 'LN-0002');
    assert.equal(loansSheet.getCell('J7').value, 'Weekly');

    // Monthly loan exported 2 calendar-month installments; weekly loan exported 4 weekly rows.
    const scheduleSheet = workbook.getWorksheet('Payment Schedule');
    assert.equal(scheduleSheet.getCell('A7').value, 'LN-0001');
    assert.equal(scheduleSheet.getCell('C7').value, 'Monthly');
    assert.equal(scheduleSheet.getCell('D7').value, 1);
    assert.equal(scheduleSheet.getCell('F7').value, 11000);
    assert.equal(scheduleSheet.getCell('D8').value, 2);
    assert.equal(isoFromCell(scheduleSheet.getCell('E8').value) !== null, true);
    assert.equal(scheduleSheet.getCell('A9').value, 'LN-0002');
    assert.equal(scheduleSheet.getCell('C9').value, 'Weekly');
    assert.equal(scheduleSheet.getCell('D12').value, 4);
    assert.equal(scheduleSheet.getCell('A13').value, 'TOTAL');

    // An unrecognized frequency is skipped with a warning and falls back to weekly.
    loansSheet.getCell('J7').value = 'Biweekly';
    await workbook.xlsx.writeFile(file);
    const invalid = await readMasterWorkbook(file);
    assert.equal(invalid.loans[0].payment_frequency, 'monthly');
    assert.equal(invalid.loans[1].payment_frequency, 'weekly');
    assert.ok(
      invalid.warnings.some((line) =>
        /Loans row 7: payment frequency "Biweekly" was not weekly or monthly, so the default weekly was used\./.test(line),
      ),
    );

    // An older workbook without the Payment Frequency header column imports every loan as weekly.
    const legacyBook = new ExcelJS.Workbook();
    await legacyBook.xlsx.readFile(file);
    legacyBook.getWorksheet('Loans').getCell('J5').value = null;
    await legacyBook.xlsx.writeFile(file);
    const legacy = await readMasterWorkbook(file);
    assert.equal(legacy.warnings.length, 0);
    assert.deepEqual(legacy.loans.map((loan) => loan.payment_frequency), ['weekly', 'weekly']);
  });

  test('corrupt or non-ECL workbooks are rejected with a clear message', async (t) => {
    const dir = makeTempDir(t);

    const plainFile = path.join(dir, 'Plain.xlsx');
    const plain = new ExcelJS.Workbook();
    plain.addWorksheet('Sheet1').getCell('A1').value = 'hello';
    await plain.xlsx.writeFile(plainFile);
    await assert.rejects(
      () => readMasterWorkbook(plainFile),
      /not an ECL database workbook because it has no Loans, Payments, Expenses sheet/,
    );
    await assert.rejects(() => createApp({ dataFile: plainFile }), /not an ECL database workbook/);

    const corruptFile = path.join(dir, 'Corrupt.xlsx');
    fs.writeFileSync(corruptFile, 'this is not an Excel file');
    await assert.rejects(() => readMasterWorkbook(corruptFile), /could not be opened/);
    await assert.rejects(() => createApp({ dataFile: corruptFile }), /could not be opened/);

    // A workbook missing required columns is also rejected instead of guessing.
    const partialFile = path.join(dir, 'Partial.xlsx');
    const partial = new ExcelJS.Workbook();
    for (const name of ['Loans', 'Payments', 'Expenses']) {
      const ws = partial.addWorksheet(name);
      ws.getCell('A5').value = 'Something else';
    }
    await partial.xlsx.writeFile(partialFile);
    await assert.rejects(
      () => readMasterWorkbook(partialFile),
      /missing its "(Loan ID|Payment ID|Expense ID)" header row/,
    );
  });

  test('writeMasterWorkbook keeps only the requested number of backup copies', async (t) => {
    const dir = makeTempDir(t);
    const file = path.join(dir, 'ECL-Database.xlsx');
    const app = await bootApp({ dataFile: null });
    try {
      const bundle = app.store.getExportBundle('2026-12');
      await writeMasterWorkbook(file, bundle, { backup: false });
      for (let i = 0; i < 5; i += 1) {
        await writeMasterWorkbook(file, bundle, { backup: true, keepBackups: 3 });
        // Ensure a distinct timestamp-based backup name for each write.
        await new Promise((resolve) => setTimeout(resolve, 8));
      }
      const backups = fs
        .readdirSync(path.join(dir, 'backups'))
        .filter((name) => name.startsWith('ECL-Database-') && name.endsWith('.xlsx'));
      assert.equal(backups.length, 3);
    } finally {
      await app.close();
    }
  });
});
