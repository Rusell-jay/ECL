'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { withApp, addDays } = require('./helpers');

describe('meta and empty state', () => {
  test('GET /api/meta exposes defaults, categories and storage mode', async () => {
    await withApp(async ({ api }) => {
      const { status, data } = await api.get('/api/meta');
      assert.equal(status, 200);
      assert.equal(data.default_interest_rate, 15);
      assert.equal(data.default_payment_frequency, 'weekly');
      assert.deepEqual(data.payment_frequencies, ['weekly', 'monthly']);
      assert.equal(data.penalty_per_day, 100);
      assert.equal(data.expense_categories.length >= 8, true);
      assert.match(data.today, /^\d{4}-\d{2}-\d{2}$/);
      assert.equal(data.current_month, data.today.slice(0, 7));
      assert.deepEqual(data.storage, { mode: 'memory', workbook_file: null });
    });
  });

  test('all list, dashboard, report and export endpoints work on an empty ledger', async () => {
    await withApp(async ({ api }) => {
      const loans = await api.get('/api/loans');
      assert.equal(loans.status, 200);
      assert.deepEqual(loans.data.counts, { all: 0, active: 0, overdue: 0, paid: 0 });
      assert.deepEqual(loans.data.loans, []);

      const payments = await api.get('/api/payments');
      assert.deepEqual({ count: payments.data.count, total: payments.data.total, payments: payments.data.payments }, { count: 0, total: 0, payments: [] });

      const expenses = await api.get('/api/expenses');
      assert.equal(expenses.data.expenses.length, 0);
      assert.equal(expenses.data.summary.total, 0);
      assert.equal(expenses.data.summary.all_time_total, 0);

      const dashboard = await api.get('/api/dashboard');
      assert.equal(dashboard.status, 200);
      assert.equal(dashboard.data.summary.total_loans, 0);
      assert.equal(dashboard.data.summary.outstanding, 0);
      assert.equal(dashboard.data.summary.total_capital, 0);
      assert.equal(dashboard.data.summary.money_lent, 0);
      assert.equal(dashboard.data.summary.total_interest_earned, 0);
      assert.equal(dashboard.data.summary.expenses_all_time, 0);
      assert.equal(dashboard.data.summary.remaining_money, 0);
      assert.equal(dashboard.data.summary.remaining_this_month, 0);
      assert.equal(dashboard.data.summary.interest_earned_this_month, 0);
      assert.equal(dashboard.data.trend.length, 6);
      assert.equal(dashboard.data.trend[5].interest_earned, 0);

      const report = await api.get('/api/reports/monthly');
      assert.equal(report.status, 200);
      assert.equal(report.data.month, report.data.period_start.slice(0, 7));
      assert.equal(report.data.loans_released.count, 0);
      assert.equal(report.data.collections.total, 0);
      assert.equal(report.data.expenses.total, 0);
      assert.equal(report.data.net_cash_flow, 0);
      assert.equal(report.data.interest_trend.length, 6);
      assert.equal(report.data.interest_trend[5].interest_earned, 0);

      const months = await api.get('/api/months');
      assert.equal(months.data.months[0].month, months.data.current_month);

      const exported = await api.get(`/api/export?month=${report.data.month}`);
      assert.equal(exported.status, 200);
      assert.ok(exported.buffer.length > 5000);
    });
  });
});

describe('loans', () => {
  test('creating a loan applies the 15% default interest, computes totals and appears in lists/counts', async () => {
    await withApp(async ({ api }) => {
      const { data: meta } = await api.get('/api/meta');
      const today = meta.today;
      const loanDate = addDays(today, -10);
      const dueDate = addDays(loanDate, 28);

      const created = await api.post('/api/loans', {
        borrower_name: '  Maria   Santos ',
        loan_date: loanDate,
        due_date: dueDate,
        principal: '10,000',
        term_weeks: 4,
        loan_expense: 250,
        notes: '  First loan  ',
      });
      assert.equal(created.status, 201);
      const loan = created.data;
      assert.equal(loan.id, 1);
      assert.equal(loan.borrower_name, 'Maria Santos');
      assert.equal(loan.principal, 10000);
      assert.equal(loan.interest_rate, 15);
      assert.equal(loan.payment_frequency, 'weekly');
      assert.equal(loan.weekly_interest, 1500);
      assert.equal(loan.interest_amount, 6000);
      assert.equal(loan.total_receivable, 16000);
      assert.equal(loan.weekly_installment, 4000);
      assert.equal(loan.installment_count, 4);
      assert.equal(loan.installment_amount, 4000);
      assert.equal(loan.penalty_per_day, 100);
      assert.equal(loan.status, 'active');
      assert.equal(loan.outstanding, 16000);
      assert.equal(loan.base_outstanding, 16000);
      assert.equal(loan.penalty_outstanding, 0);
      assert.equal(loan.loan_expense, 250);
      assert.equal(loan.notes, 'First loan');
      assert.equal(loan.paid_total, 0);
      assert.deepEqual(loan.payments, []);
      assert.equal(loan.schedule.length, 4);
      assert.equal(loan.schedule[3].due_date, dueDate);
      assert.equal(loan.schedule[0].status, 'pending');
      assert.equal(loan.schedule[0].remaining_amount, 4000);
      assert.deepEqual(loan.schedule_summary, {
        total_installments: 4,
        paid_count: 0,
        partial_count: 0,
        pending_count: 4,
        paid_amount: 0,
        remaining_amount: 16000,
        next_installment: loan.schedule[0],
      });

      // A monthly schedule groups every 4 weeks into one calendar-month installment.
      const monthly = await api.post('/api/loans', {
        borrower_name: 'Ana Cruz',
        loan_date: today,
        due_date: addDays(today, 56),
        principal: 10000,
        term_weeks: 8,
        payment_frequency: 'monthly',
      });
      assert.equal(monthly.status, 201);
      assert.equal(monthly.data.payment_frequency, 'monthly');
      assert.equal(monthly.data.interest_amount, 12000);
      assert.equal(monthly.data.total_receivable, 22000);
      assert.equal(monthly.data.installment_count, 2);
      assert.equal(monthly.data.installment_amount, 11000);
      assert.equal(monthly.data.schedule.length, 2);
      assert.deepEqual(monthly.data.schedule.map((row) => row.amount), [11000, 11000]);
      assert.equal(monthly.data.schedule[1].due_date, addDays(today, 56));

      // Omitted rate and term fall back to 15% and 4 weeks.
      const minimal = await api.post('/api/loans', {
        borrower_name: 'Jose Reyes',
        loan_date: today,
        due_date: addDays(today, 28),
        principal: 5000,
      });
      assert.equal(minimal.status, 201);
      assert.equal(minimal.data.interest_rate, 15);
      assert.equal(minimal.data.term_weeks, 4);
      assert.equal(minimal.data.payment_frequency, 'weekly');
      assert.equal(minimal.data.weekly_interest, 750);
      assert.equal(minimal.data.interest_amount, 3000);
      assert.equal(minimal.data.total_receivable, 8000);

      const list = await api.get('/api/loans');
      assert.equal(list.data.counts.all, 3);
      assert.equal(list.data.counts.active, 3);
      assert.equal(list.data.counts.overdue, 0);
      assert.equal(list.data.counts.paid, 0);
      // Newest loan_date first, then newest loan ID for same-day loans.
      assert.deepEqual(list.data.loans.map((l) => l.borrower_name), ['Jose Reyes', 'Ana Cruz', 'Maria Santos']);
      assert.equal('payments' in list.data.loans[0], false, 'list rows stay lightweight');
    });
  });

  test('invalid loans return 400 with per-field errors', async () => {
    await withApp(async ({ api }) => {
      const { data: meta } = await api.get('/api/meta');
      const res = await api.post('/api/loans', {
        borrower_name: '',
        loan_date: addDays(meta.today, 3),
        due_date: 'not-a-date',
        principal: -50,
        interest_rate: 150,
        term_weeks: 0,
        payment_frequency: 'biweekly',
      });
      assert.equal(res.status, 400);
      assert.equal(res.data.error, 'Please correct the highlighted fields.');
      assert.deepEqual(Object.keys(res.data.errors).sort(), [
        'borrower_name',
        'due_date',
        'interest_rate',
        'loan_date',
        'payment_frequency',
        'principal',
        'term_weeks',
      ]);
      assert.equal(res.data.errors.payment_frequency, 'Select weekly or monthly payments.');
      const list = await api.get('/api/loans');
      assert.equal(list.data.counts.all, 0);
    });
  });

  test('recording a payment automatically reduces the balance; overpayment is rejected; full payment settles the loan', async () => {
    await withApp(async ({ api }) => {
      const { data: meta } = await api.get('/api/meta');
      const today = meta.today;
      const loan = (
        await api.post('/api/loans', {
          borrower_name: 'Maria Santos',
          loan_date: addDays(today, -10),
          due_date: addDays(today, 18),
          principal: 10000,
          term_weeks: 4,
        })
      ).data;

      const first = await api.post(`/api/loans/${loan.id}/payments`, {
        payment_date: today,
        amount: 1000,
        note: 'First installment',
      });
      assert.equal(first.status, 201);
      assert.equal(first.data.outstanding, 15000);
      assert.equal(first.data.base_outstanding, 15000);
      assert.equal(first.data.paid_total, 1000);
      assert.equal(first.data.status, 'active');
      assert.equal(first.data.payments.length, 1);
      assert.equal(first.data.payments[0].amount, 1000);
      assert.equal(first.data.payments[0].allocated_penalty, 0);
      assert.equal(first.data.payments[0].allocated_base, 1000);
      assert.equal(first.data.payments[0].note, 'First installment');
      // ₱1,000 covers part of the first ₱4,000 weekly installment.
      assert.equal(first.data.schedule[0].status, 'partial');
      assert.equal(first.data.schedule[0].covered_amount, 1000);
      assert.equal(first.data.schedule[0].remaining_amount, 3000);
      assert.equal(first.data.schedule_summary.partial_count, 1);
      assert.equal(first.data.schedule_summary.remaining_amount, 15000);
      assert.equal(first.data.schedule_summary.next_installment.installment_no, 1);

      // Paying more than what is left is rejected and nothing is saved.
      const over = await api.post(`/api/loans/${loan.id}/payments`, {
        payment_date: today,
        amount: 15001,
      });
      assert.equal(over.status, 400);
      assert.match(over.data.errors.amount, /^Amount exceeds the ₱15,000\.00 due on this date/);

      const second = await api.post(`/api/loans/${loan.id}/payments`, {
        payment_date: today,
        amount: 15000,
      });
      assert.equal(second.status, 201);
      assert.equal(second.data.outstanding, 0);
      assert.equal(second.data.base_outstanding, 0);
      assert.equal(second.data.status, 'paid');
      assert.equal(second.data.paid_total, 16000);
      assert.equal(second.data.payments.length, 2);
      assert.ok(second.data.schedule.every((row) => row.status === 'paid' && row.remaining_amount === 0));
      assert.equal(second.data.schedule_summary.paid_count, 4);
      assert.equal(second.data.schedule_summary.remaining_amount, 0);
      assert.equal(second.data.schedule_summary.next_installment, null);

      // Further payments on a settled loan are rejected.
      const extra = await api.post(`/api/loans/${loan.id}/payments`, { payment_date: today, amount: 1 });
      assert.equal(extra.status, 400);
      assert.equal(extra.data.errors.amount, 'This loan is already fully settled as of the selected payment date.');

      const list = await api.get('/api/loans');
      assert.deepEqual(list.data.counts, { all: 1, active: 0, overdue: 0, paid: 1 });
      assert.equal(list.data.loans[0].status, 'paid');
      assert.equal(list.data.loans[0].outstanding, 0);

      const payments = await api.get('/api/payments');
      assert.equal(payments.data.count, 2);
      assert.equal(payments.data.total, 16000);
      assert.equal(payments.data.payments[0].borrower_name, 'Maria Santos');
    });
  });

  test('overdue loans accrue ₱100 per calendar day and payments clear penalties before principal & interest', async () => {
    await withApp(async ({ api }) => {
      const { data: meta } = await api.get('/api/meta');
      const today = meta.today;
      const loanDate = addDays(today, -30);
      const dueDate = addDays(today, -10);
      const loan = (
        await api.post('/api/loans', {
          borrower_name: 'Jose Reyes',
          loan_date: loanDate,
          due_date: dueDate,
          principal: 5000,
          term_weeks: 5,
        })
      ).data;
      assert.equal(loan.total_receivable, 8750);
      assert.equal(loan.status, 'overdue');
      assert.equal(loan.days_overdue, 10);
      assert.equal(loan.penalty_outstanding, 1000);
      assert.equal(loan.outstanding, 9750);

      const preview = await api.get(`/api/loans/${loan.id}/preview?date=${today}`);
      assert.equal(preview.status, 200);
      assert.equal(preview.data.penalty_outstanding, 1000);
      assert.equal(preview.data.base_outstanding, 8750);
      assert.equal(preview.data.outstanding, 9750);
      assert.equal(preview.data.weekly_interest, 750);
      assert.equal(preview.data.term_weeks, 5);
      assert.equal(preview.data.payment_frequency, 'weekly');
      assert.equal(preview.data.installment_count, 5);
      assert.equal(preview.data.installment_amount, 1750);
      assert.equal(preview.data.schedule_summary.remaining_amount, 8750);
      // Preview a week earlier: only 3 days overdue then.
      const earlier = await api.get(`/api/loans/${loan.id}/preview?date=${addDays(today, -7)}`);
      assert.equal(earlier.data.days_overdue, 3);
      assert.equal(earlier.data.penalty_outstanding, 300);
      assert.equal(earlier.data.outstanding, 9050);

      // Partial payment on an overdue loan goes to the penalty first.
      const partial = await api.post(`/api/loans/${loan.id}/payments`, { payment_date: today, amount: 500 });
      assert.equal(partial.status, 201);
      assert.equal(partial.data.payments[0].allocated_penalty, 500);
      assert.equal(partial.data.payments[0].allocated_base, 0);
      assert.equal(partial.data.penalty_outstanding, 500);
      assert.equal(partial.data.base_outstanding, 8750);
      assert.equal(partial.data.outstanding, 9250);
      assert.equal(partial.data.status, 'overdue');
      assert.equal(partial.data.paid_total, 500);
      assert.ok(partial.data.schedule.every((row) => row.covered_amount === 0));

      // Overpaying including the remaining penalty is rejected.
      const over = await api.post(`/api/loans/${loan.id}/payments`, { payment_date: today, amount: 9250.01 });
      assert.equal(over.status, 400);
      assert.equal(over.data.errors.amount, 'Amount exceeds the ₱9,250.00 due on this date (includes ₱500.00 penalty).');

      const settle = await api.post(`/api/loans/${loan.id}/payments`, { payment_date: today, amount: 9250 });
      assert.equal(settle.status, 201);
      assert.equal(settle.data.status, 'paid');
      assert.equal(settle.data.outstanding, 0);
      assert.equal(settle.data.penalty_outstanding, 0);
      assert.equal(settle.data.paid_total, 9750);

      // Once settled, penalties stop accruing.
      const later = await api.get(`/api/loans/${loan.id}?asOf=${addDays(today, 5)}`);
      assert.equal(later.data.status, 'paid');
      assert.equal(later.data.outstanding, 0);
    });
  });

  test('editing and deleting payments recalculates the loan; edits that would overpay are blocked', async () => {
    await withApp(async ({ api }) => {
      const { data: meta } = await api.get('/api/meta');
      const today = meta.today;
      const loan = (
        await api.post('/api/loans', {
          borrower_name: 'Ana Cruz',
          loan_date: addDays(today, -20),
          due_date: addDays(today, 8),
          principal: 8000,
          term_weeks: 4,
        })
      ).data;
      assert.equal(loan.total_receivable, 12800);

      const payment = (await api.post(`/api/loans/${loan.id}/payments`, { payment_date: addDays(today, -2), amount: 1000 })).data.payments[0];
      assert.equal(payment.amount, 1000);

      const tooBig = await api.put(`/api/payments/${payment.id}`, { payment_date: payment.payment_date, amount: 12801 });
      assert.equal(tooBig.status, 400);
      assert.match(tooBig.data.errors.amount, /^Amount exceeds the ₱12,800\.00 due on this date/);

      const edited = await api.put(`/api/payments/${payment.id}`, {
        payment_date: payment.payment_date,
        amount: 1500,
        note: 'Adjusted',
      });
      assert.equal(edited.status, 200);
      assert.equal(edited.data.outstanding, 11300);
      assert.equal(edited.data.paid_total, 1500);
      assert.equal(edited.data.payments[0].note, 'Adjusted');

      const future = await api.put(`/api/payments/${payment.id}`, { payment_date: addDays(today, 1), amount: 1500 });
      assert.equal(future.status, 400);
      assert.equal(future.data.errors.payment_date, 'Payment date cannot be in the future.');

      const deleted = await api.del(`/api/payments/${payment.id}`);
      assert.equal(deleted.status, 200);
      assert.equal(deleted.data.outstanding, 12800);
      assert.equal(deleted.data.paid_total, 0);
      assert.deepEqual(deleted.data.payments, []);

      const missing = await api.del(`/api/payments/${payment.id}`);
      assert.equal(missing.status, 404);
      assert.equal(missing.data.error, 'Payment not found.');
    });
  });

  test('updating a loan cannot invalidate recorded payments and deleting a loan removes its payments and linked expense', async () => {
    await withApp(async ({ api }) => {
      const { data: meta } = await api.get('/api/meta');
      const today = meta.today;
      const loan = (
        await api.post('/api/loans', {
          borrower_name: 'Maria Santos',
          loan_date: addDays(today, -10),
          due_date: addDays(today, 18),
          principal: 10000,
          term_weeks: 4,
          loan_expense: 250,
        })
      ).data;
      await api.post(`/api/loans/${loan.id}/payments`, { payment_date: addDays(today, -3), amount: 4000 });

      // Shrinking the loan below what was already collected is rejected.
      const shrink = await api.put(`/api/loans/${loan.id}`, {
        borrower_name: 'Maria Santos',
        loan_date: addDays(today, -10),
        due_date: addDays(today, 18),
        principal: 500,
        term_weeks: 4,
      });
      assert.equal(shrink.status, 400);
      assert.match(shrink.data.error, /exceed the total amount due/);
      assert.match(shrink.data.errors._form, /exceed the total amount due/);

      // Moving the loan date after a payment date is rejected.
      const moveDate = await api.put(`/api/loans/${loan.id}`, {
        borrower_name: 'Maria Santos',
        loan_date: today,
        due_date: addDays(today, 18),
        principal: 10000,
        term_weeks: 4,
      });
      assert.equal(moveDate.status, 400);
      assert.equal(moveDate.data.errors.loan_date, 'Loan date cannot be later than a recorded payment.');

      // A valid terms/name update succeeds and keeps the balance math consistent.
      const updated = await api.put(`/api/loans/${loan.id}`, {
        borrower_name: 'Maria S. Santos',
        loan_date: addDays(today, -10),
        due_date: addDays(today, 18),
        principal: 12000,
        term_weeks: 4,
        loan_expense: 300,
        notes: 'Reloan',
      });
      assert.equal(updated.status, 200);
      assert.equal(updated.data.borrower_name, 'Maria S. Santos');
      assert.equal(updated.data.total_receivable, 19200);
      assert.equal(updated.data.outstanding, 15200);
      assert.equal(updated.data.notes, 'Reloan');

      const expensesBefore = await api.get('/api/expenses?month=all');
      assert.equal(expensesBefore.data.expenses.length, 1);
      assert.equal(expensesBefore.data.expenses[0].source, 'loan');
      assert.equal(expensesBefore.data.expenses[0].amount, 300);

      const deleted = await api.del(`/api/loans/${loan.id}`);
      assert.equal(deleted.status, 200);
      assert.deepEqual(deleted.data, { ok: true, id: loan.id });

      const loans = await api.get('/api/loans');
      assert.equal(loans.data.counts.all, 0);
      const payments = await api.get('/api/payments');
      assert.equal(payments.data.count, 0);
      const expenses = await api.get('/api/expenses?month=all');
      assert.equal(expenses.data.expenses.length, 0);

      const missing = await api.get(`/api/loans/${loan.id}`);
      assert.equal(missing.status, 404);
      assert.equal(missing.data.error, 'Loan not found.');
    });
  });

  test('loan search and status filters work; invalid filters return 400', async () => {
    await withApp(async ({ api }) => {
      const { data: meta } = await api.get('/api/meta');
      const today = meta.today;
      const active = (await api.post('/api/loans', { borrower_name: 'Maria Santos', loan_date: addDays(today, -5), due_date: addDays(today, 23), principal: 10000 })).data;
      const overdue = (await api.post('/api/loans', { borrower_name: 'Jose Reyes', loan_date: addDays(today, -40), due_date: addDays(today, -12), principal: 5000 })).data;
      const paid = (await api.post('/api/loans', { borrower_name: 'Ana Cruz', loan_date: addDays(today, -2), due_date: addDays(today, 26), principal: 2000 })).data;
      // ₱2,000 at 15% weekly for 4 weeks → ₱1,200 interest, ₱3,200 total.
      await api.post(`/api/loans/${paid.id}/payments`, { payment_date: today, amount: 3200 });
      assert.equal(active.status, 'active');
      assert.equal(overdue.status, 'overdue');

      const all = await api.get('/api/loans');
      assert.deepEqual(all.data.counts, { all: 3, active: 1, overdue: 1, paid: 1 });

      const onlyOverdue = await api.get('/api/loans?status=overdue');
      assert.deepEqual(onlyOverdue.data.loans.map((l) => l.borrower_name), ['Jose Reyes']);
      assert.deepEqual(onlyOverdue.data.counts, { all: 3, active: 1, overdue: 1, paid: 1 });

      const searchName = await api.get('/api/loans?search=ana');
      assert.deepEqual(searchName.data.loans.map((l) => l.borrower_name), ['Ana Cruz']);

      const searchId = await api.get(`/api/loans?search=LN-${String(overdue.id).padStart(4, '0')}`);
      assert.deepEqual(searchId.data.loans.map((l) => l.borrower_name), ['Jose Reyes']);

      assert.equal((await api.get('/api/loans?status=bogus')).status, 400);
      assert.equal((await api.get(`/api/loans/${overdue.id}/preview?date=bad`)).status, 400);
    });
  });
});

describe('expenses', () => {
  test('manual expenses support create, update, delete, search and month filters', async () => {
    await withApp(async ({ api }) => {
      const { data: meta } = await api.get('/api/meta');
      const today = meta.today;
      const month = meta.current_month;
      const otherMonthDate = addDays(`${month}-01`, -1);

      const bad = await api.post('/api/expenses', { expense_date: today, category: '', description: '', amount: 0 });
      assert.equal(bad.status, 400);
      assert.deepEqual(Object.keys(bad.data.errors).sort(), ['amount', 'category', 'description']);
      assert.equal((await api.get('/api/expenses?month=2026-13')).status, 400);

      const rent = await api.post('/api/expenses', {
        expense_date: today,
        category: 'Rent',
        description: '  Shop   rent  ',
        amount: '3,000',
      });
      assert.equal(rent.status, 201);
      assert.equal(rent.data.expense_date, today);
      assert.equal(rent.data.category, 'Rent');
      assert.equal(rent.data.description, 'Shop rent');
      assert.equal(rent.data.amount, 3000);

      const utilities = await api.post('/api/expenses', {
        expense_date: addDays(today, -1),
        category: 'Utilities',
        description: 'Electric bill',
        amount: 1250.5,
      });
      assert.equal(utilities.status, 201);

      // An expense dated in the previous month is excluded by the current-month filter.
      await api.post('/api/expenses', { expense_date: otherMonthDate, category: 'Supplies', description: 'Old month', amount: 100 });

      const current = await api.get(`/api/expenses?month=${month}`);
      assert.equal(current.status, 200);
      assert.equal(current.data.filters.month, month);
      assert.deepEqual(current.data.summary, {
        total: 4250.5,
        manual: 4250.5,
        loan_related: 0,
        count: 2,
        all_time_total: 4350.5,
      });

      const allMonths = await api.get('/api/expenses?month=all');
      assert.equal(allMonths.data.expenses.length, 3);
      assert.equal(allMonths.data.summary.total, 4350.5);

      const search = await api.get('/api/expenses?month=all&search=electric');
      assert.deepEqual(search.data.expenses.map((e) => e.description), ['Electric bill']);

      const edited = await api.put(`/api/expenses/${utilities.data.id}`, {
        expense_date: addDays(today, -2),
        category: 'Utilities',
        description: 'Electricity + water',
        amount: 1500,
      });
      assert.equal(edited.status, 200);
      assert.equal(edited.data.amount, 1500);
      assert.equal(edited.data.expense_date, addDays(today, -2));

      const deleted = await api.del(`/api/expenses/${utilities.data.id}`);
      assert.deepEqual(deleted.data, { ok: true, id: utilities.data.id });
      assert.equal((await api.del(`/api/expenses/${utilities.data.id}`)).status, 404);
      assert.equal((await api.put('/api/expenses/999', { expense_date: today, category: 'Rent', description: 'x', amount: 1 })).status, 404);

      const after = await api.get(`/api/expenses?month=${month}`);
      assert.equal(after.data.summary.count, 1);
      assert.equal(after.data.summary.total, 3000);
    });
  });

  test('a loan expense entered with a loan is listed as a loan-related expense dated on the loan date', async () => {
    await withApp(async ({ api }) => {
      const { data: meta } = await api.get('/api/meta');
      const today = meta.today;
      const loan = (
        await api.post('/api/loans', {
          borrower_name: 'Maria Santos',
          loan_date: today,
          due_date: addDays(today, 28),
          principal: 10000,
          term_weeks: 4,
          loan_expense: 250,
        })
      ).data;
      // The loan expense is a lender cost — it must not be added to the borrower's balance.
      assert.equal(loan.total_receivable, 16000);
      assert.equal(loan.outstanding, 16000);

      await api.post('/api/expenses', { expense_date: today, category: 'Rent', description: 'Shop rent', amount: 3000 });

      const list = await api.get(`/api/expenses?month=${meta.current_month}`);
      assert.equal(list.data.expenses.length, 2);
      const linked = list.data.expenses.find((e) => e.source === 'loan');
      assert.ok(linked);
      assert.equal(linked.loan_id, loan.id);
      assert.equal(linked.borrower_name, 'Maria Santos');
      assert.equal(linked.category, 'Loan-related expense');
      assert.equal(linked.expense_date, today);
      assert.equal(linked.amount, 250);
      assert.deepEqual(list.data.summary, {
        total: 3250,
        manual: 3000,
        loan_related: 250,
        count: 2,
        all_time_total: 3250,
      });

      const search = await api.get('/api/expenses?month=all&search=maria');
      assert.deepEqual(search.data.expenses.map((e) => e.source), ['loan']);
    });
  });
});

describe('payments listing', () => {
  test('payments can be filtered by month and searched by borrower, note or reference', async () => {
    await withApp(async ({ api }) => {
      const { data: meta } = await api.get('/api/meta');
      const today = meta.today;
      const otherMonthDate = addDays(`${meta.current_month}-01`, -1);
      const loan = (
        await api.post('/api/loans', {
          borrower_name: 'Maria Santos',
          loan_date: addDays(today, -40),
          due_date: addDays(today, 20),
          principal: 10000,
        })
      ).data;
      await api.post(`/api/loans/${loan.id}/payments`, { payment_date: today, amount: 1000, note: 'cash gc' });
      await api.post(`/api/loans/${loan.id}/payments`, { payment_date: otherMonthDate, amount: 500, note: 'old' });

      const all = await api.get('/api/payments');
      assert.equal(all.data.count, 2);
      assert.equal(all.data.total, 1500);
      assert.equal(all.data.filters.month, null);

      const current = await api.get(`/api/payments?month=${meta.current_month}`);
      assert.equal(current.data.count, 1);
      assert.equal(current.data.total, 1000);
      assert.equal(current.data.payments[0].borrower_name, 'Maria Santos');
      assert.equal(current.data.payments[0].loan_id, loan.id);

      const search = await api.get('/api/payments?search=gc');
      assert.equal(search.data.count, 1);
      assert.equal(search.data.payments[0].note, 'cash gc');

      const searchLoan = await api.get(`/api/payments?search=LN-${String(loan.id).padStart(4, '0')}`);
      assert.equal(searchLoan.data.count, 2);

      assert.equal((await api.get('/api/payments?month=bad')).status, 400);
    });
  });
});

describe('monthly report, dashboard and Excel export', () => {
  test('monthly report is cash-basis, matches the ledger and exports a six-sheet workbook', async () => {
    await withApp(async ({ api }) => {
      const { data: meta } = await api.get('/api/meta');
      const today = meta.today;
      const month = meta.current_month;

      const loan = (
        await api.post('/api/loans', {
          borrower_name: 'Maria Santos',
          loan_date: today,
          due_date: addDays(today, 28),
          principal: 10000,
          term_weeks: 4,
          loan_expense: 250,
          notes: 'Report loan',
        })
      ).data;
      await api.post(`/api/loans/${loan.id}/payments`, { payment_date: today, amount: 3000, note: 'First payment' });
      await api.post('/api/expenses', { expense_date: today, category: 'Rent', description: 'Shop rent', amount: 1000.35 });

      const { status, data: report } = await api.get(`/api/reports/monthly?month=${month}`);
      assert.equal(status, 200);
      assert.equal(report.month, month);
      assert.equal(report.is_current_month, true);
      assert.equal(report.is_future_month, false);
      assert.equal(report.as_of, today);

      assert.equal(report.loans_released.count, 1);
      assert.equal(report.loans_released.principal, 10000);
      assert.equal(report.loans_released.interest, 6000);
      assert.equal(report.loans_released.total_receivable, 16000);
      assert.equal(report.loans_released.loan_expenses, 250);
      assert.equal(report.loans_released.items.length, 1);

      assert.equal(report.collections.count, 1);
      assert.equal(report.collections.total, 3000);
      assert.equal(report.collections.penalty, 0);
      assert.equal(report.collections.base, 3000);
      // 10,000 principal / 16,000 total = 62.5% principal, 37.5% interest.
      assert.equal(report.collections.principal_portion, 1875);
      assert.equal(report.collections.interest_portion, 1125);
      assert.equal(report.collections.items[0].borrower_name, 'Maria Santos');

      // Six-month interest trend ending with the report month.
      assert.equal(report.interest_trend.length, 6);
      const reportTrendMonth = report.interest_trend[5];
      assert.equal(reportTrendMonth.month, month);
      assert.equal(reportTrendMonth.interest_earned, 1125);
      assert.equal(reportTrendMonth.principal_collected, 1875);
      assert.equal(reportTrendMonth.penalties_collected, 0);
      assert.equal(reportTrendMonth.interest_charged, 6000);
      assert.equal(reportTrendMonth.is_current_month, true);

      assert.equal(report.expenses.total, 1250.35);
      assert.equal(report.expenses.manual, 1000.35);
      assert.equal(report.expenses.loan_related, 250);
      assert.equal(report.expenses.items.length, 2);
      assert.deepEqual(
        report.expenses.by_category.map((c) => c.category).sort(),
        ['Loan-related expense', 'Rent'],
      );

      // Cash basis: collections − principal released − total expenses.
      assert.equal(report.net_cash_flow, -8250.35);

      assert.equal(report.portfolio.as_of, today);
      assert.equal(report.portfolio.outstanding, 13000);
      assert.equal(report.portfolio.outstanding_base, 13000);
      assert.equal(report.portfolio.outstanding_penalty, 0);
      assert.equal(report.portfolio.active_count, 1);
      assert.equal(report.portfolio.overdue_count, 0);
      assert.equal(report.portfolio.paid_count, 0);
      assert.equal(report.portfolio.open_count, 1);

      const dashboard = await api.get('/api/dashboard');
      assert.equal(dashboard.data.summary.total_loans, 1);
      assert.equal(dashboard.data.summary.outstanding, 13000);
      assert.equal(dashboard.data.summary.base_outstanding, 13000);
      assert.equal(dashboard.data.summary.penalty_outstanding, 0);
      assert.equal(dashboard.data.summary.active_count, 1);
      assert.equal(dashboard.data.summary.collected_this_month, 3000);
      assert.equal(dashboard.data.summary.collected_this_month_count, 1);
      assert.equal(dashboard.data.summary.released_this_month_principal, 10000);
      assert.equal(dashboard.data.summary.released_this_month_count, 1);
      assert.equal(dashboard.data.summary.expenses_this_month, 1250.35);
      assert.equal(dashboard.data.summary.expenses_all_time, 1250.35);
      assert.equal(dashboard.data.summary.total_collected_all_time, 3000);
      assert.equal(dashboard.data.summary.total_principal_released, 10000);
      // Dashboard KPI tiles: total capital, principal still lent, collected, interest earned.
      assert.equal(dashboard.data.summary.total_capital, 10000);
      assert.equal(dashboard.data.summary.money_lent, 8125);
      assert.equal(dashboard.data.summary.total_interest_earned, 1125);
      // Money overview: overall money (3,000) minus expenses (1,250.35).
      assert.equal(dashboard.data.summary.remaining_money, 1749.65);
      assert.equal(dashboard.data.summary.remaining_this_month, 1749.65);
      assert.equal(dashboard.data.summary.interest_earned_this_month, 1125);
      assert.equal(dashboard.data.summary.interest_charged_this_month, 6000);
      const dashboardTrendMonth = dashboard.data.trend.find((m) => m.month === month);
      assert.equal(dashboardTrendMonth.interest_earned, 1125);
      assert.equal(dashboardTrendMonth.principal_collected, 1875);
      assert.equal(dashboardTrendMonth.penalties_collected, 0);
      assert.equal(dashboard.data.recent_payments[0].borrower_name, 'Maria Santos');

      // Invalid month is rejected for both the report and the export.
      assert.equal((await api.get('/api/reports/monthly?month=2026-13')).status, 400);
      assert.equal((await api.get('/api/export?month=2026-13')).status, 400);

      const exported = await api.get(`/api/export?month=${month}`);
      assert.equal(exported.status, 200);
      assert.equal(
        exported.headers.get('content-type'),
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      assert.equal(
        exported.headers.get('content-disposition'),
        `attachment; filename="ECL-Loan-Report-${month}.xlsx"`,
      );
      assert.equal(exported.buffer.subarray(0, 2).toString('utf8'), 'PK');

      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(exported.buffer);
      assert.deepEqual(workbook.worksheets.map((ws) => ws.name), [
        'Overview',
        'Monthly Report',
        'Loans',
        'Payments',
        'Expenses',
        'Payment Schedule',
      ]);

      const loansSheet = workbook.getWorksheet('Loans');
      assert.equal(loansSheet.getCell('A5').value, 'Loan ID');
      assert.equal(loansSheet.getCell('A6').value, 'LN-0001');
      assert.equal(loansSheet.getCell('B6').value, 'Maria Santos');
      assert.equal(loansSheet.getCell('E6').value, 10000);
      assert.equal(loansSheet.getCell('F6').value, 15);
      assert.equal(loansSheet.getCell('G6').value, 6000);
      assert.equal(loansSheet.getCell('H6').value, 16000);
      assert.equal(loansSheet.getCell('I6').value, 4);
      assert.equal(loansSheet.getCell('J6').value, 'Weekly');
      assert.equal(loansSheet.getCell('K6').value, 4000);
      assert.equal(loansSheet.getCell('L6').value, 100);
      assert.equal(loansSheet.getCell('M6').value, 3000);
      assert.equal(loansSheet.getCell('N6').value, 0);
      assert.equal(loansSheet.getCell('O6').value, 13000);
      assert.equal(loansSheet.getCell('P6').value, 250);
      assert.equal(loansSheet.getCell('Q6').value, 'Active');
      assert.equal(loansSheet.getCell('S6').value, 'Report loan');
      assert.equal(loansSheet.getCell('A7').value, 'TOTALS');
      assert.equal(loansSheet.getCell('E7').value, 10000);
      assert.equal(loansSheet.getCell('G7').value, 6000);
      assert.equal(loansSheet.getCell('H7').value, 16000);
      assert.equal(loansSheet.getCell('M7').value, 3000);
      assert.equal(loansSheet.getCell('O7').value, 13000);

      const paymentsSheet = workbook.getWorksheet('Payments');
      assert.equal(paymentsSheet.getCell('A5').value, 'Payment ID');
      assert.equal(paymentsSheet.getCell('A6').value, 'PM-0001');
      assert.equal(paymentsSheet.getCell('C6').value, 'LN-0001');
      assert.equal(paymentsSheet.getCell('D6').value, 'Maria Santos');
      assert.equal(paymentsSheet.getCell('E6').value, 3000);
      assert.equal(paymentsSheet.getCell('G6').value, 3000);
      assert.equal(paymentsSheet.getCell('H6').value, 'First payment');
      assert.equal(paymentsSheet.getCell('A7').value, 'TOTAL');
      assert.equal(paymentsSheet.getCell('E7').value, 3000);

      const expensesSheet = workbook.getWorksheet('Expenses');
      assert.equal(expensesSheet.getCell('A5').value, 'Expense ID');
      const expenseIds = [expensesSheet.getCell('A6').value, expensesSheet.getCell('A7').value].sort();
      assert.deepEqual(expenseIds, ['AUTO-LN-0001', 'EX-0001']);
      assert.equal(expensesSheet.getCell('A8').value, 'TOTAL EXPENSES');
      assert.equal(expensesSheet.getCell('H8').value, 1250.35);

      const overview = workbook.getWorksheet('Overview');
      assert.equal(overview.getCell('A1').value, 'ECL  ·  EMERGENCY LOAN SYSTEM');
      assert.ok(overview.getCell('A2').value.includes('Loan Portfolio'));

      const reportSheet = workbook.getWorksheet('Monthly Report');
      assert.ok(reportSheet.getCell('A2').value.includes('Monthly'));

      const scheduleSheet = workbook.getWorksheet('Payment Schedule');
      assert.equal(scheduleSheet.getCell('A6').value, 'Loan ID');
      assert.equal(scheduleSheet.getCell('A7').value, 'LN-0001');
      assert.equal(scheduleSheet.getCell('B7').value, 'Maria Santos');
      assert.equal(scheduleSheet.getCell('C7').value, 'Weekly');
      assert.equal(scheduleSheet.getCell('D7').value, 1);
      assert.equal(scheduleSheet.getCell('F7').value, 4000);
      assert.equal(scheduleSheet.getCell('G7').value, 3000);
      assert.equal(scheduleSheet.getCell('H7').value, 1000);
      assert.equal(scheduleSheet.getCell('I7').value, 'Partial');
      // 4 weekly installments → 4 schedule rows, then the totals row.
      assert.equal(scheduleSheet.getCell('A10').value, 'LN-0001');
      assert.equal(scheduleSheet.getCell('I10').value, 'Unpaid');
      assert.equal(scheduleSheet.getCell('A11').value, 'TOTAL');
      assert.equal(scheduleSheet.getCell('F11').value, 16000);
      assert.equal(scheduleSheet.getCell('G11').value, 3000);
      assert.equal(scheduleSheet.getCell('H11').value, 13000);
    });
  });

  test('past and future months are reported relative to the current month', async () => {
    await withApp(async ({ api }) => {
      const { data: meta } = await api.get('/api/meta');
      const today = meta.today;
      const month = meta.current_month;
      const [year, mon] = month.split('-').map(Number);
      const prevMonth = new Date(Date.UTC(year, mon - 2, 1)).toISOString().slice(0, 7);
      const nextMonth = new Date(Date.UTC(year, mon, 1)).toISOString().slice(0, 7);
      const prevMonthDate = addDays(`${month}-01`, -1);

      const loan = (
        await api.post('/api/loans', {
          borrower_name: 'Jose Reyes',
          loan_date: prevMonthDate,
          due_date: addDays(prevMonthDate, 21),
          principal: 4000,
          term_weeks: 3,
        })
      ).data;
      // One payment in the previous month, one today.
      await api.post(`/api/loans/${loan.id}/payments`, { payment_date: prevMonthDate, amount: 1000 });
      await api.post(`/api/loans/${loan.id}/payments`, { payment_date: today, amount: 2000 });

      const prev = (await api.get(`/api/reports/monthly?month=${prevMonth}`)).data;
      assert.equal(prev.month, prevMonth);
      assert.equal(prev.is_current_month, false);
      assert.equal(prev.is_future_month, false);
      assert.equal(prev.loans_released.count, 1);
      assert.equal(prev.loans_released.principal, 4000);
      assert.equal(prev.loans_released.interest, 1800);
      assert.equal(prev.loans_released.total_receivable, 5800);
      assert.equal(prev.collections.total, 1000);
      assert.equal(prev.collections.items.length, 1);
      // Interest trend ends at the selected report month, not the current month.
      assert.equal(prev.interest_trend.length, 6);
      assert.equal(prev.interest_trend[5].month, prevMonth);
      assert.equal(prev.interest_trend[5].interest_earned, prev.collections.interest_portion);
      // Portfolio as of the previous month end ignores the later payment.
      assert.equal(prev.portfolio.outstanding, 4800);

      const current = (await api.get(`/api/reports/monthly?month=${month}`)).data;
      assert.equal(current.loans_released.count, 0);
      assert.equal(current.collections.total, 2000);
      // The loan matured 21 days after the previous month end; any days since
      // then are overdue and add ₱100/day, collected before principal and
      // interest from today's ₱2,000 payment.
      const dueDate = addDays(prevMonthDate, 21);
      const daysOverdue = Math.max(
        0,
        Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${dueDate}T00:00:00Z`)) / 86400000),
      );
      const penaltyAccrued = daysOverdue * 100;
      const penaltyPaid = Math.min(penaltyAccrued, 2000);
      assert.equal(current.portfolio.outstanding_base, 4800 - (2000 - penaltyPaid));
      assert.equal(current.portfolio.outstanding_penalty, penaltyAccrued - penaltyPaid);
      assert.equal(current.portfolio.outstanding, 4800 - 2000 + penaltyAccrued);

      const future = (await api.get(`/api/reports/monthly?month=${nextMonth}`)).data;
      assert.equal(future.is_future_month, true);
      assert.equal(future.loans_released.count, 0);
      assert.equal(future.collections.total, 0);
      assert.equal(future.net_cash_flow, 0);

      const months = (await api.get('/api/months')).data;
      assert.ok(months.months.some((m) => m.month === prevMonth));
      assert.ok(months.months.some((m) => m.month === month));
    });
  });
});

describe('HTTP error handling', () => {
  test('unknown API routes return JSON 404, malformed JSON returns 400 and SPA routes serve index.html', async () => {
    await withApp(async ({ api, base }) => {
      const missing = await api.get('/api/does-not-exist');
      assert.equal(missing.status, 404);
      assert.deepEqual(missing.data, { error: 'API endpoint not found.' });

      const badJson = await api.post('/api/loans', '{not json');
      assert.equal(badJson.status, 400);
      assert.equal(badJson.data.error, 'Invalid JSON request body.');

      assert.equal((await api.get('/api/loans/abc')).status, 400);
      assert.equal((await api.get('/api/loans/999')).status, 404);
      assert.equal((await api.put('/api/expenses/abc', {})).status, 400);

      const page = await api.get('/loans');
      assert.equal(page.status, 200);
      assert.match(page.headers.get('content-type'), /text\/html/);
      const html = page.buffer.toString('utf8');
      assert.match(html, /ECL — Emergency Loan System/);
      assert.match(html, /sidebar-workbook-file/);
    });
  });
});
