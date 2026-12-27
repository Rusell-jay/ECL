'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_INTEREST_RATE,
  DEFAULT_PENALTY_PER_DAY,
  DEFAULT_TERM_WEEKS,
  round2,
  calculateLoanTerms,
  computeLoan,
  buildSchedule,
} = require('../src/loan-engine');

function makeLoan(overrides = {}) {
  return {
    id: 1,
    borrower_name: 'Test Borrower',
    loan_date: '2026-01-01',
    due_date: '2026-01-29',
    principal: 10000,
    interest_rate: 15,
    term_weeks: 4,
    penalty_per_day: 100,
    loan_expense: 0,
    notes: '',
    ...overrides,
  };
}

test('defaults match the ECL rules (15% interest, ₱100/day penalty, 4-week term)', () => {
  assert.equal(DEFAULT_INTEREST_RATE, 15);
  assert.equal(DEFAULT_PENALTY_PER_DAY, 100);
  assert.equal(DEFAULT_TERM_WEEKS, 4);
});

test('calculateLoanTerms computes interest, total, and weekly installment', () => {
  const terms = calculateLoanTerms(makeLoan());
  assert.equal(terms.principal, 10000);
  assert.equal(terms.interest_amount, 1500);
  assert.equal(terms.total_receivable, 11500);
  assert.equal(terms.weekly_installment, 2875);
  assert.equal(terms.penalty_per_day, 100);
});

test('calculateLoanTerms rounds to centavos', () => {
  const terms = calculateLoanTerms(makeLoan({ principal: 1234.56, term_weeks: 3 }));
  assert.equal(terms.interest_amount, 185.18);
  assert.equal(terms.total_receivable, 1419.74);
  assert.equal(terms.weekly_installment, 473.25);
});

test('a current loan has no penalty and is active', () => {
  const loan = makeLoan();
  const result = computeLoan(loan, [], '2026-01-20');
  assert.equal(result.status, 'active');
  assert.equal(result.days_overdue, 0);
  assert.equal(result.base_outstanding, 11500);
  assert.equal(result.penalty_outstanding, 0);
  assert.equal(result.outstanding, 11500);
  assert.equal(result.base_paid, 0);
  assert.equal(result.overpaid, false);
});

test('no penalty is charged on the due date itself', () => {
  const result = computeLoan(makeLoan(), [], '2026-01-29');
  assert.equal(result.status, 'active');
  assert.equal(result.days_overdue, 0);
  assert.equal(result.penalty_outstanding, 0);
  assert.equal(result.outstanding, 11500);
});

test('penalty accrues at ₱100 per calendar day after the due date', () => {
  const result = computeLoan(makeLoan(), [], '2026-02-08'); // 10 days after Jan 29
  assert.equal(result.status, 'overdue');
  assert.equal(result.days_overdue, 10);
  assert.equal(result.penalty_outstanding, 1000);
  assert.equal(result.penalty_accrued, 1000);
  assert.equal(result.outstanding, 12500);
  assert.equal(result.base_outstanding, 11500);
});

test('payments are applied to penalties first, then principal and interest', () => {
  const loan = makeLoan();
  const payments = [
    { id: 1, loan_id: 1, payment_date: '2026-02-08', amount: 2500, note: '', created_at: '2026-02-08T00:00:00.000Z' },
  ];
  const result = computeLoan(loan, payments, '2026-02-08');
  const detail = result.payment_details[0];
  assert.equal(detail.allocated_penalty, 1000);
  assert.equal(detail.allocated_base, 1500);
  assert.equal(result.penalty_outstanding, 0);
  assert.equal(result.base_outstanding, 10000);
  assert.equal(result.outstanding, 10000);
  assert.equal(result.paid_total, 2500);
  assert.equal(result.base_paid, 1500);
  assert.equal(result.status, 'overdue'); // still past the due date with a balance
});

test('a payment recorded on the due date reduces the balance without penalty', () => {
  const result = computeLoan(
    makeLoan(),
    [{ id: 1, loan_id: 1, payment_date: '2026-01-29', amount: 2875, note: '', created_at: '' }],
    '2026-01-29',
  );
  assert.equal(result.penalty_outstanding, 0);
  assert.equal(result.base_outstanding, 8625);
  assert.equal(result.paid_total, 2875);
  assert.equal(result.status, 'active');
});

test('full settlement including accrued penalties marks the loan paid', () => {
  const payments = [
    { id: 1, loan_id: 1, payment_date: '2026-02-03', amount: 12000, note: '', created_at: '' }, // 5 days late → 500 penalty
  ];
  const result = computeLoan(makeLoan(), payments, '2026-03-15');
  const detail = result.payment_details[0];
  assert.equal(detail.allocated_penalty, 500);
  assert.equal(detail.allocated_base, 11500);
  assert.equal(result.base_outstanding, 0);
  assert.equal(result.penalty_outstanding, 0);
  assert.equal(result.outstanding, 0);
  assert.equal(result.status, 'paid');
  assert.equal(result.days_overdue, 0);
  assert.equal(result.progress, 1);
});

test('a payment that only covers part of the penalty leaves the balance open and accruing', () => {
  const payments = [{ id: 1, loan_id: 1, payment_date: '2026-02-03', amount: 11500, note: '', created_at: '' }];
  const result = computeLoan(makeLoan(), payments, '2026-02-03');
  // 500 penalty paid first, then 11000 to base → 500 base remains, no penalty left on that date.
  assert.equal(result.payment_details[0].allocated_penalty, 500);
  assert.equal(result.payment_details[0].allocated_base, 11000);
  assert.equal(result.base_outstanding, 500);
  assert.equal(result.penalty_outstanding, 0);
  assert.equal(result.status, 'overdue');
  assert.equal(result.outstanding, 500);

  // Two days later the remaining base starts accruing penalties again.
  const later = computeLoan(makeLoan(), payments, '2026-02-05');
  assert.equal(later.penalty_outstanding, 200);
  assert.equal(later.outstanding, 700);
  assert.equal(later.days_overdue, 7);
});

test('payments after full settlement do not accrue penalties and are flagged as overpaid', () => {
  const payments = [
    { id: 1, loan_id: 1, payment_date: '2026-01-29', amount: 11500, note: '', created_at: '' },
    { id: 2, loan_id: 1, payment_date: '2026-01-30', amount: 250, note: '', created_at: '' },
  ];
  const result = computeLoan(makeLoan(), payments, '2026-06-01');
  assert.equal(result.status, 'paid');
  assert.equal(result.penalty_outstanding, 0);
  assert.equal(result.outstanding, 0);
  assert.equal(result.overpaid, true);
  assert.equal(result.overpaid_amount, 250);
  assert.equal(result.payment_details[1].excess, 250);
});

test('payment replay is chronological and independent of record insertion order', () => {
  const loan = makeLoan();
  // Recorded in reverse order: a later-dated payment first, then an earlier one.
  const later = { id: 1, loan_id: 1, payment_date: '2026-02-08', amount: 2300, note: '', created_at: '' };
  const earlier = { id: 2, loan_id: 1, payment_date: '2026-01-20', amount: 1000, note: '', created_at: '' };
  const result = computeLoan(loan, [later, earlier], '2026-02-08');
  const [first, second] = result.payment_details;
  assert.equal(first.id, 2);
  assert.equal(first.payment_date, '2026-01-20');
  assert.equal(first.allocated_penalty, 0);
  assert.equal(first.allocated_base, 1000);
  assert.equal(second.id, 1);
  assert.equal(second.payment_date, '2026-02-08');
  // Base after Jan 20 payment is 10500; 10 days overdue by Feb 8 → 1000 penalty; 2300 = 1000 penalty + 1300 base.
  assert.equal(second.allocated_penalty, 1000);
  assert.equal(second.allocated_base, 1300);
  assert.equal(result.base_outstanding, 9200);
  assert.equal(result.penalty_outstanding, 0);
  assert.equal(result.outstanding, 9200);
});

test('backdated payments ignore later-dated payments when valued as of an earlier date', () => {
  const loan = makeLoan();
  const payments = [
    { id: 1, loan_id: 1, payment_date: '2026-01-20', amount: 1000, note: '', created_at: '' },
    { id: 2, loan_id: 1, payment_date: '2026-02-08', amount: 2300, note: '', created_at: '' },
  ];
  const asOfJan25 = computeLoan(loan, payments, '2026-01-25');
  assert.equal(asOfJan25.payment_details.length, 1);
  assert.equal(asOfJan25.outstanding, 10500);
  assert.equal(asOfJan25.status, 'active');
});

test('a loan with 0% interest has no interest charge', () => {
  const terms = calculateLoanTerms(makeLoan({ interest_rate: 0 }));
  assert.equal(terms.interest_amount, 0);
  assert.equal(terms.total_receivable, 10000);
  assert.equal(terms.weekly_installment, 2500);
});

test('round2 handles floating point values', () => {
  assert.equal(round2(1.005), 1.01);
  assert.equal(round2(2.675), 2.68);
  assert.equal(round2(0), 0);
  assert.equal(round2(-3.333), -3.33);
});

test('buildSchedule creates one row per week ending on the due date and summing to the total', () => {
  const loan = makeLoan({ principal: 10000, term_weeks: 4 });
  const schedule = buildSchedule(loan, 0);
  assert.equal(schedule.length, 4);
  assert.equal(schedule[0].due_date, '2026-01-08');
  assert.equal(schedule[1].due_date, '2026-01-15');
  assert.equal(schedule[2].due_date, '2026-01-22');
  assert.equal(schedule[3].due_date, '2026-01-29');
  const sum = round2(schedule.reduce((acc, row) => acc + row.amount, 0));
  assert.equal(sum, 11500);
  assert.ok(schedule.every((row) => row.status === 'pending' && row.covered_amount === 0));
});

test('buildSchedule handles uneven installments so totals stay exact', () => {
  const loan = makeLoan({ principal: 10000, term_weeks: 3, due_date: '2026-01-22' });
  const schedule = buildSchedule(loan, 0);
  const sum = round2(schedule.reduce((acc, row) => acc + row.amount, 0));
  assert.equal(sum, 11500);
  assert.equal(schedule[2].amount, round2(11500 - schedule[0].amount - schedule[1].amount));
  assert.equal(schedule[2].due_date, '2026-01-22');
});

test('buildSchedule marks installments covered and partially covered', () => {
  const loan = makeLoan();
  const schedule = buildSchedule(loan, 4000);
  assert.equal(schedule[0].status, 'paid');
  assert.equal(schedule[0].covered_amount, 2875);
  assert.equal(schedule[1].status, 'partial');
  assert.equal(schedule[1].covered_amount, 1125);
  assert.equal(schedule[2].status, 'pending');
  assert.equal(schedule[3].status, 'pending');
});
