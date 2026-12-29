'use strict';

const {
  isValidDateString,
  isValidMonthString,
  todayISO,
  currentMonth,
  monthLabel,
} = require('./dates');
const {
  DEFAULT_INTEREST_RATE,
  DEFAULT_PENALTY_PER_DAY,
  DEFAULT_TERM_WEEKS,
  round2,
  computeLoan,
} = require('./loan-engine');

const MAX_PRINCIPAL = 1_000_000_000;

function peso(value) {
  return `₱${Number(value || 0).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function parseNumeric(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value !== 'string') return NaN;
  const cleaned = value.trim().replace(/[₱,\s%]/g, '');
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(cleaned)) return NaN;
  return Number(cleaned);
}

function cleanText(value, maxLength) {
  if (value === null || value === undefined) return '';
  return String(value).trim().slice(0, maxLength);
}

function hasErrors(errors) {
  return Object.keys(errors).length > 0;
}

function validateLoan(body = {}, options = {}) {
  const today = options.today ?? todayISO();
  const existingPayments = options.existingPayments ?? [];
  const errors = {};

  const borrowerName = String(body.borrower_name ?? '').trim().replace(/\s+/g, ' ');
  if (!borrowerName) errors.borrower_name = 'Borrower name is required.';
  else if (borrowerName.length > 120) errors.borrower_name = 'Borrower name must be 120 characters or fewer.';

  const loanDate = String(body.loan_date ?? '').trim();
  if (!isValidDateString(loanDate)) errors.loan_date = 'Enter a valid loan date.';
  else if (loanDate > today) errors.loan_date = 'Loan date cannot be in the future.';

  const dueDate = String(body.due_date ?? '').trim();
  if (!isValidDateString(dueDate)) errors.due_date = 'Enter a valid due date.';
  else if (isValidDateString(loanDate) && dueDate < loanDate) {
    errors.due_date = 'Due date cannot be earlier than the loan date.';
  }

  const rawPrincipal = parseNumeric(body.principal);
  let principal = NaN;
  if (!Number.isFinite(rawPrincipal) || rawPrincipal <= 0) {
    errors.principal = 'Enter a loan amount greater than zero.';
  } else if (rawPrincipal > MAX_PRINCIPAL) {
    errors.principal = 'Loan amount is too large.';
  } else {
    principal = round2(rawPrincipal);
    if (principal <= 0) errors.principal = 'Enter a loan amount of at least ₱0.01.';
  }

  const rawRate =
    body.interest_rate === undefined || body.interest_rate === null || body.interest_rate === ''
      ? DEFAULT_INTEREST_RATE
      : parseNumeric(body.interest_rate);
  let interestRate = NaN;
  if (!Number.isFinite(rawRate) || rawRate < 0 || rawRate > 100) {
    errors.interest_rate = 'Interest rate must be between 0% and 100%.';
  } else {
    interestRate = Math.round(rawRate * 100) / 100;
  }

  const rawTerm =
    body.term_weeks === undefined || body.term_weeks === null || body.term_weeks === ''
      ? DEFAULT_TERM_WEEKS
      : parseNumeric(body.term_weeks);
  let termWeeks = NaN;
  if (!Number.isInteger(rawTerm) || rawTerm < 1 || rawTerm > 520) {
    errors.term_weeks = 'Term must be a whole number of weeks (1–520).';
  } else {
    termWeeks = rawTerm;
  }

  const rawFrequency = body.payment_frequency;
  let paymentFrequency = 'weekly';
  if (rawFrequency !== undefined && rawFrequency !== null && String(rawFrequency).trim() !== '') {
    const normalized = String(rawFrequency).trim().toLowerCase();
    if (normalized === 'weekly' || normalized === 'monthly') paymentFrequency = normalized;
    else errors.payment_frequency = 'Select weekly or monthly payments.';
  }

  const rawExpense =
    body.loan_expense === undefined || body.loan_expense === null || body.loan_expense === ''
      ? 0
      : parseNumeric(body.loan_expense);
  let loanExpense = 0;
  if (!Number.isFinite(rawExpense) || rawExpense < 0) {
    errors.loan_expense = 'Loan expense cannot be negative.';
  } else if (rawExpense > MAX_PRINCIPAL) {
    errors.loan_expense = 'Loan expense is too large.';
  } else {
    loanExpense = round2(rawExpense);
    if (loanExpense > 0 && loanExpense < 0.01) loanExpense = 0.01;
  }

  const notes = cleanText(body.notes, 2001);
  if (notes.length > 2000) errors.notes = 'Notes must be 2,000 characters or fewer.';

  if (isValidDateString(loanDate) && existingPayments.length > 0) {
    const earliestPayment = existingPayments
      .map((payment) => payment.payment_date)
      .sort()[0];
    if (loanDate > earliestPayment) {
      errors.loan_date = 'Loan date cannot be later than a recorded payment.';
    }
  }

  if (hasErrors(errors)) return { ok: false, errors };

  return {
    ok: true,
    value: {
      borrower_name: borrowerName,
      loan_date: loanDate,
      due_date: dueDate,
      principal,
      interest_rate: interestRate,
      term_weeks: termWeeks,
      payment_frequency: paymentFrequency,
      penalty_per_day: DEFAULT_PENALTY_PER_DAY,
      loan_expense: loanExpense,
      notes,
    },
  };
}

function validatePayment(body = {}, options = {}) {
  const today = options.today ?? todayISO();
  const loan = options.loan;
  const existingPayments = options.existingPayments ?? [];
  const excludePaymentId = options.excludePaymentId ?? null;
  const errors = {};

  if (!loan) {
    return { ok: false, errors: { loan: 'Select a loan first.' } };
  }

  const paymentDate = String(body.payment_date ?? '').trim();
  if (!isValidDateString(paymentDate)) errors.payment_date = 'Enter a valid payment date.';
  else if (paymentDate < loan.loan_date) errors.payment_date = 'Payment date cannot be earlier than the loan date.';
  else if (paymentDate > today) errors.payment_date = 'Payment date cannot be in the future.';

  const rawAmount = parseNumeric(body.amount);
  let amount = NaN;
  if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
    errors.amount = 'Enter a payment amount greater than zero.';
  } else if (rawAmount > MAX_PRINCIPAL) {
    errors.amount = 'Payment amount is too large.';
  } else {
    amount = round2(rawAmount);
    if (amount < 0.01) errors.amount = 'Enter a payment amount of at least ₱0.01.';
  }

  const note = cleanText(body.note, 501);
  if (note.length > 500) errors.note = 'Payment note must be 500 characters or fewer.';

  if (hasErrors(errors)) return { ok: false, errors };

  const otherPayments = existingPayments.filter((payment) => payment.id !== excludePaymentId);
  const asOfPaymentDate = computeLoan(loan, otherPayments, paymentDate);
  const maxOnDate = asOfPaymentDate.outstanding;

  if (asOfPaymentDate.overpaid) {
    return {
      ok: false,
      errors: {
        amount: 'Existing payments already exceed the amount due on this date. Adjust the payment dates first.',
      },
    };
  }

  if (maxOnDate <= 0) {
    return {
      ok: false,
      errors: {
        amount: 'This loan is already fully settled as of the selected payment date.',
      },
    };
  }

  if (amount > maxOnDate + 0.0001) {
    const hint = asOfPaymentDate.penalty_outstanding > 0
      ? ` (includes ${peso(asOfPaymentDate.penalty_outstanding)} penalty)`
      : '';
    return {
      ok: false,
      errors: {
        amount: `Amount exceeds the ${peso(maxOnDate)} due on this date${hint}.`,
      },
    };
  }

  const candidate = {
    id: excludePaymentId ?? Number.MAX_SAFE_INTEGER,
    loan_id: loan.id,
    payment_date: paymentDate,
    amount,
    note,
    created_at: new Date().toISOString(),
  };

  const combined = computeLoan(loan, [...otherPayments, candidate], today);
  if (combined.overpaid) {
    return {
      ok: false,
      errors: {
        amount:
          'This payment would overpay the loan once later recorded payments are considered. Reduce the amount or adjust the later payment first.',
      },
    };
  }

  return {
    ok: true,
    value: {
      loan_id: loan.id,
      payment_date: paymentDate,
      amount,
      note,
    },
  };
}

function validateExpense(body = {}, options = {}) {
  const today = options.today ?? todayISO();
  const errors = {};

  const expenseDate = String(body.expense_date ?? '').trim();
  if (!isValidDateString(expenseDate)) errors.expense_date = 'Enter a valid expense date.';
  else if (expenseDate > today) errors.expense_date = 'Expense date cannot be in the future.';

  const category = String(body.category ?? '').trim().replace(/\s+/g, ' ');
  if (!category) errors.category = 'Select an expense category.';
  else if (category.length > 60) errors.category = 'Category must be 60 characters or fewer.';

  const description = String(body.description ?? '').trim().replace(/\s+/g, ' ');
  if (!description) errors.description = 'Enter a short description.';
  else if (description.length > 300) errors.description = 'Description must be 300 characters or fewer.';

  const rawAmount = parseNumeric(body.amount);
  let amount = NaN;
  if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
    errors.amount = 'Enter an amount greater than zero.';
  } else if (rawAmount > MAX_PRINCIPAL) {
    errors.amount = 'Expense amount is too large.';
  } else {
    amount = round2(rawAmount);
    if (amount < 0.01) errors.amount = 'Enter an amount of at least ₱0.01.';
  }

  if (hasErrors(errors)) return { ok: false, errors };

  return {
    ok: true,
    value: {
      expense_date: expenseDate,
      category,
      description,
      amount,
    },
  };
}

function resolveMonth(value, fallback = currentMonth()) {
  if (value === undefined || value === null || value === '') {
    return { ok: true, month: fallback, label: monthLabel(fallback) };
  }
  if (!isValidMonthString(String(value))) {
    return { ok: false, error: 'Month must use the YYYY-MM format.' };
  }
  const month = String(value);
  return { ok: true, month, label: monthLabel(month) };
}

module.exports = {
  peso,
  parseNumeric,
  validateLoan,
  validatePayment,
  validateExpense,
  resolveMonth,
};
