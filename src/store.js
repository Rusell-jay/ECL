'use strict';

const {
  todayISO,
  isValidDateString,
  isValidMonthString,
  currentMonth,
  monthStart,
  monthEnd,
  monthLabel,
  addDays,
} = require('./dates');
const {
  buildSchedule,
  computeLoan,
  normalizePaymentFrequency,
  round2,
  summarizeSchedule,
} = require('./loan-engine');
const {
  validateLoan,
  validatePayment,
  validateExpense,
  resolveMonth,
} = require('./validation');
const {
  buildAllExpenseRows,
  buildDashboard,
  buildEnrichedPayments,
  buildMonthlyReport,
  buildTrend,
  groupPaymentsByLoan,
  stripLoanDetails,
} = require('./reports');
const { AppError } = require('./errors');

function parsePositiveId(raw, label = 'record') {
  const id = Number(raw);
  if (!Number.isInteger(id) || id < 1) {
    throw new AppError(`Invalid ${label} ID.`, 400);
  }
  return id;
}

function matchesSearch(haystackParts, search) {
  const query = String(search ?? '').trim().toLowerCase();
  if (!query) return true;
  return haystackParts.join(' ').toLowerCase().includes(query);
}

function createStore(db) {
  function today() {
    return todayISO();
  }

  function rawLoans() {
    return db.prepare('SELECT * FROM loans ORDER BY loan_date DESC, id DESC').all();
  }

  function rawPayments() {
    return db.prepare('SELECT * FROM payments ORDER BY payment_date DESC, id DESC').all();
  }

  function rawExpenses() {
    return db.prepare('SELECT * FROM expenses ORDER BY expense_date DESC, id DESC').all();
  }

  function getRawData() {
    return {
      loans: rawLoans(),
      payments: rawPayments(),
      expenses: rawExpenses(),
    };
  }

  /**
   * Replaces the in-memory ledger with records read from the Excel database.
   * Called once at startup; explicit IDs are preserved so payment references
   * and sheet IDs stay stable across restarts.
   */
  function importData(data = {}) {
    const loans = Array.isArray(data.loans) ? data.loans : [];
    const payments = Array.isArray(data.payments) ? data.payments : [];
    const expenses = Array.isArray(data.expenses) ? data.expenses : [];
    const now = new Date().toISOString();

    const insertLoan = db.prepare(
      `INSERT INTO loans
        (id, borrower_name, loan_date, due_date, principal, interest_rate, term_weeks,
         payment_frequency, penalty_per_day, loan_expense, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertPayment = db.prepare(
      `INSERT INTO payments (id, loan_id, payment_date, amount, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertExpense = db.prepare(
      `INSERT INTO expenses (id, expense_date, category, description, amount, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );

    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('DELETE FROM payments; DELETE FROM expenses; DELETE FROM loans;');
      try {
        db.exec("DELETE FROM sqlite_sequence WHERE name IN ('loans', 'payments', 'expenses');");
      } catch {
        /* sqlite_sequence exists once the first row is inserted */
      }

      for (const loan of loans) {
        const createdAt = loan.created_at || now;
        insertLoan.run(
          loan.id,
          loan.borrower_name,
          loan.loan_date,
          loan.due_date,
          round2(loan.principal),
          Number(loan.interest_rate),
          Math.trunc(Number(loan.term_weeks)),
          normalizePaymentFrequency(loan.payment_frequency),
          round2(loan.penalty_per_day),
          round2(loan.loan_expense || 0),
          loan.notes || '',
          createdAt,
          loan.updated_at || createdAt,
        );
      }
      for (const payment of payments) {
        const createdAt = payment.created_at || now;
        insertPayment.run(
          payment.id,
          payment.loan_id,
          payment.payment_date,
          round2(payment.amount),
          payment.note || '',
          createdAt,
          payment.updated_at || createdAt,
        );
      }
      for (const expense of expenses) {
        const createdAt = expense.created_at || now;
        insertExpense.run(
          expense.id,
          expense.expense_date,
          expense.category,
          expense.description,
          round2(expense.amount),
          createdAt,
          expense.updated_at || createdAt,
        );
      }
      db.exec('COMMIT');
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* ignore rollback failure */
      }
      throw error;
    }

    return { loans: loans.length, payments: payments.length, expenses: expenses.length };
  }

  /** Months that have any loan, payment, or expense, plus the current month. */
  function listMonths() {
    const current = currentMonth(today());
    const months = new Set([current]);
    const queries = [
      'SELECT DISTINCT substr(loan_date, 1, 7) AS month FROM loans',
      'SELECT DISTINCT substr(payment_date, 1, 7) AS month FROM payments',
      'SELECT DISTINCT substr(expense_date, 1, 7) AS month FROM expenses',
    ];
    for (const sql of queries) {
      for (const row of db.prepare(sql).all()) {
        if (isValidMonthString(row.month)) months.add(row.month);
      }
    }
    const sorted = [...months].sort().reverse();
    return {
      current_month: current,
      months: sorted.map((month) => ({ month, label: monthLabel(month) })),
    };
  }

  function getLoanRow(id) {
    const row = db.prepare('SELECT * FROM loans WHERE id = ?').get(parsePositiveId(id, 'loan'));
    if (!row) throw new AppError('Loan not found.', 404);
    return row;
  }

  function getPaymentRow(id) {
    const row = db.prepare('SELECT * FROM payments WHERE id = ?').get(parsePositiveId(id, 'payment'));
    if (!row) throw new AppError('Payment not found.', 404);
    return row;
  }

  function getExpenseRow(id) {
    const row = db.prepare('SELECT * FROM expenses WHERE id = ?').get(parsePositiveId(id, 'expense'));
    if (!row) throw new AppError('Expense not found.', 404);
    return row;
  }

  function paymentsForLoan(loanId) {
    return db
      .prepare('SELECT * FROM payments WHERE loan_id = ? ORDER BY payment_date ASC, id ASC')
      .all(loanId);
  }

  function buildLoanDetail(loan, payments, asOf) {
    const computed = computeLoan(loan, payments, asOf);
    const { payment_details: paymentDetails, ...summary } = computed;
    const paymentsDescending = paymentDetails
      .slice()
      .reverse()
      .map((payment) => ({ ...payment, borrower_name: loan.borrower_name }));
    const schedule = buildSchedule(loan, computed.base_paid);
    return {
      ...summary,
      payments: paymentsDescending,
      schedule,
      schedule_summary: summarizeSchedule(schedule),
    };
  }

  function listLoans(filters = {}) {
    const asOf = today();
    const status = String(filters.status ?? '').trim().toLowerCase();
    if (status && !['active', 'overdue', 'paid'].includes(status)) {
      throw new AppError('Invalid status filter.', 400);
    }
    const search = String(filters.search ?? '').trim();
    const paymentsByLoan = groupPaymentsByLoan(rawPayments());

    let loans = rawLoans().map((loan) => {
      const computed = computeLoan(loan, paymentsByLoan.get(loan.id) ?? [], asOf);
      return {
        ...stripLoanDetails(computed),
        payment_count: computed.payment_details.length,
      };
    });

    loans = loans.filter((loan) =>
      matchesSearch(
        [
          loan.borrower_name,
          loan.notes,
          String(loan.id).padStart(4, '0'),
          `LN-${String(loan.id).padStart(4, '0')}`,
        ],
        search,
      ),
    );

    const counts = {
      all: loans.length,
      active: loans.filter((loan) => loan.status === 'active').length,
      overdue: loans.filter((loan) => loan.status === 'overdue').length,
      paid: loans.filter((loan) => loan.status === 'paid').length,
    };

    if (status) loans = loans.filter((loan) => loan.status === status);

    return { as_of: asOf, loans, counts };
  }

  function getLoan(id, options = {}) {
    const asOf = options.asOf ?? today();
    if (!isValidDateString(asOf)) {
      throw new AppError('Enter a valid as-of date.', 400, { as_of: 'Invalid date.' });
    }
    const loan = getLoanRow(id);
    return buildLoanDetail(loan, paymentsForLoan(loan.id), asOf);
  }

  function createLoan(body) {
    const validation = validateLoan(body, { today: today() });
    if (!validation.ok) {
      throw new AppError('Please correct the highlighted fields.', 400, validation.errors);
    }
    const value = validation.value;
    const now = new Date().toISOString();
    const info = db
      .prepare(
        `INSERT INTO loans
          (borrower_name, loan_date, due_date, principal, interest_rate, term_weeks,
           payment_frequency, penalty_per_day, loan_expense, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        value.borrower_name,
        value.loan_date,
        value.due_date,
        value.principal,
        value.interest_rate,
        value.term_weeks,
        value.payment_frequency,
        value.penalty_per_day,
        value.loan_expense,
        value.notes,
        now,
        now,
      );
    return getLoan(Number(info.lastInsertRowid));
  }

  function updateLoan(id, body) {
    const existing = getLoanRow(id);
    const payments = paymentsForLoan(existing.id);
    const validation = validateLoan(body, { today: today(), existingPayments: payments });
    if (!validation.ok) {
      throw new AppError('Please correct the highlighted fields.', 400, validation.errors);
    }
    const value = validation.value;
    const candidate = { ...existing, ...value };
    const preview = computeLoan(candidate, payments, today());
    if (preview.overpaid) {
      const message =
        'These changes would make recorded payments exceed the total amount due. Adjust the loan terms or payment records first.';
      throw new AppError(message, 400, { _form: message });
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE loans
          SET borrower_name = ?, loan_date = ?, due_date = ?, principal = ?, interest_rate = ?,
              term_weeks = ?, payment_frequency = ?, penalty_per_day = ?, loan_expense = ?,
              notes = ?, updated_at = ?
        WHERE id = ?`,
    ).run(
      value.borrower_name,
      value.loan_date,
      value.due_date,
      value.principal,
      value.interest_rate,
      value.term_weeks,
      value.payment_frequency,
      value.penalty_per_day,
      value.loan_expense,
      value.notes,
      now,
      existing.id,
    );
    return getLoan(existing.id);
  }

  function deleteLoan(id) {
    const existing = getLoanRow(id);
    db.prepare('DELETE FROM loans WHERE id = ?').run(existing.id);
    return { ok: true, id: existing.id };
  }

  function previewPayment(loanId, paymentDate, excludePaymentId = null) {
    const loan = getLoanRow(loanId);
    const date = paymentDate || today();
    if (!isValidDateString(date)) {
      throw new AppError('Enter a valid payment date.', 400, {
        payment_date: 'Enter a valid payment date.',
      });
    }
    let payments = paymentsForLoan(loan.id);
    if (excludePaymentId !== null && excludePaymentId !== undefined && excludePaymentId !== '') {
      const excludedId = parsePositiveId(excludePaymentId, 'payment');
      payments = payments.filter((payment) => payment.id !== excludedId);
    }
    const computed = stripLoanDetails(computeLoan(loan, payments, date));
    const schedule = buildSchedule(loan, computed.base_paid);
    return {
      loan_id: loan.id,
      as_of: date,
      loan_date: computed.loan_date,
      due_date: computed.due_date,
      status: computed.status,
      days_overdue: computed.days_overdue,
      principal: computed.principal,
      interest_rate: computed.interest_rate,
      weekly_interest: computed.weekly_interest,
      interest_amount: computed.interest_amount,
      total_receivable: computed.total_receivable,
      term_weeks: computed.term_weeks,
      payment_frequency: computed.payment_frequency,
      weekly_installment: computed.weekly_installment,
      installment_count: computed.installment_count,
      installment_amount: computed.installment_amount,
      base_outstanding: computed.base_outstanding,
      base_paid: computed.base_paid,
      penalty_outstanding: computed.penalty_outstanding,
      outstanding: computed.outstanding,
      schedule_summary: summarizeSchedule(schedule),
      note: computed.overpaid ? 'Payments recorded already exceed the amount due on this date.' : '',
    };
  }

  function createPayment(loanId, body) {
    const loan = getLoanRow(loanId);
    const existingPayments = paymentsForLoan(loan.id);
    const validation = validatePayment(body, { today: today(), loan, existingPayments });
    if (!validation.ok) {
      throw new AppError('Please correct the highlighted fields.', 400, validation.errors);
    }
    const value = validation.value;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO payments (loan_id, payment_date, amount, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(loan.id, value.payment_date, value.amount, value.note, now, now);
    return getLoan(loan.id);
  }

  function updatePayment(id, body) {
    const existing = getPaymentRow(id);
    const loan = getLoanRow(existing.loan_id);
    const existingPayments = paymentsForLoan(loan.id);
    const validation = validatePayment(body, {
      today: today(),
      loan,
      existingPayments,
      excludePaymentId: existing.id,
    });
    if (!validation.ok) {
      throw new AppError('Please correct the highlighted fields.', 400, validation.errors);
    }
    const value = validation.value;
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE payments
          SET payment_date = ?, amount = ?, note = ?, updated_at = ?
        WHERE id = ?`,
    ).run(value.payment_date, value.amount, value.note, now, existing.id);
    return getLoan(loan.id);
  }

  function deletePayment(id) {
    const existing = getPaymentRow(id);
    db.prepare('DELETE FROM payments WHERE id = ?').run(existing.id);
    return getLoan(existing.loan_id);
  }

  function listPayments(filters = {}) {
    const todayDate = today();
    const month = filters.month ? String(filters.month).trim() : '';
    if (month && month !== 'all' && !isValidMonthString(month)) {
      throw new AppError('Month must use the YYYY-MM format.', 400);
    }
    const search = String(filters.search ?? '').trim();
    const enriched = buildEnrichedPayments(getRawData(), todayDate);

    const filtered = enriched.filter((payment) => {
      if (month && month !== 'all') {
        if (payment.payment_date < monthStart(month) || payment.payment_date > monthEnd(month)) {
          return false;
        }
      }
      return matchesSearch(
        [
          payment.borrower_name,
          payment.note,
          `PM-${String(payment.id).padStart(4, '0')}`,
          `LN-${String(payment.loan_id).padStart(4, '0')}`,
        ],
        search,
      );
    });

    const total = round2(filtered.reduce((sum, payment) => round2(sum + payment.amount), 0));
    return {
      payments: filtered,
      count: filtered.length,
      total,
      filters: { month: month && month !== 'all' ? month : null, search },
    };
  }

  function listExpenses(filters = {}) {
    const month = filters.month ? String(filters.month).trim() : '';
    if (month && month !== 'all' && !isValidMonthString(month)) {
      throw new AppError('Month must use the YYYY-MM format.', 400);
    }
    const search = String(filters.search ?? '').trim();
    const raw = getRawData();
    const allRows = buildAllExpenseRows(raw.loans, raw.expenses);

    const filtered = allRows.filter((expense) => {
      if (month && month !== 'all') {
        if (expense.expense_date < monthStart(month) || expense.expense_date > monthEnd(month)) {
          return false;
        }
      }
      return matchesSearch(
        [expense.category, expense.description, expense.borrower_name ?? '', `EX-${expense.id}`],
        search,
      );
    });

    const summary = filtered.reduce(
      (acc, expense) => {
        acc.count += 1;
        acc.total = round2(acc.total + expense.amount);
        if (expense.source === 'loan') acc.loan_related = round2(acc.loan_related + expense.amount);
        else acc.manual = round2(acc.manual + expense.amount);
        return acc;
      },
      { total: 0, manual: 0, loan_related: 0, count: 0 },
    );

    const allTimeTotal = round2(allRows.reduce((sum, expense) => round2(sum + expense.amount), 0));

    return {
      expenses: filtered,
      summary: { ...summary, all_time_total: allTimeTotal },
      filters: { month: month && month !== 'all' ? month : null, search },
    };
  }

  function createExpense(body) {
    const validation = validateExpense(body, { today: today() });
    if (!validation.ok) {
      throw new AppError('Please correct the highlighted fields.', 400, validation.errors);
    }
    const value = validation.value;
    const now = new Date().toISOString();
    const info = db
      .prepare(
        `INSERT INTO expenses (expense_date, category, description, amount, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(value.expense_date, value.category, value.description, value.amount, now, now);
    return getExpenseRow(Number(info.lastInsertRowid));
  }

  function updateExpense(id, body) {
    const existing = getExpenseRow(id);
    const validation = validateExpense(body, { today: today() });
    if (!validation.ok) {
      throw new AppError('Please correct the highlighted fields.', 400, validation.errors);
    }
    const value = validation.value;
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE expenses
          SET expense_date = ?, category = ?, description = ?, amount = ?, updated_at = ?
        WHERE id = ?`,
    ).run(value.expense_date, value.category, value.description, value.amount, now, existing.id);
    return getExpenseRow(existing.id);
  }

  function deleteExpense(id) {
    const existing = getExpenseRow(id);
    db.prepare('DELETE FROM expenses WHERE id = ?').run(existing.id);
    return { ok: true, id: existing.id };
  }

  function getDashboardData() {
    const todayDate = today();
    const raw = getRawData();
    return {
      ...buildDashboard(raw, todayDate),
      generated_at: new Date().toISOString(),
    };
  }

  function getMonthlyReport(month) {
    const resolved = resolveMonth(month, currentMonth(today()));
    if (!resolved.ok) throw new AppError(resolved.error, 400, { month: resolved.error });
    const todayDate = today();
    const raw = getRawData();
    const report = buildMonthlyReport(raw, resolved.month, todayDate);
    return {
      ...report,
      generated_at: new Date().toISOString(),
      today: todayDate,
      interest_trend: buildTrend(raw, todayDate, 6, resolved.month),
    };
  }

  function getExportBundle(month) {
    const resolved = resolveMonth(month, currentMonth(today()));
    if (!resolved.ok) throw new AppError(resolved.error, 400, { month: resolved.error });
    const todayDate = today();
    const raw = getRawData();
    const report = buildMonthlyReport(raw, resolved.month, todayDate);
    const dashboard = buildDashboard(raw, todayDate);
    const paymentsByLoan = groupPaymentsByLoan(raw.payments);

    const loans = raw.loans
      .map((loan) => {
        const computed = computeLoan(loan, paymentsByLoan.get(loan.id) ?? [], todayDate);
        return {
          ...stripLoanDetails(computed),
          payment_count: computed.payment_details.length,
        };
      })
      .sort((a, b) => a.id - b.id);

    const schedule = [];
    for (const loan of loans) {
      const installments = buildSchedule(loan, loan.base_paid);
      for (const installment of installments) {
        schedule.push({
          ...installment,
          loan_id: loan.id,
          borrower_name: loan.borrower_name,
          loan_date: loan.loan_date,
          due_date_loan: loan.due_date,
          total_receivable: loan.total_receivable,
          payment_frequency: loan.payment_frequency,
        });
      }
    }

    return {
      generated_at: new Date().toISOString(),
      today: todayDate,
      month: resolved.month,
      month_label: resolved.label,
      report: {
        ...report,
        generated_at: new Date().toISOString(),
        today: todayDate,
      },
      dashboard,
      loans,
      payments: buildEnrichedPayments(raw, todayDate),
      expenses: buildAllExpenseRows(raw.loans, raw.expenses),
      schedule,
      trend: buildTrend(raw, todayDate, 12),
      raw,
    };
  }

  return {
    db,
    today,
    getRawData,
    importData,
    listMonths,
    listLoans,
    getLoan,
    createLoan,
    updateLoan,
    deleteLoan,
    previewPayment,
    createPayment,
    updatePayment,
    deletePayment,
    listPayments,
    listExpenses,
    createExpense,
    updateExpense,
    deleteExpense,
    getDashboardData,
    getMonthlyReport,
    getExportBundle,
  };
}

module.exports = { createStore };
