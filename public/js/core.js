/* ECL — core helpers, API client, overlays, toasts, exports */
(function () {
  'use strict';

  const ECL = (window.ECL = window.ECL || {});
  ECL.views = ECL.views || {};

  const state = ECL.state = {
    meta: null,
    today: '',
    currentMonth: '',
    route: null,
    reportMonth: '',
    dashboard: null,
    attentionTab: null,
    loanFilters: { status: 'all', search: '' },
    paymentFilters: { search: '', month: '' },
    expenseFilters: { search: '', month: '' },
    report: null,
    routeReload: null,
    routeSeq: 0,
  };

  const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const DAY_MS = 86400000;

  const numberFmt = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const intFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
  const compactFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  function esc(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function icon(name, className = '') {
    return `<svg class="icon ${className}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
  }

  function round2(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  function peso(value) {
    const n = Number(value) || 0;
    const sign = n < 0 ? '−' : '';
    return `${sign}₱${numberFmt.format(Math.abs(n))}`;
  }

  function num(value) {
    const n = Number(value) || 0;
    return intFmt.format(n);
  }

  function compactPeso(value) {
    const n = Number(value) || 0;
    const abs = Math.abs(n);
    const sign = n < 0 ? '−' : '';
    if (abs >= 1000000) return `${sign}₱${compactFmt.format(abs / 1000000)}M`;
    if (abs >= 1000) return `${sign}₱${compactFmt.format(abs / 1000)}k`;
    return `${sign}₱${Math.round(abs)}`;
  }

  function pct(value, digits = 0) {
    const n = Number(value) || 0;
    return `${(n * 100).toFixed(digits)}%`;
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function todayLocalISO() {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function localMonth() {
    return todayLocalISO().slice(0, 7);
  }

  function today() {
    return state.today || todayLocalISO();
  }

  function parseIsoParts(iso) {
    const [y, m, d] = String(iso).split('-').map(Number);
    return { y, m, d };
  }

  function formatDate(iso) {
    if (!iso) return '—';
    const { y, m, d } = parseIsoParts(iso);
    if (!y || !m || !d) return String(iso);
    return `${MONTHS_SHORT[m - 1]} ${d}, ${y}`;
  }

  function formatDateShort(iso) {
    if (!iso) return '—';
    const { y, m, d } = parseIsoParts(iso);
    if (!y || !m || !d) return String(iso);
    return `${MONTHS_SHORT[m - 1]} ${d}, ${y}`;
  }

  function formatDay(iso) {
    if (!iso) return '';
    const { m, d } = parseIsoParts(iso);
    return `${MONTHS_SHORT[m - 1]} ${d}`;
  }

  function formatMonth(month) {
    if (!month) return '';
    const [y, m] = String(month).split('-').map(Number);
    return `${MONTHS_LONG[m - 1]} ${y}`;
  }

  function formatMonthShort(month) {
    if (!month) return '';
    const [y, m] = String(month).split('-').map(Number);
    return `${MONTHS_SHORT[m - 1]} ${y}`;
  }

  function formatDateTime(iso) {
    if (!iso) return '—';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return String(iso);
    const h = date.getHours();
    const hour12 = h % 12 === 0 ? 12 : h % 12;
    const ampm = h >= 12 ? 'PM' : 'AM';
    return `${MONTHS_SHORT[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()} · ${hour12}:${pad2(date.getMinutes())} ${ampm}`;
  }

  function addDays(iso, days) {
    const { y, m, d } = parseIsoParts(iso);
    const dt = new Date(Date.UTC(y, m - 1, d + days));
    return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
  }

  function diffDays(laterIso, earlierIso) {
    const a = parseIsoParts(laterIso);
    const b = parseIsoParts(earlierIso);
    return Math.round((Date.UTC(a.y, a.m - 1, a.d) - Date.UTC(b.y, b.m - 1, b.d)) / DAY_MS);
  }

  function monthOf(iso) {
    return String(iso || '').slice(0, 7);
  }

  function daysInMonth(month) {
    const [y, m] = String(month).split('-').map(Number);
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
  }

  function initials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }

  function loanRef(id) {
    return `LN-${String(id).padStart(4, '0')}`;
  }

  function paymentRef(id) {
    return `PM-${String(id).padStart(4, '0')}`;
  }

  function expenseRef(id) {
    return `EX-${String(id).padStart(4, '0')}`;
  }

  function plural(count, singular, pluralForm) {
    return Number(count) === 1 ? singular : pluralForm || `${singular}s`;
  }

  function statusLabel(status) {
    return { active: 'Active', overdue: 'Overdue', paid: 'Paid' }[status] || status;
  }

  function statusBadge(status) {
    return `<span class="badge ${esc(status)}">${esc(statusLabel(status))}</span>`;
  }

  function scheduleBadge(status) {
    const label = { paid: 'Paid', partial: 'Partial', pending: 'Unpaid' }[status] || status;
    return `<span class="badge ${esc(status)}">${esc(label)}</span>`;
  }

  function frequencyLabel(frequency) {
    return String(frequency || '').toLowerCase() === 'monthly' ? 'Monthly' : 'Weekly';
  }

  function avatarClass(status) {
    return status === 'overdue' ? 'overdue' : status === 'paid' ? 'paid' : 'teal';
  }

  function dueInfo(loan, asOf = today()) {
    if (loan.status === 'paid') return { text: 'Settled', tone: 'muted' };
    if (loan.status === 'overdue') {
      return {
        text: `${loan.days_overdue} ${plural(loan.days_overdue, 'day')} overdue`,
        tone: 'danger',
      };
    }
    const days = diffDays(loan.due_date, asOf);
    if (days <= 0) return { text: 'Due today', tone: 'warn' };
    if (days === 1) return { text: 'Due tomorrow', tone: 'muted' };
    if (days <= 7) return { text: `Due in ${days} days`, tone: 'teal' };
    return { text: `Due in ${days} days`, tone: 'muted' };
  }

  function debounce(fn, wait = 250) {
    let timer = null;
    return function debounced(...args) {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), wait);
    };
  }

  function setButtonLoading(button, loading, loadingText = 'Please wait…') {
    if (!button) return;
    if (loading) {
      if (!button.dataset.originalHtml) button.dataset.originalHtml = button.innerHTML;
      button.disabled = true;
      button.classList.add('is-loading');
      button.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span><span>${esc(loadingText)}</span>`;
    } else {
      button.disabled = false;
      button.classList.remove('is-loading');
      if (button.dataset.originalHtml) {
        button.innerHTML = button.dataset.originalHtml;
        delete button.dataset.originalHtml;
      }
    }
  }

  /* ------------------------------------------------------------------------
     API client
     ------------------------------------------------------------------------ */

  class ApiError extends Error {
    constructor(message, status = 0, errors = {}) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
      this.errors = errors || {};
    }
  }

  function redirectToLogin() {
    if (window.location.pathname === '/login') return;
    const next = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    window.location.replace(`/login?next=${encodeURIComponent(next)}`);
  }

  async function api(path, options = {}) {
    const { method = 'GET', body, signal } = options;
    const fetchOptions = {
      method,
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      signal,
    };
    if (body !== undefined) {
      fetchOptions.headers['Content-Type'] = 'application/json';
      fetchOptions.body = JSON.stringify(body);
    }

    let response;
    try {
      response = await fetch(`/api${path}`, fetchOptions);
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      throw new ApiError('Cannot reach the local ECL server. Make sure it is still running and try again.', 0, {});
    }

    let payload = null;
    const text = await response.text();
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = null;
      }
    }

    if (!response.ok) {
      if (response.status === 401 && payload?.code === 'AUTH_REQUIRED') {
        redirectToLogin();
      }
      throw new ApiError(payload?.error || `Request failed (${response.status}).`, response.status, payload?.errors || {});
    }
    return payload;
  }

  let logoutPending = false;

  async function logout() {
    if (logoutPending) return;
    logoutPending = true;
    document.querySelectorAll('[data-action="logout"]').forEach((button) => {
      button.disabled = true;
    });
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      });
    } catch {
      /* still send the browser to the sign-in page */
    }
    window.location.replace('/login');
  }

  /* ------------------------------------------------------------------------
     Toasts
     ------------------------------------------------------------------------ */

  function toast(message, type = 'success', detail = '') {
    const root = document.getElementById('toast-root');
    if (!root) return;
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.setAttribute('role', type === 'error' ? 'alert' : 'status');
    const iconName = type === 'error' ? 'alert' : type === 'info' ? 'info' : 'check-circle';
    el.innerHTML = `
      <span class="toast-icon">${icon(iconName)}</span>
      <div class="toast-content">
        <div class="toast-message">${esc(message)}</div>
        ${detail ? `<div class="toast-detail">${esc(detail)}</div>` : ''}
      </div>
      <button type="button" class="toast-close" aria-label="Dismiss notification">${icon('x')}</button>`;
    const remove = () => {
      if (!el.isConnected || el.classList.contains('removing')) return;
      el.classList.add('removing');
      setTimeout(() => el.remove(), 210);
    };
    el.querySelector('.toast-close').addEventListener('click', remove);
    root.appendChild(el);
    setTimeout(remove, type === 'error' ? 6500 : 4600);
  }

  /* ------------------------------------------------------------------------
     Overlay / modal manager
     ------------------------------------------------------------------------ */

  const overlays = [];

  function updateBodyLock() {
    document.body.classList.toggle('no-scroll', overlays.length > 0);
  }

  function focusableIn(root) {
    return $$('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])', root)
      .filter((el) => !el.hidden && el.offsetParent !== null && getComputedStyle(el).visibility !== 'hidden');
  }

  function showOverlay(element, options = {}) {
    const { onClose = null, initialFocus = null, backdropDismiss = true } = options;
    const root = document.getElementById('overlay-root') || document.body;
    const previousFocus = document.activeElement;
    const entry = {
      el: element,
      dismissible: backdropDismiss,
      busy: false,
      closed: false,
    };

    const handle = {
      el: element,
      entry,
      close(result) {
        if (entry.closed) return;
        entry.closed = true;
        element.remove();
        const index = overlays.indexOf(entry);
        if (index >= 0) overlays.splice(index, 1);
        updateBodyLock();
        try {
          if (typeof onClose === 'function') onClose(result);
        } finally {
          if (previousFocus && previousFocus.isConnected && typeof previousFocus.focus === 'function') {
            try { previousFocus.focus({ preventScroll: true }); } catch { /* noop */ }
          }
        }
      },
    };
    entry.handle = handle;

    element.addEventListener('mousedown', (event) => {
      if (event.target === element && entry.dismissible && !entry.busy) handle.close(false);
    });

    root.appendChild(element);
    overlays.push(entry);
    updateBodyLock();

    let target = null;
    if (typeof initialFocus === 'string') target = element.querySelector(initialFocus);
    else if (initialFocus instanceof Element) target = initialFocus;
    if (!target) target = element.querySelector('[data-autofocus]');
    if (!target) target = focusableIn(element)[0];
    if (target) {
      try { target.focus({ preventScroll: true }); } catch { /* noop */ }
    }
    return handle;
  }

  function topOverlay() {
    return overlays.length ? overlays[overlays.length - 1] : null;
  }

  function closeAllOverlays() {
    while (overlays.length) {
      overlays[overlays.length - 1].handle.close(false);
    }
  }

  document.addEventListener('keydown', (event) => {
    const top = topOverlay();
    if (!top) return;
    if (event.key === 'Escape') {
      if (top.dismissible && !top.busy) {
        event.preventDefault();
        top.handle.close(false);
      }
      return;
    }
    if (event.key === 'Tab') {
      const list = focusableIn(top.el);
      if (!list.length) {
        event.preventDefault();
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      const active = document.activeElement;
      if (!top.el.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    }
  });

  function confirmDialog(options = {}) {
    const {
      title = 'Are you sure?',
      message = '',
      confirmLabel = 'Confirm',
      cancelLabel = 'Cancel',
      tone = 'danger',
      iconName = 'alert',
    } = options;

    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'overlay confirm-overlay';
      const confirmClass = tone === 'danger' ? 'btn-danger' : tone === 'teal' ? 'btn-teal' : 'btn-primary';
      const iconBg = tone === 'danger' ? '' : 'teal';
      overlay.innerHTML = `
        <div class="modal modal-xs" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-message">
          <div class="confirm-body">
            <div class="confirm-icon ${tone === 'danger' ? '' : 'empty-icon'} ${iconBg}" ${tone === 'danger' ? '' : 'style="margin-bottom:14px"'}>${icon(iconName)}</div>
            <h2 class="confirm-title" id="confirm-title">${esc(title)}</h2>
            <p class="confirm-message" id="confirm-message">${message}</p>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" data-confirm-cancel>${esc(cancelLabel)}</button>
            <button type="button" class="btn ${confirmClass}" data-confirm-ok>${esc(confirmLabel)}</button>
          </div>
        </div>`;
      let handle;
      handle = showOverlay(overlay, {
        backdropDismiss: true,
        initialFocus: overlay.querySelector('[data-confirm-cancel]'),
        onClose: (result) => resolve(result === true),
      });
      overlay.querySelector('[data-confirm-cancel]').addEventListener('click', () => handle.close(false));
      overlay.querySelector('[data-confirm-ok]').addEventListener('click', () => handle.close(true));
    });
  }

  /* ------------------------------------------------------------------------
     Charts
     ------------------------------------------------------------------------ */

  function niceStep(value) {
    if (!Number.isFinite(value) || value <= 0) return 250;
    const magnitude = Math.pow(10, Math.floor(Math.log10(value)));
    const normalized = value / magnitude;
    let nice;
    if (normalized <= 1) nice = 1;
    else if (normalized <= 2) nice = 2;
    else if (normalized <= 2.5) nice = 2.5;
    else if (normalized <= 5) nice = 5;
    else nice = 10;
    return nice * magnitude;
  }

  /**
   * Single-series monthly bar chart with y-axis grid lines and tooltips.
   * Returns '' when every value is zero; callers render their own empty state.
   */
  function monthlyBarChart(trend, options = {}) {
    const {
      valueKey = 'interest_earned',
      seriesLabel = 'Interest earned',
      width = 720,
      height = 256,
      left = 58,
      right = 14,
      topPad = 16,
      bottom = 38,
      maxBarWidth = 34,
      color = '#e0bd70',
      highlightColor = '#cfa551',
      highlight = () => false,
      ariaLabel = 'Monthly bar chart',
    } = options;
    const maxValue = Math.max(0, ...trend.map((item) => Number(item[valueKey]) || 0));
    if (!trend.length || maxValue <= 0) return '';

    const plotW = width - left - right;
    const plotH = height - topPad - bottom;
    const step = niceStep(maxValue / 4);
    const yMax = step * 4;
    const groupW = plotW / trend.length;
    const barW = Math.min(maxBarWidth, groupW * 0.5);
    const y = (value) => topPad + (1 - value / yMax) * plotH;
    const parts = [];

    for (let i = 0; i <= 4; i += 1) {
      const value = step * i;
      const gy = y(value);
      parts.push(`<line x1="${left}" y1="${gy.toFixed(2)}" x2="${width - right}" y2="${gy.toFixed(2)}" stroke="#e8edf3" stroke-width="1"/>`);
      parts.push(`<text x="${left - 9}" y="${(gy + 3.5).toFixed(2)}" text-anchor="end" font-size="10" fill="#8a95a5" font-family="Segoe UI, sans-serif">${esc(compactPeso(value))}</text>`);
    }

    trend.forEach((item, index) => {
      const center = left + index * groupW + groupW / 2;
      const value = Math.max(0, Number(item[valueKey]) || 0);
      const active = Boolean(highlight(item));
      if (value > 0) {
        const barH = Math.max(2, (value / yMax) * plotH);
        const barY = topPad + plotH - barH;
        parts.push(`<rect x="${(center - barW / 2).toFixed(2)}" y="${barY.toFixed(2)}" width="${barW.toFixed(2)}" height="${barH.toFixed(2)}" rx="${Math.min(5, barH / 2).toFixed(2)}" fill="${active ? highlightColor : color}"><title>${esc(item.label)} — ${esc(seriesLabel)}: ${esc(peso(value))}</title></rect>`);
      }
      const labelColor = active ? '#0f2740' : '#667085';
      const weight = active ? '700' : '500';
      parts.push(`<text x="${center.toFixed(2)}" y="${height - 15}" text-anchor="middle" font-size="10.5" font-weight="${weight}" fill="${labelColor}" font-family="Segoe UI, sans-serif">${esc(item.short_label)}</text>`);
    });

    return `
      <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(ariaLabel)}">
        ${parts.join('')}
      </svg>`;
  }

  /* ------------------------------------------------------------------------
     Excel export
     ------------------------------------------------------------------------ */

  async function downloadExcel(triggerButton = null, monthOverride = null) {
    let month = monthOverride;
    if (!month) {
      if (state.route === 'reports') month = state.reportMonth || state.currentMonth || localMonth();
      else month = state.currentMonth || localMonth();
    }
    if (triggerButton) setButtonLoading(triggerButton, true, 'Preparing…');
    try {
      const response = await fetch(`/api/export?month=${encodeURIComponent(month)}`, {
        credentials: 'same-origin',
      });
      if (response.status === 401) {
        redirectToLogin();
        return false;
      }
      if (!response.ok) {
        let message = 'Unable to generate the Excel workbook.';
        try {
          const data = await response.json();
          if (data?.error) message = data.error;
        } catch { /* noop */ }
        throw new ApiError(message, response.status, {});
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `ECL-Loan-Report-${month}.xlsx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      toast('Excel workbook downloaded', 'success', `ECL-Loan-Report-${month}.xlsx · overview, monthly report, loans, payments, expenses & schedule`);
      return true;
    } catch (error) {
      toast('Download failed', 'error', error?.message || 'Please try again.');
      return false;
    } finally {
      if (triggerButton) setButtonLoading(triggerButton, false);
    }
  }

  /* ------------------------------------------------------------------------
     Shared load / error helpers
     ------------------------------------------------------------------------ */

  function renderError(container, title, message, onRetry) {
    if (!container) return;
    container.innerHTML = `
      <div class="error-state">
        <div class="empty-icon">${icon('alert')}</div>
        <h2>${esc(title)}</h2>
        <p>${esc(message)}</p>
        <button type="button" class="btn btn-primary" data-retry>${icon('arrow-right')} Try again</button>
      </div>`;
    const button = container.querySelector('[data-retry]');
    if (button && onRetry) button.addEventListener('click', onRetry);
  }

  function updateDateChip() {
    const text = document.getElementById('topbar-date-text');
    if (text) text.textContent = formatDate(today());
  }

  function updateAccountUI(account) {
    const username = account?.username || 'Administrator';
    const nameEl = document.getElementById('sidebar-username');
    const avatarEl = document.getElementById('sidebar-avatar');
    if (nameEl) nameEl.textContent = username;
    if (avatarEl) avatarEl.textContent = username.slice(0, 1).toUpperCase() || 'A';
  }

  function updateNav(route) {
    $$('[data-route]').forEach((link) => {
      const active = link.dataset.route === route;
      link.classList.toggle('active', active);
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
  }

  Object.assign(ECL, {
    $, $$, esc, icon, round2, peso, num, compactPeso, pct, pad2,
    todayLocalISO, localMonth, today, formatDate, formatDateShort, formatDay,
    formatMonth, formatMonthShort, formatDateTime, addDays, diffDays, monthOf, daysInMonth,
    initials, loanRef, paymentRef, expenseRef, plural, statusLabel, statusBadge,
    scheduleBadge, frequencyLabel, avatarClass, dueInfo, debounce, setButtonLoading,
    ApiError, api, redirectToLogin, logout, toast, showOverlay, closeAllOverlays, confirmDialog,
    niceStep, monthlyBarChart,
    downloadExcel, renderError, updateDateChip, updateNav, updateAccountUI,
  });
})();
