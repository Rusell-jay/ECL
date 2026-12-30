/* ECL — application boot, routing, and global actions */
(function () {
  'use strict';

  const ECL = window.ECL;
  const { $, $$, esc, icon, api, state, closeAllOverlays, updateNav, updateDateChip, updateAccountUI, downloadExcel, renderError } = ECL;

  const ROUTES = {
    dashboard: {
      title: 'Dashboard',
      eyebrow: 'Overview',
      sub: 'Your emergency loan portfolio at a glance.',
    },
    loans: {
      title: 'Loans',
      eyebrow: 'Loan ledger',
      sub: 'Every emergency loan, its terms, and its outstanding balance.',
    },
    payments: {
      title: 'Payments',
      eyebrow: 'Collections',
      sub: 'Record payments and see how each one reduces the borrower balance.',
    },
    expenses: {
      title: 'Expenses',
      eyebrow: 'Operating costs',
      sub: 'Operating expenses and loan-related costs in one place.',
    },
    reports: {
      title: 'Monthly Report',
      eyebrow: 'Reporting',
      sub: 'Cash-basis performance, portfolio position, and Excel export.',
    },
  };

  let currentRoute = null;
  let staticBound = false;

  function updateHeader(route) {
    const info = ROUTES[route] || ROUTES.dashboard;
    const eyebrow = document.getElementById('page-eyebrow');
    const title = document.getElementById('page-title');
    const sub = document.getElementById('page-sub');
    if (eyebrow) eyebrow.textContent = info.eyebrow;
    if (title) title.textContent = info.title;
    if (sub) sub.textContent = info.sub;
    document.title = `${info.title} · ECL — Emergency Loan System`;
  }

  function routeFromHash() {
    const raw = location.hash.replace(/^#\/?/, '').split('?')[0].trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(ECL.views, raw) ? raw : null;
  }

  async function navigate() {
    let route = routeFromHash();
    if (!route) {
      route = 'dashboard';
      if (location.hash !== '#/dashboard') {
        history.replaceState(null, '', '#/dashboard');
      }
    }
    if (route === currentRoute) return;
    closeAllOverlays();
    currentRoute = route;
    state.route = route;
    updateNav(route);
    updateHeader(route);
    state.routeReload = null;
    const view = document.getElementById('view');
    if (!view) return;
    view.scrollTop = 0;
    window.scrollTo(0, 0);
    try {
      await ECL.views[route].enter();
    } catch (error) {
      console.error(error);
      renderError(view, 'Something went wrong', error?.message || 'Please reload the page and try again.', () => {
        currentRoute = null;
        navigate();
      });
    }
  }

  async function reloadCurrentRoute() {
    const reload = state.routeReload;
    if (typeof reload === 'function') {
      try {
        await reload();
      } catch (error) {
        console.error(error);
      }
    }
  }

  function bindStatic() {
    if (staticBound) return;
    staticBound = true;

    // Global action delegation
    document.addEventListener('click', (event) => {
      const actionEl = event.target.closest('[data-action]');
      if (!actionEl) return;
      const action = actionEl.dataset.action;

      if (action === 'new-loan') {
        event.preventDefault();
        ECL.actions.openLoanModal();
      } else if (action === 'open-loan') {
        event.preventDefault();
        const id = Number(actionEl.dataset.id || actionEl.dataset.loanId);
        if (id) ECL.actions.openLoanDetail(id);
      } else if (action === 'pay-for-loan') {
        event.preventDefault();
        const id = Number(actionEl.dataset.id || actionEl.dataset.loanId);
        if (id) ECL.actions.openPaymentModal({ loanId: id });
      } else if (action === 'record-payment') {
        event.preventDefault();
        ECL.actions.openPaymentModal();
      } else if (action === 'add-expense') {
        event.preventDefault();
        ECL.actions.openExpenseModal();
      } else if (action === 'export-excel') {
        event.preventDefault();
        downloadExcel(actionEl);
      } else if (action === 'logout') {
        event.preventDefault();
        ECL.logout();
      }
    });

    // Keyboard activation for clickable table rows
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (target.matches('tr.clickable[tabindex]')) {
        event.preventDefault();
        target.click();
      }
    });

    window.addEventListener('hashchange', () => {
      navigate();
    });
  }

  function renderBootError(view, error) {
    view.innerHTML = `
      <div class="error-state" style="min-height:60vh">
        <div class="empty-icon">${icon('alert')}</div>
        <h2>ECL could not start</h2>
        <p>${esc(error?.message || 'The local server did not respond. Make sure it is running, then try again.')}</p>
        <button type="button" class="btn btn-primary" id="boot-retry">${icon('arrow-right')} Try again</button>
      </div>`;
    const retry = document.getElementById('boot-retry');
    if (retry) retry.addEventListener('click', () => boot());
  }

  async function boot() {
    const view = document.getElementById('view');
    if (!view) return;
    try {
      const meta = await api('/meta');
      state.meta = meta;
      updateAccountUI(meta.account);
      const workbookFile = meta.storage && meta.storage.workbook_file;
      const workbookEl = document.getElementById('sidebar-workbook-file');
      if (workbookEl && workbookFile) workbookEl.textContent = workbookFile;
      state.today = meta.today;
      state.currentMonth = meta.current_month;
      state.expenseFilters.month = meta.current_month;
      state.reportMonth = meta.current_month;
      updateDateChip();
      bindStatic();
      await navigate();
    } catch (error) {
      renderBootError(view, error);
    }
  }

  ECL.reloadCurrentRoute = reloadCurrentRoute;
  ECL.boot = boot;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
