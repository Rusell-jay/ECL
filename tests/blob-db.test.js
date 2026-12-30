'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const ExcelJS = require('exceljs');
const { bootApp, addDays, extractAuthCookie } = require('./helpers');
const { createFakeBlobStore } = require('./blob-fake');
const { parseMasterWorkbookBuffer } = require('../src/excel-db');
const { createBlobDatabase } = require('../src/blob-db');
const { AppError } = require('../src/errors');

const MASTER = 'ECL-Database.xlsx';

async function bootBlob(fake, options = {}) {
  return bootApp({
    storage: 'blob',
    blob: fake.sdk,
    blobPathname: MASTER,
    blobAccess: 'private',
    logger: { warn() {} },
    ...options,
  });
}

function loanPayload(today, borrower, extra = {}) {
  const loanDate = addDays(today, -10);
  return {
    borrower_name: borrower,
    loan_date: loanDate,
    due_date: addDays(loanDate, 28),
    principal: 1000,
    term_weeks: 4,
    ...extra,
  };
}

function expensePayload(today, description, amount = 100) {
  return { expense_date: addDays(today, -1), category: 'Supplies', description, amount };
}

function backupNames(fake) {
  return [...fake.blobs.keys()].filter((name) => name.startsWith('backups/ECL-Database-')).sort();
}

function saveEnv(names) {
  const saved = {};
  for (const name of names) saved[name] = process.env[name];
  return () => {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  };
}

function clearEnv(names) {
  for (const name of names) delete process.env[name];
}

describe('Vercel Blob database', () => {
  test('creates the workbook in Vercel Blob and persists loans, payments, and expenses across instances', async () => {
    const fake = createFakeBlobStore();
    const a = await bootBlob(fake);
    try {
      const meta = await a.api.get('/api/meta');
      assert.equal(meta.status, 200);
      assert.deepEqual(meta.data.storage, {
        mode: 'excel',
        workbook_file: MASTER,
        backend: 'vercel-blob',
      });
      assert.ok(fake.blobs.has(MASTER));
      assert.ok(fake.blobs.has('ECL-Session-Secret.txt'), 'session secret is persisted in Blob');
      assert.equal(fake.blobs.size, 2); // workbook + session secret, no backup for the initial empty workbook

      const today = meta.data.today;
      const created = await a.api.post(
        '/api/loans',
        loanPayload(today, 'Maria Santos', { loan_expense: 50, notes: 'First loan' }),
      );
      assert.equal(created.status, 201);
      const loan = created.data;

      const paid = await a.api.post(`/api/loans/${loan.id}/payments`, {
        payment_date: addDays(today, -3),
        amount: 500,
        note: 'First payment',
      });
      assert.equal(paid.status, 201);

      const expense = await a.api.post(
        '/api/expenses',
        expensePayload(today, 'Shop rent', 300),
      );
      assert.equal(expense.status, 201);

      // One backup per mutation (the initial workbook + the two later versions).
      assert.equal(backupNames(fake).length, 3);
    } finally {
      await a.close();
    }

    // The stored blob is a real workbook, not just a ledger dump.
    const parsed = await parseMasterWorkbookBuffer(fake.blobs.get(MASTER).buffer, MASTER);
    assert.equal(parsed.loans.length, 1);
    assert.equal(parsed.payments.length, 1);
    assert.equal(parsed.expenses.length, 1);
    assert.equal(parsed.loans[0].borrower_name, 'Maria Santos');

    // A brand-new instance (cold start) rebuilds its ledger from the Blob workbook.
    const b = await bootBlob(fake);
    try {
      const loans = await b.api.get('/api/loans');
      assert.equal(loans.status, 200);
      assert.equal(loans.data.counts.all, 1);
      assert.equal(loans.data.loans[0].borrower_name, 'Maria Santos');
      assert.equal(loans.data.loans[0].paid_total, 500);
      assert.equal(loans.data.loans[0].outstanding, 1100);

      const expenses = await b.api.get('/api/expenses?month=all');
      // The manual expense (300) plus the loan's linked loan expense (50).
      assert.equal(expenses.data.expenses.length, 2);
      assert.equal(expenses.data.summary.manual, 300);
      assert.equal(expenses.data.summary.loan_related, 50);
      assert.equal(expenses.data.summary.all_time_total, 350);

      const exported = await b.api.get('/api/export');
      assert.equal(exported.status, 200);
      assert.ok(exported.buffer.length > 5000);
    } finally {
      await b.close();
    }
  });

  test('live instances see each other\'s changes before reading or writing', async () => {
    const fake = createFakeBlobStore();
    const a = await bootBlob(fake);
    const b = await bootBlob(fake);
    try {
      const today = (await a.api.get('/api/meta')).data.today;

      const created = await a.api.post('/api/loans', loanPayload(today, 'Alice'));
      assert.equal(created.status, 201);

      // B had cached the empty workbook; its read must pick up A's loan.
      const seenByB = await b.api.get('/api/loans');
      assert.equal(seenByB.status, 200);
      assert.equal(seenByB.data.counts.all, 1);
      assert.equal(seenByB.data.loans[0].borrower_name, 'Alice');

      // B writes a payment against the loan A created.
      const paid = await b.api.post(`/api/loans/${created.data.id}/payments`, {
        payment_date: addDays(today, -3),
        amount: 200,
      });
      assert.equal(paid.status, 201);

      const seenByA = await a.api.get(`/api/loans/${created.data.id}`);
      assert.equal(seenByA.status, 200);
      assert.equal(seenByA.data.paid_total, 200);
      assert.equal(seenByA.data.outstanding, 1400);

      const expense = await b.api.post('/api/expenses', expensePayload(today, 'Receipt book', 75));
      assert.equal(expense.status, 201);
      const expensesA = await a.api.get('/api/expenses?month=all');
      assert.equal(expensesA.data.expenses.length, 1);
      assert.equal(expensesA.data.summary.total, 75);

      // Both records survive in the workbook for the next cold start.
      const c = await bootBlob(fake);
      try {
        const loans = await c.api.get('/api/loans');
        const payments = await c.api.get('/api/payments?month=all');
        assert.equal(loans.data.loans[0].paid_total, 200);
        assert.equal(payments.data.count, 1);
      } finally {
        await c.close();
      }
    } finally {
      await a.close();
      await b.close();
    }
  });

  test('a stale ETag reloads and retries the mutation instead of losing the other writer\'s change', async () => {
    const fake = createFakeBlobStore();
    const a = await bootBlob(fake);
    const b = await bootBlob(fake);
    try {
      const today = (await a.api.get('/api/meta')).data.today;
      let armed = true;
      let conflicts = 0;

      // Right before B uploads its workbook, let A save its own loan. B's ETag
      // is now stale, so the Blob store rejects B's conditional put once;
      // B must reload A's workbook and retry its mutation on top of it.
      fake.setBeforePut(async (pathname, putOptions) => {
        if (pathname === MASTER && armed && putOptions.ifMatch) {
          armed = false;
          conflicts += 1;
          const other = await a.api.post('/api/loans', loanPayload(today, 'Alice'));
          assert.equal(other.status, 201);
        }
      });

      const bob = await b.api.post('/api/loans', loanPayload(today, 'Bob'));
      fake.setBeforePut(null);

      assert.equal(bob.status, 201);
      assert.equal(conflicts, 1);
      assert.equal(bob.data.borrower_name, 'Bob');
      assert.equal(bob.data.id, 2); // B re-applied its mutation after reloading Alice's loan

      const listB = await b.api.get('/api/loans');
      assert.deepEqual(
        listB.data.loans.map((loan) => loan.borrower_name).sort(),
        ['Alice', 'Bob'],
      );
    } finally {
      await a.close();
      await b.close();
    }

    const c = await bootBlob(fake);
    try {
      const listC = await c.api.get('/api/loans');
      assert.deepEqual(
        listC.data.loans.map((loan) => loan.borrower_name).sort(),
        ['Alice', 'Bob'],
      );
    } finally {
      await c.close();
    }
  });

  test('repeated write conflicts return 409 and leave no partial record behind', async () => {
    const fake = createFakeBlobStore();
    const a = await bootBlob(fake);
    const b = await bootBlob(fake);
    try {
      const today = (await a.api.get('/api/meta')).data.today;
      let armed = true;
      let conflicts = 0;

      fake.setBeforePut(async (pathname, putOptions) => {
        if (pathname === MASTER && armed && putOptions.ifMatch) {
          armed = false;
          conflicts += 1;
          const res = await a.api.post(
            '/api/expenses',
            expensePayload(today, `Other writer ${conflicts}`, 10),
          );
          assert.equal(res.status, 201);
          armed = true;
        }
      });

      const lost = await b.api.post('/api/loans', loanPayload(today, 'Lost Loan'));
      fake.setBeforePut(null);

      assert.equal(lost.status, 409);
      assert.match(lost.data.error, /changed by another request|try again/i);
      assert.equal(conflicts, 5);

      const loans = await b.api.get('/api/loans');
      assert.equal(loans.data.counts.all, 0);
      const expenses = await b.api.get('/api/expenses?month=all');
      assert.equal(expenses.data.expenses.length, 5);
      const stored = await parseMasterWorkbookBuffer(fake.blobs.get(MASTER).buffer, MASTER);
      assert.equal(stored.loans.length, 0);
    } finally {
      await a.close();
      await b.close();
    }
  });

  test('backups are pruned across paginated list results and never block a save', async () => {
    const fake = createFakeBlobStore({ listPageSize: 2 });
    const warnings = [];
    // A deterministic clock keeps backup pathnames strictly chronological.
    let tick = Date.parse('2026-06-01T00:00:00.000Z');
    const now = () => new Date((tick += 1000));
    const app = await bootBlob(fake, {
      keepBlobBackups: 3,
      now,
      logger: { warn: (line) => warnings.push(String(line)) },
    });
    try {
      const today = (await app.api.get('/api/meta')).data.today;
      for (let i = 1; i <= 5; i += 1) {
        const res = await app.api.post('/api/loans', loanPayload(today, `Borrower ${i}`));
        assert.equal(res.status, 201);
      }

      const backups = backupNames(fake);
      assert.equal(backups.length, 3);
      // 5 saves × 1 list call, plus a second page once 4 backups exist (saves 4 and 5).
      assert.ok(fake.ops.list >= 7, 'pruning should page through the backup list');
      const newest = await parseMasterWorkbookBuffer(fake.blobs.get(backups[2]).buffer, MASTER);
      assert.equal(newest.loans.length, 4); // the version just before the 5th loan

      // A failing backup upload must not fail the loan save.
      fake.setPutError((pathname) =>
        pathname.startsWith('backups/') ? new fake.sdk.BlobServiceNotAvailable() : null,
      );
      const extra = await app.api.post('/api/loans', loanPayload(today, 'Borrower 6'));
      fake.setPutError(null);
      assert.equal(extra.status, 201);
      assert.ok(warnings.some((line) => /backup warning/i.test(line)));
      assert.equal(backupNames(fake).length, 3);

      const list = await app.api.get('/api/loans');
      assert.equal(list.data.counts.all, 6);
      const stored = await parseMasterWorkbookBuffer(fake.blobs.get(MASTER).buffer, MASTER);
      assert.equal(stored.loans.length, 6);
    } finally {
      await app.close();
    }
  });

  test('a missing remote workbook is recreated from the live ledger', async () => {
    const fake = createFakeBlobStore();
    const app = await bootBlob(fake);
    try {
      const today = (await app.api.get('/api/meta')).data.today;
      const created = await app.api.post('/api/loans', loanPayload(today, 'Recovered Loan'));
      assert.equal(created.status, 201);

      fake.blobs.delete(MASTER);
      const list = await app.api.get('/api/loans');
      assert.equal(list.status, 200);
      assert.equal(list.data.counts.all, 1);
      assert.ok(fake.blobs.has(MASTER), 'the workbook should be re-uploaded');
    } finally {
      await app.close();
    }

    const fresh = await bootBlob(fake);
    try {
      const list = await fresh.api.get('/api/loans');
      assert.equal(list.data.counts.all, 1);
      assert.equal(list.data.loans[0].borrower_name, 'Recovered Loan');
    } finally {
      await fresh.close();
    }
  });

  test('corrupt or non-ECL remote workbooks are rejected clearly and a running app recovers when fixed', async () => {
    const fake = createFakeBlobStore();
    fake.putRaw(MASTER, Buffer.from('this is not an Excel workbook'));

    await assert.rejects(
      () => bootBlob(fake),
      (error) =>
        error instanceof AppError &&
        error.status === 500 &&
        /could not be used/.test(error.message) &&
        /ECL-Database\.xlsx/.test(error.message),
    );

    const plain = new ExcelJS.Workbook();
    plain.addWorksheet('Sheet1').getCell('A1').value = 'hello';
    fake.putRaw(MASTER, Buffer.from(await plain.xlsx.writeBuffer()));
    await assert.rejects(() => bootBlob(fake), /not an ECL database workbook/);

    const liveFake = createFakeBlobStore();
    const app = await bootBlob(liveFake);
    try {
      const today = (await app.api.get('/api/meta')).data.today;
      assert.equal((await app.api.post('/api/loans', loanPayload(today, 'Safe Loan'))).status, 201);

      const validMaster = Buffer.from(liveFake.blobs.get(MASTER).buffer);
      liveFake.putRaw(MASTER, Buffer.from('garbage'));
      const bad = await app.api.get('/api/loans');
      assert.equal(bad.status, 500);
      assert.match(bad.data.error, /could not be used/);

      liveFake.putRaw(MASTER, validMaster);
      const good = await app.api.get('/api/loans');
      assert.equal(good.status, 200);
      assert.equal(good.data.counts.all, 1);
    } finally {
      await app.close();
    }
  });

  test('access-mode and credential problems return actionable 503 errors', async () => {
    const privateStore = createFakeBlobStore({ access: 'private' });
    await assert.rejects(
      () => bootBlob(privateStore, { blobAccess: 'public' }),
      (error) =>
        error instanceof AppError &&
        error.status === 503 &&
        /refused access/.test(error.message) &&
        /ECL_BLOB_ACCESS/.test(error.message),
    );

    // The real @vercel/blob SDK with no credentials reports a clear setup error.
    const credentialVars = [
      'BLOB_READ_WRITE_TOKEN',
      'BLOB_STORE_ID',
      'VERCEL_OIDC_TOKEN',
      'VERCEL_OIDC_TOKEN_FILE',
    ];
    const restoreEnv = saveEnv(credentialVars);
    clearEnv(credentialVars);
    try {
      await assert.rejects(
        () => bootApp({ storage: 'blob', dataFile: null }),
        (error) =>
          error instanceof AppError &&
          error.status === 503 &&
          /Vercel Blob is not configured/.test(error.message),
      );
    } finally {
      restoreEnv();
    }

    const fake = createFakeBlobStore();
    const app = await bootBlob(fake);
    try {
      const today = (await app.api.get('/api/meta')).data.today;
      fake.setAccess('public'); // the store no longer matches ECL_BLOB_ACCESS=private

      const read = await app.api.get('/api/loans');
      assert.equal(read.status, 503);
      assert.match(read.data.error, /Vercel Blob refused access/);

      const write = await app.api.post('/api/loans', loanPayload(today, 'Blocked'));
      assert.equal(write.status, 503);
      assert.match(write.data.error, /not saved/i);

      fake.setAccess('private');
      const list = await app.api.get('/api/loans');
      assert.equal(list.status, 200);
      assert.equal(list.data.counts.all, 0);
    } finally {
      await app.close();
    }
  });

  test('temporary Blob outages return 503 and roll back the unsaved change', async () => {
    const fake = createFakeBlobStore();
    const app = await bootBlob(fake);
    try {
      const today = (await app.api.get('/api/meta')).data.today;
      fake.setPutError((pathname) =>
        pathname === MASTER ? new fake.sdk.BlobServiceRateLimited(7) : null,
      );

      const res = await app.api.post('/api/loans', loanPayload(today, 'Unsaved'));
      fake.setPutError(null);

      assert.equal(res.status, 503);
      assert.match(res.data.error, /temporarily unavailable/);
      assert.match(res.data.error, /Try again in 7 seconds/);
      assert.match(res.data.error, /not saved/);

      const list = await app.api.get('/api/loans');
      assert.equal(list.status, 200);
      assert.equal(list.data.counts.all, 0);
    } finally {
      await app.close();
    }
  });

  test('blob adapter validates the access mode and workbook pathname', () => {
    const fake = createFakeBlobStore();
    assert.throws(
      () => createBlobDatabase({ sdk: fake.sdk, access: 'world' }),
      (error) =>
        error instanceof AppError &&
        error.status === 503 &&
        /ECL_BLOB_ACCESS/.test(error.message),
    );
    assert.throws(
      () => createBlobDatabase({ sdk: fake.sdk, pathname: '../escape.xlsx' }),
      (error) => error instanceof AppError && /Invalid Vercel Blob pathname/.test(error.message),
    );

    const db = createBlobDatabase({
      sdk: fake.sdk,
      pathname: '/ledger/ECL-Database.xlsx',
      access: 'PRIVATE',
    });
    assert.equal(db.pathname, 'ledger/ECL-Database.xlsx');
    assert.equal(db.fileName, 'ECL-Database.xlsx');
    assert.equal(db.access, 'private');
    assert.equal(db.backupDir, 'ledger/backups');
    assert.equal(db.backupPrefix, 'ledger/backups/ECL-Database-');
    assert.equal(db.keepBackups, 20);
  });

  test('server.js exports a callable Vercel request handler that starts lazily', async () => {
    const serverModule = require('../server');
    assert.equal(typeof serverModule, 'function');
    assert.equal(typeof serverModule.createApp, 'function');

    const restoreEnv = saveEnv([
      'ECL_STORAGE',
      'BLOB_READ_WRITE_TOKEN',
      'BLOB_STORE_ID',
      'VERCEL_OIDC_TOKEN',
      'VERCEL_OIDC_TOKEN_FILE',
    ]);
    const server = http.createServer(serverModule);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      // 1. Vercel with a Blob-backed storage but no connected store: clear JSON
      //    503 instead of an opaque FUNCTION_INVOCATION_FAILED.
      clearEnv(['BLOB_READ_WRITE_TOKEN', 'BLOB_STORE_ID', 'VERCEL_OIDC_TOKEN', 'VERCEL_OIDC_TOKEN_FILE']);
      process.env.ECL_STORAGE = 'blob';
      const failed = await fetch(`${base}/api/meta`);
      assert.equal(failed.status, 503);
      assert.match(failed.headers.get('content-type') || '', /application\/json/);
      const failure = await failed.json();
      assert.match(failure.error, /Vercel Blob is not configured/);

      // 1b. A browser opening the app gets a readable setup page instead of raw JSON.
      const setup = await fetch(`${base}/`, { headers: { Accept: 'text/html' } });
      assert.equal(setup.status, 503);
      assert.match(setup.headers.get('content-type') || '', /text\/html/);
      const setupHtml = await setup.text();
      assert.match(setupHtml, /Connect the Excel database to Vercel Blob/);
      assert.match(setupHtml, /Vercel Blob is not configured/);
      assert.doesNotMatch(setupHtml, /\{\{ERROR\}\}/);

      // 2. A later request initializes normally once storage is available.
      process.env.ECL_STORAGE = 'memory';
      const health = await fetch(`${base}/api/health`);
      assert.equal(health.status, 200);
      assert.deepEqual(await health.json(), { ok: true, service: 'ECL' });

      const anonymousMeta = await fetch(`${base}/api/meta`);
      assert.equal(anonymousMeta.status, 401);

      const loginRes = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'aceyang', password: 'Code1191' }),
      });
      assert.equal(loginRes.status, 200);
      const cookie = extractAuthCookie(loginRes.headers);
      assert.ok(cookie);
      const authHeaders = { Cookie: cookie };

      const metaRes = await fetch(`${base}/api/meta`, { headers: authHeaders });
      assert.equal(metaRes.status, 200);
      const meta = await metaRes.json();
      assert.equal(meta.storage.mode, 'memory');

      const created = await fetch(`${base}/api/loans`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(loanPayload(meta.today, 'Via Handler')),
      });
      assert.equal(created.status, 201);
      const list = await (await fetch(`${base}/api/loans`, { headers: authHeaders })).json();
      assert.equal(list.counts.all, 1);

      const page = await fetch(`${base}/`, { headers: authHeaders });
      assert.equal(page.status, 200);
      assert.match(await page.text(), /<!doctype html>|<html/i);

      const missing = await fetch(`${base}/api/does-not-exist`, { headers: authHeaders });
      assert.equal(missing.status, 404);
      assert.deepEqual(await missing.json(), { error: 'API endpoint not found.' });
    } finally {
      await new Promise((resolve) => server.close(resolve));
      restoreEnv();
    }
  });
});
