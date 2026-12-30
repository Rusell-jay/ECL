'use strict';

const {
  currentMonth,
  monthStart,
  monthEnd,
  monthLabel,
  shortMonthLabel,
  addDays,
  diffDays,
  addMonths,
  formatDateLong,
} = require('./dates');
const { computeLoan, calculateLoanTerms, round2 } = require('./loan-engine');

const LOAN_RELATED_CATEGORY = 'Loan-related expense';

function groupPaymentsByLoan(payments) {
  const map = new Map();
  for (const payment of payments) {
    if (!map.has(payment.loan_id)) map.set(payment.loan_id, []);
    map.get(payment.loan_id).push(payment);
  }
  return map;
}

function inRange(date, start, end) {
  return date >= start && date <= end;
}

function stripLoanDetails(computed) {
  const { payment_details: _paymentDetails, ...rest } = computed;
  return rest;
}

function buildLinkedExpenseRows(loans) {
  return loans
    .filter((loan) => Number(loan.loan_expense) > 0)
    .map((loan) => ({
      id: `loan-${loan.id}`,
      expense_date: loan.loan_date,
      category: LOAN_RELATED_CATEGORY,
      description: `Loan expense for ${loan.borrower_name} (Loan #${String(loan.id).padStart(4, '0')})`,
      amount: round2(loan.loan_expense),
      source: 'loan',
      loan_id: loan.id,
      borrower_name: loan.borrower_name,
      created_at: loan.created_at,
    }));
}

function buildAllExpenseRows(loans, expenses) {
  const manual = expenses.map((expense) => ({
    ...expense,
    amount: round2(expense.amount),
    source: 'manual',
    loan_id: null,
    borrower_name: null,
  }));
  const linked = buildLinkedExpenseRows(loans);
  return [...manual, ...linked].sort(
    (a, b) =>
      b.expense_date.localeCompare(a.expense_date) ||
      String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')) ||
      String(b.id).localeCompare(String(a.id)),
  );
}

function buildMonthlyReport({ loans, payments, expenses }, month, today) {
  const periodStart = monthStart(month);
  const periodEnd = monthEnd(month);
  const asOf = periodEnd < today ? periodEnd : today;
  const paymentsByLoan = groupPaymentsByLoan(payments);

  const computedByLoanId = new Map();
  for (const loan of loans) {
    computedByLoanId.set(
      loan.id,
      computeLoan(loan, paymentsByLoan.get(loan.id) ?? [], asOf),
    );
  }

  const releasedLoans = [];
  for (const loan of loans) {
    if (!inRange(loan.loan_date, periodStart, periodEnd)) continue;
    releasedLoans.push(stripLoanDetails(computedByLoanId.get(loan.id)));
  }
  releasedLoans.sort(
    (a, b) => b.loan_date.localeCompare(a.loan_date) || b.id - a.id,
  );

  const loanReleasedSummary = releasedLoans.reduce(
    (acc, loan) => {
      acc.count += 1;
      acc.principal = round2(acc.principal + loan.principal);
      acc.interest = round2(acc.interest + loan.interest_amount);
      acc.total_receivable = round2(acc.total_receivable + loan.total_receivable);
      acc.loan_expenses = round2(acc.loan_expenses + round2(loan.loan_expense));
      return acc;
    },
    { count: 0, principal: 0, interest: 0, total_receivable: 0, loan_expenses: 0 },
  );

  const loanById = new Map(loans.map((loan) => [loan.id, loan]));

  // Payment allocations are calculated from each loan's replayed ledger.
  const allocationByPaymentId = new Map();
  for (const computed of computedByLoanId.values()) {
    for (const detail of computed.payment_details) {
      allocationByPaymentId.set(detail.id, detail);
    }
  }

  const monthPayments = [];
  for (const payment of payments) {
    if (!inRange(payment.payment_date, periodStart, periodEnd)) continue;
    const loan = loanById.get(payment.loan_id);
    if (!loan) continue;
    const allocation = allocationByPaymentId.get(payment.id);
    const allocatedPenalty = round2(allocation?.allocated_penalty ?? 0);
    const allocatedBase = round2(allocation?.allocated_base ?? 0);
    const terms = calculateLoanTerms(loan);
    const principalPortion =
      terms.total_receivable > 0
        ? round2((allocatedBase * terms.principal) / terms.total_receivable)
        : 0;
    const interestPortion = round2(allocatedBase - principalPortion);
    monthPayments.push({
      ...payment,
      amount: round2(payment.amount),
      borrower_name: loan.borrower_name,
      loan_date: loan.loan_date,
      due_date: loan.due_date,
      loan_principal: terms.principal,
      loan_total_receivable: terms.total_receivable,
      allocated_penalty: allocatedPenalty,
      allocated_base: allocatedBase,
      principal_portion: principalPortion,
      interest_portion: interestPortion,
    });
  }
  monthPayments.sort(
    (a, b) =>
      b.payment_date.localeCompare(a.payment_date) ||
      String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')) ||
      b.id - a.id,
  );

  const collectionSummary = monthPayments.reduce(
    (acc, payment) => {
      acc.count += 1;
      acc.total = round2(acc.total + payment.amount);
      acc.penalty = round2(acc.penalty + payment.allocated_penalty);
      acc.base = round2(acc.base + payment.allocated_base);
      acc.principal_portion = round2(acc.principal_portion + payment.principal_portion);
      acc.interest_portion = round2(acc.interest_portion + payment.interest_portion);
      return acc;
    },
    { count: 0, total: 0, penalty: 0, base: 0, principal_portion: 0, interest_portion: 0 },
  );

  const allExpenseRows = buildAllExpenseRows(loans, expenses);
  const monthExpenses = allExpenseRows
    .filter((expense) => inRange(expense.expense_date, periodStart, periodEnd))
    .sort(
      (a, b) =>
        b.expense_date.localeCompare(a.expense_date) ||
        String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')) ||
        String(b.id).localeCompare(String(a.id)),
    );

  const categoryMap = new Map();
  for (const expense of monthExpenses) {
    categoryMap.set(
      expense.category,
      round2((categoryMap.get(expense.category) ?? 0) + expense.amount),
    );
  }
  const byCategory = [...categoryMap.entries()]
    .map(([category, amount]) => ({ category, amount }))
    .sort((a, b) => b.amount - a.amount || a.category.localeCompare(b.category));

  const expenseSummary = monthExpenses.reduce(
    (acc, expense) => {
      acc.total = round2(acc.total + expense.amount);
      if (expense.source === 'loan') acc.loan_related = round2(acc.loan_related + expense.amount);
      else acc.manual = round2(acc.manual + expense.amount);
      return acc;
    },
    { total: 0, manual: 0, loan_related: 0 },
  );

  const portfolio = {
    as_of: asOf,
    outstanding: 0,
    outstanding_base: 0,
    outstanding_penalty: 0,
    overdue_outstanding: 0,
    active_count: 0,
    overdue_count: 0,
    paid_count: 0,
  };
  for (const computed of computedByLoanId.values()) {
    if (computed.loan_date > asOf) continue;
    if (computed.status === 'paid') {
      portfolio.paid_count += 1;
      continue;
    }
    portfolio.outstanding = round2(portfolio.outstanding + computed.outstanding);
    portfolio.outstanding_base = round2(portfolio.outstanding_base + computed.base_outstanding);
    portfolio.outstanding_penalty = round2(
      portfolio.outstanding_penalty + computed.penalty_outstanding,
    );
    if (computed.status === 'overdue') {
      portfolio.overdue_count += 1;
      portfolio.overdue_outstanding = round2(
        portfolio.overdue_outstanding + computed.outstanding,
      );
    } else {
      portfolio.active_count += 1;
    }
  }
  portfolio.open_count = portfolio.active_count + portfolio.overdue_count;
  portfolio.total_count =
    portfolio.active_count + portfolio.overdue_count + portfolio.paid_count;

  const netCashFlow = round2(
    collectionSummary.total - loanReleasedSummary.principal - expenseSummary.total,
  );

  return {
    month,
    label: monthLabel(month),
    period_start: periodStart,
    period_end: periodEnd,
    period_label: `${formatDateLong(periodStart)} – ${formatDateLong(periodEnd)}`,
    as_of: asOf,
    is_current_month: month === currentMonth(today),
    is_future_month: periodStart > today,
    loans_released: {
      ...loanReleasedSummary,
      items: releasedLoans,
    },
    collections: {
      ...collectionSummary,
      items: monthPayments,
    },
    expenses: {
      ...expenseSummary,
      by_category: byCategory,
      items: monthExpenses,
    },
    net_cash_flow: netCashFlow,
    portfolio,
  };
}

function buildEnrichedPayments({ loans, payments }, asOf) {
  const paymentsByLoan = groupPaymentsByLoan(payments);
  const loanById = new Map(loans.map((loan) => [loan.id, loan]));
  const computedByLoanId = new Map();
  for (const loan of loans) {
    computedByLoanId.set(
      loan.id,
      computeLoan(loan, paymentsByLoan.get(loan.id) ?? [], asOf),
    );
  }
  const allocationByPaymentId = new Map();
  for (const computed of computedByLoanId.values()) {
    for (const detail of computed.payment_details) {
      allocationByPaymentId.set(detail.id, detail);
    }
  }

  return payments
    .map((payment) => {
      const loan = loanById.get(payment.loan_id);
      if (!loan) return null;
      const allocation = allocationByPaymentId.get(payment.id);
      const allocatedPenalty = round2(allocation?.allocated_penalty ?? 0);
      const allocatedBase = round2(allocation?.allocated_base ?? 0);
      const terms = calculateLoanTerms(loan);
      const principalPortion =
        terms.total_receivable > 0
          ? round2((allocatedBase * terms.principal) / terms.total_receivable)
          : 0;
      return {
        ...payment,
        amount: round2(payment.amount),
        borrower_name: loan.borrower_name,
        loan_date: loan.loan_date,
        due_date: loan.due_date,
        loan_status: computedByLoanId.get(loan.id)?.status ?? 'paid',
        loan_principal: terms.principal,
        loan_total_receivable: terms.total_receivable,
        allocated_penalty: allocatedPenalty,
        allocated_base: allocatedBase,
        principal_portion: principalPortion,
        interest_portion: round2(allocatedBase - principalPortion),
      };
    })
    .filter(Boolean)
    .sort(
      (a, b) =>
        b.payment_date.localeCompare(a.payment_date) ||
        String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')) ||
        b.id - a.id,
    );
}

function buildTrend(raw, today, count = 6, endMonth = null) {
  const end = endMonth || currentMonth(today);
  const months = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    months.push(addMonths(end, -i));
  }
  return months.map((month) => {
    const report = buildMonthlyReport(raw, month, today);
    return {
      month,
      label: monthLabel(month),
      short_label: shortMonthLabel(month),
      principal_released: report.loans_released.principal,
      interest_charged: report.loans_released.interest,
      loans_released_count: report.loans_released.count,
      collections: report.collections.total,
      principal_collected: report.collections.principal_portion,
      interest_earned: report.collections.interest_portion,
      penalties_collected: report.collections.penalty,
      expenses: report.expenses.total,
      net_cash_flow: report.net_cash_flow,
      outstanding: report.portfolio.outstanding,
      is_current_month: report.is_current_month,
    };
  });
}

function buildDashboard(raw, today) {
  const { loans, payments, expenses } = raw;
  const paymentsByLoan = groupPaymentsByLoan(payments);
  const computedLoans = loans.map((loan) =>
    computeLoan(loan, paymentsByLoan.get(loan.id) ?? [], today),
  );

  const month = currentMonth(today);
  const monthStartDate = monthStart(month);
  const monthEndDate = monthEnd(month);

  const openLoans = computedLoans.filter((loan) => loan.status !== 'paid');
  const overdueLoans = computedLoans.filter((loan) => loan.status === 'overdue');
  const activeLoans = computedLoans.filter((loan) => loan.status === 'active');
  const paidLoans = computedLoans.filter((loan) => loan.status === 'paid');

  const totalOutstanding = round2(
    openLoans.reduce((sum, loan) => round2(sum + loan.outstanding), 0),
  );
  const overdueOutstanding = round2(
    overdueLoans.reduce((sum, loan) => round2(sum + loan.outstanding), 0),
  );
  const baseOutstanding = round2(
    openLoans.reduce((sum, loan) => round2(sum + loan.base_outstanding), 0),
  );
  const penaltyOutstanding = round2(
    openLoans.reduce((sum, loan) => round2(sum + loan.penalty_outstanding), 0),
  );

  const releasedThisMonthLoans = loans.filter((loan) =>
    inRange(loan.loan_date, monthStartDate, monthEndDate),
  );
  const releasedThisMonthPrincipal = round2(
    releasedThisMonthLoans.reduce((sum, loan) => round2(sum + loan.principal), 0),
  );
  const paymentsThisMonth = payments.filter((payment) =>
    inRange(payment.payment_date, monthStartDate, monthEndDate),
  );
  const collectedThisMonth = round2(
    paymentsThisMonth.reduce((sum, payment) => round2(sum + payment.amount), 0),
  );

  const allExpenseRows = buildAllExpenseRows(loans, expenses);
  const expensesThisMonth = round2(
    allExpenseRows
      .filter((expense) => inRange(expense.expense_date, monthStartDate, monthEndDate))
      .reduce((sum, expense) => round2(sum + expense.amount), 0),
  );
  const expensesAllTime = round2(
    allExpenseRows.reduce((sum, expense) => round2(sum + expense.amount), 0),
  );

  const upcoming = activeLoans
    .slice()
    .sort((a, b) => a.due_date.localeCompare(b.due_date) || b.outstanding - a.outstanding)
    .map((loan) => ({
      ...loan,
      due_in_days: diffDays(loan.due_date, today),
    }));
  const dueSoonCount = upcoming.filter((loan) => loan.due_in_days <= 7).length;

  const overdue = overdueLoans
    .slice()
    .sort((a, b) => b.days_overdue - a.days_overdue || b.outstanding - a.outstanding);

  const loanById = new Map(loans.map((loan) => [loan.id, loan]));
  const recentPayments = payments
    .slice()
    .sort(
      (a, b) =>
        b.payment_date.localeCompare(a.payment_date) ||
        String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')) ||
        b.id - a.id,
    )
    .slice(0, 6)
    .map((payment) => ({
      ...payment,
      borrower_name: loanById.get(payment.loan_id)?.borrower_name ?? 'Unknown borrower',
      loan_status: computedLoans.find((loan) => loan.id === payment.loan_id)?.status ?? 'paid',
    }));

  const totalCollectedAllTime = round2(
    payments.reduce((sum, payment) => round2(sum + payment.amount), 0),
  );
  const totalPrincipalReleased = round2(
    loans.reduce((sum, loan) => round2(sum + loan.principal), 0),
  );

  // Split every collected payment into principal and interest using the same
  // proportional allocation as the monthly report.
  let totalPrincipalCollected = 0;
  let totalInterestEarned = 0;
  for (const loan of computedLoans) {
    for (const detail of loan.payment_details) {
      const principalPortion = loan.total_receivable > 0
        ? round2((detail.allocated_base * loan.principal) / loan.total_receivable)
        : 0;
      totalPrincipalCollected = round2(totalPrincipalCollected + principalPortion);
      totalInterestEarned = round2(
        totalInterestEarned + round2(detail.allocated_base - principalPortion),
      );
    }
  }
  const moneyLent = round2(Math.max(0, totalPrincipalReleased - totalPrincipalCollected));

  // Money overview: all money collected minus all recorded expenses.
  const remainingMoney = round2(totalCollectedAllTime - expensesAllTime);
  const remainingThisMonth = round2(collectedThisMonth - expensesThisMonth);

  const trend = buildTrend(raw, today, 6);
  const currentTrend = trend.find((item) => item.month === month);

  return {
    as_of: today,
    month,
    month_label: monthLabel(month),
    data_as_of_label: formatDateLong(today),
    summary: {
      outstanding: totalOutstanding,
      base_outstanding: baseOutstanding,
      penalty_outstanding: penaltyOutstanding,
      overdue_outstanding: overdueOutstanding,
      open_count: openLoans.length,
      active_count: activeLoans.length,
      overdue_count: overdueLoans.length,
      paid_count: paidLoans.length,
      total_loans: loans.length,
      collected_this_month: collectedThisMonth,
      collected_this_month_count: paymentsThisMonth.length,
      released_this_month_principal: releasedThisMonthPrincipal,
      released_this_month_count: releasedThisMonthLoans.length,
      expenses_this_month: expensesThisMonth,
      expenses_all_time: expensesAllTime,
      due_soon_count: dueSoonCount,
      total_collected_all_time: totalCollectedAllTime,
      total_principal_released: totalPrincipalReleased,
      total_capital: totalPrincipalReleased,
      money_lent: moneyLent,
      total_interest_earned: totalInterestEarned,
      remaining_money: remainingMoney,
      remaining_this_month: remainingThisMonth,
      interest_earned_this_month: currentTrend ? currentTrend.interest_earned : 0,
      interest_charged_this_month: currentTrend ? currentTrend.interest_charged : 0,
    },
    trend,
    upcoming: upcoming.slice(0, 6),
    overdue: overdue.slice(0, 6),
    recent_payments: recentPayments,
  };
}

module.exports = {
  LOAN_RELATED_CATEGORY,
  groupPaymentsByLoan,
  buildLinkedExpenseRows,
  buildAllExpenseRows,
  buildMonthlyReport,
  buildEnrichedPayments,
  buildTrend,
  buildDashboard,
  stripLoanDetails,
};
