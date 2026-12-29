'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_INTEREST_RATE,
  DEFAULT_PAYMENT_FREQUENCY,
  DEFAULT_PENALTY_PER_DAY,
  DEFAULT_TERM_WEEKS,
  round2,
  calculateLoanTerms,
  computeLoan,
  buildSchedule,
  summarizeSchedule,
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
    payment_frequency: 'weekly',
    penalty_per_day: 100,
    loan_expense: 0,
    notes: '',
    ...overrides,
  };
}

test('defaults match the ECL rules (15% weekly interest, ₱100/day penalty, 4-week term, weekly payments)', () => {
  assert.equal(DEFAULT_INTEREST_RATE, 15);
  assert.equal(DEFAULT_PENALTY_PER_DAY, 100);
  assert.equal(DEFAULT_TERM_WEEKS, 4);
  assert.equal(DEFAULT_PAYMENT_FREQUENCY, 'weekly');
});

test('calculateLoanTerms charges weekly interest, total, and weekly installment', () => {
  const terms = calculateLoanTerms(makeLoan());
  assert.equal(terms.principal, 10000);
  assert.equal(terms.weekly_interest, 1500);
  assert.equal(terms.interest_amount, 6000);
  assert.equal(terms.total_receivable, 16000);
  assert.equal(terms.weekly_installment, 4000);
  assert.equal(terms.payment_frequency, 'weekly');
  assert.equal(terms.installment_count, 4);
  assert.equal(terms.installment_amount, 4000);
  assert.equal(terms.penalty_per_day, 100);
});

test('weekly interest matches the ₱15,000 at 12% for 5 weeks example', () => {
  const terms = calculateLoanTerms(
    makeLoan({ principal: 15000, interest_rate: 12, term_weeks: 5 }),
  );
  assert.equal(terms.weekly_interest, 1800);
  assert.equal(terms.interest_amount, 9000);
  assert.equal(terms.total_receivable, 24000);
  assert.equal(terms.weekly_installment, 4800);
  assert.equal(terms.installment_count, 5);
  assert.equal(terms.installment_amount, 4800);
});

test('calculateLoanTerms supports monthly installments', () => {
  const terms = calculateLoanTerms(
    makeLoan({ principal: 15000, interest_rate: 12, term_weeks: 5, payment_frequency: 'monthly' }),
  );
  assert.equal(terms.weekly_interest, 1800);
  assert.equal(terms.interest_amount, 9000);
  assert.equal(terms.total_receivable, 24000);
  assert.equal(terms.payment_frequency, 'monthly');
  assert.equal(terms.installment_count, 2); // ceil(5 weeks / 4)
  assert.equal(terms.installment_amount, 12000);
  assert.equal(terms.weekly_installment, 4800); // kept for compatibility
});

test('calculateLoanTerms rounds weekly interest to centavos before multiplying', () => {
  const terms = calculateLoanTerms(makeLoan({ principal: 1234.56, term_weeks: 3 }));
  assert.equal(terms.weekly_interest, 185.18);
  assert.equal(terms.interest_amount, 555.54);
  assert.equal(terms.total_receivable, 1790.1);
  assert.equal(terms.weekly_installment, 596.7);
});

test('a current loan has no penalty and is active', () => {
  const loan = makeLoan();
  const result = computeLoan(loan, [], '2026-01-20');
  assert.equal(result.status, 'active');
  assert.equal(result.days_overdue, 0);
  assert.equal(result.base_outstanding, 16000);
  assert.equal(result.penalty_outstanding, 0);
  assert.equal(result.outstanding, 16000);
  assert.equal(result.base_paid, 0);
  assert.equal(result.overpaid, false);
});

test('no penalty is charged on the due date itself', () => {
  const result = computeLoan(makeLoan(), [], '2026-01-29');
  assert.equal(result.status, 'active');
  assert.equal(result.days_overdue, 0);
  assert.equal(result.penalty_outstanding, 0);
  assert.equal(result.outstanding, 16000);
});

test('penalty accrues at ₱100 per calendar day after the due date', () => {
  const result = computeLoan(makeLoan(), [], '2026-02-08'); // 10 days after Jan 29
  assert.equal(result.status, 'overdue');
  assert.equal(result.days_overdue, 10);
  assert.equal(result.penalty_outstanding, 1000);
  assert.equal(result.penalty_accrued, 1000);
  assert.equal(result.outstanding, 17000);
  assert.equal(result.base_outstanding, 16000);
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
  assert.equal(result.base_outstanding, 14500);
  assert.equal(result.outstanding, 14500);
  assert.equal(result.paid_total, 2500);
  assert.equal(result.base_paid, 1500);
  assert.equal(result.status, 'overdue'); // still past the due date with a balance
});

test('a payment recorded on the due date reduces the balance without penalty', () => {
  const result = computeLoan(
    makeLoan(),
    [{ id: 1, loan_id: 1, payment_date: '2026-01-29', amount: 4000, note: '', created_at: '' }],
    '2026-01-29',
  );
  assert.equal(result.penalty_outstanding, 0);
  assert.equal(result.base_outstanding, 12000);
  assert.equal(result.paid_total, 4000);
  assert.equal(result.status, 'active');
});

test('full settlement including accrued penalties marks the loan paid', () => {
  const payments = [
    { id: 1, loan_id: 1, payment_date: '2026-02-03', amount: 16500, note: '', created_at: '' }, // 5 days late → 500 penalty
  ];
  const result = computeLoan(makeLoan(), payments, '2026-03-15');
  const detail = result.payment_details[0];
  assert.equal(detail.allocated_penalty, 500);
  assert.equal(detail.allocated_base, 16000);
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
  // 500 penalty paid first, then 11000 to base → 5000 base remains, no penalty left on that date.
  assert.equal(result.payment_details[0].allocated_penalty, 500);
  assert.equal(result.payment_details[0].allocated_base, 11000);
  assert.equal(result.base_outstanding, 5000);
  assert.equal(result.penalty_outstanding, 0);
  assert.equal(result.status, 'overdue');
  assert.equal(result.outstanding, 5000);

  // Two days later the remaining base starts accruing penalties again.
  const later = computeLoan(makeLoan(), payments, '2026-02-05');
  assert.equal(later.penalty_outstanding, 200);
  assert.equal(later.outstanding, 5200);
  assert.equal(later.days_overdue, 7);
});

test('payments after full settlement do not accrue penalties and are flagged as overpaid', () => {
  const payments = [
    { id: 1, loan_id: 1, payment_date: '2026-01-29', amount: 16000, note: '', created_at: '' },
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
  // Base after Jan 20 payment is 15000; 10 days overdue by Feb 8 → 1000 penalty; 2300 = 1000 penalty + 1300 base.
  assert.equal(second.allocated_penalty, 1000);
  assert.equal(second.allocated_base, 1300);
  assert.equal(result.base_outstanding, 13700);
  assert.equal(result.penalty_outstanding, 0);
  assert.equal(result.outstanding, 13700);
});

test('backdated payments ignore later-dated payments when valued as of an earlier date', () => {
  const loan = makeLoan();
  const payments = [
    { id: 1, loan_id: 1, payment_date: '2026-01-20', amount: 1000, note: '', created_at: '' },
    { id: 2, loan_id: 1, payment_date: '2026-02-08', amount: 2300, note: '', created_at: '' },
  ];
  const asOfJan25 = computeLoan(loan, payments, '2026-01-25');
  assert.equal(asOfJan25.payment_details.length, 1);
  assert.equal(asOfJan25.outstanding, 15000);
  assert.equal(asOfJan25.status, 'active');
});

test('a loan with 0% interest has no interest charge', () => {
  const terms = calculateLoanTerms(makeLoan({ interest_rate: 0 }));
  assert.equal(terms.weekly_interest, 0);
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
  assert.deepEqual(schedule.map((row) => row.amount), [4000, 4000, 4000, 4000]);
  assert.deepEqual(schedule.map((row) => row.remaining_amount), [4000, 4000, 4000, 4000]);
  const sum = round2(schedule.reduce((acc, row) => acc + row.amount, 0));
  assert.equal(sum, 16000);
  assert.ok(schedule.every((row) => row.status === 'pending' && row.covered_amount === 0));
});

test('buildSchedule handles uneven weekly installments so totals stay exact', () => {
  const loan = makeLoan({ principal: 10000, term_weeks: 3, due_date: '2026-01-22' });
  const schedule = buildSchedule(loan, 0);
  const sum = round2(schedule.reduce((acc, row) => acc + row.amount, 0));
  assert.equal(sum, 14500);
  assert.equal(schedule[0].amount, 4833.33);
  assert.equal(schedule[2].amount, round2(14500 - schedule[0].amount - schedule[1].amount));
  assert.equal(schedule[2].amount, 4833.34);
  assert.equal(schedule[2].due_date, '2026-01-22');
});

test('buildSchedule marks installments paid and partially paid', () => {
  const loan = makeLoan();
  const schedule = buildSchedule(loan, 5600);
  assert.equal(schedule[0].status, 'paid');
  assert.equal(schedule[0].covered_amount, 4000);
  assert.equal(schedule[0].remaining_amount, 0);
  assert.equal(schedule[1].status, 'partial');
  assert.equal(schedule[1].covered_amount, 1600);
  assert.equal(schedule[1].remaining_amount, 2400);
  assert.equal(schedule[2].status, 'pending');
  assert.equal(schedule[3].status, 'pending');
});

test('buildSchedule builds monthly installments by calendar month and ends on the due date', () => {
  const loan = makeLoan({
    principal: 10000,
    term_weeks: 8,
    payment_frequency: 'monthly',
    loan_date: '2026-01-31',
    due_date: '2026-03-28',
  });
  const schedule = buildSchedule(loan, 0);
  assert.equal(schedule.length, 2);
  assert.equal(schedule[0].due_date, '2026-02-28'); // clamped to end of February
  assert.equal(schedule[1].due_date, '2026-03-28'); // final installment = loan due date
  assert.deepEqual(schedule.map((row) => row.amount), [11000, 11000]);
  assert.equal(schedule[0].remaining_amount, 11000);
});

test('buildSchedule spreads monthly rounding remainders to the final installment', () => {
  const loan = makeLoan({
    principal: 100,
    interest_rate: 0,
    term_weeks: 9,
    payment_frequency: 'monthly',
    loan_date: '2026-01-01',
    due_date: '2026-03-05',
  });
  const schedule = buildSchedule(loan, 0);
  assert.equal(schedule.length, 3);
  assert.deepEqual(schedule.map((row) => row.due_date), ['2026-02-01', '2026-03-01', '2026-03-05']);
  assert.deepEqual(schedule.map((row) => row.amount), [33.33, 33.33, 33.34]);
  assert.equal(round2(schedule.reduce((sum, row) => sum + row.amount, 0)), 100);
});

test('summarizeSchedule reports paid counts, remaining amount, and the next unpaid installment', () => {
  const loan = makeLoan();
  const schedule = buildSchedule(loan, 5600);
  const summary = summarizeSchedule(schedule);
  assert.equal(summary.total_installments, 4);
  assert.equal(summary.paid_count, 1);
  assert.equal(summary.partial_count, 1);
  assert.equal(summary.pending_count, 2);
  assert.equal(summary.paid_amount, 5600);
  assert.equal(summary.remaining_amount, 10400);
  assert.equal(summary.next_installment.installment_no, 2);
  assert.equal(summary.next_installment.remaining_amount, 2400);
});
