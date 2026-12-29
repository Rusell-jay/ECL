'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  peso,
  parseNumeric,
  validateLoan,
  validatePayment,
  validateExpense,
  resolveMonth,
} = require('../src/validation');

const TODAY = '2026-06-15';

function baseLoan(overrides = {}) {
  return {
    id: 1,
    borrower_name: 'Maria Santos',
    loan_date: '2026-06-01',
    due_date: '2026-07-01',
    principal: 10000,
    interest_rate: 15,
    term_weeks: 4,
    penalty_per_day: 100,
    loan_expense: 0,
    notes: '',
    ...overrides,
  };
}

test('peso formats amounts and parseNumeric tolerates peso signs, commas, spaces and percent signs', () => {
  assert.equal(peso(10500), '₱10,500.00');
  assert.equal(peso('1234.5'), '₱1,234.50');
  assert.equal(parseNumeric('₱10,500.50'), 10500.5);
  assert.equal(parseNumeric(' 15 % '), 15);
  assert.equal(parseNumeric(42), 42);
  assert.ok(Number.isNaN(parseNumeric('abc')));
  assert.ok(Number.isNaN(parseNumeric('')));
  assert.ok(Number.isNaN(parseNumeric('1.2.3')));
});

test('validateLoan accepts a minimal loan and applies defaults (15% weekly rate, 4-week term, weekly payments)', () => {
  const result = validateLoan(
    {
      borrower_name: '  Maria   Santos ',
      loan_date: '2026-06-01',
      due_date: '2026-06-29',
      principal: '₱10,000',
    },
    { today: TODAY },
  );
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, {
    borrower_name: 'Maria Santos',
    loan_date: '2026-06-01',
    due_date: '2026-06-29',
    principal: 10000,
    interest_rate: 15,
    term_weeks: 4,
    payment_frequency: 'weekly',
    penalty_per_day: 100,
    loan_expense: 0,
    notes: '',
  });
});

test('validateLoan accepts weekly or monthly payment frequency and rejects anything else', () => {
  const base = {
    borrower_name: 'Maria Santos',
    loan_date: '2026-06-01',
    due_date: '2026-06-29',
    principal: 10000,
  };
  const monthly = validateLoan({ ...base, payment_frequency: ' Monthly ' }, { today: TODAY });
  assert.equal(monthly.ok, true);
  assert.equal(monthly.value.payment_frequency, 'monthly');
  const weekly = validateLoan({ ...base, payment_frequency: 'weekly' }, { today: TODAY });
  assert.equal(weekly.ok, true);
  assert.equal(weekly.value.payment_frequency, 'weekly');
  const bad = validateLoan({ ...base, payment_frequency: 'biweekly' }, { today: TODAY });
  assert.equal(bad.ok, false);
  assert.equal(bad.errors.payment_frequency, 'Select weekly or monthly payments.');
});

test('validateLoan treats blank rate/term/expense fields as defaults and rounds to centavos', () => {
  const result = validateLoan(
    {
      borrower_name: 'Jose Reyes',
      loan_date: '2026-06-01',
      due_date: '2026-06-29',
      principal: '123.456',
      interest_rate: '',
      term_weeks: '',
      loan_expense: '25.555',
      notes: '  reloan  ',
    },
    { today: TODAY },
  );
  assert.equal(result.ok, true);
  assert.equal(result.value.principal, 123.46);
  assert.equal(result.value.interest_rate, 15);
  assert.equal(result.value.term_weeks, 4);
  assert.equal(result.value.loan_expense, 25.56);
  assert.equal(result.value.notes, 'reloan');
});

test('validateLoan reports every invalid field at once', () => {
  const result = validateLoan(
    {
      borrower_name: '   ',
      loan_date: '2026-06-20', // after today
      due_date: '2026-06-10', // before loan date
      principal: 0,
      interest_rate: 150,
      term_weeks: 2.5,
      loan_expense: -5,
      notes: 'x'.repeat(2001),
    },
    { today: TODAY },
  );
  assert.equal(result.ok, false);
  assert.deepEqual(Object.keys(result.errors).sort(), [
    'borrower_name',
    'due_date',
    'interest_rate',
    'loan_date',
    'loan_expense',
    'notes',
    'principal',
    'term_weeks',
  ]);
  assert.match(result.errors.loan_date, /future/);
  assert.match(result.errors.due_date, /earlier than the loan date/);
  assert.match(result.errors.interest_rate, /between 0% and 100%/);
  assert.match(result.errors.term_weeks, /whole number of weeks/);
});

test('validateLoan rejects invalid dates and out-of-range numbers', () => {
  assert.equal(validateLoan({ borrower_name: 'A', loan_date: '2026-02-30', due_date: '2026-03-01', principal: 100 }, { today: TODAY }).errors.loan_date, 'Enter a valid loan date.');
  assert.equal(validateLoan({ borrower_name: 'A', loan_date: '2026-06-01', due_date: 'nope', principal: 100 }, { today: TODAY }).errors.due_date, 'Enter a valid due date.');
  assert.equal(validateLoan({ borrower_name: 'A', loan_date: '2026-06-01', due_date: '2026-06-29', principal: 'abc' }, { today: TODAY }).errors.principal, 'Enter a loan amount greater than zero.');
  assert.equal(validateLoan({ borrower_name: 'A', loan_date: '2026-06-01', due_date: '2026-06-29', principal: 100, interest_rate: -1 }, { today: TODAY }).errors.interest_rate, 'Interest rate must be between 0% and 100%.');
  assert.equal(validateLoan({ borrower_name: 'A', loan_date: '2026-06-01', due_date: '2026-06-29', principal: 100, term_weeks: 0 }, { today: TODAY }).errors.term_weeks, 'Term must be a whole number of weeks (1–520).');
  // A 0% loan and a 1-week loan are allowed.
  assert.equal(validateLoan({ borrower_name: 'A', loan_date: '2026-06-01', due_date: '2026-06-08', principal: 100, interest_rate: 0, term_weeks: 1 }, { today: TODAY }).ok, true);
});

test('validateLoan refuses a loan date later than an existing payment', () => {
  const result = validateLoan(
    { borrower_name: 'Maria', loan_date: '2026-06-05', due_date: '2026-07-03', principal: 5000 },
    { today: TODAY, existingPayments: [{ id: 1, payment_date: '2026-06-03', amount: 100 }] },
  );
  assert.equal(result.ok, false);
  assert.equal(result.errors.loan_date, 'Loan date cannot be later than a recorded payment.');
});

test('validatePayment accepts valid payments within the balance due', () => {
  const loan = baseLoan();
  const result = validatePayment(
    { payment_date: '2026-06-10', amount: '₱5,000', note: ' first installment ' },
    { today: TODAY, loan, existingPayments: [] },
  );
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, {
    loan_id: 1,
    payment_date: '2026-06-10',
    amount: 5000,
    note: 'first installment',
  });
});

test('validatePayment rejects bad dates, non-positive amounts and overpayments', () => {
  const loan = baseLoan();
  const opts = { today: TODAY, loan, existingPayments: [] };
  assert.equal(validatePayment({ payment_date: '2026-05-31', amount: 100 }, opts).errors.payment_date, 'Payment date cannot be earlier than the loan date.');
  assert.equal(validatePayment({ payment_date: '2026-06-16', amount: 100 }, opts).errors.payment_date, 'Payment date cannot be in the future.');
  assert.equal(validatePayment({ payment_date: '2026-06-10', amount: 0 }, opts).errors.amount, 'Enter a payment amount greater than zero.');
  const over = validatePayment({ payment_date: '2026-06-10', amount: 16000.01 }, opts);
  assert.equal(over.ok, false);
  assert.equal(over.errors.amount, 'Amount exceeds the ₱16,000.00 due on this date.');
  // Exactly the full balance is allowed.
  assert.equal(validatePayment({ payment_date: '2026-06-10', amount: 16000 }, opts).ok, true);
});

test('validatePayment includes accrued penalties in the maximum due and names the penalty', () => {
  const loan = baseLoan({ loan_date: '2026-05-01', due_date: '2026-05-29' });
  // 17 days overdue (May 30 – Jun 15) × ₱100 = ₱1,700 penalty on top of ₱16,000.
  const opts = { today: TODAY, loan, existingPayments: [] };
  const over = validatePayment({ payment_date: TODAY, amount: 17700.01 }, opts);
  assert.equal(over.ok, false);
  assert.equal(over.errors.amount, 'Amount exceeds the ₱17,700.00 due on this date (includes ₱1,700.00 penalty).');
  assert.equal(validatePayment({ payment_date: TODAY, amount: 17700 }, opts).ok, true);
  // A backdated payment before the due date sees no penalty.
  assert.equal(validatePayment({ payment_date: '2026-05-20', amount: 16000 }, opts).ok, true);
  assert.ok(validatePayment({ payment_date: '2026-05-20', amount: 16001 }, opts).errors.amount.startsWith('Amount exceeds the ₱16,000.00 due on this date.'));
});

test('validatePayment rejects payments on a settled loan and overpayments caused by later payments', () => {
  const loan = baseLoan();
  const settled = validatePayment(
    { payment_date: '2026-06-12', amount: 100 },
    { today: TODAY, loan, existingPayments: [{ id: 1, payment_date: '2026-06-05', amount: 16000 }] },
  );
  assert.equal(settled.ok, false);
  assert.equal(settled.errors.amount, 'This loan is already fully settled as of the selected payment date.');

  const backdated = validatePayment(
    { payment_date: '2026-06-05', amount: 100 },
    { today: TODAY, loan, existingPayments: [{ id: 1, payment_date: '2026-06-12', amount: 16000 }] },
  );
  assert.equal(backdated.ok, false);
  assert.equal(
    backdated.errors.amount,
    'This payment would overpay the loan once later recorded payments are considered. Reduce the amount or adjust the later payment first.',
  );
});

test('validatePayment ignores the payment being edited via excludePaymentId', () => {
  const loan = baseLoan();
  const result = validatePayment(
    { payment_date: '2026-06-12', amount: 11000 },
    {
      today: TODAY,
      loan,
      existingPayments: [{ id: 7, payment_date: '2026-06-12', amount: 16000 }],
      excludePaymentId: 7,
    },
  );
  assert.equal(result.ok, true);
  assert.equal(result.value.amount, 11000);
});

test('validatePayment requires a loan', () => {
  const result = validatePayment({ payment_date: TODAY, amount: 100 }, { today: TODAY });
  assert.equal(result.ok, false);
  assert.equal(result.errors.loan, 'Select a loan first.');
});

test('validateExpense normalizes text and validates date, category, description and amount', () => {
  const ok = validateExpense(
    { expense_date: '2026-06-14', category: '  Rent ', description: '  June   rent  ', amount: '3,000.005' },
    { today: TODAY },
  );
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value, {
    expense_date: '2026-06-14',
    category: 'Rent',
    description: 'June rent',
    amount: 3000.01,
  });

  const bad = validateExpense(
    { expense_date: '2026-06-16', category: ' ', description: '', amount: -1 },
    { today: TODAY },
  );
  assert.equal(bad.ok, false);
  assert.deepEqual(Object.keys(bad.errors).sort(), ['amount', 'category', 'description', 'expense_date']);
  assert.equal(bad.errors.expense_date, 'Expense date cannot be in the future.');
  assert.equal(bad.errors.category, 'Select an expense category.');
  assert.equal(bad.errors.description, 'Enter a short description.');
  assert.equal(bad.errors.amount, 'Enter an amount greater than zero.');
});

test('resolveMonth falls back to the default, accepts YYYY-MM and rejects malformed months', () => {
  assert.deepEqual(resolveMonth(undefined, '2026-06'), { ok: true, month: '2026-06', label: 'June 2026' });
  assert.deepEqual(resolveMonth('', '2026-06'), { ok: true, month: '2026-06', label: 'June 2026' });
  assert.deepEqual(resolveMonth('2026-01', '2026-06'), { ok: true, month: '2026-01', label: 'January 2026' });
  for (const bad of ['2026-13', '2026-00', '2026-1', '2026-6', 'June 2026', '2026-06-01']) {
    const result = resolveMonth(bad, '2026-06');
    assert.equal(result.ok, false, `expected ${bad} to be rejected`);
    assert.equal(result.error, 'Month must use the YYYY-MM format.');
  }
});
