'use strict';

const MS_PER_DAY = 86400000;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;

function pad2(n) {
  return String(n).padStart(2, '0');
}

function isValidDateString(value) {
  if (typeof value !== 'string') return false;
  const match = DATE_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function isValidMonthString(value) {
  return typeof value === 'string' && MONTH_PATTERN.test(value);
}

function parseDateUtc(value) {
  if (!isValidDateString(value)) {
    throw new Error(`Invalid date: ${value}`);
  }
  const [year, month, day] = value.split('-').map(Number);
  return Date.UTC(year, month - 1, day);
}

function formatUtcDate(ms) {
  const date = new Date(ms);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

function todayISO(now = new Date()) {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

function currentMonth(today = todayISO()) {
  return today.slice(0, 7);
}

function addDays(isoDate, days) {
  return formatUtcDate(parseDateUtc(isoDate) + days * MS_PER_DAY);
}

function diffDays(laterIso, earlierIso) {
  return Math.round((parseDateUtc(laterIso) - parseDateUtc(earlierIso)) / MS_PER_DAY);
}

function monthStart(month) {
  return `${month}-01`;
}

function daysInMonth(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  return new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
}

function monthEnd(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  return `${year}-${pad2(monthNumber)}-${pad2(new Date(Date.UTC(year, monthNumber, 0)).getUTCDate())}`;
}

function addMonths(month, delta) {
  const [year, monthNumber] = month.split('-').map(Number);
  const next = new Date(Date.UTC(year, monthNumber - 1 + delta, 1));
  return `${next.getUTCFullYear()}-${pad2(next.getUTCMonth() + 1)}`;
}

/**
 * Add calendar months to a YYYY-MM-DD date, clamping the day to the end of the
 * target month (Jan 31 + 1 month = Feb 28/29).
 */
function addMonthsIso(isoDate, delta) {
  const [year, month, day] = isoDate.split('-').map(Number);
  const target = new Date(Date.UTC(year, month - 1 + delta, 1));
  const targetYear = target.getUTCFullYear();
  const targetMonth = target.getUTCMonth();
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  return `${targetYear}-${pad2(targetMonth + 1)}-${pad2(Math.min(day, lastDay))}`;
}

function monthLabel(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  return new Intl.DateTimeFormat('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, monthNumber - 1, 1)));
}

function shortMonthLabel(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, monthNumber - 1, 1)));
}

function formatDateLong(isoDate) {
  const [year, month, day] = isoDate.split('-').map(Number);
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

function lastNMonths(today, count = 6) {
  const months = [];
  const base = currentMonth(today);
  for (let i = count - 1; i >= 0; i -= 1) {
    months.push(addMonths(base, -i));
  }
  return months;
}

function timestampNow(now = new Date()) {
  return now.toISOString();
}

module.exports = {
  MS_PER_DAY,
  isValidDateString,
  isValidMonthString,
  parseDateUtc,
  formatUtcDate,
  todayISO,
  currentMonth,
  addDays,
  diffDays,
  monthStart,
  monthEnd,
  daysInMonth,
  addMonths,
  addMonthsIso,
  monthLabel,
  shortMonthLabel,
  formatDateLong,
  lastNMonths,
  timestampNow,
};
