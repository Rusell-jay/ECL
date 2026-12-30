'use strict';

const ExcelJS = require('exceljs');
const { round2 } = require('./loan-engine');
const { formatDateLong } = require('./dates');
const { peso } = require('./validation');

const FONT_NAME = 'Calibri';

const COLORS = {
  navy: '0F2740',
  navySoft: '1C3A57',
  navyTint: 'E8EEF5',
  secondary: 'DCE6F1',
  gold: 'D5AE5B',
  teal: '0F766E',
  tealTint: 'E6F4F1',
  tealSoft: 'D5EEE8',
  bg: 'F5F7FA',
  band: 'F8FAFC',
  white: 'FFFFFF',
  text: '1F2A37',
  muted: '667085',
  border: 'DCE2EA',
  red: 'B42318',
  redTint: 'FDECEA',
  green: '067647',
  greenTint: 'E8F5EE',
  amber: 'B54708',
  amberTint: 'FEF3E2',
  slateTint: 'F1F4F8',
};

const PESO_FMT = '"₱"#,##0.00;[Red]-"₱"#,##0.00';
const RATE_FMT = '0.00"%"';
const INT_FMT = '#,##0';
const PCT_FMT = '0.0%';
const DATE_FMT = 'mmm d, yyyy';
const DATETIME_FMT = 'mmm d, yyyy h:mm AM/PM';

const STATUS_LABEL = { active: 'Active', overdue: 'Overdue', paid: 'Paid' };
const SCHEDULE_LABEL = { paid: 'Paid', partial: 'Partial', pending: 'Unpaid' };
const FREQUENCY_LABEL = { weekly: 'Weekly', monthly: 'Monthly' };

function frequencyLabel(value) {
  return FREQUENCY_LABEL[value] ?? FREQUENCY_LABEL.weekly;
}

function argb(hex) {
  return `FF${hex}`;
}

function solid(hex) {
  return { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(hex) } };
}

function thinBorder(color = COLORS.border, sides = ['bottom']) {
  const border = {};
  for (const side of sides) {
    border[side] = { style: 'thin', color: { argb: argb(color) } };
  }
  return border;
}

function excelDate(isoDate) {
  if (!isoDate) return null;
  const [year, month, day] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function excelDateTime(isoTimestamp) {
  if (!isoTimestamp) return null;
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) return null;
  // Stored as a true date-time cell so the master workbook can round-trip it.
  return date;
}

function loanRef(id) {
  return `LN-${String(id).padStart(4, '0')}`;
}

function paymentRef(id) {
  return `PM-${String(id).padStart(4, '0')}`;
}

function mergeStyled(ws, row, colStart, colEnd, value, options = {}) {
  const {
    fill = null,
    font = null,
    alignment = null,
    border = null,
    height = null,
  } = options;
  for (let col = colStart; col <= colEnd; col += 1) {
    const cell = ws.getCell(row, col);
    if (fill) cell.fill = solid(fill);
    if (font) cell.font = font;
    if (alignment) cell.alignment = alignment;
    if (border) cell.border = border;
  }
  if (colEnd > colStart) ws.mergeCells(row, colStart, row, colEnd);
  ws.getCell(row, colStart).value = value;
  if (height) ws.getRow(row).height = height;
  return ws.getCell(row, colStart);
}

function writeBanner(ws, colCount, title, subtitle, eyebrow = 'ECL  ·  EMERGENCY LOAN SYSTEM') {
  mergeStyled(ws, 1, 1, colCount, eyebrow, {
    fill: COLORS.navy,
    font: { name: FONT_NAME, size: 9, bold: true, color: argb(COLORS.gold) },
    alignment: { vertical: 'middle', horizontal: 'left', indent: 1 },
    height: 20,
  });
  mergeStyled(ws, 2, 1, colCount, title, {
    fill: COLORS.navy,
    font: { name: FONT_NAME, size: 21, bold: true, color: argb(COLORS.white) },
    alignment: { vertical: 'middle', horizontal: 'left', indent: 1 },
    height: 36,
  });
  mergeStyled(ws, 3, 1, colCount, subtitle, {
    fill: COLORS.navy,
    font: { name: FONT_NAME, size: 9.5, color: 'FFC9D5E3' },
    alignment: { vertical: 'middle', horizontal: 'left', indent: 1 },
    border: { bottom: { style: 'medium', color: { argb: argb(COLORS.gold) } } },
    height: 22,
  });
  ws.getRow(4).height = 9;
  return 5;
}

function writeSection(ws, row, colStart, colEnd, title, note = '') {
  const value = note
    ? {
        richText: [
          { font: { name: FONT_NAME, size: 10.5, bold: true, color: argb(COLORS.navy) }, text: title },
          { font: { name: FONT_NAME, size: 9, italic: true, color: argb(COLORS.muted) }, text: `    ${note}` },
        ],
      }
    : title;
  mergeStyled(ws, row, colStart, colEnd, value, {
    fill: COLORS.navyTint,
    font: { name: FONT_NAME, size: 10.5, bold: true, color: argb(COLORS.navy) },
    alignment: { vertical: 'middle', horizontal: 'left', indent: 1 },
    height: 24,
  });
  return row + 1;
}

function writeDataHeader(ws, row, headers, options = {}) {
  const {
    startCol = 1,
    fill = COLORS.navy,
    height = 30,
    fontSize = 9.5,
  } = options;
  headers.forEach((header, index) => {
    if (header === null || header === undefined) return;
    const cell = ws.getCell(row, startCol + index);
    cell.value = header;
    cell.fill = solid(fill);
    cell.font = { name: FONT_NAME, size: fontSize, bold: true, color: argb(COLORS.white) };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = {
      right: { style: 'thin', color: { argb: argb(COLORS.navy) } },
      bottom: { style: 'thin', color: { argb: argb(COLORS.gold) } },
    };
  });
  if (height) ws.getRow(row).height = height;
  return row + 1;
}

function writeMergedDataHeader(ws, row, colStart, colEnd, value, options = {}) {
  const { fill = COLORS.navy, height = 30, fontSize = 9.5 } = options;
  for (let col = colStart; col <= colEnd; col += 1) {
    const cell = ws.getCell(row, col);
    cell.fill = solid(fill);
    cell.font = { name: FONT_NAME, size: fontSize, bold: true, color: argb(COLORS.white) };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = {
      right: { style: 'thin', color: { argb: argb(COLORS.navy) } },
      bottom: { style: 'thin', color: { argb: argb(COLORS.gold) } },
    };
  }
  if (colEnd > colStart) ws.mergeCells(row, colStart, row, colEnd);
  ws.getCell(row, colStart).value = value;
  if (height) ws.getRow(row).height = height;
}

function writeSecondaryHeader(ws, row, colStart, colEnd, value) {
  mergeStyled(ws, row, colStart, colEnd, value, {
    fill: COLORS.secondary,
    font: { name: FONT_NAME, size: 9.5, bold: true, color: argb(COLORS.navy) },
    alignment: { vertical: 'middle', horizontal: 'left', indent: 1 },
    border: {
      bottom: { style: 'thin', color: { argb: argb('B8C6D6') } },
      top: { style: 'thin', color: { argb: argb(COLORS.border) } },
    },
    height: 22,
  });
  return row + 1;
}

function paintDataRow(ws, row, colStart, colEnd, band = false) {
  for (let col = colStart; col <= colEnd; col += 1) {
    const cell = ws.getCell(row, col);
    cell.fill = solid(band ? COLORS.band : COLORS.white);
    cell.font = { name: FONT_NAME, size: 10, color: argb(COLORS.text) };
    cell.border = thinBorder();
    cell.alignment = { vertical: 'middle' };
  }
}

function styleStatus(cell, status) {
  const palette = {
    active: { fill: COLORS.tealTint, color: COLORS.teal },
    overdue: { fill: COLORS.redTint, color: COLORS.red },
    paid: { fill: COLORS.greenTint, color: COLORS.green },
    partial: { fill: COLORS.amberTint, color: COLORS.amber },
    pending: { fill: COLORS.slateTint, color: COLORS.muted },
  }[status] ?? { fill: COLORS.slateTint, color: COLORS.text };
  cell.fill = solid(palette.fill);
  cell.font = { name: FONT_NAME, size: 9.5, bold: true, color: argb(palette.color) };
  cell.alignment = { vertical: 'middle', horizontal: 'center' };
}

function writeEmptyRow(ws, row, colStart, colEnd, message) {
  mergeStyled(ws, row, colStart, colEnd, message, {
    fill: COLORS.bg,
    font: { name: FONT_NAME, size: 10, italic: true, color: argb(COLORS.muted) },
    alignment: { vertical: 'middle', horizontal: 'left', indent: 1 },
    border: thinBorder(),
    height: 24,
  });
  return row + 1;
}

function writeTotalRow(ws, row, colStart, colEnd, valuesByCol, label, options = {}) {
  const { labelCols = [colStart, colStart] } = options;
  for (let col = colStart; col <= colEnd; col += 1) {
    const cell = ws.getCell(row, col);
    cell.fill = solid(COLORS.navyTint);
    cell.font = { name: FONT_NAME, size: 10, bold: true, color: argb(COLORS.navy) };
    cell.border = {
      top: { style: 'thin', color: { argb: argb(COLORS.navySoft) } },
      bottom: { style: 'double', color: { argb: argb(COLORS.navySoft) } },
    };
    cell.alignment = { vertical: 'middle' };
  }
  if (labelCols[1] > labelCols[0]) {
    ws.mergeCells(row, labelCols[0], row, labelCols[1]);
  }
  const labelCell = ws.getCell(row, labelCols[0]);
  labelCell.value = label;
  labelCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

  for (const [colKey, spec] of Object.entries(valuesByCol)) {
    const col = Number(colKey);
    // Never write into the merged label span (slave cells share the master
    // value in ExcelJS, so assigning an empty string would erase the label),
    // and skip empty placeholders entirely.
    if (labelCols[1] > labelCols[0] && col >= labelCols[0] && col <= labelCols[1]) continue;
    if (spec.value === '' || spec.value === null || spec.value === undefined) continue;
    const cell = ws.getCell(row, col);
    cell.value = spec.value;
    if (spec.format) cell.numFmt = spec.format;
    cell.alignment = {
      vertical: 'middle',
      horizontal: spec.align ?? (typeof spec.value === 'number' ? 'right' : 'left'),
    };
  }
  ws.getRow(row).height = 22;
  return row + 1;
}

function applyPageSetup(ws, footerLabel, options = {}) {
  ws.pageSetup = {
    orientation: options.orientation ?? 'landscape',
    paperSize: 9,
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    horizontalCentered: true,
    margins: {
      left: 0.35,
      right: 0.35,
      top: 0.5,
      bottom: 0.55,
      header: 0.2,
      footer: 0.2,
    },
  };
  ws.headerFooter = {
    oddFooter: `&L&8ECL — Emergency Loan System&C&8${footerLabel}&R&8Page &P of &N`,
  };
}

function writeFootnote(ws, row, colCount, text) {
  return mergeStyled(ws, row, 1, colCount, text, {
    font: { name: FONT_NAME, size: 9, italic: true, color: argb(COLORS.muted) },
    alignment: { vertical: 'top', horizontal: 'left', wrapText: true },
    height: 24,
  });
}

function calculateRowHeight(...texts) {
  let lines = 1;
  for (const item of texts) {
    if (!item) continue;
    const { text = '', width = 40 } = item;
    const explicitLines = String(text).split('\n');
    let count = 0;
    for (const line of explicitLines) {
      count += Math.max(1, Math.ceil(line.length / width));
    }
    lines = Math.max(lines, count);
  }
  return Math.min(110, Math.max(22, lines * 13 + 8));
}

/* ------------------------------------------------------------------ */
/* Sheet 1 — Overview                                                  */
/* ------------------------------------------------------------------ */

function buildOverviewSheet(workbook, bundle) {
  const ws = workbook.addWorksheet('Overview', {
    views: [{ showGridLines: false }],
  });
  ws.columns = [
    { width: 31 },
    { width: 18 },
    { width: 18 },
    { width: 18 },
    { width: 18 },
    { width: 18 },
    { width: 22 },
  ];

  const { dashboard, loans, expenses, trend, today } = bundle;
  const summary = dashboard.summary;
  const allTimeExpenses = round2(expenses.reduce((sum, item) => round2(sum + item.amount), 0));
  const netCashPosition = round2(
    summary.total_collected_all_time - summary.total_principal_released - allTimeExpenses,
  );

  let row = writeBanner(
    ws,
    7,
    'Loan Portfolio & Operations Workbook',
    `All-time overview as of ${formatDateLong(today)}  ·  12-month performance summary  ·  All amounts in Philippine Pesos (₱)`,
  );

  row = writeSection(ws, row, 1, 7, 'Portfolio Snapshot', `as of ${formatDateLong(today)}`);
  row = writeDataHeader(ws, row, ['Metric', 'Value', 'Details'], { height: 22 });
  writeMergedDataHeader(ws, row - 1, 3, 7, 'Details', { height: 22 });

  const snapshot = [
    [
      'Outstanding portfolio',
      summary.outstanding,
      PESO_FMT,
      `Base balance ${peso(summary.base_outstanding)} plus unpaid penalties ${peso(summary.penalty_outstanding)}.`,
    ],
    [
      'Overdue balance',
      summary.overdue_outstanding,
      PESO_FMT,
      `${summary.overdue_count} overdue loan(s). Penalties continue to accrue at ₱100.00 per day per unpaid loan.`,
    ],
    [
      'Open loans',
      summary.open_count,
      INT_FMT,
      `${summary.active_count} active  ·  ${summary.overdue_count} overdue  ·  ${summary.paid_count} paid  ·  ${summary.total_loans} total recorded`,
    ],
    [
      `Collections — ${dashboard.month_label}`,
      summary.collected_this_month,
      PESO_FMT,
      `${summary.collected_this_month_count} payment(s) received this month.`,
    ],
    [
      `Loans released — ${dashboard.month_label}`,
      summary.released_this_month_principal,
      PESO_FMT,
      `${summary.released_this_month_count} loan(s) released; principal disbursed only.`,
    ],
    [
      `Expenses — ${dashboard.month_label}`,
      summary.expenses_this_month,
      PESO_FMT,
      'Operating expenses and loan-related costs recorded this month.',
    ],
    [
      'All-time collections',
      summary.total_collected_all_time,
      PESO_FMT,
      `${summary.total_loans} loan(s) recorded  ·  ${peso(summary.total_principal_released)} total principal released.`,
    ],
    [
      'Net cash position (all-time)',
      netCashPosition,
      PESO_FMT,
      `All-time collections less principal released and all expenses (${peso(allTimeExpenses)}).`,
    ],
  ];

  snapshot.forEach(([label, value, format, note], index) => {
    paintDataRow(ws, row, 1, 7, index % 2 === 1);
    ws.getCell(row, 1).value = label;
    ws.getCell(row, 1).font = {
      name: FONT_NAME,
      size: 10,
      bold: label === 'Net cash position (all-time)' || label === 'Outstanding portfolio',
      color: argb(COLORS.navy),
    };
    ws.getCell(row, 1).alignment = { vertical: 'middle', indent: 1 };

    const valueCell = ws.getCell(row, 2);
    valueCell.value = value;
    valueCell.numFmt = format;
    valueCell.font = { name: FONT_NAME, size: 10.5, bold: true, color: argb(COLORS.navy) };
    valueCell.alignment = { vertical: 'middle', horizontal: 'right' };

    ws.mergeCells(row, 3, row, 7);
    const noteCell = ws.getCell(row, 3);
    noteCell.value = note;
    noteCell.font = { name: FONT_NAME, size: 9.5, color: argb(COLORS.muted) };
    noteCell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true, indent: 1 };
    ws.getRow(row).height = 21;
    row += 1;
  });

  row += 1;
  row = writeSection(ws, row, 1, 7, 'Loan Status Breakdown');
  row = writeDataHeader(ws, row, [
    'Status',
    'Loans',
    'Principal Released',
    'Total Repayable',
    'Outstanding Balance',
    'Share of Outstanding',
    'Description',
  ]);

  const statusOrder = ['active', 'overdue', 'paid'];
  const descriptions = {
    active: 'Within term; no penalty accruing',
    overdue: 'Past the due date; penalty accruing daily',
    paid: 'Fully settled; balance is zero',
  };
  const buckets = new Map(
    statusOrder.map((status) => [
      status,
      { count: 0, principal: 0, receivable: 0, outstanding: 0 },
    ]),
  );
  for (const loan of loans) {
    const bucket = buckets.get(loan.status);
    if (!bucket) continue;
    bucket.count += 1;
    bucket.principal = round2(bucket.principal + loan.principal);
    bucket.receivable = round2(bucket.receivable + loan.total_receivable);
    bucket.outstanding = round2(bucket.outstanding + loan.outstanding);
  }
  const outstandingTotal = round2(
    statusOrder.reduce((sum, status) => round2(sum + buckets.get(status).outstanding), 0),
  );

  statusOrder.forEach((status, index) => {
    const bucket = buckets.get(status);
    paintDataRow(ws, row, 1, 7, index % 2 === 1);
    ws.getCell(row, 1).value = STATUS_LABEL[status];
    ws.getCell(row, 1).font = { name: FONT_NAME, size: 10, bold: true, color: argb(COLORS.navy) };
    ws.getCell(row, 1).alignment = { vertical: 'middle', indent: 1 };
    ws.getCell(row, 2).value = bucket.count;
    ws.getCell(row, 2).numFmt = INT_FMT;
    ws.getCell(row, 2).alignment = { vertical: 'middle', horizontal: 'right' };
    ws.getCell(row, 3).value = bucket.principal;
    ws.getCell(row, 3).numFmt = PESO_FMT;
    ws.getCell(row, 4).value = bucket.receivable;
    ws.getCell(row, 4).numFmt = PESO_FMT;
    ws.getCell(row, 5).value = bucket.outstanding;
    ws.getCell(row, 5).numFmt = PESO_FMT;
    ws.getCell(row, 6).value = outstandingTotal > 0 ? bucket.outstanding / outstandingTotal : 0;
    ws.getCell(row, 6).numFmt = PCT_FMT;
    ws.getCell(row, 7).value = descriptions[status];
    ws.getCell(row, 7).font = { name: FONT_NAME, size: 9, color: argb(COLORS.muted) };
    ws.getCell(row, 7).alignment = { vertical: 'middle', wrapText: true, indent: 1 };
    row += 1;
  });

  const totals = statusOrder.reduce(
    (acc, status) => {
      const bucket = buckets.get(status);
      return {
        count: acc.count + bucket.count,
        principal: round2(acc.principal + bucket.principal),
        receivable: round2(acc.receivable + bucket.receivable),
        outstanding: round2(acc.outstanding + bucket.outstanding),
      };
    },
    { count: 0, principal: 0, receivable: 0, outstanding: 0 },
  );
  row = writeTotalRow(
    ws,
    row,
    1,
    7,
    {
      2: { value: totals.count, format: INT_FMT },
      3: { value: totals.principal, format: PESO_FMT },
      4: { value: totals.receivable, format: PESO_FMT },
      5: { value: totals.outstanding, format: PESO_FMT },
      6: { value: totals.outstanding > 0 ? 1 : 0, format: PCT_FMT },
      7: { value: '', align: 'left' },
    },
    'Total',
    { labelCols: [1, 1] },
  );

  row += 1;
  row = writeSection(ws, row, 1, 7, 'Monthly Performance', 'last 12 months, oldest to newest');
  row = writeDataHeader(ws, row, [
    'Month',
    'Loans Released',
    'Principal Released',
    'Collections',
    'Expenses',
    'Net Cash Flow',
    'Outstanding at Period End',
  ]);

  trend.forEach((item, index) => {
    paintDataRow(ws, row, 1, 7, index % 2 === 1);
    if (item.is_current_month) {
      for (let col = 1; col <= 7; col += 1) {
        ws.getCell(row, col).fill = solid(COLORS.tealTint);
      }
    }
    ws.getCell(row, 1).value = item.label;
    ws.getCell(row, 1).font = {
      name: FONT_NAME,
      size: 10,
      bold: item.is_current_month,
      color: argb(COLORS.navy),
    };
    ws.getCell(row, 1).alignment = { vertical: 'middle', indent: 1 };
    const values = [
      [2, item.loans_released_count, INT_FMT],
      [3, item.principal_released, PESO_FMT],
      [4, item.collections, PESO_FMT],
      [5, item.expenses, PESO_FMT],
      [6, item.net_cash_flow, PESO_FMT],
      [7, item.outstanding, PESO_FMT],
    ];
    for (const [col, value, format] of values) {
      const cell = ws.getCell(row, col);
      cell.value = value;
      cell.numFmt = format;
      cell.alignment = { vertical: 'middle', horizontal: 'right' };
    }
    row += 1;
  });

  const trendTotals = trend.reduce(
    (acc, item) => ({
      count: acc.count + item.loans_released_count,
      principal: round2(acc.principal + item.principal_released),
      collections: round2(acc.collections + item.collections),
      expenses: round2(acc.expenses + item.expenses),
      net: round2(acc.net + item.net_cash_flow),
    }),
    { count: 0, principal: 0, collections: 0, expenses: 0, net: 0 },
  );
  row = writeTotalRow(
    ws,
    row,
    1,
    7,
    {
      2: { value: trendTotals.count, format: INT_FMT },
      3: { value: trendTotals.principal, format: PESO_FMT },
      4: { value: trendTotals.collections, format: PESO_FMT },
      5: { value: trendTotals.expenses, format: PESO_FMT },
      6: { value: trendTotals.net, format: PESO_FMT },
      7: { value: '—', align: 'center' },
    },
    '12-month total',
  );

  row += 1;
  row = writeSection(ws, row, 1, 7, 'Calculation & Data Notes');
  const notes = [
    'Interest is charged weekly: loan amount × weekly interest rate (15% by default, editable per loan) × term in weeks. Total repayable = loan amount + total interest.',
    'Weekly or monthly installments are an indicative guide: total repayable ÷ number of installments (term in weeks, or one installment per 4 weeks / calendar month when monthly). Recorded payments automatically reduce the outstanding balance.',
    'Payments are applied first to any outstanding penalty, then to principal and interest. The loan is settled once the total balance reaches zero.',
    'Penalty: ₱100.00 per calendar day after the due date while any balance remains. No penalty is charged on or before the due date.',
    'Loan-related expenses are optional costs paid by the lender for a loan. They are included in expenses and reports but are not added to the borrower\'s balance.',
    'Net cash flow = collections received minus principal released and expenses paid during the period. Interest charged is shown separately and is not treated as a cash inflow until collected.',
    'All figures are in Philippine Pesos (₱). This workbook is generated from the ECL Excel-backed ledger; every loan, payment, and expense is saved directly into the ECL-Database.xlsx workbook. The system is a single-user workspace protected by administrator sign-in.',
  ];
  notes.forEach((note) => {
    const cell = mergeStyled(ws, row, 1, 7, `•  ${note}`, {
      font: { name: FONT_NAME, size: 9.5, color: argb(COLORS.text) },
      alignment: { vertical: 'top', horizontal: 'left', wrapText: true, indent: 1 },
    });
    const length = note.length;
    cell.worksheet.getRow(row).height = Math.max(18, Math.ceil(length / 150) * 14 + 6);
    row += 1;
  });

  ws.views = [{ showGridLines: false }];
  applyPageSetup(ws, 'Overview');
  return ws;
}

/* ------------------------------------------------------------------ */
/* Sheet 2 — Monthly Report                                            */
/* ------------------------------------------------------------------ */

function buildMonthlyReportSheet(workbook, bundle) {
  const ws = workbook.addWorksheet('Monthly Report', {
    views: [{ showGridLines: false }],
  });
  ws.columns = [
    { width: 28 },
    { width: 17 },
    { width: 17 },
    { width: 17 },
    { width: 17 },
    { width: 17 },
    { width: 36 },
  ];

  const report = bundle.report;
  let row = writeBanner(
    ws,
    7,
    'Monthly Performance Report',
    `${report.label}  ·  ${report.period_label}  ·  Portfolio as of ${formatDateLong(report.as_of)}  ·  All amounts in Philippine Pesos (₱)`,
  );

  const metric = (label, value, format, note, options = {}) => {
    const { emphasis = false, accent = false } = options;
    paintDataRow(ws, row, 1, 7, false);
    if (accent) {
      for (let col = 1; col <= 7; col += 1) {
        ws.getCell(row, col).fill = solid(COLORS.tealTint);
      }
    }
    const labelCell = ws.getCell(row, 1);
    labelCell.value = label;
    labelCell.font = {
      name: FONT_NAME,
      size: 10,
      bold: emphasis,
      color: argb(accent ? COLORS.teal : COLORS.navy),
    };
    labelCell.alignment = { vertical: 'middle', indent: label.startsWith('  ') ? 2 : 1 };

    const valueCell = ws.getCell(row, 2);
    valueCell.value = value;
    valueCell.numFmt = format;
    valueCell.font = {
      name: FONT_NAME,
      size: 10.5,
      bold: emphasis || accent,
      color: argb(accent ? COLORS.teal : COLORS.navy),
    };
    valueCell.alignment = { vertical: 'middle', horizontal: 'right' };

    ws.mergeCells(row, 3, row, 7);
    const noteCell = ws.getCell(row, 3);
    noteCell.value = note;
    noteCell.font = { name: FONT_NAME, size: 9.5, color: argb(COLORS.muted) };
    noteCell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true, indent: 1 };
    ws.getRow(row).height = 21;
    row += 1;
  };

  const group = (label) => {
    mergeStyled(ws, row, 1, 7, label, {
      fill: COLORS.slateTint,
      font: { name: FONT_NAME, size: 9, bold: true, color: argb(COLORS.muted) },
      alignment: { vertical: 'middle', horizontal: 'left', indent: 1 },
    });
    ws.getRow(row).height = 19;
    row += 1;
  };

  row = writeSection(ws, row, 1, 7, 'Executive Summary', 'cash-basis collections; interest charged on new releases is shown separately');
  row = writeSecondaryHeader(ws, row, 1, 1, 'Item');
  row = writeSecondaryHeader(ws, row - 1, 2, 2, 'Amount / Count');
  row = writeSecondaryHeader(ws, row - 1, 3, 7, 'Details');

  group('LOANS RELEASED');
  metric('Loans released', report.loans_released.count, INT_FMT, 'New loans recorded within the reporting period.');
  metric('Principal released', report.loans_released.principal, PESO_FMT, 'Cash disbursed to borrowers.');
  metric('Interest charged', report.loans_released.interest, PESO_FMT, 'Weekly interest on new loans: principal × weekly rate × term.');
  metric('Total receivable created', report.loans_released.total_receivable, PESO_FMT, 'Principal plus interest on new loans.');

  group('COLLECTIONS');
  metric(
    'Total collections',
    report.collections.total,
    PESO_FMT,
    `${report.collections.count} payment(s) received within the period.`,
    { emphasis: true, accent: true },
  );
  metric('  Applied to principal & interest', report.collections.base, PESO_FMT, 'Portion of collections applied to the loan receivable.');
  metric('    Of which: principal', report.collections.principal_portion, PESO_FMT, 'Proportional allocation of the principal & interest portion.');
  metric('    Of which: interest', report.collections.interest_portion, PESO_FMT, 'Proportional allocation of the principal & interest portion.');
  metric('  Applied to penalties', report.collections.penalty, PESO_FMT, 'Late-payment penalties collected.');

  group('EXPENSES');
  metric('Total expenses', report.expenses.total, PESO_FMT, `${report.expenses.items.length} expense entry(ies) in the period.`, { emphasis: true });
  metric('  Operating expenses', report.expenses.manual, PESO_FMT, 'Manually recorded business expenses.');
  metric('  Loan-related expenses', report.expenses.loan_related, PESO_FMT, 'Optional costs paid by the lender for loans released in the period.');

  group('NET CASH FLOW');
  metric(
    'Net cash flow for the period',
    report.net_cash_flow,
    PESO_FMT,
    'Total collections minus principal released and total expenses.',
    { emphasis: true, accent: true },
  );

  group(`PORTFOLIO AT PERIOD END  ·  as of ${formatDateLong(report.as_of)}`);
  metric(
    'Outstanding portfolio',
    report.portfolio.outstanding,
    PESO_FMT,
    `Base balance ${peso(report.portfolio.outstanding_base)} plus unpaid penalties ${peso(report.portfolio.outstanding_penalty)}.`,
    { emphasis: true },
  );
  metric('Overdue balance', report.portfolio.overdue_outstanding, PESO_FMT, `${report.portfolio.overdue_count} overdue loan(s).`);
  metric('Open loans', report.portfolio.open_count, INT_FMT, `${report.portfolio.active_count} active  ·  ${report.portfolio.overdue_count} overdue`);
  metric('Paid loans', report.portfolio.paid_count, INT_FMT, 'Fully settled loans in the records as of the period end.');

  row += 1;
  row = writeSection(ws, row, 1, 7, 'Expenses by Category');
  mergeStyled(ws, row, 1, 1, 'Category', {
    fill: COLORS.navy,
    font: { name: FONT_NAME, size: 9.5, bold: true, color: argb(COLORS.white) },
    alignment: { vertical: 'middle', horizontal: 'left', indent: 1 },
    border: { bottom: { style: 'thin', color: { argb: argb(COLORS.gold) } } },
  });
  mergeStyled(ws, row, 2, 2, 'Amount', {
    fill: COLORS.navy,
    font: { name: FONT_NAME, size: 9.5, bold: true, color: argb(COLORS.white) },
    alignment: { vertical: 'middle', horizontal: 'right' },
    border: { bottom: { style: 'thin', color: { argb: argb(COLORS.gold) } } },
  });
  mergeStyled(ws, row, 3, 3, 'Share', {
    fill: COLORS.navy,
    font: { name: FONT_NAME, size: 9.5, bold: true, color: argb(COLORS.white) },
    alignment: { vertical: 'middle', horizontal: 'right' },
    border: { bottom: { style: 'thin', color: { argb: argb(COLORS.gold) } } },
  });
  mergeStyled(ws, row, 4, 7, 'Entries', {
    fill: COLORS.navy,
    font: { name: FONT_NAME, size: 9.5, bold: true, color: argb(COLORS.white) },
    alignment: { vertical: 'middle', horizontal: 'left', indent: 1 },
    border: { bottom: { style: 'thin', color: { argb: argb(COLORS.gold) } } },
  });
  ws.getRow(row).height = 24;
  row += 1;

  if (report.expenses.by_category.length === 0) {
    row = writeEmptyRow(ws, row, 1, 7, 'No expenses recorded for this period.');
  } else {
    report.expenses.by_category.forEach((item, index) => {
      paintDataRow(ws, row, 1, 7, index % 2 === 1);
      ws.getCell(row, 1).value = item.category;
      ws.getCell(row, 1).alignment = { vertical: 'middle', indent: 1 };
      ws.getCell(row, 2).value = item.amount;
      ws.getCell(row, 2).numFmt = PESO_FMT;
      ws.getCell(row, 2).alignment = { vertical: 'middle', horizontal: 'right' };
      ws.getCell(row, 3).value = report.expenses.total > 0 ? item.amount / report.expenses.total : 0;
      ws.getCell(row, 3).numFmt = PCT_FMT;
      ws.getCell(row, 3).alignment = { vertical: 'middle', horizontal: 'right' };
      ws.mergeCells(row, 4, row, 7);
      const count = report.expenses.items.filter((entry) => entry.category === item.category).length;
      ws.getCell(row, 4).value = `${count} entry(ies)`;
      ws.getCell(row, 4).font = { name: FONT_NAME, size: 9.5, color: argb(COLORS.muted) };
      ws.getCell(row, 4).alignment = { vertical: 'middle', indent: 1 };
      row += 1;
    });
    row = writeTotalRow(
      ws,
      row,
      1,
      7,
      {
        2: { value: report.expenses.total, format: PESO_FMT },
        3: { value: report.expenses.total > 0 ? 1 : 0, format: PCT_FMT },
        4: { value: '', align: 'left' },
      },
      'Total expenses',
      { labelCols: [1, 1] },
    );
  }

  row += 1;
  row = writeSection(ws, row, 1, 7, 'Loans Released This Period');
  row = writeDataHeader(ws, row, ['Borrower', 'Loan Date', 'Due Date', 'Principal', 'Interest', 'Total Repayable', 'Status']);
  if (report.loans_released.items.length === 0) {
    row = writeEmptyRow(ws, row, 1, 7, 'No loans were released during this period.');
  } else {
    report.loans_released.items.forEach((loan, index) => {
      paintDataRow(ws, row, 1, 7, index % 2 === 1);
      ws.getCell(row, 1).value = loan.borrower_name;
      ws.getCell(row, 1).font = { name: FONT_NAME, size: 10, bold: true, color: argb(COLORS.navy) };
      ws.getCell(row, 1).alignment = { vertical: 'middle', wrapText: true, indent: 1 };
      ws.getCell(row, 2).value = excelDate(loan.loan_date);
      ws.getCell(row, 2).numFmt = DATE_FMT;
      ws.getCell(row, 3).value = excelDate(loan.due_date);
      ws.getCell(row, 3).numFmt = DATE_FMT;
      ws.getCell(row, 4).value = loan.principal;
      ws.getCell(row, 4).numFmt = PESO_FMT;
      ws.getCell(row, 5).value = loan.interest_amount;
      ws.getCell(row, 5).numFmt = PESO_FMT;
      ws.getCell(row, 6).value = loan.total_receivable;
      ws.getCell(row, 6).numFmt = PESO_FMT;
      styleStatus(ws.getCell(row, 7), loan.status);
      ws.getCell(row, 7).value = STATUS_LABEL[loan.status];
      for (const col of [2, 3]) {
        ws.getCell(row, col).alignment = { vertical: 'middle', horizontal: 'center' };
      }
      ws.getRow(row).height = calculateRowHeight({ text: loan.borrower_name, width: 26 });
      row += 1;
    });
    row = writeTotalRow(
      ws,
      row,
      1,
      7,
      {
        2: { value: '', align: 'left' },
        3: { value: '', align: 'left' },
        4: { value: report.loans_released.principal, format: PESO_FMT },
        5: { value: report.loans_released.interest, format: PESO_FMT },
        6: { value: report.loans_released.total_receivable, format: PESO_FMT },
        7: { value: '', align: 'left' },
      },
      'Total',
    );
  }

  row += 1;
  row = writeSection(ws, row, 1, 7, 'Payments Collected This Period');
  row = writeDataHeader(ws, row, [
    'Borrower',
    'Payment Date',
    'Loan ID',
    'Amount Paid',
    'Penalty Applied',
    'Principal & Interest',
    'Payment Note',
  ]);
  if (report.collections.items.length === 0) {
    row = writeEmptyRow(ws, row, 1, 7, 'No payments were recorded during this period.');
  } else {
    report.collections.items.forEach((payment, index) => {
      paintDataRow(ws, row, 1, 7, index % 2 === 1);
      ws.getCell(row, 1).value = payment.borrower_name;
      ws.getCell(row, 1).font = { name: FONT_NAME, size: 10, bold: true, color: argb(COLORS.navy) };
      ws.getCell(row, 1).alignment = { vertical: 'middle', wrapText: true, indent: 1 };
      ws.getCell(row, 2).value = excelDate(payment.payment_date);
      ws.getCell(row, 2).numFmt = DATE_FMT;
      ws.getCell(row, 2).alignment = { vertical: 'middle', horizontal: 'center' };
      ws.getCell(row, 3).value = loanRef(payment.loan_id);
      ws.getCell(row, 3).alignment = { vertical: 'middle', horizontal: 'center' };
      ws.getCell(row, 4).value = payment.amount;
      ws.getCell(row, 4).numFmt = PESO_FMT;
      ws.getCell(row, 5).value = payment.allocated_penalty;
      ws.getCell(row, 5).numFmt = PESO_FMT;
      ws.getCell(row, 6).value = payment.allocated_base;
      ws.getCell(row, 6).numFmt = PESO_FMT;
      ws.getCell(row, 7).value = payment.note || '—';
      ws.getCell(row, 7).font = { name: FONT_NAME, size: 9.5, color: argb(COLORS.text) };
      ws.getCell(row, 7).alignment = { vertical: 'middle', wrapText: true, indent: 1 };
      for (const col of [4, 5, 6]) {
        ws.getCell(row, col).alignment = { vertical: 'middle', horizontal: 'right' };
      }
      ws.getRow(row).height = calculateRowHeight(
        { text: payment.borrower_name, width: 26 },
        { text: payment.note, width: 34 },
      );
      row += 1;
    });
    row = writeTotalRow(
      ws,
      row,
      1,
      7,
      {
        2: { value: '', align: 'left' },
        3: { value: '', align: 'left' },
        4: { value: report.collections.total, format: PESO_FMT },
        5: { value: report.collections.penalty, format: PESO_FMT },
        6: { value: report.collections.base, format: PESO_FMT },
        7: { value: '', align: 'left' },
      },
      'Total',
    );
  }

  row += 1;
  row = writeSection(ws, row, 1, 7, 'Expenses This Period');
  row = writeDataHeader(ws, row, ['Category', 'Expense Date', 'Source', 'Amount', 'Description']);
  writeMergedDataHeader(ws, row - 1, 5, 7, 'Description');
  if (report.expenses.items.length === 0) {
    row = writeEmptyRow(ws, row, 1, 7, 'No expenses were recorded during this period.');
  } else {
    report.expenses.items.forEach((expense, index) => {
      paintDataRow(ws, row, 1, 7, index % 2 === 1);
      ws.getCell(row, 1).value = expense.category;
      ws.getCell(row, 1).alignment = { vertical: 'middle', wrapText: true, indent: 1 };
      ws.getCell(row, 2).value = excelDate(expense.expense_date);
      ws.getCell(row, 2).numFmt = DATE_FMT;
      ws.getCell(row, 2).alignment = { vertical: 'middle', horizontal: 'center' };
      ws.getCell(row, 3).value = expense.source === 'loan' ? 'Loan-related' : 'Operating';
      ws.getCell(row, 3).alignment = { vertical: 'middle', horizontal: 'center' };
      ws.getCell(row, 4).value = expense.amount;
      ws.getCell(row, 4).numFmt = PESO_FMT;
      ws.getCell(row, 4).alignment = { vertical: 'middle', horizontal: 'right' };
      ws.mergeCells(row, 5, row, 7);
      ws.getCell(row, 5).value = expense.description;
      ws.getCell(row, 5).alignment = { vertical: 'middle', wrapText: true, indent: 1 };
      ws.getRow(row).height = calculateRowHeight(
        { text: expense.description, width: 78 },
        { text: expense.category, width: 26 },
      );
      row += 1;
    });
    row = writeTotalRow(
      ws,
      row,
      1,
      7,
      {
        2: { value: '', align: 'left' },
        3: { value: '', align: 'left' },
        4: { value: report.expenses.total, format: PESO_FMT },
        5: { value: '', align: 'left' },
      },
      'Total expenses',
      { labelCols: [1, 3] },
    );
  }

  row += 1;
  const footnotes = [
    'Statuses and portfolio balances are shown as of the period end date, or as of today when viewing the current month.',
    'The split of collections between principal and interest is allocated proportionally based on each loan\'s principal and total interest.',
    'Net cash flow = total collections − principal released − total expenses. Interest charged on new loans is an accrual and is recognized in cash only as collections are received.',
    'Penalties accrue at ₱100.00 per calendar day after a loan\'s due date while any balance remains, and are applied first when a payment is recorded.',
  ];
  footnotes.forEach((text) => {
    writeFootnote(ws, row, 7, `•  ${text}`);
    ws.getRow(row).height = Math.max(18, Math.ceil(text.length / 145) * 14 + 6);
    row += 1;
  });

  applyPageSetup(ws, `${report.label} — Monthly Report`);
  return ws;
}

/* ------------------------------------------------------------------ */
/* Sheet 3 — Loans                                                     */
/* ------------------------------------------------------------------ */

function buildLoansSheet(workbook, bundle) {
  const ws = workbook.addWorksheet('Loans', { views: [{ showGridLines: false }] });
  ws.columns = [
    { width: 11 }, // A Loan ID
    { width: 26 }, // B Borrower
    { width: 13 }, // C Loan Date
    { width: 13 }, // D Due Date
    { width: 15 }, // E Principal
    { width: 9 }, // F Rate (weekly)
    { width: 14 }, // G Total Interest
    { width: 15 }, // H Total
    { width: 8 }, // I Term
    { width: 15 }, // J Payment Frequency
    { width: 14 }, // K Installment
    { width: 11 }, // L Penalty/day
    { width: 14 }, // M Paid
    { width: 14 }, // N Penalty Outstanding
    { width: 15 }, // O Balance
    { width: 13 }, // P Loan Expense
    { width: 10 }, // Q Status
    { width: 9 }, // R Days Overdue
    { width: 42 }, // S Notes
    { width: 20 }, // T Recorded
  ];

  let row = writeBanner(
    ws,
    20,
    'Loan Register',
    `All loans with borrower terms, weekly interest, penalties, and balances as of ${formatDateLong(bundle.today)}  ·  Amounts in Philippine Pesos (₱)`,
  );

  const headerRow = row;
  row = writeDataHeader(
    ws,
    row,
    [
      'Loan ID',
      'Borrower Name',
      'Loan Date',
      'Due Date',
      'Loan Amount',
      'Rate (%)',
      'Interest',
      'Total Repayable',
      'Term (Weeks)',
      'Payment Frequency',
      'Installment',
      'Penalty / Day',
      'Paid to Date',
      'Penalty Outstanding',
      'Balance Outstanding',
      'Loan Expense',
      'Status',
      'Days Overdue',
      'Notes',
      'Date Recorded',
    ],
    { height: 34 },
  );

  if (bundle.loans.length === 0) {
    row = writeEmptyRow(ws, row, 1, 20, 'No loans recorded yet. Add your first loan in ECL to populate this sheet.');
  } else {
    bundle.loans.forEach((loan, index) => {
      paintDataRow(ws, row, 1, 20, index % 2 === 1);
      const set = (col, value, numFmt, alignment = {}) => {
        const cell = ws.getCell(row, col);
        cell.value = value;
        if (numFmt) cell.numFmt = numFmt;
        cell.alignment = { vertical: 'middle', ...alignment };
      };

      set(1, loanRef(loan.id), null, { horizontal: 'center' });
      set(2, loan.borrower_name, null, { wrapText: true, indent: 1 });
      ws.getCell(row, 2).font = { name: FONT_NAME, size: 10, bold: true, color: argb(COLORS.navy) };
      set(3, excelDate(loan.loan_date), DATE_FMT, { horizontal: 'center' });
      set(4, excelDate(loan.due_date), DATE_FMT, { horizontal: 'center' });
      set(5, loan.principal, PESO_FMT, { horizontal: 'right' });
      set(6, loan.interest_rate, RATE_FMT, { horizontal: 'right' });
      set(7, loan.interest_amount, PESO_FMT, { horizontal: 'right' });
      set(8, loan.total_receivable, PESO_FMT, { horizontal: 'right' });
      set(9, loan.term_weeks, INT_FMT, { horizontal: 'center' });
      set(10, frequencyLabel(loan.payment_frequency), null, { horizontal: 'center' });
      set(11, loan.installment_amount, PESO_FMT, { horizontal: 'right' });
      set(12, loan.penalty_per_day, PESO_FMT, { horizontal: 'right' });
      set(13, loan.paid_total, PESO_FMT, { horizontal: 'right' });
      set(14, loan.penalty_outstanding, PESO_FMT, { horizontal: 'right' });
      set(15, loan.outstanding, PESO_FMT, { horizontal: 'right' });
      set(16, loan.loan_expense, PESO_FMT, { horizontal: 'right' });
      styleStatus(ws.getCell(row, 17), loan.status);
      ws.getCell(row, 17).value = STATUS_LABEL[loan.status];
      set(18, loan.days_overdue, INT_FMT, { horizontal: 'center' });
      set(19, loan.notes || '—', null, { wrapText: true, indent: 1 });
      set(20, excelDateTime(loan.created_at), DATETIME_FMT, { horizontal: 'center' });

      if (loan.status === 'overdue') {
        ws.getCell(row, 15).font = { name: FONT_NAME, size: 10, bold: true, color: argb(COLORS.red) };
      }
      if (loan.notes) {
        ws.getCell(row, 19).font = { name: FONT_NAME, size: 9.5, color: argb(COLORS.text) };
      } else {
        ws.getCell(row, 19).font = { name: FONT_NAME, size: 9.5, color: argb(COLORS.muted) };
      }
      ws.getRow(row).height = calculateRowHeight(
        { text: loan.borrower_name, width: 24 },
        { text: loan.notes, width: 40 },
      );
      row += 1;
    });

    const totals = bundle.loans.reduce(
      (acc, loan) => ({
        principal: round2(acc.principal + loan.principal),
        interest: round2(acc.interest + loan.interest_amount),
        total: round2(acc.total + loan.total_receivable),
        paid: round2(acc.paid + loan.paid_total),
        penalty: round2(acc.penalty + loan.penalty_outstanding),
        balance: round2(acc.balance + loan.outstanding),
        expense: round2(acc.expense + loan.loan_expense),
      }),
      { principal: 0, interest: 0, total: 0, paid: 0, penalty: 0, balance: 0, expense: 0 },
    );
    row = writeTotalRow(
      ws,
      row,
      1,
      20,
      {
        5: { value: totals.principal, format: PESO_FMT },
        7: { value: totals.interest, format: PESO_FMT },
        8: { value: totals.total, format: PESO_FMT },
        13: { value: totals.paid, format: PESO_FMT },
        14: { value: totals.penalty, format: PESO_FMT },
        15: { value: totals.balance, format: PESO_FMT },
        16: { value: totals.expense, format: PESO_FMT },
      },
      'TOTALS',
      { labelCols: [1, 4] },
    );
    ws.autoFilter = { from: { row: headerRow, column: 1 }, to: { row: headerRow, column: 20 } };
  }

  ws.views = [{ showGridLines: false, state: 'frozen', ySplit: headerRow }];
  ws.pageSetup.printTitlesRow = `${headerRow}:${headerRow}`;
  applyPageSetup(ws, 'Loan Register');
  return ws;
}

/* ------------------------------------------------------------------ */
/* Sheet 4 — Payments                                                  */
/* ------------------------------------------------------------------ */

function buildPaymentsSheet(workbook, bundle) {
  const ws = workbook.addWorksheet('Payments', { views: [{ showGridLines: false }] });
  ws.columns = [
    { width: 12 },
    { width: 14 },
    { width: 11 },
    { width: 28 },
    { width: 16 },
    { width: 16 },
    { width: 20 },
    { width: 40 },
    { width: 22 },
  ];

  let row = writeBanner(
    ws,
    9,
    'Payment Register',
    `All recorded payments with automatic allocation to penalties and principal & interest as of ${formatDateLong(bundle.today)}  ·  Amounts in Philippine Pesos (₱)`,
  );

  const headerRow = row;
  row = writeDataHeader(ws, row, [
    'Payment ID',
    'Payment Date',
    'Loan ID',
    'Borrower',
    'Amount Paid',
    'Applied to Penalty',
    'Applied to Principal & Interest',
    'Payment Notes',
    'Date Recorded',
  ]);

  if (bundle.payments.length === 0) {
    row = writeEmptyRow(ws, row, 1, 9, 'No payments recorded yet.');
  } else {
    bundle.payments.forEach((payment, index) => {
      paintDataRow(ws, row, 1, 9, index % 2 === 1);
      ws.getCell(row, 1).value = paymentRef(payment.id);
      ws.getCell(row, 1).alignment = { vertical: 'middle', horizontal: 'center' };
      ws.getCell(row, 2).value = excelDate(payment.payment_date);
      ws.getCell(row, 2).numFmt = DATE_FMT;
      ws.getCell(row, 2).alignment = { vertical: 'middle', horizontal: 'center' };
      ws.getCell(row, 3).value = loanRef(payment.loan_id);
      ws.getCell(row, 3).alignment = { vertical: 'middle', horizontal: 'center' };
      ws.getCell(row, 4).value = payment.borrower_name;
      ws.getCell(row, 4).font = { name: FONT_NAME, size: 10, bold: true, color: argb(COLORS.navy) };
      ws.getCell(row, 4).alignment = { vertical: 'middle', wrapText: true, indent: 1 };
      ws.getCell(row, 5).value = payment.amount;
      ws.getCell(row, 5).numFmt = PESO_FMT;
      ws.getCell(row, 6).value = payment.allocated_penalty;
      ws.getCell(row, 6).numFmt = PESO_FMT;
      ws.getCell(row, 7).value = payment.allocated_base;
      ws.getCell(row, 7).numFmt = PESO_FMT;
      ws.getCell(row, 8).value = payment.note || '—';
      ws.getCell(row, 8).font = {
        name: FONT_NAME,
        size: 9.5,
        color: argb(payment.note ? COLORS.text : COLORS.muted),
      };
      ws.getCell(row, 8).alignment = { vertical: 'middle', wrapText: true, indent: 1 };
      ws.getCell(row, 9).value = excelDateTime(payment.created_at);
      ws.getCell(row, 9).numFmt = DATETIME_FMT;
      ws.getCell(row, 9).alignment = { vertical: 'middle', horizontal: 'center' };
      for (const col of [5, 6, 7]) {
        ws.getCell(row, col).alignment = { vertical: 'middle', horizontal: 'right' };
      }
      ws.getRow(row).height = calculateRowHeight(
        { text: payment.borrower_name, width: 26 },
        { text: payment.note, width: 38 },
      );
      row += 1;
    });

    const totals = bundle.payments.reduce(
      (acc, payment) => ({
        amount: round2(acc.amount + payment.amount),
        penalty: round2(acc.penalty + payment.allocated_penalty),
        base: round2(acc.base + payment.allocated_base),
      }),
      { amount: 0, penalty: 0, base: 0 },
    );
    row = writeTotalRow(
      ws,
      row,
      1,
      9,
      {
        5: { value: totals.amount, format: PESO_FMT },
        6: { value: totals.penalty, format: PESO_FMT },
        7: { value: totals.base, format: PESO_FMT },
        8: { value: '', align: 'left' },
        9: { value: '', align: 'left' },
      },
      'TOTAL',
      { labelCols: [1, 4] },
    );
    ws.autoFilter = { from: { row: headerRow, column: 1 }, to: { row: headerRow, column: 9 } };
  }

  ws.views = [{ showGridLines: false, state: 'frozen', ySplit: headerRow }];
  ws.pageSetup.printTitlesRow = `${headerRow}:${headerRow}`;
  applyPageSetup(ws, 'Payment Register');
  return ws;
}

/* ------------------------------------------------------------------ */
/* Sheet 5 — Expenses                                                  */
/* ------------------------------------------------------------------ */

function buildExpensesSheet(workbook, bundle) {
  const ws = workbook.addWorksheet('Expenses', { views: [{ showGridLines: false }] });
  ws.columns = [
    { width: 14 },
    { width: 14 },
    { width: 24 },
    { width: 50 },
    { width: 18 },
    { width: 14 },
    { width: 26 },
    { width: 16 },
    { width: 22 },
  ];

  let row = writeBanner(
    ws,
    9,
    'Expense Register',
    `Operating expenses and loan-related costs  ·  All amounts in Philippine Pesos (₱)`,
  );

  const headerRow = row;
  row = writeDataHeader(ws, row, [
    'Expense ID',
    'Expense Date',
    'Category',
    'Description',
    'Source',
    'Linked Loan',
    'Borrower',
    'Amount',
    'Date Recorded',
  ]);

  if (bundle.expenses.length === 0) {
    row = writeEmptyRow(ws, row, 1, 9, 'No expenses recorded yet.');
  } else {
    bundle.expenses.forEach((expense, index) => {
      paintDataRow(ws, row, 1, 9, index % 2 === 1);
      const isLinked = expense.source === 'loan';
      ws.getCell(row, 1).value = isLinked ? `AUTO-${loanRef(expense.loan_id)}` : `EX-${String(expense.id).padStart(4, '0')}`;
      ws.getCell(row, 1).alignment = { vertical: 'middle', horizontal: 'center' };
      ws.getCell(row, 2).value = excelDate(expense.expense_date);
      ws.getCell(row, 2).numFmt = DATE_FMT;
      ws.getCell(row, 2).alignment = { vertical: 'middle', horizontal: 'center' };
      ws.getCell(row, 3).value = expense.category;
      ws.getCell(row, 3).alignment = { vertical: 'middle', wrapText: true, indent: 1 };
      ws.getCell(row, 4).value = expense.description;
      ws.getCell(row, 4).alignment = { vertical: 'middle', wrapText: true, indent: 1 };
      ws.getCell(row, 5).value = isLinked ? 'Loan-related' : 'Operating';
      ws.getCell(row, 5).alignment = { vertical: 'middle', horizontal: 'center' };
      ws.getCell(row, 6).value = isLinked ? loanRef(expense.loan_id) : '—';
      ws.getCell(row, 6).alignment = { vertical: 'middle', horizontal: 'center' };
      ws.getCell(row, 7).value = expense.borrower_name || '—';
      ws.getCell(row, 7).alignment = { vertical: 'middle', wrapText: true, indent: 1 };
      ws.getCell(row, 8).value = expense.amount;
      ws.getCell(row, 8).numFmt = PESO_FMT;
      ws.getCell(row, 8).alignment = { vertical: 'middle', horizontal: 'right' };
      ws.getCell(row, 9).value = excelDateTime(expense.created_at);
      ws.getCell(row, 9).numFmt = DATETIME_FMT;
      ws.getCell(row, 9).alignment = { vertical: 'middle', horizontal: 'center' };
      ws.getRow(row).height = calculateRowHeight(
        { text: expense.description, width: 48 },
        { text: expense.category, width: 22 },
        { text: expense.borrower_name, width: 24 },
      );
      row += 1;
    });

    const totalAmount = round2(
      bundle.expenses.reduce((sum, expense) => round2(sum + expense.amount), 0),
    );
    row = writeTotalRow(
      ws,
      row,
      1,
      9,
      {
        2: { value: '', align: 'left' },
        3: { value: '', align: 'left' },
        4: { value: '', align: 'left' },
        5: { value: '', align: 'left' },
        6: { value: '', align: 'left' },
        7: { value: '', align: 'left' },
        8: { value: totalAmount, format: PESO_FMT },
        9: { value: '', align: 'left' },
      },
      'TOTAL EXPENSES',
      { labelCols: [1, 7] },
    );
    ws.autoFilter = { from: { row: headerRow, column: 1 }, to: { row: headerRow, column: 9 } };
  }

  ws.views = [{ showGridLines: false, state: 'frozen', ySplit: headerRow }];
  ws.pageSetup.printTitlesRow = `${headerRow}:${headerRow}`;
  applyPageSetup(ws, 'Expense Register');
  return ws;
}

/* ------------------------------------------------------------------ */
/* Sheet 6 — Payment Schedule                                          */
/* ------------------------------------------------------------------ */

function buildScheduleSheet(workbook, bundle) {
  const ws = workbook.addWorksheet('Payment Schedule', { views: [{ showGridLines: false }] });
  ws.columns = [
    { width: 11 }, // A Loan ID
    { width: 26 }, // B Borrower
    { width: 12 }, // C Frequency
    { width: 12 }, // D Installment No.
    { width: 14 }, // E Target Date
    { width: 16 }, // F Installment Amount
    { width: 16 }, // G Covered to Date
    { width: 16 }, // H Remaining
    { width: 12 }, // I Status
    { width: 14 }, // J Final Due Date
  ];

  let row = writeBanner(
    ws,
    10,
    'Installment Payment Schedule',
    `Weekly & monthly installment plans across all loans  ·  Covered amounts as of ${formatDateLong(bundle.today)}  ·  Amounts in Philippine Pesos (₱)`,
  );

  mergeStyled(ws, row, 1, 10, 'Note: The schedule is an indicative guide for weekly and monthly repayment plans. Penalties apply only after the loan\'s final due date, not on each installment target date.', {
    fill: COLORS.amberTint,
    font: { name: FONT_NAME, size: 9.5, italic: true, color: argb(COLORS.amber) },
    alignment: { vertical: 'middle', horizontal: 'left', wrapText: true, indent: 1 },
    height: 24,
  });
  row += 1;

  const headerRow = row;
  row = writeDataHeader(ws, row, [
    'Loan ID',
    'Borrower',
    'Frequency',
    'Installment No.',
    'Target Date',
    'Installment Amount',
    'Covered to Date',
    'Remaining',
    'Status',
    'Final Due Date',
  ]);

  if (bundle.schedule.length === 0) {
    row = writeEmptyRow(ws, row, 1, 10, 'No installment schedules yet.');
  } else {
    let previousLoanId = null;
    let band = false;
    bundle.schedule.forEach((item) => {
      if (item.loan_id !== previousLoanId) {
        band = !band;
        previousLoanId = item.loan_id;
      }
      paintDataRow(ws, row, 1, 10, band);
      ws.getCell(row, 1).value = loanRef(item.loan_id);
      ws.getCell(row, 1).alignment = { vertical: 'middle', horizontal: 'center' };
      ws.getCell(row, 2).value = item.borrower_name;
      ws.getCell(row, 2).font = { name: FONT_NAME, size: 10, bold: true, color: argb(COLORS.navy) };
      ws.getCell(row, 2).alignment = { vertical: 'middle', wrapText: true, indent: 1 };
      ws.getCell(row, 3).value = frequencyLabel(item.payment_frequency);
      ws.getCell(row, 3).alignment = { vertical: 'middle', horizontal: 'center' };
      ws.getCell(row, 4).value = item.installment_no;
      ws.getCell(row, 4).numFmt = INT_FMT;
      ws.getCell(row, 4).alignment = { vertical: 'middle', horizontal: 'center' };
      ws.getCell(row, 5).value = excelDate(item.due_date);
      ws.getCell(row, 5).numFmt = DATE_FMT;
      ws.getCell(row, 5).alignment = { vertical: 'middle', horizontal: 'center' };
      ws.getCell(row, 6).value = item.amount;
      ws.getCell(row, 6).numFmt = PESO_FMT;
      ws.getCell(row, 6).alignment = { vertical: 'middle', horizontal: 'right' };
      ws.getCell(row, 7).value = item.covered_amount;
      ws.getCell(row, 7).numFmt = PESO_FMT;
      ws.getCell(row, 7).alignment = { vertical: 'middle', horizontal: 'right' };
      ws.getCell(row, 8).value = item.remaining_amount;
      ws.getCell(row, 8).numFmt = PESO_FMT;
      ws.getCell(row, 8).alignment = { vertical: 'middle', horizontal: 'right' };
      styleStatus(ws.getCell(row, 9), item.status);
      ws.getCell(row, 9).value = SCHEDULE_LABEL[item.status] ?? item.status;
      ws.getCell(row, 10).value = excelDate(item.due_date_loan);
      ws.getCell(row, 10).numFmt = DATE_FMT;
      ws.getCell(row, 10).alignment = { vertical: 'middle', horizontal: 'center' };
      ws.getRow(row).height = calculateRowHeight({ text: item.borrower_name, width: 26 });
      row += 1;
    });

    const totals = bundle.schedule.reduce(
      (acc, item) => ({
        amount: round2(acc.amount + item.amount),
        covered: round2(acc.covered + item.covered_amount),
        remaining: round2(acc.remaining + item.remaining_amount),
      }),
      { amount: 0, covered: 0, remaining: 0 },
    );
    row = writeTotalRow(
      ws,
      row,
      1,
      10,
      {
        3: { value: '', align: 'left' },
        4: { value: '', align: 'left' },
        5: { value: '', align: 'left' },
        6: { value: totals.amount, format: PESO_FMT },
        7: { value: totals.covered, format: PESO_FMT },
        8: { value: totals.remaining, format: PESO_FMT },
        9: { value: '', align: 'left' },
        10: { value: '', align: 'left' },
      },
      'TOTAL',
      { labelCols: [1, 2] },
    );
  }

  ws.views = [{ showGridLines: false, state: 'frozen', ySplit: headerRow }];
  ws.pageSetup.printTitlesRow = `${headerRow}:${headerRow}`;
  applyPageSetup(ws, 'Installment Payment Schedule');
  return ws;
}

/* ------------------------------------------------------------------ */
/* Workbook assembly                                                   */
/* ------------------------------------------------------------------ */

function buildWorkbook(bundle) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'ECL — Emergency Loan System';
  workbook.lastModifiedBy = 'ECL — Emergency Loan System';
  workbook.title = `ECL Loan Ledger & Monthly Report — ${bundle.month_label}`;
  workbook.subject = 'Emergency loan records, payments, expenses, and monthly performance';
  workbook.description =
    'Excel-backed ledger generated by ECL. Every loan, payment, and expense is stored directly in this workbook. Includes overview, monthly report, loan register, payments, expenses, and weekly or monthly installment payment schedule.';
  workbook.created = new Date(bundle.generated_at);
  workbook.modified = new Date(bundle.generated_at);
  workbook.calcProperties.fullCalcOnLoad = true;

  buildOverviewSheet(workbook, bundle);
  buildMonthlyReportSheet(workbook, bundle);
  buildLoansSheet(workbook, bundle);
  buildPaymentsSheet(workbook, bundle);
  buildExpensesSheet(workbook, bundle);
  buildScheduleSheet(workbook, bundle);

  return workbook;
}

async function buildExcelBuffer(bundle) {
  const workbook = buildWorkbook(bundle);
  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

module.exports = {
  buildWorkbook,
  buildExcelBuffer,
};
