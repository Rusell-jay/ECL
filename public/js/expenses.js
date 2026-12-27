/* ECL — Expenses view and expense modal */
(function () {
  'use strict';

  const ECL = window.ECL;
  const {
    $, $$, esc, icon, peso, formatDate, formatMonth, today, api, state, toast, showOverlay,
    confirmDialog, setButtonLoading, renderError, debounce,
  } = ECL;

  let loadToken = 0;
  let lastExpenses = [];

  /* ======================================================================
     Expenses list view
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

  function renderStats(data) {
    const container = document.getElementById('expense-stats');
    if (!container) return;
    const s = data.summary;
    const month = state.expenseFilters.month;
    const scope = month ? formatMonth(month) : 'All recorded months';
    container.innerHTML = `
      <div class="mini-stat accent-navy">
        <div class="mini-stat-label">Total expenses</div>
        <div class="mini-stat-value">${peso(s.total)}</div>
        <div class="mini-stat-sub">${esc(scope)} &middot; ${s.count} ${ECL.plural(s.count, 'entry', 'entries')}</div>
      </div>
      <div class="mini-stat accent-teal">
        <div class="mini-stat-label">Operating expenses</div>
        <div class="mini-stat-value">${peso(s.manual)}</div>
        <div class="mini-stat-sub">Manual entries</div>
      </div>
      <div class="mini-stat accent-gold">
        <div class="mini-stat-label">Loan-related</div>
        <div class="mini-stat-value">${peso(s.loan_related)}</div>
        <div class="mini-stat-sub">Auto-linked from loans</div>
      </div>
      <div class="mini-stat accent-red">
        <div class="mini-stat-label">All-time total</div>
        <div class="mini-stat-value">${peso(s.all_time_total)}</div>
        <div class="mini-stat-sub">Across every month</div>
      </div>`;
  }

  function renderExpenses(data) {
    const container = document.getElementById('expenses-results');
    if (!container) return;
    lastExpenses = data.expenses;
    const filters = state.expenseFilters;
    const hasFilters = Boolean(filters.search.trim() || filters.month);
    renderStats(data);

    if (!data.expenses.length) {
      if (hasFilters) {
        const month = filters.month;
        const search = filters.search.trim();
        const title = month && !search ? `No expenses in ${esc(formatMonth(month))}` : 'No expenses match your filters';
        const text = month && !search
          ? 'Nothing was recorded for this month. Add an expense or clear the month filter to see all entries.'
          : `No expenses were found${month ? ` in ${esc(formatMonth(month))}` : ''}${search ? ` for “${esc(search)}”` : ''}. Try adjusting your filters.`;
        container.innerHTML = `
          <div class="empty-state" style="padding:50px 20px">
            <div class="empty-icon">${icon('receipt')}</div>
            <div class="empty-title">${title}</div>
            <div class="empty-text">${text}</div>
            <div style="display:flex;flex-wrap:wrap;gap:9px;justify-content:center">
              <button type="button" class="btn btn-primary" data-action="add-expense">${icon('plus')} Add expense</button>
              <button type="button" class="btn btn-secondary" data-clear-expense-filters>${icon('x')} Clear filters</button>
            </div>
          </div>`;
      } else {
        container.innerHTML = `
          <div class="empty-state" style="padding:56px 20px">
            <div class="empty-icon gold" style="background:var(--gold-100);color:var(--gold-700)">${icon('receipt')}</div>
            <div class="empty-title">No expenses recorded yet</div>
            <div class="empty-text">Record rent, utilities, supplies, and other operating costs here. Loan expenses entered on a loan record appear automatically.</div>
            <button type="button" class="btn btn-primary" data-action="add-expense">${icon('plus')} Add your first expense</button>
          </div>`;
      }
      return;
    }

    const rows = data.expenses.map((expense) => {
      const isLoan = expense.source === 'loan';
      const actions = isLoan
        ? `<button type="button" class="btn btn-secondary btn-sm" data-open-loan="${expense.loan_id}" title="Open the linked loan record">${icon('arrow-up-right')} View loan</button>`
        : `<button type="button" class="icon-btn" data-edit-expense="${expense.id}" title="Edit expense" aria-label="Edit expense ${esc(expense.description)}">${icon('edit')}</button>
           <button type="button" class="icon-btn danger" data-delete-expense="${expense.id}" title="Delete expense" aria-label="Delete expense ${esc(expense.description)}">${icon('trash')}</button>`;
      return `
        <tr>
          <td class="nowrap">
            <div class="cell-primary">${esc(formatDate(expense.expense_date))}</div>
            <div class="cell-sub">${isLoan ? 'Loan date' : esc(`EX-${String(expense.id).padStart(4, '0')}`)}</div>
          </td>
          <td class="nowrap"><span class="badge ${isLoan ? 'gold' : 'neutral'} no-dot">${esc(expense.category)}</span></td>
          <td class="cell-wrap">${esc(expense.description)}</td>
          <td class="nowrap">
            ${isLoan
              ? '<span class="badge gold">Loan expense</span>'
              : '<span class="badge active">Operating</span>'}
          </td>
          <td class="nowrap">
            ${isLoan
              ? `<button type="button" class="link-btn" data-open-loan="${expense.loan_id}" title="Open the linked loan record">${esc(ECL.loanRef(expense.loan_id))} &middot; ${esc(expense.borrower_name || 'Borrower')} ${icon('arrow-up-right')}</button>`
              : '<span class="muted">—</span>'}
          </td>
          <td class="num"><span class="cell-strong">${peso(expense.amount)}</span></td>
          <td class="num"><div class="cell-actions">${actions}</div></td>
        </tr>`;
    }).join('');

    const scopeLabel = filters.month ? formatMonth(filters.month) : 'All months';
    container.innerHTML = `
      <div class="result-bar">
        <div class="result-bar-left">
          <span class="result-bar-icon">${icon('receipt')}</span>
          <span><strong>${data.summary.count}</strong> ${ECL.plural(data.summary.count, 'entry', 'entries')} &middot; ${esc(scopeLabel)}</span>
        </div>
        <div class="result-bar-total">
          <span>Total shown</span>
          <strong>${peso(data.summary.total)}</strong>
        </div>
      </div>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Category</th>
              <th>Description</th>
              <th>Source</th>
              <th>Linked loan</th>
              <th class="num">Amount</th>
              <th class="num" aria-label="Actions"></th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div class="table-footer">
        <span>Loan-related expenses are managed inside their loan record.</span>
        <span>Shown: <strong>${peso(data.summary.total)}</strong> &middot; All-time: <strong>${peso(data.summary.all_time_total)}</strong></span>
      </div>`;
  }

  async function load(showLoading = true) {
    const token = ++loadToken;
    const container = document.getElementById('expenses-results');
    if (!container) return;
    if (showLoading) container.innerHTML = skeletonRows();
    else container.classList.add('table-loading');
    try {
      const filters = state.expenseFilters;
      const params = new URLSearchParams();
      if (filters.month) params.set('month', filters.month);
      if (filters.search.trim()) params.set('search', filters.search.trim());
      const query = params.toString();
      const data = await api(`/expenses${query ? `?${query}` : ''}`);
      if (token !== loadToken || state.route !== 'expenses') return;
      container.classList.remove('table-loading');
      renderExpenses(data);
    } catch (error) {
      if (token !== loadToken || state.route !== 'expenses') return;
      container.classList.remove('table-loading');
      renderError(container, 'Could not load expenses', error?.message || 'Please try again.', () => load(true));
    }
  }

  const debouncedSearch = debounce(() => load(false), 260);

  async function deleteExpense(expense) {
    const ok = await confirmDialog({
      title: 'Delete this expense?',
      message: `Delete <strong>${esc(expense.category)} — ${esc(expense.description)}</strong> for <strong>${esc(peso(expense.amount))}</strong> recorded on ${esc(formatDate(expense.expense_date))}? Monthly reports and the Excel workbook will update automatically.`,
      confirmLabel: 'Delete expense',
      iconName: 'trash',
    });
    if (!ok) return;
    try {
      await api(`/expenses/${expense.id}`, { method: 'DELETE' });
      toast('Expense deleted', 'success', `${expense.category} · ${peso(expense.amount)} was removed from the ledger.`);
      await ECL.reloadCurrentRoute();
    } catch (error) {
      toast('Could not delete expense', 'error', error?.message || 'Please try again.');
    }
  }

  function syncClearButton() {
    const clear = document.getElementById('expense-month-clear');
    if (clear) clear.hidden = !state.expenseFilters.month;
  }

  function bindResults(container) {
    container.addEventListener('click', (event) => {
      const editBtn = event.target.closest('[data-edit-expense]');
      if (editBtn) {
        const expense = lastExpenses.find((item) => item.source === 'manual' && item.id === Number(editBtn.dataset.editExpense));
        if (expense) openExpenseModal({ expense });
        return;
      }
      const delBtn = event.target.closest('[data-delete-expense]');
      if (delBtn) {
        const expense = lastExpenses.find((item) => item.source === 'manual' && item.id === Number(delBtn.dataset.deleteExpense));
        if (expense) deleteExpense(expense);
        return;
      }
      const loanBtn = event.target.closest('[data-open-loan]');
      if (loanBtn) {
        ECL.actions.openLoanDetail(Number(loanBtn.dataset.openLoan));
        return;
      }
      const clearBtn = event.target.closest('[data-clear-expense-filters]');
      if (clearBtn) {
        state.expenseFilters = { search: '', month: '' };
        const search = document.getElementById('expense-search');
        const month = document.getElementById('expense-month');
        if (search) search.value = '';
        if (month) month.value = '';
        syncClearButton();
        load(true);
      }
    });
  }

  ECL.views.expenses = {
    async enter() {
      state.routeReload = () => load(false);
      const view = document.getElementById('view');
      const filters = state.expenseFilters;
      view.innerHTML = `
        <div class="page-toolbar">
          <div class="toolbar-left">
            <label class="month-field" title="Filter expenses by month">
              ${icon('calendar')}
              <input type="month" id="expense-month" aria-label="Filter expenses by month" max="${esc(state.currentMonth)}" value="${esc(filters.month)}">
            </label>
            <button type="button" class="btn btn-ghost btn-sm" id="expense-month-clear" ${filters.month ? '' : 'hidden'} title="Show expenses from all months">${icon('x')} All months</button>
            <div class="search-box">
              ${icon('search')}
              <input type="search" id="expense-search" placeholder="Search description, category, or borrower…" aria-label="Search expenses" autocomplete="off" value="${esc(filters.search)}">
            </div>
          </div>
          <div class="toolbar-right">
            <button type="button" class="btn btn-primary" data-action="add-expense">${icon('plus')} Add Expense</button>
          </div>
        </div>
        <div class="mini-stats" id="expense-stats">
          <div class="skeleton" style="height:98px;border-radius:14px"></div>
          <div class="skeleton" style="height:98px;border-radius:14px"></div>
          <div class="skeleton" style="height:98px;border-radius:14px"></div>
          <div class="skeleton" style="height:98px;border-radius:14px"></div>
        </div>
        <div id="expenses-results" class="panel table-panel">${skeletonRows()}</div>`;

      const month = document.getElementById('expense-month');
      const monthClear = document.getElementById('expense-month-clear');
      month.addEventListener('change', () => {
        state.expenseFilters.month = month.value || '';
        syncClearButton();
        load(true);
      });
      monthClear.addEventListener('click', () => {
        state.expenseFilters.month = '';
        month.value = '';
        syncClearButton();
        load(true);
      });

      const search = document.getElementById('expense-search');
      search.addEventListener('input', () => {
        state.expenseFilters.search = search.value;
        debouncedSearch();
      });

      bindResults(document.getElementById('expenses-results'));
      await load(true);
    },
  };

  /* ======================================================================
     Add / edit manual expense modal
     ====================================================================== */

  function openExpenseModal(options = {}) {
    const { expense = null } = options;
    const isEdit = Boolean(expense);
    const categories = state.meta?.expense_categories || [];
    const initial = expense || {
      expense_date: today(),
      category: '',
      description: '',
      amount: '',
    };

    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    overlay.innerHTML = `
      <div class="modal modal-sm" role="dialog" aria-modal="true" aria-labelledby="expense-modal-title">
        <div class="modal-header">
          <div>
            <div class="modal-eyebrow">${isEdit ? `Expenses &middot; EX-${String(expense.id).padStart(4, '0')}` : 'Expenses &middot; New entry'}</div>
            <h2 class="modal-title" id="expense-modal-title">${isEdit ? 'Edit expense' : 'Add an expense'}</h2>
            <p class="modal-sub">${isEdit ? 'Update the details of this operating expense.' : 'Record an operating cost. Loan-related expenses are entered on the loan record instead.'}</p>
          </div>
          <button type="button" class="icon-btn" data-close-modal aria-label="Close">${icon('x')}</button>
        </div>
        <div class="modal-body">
          <form id="expense-form" novalidate>
            <div class="form-banner" role="alert"></div>
            <div class="form-grid">
              <div class="field">
                <label for="ef-date">Expense date</label>
                <input class="form-control" id="ef-date" name="expense_date" type="date" max="${esc(today())}" data-field="expense_date" value="${esc(initial.expense_date)}">
                <div class="field-error" data-error-for="expense_date"></div>
              </div>
              <div class="field">
                <label for="ef-category">Category</label>
                <select class="form-control" id="ef-category" name="category" data-field="category">
                  <option value="">Select category…</option>
                  ${categories.map((category) => `<option value="${esc(category)}" ${initial.category === category ? 'selected' : ''}>${esc(category)}</option>`).join('')}
                  ${initial.category && !categories.includes(initial.category) ? `<option value="${esc(initial.category)}" selected>${esc(initial.category)}</option>` : ''}
                </select>
                <div class="field-error" data-error-for="category"></div>
              </div>
              <div class="field span-2">
                <label for="ef-description">Description</label>
                <input class="form-control" id="ef-description" name="description" type="text" maxlength="300" placeholder="e.g. Office rent for July, electric bill, bond paper and ink…" autocomplete="off" data-field="description" value="${esc(initial.description)}">
                <div class="field-error" data-error-for="description"></div>
              </div>
              <div class="field">
                <label for="ef-amount">Amount</label>
                <div class="input-wrap">
                  <span class="input-prefix">₱</span>
                  <input class="form-control has-prefix" id="ef-amount" name="amount" type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="0.00" autocomplete="off" data-field="amount" value="${esc(initial.amount)}">
                </div>
                <div class="field-error" data-error-for="amount"></div>
              </div>
            </div>
            <div class="form-note" style="margin-top:16px">
              ${icon('info')}
              <span>Operating expenses are deducted from collections in the monthly cash flow report. ${initial.category ? '' : 'To record a loan-related cost, edit the loan and enter a loan expense.'}</span>
            </div>
          </form>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" data-close-modal>Cancel</button>
          <button type="submit" form="expense-form" class="btn btn-primary" id="ef-submit">${icon('check')} ${isEdit ? 'Save changes' : 'Add expense'}</button>
        </div>
      </div>`;

    const handle = showOverlay(overlay, { initialFocus: overlay.querySelector('#ef-category') });
    const form = overlay.querySelector('#expense-form');
    const banner = overlay.querySelector('.form-banner');
    const submit = overlay.querySelector('#ef-submit');
    const fields = {
      expense_date: overlay.querySelector('#ef-date'),
      category: overlay.querySelector('#ef-category'),
      description: overlay.querySelector('#ef-description'),
      amount: overlay.querySelector('#ef-amount'),
    };

    overlay.querySelectorAll('[data-close-modal]').forEach((btn) => btn.addEventListener('click', () => handle.close(false)));

    function clearErrors() {
      banner.classList.remove('show');
      banner.textContent = '';
      form.querySelectorAll('.form-control.invalid').forEach((el) => el.classList.remove('invalid'));
      form.querySelectorAll('.field-error.show').forEach((el) => {
        el.classList.remove('show');
        el.textContent = '';
      });
    }

    function showErrors(error) {
      clearErrors();
      const errors = error?.errors || {};
      let firstInvalid = null;
      for (const [key, message] of Object.entries(errors)) {
        const input = fields[key];
        const errorEl = overlay.querySelector(`[data-error-for="${key}"]`);
        if (!input || !errorEl) {
          banner.textContent = errors._form || message;
          banner.classList.add('show');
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

    Object.values(fields).forEach((input) => {
      input.addEventListener('input', clearErrors);
      input.addEventListener('change', clearErrors);
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      clearErrors();
      const payload = {
        expense_date: fields.expense_date.value,
        category: fields.category.value,
        description: fields.description.value,
        amount: fields.amount.value,
      };
      handle.entry.busy = true;
      setButtonLoading(submit, true, isEdit ? 'Saving…' : 'Adding…');
      try {
        const saved = isEdit
          ? await api(`/expenses/${expense.id}`, { method: 'PUT', body: payload })
          : await api('/expenses', { method: 'POST', body: payload });
        handle.entry.busy = false;
        handle.close(true);
        toast(isEdit ? 'Expense updated' : 'Expense added', 'success', `${saved.category} · ${peso(saved.amount)} · ${formatDate(saved.expense_date)}`);
        await ECL.reloadCurrentRoute();
      } catch (error) {
        handle.entry.busy = false;
        setButtonLoading(submit, false);
        if (error?.errors && Object.keys(error.errors).length) showErrors(error);
        else {
          banner.textContent = error?.message || 'Unable to save the expense. Please try again.';
          banner.classList.add('show');
        }
      }
    });
  }

  ECL.actions = ECL.actions || {};
  ECL.actions.openExpenseModal = openExpenseModal;
})();
