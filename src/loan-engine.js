'use strict';

const { addDays, diffDays, todayISO } = require('./dates');

const DEFAULT_INTEREST_RATE = 15;
const DEFAULT_PENALTY_PER_DAY = 100;
const DEFAULT_TERM_WEEKS = 4;

function round2(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round((number + Number.EPSILON) * 100) / 100;
}

function calculateLoanTerms(loan) {
  const principal = round2(loan.principal);
  const interestRate = Number(loan.interest_rate);
  const termWeeks = Math.max(1, Math.trunc(Number(loan.term_weeks)));
  const penaltyPerDay = round2(loan.penalty_per_day ?? DEFAULT_PENALTY_PER_DAY);

  const interestAmount = round2((principal * interestRate) / 100);
  const totalReceivable = round2(principal + interestAmount);
  const weeklyInstallment = round2(totalReceivable / termWeeks);

  return {
    principal,
    interest_rate: interestRate,
    interest_amount: interestAmount,
    total_receivable: totalReceivable,
    term_weeks: termWeeks,
    weekly_installment: weeklyInstallment,
    penalty_per_day: penaltyPerDay,
  };
}

/**
 * Replays a loan's payment history in date order.
 *
 * Rules
 *  - Interest is charged once at release: principal x interest rate.
 *  - Total receivable = principal + interest.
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
 * Builds an indicative installment plan. The final installment lands on the loan's
 * due date; the schedule is informational and penalties apply only after that date.
 */
function buildSchedule(loan, basePaid = 0) {
  const terms = calculateLoanTerms(loan);
  const count = terms.term_weeks;
  const totalDays = Math.max(0, diffDays(loan.due_date, loan.loan_date));
  const weekly = terms.weekly_installment;

  const schedule = [];
  let cumulativeTarget = 0;

  for (let index = 1; index <= count; index += 1) {
    const amount =
      index === count ? round2(terms.total_receivable - cumulativeTarget) : weekly;
    const offsetDays = index === count ? totalDays : Math.round((totalDays * index) / count);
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
      due_date: addDays(loan.loan_date, offsetDays),
      amount,
      covered_amount: covered,
      status,
    });
  }

  return schedule;
}

module.exports = {
  DEFAULT_INTEREST_RATE,
  DEFAULT_PENALTY_PER_DAY,
  DEFAULT_TERM_WEEKS,
  round2,
  calculateLoanTerms,
  computeLoan,
  buildSchedule,
};
