/* ECL — Loans view, loan form modal, loan detail drawer */
(function () {
  'use strict';

  const ECL = window.ECL;
  const {
    $, $$, esc, icon, peso, num, round2, formatDate, today, addDays,
    statusBadge, scheduleBadge, frequencyLabel, avatarClass, initials, loanRef, plural, dueInfo,
    api, state, toast, showOverlay, confirmDialog, setButtonLoading, renderError,
    debounce,
  } = ECL;

  let loadToken = 0;
  let drawerHandle = null;
  let drawerLoan = null;
  let drawerToken = 0;

  /* ======================================================================
     Loans list view
     ====================================================================== */

  function tableShell() {
    return `
      <div class="skeleton-page" style="padding:18px">
        <div class="skeleton skeleton-row"></div>
        <div class="skeleton skeleton-row"></div>
        <div class="skeleton skeleton-row"></div>
        <div class="skeleton skeleton-row"></div>
      </div>`;
  }

  function updateTabCounts(counts) {
    const map = { all: counts.all, active: counts.active, overdue: counts.overdue, paid: counts.paid };
    $$('[data-status]').forEach((btn) => {
      const el = btn.querySelector('.segment-count');
      if (el && Object.prototype.hasOwnProperty.call(map, btn.dataset.status)) {
        el.textContent = map[btn.dataset.status];
      }
    });
    $$('.segment-btn', document).forEach((btn) => btn.classList.toggle('active', btn.dataset.status === state.loanFilters.status));
  }

  function rowHint(loan) {
    const info = dueInfo(loan, today());
    if (info.tone === 'danger') return `<span class="danger-text">${esc(info.text)}</span>`;
    if (info.tone === 'teal') return `<span class="text-teal">${esc(info.text)}</span>`;
    if (info.tone === 'warn') return `<span style="color:var(--amber-700);font-weight:600">${esc(info.text)}</span>`;
    return esc(info.text);
  }

  function renderResults(data) {
    const container = document.getElementById('loans-results');
    if (!container) return;
    const filters = state.loanFilters;
    const hasFilters = Boolean(filters.search.trim()) || filters.status !== 'all';

    if (!data.loans.length) {
      if (!hasFilters && data.counts.all === 0) {
        container.innerHTML = `
          <div class="empty-state" style="padding:56px 20px">
            <div class="empty-icon teal">${icon('wallet')}</div>
            <div class="empty-title">No loans recorded yet</div>
            <div class="empty-text">Create your first emergency loan and ECL will automatically compute the weekly interest, installment schedule, and due date.</div>
            <button type="button" class="btn btn-primary" data-action="new-loan">${icon('plus')} Record your first loan</button>
          </div>`;
      } else {
        container.innerHTML = `
          <div class="empty-state" style="padding:52px 20px">
            <div class="empty-icon">${icon('search')}</div>
            <div class="empty-title">No loans match your filters</div>
            <div class="empty-text">Try a different borrower name, loan ID, or status.</div>
            <button type="button" class="btn btn-secondary" data-clear-loan-filters>${icon('x')} Clear filters</button>
          </div>`;
        const clear = container.querySelector('[data-clear-loan-filters]');
        if (clear) clear.addEventListener('click', () => {
          state.loanFilters = { status: 'all', search: '' };
          const search = document.getElementById('loan-search');
          if (search) search.value = '';
          updateTabCounts({ all: data.counts.all, active: data.counts.active, overdue: data.counts.overdue, paid: data.counts.paid });
          load(false);
        });
      }
      return;
    }

    const totals = data.loans.reduce((acc, loan) => ({
      outstanding: round2(acc.outstanding + loan.outstanding),
      base: round2(acc.base + loan.base_outstanding),
      penalty: round2(acc.penalty + loan.penalty_outstanding),
    }), { outstanding: 0, base: 0, penalty: 0 });

    const rows = data.loans.map((loan) => {
      const progress = Math.round((loan.progress || 0) * 100);
      return `
        <tr class="clickable" data-action="open-loan" data-id="${loan.id}" tabindex="0" aria-label="View loan details for ${esc(loan.borrower_name)}">
          <td>
            <div class="borrower-cell">
              <span class="avatar ${avatarClass(loan.status)}">${esc(initials(loan.borrower_name))}</span>
              <div class="borrower-cell-text">
                <div class="name">${esc(loan.borrower_name)}</div>
                <div class="cell-sub">${esc(loanRef(loan.id))}</div>
              </div>
            </div>
          </td>
          <td class="nowrap">${esc(formatDate(loan.loan_date))}</td>
          <td class="nowrap">
            <div>${esc(formatDate(loan.due_date))}</div>
            <div class="cell-sub">${rowHint(loan)}</div>
          </td>
          <td class="num money">${peso(loan.principal)}</td>
          <td class="nowrap">
            <div class="cell-primary">${esc(formatRate(loan.interest_rate))}% weekly &middot; ${loan.term_weeks} ${plural(loan.term_weeks, 'week')}</div>
            <div class="cell-sub">Interest ${peso(loan.interest_amount)} &middot; ${esc(frequencyLabel(loan.payment_frequency))} ${peso(loan.installment_amount)}</div>
          </td>
          <td class="num money">${peso(loan.total_receivable)}</td>
          <td class="num balance-cell">
            <div class="cell-strong ${loan.status === 'overdue' ? 'cell-red' : ''}">${peso(loan.outstanding)}</div>
            <div class="cell-sub">${loan.penalty_outstanding > 0 ? `incl. ${peso(loan.penalty_outstanding)} penalty` : `Paid ${peso(loan.paid_total)}`}</div>
            <div class="progress ${loan.status === 'overdue' ? 'overdue' : ''}" title="Base repaid: ${progress}%"><span style="width:${progress}%"></span></div>
          </td>
          <td>${statusBadge(loan.status)}</td>
          <td class="num">
            <button type="button" class="icon-btn" data-action="open-loan" data-id="${loan.id}" aria-label="View loan ${esc(loanRef(loan.id))}" title="View loan details">${icon('chevron-right')}</button>
          </td>
        </tr>`;
    }).join('');

    container.innerHTML = `
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>Borrower</th>
              <th>Loan Date</th>
              <th>Due Date</th>
              <th class="num">Principal</th>
              <th>Rate &amp; Term</th>
              <th class="num">Total Repayable</th>
              <th class="num">Balance</th>
              <th>Status</th>
              <th aria-label="Actions"></th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div class="table-footer">
        <span>Showing <strong>${data.loans.length}</strong> ${plural(data.loans.length, 'loan')}${hasFilters ? ' matching your filters' : ''}.</span>
        <span>Outstanding shown: <strong>${peso(totals.outstanding)}</strong>${totals.penalty > 0 ? ` &middot; incl. ${peso(totals.penalty)} penalties` : ''}</span>
      </div>`;
  }

  function formatRate(rate) {
    const n = Number(rate) || 0;
    return Number.isInteger(n) ? String(n) : String(round2(n));
  }

  async function load(showLoading = false) {
    const token = ++loadToken;
    const container = document.getElementById('loans-results');
    if (!container) return;
    if (showLoading) container.innerHTML = tableShell();
    else container.classList.add('table-loading');
    try {
      const params = new URLSearchParams();
      if (state.loanFilters.status !== 'all') params.set('status', state.loanFilters.status);
      if (state.loanFilters.search.trim()) params.set('search', state.loanFilters.search.trim());
      const query = params.toString();
      const data = await api(`/loans${query ? `?${query}` : ''}`);
      if (token !== loadToken || state.route !== 'loans') return;
      container.classList.remove('table-loading');
      updateTabCounts(data.counts);
      renderResults(data);
    } catch (error) {
      if (token !== loadToken || state.route !== 'loans') return;
      container.classList.remove('table-loading');
      renderError(container, 'Could not load loans', error?.message || 'Please try again.', () => load(true));
    }
  }

  const debouncedSearch = debounce(() => load(false), 260);

  ECL.views.loans = {
    async enter() {
      state.routeReload = () => load(false);
      const view = document.getElementById('view');
      const filters = state.loanFilters;
      view.innerHTML = `
        <div class="page-toolbar">
          <div class="toolbar-left">
            <div class="segmented" role="tablist" aria-label="Filter loans by status">
              <button type="button" class="segment-btn" data-status="all" role="tab">All <span class="segment-count">—</span></button>
              <button type="button" class="segment-btn" data-status="active" role="tab">Active <span class="segment-count">—</span></button>
              <button type="button" class="segment-btn" data-status="overdue" role="tab">Overdue <span class="segment-count">—</span></button>
              <button type="button" class="segment-btn" data-status="paid" role="tab">Paid <span class="segment-count">—</span></button>
            </div>
          </div>
          <div class="toolbar-right">
            <div class="search-box">
              ${icon('search')}
              <input type="search" id="loan-search" placeholder="Search borrower, notes, or loan ID…" aria-label="Search loans" autocomplete="off" value="${esc(filters.search)}">
            </div>
            <button type="button" class="btn btn-primary" data-action="new-loan">${icon('plus')} New Loan</button>
          </div>
        </div>
        <div id="loans-results" class="panel table-panel">${tableShell()}</div>`;

      $$('.segment-btn', view).forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.status === filters.status);
        btn.addEventListener('click', () => {
          if (state.loanFilters.status === btn.dataset.status) return;
          state.loanFilters.status = btn.dataset.status;
          $$('.segment-btn', view).forEach((b) => b.classList.toggle('active', b === btn));
          load(false);
        });
      });

      const search = document.getElementById('loan-search');
      if (search) {
        search.addEventListener('input', () => {
          state.loanFilters.search = search.value;
          debouncedSearch();
        });
      }

      await load(true);
    },
  };

  /* ======================================================================
     New / Edit loan modal
     ====================================================================== */

  function openLoanModal(options = {}) {
    const { loan = null, onSaved = null } = options;
    const isEdit = Boolean(loan);
    const todayStr = today();
    const initial = loan || {
      borrower_name: '',
      loan_date: todayStr,
      due_date: addDays(todayStr, 28),
      principal: '',
      interest_rate: 15,
      term_weeks: 4,
      payment_frequency: 'weekly',
      loan_expense: '',
      notes: '',
    };
    const autoDue = addDays(initial.loan_date, Number(initial.term_weeks || 0) * 7);
    let dueTouched = isEdit ? initial.due_date !== autoDue : false;

    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    overlay.innerHTML = `
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="loan-modal-title">
        <div class="modal-header">
          <div>
            <div class="modal-eyebrow">${isEdit ? `Edit loan &middot; ${esc(loanRef(loan.id))}` : 'Loans &middot; New record'}</div>
            <h2 class="modal-title" id="loan-modal-title">${isEdit ? 'Edit loan record' : 'Record a new loan'}</h2>
            <p class="modal-sub">${isEdit ? 'Update the borrower, schedule, or amounts. Balances recalculate automatically.' : 'Enter the borrower and loan details. Weekly interest defaults to 15% and all amounts are computed for you.'}</p>
          </div>
          <button type="button" class="icon-btn" data-close-modal aria-label="Close">${icon('x')}</button>
        </div>
        <div class="modal-body">
          <form id="loan-form" novalidate>
            <div class="loan-form-layout">
              <div class="form-main">
                <div class="form-banner" id="loan-form-banner" role="alert"></div>

                <div class="form-section" style="margin-top:14px">
                  <div class="form-section-title">Borrower &amp; schedule</div>
                  <div class="form-grid">
                    <div class="field span-2">
                      <label for="lf-borrower">Borrower full name</label>
                      <input class="form-control" id="lf-borrower" name="borrower_name" type="text" maxlength="120" placeholder="e.g. Maria Santos" autocomplete="off" data-field="borrower_name" data-autofocus value="${esc(initial.borrower_name)}">
                      <div class="field-error" data-error-for="borrower_name"></div>
                    </div>
                    <div class="field">
                      <label for="lf-loan-date">Loan date</label>
                      <input class="form-control" id="lf-loan-date" name="loan_date" type="date" max="${todayStr}" data-field="loan_date" value="${esc(initial.loan_date)}">
                      <div class="field-error" data-error-for="loan_date"></div>
                    </div>
                    <div class="field">
                      <label for="lf-term">Term <span class="optional">in weeks</span></label>
                      <div class="input-wrap">
                        <input class="form-control has-suffix" id="lf-term" name="term_weeks" type="number" min="1" max="520" step="1" inputmode="numeric" data-field="term_weeks" value="${esc(initial.term_weeks)}">
                        <span class="input-suffix">weeks</span>
                      </div>
                      <div class="field-error" data-error-for="term_weeks"></div>
                    </div>
                    <div class="field">
                      <label for="lf-frequency">Payment schedule</label>
                      <select class="form-control" id="lf-frequency" name="payment_frequency" data-field="payment_frequency">
                        <option value="weekly" ${initial.payment_frequency === 'monthly' ? '' : 'selected'}>Weekly installments</option>
                        <option value="monthly" ${initial.payment_frequency === 'monthly' ? 'selected' : ''}>Monthly installments</option>
                      </select>
                      <div class="field-hint">Weekly: one payment per week. Monthly: one payment per calendar month (4 weeks).</div>
                      <div class="field-error" data-error-for="payment_frequency"></div>
                    </div>
                    <div class="field">
                      <label for="lf-due-date">Due date</label>
                      <input class="form-control" id="lf-due-date" name="due_date" type="date" data-field="due_date" value="${esc(initial.due_date)}">
                      <div class="field-hint" id="lf-due-hint"></div>
                      <div class="field-error" data-error-for="due_date"></div>
                    </div>
                    <div class="field">
                      <label for="lf-interest">Weekly interest rate <span class="optional">default 15%</span></label>
                      <div class="input-wrap">
                        <input class="form-control has-suffix" id="lf-interest" name="interest_rate" type="number" min="0" max="100" step="0.01" inputmode="decimal" data-field="interest_rate" value="${esc(initial.interest_rate)}">
                        <span class="input-suffix">% / wk</span>
                      </div>
                      <div class="field-hint" id="lf-interest-hint">Charged weekly on the loan amount for the whole term.</div>
                      <div class="field-error" data-error-for="interest_rate"></div>
                    </div>
                  </div>
                </div>

                <div class="form-section">
                  <div class="form-section-title">Amount &amp; optional details</div>
                  <div class="form-grid">
                    <div class="field">
                      <label for="lf-principal">Loan amount <span class="optional">principal</span></label>
                      <div class="input-wrap">
                        <span class="input-prefix">₱</span>
                        <input class="form-control has-prefix" id="lf-principal" name="principal" type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="0.00" data-field="principal" value="${esc(initial.principal)}">
                      </div>
                      <div class="field-error" data-error-for="principal"></div>
                    </div>
                    <div class="field">
                      <label for="lf-expense">Loan expense <span class="optional">optional</span></label>
                      <div class="input-wrap">
                        <span class="input-prefix">₱</span>
                        <input class="form-control has-prefix" id="lf-expense" name="loan_expense" type="number" min="0" step="0.01" inputmode="decimal" placeholder="0.00" data-field="loan_expense" value="${esc(initial.loan_expense)}">
                      </div>
                      <div class="field-hint">Cost shouldered for this release; included in expenses, not added to the borrower's balance.</div>
                      <div class="field-error" data-error-for="loan_expense"></div>
                    </div>
                    <div class="field span-2">
                      <label for="lf-notes">Notes <span class="optional">optional</span></label>
                      <textarea class="form-control" id="lf-notes" name="notes" maxlength="2000" placeholder="Purpose of the loan, collateral, reminders, or other remarks…" data-field="notes">${esc(initial.notes)}</textarea>
                      <div class="field-error" data-error-for="notes"></div>
                    </div>
                  </div>
                </div>
              </div>

              <aside class="loan-summary-card" aria-label="Live loan summary">
                <div class="summary-eyebrow">Loan summary</div>
                <div class="summary-total-label">Total repayable</div>
                <div class="summary-total" id="sum-total">₱0.00</div>
                <div class="summary-rows">
                  <div class="summary-row"><span>Principal</span><strong id="sum-principal">₱0.00</strong></div>
                  <div class="summary-row"><span id="sum-weekly-interest-label">Weekly interest (15%)</span><strong id="sum-weekly-interest">₱0.00</strong></div>
                  <div class="summary-row"><span>Total interest</span><strong id="sum-interest">₱0.00</strong></div>
                  <div class="summary-row"><span id="sum-installment-label">Weekly installment</span><strong id="sum-installment">₱0.00</strong></div>
                  <div class="summary-row"><span>Installments</span><strong id="sum-count">4</strong></div>
                  <div class="summary-row"><span>Term</span><strong id="sum-term">4 weeks</strong></div>
                  <div class="summary-row"><span>Due date</span><strong id="sum-due">—</strong></div>
                  <div class="summary-row"><span>Loan expense</span><strong id="sum-expense">₱0.00</strong></div>
                </div>
                <div class="summary-note"><strong>₱100.00 per day</strong> penalty applies after the due date while any balance remains. Payments reduce the balance automatically.</div>
              </aside>
            </div>
          </form>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" data-close-modal>Cancel</button>
          <button type="submit" form="loan-form" class="btn btn-primary" id="loan-submit">${icon('check')} ${isEdit ? 'Save changes' : 'Record loan'}</button>
        </div>
      </div>`;

    let handle;
    handle = showOverlay(overlay, {
      initialFocus: overlay.querySelector('#lf-borrower'),
      onClose: () => {},
    });

    const form = overlay.querySelector('#loan-form');
    const banner = overlay.querySelector('#loan-form-banner');
    const submit = overlay.querySelector('#loan-submit');
    const fields = {
      borrower: overlay.querySelector('#lf-borrower'),
      loanDate: overlay.querySelector('#lf-loan-date'),
      term: overlay.querySelector('#lf-term'),
      frequency: overlay.querySelector('#lf-frequency'),
      dueDate: overlay.querySelector('#lf-due-date'),
      interest: overlay.querySelector('#lf-interest'),
      interestHint: overlay.querySelector('#lf-interest-hint'),
      principal: overlay.querySelector('#lf-principal'),
      expense: overlay.querySelector('#lf-expense'),
      notes: overlay.querySelector('#lf-notes'),
      dueHint: overlay.querySelector('#lf-due-hint'),
    };
    const sum = {
      total: overlay.querySelector('#sum-total'),
      principal: overlay.querySelector('#sum-principal'),
      weeklyInterestLabel: overlay.querySelector('#sum-weekly-interest-label'),
      weeklyInterest: overlay.querySelector('#sum-weekly-interest'),
      interest: overlay.querySelector('#sum-interest'),
      installmentLabel: overlay.querySelector('#sum-installment-label'),
      installment: overlay.querySelector('#sum-installment'),
      count: overlay.querySelector('#sum-count'),
      term: overlay.querySelector('#sum-term'),
      due: overlay.querySelector('#sum-due'),
      expense: overlay.querySelector('#sum-expense'),
    };

    overlay.querySelectorAll('[data-close-modal]').forEach((btn) => btn.addEventListener('click', () => handle.close(false)));

    function numeric(input) {
      const raw = String(input.value).trim();
      if (raw === '') return NaN;
      return Number(raw);
    }

    function rateValue() {
      const n = numeric(fields.interest);
      if (!Number.isFinite(n)) return 15;
      return n;
    }

    function updateDueHint() {
      if (dueTouched) {
        fields.dueHint.innerHTML = `Custom due date. <button type="button" class="link-btn" data-sync-due>Sync to term</button>`;
        const sync = fields.dueHint.querySelector('[data-sync-due]');
        if (sync) sync.addEventListener('click', () => {
          dueTouched = false;
          syncDue();
          updateSummary();
        });
      } else {
        fields.dueHint.textContent = 'Auto-calculated from loan date and term. You may edit it if needed.';
      }
    }

    function syncDue() {
      const base = fields.loanDate.value;
      const weeks = numeric(fields.term);
      if (base && Number.isInteger(weeks) && weeks >= 1 && weeks <= 520) {
        fields.dueDate.value = addDays(base, weeks * 7);
      }
      updateDueHint();
    }

    function updateSummary() {
      const principal = Number.isFinite(numeric(fields.principal)) && numeric(fields.principal) > 0 ? round2(numeric(fields.principal)) : 0;
      const rate = rateValue();
      const weeks = numeric(fields.term);
      const validWeeks = Number.isInteger(weeks) && weeks >= 1 && weeks <= 520 ? weeks : 0;
      const frequency = fields.frequency.value === 'monthly' ? 'monthly' : 'weekly';
      const weeklyInterest = round2(principal * rate / 100);
      const interest = validWeeks ? round2(weeklyInterest * validWeeks) : 0;
      const total = round2(principal + interest);
      const count = validWeeks
        ? (frequency === 'monthly' ? Math.max(1, Math.ceil(validWeeks / 4)) : validWeeks)
        : 0;
      const installment = count ? round2(total / count) : 0;
      const expense = Number.isFinite(numeric(fields.expense)) && numeric(fields.expense) > 0 ? round2(numeric(fields.expense)) : 0;
      const rateText = Number.isInteger(rate) ? String(rate) : String(round2(rate));

      sum.total.textContent = peso(total);
      sum.principal.textContent = peso(principal);
      sum.weeklyInterestLabel.textContent = `Weekly interest (${rateText}%)`;
      sum.weeklyInterest.textContent = peso(weeklyInterest);
      sum.interest.textContent = peso(interest);
      sum.installmentLabel.textContent = frequency === 'monthly' ? 'Monthly installment' : 'Weekly installment';
      sum.installment.textContent = count ? peso(installment) : '—';
      sum.count.textContent = count ? String(count) : '—';
      sum.term.textContent = validWeeks ? `${validWeeks} ${plural(validWeeks, 'week')}` : '—';
      sum.due.textContent = fields.dueDate.value ? formatDate(fields.dueDate.value) : '—';
      sum.expense.textContent = peso(expense);
      if (fields.interestHint) {
        fields.interestHint.textContent = validWeeks
          ? `Charged weekly: ${peso(weeklyInterest)} × ${validWeeks} ${plural(validWeeks, 'week')} = ${peso(interest)} total interest.`
          : 'Charged weekly on the loan amount for the whole term.';
      }
    }

    fields.loanDate.addEventListener('input', () => {
      if (!dueTouched) syncDue();
      updateSummary();
    });
    fields.term.addEventListener('input', () => {
      if (!dueTouched) syncDue();
      updateSummary();
    });
    fields.frequency.addEventListener('change', updateSummary);
    fields.dueDate.addEventListener('input', () => {
      dueTouched = true;
      updateDueHint();
      updateSummary();
    });
    [fields.principal, fields.interest, fields.expense].forEach((input) => {
      input.addEventListener('input', updateSummary);
    });
    fields.interest.addEventListener('blur', () => {
      if (String(fields.interest.value).trim() === '') {
        fields.interest.value = '15';
        updateSummary();
      }
    });

    function clearErrors() {
      banner.classList.remove('show');
      banner.textContent = '';
      overlay.querySelectorAll('.form-control.invalid').forEach((el) => el.classList.remove('invalid'));
      overlay.querySelectorAll('.field-error.show').forEach((el) => {
        el.classList.remove('show');
        el.textContent = '';
      });
    }

    function showErrors(error) {
      clearErrors();
      const errors = error?.errors || {};
      let firstInvalid = null;
      for (const [key, message] of Object.entries(errors)) {
        if (key === '_form' || key === 'loan' || !overlay.querySelector(`[data-field="${key}"]`)) {
          banner.textContent = errors._form || message;
          banner.classList.add('show');
          continue;
        }
        const input = overlay.querySelector(`[data-field="${key}"]`);
        const errorEl = overlay.querySelector(`[data-error-for="${key}"]`);
        input.classList.add('invalid');
        if (errorEl) {
          errorEl.textContent = message;
          errorEl.classList.add('show');
        }
        if (!firstInvalid) firstInvalid = input;
      }
      if (!banner.textContent && Object.keys(errors).length && (errors._form || errors.loan)) {
        banner.textContent = errors._form || errors.loan;
        banner.classList.add('show');
      }
      if (firstInvalid) {
        firstInvalid.focus({ preventScroll: false });
        firstInvalid.scrollIntoView({ block: 'center', behavior: 'smooth' });
      } else {
        banner.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      clearErrors();
      const rawRate = String(fields.interest.value).trim();
      const rawExpense = String(fields.expense.value).trim();
      const body = {
        borrower_name: fields.borrower.value,
        loan_date: fields.loanDate.value,
        due_date: fields.dueDate.value,
        principal: fields.principal.value,
        interest_rate: rawRate === '' ? 15 : fields.interest.value,
        term_weeks: fields.term.value,
        payment_frequency: fields.frequency.value,
        loan_expense: rawExpense === '' ? 0 : fields.expense.value,
        notes: fields.notes.value,
      };
      handle.entry.busy = true;
      setButtonLoading(submit, true, isEdit ? 'Saving…' : 'Recording…');
      try {
        const saved = isEdit
          ? await api(`/loans/${loan.id}`, { method: 'PUT', body })
          : await api('/loans', { method: 'POST', body });
        handle.entry.busy = false;
        handle.close(true);
        toast(isEdit ? 'Loan updated' : 'Loan recorded', 'success', `${loanRef(saved.id)} · ${saved.borrower_name} · ${peso(saved.total_receivable)} total repayable`);
        if (typeof onSaved === 'function') await onSaved(saved);
        if (typeof ECL.reloadCurrentRoute === 'function') await ECL.reloadCurrentRoute();
      } catch (error) {
        handle.entry.busy = false;
        setButtonLoading(submit, false);
        if (error?.errors && Object.keys(error.errors).length) {
          showErrors(error);
        } else {
          banner.textContent = error?.message || 'Unable to save the loan. Please try again.';
          banner.classList.add('show');
        }
      }
    });

    updateDueHint();
    updateSummary();
  }

  /* ======================================================================
     Loan detail drawer
     ====================================================================== */

  function drawerTemplate(loan) {
    const status = loan.status;
    const progress = Math.round((loan.progress || 0) * 100);
    const paid = loan.status === 'paid';
    const info = dueInfo(loan, today());
    const dueExtra = status === 'overdue'
      ? ` · ${loan.days_overdue} ${plural(loan.days_overdue, 'day')} overdue`
      : status === 'active'
        ? ` · ${info.text}`
        : '';

    const frequency = loan.payment_frequency === 'monthly' ? 'monthly' : 'weekly';
    const frequencyWord = frequency === 'monthly' ? 'Monthly' : 'Weekly';
    const periodWord = frequency === 'monthly' ? 'month' : 'week';
    const totalInstallments = loan.installment_count ?? (loan.schedule || []).length;
    const scheduleSummary = loan.schedule_summary || {};
    const paidInstallments = scheduleSummary.paid_count ?? (loan.schedule || []).filter((row) => row.status === 'paid').length;
    const remainingInstallments = scheduleSummary.remaining_amount ?? (loan.schedule || []).reduce((sum, row) => round2(sum + (row.remaining_amount || 0)), 0);

    const stats = [
      ['Principal', peso(loan.principal)],
      [`Interest (${formatRate(loan.interest_rate)}%/wk)`, peso(loan.interest_amount)],
      ['Total repayable', peso(loan.total_receivable)],
      ['Paid to date', peso(loan.paid_total)],
    ];

    const scheduleRows = (loan.schedule || []).map((row) => {
      const canPay = row.status !== 'paid' && loan.status !== 'paid';
      const sub = row.status === 'partial'
        ? `<span class="schedule-sub">${peso(row.covered_amount)} paid &middot; ${peso(row.remaining_amount)} left</span>`
        : '';
      return `
      <div class="schedule-row" title="Covered to date: ${peso(row.covered_amount)} &middot; Remaining: ${peso(row.remaining_amount)}">
        <span class="schedule-no">${row.installment_no}</span>
        <span class="schedule-date">${esc(formatDate(row.due_date))}${sub}</span>
        <span class="schedule-amount">${peso(row.amount)}</span>
        ${scheduleBadge(row.status)}
        ${canPay ? `<button type="button" class="schedule-pay-btn" data-pay-installment="${row.installment_no}" title="Record a payment for installment ${row.installment_no}">Pay</button>` : '<span></span>'}
      </div>`;
    }).join('');

    const paymentRows = (loan.payments || []).map((p) => {
      const { m, d } = { m: Number(p.payment_date.slice(5, 7)), d: Number(p.payment_date.slice(8, 10)) };
      const monthShort = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][m - 1];
      return `
        <div class="payment-row">
          <div class="pay-date"><span>${monthShort}</span><strong>${d}</strong></div>
          <div class="pay-main">
            <div class="pay-amount">${peso(p.amount)}${p.allocated_penalty > 0 ? `<span class="badge amber no-dot">incl. ${peso(p.allocated_penalty)} penalty</span>` : ''}</div>
            <div class="pay-meta">Applied: ${peso(p.allocated_penalty)} penalty &middot; ${peso(p.allocated_base)} principal &amp; interest</div>
            ${p.note ? `<div class="pay-note">${esc(p.note)}</div>` : ''}
          </div>
          <div class="pay-actions">
            <button type="button" class="icon-btn" data-edit-payment="${p.id}" title="Edit payment" aria-label="Edit payment of ${esc(peso(p.amount))} on ${esc(formatDate(p.payment_date))}">${icon('edit')}</button>
            <button type="button" class="icon-btn danger" data-delete-payment="${p.id}" title="Delete payment" aria-label="Delete payment of ${esc(peso(p.amount))} on ${esc(formatDate(p.payment_date))}">${icon('trash')}</button>
          </div>
        </div>`;
    }).join('');

    return `
      <div class="drawer-header">
        <div class="drawer-head-main">
          <span class="avatar ${avatarClass(status)}" style="width:44px;height:44px;border-radius:13px;font-size:13.5px">${esc(initials(loan.borrower_name))}</span>
          <div class="drawer-head-text">
            <h2 class="drawer-title" id="drawer-title">${esc(loan.borrower_name)}</h2>
            <div class="drawer-sub">
              <span>${esc(loanRef(loan.id))}</span>
              <span>&middot;</span>
              <span>Released ${esc(formatDate(loan.loan_date))}</span>
              <span>&middot;</span>
              ${statusBadge(status)}
            </div>
          </div>
        </div>
        <button type="button" class="icon-btn drawer-close" data-close-drawer aria-label="Close loan details">${icon('x')}</button>
      </div>

      <div class="drawer-body">
        <section class="loan-hero">
          <div class="loan-hero-top">
            <span class="loan-hero-label">Outstanding balance</span>
            ${statusBadge(status)}
          </div>
          <div class="loan-hero-value ${status === 'overdue' ? 'red' : ''}">${peso(loan.outstanding)}</div>
          <div class="loan-hero-meta">
            <span>Base ${peso(loan.base_outstanding)}</span>
            <span class="kpi-dot"></span>
            <span>Penalty ${peso(loan.penalty_outstanding)}</span>
            <span class="kpi-dot"></span>
            <span>Due ${esc(formatDate(loan.due_date))}</span>
          </div>
          <div class="progress ${status === 'overdue' ? 'overdue' : ''}"><span style="width:${progress}%"></span></div>
          <div class="progress-meta">
            <span>Base repaid: ${progress}%</span>
            <span>${peso(loan.base_paid)} of ${peso(loan.total_receivable)}</span>
          </div>
          <div class="detail-stats">
            ${stats.map(([label, value]) => `<div class="detail-stat"><div class="detail-stat-label">${esc(label)}</div><div class="detail-stat-value">${esc(value)}</div></div>`).join('')}
          </div>
        </section>

        <section class="detail-card">
          <div class="detail-card-head">
            <h3 class="detail-card-title">Loan information</h3>
            <span class="detail-card-note">Recorded ${esc(formatDate(loan.loan_date))}</span>
          </div>
          <div class="info-grid">
            <div class="info-item">
              <div class="info-label">Loan date</div>
              <div class="info-value">${esc(formatDate(loan.loan_date))}</div>
            </div>
            <div class="info-item">
              <div class="info-label">Due date</div>
              <div class="info-value ${status === 'overdue' ? 'bad' : status === 'paid' ? 'good' : ''}">${esc(formatDate(loan.due_date))}${esc(dueExtra)}</div>
            </div>
            <div class="info-item">
              <div class="info-label">Term</div>
              <div class="info-value">${loan.term_weeks} ${plural(loan.term_weeks, 'week')}</div>
            </div>
            <div class="info-item">
              <div class="info-label">Payment schedule</div>
              <div class="info-value">${frequencyWord} &middot; ${totalInstallments} ${plural(totalInstallments, 'installment')}</div>
            </div>
            <div class="info-item">
              <div class="info-label">Installment</div>
              <div class="info-value">${peso(loan.installment_amount)} per ${periodWord}</div>
            </div>
            <div class="info-item">
              <div class="info-label">Interest rate</div>
              <div class="info-value">${esc(formatRate(loan.interest_rate))}% weekly &middot; ${peso(loan.weekly_interest)}/week</div>
            </div>
            <div class="info-item">
              <div class="info-label">Total interest</div>
              <div class="info-value">${peso(loan.interest_amount)} over ${loan.term_weeks} ${plural(loan.term_weeks, 'week')}</div>
            </div>
            <div class="info-item">
              <div class="info-label">Penalty</div>
              <div class="info-value">${peso(loan.penalty_per_day)} per day after due date</div>
            </div>
            <div class="info-item">
              <div class="info-label">Loan-related expense</div>
              <div class="info-value">${Number(loan.loan_expense) > 0 ? peso(loan.loan_expense) : 'None'}</div>
            </div>
            <div class="info-item">
              <div class="info-label">Penalty accrued / paid</div>
              <div class="info-value">${peso(loan.penalty_accrued)} accrued &middot; ${peso(loan.penalty_paid)} paid</div>
            </div>
            <div class="info-item full">
              <div class="info-label">Notes</div>
              <div class="info-value notes">${loan.notes ? esc(loan.notes) : 'No notes recorded.'}</div>
            </div>
          </div>
        </section>

        <section class="detail-card">
          <div class="detail-card-head">
            <h3 class="detail-card-title">${frequencyWord} installment plan</h3>
            <span class="detail-card-note">${paidInstallments}/${totalInstallments} paid &middot; ${peso(remainingInstallments)} left</span>
          </div>
          <div class="schedule-list">${scheduleRows}</div>
          <p class="schedule-card-foot">Indicative plan only. The ${peso(loan.penalty_per_day)}/day penalty applies once the final due date (${esc(formatDate(loan.due_date))}) passes, not on each installment target.</p>
        </section>

        <section class="detail-card">
          <div class="detail-card-head">
            <h3 class="detail-card-title">Payment history</h3>
            <span class="detail-card-note">${(loan.payments || []).length} ${plural((loan.payments || []).length, 'payment')} recorded</span>
          </div>
          ${paymentRows || '<div class="empty-inline">No payments have been recorded for this loan yet.</div>'}
        </section>
      </div>

      <div class="drawer-footer">
        <button type="button" class="btn btn-soft-danger btn-sm" data-drawer-delete>${icon('trash')} <span>Delete</span></button>
        <div class="drawer-footer-actions">
          <button type="button" class="btn btn-secondary" data-drawer-edit>${icon('edit')} Edit loan</button>
          <button type="button" class="btn btn-teal" data-drawer-pay ${paid ? 'disabled title="This loan is fully settled."' : ''}>${icon('card')} ${paid ? 'Fully paid' : 'Record payment'}</button>
        </div>
      </div>`;
  }

  function paintDrawer(loan) {
    if (!drawerHandle) return;
    drawerLoan = loan;
    const drawer = drawerHandle.el.querySelector('.drawer');
    if (!drawer) return;
    const scrollEl = drawer.querySelector('.drawer-body');
    const scrollTop = scrollEl ? scrollEl.scrollTop : 0;
    drawer.innerHTML = drawerTemplate(loan);
    const newScroll = drawer.querySelector('.drawer-body');
    if (newScroll) newScroll.scrollTop = scrollTop;

    const overlay = drawerHandle.el;
    overlay.querySelector('[data-close-drawer]').addEventListener('click', () => drawerHandle && drawerHandle.close(false));

    const payBtn = overlay.querySelector('[data-drawer-pay]');
    if (payBtn) payBtn.addEventListener('click', () => {
      if (drawerLoan.status === 'paid') return;
      ECL.actions.openPaymentModal({
        loan: drawerLoan,
        onSaved: async (updated) => {
          if (updated) paintDrawer(updated);
        },
      });
    });

    overlay.querySelectorAll('[data-pay-installment]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!drawerLoan || drawerLoan.status === 'paid') return;
        const installmentNo = Number(btn.dataset.payInstallment);
        const row = (drawerLoan.schedule || []).find((item) => item.installment_no === installmentNo);
        if (!row) return;
        const frequency = drawerLoan.payment_frequency === 'monthly' ? 'monthly' : 'weekly';
        ECL.actions.openPaymentModal({
          loan: drawerLoan,
          presetAmount: row.remaining_amount > 0 ? row.remaining_amount : row.amount,
          presetNote: `Installment #${row.installment_no} (${frequency})`,
          onSaved: async (updated) => {
            if (updated) paintDrawer(updated);
          },
        });
      });
    });

    const editBtn = overlay.querySelector('[data-drawer-edit]');
    if (editBtn) editBtn.addEventListener('click', () => {
      ECL.actions.openLoanModal({
        loan: drawerLoan,
        onSaved: async (updated) => {
          if (updated) paintDrawer(updated);
        },
      });
    });

    const deleteBtn = overlay.querySelector('[data-drawer-delete]');
    if (deleteBtn) deleteBtn.addEventListener('click', async () => {
      const count = (drawerLoan.payments || []).length;
      const ok = await confirmDialog({
        title: 'Delete this loan?',
        message: `This permanently deletes <strong>${esc(loanRef(drawerLoan.id))} — ${esc(drawerLoan.borrower_name)}</strong>${count ? ` and its <strong>${count} recorded ${plural(count, 'payment')}</strong>` : ''}. Any loan-related expense will also be removed from reports and the Excel workbook. This cannot be undone.`,
        confirmLabel: 'Delete loan',
        iconName: 'trash',
      });
      if (!ok) return;
      try {
        await api(`/loans/${drawerLoan.id}`, { method: 'DELETE' });
        const handle = drawerHandle;
        drawerHandle = null;
        drawerLoan = null;
        if (handle) handle.close(true);
        toast('Loan deleted', 'success', `${loanRef(loan.id)} — ${loan.borrower_name} was removed from the ledger.`);
        if (typeof ECL.reloadCurrentRoute === 'function') await ECL.reloadCurrentRoute();
      } catch (error) {
        toast('Could not delete loan', 'error', error?.message || 'Please try again.');
      }
    });

    overlay.querySelectorAll('[data-edit-payment]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const paymentId = Number(btn.dataset.editPayment);
        const payment = (drawerLoan.payments || []).find((p) => p.id === paymentId);
        if (!payment) return;
        ECL.actions.openPaymentModal({
          loan: drawerLoan,
          payment,
          onSaved: async (updated) => {
            if (updated) paintDrawer(updated);
          },
        });
      });
    });

    overlay.querySelectorAll('[data-delete-payment]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const paymentId = Number(btn.dataset.deletePayment);
        const payment = (drawerLoan.payments || []).find((p) => p.id === paymentId);
        if (!payment) return;
        const ok = await confirmDialog({
          title: 'Delete this payment?',
          message: `Delete the <strong>${esc(peso(payment.amount))}</strong> payment recorded on <strong>${esc(formatDate(payment.payment_date))}</strong>? The loan balance, penalties, and reports will be recalculated automatically.`,
          confirmLabel: 'Delete payment',
          iconName: 'trash',
        });
        if (!ok) return;
        try {
          const updated = await api(`/payments/${paymentId}`, { method: 'DELETE' });
          paintDrawer(updated);
          toast('Payment deleted', 'success', `Balance recalculated: ${peso(updated.outstanding)} outstanding.`);
          if (typeof ECL.reloadCurrentRoute === 'function') await ECL.reloadCurrentRoute();
        } catch (error) {
          toast('Could not delete payment', 'error', error?.message || 'Please try again.');
        }
      });
    });
  }

  async function openLoanDetail(id) {
    const token = ++drawerToken;
    try {
      const loan = await api(`/loans/${id}`);
      if (token !== drawerToken) return;
      if (drawerHandle) {
        const old = drawerHandle;
        drawerHandle = null;
        old.close(false);
      }
      const overlay = document.createElement('div');
      overlay.className = 'drawer-overlay';
      const drawer = document.createElement('aside');
      drawer.className = 'drawer';
      drawer.setAttribute('role', 'dialog');
      drawer.setAttribute('aria-modal', 'true');
      drawer.setAttribute('aria-labelledby', 'drawer-title');
      overlay.appendChild(drawer);
      const previousHandle = {
        el: overlay,
        close: null,
        entry: null,
      };
      drawerHandle = previousHandle;
      const handle = showOverlay(overlay, {
        initialFocus: null,
        onClose: () => {
          if (drawerHandle === handle) {
            drawerHandle = null;
            drawerLoan = null;
          }
        },
      });
      drawerHandle = handle;
      paintDrawer(loan);
      const closeBtn = overlay.querySelector('[data-close-drawer]');
      if (closeBtn) {
        try { closeBtn.focus({ preventScroll: true }); } catch { /* noop */ }
      }
    } catch (error) {
      toast('Could not open loan details', 'error', error?.message || 'Please try again.');
    }
  }

  ECL.actions = ECL.actions || {};
  ECL.actions.openLoanModal = openLoanModal;
  ECL.actions.openLoanDetail = openLoanDetail;
})();
