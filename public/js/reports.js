/* ECL — Monthly report view */
(function () {
  'use strict';

  const ECL = window.ECL;
  const {
    $, esc, icon, peso, num, pct, round2, pad2, formatDate, formatDateTime,
    statusBadge, initials, loanRef, plural, api, state, monthlyBarChart, renderError,
  } = ECL;

  let loadToken = 0;
  let lastReport = null;

  function shiftMonth(month, delta) {
    const [y, m] = String(month).split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
    return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}`;
  }

  function skeleton() {
    return `
      <div class="skeleton-page">
        <div class="skeleton" style="height:108px;border-radius:16px"></div>
        <div class="skeleton-grid-4">
          <div class="skeleton skeleton-kpi"></div>
          <div class="skeleton skeleton-kpi"></div>
          <div class="skeleton skeleton-kpi"></div>
          <div class="skeleton skeleton-kpi"></div>
        </div>
        <div class="skeleton skeleton-panel"></div>
        <div class="report-grid">
          <div class="skeleton skeleton-panel"></div>
          <div class="skeleton skeleton-panel"></div>
        </div>
        <div class="skeleton skeleton-panel short"></div>
      </div>`;
  }

  function syncControls() {
    const month = state.reportMonth;
    const input = document.getElementById('report-month');
    const prev = document.getElementById('report-prev');
    const next = document.getElementById('report-next');
    if (input && input.value !== month) input.value = month;
    if (prev) prev.disabled = month <= '2000-01';
    if (next) next.disabled = month >= state.currentMonth;
  }

  function flowRow(label, amount, className = '') {
    return `<div class="flow-row ${className}"><span>${label}</span><span class="flow-amount">${peso(amount)}</span></div>`;
  }

  function renderBanner(report) {
    const net = Number(report.net_cash_flow) || 0;
    const p = report.portfolio;
    return `
      <section class="report-banner">
        <div>
          <div class="eyebrow">Monthly report</div>
          <h2 class="report-banner-title">${esc(report.label)} Financial Report</h2>
          <div class="report-banner-sub">
            <span>${esc(report.period_label)}</span>
            <span class="kpi-dot"></span>
            <span>Net cash flow <strong class="${net < 0 ? 'text-red' : 'text-teal'}">${peso(net)}</strong></span>
            <span class="kpi-dot"></span>
            <span>${report.collections.count} ${plural(report.collections.count, 'collection')} &middot; ${report.loans_released.count} ${plural(report.loans_released.count, 'release')}</span>
          </div>
        </div>
        <div class="report-banner-meta">
          <strong>${report.is_current_month ? 'Month to date' : 'Completed month'}</strong>
          Report generated ${esc(formatDateTime(report.generated_at))}<br>
          Portfolio as of ${esc(formatDate(p.as_of))}
        </div>
      </section>`;
  }

  function renderKpis(report) {
    const c = report.collections;
    const l = report.loans_released;
    const e = report.expenses;
    const net = report.net_cash_flow;
    return `
      <div class="kpi-grid">
        <article class="kpi-card kpi-teal">
          <div class="kpi-top">
            <div class="kpi-label">Collections</div>
            <div class="kpi-icon">${icon('trend-up')}</div>
          </div>
          <div class="kpi-value">${peso(c.total)}</div>
          <div class="kpi-meta">
            <span>${c.count} ${plural(c.count, 'payment')}</span>
            <span class="kpi-dot"></span>
            <span>incl. ${peso(c.penalty)} penalties</span>
          </div>
        </article>
        <article class="kpi-card kpi-gold">
          <div class="kpi-top">
            <div class="kpi-label">Principal released</div>
            <div class="kpi-icon">${icon('arrow-up-right')}</div>
          </div>
          <div class="kpi-value">${peso(l.principal)}</div>
          <div class="kpi-meta">
            <span>${l.count} ${plural(l.count, 'loan')} released</span>
            <span class="kpi-dot"></span>
            <span>${peso(l.interest)} interest charged</span>
          </div>
        </article>
        <article class="kpi-card ${e.total > 0 ? 'kpi-red' : 'kpi-teal'}">
          <div class="kpi-top">
            <div class="kpi-label">Total expenses</div>
            <div class="kpi-icon">${icon('receipt')}</div>
          </div>
          <div class="kpi-value">${peso(e.total)}</div>
          <div class="kpi-meta">
            <span>Operating ${peso(e.manual)}</span>
            <span class="kpi-dot"></span>
            <span>Loan-related ${peso(e.loan_related)}</span>
          </div>
        </article>
        <article class="kpi-card ${net < 0 ? 'kpi-red' : ''}">
          <div class="kpi-top">
            <div class="kpi-label">Net cash flow</div>
            <div class="kpi-icon">${icon('banknote')}</div>
          </div>
          <div class="kpi-value">${peso(net)}</div>
          <div class="kpi-meta">
            <span>Collections less outflows</span>
            <span class="kpi-dot"></span>
            <span>${net < 0 ? 'Negative for the period' : 'Positive for the period'}</span>
          </div>
        </article>
      </div>`;
  }

  function renderInterestTrendChart(report) {
    const trend = report.interest_trend || [];
    const maxValue = Math.max(0, ...trend.map((m) => Number(m.interest_earned) || 0));
    if (maxValue <= 0) {
      return `
        <div class="chart-empty-block">
          <div class="empty-icon">${icon('coins')}</div>
          <div>No interest earned in the six months ending ${esc(report.label)} yet.<br>Interest shows up here as payments are collected.</div>
        </div>`;
    }
    return monthlyBarChart(trend, {
      valueKey: 'interest_earned',
      seriesLabel: 'Interest earned',
      width: 600,
      height: 232,
      left: 56,
      right: 10,
      topPad: 14,
      bottom: 34,
      maxBarWidth: 30,
      highlight: (item) => item.month === report.month,
      ariaLabel: `Bar chart of monthly interest earned for the six months ending ${report.label}`,
    });
  }

  function renderInterestPanel(report) {
    const c = report.collections;
    const l = report.loans_released;
    const trend = report.interest_trend || [];
    const sixMonthTotal = round2(
      trend.reduce((sum, m) => sum + (Number(m.interest_earned) || 0), 0),
    );
    const share = c.total > 0 ? pct(c.interest_portion / c.total, 1) : '0%';
    return `
      <section class="panel report-section">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">Monthly interest earned</h2>
            <p class="panel-sub">Interest portion of collections &middot; six months ending ${esc(report.label)}</p>
          </div>
          <div class="chart-legend">
            <span class="legend-item"><span class="legend-dot" style="background:#cfa551"></span>${esc(report.label)}</span>
            <span class="legend-item"><span class="legend-dot" style="background:#e0bd70"></span>Other months</span>
          </div>
        </div>
        <div class="panel-body">
          <div class="interest-report-grid">
            <div class="interest-report-stats">
              <div class="portfolio-big-label">Interest earned this month</div>
              <div class="portfolio-big">${peso(c.interest_portion)}</div>
              <div class="portfolio-split">
                <span>${esc(share)} of ${peso(c.total)} collected</span>
              </div>
              <div class="portfolio-stats">
                <div class="portfolio-stat">
                  <div class="label">Interest charged on new loans</div>
                  <div class="value">${peso(l.interest)}</div>
                </div>
                <div class="portfolio-stat">
                  <div class="label">Six-month interest earned</div>
                  <div class="value">${peso(sixMonthTotal)}</div>
                </div>
              </div>
            </div>
            <div class="chart-wrap interest-report-chart">${renderInterestTrendChart(report)}</div>
          </div>
        </div>
        <div class="report-panel-footer">
          Interest earned is the interest portion of payments collected in ${esc(report.label)}. Interest charged on new loans is counted as cash only when it is collected.
        </div>
      </section>`;
  }

  function renderCashFlow(report) {
    const c = report.collections;
    const l = report.loans_released;
    const e = report.expenses;
    const outflows = ECL.round2(l.principal + e.total);
    const net = report.net_cash_flow;
    return `
      <section class="panel">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">Cash flow statement</h2>
            <p class="panel-sub">Cash in and out for ${esc(report.period_label)}</p>
          </div>
        </div>
        <div class="panel-body">
          <div class="flow-list">
            <div class="flow-label-row">Cash inflows</div>
            <div class="flow-row total" style="margin-top:0;border-top:0;padding-top:4px">
              <span>Collections from borrowers</span>
              <span class="flow-amount">${peso(c.total)}</span>
            </div>
            ${flowRow('Principal portion of collections', c.principal_portion, 'sub')}
            ${flowRow('Interest portion of collections', c.interest_portion, 'sub')}
            ${flowRow('Penalties collected', c.penalty, 'sub')}

            <div class="flow-label-row">Cash outflows</div>
            ${flowRow('Loans released (principal)', l.principal)}
            ${flowRow('Operating expenses', e.manual, 'sub')}
            ${flowRow('Loan-related expenses', e.loan_related, 'sub')}
            <div class="flow-row total"><span>Total outflows</span><span class="flow-amount">${peso(outflows)}</span></div>

            <div class="flow-row net ${net < 0 ? 'negative' : ''}">
              <span>Net cash flow</span>
              <span class="flow-amount">${peso(net)}</span>
            </div>
          </div>
        </div>
        <div class="report-panel-footer">
          Collections are split proportionally between principal and interest. Interest charged on new loans is not treated as cash until collected.
        </div>
      </section>`;
  }

  function renderPortfolio(report) {
    const p = report.portfolio;
    const overdue = p.overdue_outstanding > 0;
    return `
      <section class="panel">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">Portfolio at period end</h2>
            <p class="panel-sub">Loan balances as of ${esc(formatDate(p.as_of))}</p>
          </div>
        </div>
        <div class="panel-body">
          <div class="portfolio-big-label">Total outstanding</div>
          <div class="portfolio-big">${peso(p.outstanding)}</div>
          <div class="portfolio-split">
            <span>Principal &amp; interest base ${peso(p.outstanding_base)}</span>
            <span class="kpi-dot"></span>
            <span>Penalties ${peso(p.outstanding_penalty)}</span>
          </div>
          <div class="portfolio-stats">
            <div class="portfolio-stat">
              <div class="label">Active loans</div>
              <div class="value">${num(p.active_count)}</div>
            </div>
            <div class="portfolio-stat">
              <div class="label">Overdue loans</div>
              <div class="value ${p.overdue_count > 0 ? 'red' : ''}">${num(p.overdue_count)}</div>
            </div>
            <div class="portfolio-stat">
              <div class="label">Paid loans</div>
              <div class="value">${num(p.paid_count)}</div>
            </div>
            <div class="portfolio-stat">
              <div class="label">Overdue balance</div>
              <div class="value ${overdue ? 'red' : ''}">${peso(p.overdue_outstanding)}</div>
            </div>
          </div>
          <div class="portfolio-callout ${overdue ? '' : 'calm'}">
            ${icon(overdue ? 'alert' : 'check-circle')}
            <span>${overdue
              ? `${p.overdue_count} overdue ${plural(p.overdue_count, 'loan')} ${p.overdue_count === 1 ? 'carries' : 'carry'} ${peso(p.overdue_outstanding)} including penalties. Open the dashboard for follow-ups.`
              : `No overdue balances as of ${esc(formatDate(p.as_of))}.`}</span>
          </div>
        </div>
        <div class="report-panel-footer">
          ${p.total_count} ${plural(p.total_count, 'loan')} on the books (${p.open_count} open &middot; ${p.paid_count} paid). Balances include ₱100/day penalties accrued after each due date.
        </div>
      </section>`;
  }

  function renderReleased(report) {
    const l = report.loans_released;
    const items = l.items || [];
    let body;
    if (!items.length) {
      body = `
        <div class="empty-state" style="padding:34px 20px">
          <div class="empty-icon">${icon('wallet')}</div>
          <div class="empty-title">No loans released in ${esc(report.label)}</div>
          <div class="empty-text">Loans with a loan date inside this month will be listed here with their terms and balances at period end.</div>
        </div>`;
    } else {
      const rows = items.map((loan) => `
        <tr class="clickable" data-open-loan="${loan.id}" tabindex="0" aria-label="Open loan for ${esc(loan.borrower_name)}">
          <td>
            <div class="borrower-cell">
              <span class="avatar sm ${loan.status === 'overdue' ? 'overdue' : loan.status === 'paid' ? 'paid' : 'teal'}">${esc(initials(loan.borrower_name))}</span>
              <div class="borrower-cell-text">
                <div class="name">${esc(loan.borrower_name)}</div>
                <div class="cell-sub">${esc(loanRef(loan.id))}</div>
              </div>
            </div>
          </td>
          <td class="nowrap">${esc(formatDate(loan.loan_date))}</td>
          <td class="nowrap">${esc(formatDate(loan.due_date))}</td>
          <td class="num money">${peso(loan.principal)}</td>
          <td class="nowrap">${Number(loan.interest_rate)}% weekly &middot; ${loan.term_weeks} ${plural(loan.term_weeks, 'week')}</td>
          <td class="num money">${peso(loan.interest_amount)}</td>
          <td class="num money"><span class="cell-strong">${peso(loan.total_receivable)}</span></td>
          <td>${statusBadge(loan.status)}</td>
          <td class="num money ${loan.status === 'overdue' ? 'cell-red' : ''}">${peso(loan.outstanding)}</td>
        </tr>`).join('');
      body = `
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>Borrower</th>
                <th>Loan date</th>
                <th>Due date</th>
                <th class="num">Principal</th>
                <th>Rate &amp; term</th>
                <th class="num">Interest</th>
                <th class="num">Total repayable</th>
                <th>Status at period end</th>
                <th class="num">Outstanding</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>`;
    }
    return `
      <section class="panel report-section">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">Loans released</h2>
            <p class="panel-sub">${l.count} ${plural(l.count, 'loan')} &middot; Principal ${peso(l.principal)} &middot; Interest ${peso(l.interest)} &middot; Total repayable ${peso(l.total_receivable)}</p>
          </div>
          <button type="button" class="panel-link" data-goto="loans">All loans ${icon('arrow-right')}</button>
        </div>
        <div class="panel-body" style="padding:14px 0 0">${body}</div>
      </section>`;
  }

  function renderCollections(report) {
    const c = report.collections;
    const items = c.items || [];
    let content;
    if (!items.length) {
      content = `
        <div class="empty-state" style="padding:28px 10px 18px">
          <div class="empty-icon">${icon('card')}</div>
          <div class="empty-title">No payments collected</div>
          <div class="empty-text">No payments were recorded for loans in ${esc(report.label)}.</div>
        </div>`;
    } else {
      const rows = items.map((p) => `
        <tr class="clickable" data-open-loan="${p.loan_id}" tabindex="0" aria-label="Open loan for ${esc(p.borrower_name)}">
          <td class="nowrap">${esc(formatDate(p.payment_date))}</td>
          <td>
            <div class="cell-primary">${esc(p.borrower_name)}</div>
            <div class="cell-sub">${esc(loanRef(p.loan_id))}</div>
          </td>
          <td class="num"><span class="cell-strong">${peso(p.amount)}</span></td>
          <td class="num money">${peso(p.principal_portion)}</td>
          <td class="num money">${peso(p.interest_portion)}</td>
          <td class="num money ${p.allocated_penalty > 0 ? 'text-red' : ''}">${peso(p.allocated_penalty)}</td>
        </tr>`).join('');
      content = `
        <div class="table-scroll">
          <table class="data-table compact">
            <thead>
              <tr>
                <th>Date</th>
                <th>Borrower</th>
                <th class="num">Amount</th>
                <th class="num">Principal</th>
                <th class="num">Interest</th>
                <th class="num">Penalty</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>`;
    }
    return `
      <section class="panel">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">Payments collected</h2>
            <p class="panel-sub">${c.count} ${plural(c.count, 'payment')} &middot; ${peso(c.total)} total (principal ${peso(c.principal_portion)} &middot; interest ${peso(c.interest_portion)} &middot; penalties ${peso(c.penalty)})</p>
          </div>
        </div>
        <div class="panel-body" style="padding:14px 0 0">${content}</div>
        <div class="report-panel-footer">
          Each payment is applied to penalties first, then principal &amp; interest. The settled base amount is split in proportion to the loan's principal and interest.
        </div>
      </section>`;
  }

  function renderExpenses(report) {
    const e = report.expenses;
    const items = e.items || [];
    if (!items.length) {
      return `
        <section class="panel">
          <div class="panel-header">
            <div>
              <h2 class="panel-title">Expenses this period</h2>
              <p class="panel-sub">Operating and loan-related costs</p>
            </div>
          </div>
          <div class="panel-body">
            <div class="empty-state" style="padding:28px 10px 18px">
              <div class="empty-icon">${icon('receipt')}</div>
              <div class="empty-title">No expenses recorded</div>
              <div class="empty-text">No operating expenses or loan-related costs fall within ${esc(report.label)}.</div>
            </div>
          </div>
        </section>`;
    }

    const maxAmount = Math.max(1, ...e.by_category.map((row) => Number(row.amount) || 0));
    const bars = e.by_category.map((row) => {
      const width = Math.max(2, Math.round((Number(row.amount) / maxAmount) * 100));
      const share = e.total > 0 ? pct(Number(row.amount) / e.total, 0) : '0%';
      return `
        <div class="cat-bar-row">
          <div class="cat-bar-top">
            <span class="cat-bar-name">${esc(row.category)} <span class="muted">· ${share}</span></span>
            <span class="cat-bar-amount">${peso(row.amount)}</span>
          </div>
          <div class="cat-bar-track"><div class="cat-bar-fill" style="width:${width}%"></div></div>
        </div>`;
    }).join('');

    const list = items.map((expense) => {
      const isLoan = expense.source === 'loan';
      return `
        <div class="report-expense-row">
          <div class="report-expense-main">
            <div class="report-expense-title">${esc(expense.category)}</div>
            <div class="report-expense-sub">${esc(expense.description)} &middot; ${esc(formatDate(expense.expense_date))}${isLoan ? ' &middot; Loan-linked' : ''}</div>
          </div>
          <div class="report-expense-amount">${peso(expense.amount)}</div>
        </div>`;
    }).join('');

    return `
      <section class="panel">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">Expenses this period</h2>
            <p class="panel-sub">${peso(e.total)} total &middot; ${peso(e.manual)} operating &middot; ${peso(e.loan_related)} loan-related</p>
          </div>
        </div>
        <div class="panel-body">
          <div class="cat-breakdown">${bars}</div>
          <div class="report-expense-list">${list}</div>
        </div>
        <div class="report-panel-footer">
          Loan-related expenses are costs shouldered by the lender on a loan's release date. They are not added to the borrower's balance.
        </div>
      </section>`;
  }

  function renderNotes(report) {
    return `
      <section class="panel report-section">
        <div class="panel-body report-notes">
          <div class="report-notes-title">${icon('info')} How this report is calculated</div>
          <ul>
            <li><strong>Cash basis.</strong> Collections, loan releases, and expenses are counted on the date they occur within ${esc(report.period_label)}.</li>
            <li><strong>Interest &amp; penalties.</strong> Interest is charged weekly at ${esc(String(state.meta?.default_interest_rate ?? 15))}% per week by default (editable per loan) for the whole term. New loans can be repaid weekly or monthly; recorded payments automatically update installment coverage and the remaining balance. Overdue loans accrue ${esc(peso(Number(state.meta?.penalty_per_day ?? 100)))} for every calendar day after the due date while a balance remains, collected before principal and interest.</li>
            <li><strong>Portfolio.</strong> Outstanding balances are measured as of ${esc(formatDate(report.portfolio.as_of))}${report.is_current_month ? ' (today)' : ' (period end)'}; earlier months ignore payments recorded after the period end.</li>
            <li><strong>Expenses.</strong> Operating expenses are entered on the Expenses page. Loan expenses entered with a loan are included automatically on the loan date.</li>
            <li><strong>Excel.</strong> Every loan, payment, and expense is stored straight in the Excel database workbook. Downloading exports a full copy — Overview, Monthly Report, Loans, Payments, Expenses, and Payment Schedule — for ${esc(report.label)}.</li>
          </ul>
        </div>
      </section>`;
  }

  function renderReport(report) {
    return `
      ${renderBanner(report)}
      ${renderKpis(report)}
      ${renderInterestPanel(report)}
      <div class="report-grid">
        ${renderCashFlow(report)}
        ${renderPortfolio(report)}
      </div>
      ${renderReleased(report)}
      <div class="report-grid">
        ${renderCollections(report)}
        ${renderExpenses(report)}
      </div>
      ${renderNotes(report)}`;
  }

  async function load(showSkeleton = true) {
    const token = ++loadToken;
    const container = document.getElementById('report-content');
    if (!container) return;
    if (showSkeleton) container.innerHTML = skeleton();
    else container.classList.add('table-loading');
    syncControls();
    try {
      const report = await api(`/reports/monthly?month=${encodeURIComponent(state.reportMonth)}`);
      if (token !== loadToken || state.route !== 'reports') return;
      lastReport = report;
      state.report = report;
      container.classList.remove('table-loading');
      container.innerHTML = renderReport(report);
    } catch (error) {
      if (token !== loadToken || state.route !== 'reports') return;
      container.classList.remove('table-loading');
      renderError(container, 'Could not build the monthly report', error?.message || 'Please try again.', () => load(true));
    }
  }

  function changeMonth(value) {
    if (!value || state.reportMonth === value) return;
    state.reportMonth = value;
    syncControls();
    load(true);
  }

  ECL.views.reports = {
    async enter() {
      if (!state.reportMonth) state.reportMonth = state.currentMonth;
      if (state.reportMonth > state.currentMonth) state.reportMonth = state.currentMonth;
      state.routeReload = () => load(false);
      const view = document.getElementById('view');
      view.innerHTML = `
        <div class="report-toolbar">
          <div class="report-nav" role="group" aria-label="Report month">
            <button type="button" class="icon-btn" id="report-prev" aria-label="Previous month" title="Previous month">${icon('chevron-left')}</button>
            <input class="report-month-input" type="month" id="report-month" aria-label="Report month" min="2000-01" max="${esc(state.currentMonth)}" value="${esc(state.reportMonth)}">
            <button type="button" class="icon-btn" id="report-next" aria-label="Next month" title="Next month">${icon('chevron-right')}</button>
          </div>
          <button type="button" class="btn btn-primary" data-action="export-excel" id="report-export">${icon('download')} Download Excel report</button>
        </div>
        <div id="report-content">${skeleton()}</div>`;

      const input = document.getElementById('report-month');
      document.getElementById('report-prev').addEventListener('click', () => {
        if (state.reportMonth <= '2000-01') return;
        changeMonth(shiftMonth(state.reportMonth, -1));
      });
      document.getElementById('report-next').addEventListener('click', () => {
        if (state.reportMonth >= state.currentMonth) return;
        changeMonth(shiftMonth(state.reportMonth, 1));
      });
      input.addEventListener('change', () => {
        const value = input.value;
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) {
          input.value = state.reportMonth;
          return;
        }
        if (value > state.currentMonth) {
          changeMonth(state.currentMonth);
          return;
        }
        if (value < '2000-01') {
          input.value = state.reportMonth;
          return;
        }
        changeMonth(value);
      });

      const content = document.getElementById('report-content');
      content.addEventListener('click', (event) => {
        const row = event.target.closest('[data-open-loan]');
        if (row) {
          ECL.actions.openLoanDetail(Number(row.dataset.openLoan));
          return;
        }
        const goto = event.target.closest('[data-goto]');
        if (goto) window.location.hash = `#/${goto.dataset.goto}`;
      });

      syncControls();
      await load(true);
    },
  };
})();
