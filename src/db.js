'use strict';

const { DatabaseSync } = require('node:sqlite');

/**
 * The SQLite database is an in-memory working ledger used for fast queries and
 * ledger math. Durable storage is the Excel workbook (see src/excel-db.js):
 * the workbook is read into this ledger at startup and rewritten after every
 * change, so the Excel file is the database of record.
 */
function openDatabase() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS loans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      borrower_name TEXT NOT NULL,
      loan_date TEXT NOT NULL,
      due_date TEXT NOT NULL,
      principal REAL NOT NULL CHECK (principal > 0),
      interest_rate REAL NOT NULL DEFAULT 15 CHECK (interest_rate >= 0),
      term_weeks INTEGER NOT NULL CHECK (term_weeks >= 1),
      payment_frequency TEXT NOT NULL DEFAULT 'weekly' CHECK (payment_frequency IN ('weekly', 'monthly')),
      penalty_per_day REAL NOT NULL DEFAULT 100 CHECK (penalty_per_day >= 0),
      loan_expense REAL NOT NULL DEFAULT 0 CHECK (loan_expense >= 0),
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      loan_id INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
      payment_date TEXT NOT NULL,
      amount REAL NOT NULL CHECK (amount > 0),
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      expense_date TEXT NOT NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      amount REAL NOT NULL CHECK (amount > 0),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_payments_loan_id ON payments(loan_id);
    CREATE INDEX IF NOT EXISTS idx_payments_date ON payments(payment_date);
    CREATE INDEX IF NOT EXISTS idx_loans_dates ON loans(loan_date, due_date);
    CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(expense_date);
  `);

  db.exec('PRAGMA user_version = 3;');
  return db;
}

module.exports = { openDatabase };
