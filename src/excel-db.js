'use strict';

/**
 * Excel workbook as the database.
 *
 * The master workbook (`data/ECL-Database.xlsx` by default) is the durable
 * store for every loan, payment, and operating expense. At startup its
 * `Loans`, `Payments`, and `Expenses` sheets are read into the in-memory
 * ledger; after every change the whole workbook (inputs + computed reports)
 * is rewritten atomically, with the previous version kept in `data/backups`.
 *
 * A user can also edit the input cells in Excel while ECL is stopped — those
 * edits are picked up the next time the app starts.
 */

const fs = require('node:fs');
const path = require('node:path');
const ExcelJS = require('exceljs');
const { buildExcelBuffer } = require('./excel');
const { isValidDateString } = require('./dates');
const {
  round2,
  DEFAULT_INTEREST_RATE,
  DEFAULT_PAYMENT_FREQUENCY,
  DEFAULT_PENALTY_PER_DAY,
  DEFAULT_TERM_WEEKS,
} = require('./loan-engine');
const { AppError } = require('./errors');

const DEFAULT_WORKBOOK_FILE = path.join(__dirname, '..', 'data', 'ECL-Database.xlsx');
const MAX_PRINCIPAL = 1_000_000_000;
const BACKUP_LIMIT = 20;
const EMPTY_NOTE_MARK = '—';

function pad2(n) {
  return String(n).padStart(2, '0');
}

/* ------------------------------------------------------------------ */
/* Cell value helpers                                                  */
/* ------------------------------------------------------------------ */

function valueToText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  if (typeof value === 'object') {
    if (Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text ?? '').join('');
    }
    if (value.result !== undefined && value.result !== null) return valueToText(value.result);
    if (typeof value.text === 'string') return value.text;
    if (value.text && typeof value.text === 'object') return valueToText(value.text);
  }
  return '';
}

function cellText(ws, row, col) {
  return valueToText(ws.getCell(row, col).value);
}

function valueToNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (value instanceof Date) return NaN;
  const text = valueToText(value).trim();
  if (!text) return NaN;
  const cleaned = text.replace(/[₱,\s%]/g, '');
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(cleaned)) return NaN;
  return Number(cleaned);
}

function utcIsoDate(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  const iso = `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
  return isValidDateString(iso) ? iso : null;
}

function valueToIsoDate(value) {
  if (value instanceof Date) return utcIsoDate(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    // Raw Excel serial date (days since 1899-12-30) as a fallback.
    const date = new Date(Math.round((value - 25569) * 86400000));
    return utcIsoDate(date);
  }
  const text = valueToText(value).trim();
  if (!text) return null;
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (isoMatch) {
    const iso = `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
    return isValidDateString(iso) ? iso : null;
  }
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return null;
  const iso = `${parsed.getFullYear()}-${pad2(parsed.getMonth() + 1)}-${pad2(parsed.getDate())}`;
  return isValidDateString(iso) ? iso : null;
}

function valueToIsoTimestamp(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === 'string' && value.trim()) {
    const parsed = new Date(value.trim());
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = new Date(Math.round((value - 25569) * 86400000));
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  return new Date().toISOString();
}

function normalizeHeader(text) {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

function parsePrefixedId(text, prefix) {
  const match = new RegExp(`^${prefix}-(\\d+)$`, 'i').exec(String(text || '').trim());
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isInteger(id) && id >= 1 ? id : null;
}

function parseLoanIdValue(text) {
  const trimmed = String(text || '').trim();
  const prefixed = parsePrefixedId(trimmed, 'LN');
  if (prefixed !== null) return prefixed;
  if (/^\d+$/.test(trimmed)) {
    const id = Number(trimmed);
    return Number.isInteger(id) && id >= 1 ? id : null;
  }
  return null;
}

function cleanNotes(value) {
  const text = valueToText(value).replace(/\s+/g, ' ').trim();
  return text === EMPTY_NOTE_MARK ? '' : text;
}

/* ------------------------------------------------------------------ */
/* Reading the master workbook                                         */
/* ------------------------------------------------------------------ */

function findTable(ws, sheetLabel, idHeader, requiredHeaders) {
  let headerRow = -1;
  const scanUntil = Math.min(ws.rowCount || 0, 40);
  for (let row = 1; row <= scanUntil; row += 1) {
    if (normalizeHeader(cellText(ws, row, 1)) === normalizeHeader(idHeader)) {
      headerRow = row;
      break;
    }
  }
  if (headerRow === -1) {
    throw new Error(
      `The "${sheetLabel}" sheet in the Excel database is missing its "${idHeader}" header row. Restore a backup or recreate the workbook.`,
    );
  }

  const headers = new Map();
  const lastCol = Math.max(ws.columnCount || 0, 1);
  for (let col = 1; col <= lastCol; col += 1) {
    const key = normalizeHeader(cellText(ws, headerRow, col));
    if (key && !headers.has(key)) headers.set(key, col);
  }

  const cols = {};
  const missing = [];
  for (const [key, header] of Object.entries(requiredHeaders)) {
    const col = headers.get(normalizeHeader(header));
    if (!col) missing.push(header);
    else cols[key] = col;
  }
  if (missing.length) {
    throw new Error(
      `The "${sheetLabel}" sheet in the Excel database is missing required column(s): ${missing.join(', ')}. Restore a backup or recreate the workbook.`,
    );
  }
  return { headerRow, cols };
}

function findHeaderColumn(ws, headerRow, header) {
  const wanted = normalizeHeader(header);
  const lastCol = Math.max(ws.columnCount || 0, 1);
  for (let col = 1; col <= lastCol; col += 1) {
    if (normalizeHeader(cellText(ws, headerRow, col)) === wanted) return col;
  }
  return null;
}

function readLoansFromSheet(ws, warnings) {
  const table = findTable(ws, 'Loans', 'Loan ID', {
    id: 'Loan ID',
    borrower_name: 'Borrower Name',
    loan_date: 'Loan Date',
    due_date: 'Due Date',
    principal: 'Loan Amount',
    interest_rate: 'Rate (%)',
    term_weeks: 'Term (Weeks)',
    penalty_per_day: 'Penalty / Day',
    loan_expense: 'Loan Expense',
    notes: 'Notes',
    created_at: 'Date Recorded',
  });
  // Older workbooks do not have a Payment Frequency column; default to weekly.
  const frequencyCol = findHeaderColumn(ws, table.headerRow, 'Payment Frequency');

  const candidates = [];
  for (let row = table.headerRow + 1; row <= ws.rowCount; row += 1) {
    const rawId = cellText(ws, row, table.cols.id).trim();
    if (/^(totals?|grand total)\b/i.test(rawId)) continue;
    const borrower = cellText(ws, row, table.cols.borrower_name).replace(/\s+/g, ' ').trim();
    // A merged placeholder row ("No loans recorded yet…") repeats its message in
    // every cell of the merge, so the borrower cell equals the ID cell text.
    const isPlaceholder = rawId !== '' && borrower === rawId;
    const principalRaw = valueToNumber(ws.getCell(row, table.cols.principal).value);
    const dateRaw = cellText(ws, row, table.cols.loan_date).trim();
    const looksLikeData = !isPlaceholder && (Boolean(borrower) || Number.isFinite(principalRaw) || (dateRaw !== '' && Boolean(valueToIsoDate(ws.getCell(row, table.cols.loan_date).value))));

    if (!rawId) {
      if (!looksLikeData) continue; // blank row or "No loans recorded yet" placeholder
      candidates.push({ row, id: null, auto: true });
      continue;
    }
    const id = parsePrefixedId(rawId, 'LN');
    if (id === null) {
      if (!looksLikeData) continue; // e.g. the "No loans recorded yet" placeholder row
      warnings.push(`Loans row ${row}: skipped because Loan ID "${rawId}" is not in LN-0001 format.`);
      continue;
    }
    candidates.push({ row, id, auto: false });
  }

  let maxId = 0;
  for (const candidate of candidates) {
    if (candidate.id !== null && candidate.id > maxId) maxId = candidate.id;
  }
  for (const candidate of candidates) {
    if (candidate.id === null) {
      maxId += 1;
      candidate.id = maxId;
    }
  }

  const loans = [];
  const seen = new Set();
  for (const candidate of candidates) {
    const { row, id } = candidate;
    if (seen.has(id)) {
      warnings.push(`Loans row ${row}: skipped because Loan ID LN-${String(id).padStart(4, '0')} is duplicated.`);
      continue;
    }

    const problems = [];
    const borrower = cellText(ws, row, table.cols.borrower_name).replace(/\s+/g, ' ').trim();
    if (!borrower) problems.push('borrower name is missing');
    else if (borrower.length > 120) problems.push('borrower name is longer than 120 characters');

    const loanDate = valueToIsoDate(ws.getCell(row, table.cols.loan_date).value);
    const dueDate = valueToIsoDate(ws.getCell(row, table.cols.due_date).value);
    if (!loanDate) problems.push('loan date is missing or not a valid date');
    if (!dueDate) problems.push('due date is missing or not a valid date');
    if (loanDate && dueDate && dueDate < loanDate) problems.push('due date is earlier than the loan date');

    const principal = round2(valueToNumber(ws.getCell(row, table.cols.principal).value));
    if (!Number.isFinite(principal) || principal <= 0) problems.push('loan amount must be greater than zero');
    else if (principal > MAX_PRINCIPAL) problems.push('loan amount is too large');

    if (problems.length) {
      warnings.push(`Loans row ${row}: skipped (${problems.join('; ')}).`);
      continue;
    }

    let interestRate = valueToNumber(ws.getCell(row, table.cols.interest_rate).value);
    if (!Number.isFinite(interestRate)) {
      if (cellText(ws, row, table.cols.interest_rate).trim() !== '') {
        warnings.push(`Loans row ${row}: interest rate was not a number, so the default ${DEFAULT_INTEREST_RATE}% was used.`);
      }
      interestRate = DEFAULT_INTEREST_RATE;
    } else if (interestRate < 0 || interestRate > 100) {
      const clamped = Math.min(100, Math.max(0, interestRate));
      warnings.push(`Loans row ${row}: interest rate ${interestRate} was outside 0–100% and was adjusted to ${clamped}%.`);
      interestRate = clamped;
    }
    interestRate = Math.round(interestRate * 100) / 100;

    let termWeeks = valueToNumber(ws.getCell(row, table.cols.term_weeks).value);
    if (!Number.isFinite(termWeeks) || !Number.isInteger(termWeeks) || termWeeks < 1 || termWeeks > 520) {
      if (cellText(ws, row, table.cols.term_weeks).trim() !== '') {
        warnings.push(`Loans row ${row}: term was not a whole number of weeks (1–520), so the default ${DEFAULT_TERM_WEEKS} weeks was used.`);
      }
      termWeeks = DEFAULT_TERM_WEEKS;
    }

    let paymentFrequency = DEFAULT_PAYMENT_FREQUENCY;
    if (frequencyCol) {
      const rawFrequency = cellText(ws, row, frequencyCol).trim();
      const normalizedFrequency = rawFrequency.toLowerCase();
      if (normalizedFrequency === 'weekly' || normalizedFrequency === 'monthly') {
        paymentFrequency = normalizedFrequency;
      } else if (normalizedFrequency !== '') {
        warnings.push(`Loans row ${row}: payment frequency "${rawFrequency}" was not weekly or monthly, so the default ${DEFAULT_PAYMENT_FREQUENCY} was used.`);
      }
    }

    let penaltyPerDay = valueToNumber(ws.getCell(row, table.cols.penalty_per_day).value);
    if (!Number.isFinite(penaltyPerDay) || penaltyPerDay < 0) {
      if (cellText(ws, row, table.cols.penalty_per_day).trim() !== '') {
        warnings.push(`Loans row ${row}: penalty per day was invalid, so the default ${DEFAULT_PENALTY_PER_DAY} was used.`);
      }
      penaltyPerDay = DEFAULT_PENALTY_PER_DAY;
    }
    penaltyPerDay = round2(penaltyPerDay);

    let loanExpense = valueToNumber(ws.getCell(row, table.cols.loan_expense).value);
    if (!Number.isFinite(loanExpense) || loanExpense < 0) loanExpense = 0;
    loanExpense = round2(loanExpense);

    const notes = cleanNotes(ws.getCell(row, table.cols.notes).value).slice(0, 2000);
    const createdAt = valueToIsoTimestamp(ws.getCell(row, table.cols.created_at).value);

    seen.add(id);
    loans.push({
      id,
      borrower_name: borrower,
      loan_date: loanDate,
      due_date: dueDate,
      principal,
      interest_rate: interestRate,
      term_weeks: termWeeks,
      payment_frequency: paymentFrequency,
      penalty_per_day: penaltyPerDay,
      loan_expense: loanExpense,
      notes,
      created_at: createdAt,
    });
    if (candidate.auto) {
      warnings.push(`Loans row ${row}: had no Loan ID, so LN-${String(id).padStart(4, '0')} was assigned.`);
    }
  }

  return loans;
}

function readPaymentsFromSheet(ws, loanById, warnings) {
  const table = findTable(ws, 'Payments', 'Payment ID', {
    id: 'Payment ID',
    payment_date: 'Payment Date',
    loan_ref: 'Loan ID',
    amount: 'Amount Paid',
    note: 'Payment Notes',
    created_at: 'Date Recorded',
  });

  const candidates = [];
  for (let row = table.headerRow + 1; row <= ws.rowCount; row += 1) {
    const rawId = cellText(ws, row, table.cols.id).trim();
    if (/^(totals?|grand total)\b/i.test(rawId)) continue;
    const dateValue = ws.getCell(row, table.cols.payment_date).value;
    const amountRaw = valueToNumber(ws.getCell(row, table.cols.amount).value);
    const loanRefText = cellText(ws, row, table.cols.loan_ref).trim();
    const isPlaceholder = rawId !== '' && loanRefText === rawId;
    const looksLikeData = !isPlaceholder && parseLoanIdValue(loanRefText) !== null && (Number.isFinite(amountRaw) || Boolean(valueToIsoDate(dateValue)));

    if (!rawId) {
      if (!looksLikeData) continue; // blank row or "No payments recorded yet." placeholder
      candidates.push({ row, id: null, auto: true });
      continue;
    }
    const id = parsePrefixedId(rawId, 'PM');
    if (id === null) {
      if (!looksLikeData) continue; // e.g. the "No payments recorded yet." placeholder row
      warnings.push(`Payments row ${row}: skipped because Payment ID "${rawId}" is not in PM-0001 format.`);
      continue;
    }
    candidates.push({ row, id, auto: false });
  }

  let maxId = 0;
  for (const candidate of candidates) {
    if (candidate.id !== null && candidate.id > maxId) maxId = candidate.id;
  }
  for (const candidate of candidates) {
    if (candidate.id === null) {
      maxId += 1;
      candidate.id = maxId;
    }
  }

  const payments = [];
  const seen = new Set();
  for (const candidate of candidates) {
    const { row, id } = candidate;
    if (seen.has(id)) {
      warnings.push(`Payments row ${row}: skipped because Payment ID PM-${String(id).padStart(4, '0')} is duplicated.`);
      continue;
    }
    const problems = [];
    const paymentDate = valueToIsoDate(ws.getCell(row, table.cols.payment_date).value);
    if (!paymentDate) problems.push('payment date is missing or not a valid date');
    const amount = round2(valueToNumber(ws.getCell(row, table.cols.amount).value));
    if (!Number.isFinite(amount) || amount <= 0) problems.push('amount must be greater than zero');
    else if (amount > MAX_PRINCIPAL) problems.push('amount is too large');

    const loanId = parseLoanIdValue(cellText(ws, row, table.cols.loan_ref));
    let loan = null;
    if (loanId === null) problems.push('Loan ID is missing or invalid');
    else {
      loan = loanById.get(loanId);
      if (!loan) problems.push(`loan LN-${String(loanId).padStart(4, '0')} does not exist in the Loans sheet`);
      else if (paymentDate && paymentDate < loan.loan_date) problems.push('payment date is earlier than the loan date');
    }

    if (problems.length) {
      warnings.push(`Payments row ${row}: skipped (${problems.join('; ')}).`);
      continue;
    }

    const note = cleanNotes(ws.getCell(row, table.cols.note).value).slice(0, 500);
    const createdAt = valueToIsoTimestamp(ws.getCell(row, table.cols.created_at).value);

    seen.add(id);
    payments.push({
      id,
      loan_id: loanId,
      payment_date: paymentDate,
      amount,
      note,
      created_at: createdAt,
    });
    if (candidate.auto) {
      warnings.push(`Payments row ${row}: had no Payment ID, so PM-${String(id).padStart(4, '0')} was assigned.`);
    }
  }

  return payments;
}

function readExpensesFromSheet(ws, warnings) {
  const table = findTable(ws, 'Expenses', 'Expense ID', {
    id: 'Expense ID',
    expense_date: 'Expense Date',
    category: 'Category',
    description: 'Description',
    source: 'Source',
    amount: 'Amount',
    created_at: 'Date Recorded',
  });

  const candidates = [];
  for (let row = table.headerRow + 1; row <= ws.rowCount; row += 1) {
    const rawId = cellText(ws, row, table.cols.id).trim();
    if (/^(totals?|grand total)\b/i.test(rawId)) continue;
    if (/^AUTO-/i.test(rawId)) continue; // loan-related expenses come from the Loans sheet
    const source = cellText(ws, row, table.cols.source).trim().toLowerCase();
    const category = cellText(ws, row, table.cols.category).replace(/\s+/g, ' ').trim();
    const description = cellText(ws, row, table.cols.description).replace(/\s+/g, ' ').trim();
    const amountRaw = valueToNumber(ws.getCell(row, table.cols.amount).value);
    const isPlaceholder = rawId !== '' && category === rawId;
    const looksLikeData = !isPlaceholder && (Boolean(category) || Boolean(description) || Number.isFinite(amountRaw));

    if (!rawId) {
      if (!looksLikeData || source === 'loan-related') continue;
      candidates.push({ row, id: null, auto: true });
      continue;
    }
    const id = parsePrefixedId(rawId, 'EX');
    if (id === null) {
      if (!looksLikeData) continue; // e.g. the "No expenses recorded yet." placeholder row
      warnings.push(`Expenses row ${row}: skipped because Expense ID "${rawId}" is not in EX-0001 format.`);
      continue;
    }
    if (source === 'loan-related') continue;
    candidates.push({ row, id, auto: false });
  }

  let maxId = 0;
  for (const candidate of candidates) {
    if (candidate.id !== null && candidate.id > maxId) maxId = candidate.id;
  }
  for (const candidate of candidates) {
    if (candidate.id === null) {
      maxId += 1;
      candidate.id = maxId;
    }
  }

  const expenses = [];
  const seen = new Set();
  for (const candidate of candidates) {
    const { row, id } = candidate;
    if (seen.has(id)) {
      warnings.push(`Expenses row ${row}: skipped because Expense ID EX-${String(id).padStart(4, '0')} is duplicated.`);
      continue;
    }
    const problems = [];
    const expenseDate = valueToIsoDate(ws.getCell(row, table.cols.expense_date).value);
    if (!expenseDate) problems.push('expense date is missing or not a valid date');
    const category = cellText(ws, row, table.cols.category).replace(/\s+/g, ' ').trim();
    if (!category) problems.push('category is missing');
    else if (category.length > 60) problems.push('category is longer than 60 characters');
    const description = cellText(ws, row, table.cols.description).replace(/\s+/g, ' ').trim();
    if (!description) problems.push('description is missing');
    else if (description.length > 300) problems.push('description is longer than 300 characters');
    const amount = round2(valueToNumber(ws.getCell(row, table.cols.amount).value));
    if (!Number.isFinite(amount) || amount <= 0) problems.push('amount must be greater than zero');
    else if (amount > MAX_PRINCIPAL) problems.push('amount is too large');

    if (problems.length) {
      warnings.push(`Expenses row ${row}: skipped (${problems.join('; ')}).`);
      continue;
    }

    const createdAt = valueToIsoTimestamp(ws.getCell(row, table.cols.created_at).value);
    seen.add(id);
    expenses.push({
      id,
      expense_date: expenseDate,
      category,
      description,
      amount,
      created_at: createdAt,
    });
    if (candidate.auto) {
      warnings.push(`Expenses row ${row}: had no Expense ID, so EX-${String(id).padStart(4, '0')} was assigned.`);
    }
  }

  return expenses;
}

/**
 * Parse a master workbook that is already in memory (used by the Vercel Blob
 * storage adapter, where the workbook is downloaded rather than read from disk).
 */
async function parseMasterWorkbookBuffer(buffer, fileName = 'ECL-Database.xlsx') {
  let workbook;
  try {
    workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
  } catch (error) {
    throw new Error(
      `The Excel database "${fileName}" could not be opened${error?.message ? ` (${error.message})` : ''}. Close it in Excel, or restore a copy from the data\\backups folder, then start ECL again.`,
    );
  }

  const coreSheets = {
    Loans: workbook.getWorksheet('Loans'),
    Payments: workbook.getWorksheet('Payments'),
    Expenses: workbook.getWorksheet('Expenses'),
  };
  const missingSheets = Object.entries(coreSheets)
    .filter(([, ws]) => !ws)
    .map(([name]) => name);
  if (missingSheets.length) {
    throw new Error(
      `The Excel file "${fileName}" is not an ECL database workbook because it has no ${missingSheets.join(', ')} sheet(s). Move it aside or restore a backup, then start ECL again.`,
    );
  }

  const warnings = [];
  let loans;
  let payments;
  let expenses;
  try {
    loans = readLoansFromSheet(coreSheets.Loans, warnings);
    const loanById = new Map(loans.map((loan) => [loan.id, loan]));
    payments = readPaymentsFromSheet(coreSheets.Payments, loanById, warnings);
    expenses = readExpensesFromSheet(coreSheets.Expenses, warnings);
  } catch (error) {
    throw new Error(
      `The Excel database "${fileName}" could not be read: ${error.message}`,
    );
  }

  return { loans, payments, expenses, warnings };
}

async function readMasterWorkbook(filePath) {
  const fileName = path.basename(filePath);
  let buffer;
  try {
    buffer = await fs.promises.readFile(filePath);
  } catch (error) {
    throw new Error(
      `The Excel database "${fileName}" could not be opened${error?.message ? ` (${error.message})` : ''}. Close it in Excel, or restore a copy from the data\\backups folder, then start ECL again.`,
    );
  }
  return parseMasterWorkbookBuffer(buffer, fileName);
}

/* ------------------------------------------------------------------ */
/* Writing the master workbook                                         */
/* ------------------------------------------------------------------ */

function timestampSlug(date = new Date()) {
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}${String(date.getMilliseconds()).padStart(3, '0')}`;
}

function createBackup(filePath, keep = BACKUP_LIMIT) {
  const dir = path.join(path.dirname(filePath), 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const base = path.basename(filePath, path.extname(filePath));
  const target = path.join(dir, `${base}-${timestampSlug()}.xlsx`);
  fs.copyFileSync(filePath, target);

  const prefix = `${base}-`;
  const backups = fs
    .readdirSync(dir)
    .filter((name) => name.startsWith(prefix) && name.toLowerCase().endsWith('.xlsx'))
    .sort();
  while (backups.length > keep) {
    const oldest = backups.shift();
    try {
      fs.unlinkSync(path.join(dir, oldest));
    } catch {
      /* keep pruning even if one old backup cannot be removed */
    }
  }
}

function mapWriteError(error, filePath) {
  if (error instanceof AppError) return error;
  const fileName = path.basename(filePath);
  const code = error?.code;
  if (['EPERM', 'EACCES', 'EBUSY', 'ETXTBSY', 'EROFS'].includes(code)) {
    return new AppError(
      `The Excel database "${fileName}" is open in another program or is read-only. Close it in Excel and try again — this change was not saved.`,
      409,
    );
  }
  return new AppError(
    `Could not save the Excel database "${fileName}"${error?.message ? ` (${error.message})` : ''}. Your change was not saved.`,
    500,
  );
}

/**
 * Rebuild the full workbook for `bundle` and atomically replace the master
 * Excel database at `filePath`. The previous version is copied to
 * `<data folder>/backups` first (latest 20 kept).
 */
async function writeMasterWorkbook(filePath, bundle, options = {}) {
  const { backup = true, keepBackups = BACKUP_LIMIT } = options;
  const dir = path.dirname(filePath);
  const base = path.basename(filePath, path.extname(filePath));

  let buffer;
  try {
    buffer = await buildExcelBuffer(bundle);
  } catch (error) {
    throw new AppError(
      `Could not build the Excel workbook${error?.message ? ` (${error.message})` : ''}. Your change was not saved.`,
      500,
    );
  }

  const tmpPath = path.join(dir, `.${base}-${process.pid}-${Date.now()}.tmp`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmpPath, buffer);
    if (backup && fs.existsSync(filePath)) {
      try {
        createBackup(filePath, keepBackups);
      } catch {
        /* backups are a safety net; never block the actual save on them */
      }
    }
    fs.renameSync(tmpPath, filePath);
  } catch (error) {
    throw mapWriteError(error, filePath);
  } finally {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      /* ignore temp cleanup errors */
    }
  }
  return { bytes: buffer.length, saved_at: new Date().toISOString() };
}

module.exports = {
  DEFAULT_WORKBOOK_FILE,
  BACKUP_LIMIT,
  readMasterWorkbook,
  parseMasterWorkbookBuffer,
  writeMasterWorkbook,
  // exported for unit tests
  valueToText,
  valueToNumber,
  valueToIsoDate,
  parsePrefixedId,
};
