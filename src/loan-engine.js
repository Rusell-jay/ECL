'use strict';

const { addDays, addMonthsIso, diffDays, todayISO } = require('./dates');

const DEFAULT_INTEREST_RATE = 15;
const DEFAULT_PENALTY_PER_DAY = 100;
const DEFAULT_TERM_WEEKS = 4;
const PAYMENT_FREQUENCIES = ['weekly', 'monthly'];
const DEFAULT_PAYMENT_FREQUENCY = 'weekly';

function round2(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round((number + Number.EPSILON) * 100) / 100;
}

function normalizePaymentFrequency(value, fallback = DEFAULT_PAYMENT_FREQUENCY) {
  const normalized = String(value ?? '').trim().toLowerCase();
  return PAYMENT_FREQUENCIES.includes(normalized) ? normalized : fallback;
}

function calculateLoanTerms(loan) {
  const principal = round2(loan.principal);
  const interestRate = Number(loan.interest_rate);
  const termWeeks = Math.max(1, Math.trunc(Number(loan.term_weeks)));
  const penaltyPerDay = round2(loan.penalty_per_day ?? DEFAULT_PENALTY_PER_DAY);
  const paymentFrequency = normalizePaymentFrequency(loan.payment_frequency);

  // The interest rate is charged per week on the principal.
  const weeklyInterest = round2((principal * interestRate) / 100);
  const interestAmount = round2(weeklyInterest * termWeeks);
  const totalReceivable = round2(principal + interestAmount);
  const weeklyInstallment = round2(totalReceivable / termWeeks);
  const installmentCount =
    paymentFrequency === 'monthly' ? Math.max(1, Math.ceil(termWeeks / 4)) : termWeeks;
  const installmentAmount = round2(totalReceivable / installmentCount);

  return {
    principal,
    interest_rate: interestRate,
    weekly_interest: weeklyInterest,
    interest_amount: interestAmount,
    total_receivable: totalReceivable,
    term_weeks: termWeeks,
    weekly_installment: weeklyInstallment,
    payment_frequency: paymentFrequency,
    installment_count: installmentCount,
    installment_amount: installmentAmount,
    penalty_per_day: penaltyPerDay,
  };
}

/**
 * Replays a loan's payment history in date order.
 *
 * Rules
 *  - Interest is charged weekly: principal x (weekly interest rate / 100) per week
 *    for the whole term.
 *  - Total receivable = principal + total weekly interest.
 *  - A penalty of penalty_per_day accrues for every calendar day after the due date
 *    while any principal/interest balance remains.
 *  - Payments are applied to outstanding penalties first, then to principal/interest.
 *  - Recording a payment automatically reduces the outstanding balance.
 */
function computeLoan(loan, payments = [], asOf = todayISO()) {
  const terms = calculateLoanTerms(loan);
  let baseOutstanding = terms.total_receivable;
  let penaltyOutstanding = 0;
  let penaltyAccruedTotal = 0;
  let penaltyCursor = loan.due_date;
  let overpaidAmount = 0;
  let appliedTotal = 0;

  const appliedPayments = payments
    .filter((payment) => payment.payment_date <= asOf)
    .slice()
    .sort(
      (a, b) =>
        a.payment_date.localeCompare(b.payment_date) ||
        (a.id ?? 0) - (b.id ?? 0) ||
        String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')),
    );

  const paymentDetails = [];

  for (const payment of appliedPayments) {
    const amount = round2(payment.amount);

    if (baseOutstanding > 0 && payment.payment_date > penaltyCursor) {
      const days = diffDays(payment.payment_date, penaltyCursor);
      const addedPenalty = round2(days * terms.penalty_per_day);
      penaltyOutstanding = round2(penaltyOutstanding + addedPenalty);
      penaltyAccruedTotal = round2(penaltyAccruedTotal + addedPenalty);
      penaltyCursor = payment.payment_date;
    }

    const toPenalty = round2(Math.min(amount, penaltyOutstanding));
    penaltyOutstanding = round2(penaltyOutstanding - toPenalty);

    const afterPenalty = round2(amount - toPenalty);
    const toBase = round2(Math.min(afterPenalty, baseOutstanding));
    baseOutstanding = round2(baseOutstanding - toBase);

    const excess = round2(afterPenalty - toBase);
    if (excess > 0) overpaidAmount = round2(overpaidAmount + excess);

    appliedTotal = round2(appliedTotal + toPenalty + toBase);

    paymentDetails.push({
      ...payment,
      amount,
      allocated_penalty: toPenalty,
      allocated_base: toBase,
      excess,
    });
  }

  if (baseOutstanding > 0 && asOf > penaltyCursor) {
    const days = diffDays(asOf, penaltyCursor);
    const addedPenalty = round2(days * terms.penalty_per_day);
    penaltyOutstanding = round2(penaltyOutstanding + addedPenalty);
    penaltyAccruedTotal = round2(penaltyAccruedTotal + addedPenalty);
    penaltyCursor = asOf;
  }

  const outstanding = round2(baseOutstanding + penaltyOutstanding);
  const isPaid = baseOutstanding <= 0 && penaltyOutstanding <= 0;
  const daysOverdue =
    baseOutstanding > 0 && asOf > loan.due_date ? diffDays(asOf, loan.due_date) : 0;
  const status = isPaid ? 'paid' : daysOverdue > 0 ? 'overdue' : 'active';
  const basePaid = round2(terms.total_receivable - baseOutstanding);
  const progress =
    terms.total_receivable > 0
      ? Math.min(1, Math.max(0, basePaid / terms.total_receivable))
      : 0;
  const recordedPaidTotal = round2(
    appliedPayments.reduce((sum, payment) => round2(sum + round2(payment.amount)), 0),
  );

  return {
    ...loan,
    ...terms,
    base_outstanding: baseOutstanding,
    penalty_outstanding: penaltyOutstanding,
    penalty_accrued: penaltyAccruedTotal,
    penalty_paid: round2(penaltyAccruedTotal - penaltyOutstanding),
    outstanding,
    paid_total: appliedTotal,
    recorded_paid_total: recordedPaidTotal,
    base_paid: basePaid,
    progress,
    status,
    days_overdue: daysOverdue,
    overpaid: overpaidAmount > 0,
    overpaid_amount: overpaidAmount,
    payment_details: paymentDetails,
  };
}

/**
 * Builds an installment plan for the loan's payment frequency (weekly or monthly).
 * Weekly installments are spread across the loan term; monthly installments step
 * calendar months from the loan date. Any rounding remainder lands on the final
 * installment, which always falls on the loan's due date. The schedule is
 * informational and penalties apply only after the due date.
 */
function buildSchedule(loan, basePaid = 0) {
  const terms = calculateLoanTerms(loan);
  const count = terms.installment_count;
  const installmentAmount = terms.installment_amount;
  const totalDays = Math.max(0, diffDays(loan.due_date, loan.loan_date));

  const schedule = [];
  let cumulativeTarget = 0;
  let previousDueDate = loan.loan_date;

  for (let index = 1; index <= count; index += 1) {
    const remainingBeforeFinal = round2(Math.max(0, terms.total_receivable - cumulativeTarget));
    const amount =
      index === count
        ? remainingBeforeFinal
        : round2(Math.min(installmentAmount, remainingBeforeFinal));

    let dueDate;
    if (terms.payment_frequency === 'monthly') {
      if (index === count) {
        dueDate = loan.due_date;
      } else {
        const stepped = addMonthsIso(loan.loan_date, index);
        dueDate = stepped > loan.due_date ? loan.due_date : stepped;
      }
    } else {
      const offsetDays = index === count ? totalDays : Math.round((totalDays * index) / count);
      dueDate = addDays(loan.loan_date, offsetDays);
    }
    if (dueDate < previousDueDate) dueDate = previousDueDate;
    previousDueDate = dueDate;

    const previousCumulative = cumulativeTarget;
    cumulativeTarget = round2(cumulativeTarget + Math.max(amount, 0));

    const covered = round2(
      Math.min(
        Math.max(amount, 0),
        Math.max(0, round2(basePaid - previousCumulative)),
      ),
    );

    let status = 'pending';
    if (covered > 0) status = 'partial';
    if (covered >= Math.max(amount, 0) - 0.0001) status = 'paid';

    schedule.push({
      installment_no: index,
      due_date: dueDate,
      amount,
      covered_amount: covered,
      remaining_amount: round2(Math.max(0, amount) - covered),
      status,
    });
  }

  return schedule;
}

/**
 * Summarizes an installment schedule: paid/partial/pending counts, amounts
 * collected and still due, plus the next installment that is not fully paid.
 */
function summarizeSchedule(schedule = []) {
  let paidCount = 0;
  let partialCount = 0;
  let pendingCount = 0;
  let paidAmount = 0;
  let remainingAmount = 0;
  let nextInstallment = null;

  for (const row of schedule) {
    if (row.status === 'paid') paidCount += 1;
    else if (row.status === 'partial') partialCount += 1;
    else pendingCount += 1;

    paidAmount = round2(paidAmount + (row.covered_amount ?? 0));
    remainingAmount = round2(remainingAmount + (row.remaining_amount ?? 0));

    if (!nextInstallment && row.status !== 'paid') {
      nextInstallment = row;
    }
  }

  return {
    total_installments: schedule.length,
    paid_count: paidCount,
    partial_count: partialCount,
    pending_count: pendingCount,
    paid_amount: paidAmount,
    remaining_amount: remainingAmount,
    next_installment: nextInstallment,
  };
}

module.exports = {
  DEFAULT_INTEREST_RATE,
  DEFAULT_PENALTY_PER_DAY,
  DEFAULT_TERM_WEEKS,
  PAYMENT_FREQUENCIES,
  DEFAULT_PAYMENT_FREQUENCY,
  round2,
  normalizePaymentFrequency,
  calculateLoanTerms,
  computeLoan,
  buildSchedule,
  summarizeSchedule,
};
