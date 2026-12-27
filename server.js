'use strict';

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { openDatabase } = require('./src/db');
const { createStore } = require('./src/store');
const { buildExcelBuffer } = require('./src/excel');
const {
  DEFAULT_WORKBOOK_FILE,
  readMasterWorkbook,
  writeMasterWorkbook,
} = require('./src/excel-db');
const { AppError } = require('./src/errors');
const { todayISO, currentMonth } = require('./src/dates');
const { DEFAULT_INTEREST_RATE, DEFAULT_PENALTY_PER_DAY } = require('./src/loan-engine');

const EXPENSE_CATEGORIES = [
  'Rent',
  'Utilities',
  'Supplies',
  'Transportation',
  'Processing Fees',
  'Repairs & Maintenance',
  'Salaries',
  'Marketing',
  'Other',
];

/**
 * Where the Excel database lives. Precedence:
 *   options.dataFile (pass null to disable Excel persistence, e.g. tests)
 *   ECL_DATA_FILE environment variable
 *   data/ECL-Database.xlsx next to the app
 */
function resolveDataFile(options) {
  if (options.dataFile !== undefined) {
    return options.dataFile ? path.resolve(options.dataFile) : null;
  }
  if (process.env.ECL_DATA_FILE) return path.resolve(process.env.ECL_DATA_FILE);
  return DEFAULT_WORKBOOK_FILE;
}

async function createApp(options = {}) {
  const ownsDb = !options.db;
  const db = options.db ?? openDatabase();
  const store = options.store ?? createStore(db);
  const dataFile = resolveDataFile(options);
  const persistenceEnabled = Boolean(dataFile);

  // The Excel workbook is the database: load it at startup, or create an
  // empty workbook on first run so the data file exists from the beginning.
  if (persistenceEnabled) {
    try {
      fs.mkdirSync(path.dirname(dataFile), { recursive: true });
      if (fs.existsSync(dataFile)) {
        const loaded = await readMasterWorkbook(dataFile);
        if (typeof store.importData === 'function') store.importData(loaded);
        if (loaded.warnings.length) {
          console.warn(
            `  Read ${path.basename(dataFile)}: ${loaded.loans.length} loan(s), ${loaded.payments.length} payment(s), ${loaded.expenses.length} expense(s). ${loaded.warnings.length} row(s) needed attention:`,
          );
          for (const warning of loaded.warnings.slice(0, 25)) console.warn(`   - ${warning}`);
          if (loaded.warnings.length > 25) console.warn(`   - …and ${loaded.warnings.length - 25} more.`);
        }
      } else {
        await writeMasterWorkbook(dataFile, store.getExportBundle(currentMonth()), { backup: false });
      }
    } catch (error) {
      if (ownsDb) {
        try {
          db.close();
        } catch {
          /* ignore close errors during failed startup */
        }
      }
      throw error;
    }
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  /* ------------------------------------------------------------------
     Writes: run one at a time inside a SQLite transaction; rebuild and
     atomically save the Excel database before committing. If the workbook
     cannot be saved (for example it is open and locked in Excel), the
     ledger change is rolled back so memory and Excel never disagree.
     ------------------------------------------------------------------ */
  let writeQueue = Promise.resolve();

  function runExclusive(task) {
    const result = writeQueue.then(task, task);
    writeQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  function mutate(fn) {
    return runExclusive(async () => {
      if (!persistenceEnabled) return fn();
      db.exec('BEGIN IMMEDIATE');
      try {
        const value = fn();
        const bundle = store.getExportBundle(currentMonth());
        await writeMasterWorkbook(dataFile, bundle);
        db.exec('COMMIT');
        return value;
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          /* transaction may already be closed */
        }
        throw error;
      }
    });
  }

  const api = express.Router();

  api.get('/meta', (req, res) => {
    const today = todayISO();
    res.json({
      app_name: 'ECL — Emergency Loan System',
      today,
      current_month: currentMonth(today),
      default_interest_rate: DEFAULT_INTEREST_RATE,
      penalty_per_day: DEFAULT_PENALTY_PER_DAY,
      expense_categories: EXPENSE_CATEGORIES,
      storage: {
        mode: persistenceEnabled ? 'excel' : 'memory',
        workbook_file: persistenceEnabled ? path.basename(dataFile) : null,
      },
    });
  });

  api.get('/months', (req, res) => {
    res.json(store.listMonths());
  });

  api.get('/dashboard', (req, res) => {
    res.json(store.getDashboardData());
  });

  api.get('/loans', (req, res) => {
    res.json(store.listLoans(req.query));
  });

  api.post('/loans', async (req, res) => {
    res.status(201).json(await mutate(() => store.createLoan(req.body)));
  });

  api.get('/loans/:id', (req, res) => {
    res.json(store.getLoan(req.params.id, { asOf: req.query.asOf }));
  });

  api.put('/loans/:id', async (req, res) => {
    res.json(await mutate(() => store.updateLoan(req.params.id, req.body)));
  });

  api.delete('/loans/:id', async (req, res) => {
    res.json(await mutate(() => store.deleteLoan(req.params.id)));
  });

  api.get('/loans/:id/preview', (req, res) => {
    res.json(store.previewPayment(req.params.id, req.query.date, req.query.excludePaymentId));
  });

  api.post('/loans/:id/payments', async (req, res) => {
    res.status(201).json(await mutate(() => store.createPayment(req.params.id, req.body)));
  });

  api.get('/payments', (req, res) => {
    res.json(store.listPayments(req.query));
  });

  api.put('/payments/:id', async (req, res) => {
    res.json(await mutate(() => store.updatePayment(req.params.id, req.body)));
  });

  api.delete('/payments/:id', async (req, res) => {
    res.json(await mutate(() => store.deletePayment(req.params.id)));
  });

  api.get('/expenses', (req, res) => {
    res.json(store.listExpenses(req.query));
  });

  api.post('/expenses', async (req, res) => {
    res.status(201).json(await mutate(() => store.createExpense(req.body)));
  });

  api.put('/expenses/:id', async (req, res) => {
    res.json(await mutate(() => store.updateExpense(req.params.id, req.body)));
  });

  api.delete('/expenses/:id', async (req, res) => {
    res.json(await mutate(() => store.deleteExpense(req.params.id)));
  });

  api.get('/reports/monthly', (req, res) => {
    res.json(store.getMonthlyReport(req.query.month));
  });

  api.get('/export', async (req, res) => {
    const bundle = store.getExportBundle(req.query.month);
    const buffer = await buildExcelBuffer(bundle);
    const filename = `ECL-Loan-Report-${bundle.month}.xlsx`;
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', buffer.length);
    res.setHeader('Cache-Control', 'no-store');
    res.end(buffer);
  });

  api.use((req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use('/api', api);

  const publicDir = path.join(__dirname, 'public');
  app.use(
    express.static(publicDir, {
      setHeaders(res) {
        res.setHeader('Cache-Control', 'no-cache');
      },
    }),
  );

  app.use((req, res, next) => {
    if (req.method === 'GET' && !req.path.startsWith('/api')) {
      res.sendFile(path.join(publicDir, 'index.html'));
      return;
    }
    next();
  });

  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof AppError) {
      res.status(error.status).json({ error: error.message, errors: error.errors ?? {} });
      return;
    }
    if (error?.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON request body.', errors: {} });
      return;
    }
    console.error(error);
    res.status(500).json({
      error: 'An unexpected error occurred while processing the request.',
      errors: {},
    });
  });

  return { app, db, store, dataFile, persistenceEnabled };
}

async function startServer() {
  const PORT = Number(process.env.PORT) || 3000;
  // Local runs stay on loopback. Production hosts (Docker, Render, Railway,
  // Fly.io, …) must accept connections from the platform's proxy.
  const HOST =
    process.env.HOST || (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');

  let started;
  try {
    started = await createApp();
  } catch (error) {
    console.error('');
    console.error('  ECL could not start.');
    console.error(`  ${error?.message || error}`);
    console.error('');
    process.exit(1);
  }

  const { app, db, dataFile, persistenceEnabled } = started;
  const server = app.listen(PORT, HOST, () => {
    console.log('');
    console.log('  ECL — Emergency Loan System');
    console.log(`  Running at http://localhost:${PORT}`);
    if (persistenceEnabled) {
      console.log(`  Excel database: ${dataFile}`);
      console.log('  Every loan, payment, and expense is saved straight into this workbook.');
    }
    console.log('  Press Ctrl+C to stop.');
    console.log('');
  });

  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} is already in use. Close the other ECL window or set a different PORT.`);
    } else {
      console.error(error);
    }
    process.exit(1);
  });

  const shutdown = () => {
    server.close(() => {
      try {
        db.close();
      } catch {
        // ignore close errors during shutdown
      }
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module) {
  startServer();
}

module.exports = { createApp };
