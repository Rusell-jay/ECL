/* ECL — Dashboard view */
(function () {
  'use strict';

  const ECL = window.ECL;
  const {
    $, $$, esc, icon, peso, num, compactPeso, pct, round2, formatDate,
    initials, loanRef, paymentRef, plural, api, state,
    niceStep, monthlyBarChart, renderError, updateDateChip,
  } = ECL;

  let loadToken = 0;
  let lastData = null;
  let attentionTab = null;

  function skeleton() {
    return `
      <div class="skeleton-page" aria-label="Loading dashboard">
        <div class="skeleton-grid-4">
          <div class="skeleton skeleton-kpi"></div>
          <div class="skeleton skeleton-kpi"></div>
          <div class="skeleton skeleton-kpi"></div>
          <div class="skeleton skeleton-kpi"></div>
        </div>
        <div class="skeleton skeleton-panel money-skeleton"></div>
        <div class="dash-row">
          <div class="skeleton skeleton-panel"></div>
          <div class="skeleton skeleton-panel"></div>
        </div>
        <div class="dash-row">
          <div class="skeleton skeleton-panel"></div>
          <div class="skeleton skeleton-panel"></div>
        </div>
        <div class="dash-row bottom">
          <div class="skeleton skeleton-panel short"></div>
          <div class="skeleton skeleton-panel short"></div>
        </div>
      </div>`;
  }

  function renderTrendChart(trend) {
    const maxValue = Math.max(0, ...trend.map((m) => Math.max(m.collections, m.principal_released)));
    if (maxValue <= 0) {
      return `
        <div class="chart-empty-block">
          <div class="empty-icon">${icon('chart')}</div>
          <div>No collections or loan releases in the last six months yet.<br>Your activity will appear here once you record a loan.</div>
        </div>`;
    }

    const W = 720;
    const H = 256;
    const left = 58;
    const right = 14;
    const topPad = 16;
    const bottom = 38;
    const plotW = W - left - right;
    const plotH = H - topPad - bottom;
    const step = niceStep(maxValue / 4);
    const yMax = step * 4;
    const groupW = plotW / trend.length;
    const barW = Math.min(20, groupW * 0.24);
    const gap = 4;

    const y = (value) => topPad + (1 - value / yMax) * plotH;
    const parts = [];

    // Grid lines and y-axis labels
    for (let i = 0; i <= 4; i += 1) {
      const value = step * i;
      const gy = y(value);
      parts.push(`<line x1="${left}" y1="${gy}" x2="${W - right}" y2="${gy}" stroke="#e8edf3" stroke-width="1"${i === 0 ? ' stroke-opacity="1"' : ''}/>`);
      parts.push(`<text x="${left - 9}" y="${gy + 3.5}" text-anchor="end" font-size="10" fill="#8a95a5" font-family="Segoe UI, sans-serif">${esc(compactPeso(value))}</text>`);
    }

    trend.forEach((item, index) => {
      const center = left + index * groupW + groupW / 2;
      const cValue = item.collections || 0;
      const rValue = item.principal_released || 0;

      const drawBar = (value, x, color, label) => {
        if (value <= 0) return '';
        const barH = Math.max(2, (value / yMax) * plotH);
        const barY = topPad + plotH - barH;
        return `<rect x="${x.toFixed(2)}" y="${barY.toFixed(2)}" width="${barW.toFixed(2)}" height="${barH.toFixed(2)}" rx="${Math.min(4, barH / 2).toFixed(2)}" fill="${color}"><title>${esc(item.label)} — ${esc(label)}: ${esc(peso(value))}</title></rect>`;
      };

      parts.push(drawBar(cValue, center - barW - gap / 2, '#128078', 'Collections'));
      parts.push(drawBar(rValue, center + gap / 2, '#173b5c', 'Principal released'));

      const labelColor = item.is_current_month ? '#0f2740' : '#667085';
      const weight = item.is_current_month ? '700' : '500';
      parts.push(`<text x="${center}" y="${H - 15}" text-anchor="middle" font-size="10.5" font-weight="${weight}" fill="${labelColor}" font-family="Segoe UI, sans-serif">${esc(item.short_label)}</text>`);
    });

    return `
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Grouped bar chart of monthly collections and principal released for the last six months">
        ${parts.join('')}
      </svg>`;
  }

  function renderPortfolioDonut(data) {
    const s = data.summary;
    const total = s.total_loans;
    const segments = [
      { key: 'active', label: 'Active', count: s.active_count, color: '#128078', amount: Math.max(0, s.outstanding - s.overdue_outstanding) },
      { key: 'overdue', label: 'Overdue', count: s.overdue_count, color: '#c0392b', amount: s.overdue_outstanding },
      { key: 'paid', label: 'Paid', count: s.paid_count, color: '#d5ae5b', amount: 0 },
    ];

    let gradient = '#e8edf3 0deg 360deg';
    if (total > 0) {
      let acc = 0;
      const stops = [];
      for (const seg of segments) {
        if (!seg.count) continue;
        const start = (acc / total) * 360;
        acc += seg.count;
        const end = (acc / total) * 360;
        stops.push(`${seg.color} ${start.toFixed(2)}deg ${end.toFixed(2)}deg`);
      }
      gradient = stops.join(', ');
    }

    const legend = segments.map((seg) => {
      const note = seg.key === 'paid'
        ? 'Settled'
        : `${peso(seg.amount)} outstanding`;
      return `
        <div class="donut-legend-row">
          <span class="donut-legend-name"><span class="legend-dot" style="background:${seg.color}"></span>${seg.label}</span>
          <span class="donut-legend-value">${seg.count} ${plural(seg.count, 'loan')}<small>${esc(note)}</small></span>
        </div>`;
    }).join('');

    return `
      <div class="donut-wrap">
        <div class="donut" style="background: conic-gradient(${gradient})" role="img" aria-label="${total} total loans: ${s.active_count} active, ${s.overdue_count} overdue, ${s.paid_count} paid">
          <div class="donut-center">
            <div class="donut-number">${num(total)}</div>
            <div class="donut-label">${plural(total, 'Loan')}</div>
          </div>
        </div>
        <div class="donut-legend">${legend}</div>
      </div>
      <div class="donut-foot">
        <span>Outstanding balance</span>
        <strong>${peso(s.outstanding)}</strong>
      </div>`;
  }

  function attentionBody(data, tab) {
    if (tab === 'overdue') {
      if (!data.overdue.length) {
        return `
          <div class="empty-state" style="padding:24px 8px 14px">
            <div class="empty-icon green">${icon('check-circle')}</div>
            <div class="empty-title">No overdue loans</div>
            <div class="empty-text">Every open loan is still within its term. Overdue accounts will appear here automatically.</div>
          </div>`;
      }
      return `<div class="list-rows">${data.overdue.map((loan) => `
        <div class="list-row">
          <span class="avatar overdue">${esc(initials(loan.borrower_name))}</span>
          <div class="list-main">
            <div class="list-title">${esc(loan.borrower_name)}</div>
            <div class="list-sub">${esc(loanRef(loan.id))} &middot; Due ${esc(formatDate(loan.due_date))} &middot; <span class="danger-text">${loan.days_overdue} ${plural(loan.days_overdue, 'day')} overdue</span></div>
          </div>
          <div class="list-side">
            <div class="list-amount red">${peso(loan.outstanding)}</div>
            <div class="list-note">incl. ${peso(loan.penalty_outstanding)} penalty</div>
          </div>
          <div class="list-action">
            <button type="button" class="btn btn-secondary btn-sm" data-action="pay-for-loan" data-id="${loan.id}" title="Record a payment for ${esc(loan.borrower_name)}">${icon('card')}<span>Pay</span></button>
          </div>
        </div>`).join('')}</div>`;
    }

    if (!data.upcoming.length) {
      return `
        <div class="empty-state" style="padding:24px 8px 14px">
          <div class="empty-icon teal">${icon('calendar')}</div>
          <div class="empty-title">Nothing due right now</div>
          <div class="empty-text">Current loans that are not yet due will appear here with their next due dates.</div>
        </div>`;
    }
    return `<div class="list-rows">${data.upcoming.map((loan) => {
      const info = ECL.dueInfo(loan, data.as_of);
      return `
        <div class="list-row">
          <span class="avatar teal">${esc(initials(loan.borrower_name))}</span>
          <div class="list-main">
            <div class="list-title">${esc(loan.borrower_name)}</div>
            <div class="list-sub">${esc(loanRef(loan.id))} &middot; Due ${esc(formatDate(loan.due_date))} &middot; ${esc(info.text)}</div>
          </div>
          <div class="list-side">
            <div class="list-amount">${peso(loan.outstanding)}</div>
            <div class="list-note">${peso(loan.installment_amount)} ${loan.payment_frequency === 'monthly' ? 'monthly' : 'weekly'} installment</div>
          </div>
          <div class="list-action">
            <button type="button" class="btn btn-secondary btn-sm" data-action="pay-for-loan" data-id="${loan.id}" title="Record a payment for ${esc(loan.borrower_name)}">${icon('card')}<span>Pay</span></button>
          </div>
        </div>`;
    }).join('')}</div>`;
  }

  function renderOnboarding(data) {
    const meta = state.meta || {};
    const rate = Number.isFinite(Number(meta.default_interest_rate)) ? Number(meta.default_interest_rate) : 15;
    const penalty = Number.isFinite(Number(meta.penalty_per_day)) ? Number(meta.penalty_per_day) : 100;
    const workbookFile = (meta.storage && meta.storage.workbook_file) || 'ECL-Database.xlsx';
    return `
      <section class="onboarding">
        <div class="onboarding-content">
          <div class="eyebrow">Emergency Loan Workspace</div>
          <h2>A clear, formal ledger for every emergency loan.</h2>
          <p>Record a borrower, set the amount and term, and let ECL compute ${esc(String(rate))}% weekly interest, weekly or monthly installment plans, and ${esc(peso(penalty))} daily penalty automatically. Every entry is saved straight into your Excel database (${esc(workbookFile)}) and flows into the monthly report.</p>
          <div class="onboarding-actions">
            <button type="button" class="btn btn-gold btn-lg" data-action="new-loan">${icon('plus')} Create your first loan</button>
            <button type="button" class="btn btn-secondary btn-lg" data-action="export-excel">${icon('download')} Download Excel copy</button>
          </div>
        </div>
      </section>
      <div class="steps-grid">
        <article class="step-card">
          <div class="step-number">1</div>
          <h3>Record the loan</h3>
          <p>Enter the borrower, loan date, due date, amount, and term. Interest defaults to ${esc(String(rate))}% per week; choose weekly or monthly payments and the installment schedule is computed for you. The new loan is written directly into the Excel workbook.</p>
        </article>
        <article class="step-card">
          <div class="step-number">2</div>
          <h3>Collect payments</h3>
          <p>Every payment is deducted from the total automatically. If a loan passes its due date, the ${esc(peso(penalty))} per day penalty is applied. Each payment is saved to the workbook.</p>
        </article>
        <article class="step-card">
          <div class="step-number">3</div>
          <h3>Review &amp; export</h3>
          <p>Track collections and expenses each month. Every loan, payment, and expense already lives in the Excel workbook — download a copy with all sheets and reports any time.</p>
        </article>
      </div>`;
  }

  function renderMoneyOverview(data) {
    const s = data.summary;
    const overallMoney = round2(s.total_collected_all_time);
    const totalExpenses = round2(s.expenses_all_time);
    const remainingMoney = round2(s.remaining_money);
    const remainingThisMonth = round2(s.remaining_this_month);
    const isNegative = remainingMoney < 0;
    const overBy = isNegative ? round2(totalExpenses - overallMoney) : 0;
    const base = Math.max(overallMoney, totalExpenses, 0);
    const spentShare = base > 0 ? Math.min(1, totalExpenses / base) : 0;
    const leftShare = base > 0 ? Math.max(0, 1 - spentShare) : 0;
    const spentLabel = pct(spentShare, 0);
    const leftLabel = pct(leftShare, 0);

    return `
      <section class="panel money-panel">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">Money overview</h2>
            <p class="panel-sub">Overall money collected, the expenses paid, and the money left after expenses.</p>
          </div>
          <button type="button" class="panel-link" data-goto="expenses">View expenses ${icon('arrow-right')}</button>
        </div>
        <div class="panel-body">
          <div class="money-grid">
            <article class="money-card money-in">
              <div class="money-card-top">
                <span class="money-card-label">Overall money</span>
                <span class="money-card-icon">${icon('coins')}</span>
              </div>
              <div class="money-card-value">${peso(overallMoney)}</div>
              <div class="money-card-sub">All payments collected &middot; <strong>${peso(s.collected_this_month)}</strong> this month</div>
            </article>
            <article class="money-card money-out">
              <div class="money-card-top">
                <span class="money-card-label">Expenses</span>
                <span class="money-card-icon">${icon('receipt')}</span>
              </div>
              <div class="money-card-value">${peso(totalExpenses)}</div>
              <div class="money-card-sub">Operating &amp; loan-related &middot; <strong>${peso(s.expenses_this_month)}</strong> this month</div>
            </article>
            <article class="money-card money-left${isNegative ? ' is-negative' : ''}">
              <div class="money-card-top">
                <span class="money-card-label">Remaining money</span>
                <span class="money-card-icon">${icon('wallet')}</span>
              </div>
              <div class="money-card-value">${peso(remainingMoney)}</div>
              <div class="money-card-sub">Overall money minus expenses &middot; <strong>${peso(remainingThisMonth)}</strong> this month</div>
            </article>
          </div>
          <div class="money-split">
            <div class="money-bar" role="img" aria-label="Remaining money ${esc(leftLabel)} and expenses ${esc(spentLabel)}">
              ${leftShare > 0 ? `<span class="money-bar-seg is-left" style="width:${(leftShare * 100).toFixed(2)}%"></span>` : ''}
              ${spentShare > 0 ? `<span class="money-bar-seg is-spent" style="width:${(spentShare * 100).toFixed(2)}%"></span>` : ''}
            </div>
            <div class="money-split-legend">
              <span class="legend-item"><span class="legend-dot" style="background:var(--teal-600)"></span>Remaining money <strong>${leftLabel}</strong></span>
              <span class="legend-item"><span class="legend-dot" style="background:var(--red-600)"></span>Expenses <strong>${spentLabel}</strong></span>
            </div>
          </div>
          ${isNegative ? `<div class="money-alert">${icon('alert')}<span>Expenses are <strong>${peso(overBy)}</strong> more than the money collected so far.</span></div>` : ''}
        </div>
      </section>`;
  }

  function renderInterestChart(trend) {
    const maxValue = Math.max(0, ...trend.map((m) => Number(m.interest_earned) || 0));
    if (maxValue <= 0) {
      return `
        <div class="chart-empty-block">
          <div class="empty-icon">${icon('coins')}</div>
          <div>No interest earned in the last six months yet.<br>Interest earned appears here as payments are collected.</div>
        </div>`;
    }
    return monthlyBarChart(trend, {
      valueKey: 'interest_earned',
      seriesLabel: 'Interest earned',
      highlight: (item) => item.is_current_month,
      ariaLabel: 'Bar chart of monthly interest earned for the last six months',
    });
  }

  function renderInterestSnapshot(data) {
    const s = data.summary;
    const trend = data.trend || [];
    const current = trend.find((m) => m.month === data.month) || {};
    const collected = round2(s.collected_this_month);
    const interest = round2(current.interest_earned ?? s.interest_earned_this_month ?? 0);
    const principal = round2(current.principal_collected ?? 0);
    const penalties = round2(current.penalties_collected ?? 0);
    const interestCharged = round2(current.interest_charged ?? s.interest_charged_this_month ?? 0);
    const sixMonthTotal = round2(
      trend.reduce((sum, m) => sum + (Number(m.interest_earned) || 0), 0),
    );
    const splitTotal = round2(principal + interest + penalties);
    const base = Math.max(collected, splitTotal, 0);
    const shareOf = (value) => (base > 0 ? (value / base) * 100 : 0);
    const shareText = collected > 0 ? pct(interest / collected, 1) : '0%';
    const segment = (value, background) => (base > 0 && value > 0
      ? `<span class="stack-seg" style="width:${shareOf(value).toFixed(2)}%;background:${background}"></span>`
      : '');

    return `
      <section class="panel">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">Interest snapshot</h2>
            <p class="panel-sub">${esc(data.month_label)} collections and interest earned.</p>
          </div>
        </div>
        <div class="panel-body">
          <div class="interest-big-label">Interest earned this month</div>
          <div class="interest-big">${peso(interest)}</div>
          <div class="interest-big-sub">${collected > 0 ? `${esc(shareText)} of ${esc(peso(collected))} collected` : 'No collections recorded yet this month'}</div>
          <div class="stack-bar" role="img" aria-label="Collections split: principal ${esc(peso(principal))}, interest ${esc(peso(interest))}, penalties ${esc(peso(penalties))}">
            ${segment(principal, 'var(--navy-700)')}${segment(interest, 'var(--gold-500)')}${segment(penalties, 'var(--red-600)')}
          </div>
          <div class="stack-legend">
            <div class="stack-legend-row"><span><i class="legend-dot" style="background:var(--navy-700)"></i>Principal portion</span><strong>${peso(principal)}</strong></div>
            <div class="stack-legend-row"><span><i class="legend-dot" style="background:var(--gold-500)"></i>Interest portion</span><strong>${peso(interest)}</strong></div>
            <div class="stack-legend-row"><span><i class="legend-dot" style="background:var(--red-600)"></i>Penalties</span><strong>${peso(penalties)}</strong></div>
          </div>
          <div class="interest-facts">
            <div class="interest-fact">
              <span>Interest charged on new loans</span>
              <strong>${peso(interestCharged)}</strong>
            </div>
            <div class="interest-fact">
              <span>Interest earned &middot; last 6 months</span>
              <strong>${peso(sixMonthTotal)}</strong>
            </div>
          </div>
        </div>
      </section>`;
  }

  function renderDashboard(data) {
    const s = data.summary;
    const hasActivity = s.total_loans > 0 || (data.trend || []).some((m) => m.expenses > 0);
    if (!hasActivity) return renderOnboarding(data);

    const overdueActive = s.overdue_outstanding > 0;
    const kpis = `
      <div class="kpi-grid">
        <article class="kpi-card">
          <div class="kpi-top">
            <div class="kpi-label">Outstanding Portfolio</div>
            <div class="kpi-icon">${icon('banknote')}</div>
          </div>
          <div class="kpi-value">${peso(s.outstanding)}</div>
          <div class="kpi-meta">
            <span>Base ${peso(s.base_outstanding)}</span>
            <span class="kpi-dot"></span>
            <span>Penalties ${peso(s.penalty_outstanding)}</span>
          </div>
        </article>
        <article class="kpi-card kpi-teal">
          <div class="kpi-top">
            <div class="kpi-label">Collected This Month</div>
            <div class="kpi-icon">${icon('trend-up')}</div>
          </div>
          <div class="kpi-value">${peso(s.collected_this_month)}</div>
          <div class="kpi-meta">
            <span>${s.collected_this_month_count} ${plural(s.collected_this_month_count, 'payment')} received</span>
            <span class="kpi-dot"></span>
            <span>${esc(data.month_label)}</span>
          </div>
        </article>
        <article class="kpi-card kpi-gold">
          <div class="kpi-top">
            <div class="kpi-label">Released This Month</div>
            <div class="kpi-icon">${icon('arrow-up-right')}</div>
          </div>
          <div class="kpi-value">${peso(s.released_this_month_principal)}</div>
          <div class="kpi-meta">
            <span>${s.released_this_month_count} ${plural(s.released_this_month_count, 'loan')} released</span>
            <span class="kpi-dot"></span>
            <span>Principal only</span>
          </div>
        </article>
        <article class="kpi-card ${overdueActive ? 'kpi-red' : 'kpi-teal'}">
          <div class="kpi-top">
            <div class="kpi-label">Overdue Balance</div>
            <div class="kpi-icon">${icon(overdueActive ? 'alert' : 'check-circle')}</div>
          </div>
          <div class="kpi-value">${peso(s.overdue_outstanding)}</div>
          <div class="kpi-meta">
            <span>${s.overdue_count} overdue ${plural(s.overdue_count, 'loan')}</span>
            <span class="kpi-dot"></span>
            <span>Penalty ₱100 / day</span>
          </div>
        </article>
      </div>`;

    const active = attentionTab || (data.overdue.length ? 'overdue' : data.upcoming.length ? 'upcoming' : 'overdue');

    const attentionPanel = `
      <section class="panel">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">Needs attention</h2>
            <p class="panel-sub">Overdue follow-ups and loans still within their term.</p>
          </div>
          <div class="mini-tabs" role="tablist" aria-label="Attention filter">
            <button type="button" class="mini-tab ${active === 'overdue' ? 'active' : ''}" data-attention-tab="overdue" role="tab" aria-selected="${active === 'overdue'}">Overdue <span>${data.overdue.length}</span></button>
            <button type="button" class="mini-tab ${active === 'upcoming' ? 'active' : ''}" data-attention-tab="upcoming" role="tab" aria-selected="${active === 'upcoming'}">Upcoming <span>${data.upcoming.length}</span></button>
          </div>
        </div>
        <div class="panel-body" id="attention-body">${attentionBody(data, active)}</div>
      </section>`;

    const recentPanel = `
      <section class="panel">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">Recent payments</h2>
            <p class="panel-sub">The latest collections recorded in your ledger.</p>
          </div>
          <button type="button" class="panel-link" data-goto="payments">View all ${icon('arrow-right')}</button>
        </div>
        <div class="panel-body">
          ${data.recent_payments.length ? `<div class="list-rows">${data.recent_payments.map((p) => `
            <div class="list-row">
              <span class="avatar teal">${esc(initials(p.borrower_name))}</span>
              <div class="list-main">
                <div class="list-title">${esc(p.borrower_name)}</div>
                <div class="list-sub">${esc(paymentRef(p.id))} &middot; ${esc(loanRef(p.loan_id))} &middot; ${esc(formatDate(p.payment_date))}</div>
              </div>
              <div class="list-side">
                <div class="list-amount">${peso(p.amount)}</div>
                <div class="list-note">${esc(p.note ? p.note.slice(0, 26) + (p.note.length > 26 ? '…' : '') : 'Payment received')}</div>
              </div>
            </div>`).join('')}</div>` : `
            <div class="empty-state" style="padding:24px 8px 14px">
              <div class="empty-icon teal">${icon('card')}</div>
              <div class="empty-title">No payments yet</div>
              <div class="empty-text">Once you record a payment, the latest collections will show up here.</div>
            </div>`}
        </div>
      </section>`;

    const interestPanel = `
      <section class="panel">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">Monthly interest earned</h2>
            <p class="panel-sub">Last six months &middot; interest portion of collections</p>
          </div>
          <div class="chart-legend">
            <span class="legend-item"><span class="legend-dot" style="background:#cfa551"></span>Interest earned</span>
          </div>
        </div>
        <div class="panel-body">
          <div class="chart-wrap">${renderInterestChart(data.trend || [])}</div>
        </div>
      </section>`;

    return `
      ${kpis}
      ${renderMoneyOverview(data)}
      <div class="dash-row">
        <section class="panel">
          <div class="panel-header">
            <div>
              <h2 class="panel-title">Collections &amp; releases</h2>
              <p class="panel-sub">Last six months &middot; collections compared with principal released</p>
            </div>
            <div class="chart-legend">
              <span class="legend-item"><span class="legend-dot" style="background:#128078"></span>Collections</span>
              <span class="legend-item"><span class="legend-dot" style="background:#173b5c"></span>Principal released</span>
            </div>
          </div>
          <div class="panel-body">
            <div class="chart-wrap">${renderTrendChart(data.trend || [])}</div>
          </div>
        </section>
        <section class="panel">
          <div class="panel-header">
            <div>
              <h2 class="panel-title">Portfolio mix</h2>
              <p class="panel-sub">All recorded loans by status</p>
            </div>
          </div>
          <div class="panel-body">
            ${renderPortfolioDonut(data)}
          </div>
        </section>
      </div>
      <div class="dash-row">
        ${interestPanel}
        ${renderInterestSnapshot(data)}
      </div>
      <div class="dash-row bottom">
        ${attentionPanel}
        ${recentPanel}
      </div>`;
  }

  function bind(data) {
    const view = document.getElementById('view');
    if (!view) return;

    $$('[data-attention-tab]', view).forEach((btn) => {
      btn.addEventListener('click', () => {
        attentionTab = btn.dataset.attentionTab;
        state.attentionTab = attentionTab;
        $$('[data-attention-tab]', view).forEach((item) => {
          const active = item.dataset.attentionTab === attentionTab;
          item.classList.toggle('active', active);
          item.setAttribute('aria-selected', String(active));
        });
        const body = document.getElementById('attention-body');
        if (body) body.innerHTML = attentionBody(data, attentionTab);
      });
    });

    $$('[data-goto]', view).forEach((btn) => {
      btn.addEventListener('click', () => {
        window.location.hash = `#/${btn.dataset.goto}`;
      });
    });
  }

  async function load(showSkeleton = true) {
    const token = ++loadToken;
    const view = document.getElementById('view');
    if (!view) return;
    if (showSkeleton) view.innerHTML = skeleton();
    try {
      const data = await api('/dashboard');
      if (token !== loadToken || state.route !== 'dashboard') return;
      lastData = data;
      state.dashboard = data;
      state.today = data.as_of;
      ECL.updateDateChip();
      if (state.attentionTab === null) {
        attentionTab = data.overdue.length ? 'overdue' : data.upcoming.length ? 'upcoming' : 'overdue';
      } else {
        attentionTab = state.attentionTab;
      }
      view.innerHTML = renderDashboard(data);
      bind(data);
    } catch (error) {
      if (token !== loadToken || state.route !== 'dashboard') return;
      renderError(view, 'We could not load the dashboard', error?.message || 'Please try again.', () => load(false));
    }
  }

  ECL.views.dashboard = {
    async enter() {
      state.routeReload = () => load(false);
      await load(true);
    },
  };
})();
