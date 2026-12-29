/* ECL — Payments view and payment modal */
(function () {
  'use strict';

  const ECL = window.ECL;
  const {
    $, $$, esc, icon, peso, formatDate, formatMonth, today, avatarClass,
    initials, loanRef, paymentRef, plural, frequencyLabel, api, state, toast, showOverlay, confirmDialog,
    setButtonLoading, renderError, debounce,
  } = ECL;

  let loadToken = 0;
  let lastPayments = [];

  /* ======================================================================
     Payments list view
     ====================================================================== */

  function skeletonRows() {
    return `
      <div class="skeleton-page" style="padding:18px">
        <div class="skeleton skeleton-row"></div>
        <div class="skeleton skeleton-row"></div>
        <div class="skeleton skeleton-row"></div>
        <div class="skeleton skeleton-row"></div>
      </div>`;
  }

  function renderPayments(data) {
    const container = document.getElementById('payments-results');
    if (!container) return;
    lastPayments = data.payments;
    const filters = state.paymentFilters;
    const hasFilters = Boolean(filters.search.trim() || filters.month);

    if (!data.payments.length) {
      if (hasFilters) {
        const scope = filters.month ? ` in ${esc(formatMonth(filters.month))}` : '';
        container.innerHTML = `
          <div class="empty-state" style="padding:52px 20px">
            <div class="empty-icon">${icon('search')}</div>
            <div class="empty-title">No payments match your filters</div>
            <div class="empty-text">No payments were found${scope}${filters.search.trim() ? ` for “${esc(filters.search.trim())}”` : ''}. Try a different search or month.</div>
            <button type="button" class="btn btn-secondary" data-clear-payment-filters>${icon('x')} Clear filters</button>
          </div>`;
      } else {
        container.innerHTML = `
          <div class="empty-state" style="padding:56px 20px">
            <div class="empty-icon teal">${icon('card')}</div>
            <div class="empty-title">No payments recorded yet</div>
            <div class="empty-text">Record a payment against an open loan and it will appear here. Every payment automatically reduces the borrower's balance.</div>
            <button type="button" class="btn btn-primary" data-action="record-payment">${icon('plus')} Record a payment</button>
          </div>`;
      }
      return;
    }

    const rows = data.payments.map((p) => `
      <tr class="clickable" data-open-loan="${p.loan_id}" tabindex="0" aria-label="Open loan for ${esc(p.borrower_name)}">
        <td class="nowrap">
          <div class="cell-primary">${esc(formatDate(p.payment_date))}</div>
          <div class="cell-sub">${esc(paymentRef(p.id))}</div>
        </td>
        <td>
          <div class="borrower-cell">
            <span class="avatar sm teal">${esc(initials(p.borrower_name))}</span>
            <div class="borrower-cell-text">
              <div class="name">${esc(p.borrower_name)}</div>
              <div class="cell-sub">${esc(loanRef(p.loan_id))}</div>
            </div>
          </div>
        </td>
        <td class="num"><span class="cell-strong">${peso(p.amount)}</span></td>
        <td>
          <div class="alloc">
            <span class="alloc-pill base" title="Applied to principal and interest">${peso(p.allocated_base)} principal &amp; interest</span>
            ${p.allocated_penalty > 0 ? `<span class="alloc-pill pen" title="Applied to penalties">${peso(p.allocated_penalty)} penalty</span>` : ''}
          </div>
        </td>
        <td class="cell-wrap">${p.note ? esc(p.note) : '<span class="muted">—</span>'}</td>
        <td class="num">
          <div class="cell-actions">
            <button type="button" class="icon-btn" data-edit-payment="${p.id}" title="Edit payment" aria-label="Edit payment ${esc(paymentRef(p.id))}">${icon('edit')}</button>
            <button type="button" class="icon-btn danger" data-delete-payment="${p.id}" title="Delete payment" aria-label="Delete payment ${esc(paymentRef(p.id))}">${icon('trash')}</button>
          </div>
        </td>
      </tr>`).join('');

    container.innerHTML = `
      <div class="result-bar">
        <div class="result-bar-left">
          <span class="result-bar-icon">${icon('card')}</span>
          <span><strong>${data.count}</strong> ${plural(data.count, 'payment')}${filters.month ? ` in ${esc(formatMonth(filters.month))}` : ' (all time)'}</span>
        </div>
        <div class="result-bar-total">
          <span>Total collected</span>
          <strong>${peso(data.total)}</strong>
        </div>
      </div>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Borrower</th>
              <th class="num">Amount</th>
              <th>Allocation</th>
              <th>Note</th>
              <th class="num" aria-label="Actions"></th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div class="table-footer">
        <span>Click a row to open the loan ledger.</span>
        <span>Allocations follow the oldest-first payment replay (penalties first, then principal &amp; interest).</span>
      </div>`;
  }

  async function load(showLoading = true) {
    const token = ++loadToken;
    const container = document.getElementById('payments-results');
    if (!container) return;
    if (showLoading) container.innerHTML = skeletonRows();
    else container.classList.add('table-loading');
    try {
      const filters = state.paymentFilters;
      const params = new URLSearchParams();
      if (filters.search.trim()) params.set('search', filters.search.trim());
      if (filters.month) params.set('month', filters.month);
      const query = params.toString();
      const data = await api(`/payments${query ? `?${query}` : ''}`);
      if (token !== loadToken || state.route !== 'payments') return;
      container.classList.remove('table-loading');
      renderPayments(data);
    } catch (error) {
      if (token !== loadToken || state.route !== 'payments') return;
      container.classList.remove('table-loading');
      renderError(container, 'Could not load payments', error?.message || 'Please try again.', () => load(true));
    }
  }

  const debouncedSearch = debounce(() => load(false), 260);

  async function deletePayment(payment) {
    const ok = await confirmDialog({
      title: 'Delete this payment?',
      message: `Delete the <strong>${esc(peso(payment.amount))}</strong> payment from <strong>${esc(payment.borrower_name)}</strong> recorded on <strong>${esc(formatDate(payment.payment_date))}</strong>? The loan balance, penalties, and reports will be recalculated automatically.`,
      confirmLabel: 'Delete payment',
      iconName: 'trash',
    });
    if (!ok) return;
    try {
      const updated = await api(`/payments/${payment.id}`, { method: 'DELETE' });
      toast('Payment deleted', 'success', `${payment.borrower_name} · remaining balance ${peso(updated.outstanding)}.`);
      await ECL.reloadCurrentRoute();
    } catch (error) {
      toast('Could not delete payment', 'error', error?.message || 'Please try again.');
    }
  }

  function bindResults(container) {
    container.addEventListener('click', (event) => {
      const editBtn = event.target.closest('[data-edit-payment]');
      if (editBtn) {
        const payment = lastPayments.find((p) => p.id === Number(editBtn.dataset.editPayment));
        if (payment) ECL.actions.openPaymentModal({ payment });
        return;
      }
      const delBtn = event.target.closest('[data-delete-payment]');
      if (delBtn) {
        const payment = lastPayments.find((p) => p.id === Number(delBtn.dataset.deletePayment));
        if (payment) deletePayment(payment);
        return;
      }
      const clearBtn = event.target.closest('[data-clear-payment-filters]');
      if (clearBtn) {
        state.paymentFilters = { search: '', month: '' };
        const search = document.getElementById('payment-search');
        const month = document.getElementById('payment-month');
        if (search) search.value = '';
        if (month) month.value = '';
        const clearMonth = document.getElementById('payment-month-clear');
        if (clearMonth) clearMonth.hidden = true;
        load(true);
        return;
      }
      const row = event.target.closest('[data-open-loan]');
      if (row) ECL.actions.openLoanDetail(Number(row.dataset.openLoan));
    });
  }

  ECL.views.payments = {
    async enter() {
      state.routeReload = () => load(false);
      const view = document.getElementById('view');
      const filters = state.paymentFilters;
      view.innerHTML = `
        <div class="page-toolbar">
          <div class="toolbar-left">
            <div class="search-box">
              ${icon('search')}
              <input type="search" id="payment-search" placeholder="Search borrower, note, or reference…" aria-label="Search payments" autocomplete="off" value="${esc(filters.search)}">
            </div>
            <label class="month-field" title="Filter payments by month">
              ${icon('calendar')}
              <input type="month" id="payment-month" aria-label="Filter payments by month" max="${esc(state.currentMonth)}" value="${esc(filters.month)}">
            </label>
            <button type="button" class="btn btn-ghost btn-sm" id="payment-month-clear" ${filters.month ? '' : 'hidden'} title="Show payments from all months">${icon('x')} All months</button>
          </div>
          <div class="toolbar-right">
            <button type="button" class="btn btn-primary" data-action="record-payment">${icon('plus')} Record Payment</button>
          </div>
        </div>
        <div id="payments-results" class="panel table-panel">${skeletonRows()}</div>`;

      const search = document.getElementById('payment-search');
      search.addEventListener('input', () => {
        state.paymentFilters.search = search.value;
        debouncedSearch();
      });

      const month = document.getElementById('payment-month');
      const monthClear = document.getElementById('payment-month-clear');
      month.addEventListener('change', () => {
        state.paymentFilters.month = month.value || '';
        monthClear.hidden = !state.paymentFilters.month;
        load(true);
      });
      monthClear.addEventListener('click', () => {
        state.paymentFilters.month = '';
        month.value = '';
        monthClear.hidden = true;
        load(true);
      });

      bindResults(document.getElementById('payments-results'));
      await load(true);
    },
  };

  /* ======================================================================
     Record / edit payment modal
     ====================================================================== */

  function openPaymentModal(options = {}) {
    const {
      loan: initialLoan = null,
      loanId = null,
      payment = null,
      onSaved = null,
      presetAmount = null,
      presetNote = null,
    } = options;
    const isEdit = Boolean(payment);
    const needsSelect = !isEdit && !initialLoan && !loanId;
    let currentLoan = initialLoan;
    let openLoans = [];
    let preview = null;
    let previewSeq = 0;
    let refs = null;

    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    overlay.innerHTML = `
      <div class="modal modal-sm" role="dialog" aria-modal="true" aria-labelledby="pay-modal-title">
        <div class="modal-header">
          <div>
            <div class="modal-eyebrow">${isEdit ? `Payments &middot; ${esc(paymentRef(payment.id))}` : 'Payments &middot; New entry'}</div>
            <h2 class="modal-title" id="pay-modal-title">${isEdit ? 'Edit payment' : 'Record a payment'}</h2>
            <p class="modal-sub">${isEdit ? 'Update the date, amount, or note. Balances and penalties recalculate automatically.' : 'The payment is deducted from the balance immediately. Overdue penalties are applied first.'}</p>
          </div>
          <button type="button" class="icon-btn" data-close-modal aria-label="Close">${icon('x')}</button>
        </div>
        <div class="modal-body" id="pm-body">
          <div class="empty-state" style="padding:34px 10px">
            <span class="btn-spinner" style="width:22px;height:22px;color:var(--teal-600);border-width:3px"></span>
            <div class="empty-text" style="margin-top:12px">Loading loan details…</div>
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" data-close-modal>Cancel</button>
          <button type="submit" form="payment-form" class="btn btn-teal" id="pm-submit" disabled>${icon('check')} ${isEdit ? 'Save payment' : 'Record payment'}</button>
        </div>
      </div>`;

    const handle = showOverlay(overlay, { backdropDismiss: true });
    const body = overlay.querySelector('#pm-body');
    const submit = overlay.querySelector('#pm-submit');
    overlay.querySelectorAll('[data-close-modal]').forEach((btn) => btn.addEventListener('click', () => handle.close(false)));

    function clearErrors() {
      if (!refs) return;
      if (refs.banner) {
        refs.banner.classList.remove('show');
        refs.banner.textContent = '';
      }
      body.querySelectorAll('.form-control.invalid').forEach((el) => el.classList.remove('invalid'));
      body.querySelectorAll('.field-error.show').forEach((el) => {
        el.classList.remove('show');
        el.textContent = '';
      });
    }

    function showErrors(error) {
      if (!refs) return;
      clearErrors();
      const errors = error?.errors || {};
      const map = {
        payment_date: refs.date,
        amount: refs.amount,
        note: refs.note,
        loan: refs.loanSelect,
      };
      let firstInvalid = null;
      for (const [key, message] of Object.entries(errors)) {
        const input = map[key];
        const errorEl = body.querySelector(`[data-error-for="${key}"]`);
        if (!input || !errorEl) {
          refs.banner.textContent = errors._form || message;
          refs.banner.classList.add('show');
          continue;
        }
        input.classList.add('invalid');
        errorEl.textContent = message;
        errorEl.classList.add('show');
        if (!firstInvalid) firstInvalid = input;
      }
      if (firstInvalid) {
        firstInvalid.focus({ preventScroll: false });
        firstInvalid.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }

    function statusText(loan) {
      if (loan.status === 'overdue') return `${loan.days_overdue} ${plural(loan.days_overdue, 'day')} overdue`;
      if (loan.status === 'paid') return 'Fully paid';
      return 'Active';
    }

    function renderLoanCard() {
      const card = body.querySelector('#pm-loan-card');
      if (!card || !currentLoan) return;
      card.innerHTML = `
        <span class="avatar sm ${avatarClass(currentLoan.status)}">${esc(initials(currentLoan.borrower_name))}</span>
        <div class="pay-loan-main">
          <div class="pay-loan-name">${esc(currentLoan.borrower_name)}</div>
          <div class="pay-loan-sub">${esc(loanRef(currentLoan.id))} &middot; Due ${esc(formatDate(currentLoan.due_date))} &middot; ${esc(statusText(currentLoan))}</div>
        </div>
        <div class="list-side">
          <div class="list-amount ${currentLoan.status === 'overdue' ? 'red' : ''}">${peso(currentLoan.outstanding)}</div>
          <div class="list-note">current balance</div>
        </div>`;
    }

    function previewNote(pv) {
      if (pv.note) return { text: pv.note, tone: 'danger' };
      if (pv.outstanding <= 0) {
        return { text: `This loan is fully settled as of ${formatDate(pv.as_of)}. No payment is needed on this date.`, tone: 'danger' };
      }
      if (pv.status === 'overdue' && pv.days_overdue > 0) {
        return {
          text: `${pv.days_overdue} ${plural(pv.days_overdue, 'day')} overdue — ${peso(pv.penalty_outstanding)} in penalties (${peso(currentLoan?.penalty_per_day || 100)}/day) is included in the balance due.`,
          tone: '',
        };
      }
      if (pv.penalty_outstanding > 0) {
        return { text: `Includes ${peso(pv.penalty_outstanding)} in accrued penalties.`, tone: '' };
      }
      return { text: '', tone: '' };
    }

    function paintPreview() {
      if (!refs || !refs.previewEls || !preview) return;
      const pvEls = refs.previewEls;
      pvEls.base.textContent = peso(preview.base_outstanding);
      pvEls.penalty.textContent = peso(preview.penalty_outstanding);
      pvEls.total.textContent = peso(preview.outstanding);
      const note = previewNote(preview);
      pvEls.note.textContent = note.text;
      pvEls.note.className = `preview-note ${note.tone}`;
      const settled = preview.outstanding <= 0 || Boolean(preview.note);
      submit.disabled = settled;
      if (refs.installmentChip) {
        refs.installmentChip.disabled = settled;
        const installment = Number(currentLoan.installment_amount ?? currentLoan.weekly_installment) || 0;
        const frequency = frequencyLabel(currentLoan.payment_frequency).toLowerCase();
        refs.installmentChip.title = settled ? 'Nothing due on this date' : `Set amount to the ${frequency} installment (${peso(installment)})`;
      }
      if (refs.fullChip) {
        refs.fullChip.disabled = settled;
        refs.fullChip.title = settled ? 'Nothing due on this date' : 'Set amount to the full balance due on the payment date';
      }
    }

    function updateChips() {
      if (!refs || !refs.installmentChip || !preview) return;
      const outstanding = preview.outstanding;
      const frequency = currentLoan.payment_frequency === 'monthly' ? 'monthly' : 'weekly';
      const installmentAmount = Number(currentLoan.installment_amount ?? currentLoan.weekly_installment) || 0;
      const installment = Math.min(installmentAmount, outstanding);
      refs.installmentChip.textContent = outstanding > 0 && installment > 0
        ? `${frequencyLabel(frequency)} installment · ${peso(installment)}`
        : `${frequencyLabel(frequency)} installment`;
      refs.fullChip.textContent = outstanding > 0 ? `Full balance · ${peso(outstanding)}` : 'Full balance';
    }

    async function refreshPreview() {
      const seq = ++previewSeq;
      preview = null;
      if (!refs || !refs.date || !currentLoan) {
        submit.disabled = true;
        return;
      }
      const date = refs.date.value || today();
      if (refs.previewEls) {
        refs.previewEls.base.textContent = '…';
        refs.previewEls.penalty.textContent = '…';
        refs.previewEls.total.textContent = '…';
        refs.previewEls.note.textContent = '';
        refs.previewEls.note.className = 'preview-note';
      }
      submit.disabled = true;
      const params = new URLSearchParams({ date });
      if (isEdit) params.set('excludePaymentId', String(payment.id));
      try {
        const pv = await api(`/loans/${currentLoan.id}/preview?${params.toString()}`);
        if (seq !== previewSeq || !handle.el.isConnected) return;
        preview = pv;
        paintPreview();
        updateChips();
      } catch (error) {
        if (seq !== previewSeq || !handle.el.isConnected) return;
        if (refs.previewEls) {
          refs.previewEls.base.textContent = '—';
          refs.previewEls.penalty.textContent = '—';
          refs.previewEls.total.textContent = '—';
          refs.previewEls.note.textContent = error?.message || 'Could not calculate the balance for this date.';
          refs.previewEls.note.className = 'preview-note danger';
        }
        submit.disabled = true;
      }
    }

    function renderFields() {
      const fields = body.querySelector('#pm-fields');
      if (!fields) return;
      if (!currentLoan) {
        previewSeq += 1;
        preview = null;
        fields.innerHTML = '';
        if (refs) {
          refs.date = null;
          refs.amount = null;
          refs.note = null;
          refs.installmentChip = null;
          refs.fullChip = null;
          refs.previewEls = null;
        }
        submit.disabled = true;
        return;
      }

      const defaultDate = isEdit
        ? payment.payment_date
        : (today() >= currentLoan.loan_date ? today() : currentLoan.loan_date);
      const defaultAmount = isEdit
        ? payment.amount
        : (presetAmount !== null && presetAmount !== undefined && presetAmount !== '' ? presetAmount : '');
      const defaultNote = isEdit ? (payment.note || '') : (presetNote ?? '');

      fields.innerHTML = `
        <div class="form-grid">
          <div class="field">
            <label for="pm-date">Payment date</label>
            <input class="form-control" id="pm-date" name="payment_date" type="date" data-field="payment_date" value="${esc(defaultDate)}" min="${esc(currentLoan.loan_date)}" max="${esc(today())}">
            <div class="field-error" data-error-for="payment_date"></div>
          </div>
          <div class="field">
            <label for="pm-amount">Amount received</label>
            <div class="input-wrap">
              <span class="input-prefix">₱</span>
              <input class="form-control has-prefix" id="pm-amount" name="amount" type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="0.00" autocomplete="off" data-field="amount" value="${esc(defaultAmount)}">
            </div>
            <div class="field-error" data-error-for="amount"></div>
          </div>
        </div>
        <div class="quick-amounts" style="margin-top:9px">
          <button type="button" class="chip-btn" id="pm-chip-installment">Installment</button>
          <button type="button" class="chip-btn" id="pm-chip-full">Full balance</button>
        </div>
        <div class="preview-grid" aria-live="polite">
          <div class="preview-box">
            <div class="preview-label">Balance due</div>
            <div class="preview-value" id="pv-base">—</div>
          </div>
          <div class="preview-box">
            <div class="preview-label">Penalty</div>
            <div class="preview-value" id="pv-penalty">—</div>
          </div>
          <div class="preview-box total">
            <div class="preview-label">Total due</div>
            <div class="preview-value" id="pv-total">—</div>
          </div>
        </div>
        <div class="preview-note" id="pv-note" role="status"></div>
        <div class="field">
          <label for="pm-note">Note <span class="optional">optional</span></label>
          <textarea class="form-control" id="pm-note" name="note" maxlength="500" placeholder="e.g. Installment #2, GCash reference, partial payment…" style="min-height:70px">${esc(defaultNote)}</textarea>
          <div class="field-error" data-error-for="note"></div>
        </div>`;

      refs.date = fields.querySelector('#pm-date');
      refs.amount = fields.querySelector('#pm-amount');
      refs.note = fields.querySelector('#pm-note');
      refs.installmentChip = fields.querySelector('#pm-chip-installment');
      refs.fullChip = fields.querySelector('#pm-chip-full');
      refs.previewEls = {
        base: fields.querySelector('#pv-base'),
        penalty: fields.querySelector('#pv-penalty'),
        total: fields.querySelector('#pv-total'),
        note: fields.querySelector('#pv-note'),
      };

      refs.date.addEventListener('change', () => {
        if (!refs.date.value) {
          refs.date.value = today() >= currentLoan.loan_date ? today() : currentLoan.loan_date;
        }
        clearErrors();
        refreshPreview();
      });
      refs.amount.addEventListener('input', clearErrors);
      refs.note.addEventListener('input', clearErrors);
      refs.installmentChip.addEventListener('click', () => {
        if (!currentLoan || !preview) return;
        const installmentAmount = Number(currentLoan.installment_amount ?? currentLoan.weekly_installment) || 0;
        const value = Math.min(installmentAmount, preview.outstanding);
        if (value > 0) {
          refs.amount.value = value.toFixed(2);
          refs.amount.focus();
          clearErrors();
        }
      });
      refs.fullChip.addEventListener('click', () => {
        if (!preview || preview.outstanding <= 0) return;
        refs.amount.value = preview.outstanding.toFixed(2);
        refs.amount.focus();
        clearErrors();
      });

      refs.form.onsubmit = async (event) => {
        event.preventDefault();
        if (!currentLoan) {
          refs.banner.textContent = 'Select a loan first.';
          refs.banner.classList.add('show');
          return;
        }
        clearErrors();
        const payload = {
          payment_date: refs.date.value,
          amount: refs.amount.value,
          note: refs.note.value,
        };
        handle.entry.busy = true;
        setButtonLoading(submit, true, isEdit ? 'Saving…' : 'Recording…');
        try {
          const updated = isEdit
            ? await api(`/payments/${payment.id}`, { method: 'PUT', body: payload })
            : await api(`/loans/${currentLoan.id}/payments`, { method: 'POST', body: payload });
          handle.entry.busy = false;
          if (updated.status === 'paid') {
            toast(isEdit ? 'Payment updated' : 'Payment recorded', 'success', `${updated.borrower_name} — loan fully settled. Outstanding balance is ${peso(0)}.`);
          } else {
            toast(
              isEdit ? 'Payment updated' : 'Payment recorded',
              'success',
              `${updated.borrower_name} — remaining balance ${peso(updated.outstanding)} (base ${peso(updated.base_outstanding)}${updated.penalty_outstanding > 0 ? ` + penalty ${peso(updated.penalty_outstanding)}` : ''}).`,
            );
          }
          handle.close(true);
          if (typeof onSaved === 'function') await onSaved(updated);
          if (typeof ECL.reloadCurrentRoute === 'function') await ECL.reloadCurrentRoute();
        } catch (error) {
          handle.entry.busy = false;
          setButtonLoading(submit, false);
          if (error?.errors && Object.keys(error.errors).length) showErrors(error);
          else {
            refs.banner.textContent = error?.message || 'Unable to save the payment. Please try again.';
            refs.banner.classList.add('show');
          }
        }
      };

      refreshPreview();
      try { refs.amount.focus({ preventScroll: true }); } catch { /* noop */ }
    }

    function paint() {
      if (!handle.el.isConnected) return;

      if (needsSelect && openLoans.length === 0) {
        body.innerHTML = `
          <div class="empty-state" style="padding:30px 10px 24px">
            <div class="empty-icon green">${icon('check-circle')}</div>
            <div class="empty-title">No open loans</div>
            <div class="empty-text">Every recorded loan is already fully paid. Create a new loan first, then record its payments here.</div>
          </div>`;
        submit.disabled = true;
        return;
      }

      if (needsSelect) {
        const onlyOne = openLoans.length === 1;
        currentLoan = onlyOne ? openLoans[0] : null;
        body.innerHTML = `
          <form id="payment-form" novalidate>
            <div class="form-banner" role="alert"></div>
            <div class="field loan-select-field">
              <label for="pm-loan">Loan to pay</label>
              <select class="form-control" id="pm-loan" data-field="loan">
                <option value="">Select an open loan…</option>
                ${openLoans.map((loan) => `<option value="${loan.id}" ${onlyOne ? 'selected' : ''}>${esc(loan.borrower_name)} · ${esc(loanRef(loan.id))} · ${esc(peso(loan.outstanding))} outstanding</option>`).join('')}
              </select>
              <div class="field-error" data-error-for="loan"></div>
            </div>
            <div id="pm-empty-context" class="empty-inline" style="margin-bottom:16px" ${onlyOne ? 'hidden' : ''}>Choose a borrower to see their balance and due date.</div>
            <div id="pm-loan-card" class="pay-loan-card" ${onlyOne ? '' : 'hidden'}></div>
            <div id="pm-fields"></div>
          </form>`;
        const form = body.querySelector('#payment-form');
        const select = body.querySelector('#pm-loan');
        refs = {
          form,
          banner: form.querySelector('.form-banner'),
          loanSelect: select,
          date: null, amount: null, note: null, installmentChip: null, fullChip: null, previewEls: null,
        };
        select.addEventListener('change', () => {
          const chosen = openLoans.find((loan) => loan.id === Number(select.value)) || null;
          currentLoan = chosen;
          const card = body.querySelector('#pm-loan-card');
          const empty = body.querySelector('#pm-empty-context');
          card.hidden = !chosen;
          empty.hidden = Boolean(chosen);
          clearErrors();
          if (chosen) renderLoanCard();
          renderFields();
        });
        if (currentLoan) {
          renderLoanCard();
          renderFields();
        } else {
          submit.disabled = true;
          try { select.focus({ preventScroll: true }); } catch { /* noop */ }
        }
        return;
      }

      body.innerHTML = `
        <form id="payment-form" novalidate>
          <div class="form-banner" role="alert"></div>
          <div id="pm-loan-card" class="pay-loan-card"></div>
          <div id="pm-fields"></div>
        </form>`;
      const form = body.querySelector('#payment-form');
      refs = {
        form,
        banner: form.querySelector('.form-banner'),
        loanSelect: null,
        date: null, amount: null, note: null, installmentChip: null, fullChip: null, previewEls: null,
      };
      renderLoanCard();
      renderFields();
    }

    async function init() {
      try {
        if (isEdit) {
          if (!currentLoan || !Array.isArray(currentLoan.payments)) {
            currentLoan = await api(`/loans/${payment.loan_id}`);
          }
        } else if (initialLoan) {
          currentLoan = initialLoan;
        } else if (loanId) {
          currentLoan = await api(`/loans/${loanId}`);
        } else {
          const data = await api('/loans');
          openLoans = data.loans.filter((loan) => loan.status !== 'paid');
        }
        if (!handle.el.isConnected) return;
        paint();
      } catch (error) {
        if (!handle.el.isConnected) return;
        body.innerHTML = `
          <div class="empty-state" style="padding:28px 10px">
            <div class="empty-icon red">${icon('alert')}</div>
            <div class="empty-title">Could not load the loan</div>
            <div class="empty-text">${esc(error?.message || 'Please try again.')}</div>
            <button type="button" class="btn btn-secondary" id="pm-retry">${icon('arrow-right')} Try again</button>
          </div>`;
        const retry = body.querySelector('#pm-retry');
        if (retry) retry.addEventListener('click', () => {
          body.innerHTML = `<div class="empty-state" style="padding:34px 10px"><span class="btn-spinner" style="width:22px;height:22px;color:var(--teal-600);border-width:3px"></span><div class="empty-text" style="margin-top:12px">Loading loan details…</div></div>`;
          init();
        });
        submit.disabled = true;
      }
    }

    init();
    return handle;
  }

  ECL.actions = ECL.actions || {};
  ECL.actions.openPaymentModal = openPaymentModal;
})();
