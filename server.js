'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { createAuthController } = require('./src/auth');
const { openDatabase } = require('./src/db');
const { createStore } = require('./src/store');
const { buildExcelBuffer } = require('./src/excel');
const {
  DEFAULT_WORKBOOK_FILE,
  readMasterWorkbook,
  writeMasterWorkbook,
} = require('./src/excel-db');
const {
  DEFAULT_BLOB_PATHNAME,
  BlobPreconditionError,
  createBlobDatabase,
} = require('./src/blob-db');
const { AppError } = require('./src/errors');
const { todayISO, currentMonth } = require('./src/dates');
const {
  DEFAULT_INTEREST_RATE,
  DEFAULT_PAYMENT_FREQUENCY,
  DEFAULT_PENALTY_PER_DAY,
  PAYMENT_FREQUENCIES,
} = require('./src/loan-engine');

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

/** How many times a Blob write is retried after another instance wins the ETag race. */
const BLOB_WRITE_ATTEMPTS = 5;
const SESSION_SECRET_FILE = '.ecl-session-secret';
const SESSION_SECRET_PATTERN = /^[0-9a-f]{64,256}$/i;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function validSessionSecret(value) {
  const text = String(value ?? '').trim();
  return SESSION_SECRET_PATTERN.test(text) ? text.toLowerCase() : null;
}

/**
 * Sessions are signed with a server-side secret. Locally it lives next to the
 * workbook in an untracked file so sessions survive restarts; on Vercel Blob
 * it is stored as a small private blob (see blobDb.getOrCreateSessionSecret).
 * ECL_SESSION_SECRET overrides the generated secret when set.
 */
function loadOrCreateFileSessionSecret(secretPath) {
  const fileName = path.basename(secretPath);
  try {
    if (fs.existsSync(secretPath)) {
      const existing = validSessionSecret(fs.readFileSync(secretPath, 'utf8'));
      if (!existing) {
        throw new AppError(
          `The session secret file "${fileName}" is invalid. Delete it and start ECL again to generate a new one.`,
          500,
        );
      }
      return existing;
    }
    fs.mkdirSync(path.dirname(secretPath), { recursive: true });
    const generated = crypto.randomBytes(48).toString('hex');
    try {
      fs.writeFileSync(secretPath, generated, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      return generated;
    } catch (error) {
      if (error?.code === 'EEXIST') {
        const raced = validSessionSecret(fs.readFileSync(secretPath, 'utf8'));
        if (raced) return raced;
      }
      throw error;
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(
      `Could not read or create the session secret file "${fileName}"${error?.message ? ` (${error.message})` : ''}. Check write access to the data folder and try again.`,
      500,
    );
  }
}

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

/**
 * Pick the storage backend for the Excel database:
 *   'file'   - local / Docker / Render: data/ECL-Database.xlsx (default off Vercel)
 *   'blob'   - Vercel Blob: used automatically when running on Vercel (VERCEL=1)
 *   'memory' - no persistence (tests only)
 *
 * `options.storage` or ECL_STORAGE=file|blob|memory overrides auto-detection.
 * `options.dataFile: null` keeps the in-memory test mode unless storage is explicit.
 */
function resolveStorage(options) {
  const requested = options.storage ?? process.env.ECL_STORAGE;
  let kind;
  if (requested !== undefined && requested !== null && String(requested).trim() !== '') {
    const value = String(requested).trim().toLowerCase();
    if (value === 'file' || value === 'local') kind = 'file';
    else if (value === 'blob' || value === 'vercel-blob') kind = 'blob';
    else if (value === 'memory') kind = 'memory';
    else {
      throw new AppError(
        `Unknown storage mode "${requested}". Use "file", "blob", or "memory" (ECL_STORAGE).`,
        500,
      );
    }
  } else if (options.dataFile === null) {
    kind = 'memory';
  } else if (options.dataFile) {
    kind = 'file';
  } else if (process.env.VERCEL) {
    kind = 'blob';
  } else {
    kind = 'file';
  }

  if (kind === 'memory') return { kind: 'memory', dataFile: null };
  if (kind === 'file') {
    const dataFile = options.dataFile === null ? resolveDataFile({}) : resolveDataFile(options);
    return { kind: 'file', dataFile };
  }
  return {
    kind: 'blob',
    dataFile: null,
    blob: {
      sdk: options.blob,
      pathname: options.blobPathname ?? process.env.ECL_BLOB_PATHNAME ?? DEFAULT_BLOB_PATHNAME,
      access: options.blobAccess ?? process.env.ECL_BLOB_ACCESS ?? 'private',
      keepBackups: options.keepBlobBackups,
      logger: options.logger,
      now: options.now,
    },
  };
}

function logWorkbookWarnings(source, loaded) {
  if (!loaded || !loaded.warnings || !loaded.warnings.length) return;
  console.warn(
    `  Read ${source}: ${loaded.loans.length} loan(s), ${loaded.payments.length} payment(s), ${loaded.expenses.length} expense(s). ${loaded.warnings.length} row(s) needed attention:`,
  );
  for (const warning of loaded.warnings.slice(0, 25)) console.warn(`   - ${warning}`);
  if (loaded.warnings.length > 25) console.warn(`   - …and ${loaded.warnings.length - 25} more.`);
}

async function createApp(options = {}) {
  const ownsDb = !options.db;
  const db = options.db ?? openDatabase();
  const store = options.store ?? createStore(db);
  const selection = resolveStorage(options);
  const storageKind = selection.kind;
  const dataFile = selection.dataFile;
  const persistenceEnabled = storageKind !== 'memory';
  let blobDb = null;
  let sessionSecret = null;

  // The Excel workbook is the database: load it at startup, or create an
  // empty workbook on first run so the data file exists from the beginning.
  // On Vercel the workbook lives in a Vercel Blob store instead of on disk.
  try {
    if (storageKind === 'file') {
      fs.mkdirSync(path.dirname(dataFile), { recursive: true });
      if (fs.existsSync(dataFile)) {
        const loaded = await readMasterWorkbook(dataFile);
        if (typeof store.importData === 'function') store.importData(loaded);
        logWorkbookWarnings(path.basename(dataFile), loaded);
      } else {
        await writeMasterWorkbook(dataFile, store.getExportBundle(currentMonth()), { backup: false });
      }
    } else if (storageKind === 'blob') {
      blobDb = createBlobDatabase(selection.blob);
      const loaded = await blobDb.sync(store);
      if (loaded.workbook) logWorkbookWarnings(`${blobDb.pathname} (Vercel Blob)`, loaded.workbook);
    }

    const configuredSecret = String(
      options.auth?.sessionSecret ?? process.env.ECL_SESSION_SECRET ?? '',
    ).trim();
    if (configuredSecret) {
      sessionSecret = configuredSecret;
    } else if (storageKind === 'file') {
      sessionSecret = loadOrCreateFileSessionSecret(
        path.join(path.dirname(dataFile), SESSION_SECRET_FILE),
      );
    } else if (storageKind === 'blob') {
      sessionSecret = await blobDb.getOrCreateSessionSecret();
    } else {
      // Memory mode lasts only for this process, so a per-process secret is fine.
      sessionSecret = crypto.randomBytes(48).toString('hex');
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

  const auth = createAuthController({ ...(options.auth ?? {}), sessionSecret });

  // Keep the memory/file shapes stable for the frontend and existing tests;
  // blob mode adds the backend indicator.
  const storageInfo = {
    mode: persistenceEnabled ? 'excel' : 'memory',
    workbook_file: persistenceEnabled
      ? storageKind === 'blob'
        ? blobDb.fileName
        : path.basename(dataFile)
      : null,
  };
  if (storageKind === 'blob') storageInfo.backend = 'vercel-blob';

  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  // Public, non-sensitive endpoints: load-balancer health check and sign-in.
  app.get('/api/health', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, service: 'ECL' });
  });

  const authApi = express.Router();
  authApi.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  authApi.get('/session', auth.sessionInfo);
  authApi.post('/login', auth.login);
  authApi.post('/logout', auth.logout);
  app.use('/api/auth', authApi);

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

  /**
   * Vercel Blob writes: sync with the remote workbook, apply the mutation,
   * upload with an ETag precondition, and retry from a fresh download if
   * another serverless instance saved first.
   */
  async function mutateBlob(fn) {
    for (let attempt = 1; attempt <= BLOB_WRITE_ATTEMPTS; attempt += 1) {
      try {
        await blobDb.sync(store);
      } catch (error) {
        // The failure happened before the mutation ran, but from the caller's
        // point of view this was a write: say plainly that nothing was saved.
        if (error instanceof AppError && !/not saved/i.test(error.message)) {
          throw new AppError(`${error.message} Your change was not saved.`, error.status, error.errors);
        }
        throw error;
      }
      db.exec('BEGIN IMMEDIATE');
      let saved = false;
      try {
        const value = fn();
        const bundle = store.getExportBundle(currentMonth());
        await blobDb.save(bundle);
        saved = true;
        db.exec('COMMIT');
        return value;
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          /* transaction may already be closed */
        }
        // The remote copy changed but the local commit failed: force a reload.
        if (saved) blobDb.invalidate();
        if (error instanceof BlobPreconditionError) {
          if (attempt < BLOB_WRITE_ATTEMPTS) {
            await delay(30 * attempt + Math.floor(Math.random() * 40));
            continue;
          }
          throw new AppError(
            'The Excel database in Vercel Blob was updated by another request at the same time. Please try again — your change was not saved.',
            409,
          );
        }
        throw error;
      }
    }
    throw new AppError('The Excel database could not be saved because of repeated write conflicts. Please try again.', 409);
  }

  function mutate(fn) {
    return runExclusive(async () => {
      if (storageKind === 'memory') return fn();
      if (storageKind === 'file') {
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
      }
      return mutateBlob(fn);
    });
  }

  /** Before reading in blob mode, pick up changes saved by other instances. */
  async function ensureFresh() {
    if (storageKind !== 'blob') return;
    await runExclusive(() => blobDb.sync(store));
  }

  const api = express.Router();
  api.use(auth.requireApiAuth);
  api.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  api.get('/meta', (req, res) => {
    const today = todayISO();
    res.json({
      app_name: 'ECL — Emergency Loan System',
      today,
      current_month: currentMonth(today),
      default_interest_rate: DEFAULT_INTEREST_RATE,
      default_payment_frequency: DEFAULT_PAYMENT_FREQUENCY,
      payment_frequencies: PAYMENT_FREQUENCIES,
      penalty_per_day: DEFAULT_PENALTY_PER_DAY,
      expense_categories: EXPENSE_CATEGORIES,
      storage: storageInfo,
      account: { username: req.auth.username },
    });
  });

  api.get('/months', async (req, res) => {
    await ensureFresh();
    res.json(store.listMonths());
  });

  api.get('/dashboard', async (req, res) => {
    await ensureFresh();
    res.json(store.getDashboardData());
  });

  api.get('/loans', async (req, res) => {
    await ensureFresh();
    res.json(store.listLoans(req.query));
  });

  api.post('/loans', async (req, res) => {
    res.status(201).json(await mutate(() => store.createLoan(req.body)));
  });

  api.get('/loans/:id', async (req, res) => {
    await ensureFresh();
    res.json(store.getLoan(req.params.id, { asOf: req.query.asOf }));
  });

  api.put('/loans/:id', async (req, res) => {
    res.json(await mutate(() => store.updateLoan(req.params.id, req.body)));
  });

  api.delete('/loans/:id', async (req, res) => {
    res.json(await mutate(() => store.deleteLoan(req.params.id)));
  });

  api.get('/loans/:id/preview', async (req, res) => {
    await ensureFresh();
    res.json(store.previewPayment(req.params.id, req.query.date, req.query.excludePaymentId));
  });

  api.post('/loans/:id/payments', async (req, res) => {
    res.status(201).json(await mutate(() => store.createPayment(req.params.id, req.body)));
  });

  api.get('/payments', async (req, res) => {
    await ensureFresh();
    res.json(store.listPayments(req.query));
  });

  api.put('/payments/:id', async (req, res) => {
    res.json(await mutate(() => store.updatePayment(req.params.id, req.body)));
  });

  api.delete('/payments/:id', async (req, res) => {
    res.json(await mutate(() => store.deletePayment(req.params.id)));
  });

  api.get('/expenses', async (req, res) => {
    await ensureFresh();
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

  api.get('/reports/monthly', async (req, res) => {
    await ensureFresh();
    res.json(store.getMonthlyReport(req.query.month));
  });

  api.get('/export', async (req, res) => {
    await ensureFresh();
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
  const indexFile = path.join(publicDir, 'index.html');
  const loginFile = path.join(publicDir, 'login.html');

  // Sign-in page: public, and skipped when a valid session already exists.
  app.get('/login', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (auth.getSession(req)) {
      res.redirect(302, '/');
      return;
    }
    res.sendFile(loginFile);
  });
  app.get('/login.html', (req, res) => {
    res.redirect(302, '/login');
  });

  // Everything else in the UI (HTML shell, CSS, JS) requires a signed-in admin.
  app.get(['/', '/index.html'], auth.requirePageAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(indexFile);
  });
  app.use(
    auth.requirePageAuth,
    express.static(publicDir, {
      index: false,
      redirect: false,
      setHeaders(res) {
        res.setHeader('Cache-Control', 'no-cache');
      },
    }),
  );
  app.use((req, res, next) => {
    if (req.method === 'GET' && !req.path.startsWith('/api')) {
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(indexFile);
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

  return { app, db, store, auth, dataFile, persistenceEnabled, storageKind, blobDb, storageInfo };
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

  const { app, db, dataFile, persistenceEnabled, storageKind, blobDb } = started;
  const server = app.listen(PORT, HOST, () => {
    console.log('');
    console.log('  ECL — Emergency Loan System');
    console.log(`  Running at http://localhost:${PORT}`);
    console.log('  Administrator sign-in required at /login.');
    if (persistenceEnabled) {
      if (storageKind === 'blob') {
        console.log(`  Excel database: Vercel Blob (${blobDb.access} store, ${blobDb.pathname})`);
      } else {
        console.log(`  Excel database: ${dataFile}`);
      }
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

/* -------------------------------------------------------------------- */
/* Serverless entry (Vercel Express preset / any (req, res) host)        */
/* -------------------------------------------------------------------- */

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** True when the request is a browser opening an app page (not an API call). */
function wantsHtmlPage(req) {
  if (String(req?.method || 'GET').toUpperCase() !== 'GET') return false;
  const pathname = String(req?.url || '/').split('?')[0];
  if (pathname === '/api' || pathname.startsWith('/api/')) return false;
  const accept = String(req?.headers?.accept || '');
  return accept.includes('text/html');
}

/**
 * If startup failed before Express existed (e.g. Vercel Blob is not connected),
 * show a readable setup page in Chrome instead of raw JSON. API clients still
 * receive the JSON error from sendBootstrapError.
 */
function sendSetupPage(res, error) {
  let html;
  try {
    html = fs.readFileSync(path.join(__dirname, 'public', 'setup.html'), 'utf8');
  } catch {
    return false;
  }
  const message =
    error instanceof AppError
      ? error.message
      : `ECL could not start: ${error?.message || error}`;
  res.statusCode = error instanceof AppError ? error.status : 500;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(html.replace('{{ERROR}}', escapeHtml(message)));
  return true;
}

function sendBootstrapError(req, res, error) {
  const status = error instanceof AppError ? error.status : 500;
  const message =
    error instanceof AppError
      ? error.message
      : `ECL could not start: ${error?.message || error}`;
  console.error('  ECL startup error:', error);
  if (res.headersSent) {
    try {
      res.end();
    } catch {
      /* response already finished */
    }
    return;
  }
  if (wantsHtmlPage(req) && sendSetupPage(res, error)) return;
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify({ error: message, errors: {} }));
}

/**
 * Vercel detects Express from `server.js` and invokes the module's export as
 * the request handler. Storage initialization is async (SQLite + workbook
 * download from Vercel Blob), so the exported function is a small callable
 * wrapper that creates the real Express app on the first request of each
 * instance and then delegates every request to it.
 */
function createServerlessHandler() {
  let appPromise = null;

  function getApp() {
    if (!appPromise) {
      appPromise = createApp().then(
        (started) => started.app,
        (error) => {
          appPromise = null; // allow a later request to retry (e.g. transient Blob outage)
          throw error;
        },
      );
    }
    return appPromise;
  }

  return function eclRequestHandler(req, res) {
    getApp().then(
      (app) => {
        try {
          app(req, res);
        } catch (error) {
          sendBootstrapError(req, res, error);
        }
      },
      (error) => sendBootstrapError(req, res, error),
    );
  };
}

if (require.main === module) {
  startServer();
}

// `createApp` stays available to tests and tools; Vercel receives the
// callable request handler as the module export (like `module.exports = app`).
module.exports = Object.assign(createServerlessHandler(), { createApp });
