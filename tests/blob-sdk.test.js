'use strict';

/**
 * Integration tests against the real `@vercel/blob` SDK (v3) with `fetch`
 * answered by an in-memory stub. This exercises the SDK's request building,
 * response/error mapping, conditional get (304), ETag conflictes, backup
 * listing and deletion without needing Vercel credentials or network access.
 */

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { bootApp, addDays } = require('./helpers');
const { parseMasterWorkbookBuffer } = require('../src/excel-db');
const { AppError } = require('../src/errors');

const MASTER = 'ECL-Database.xlsx';
const STORE_ID = 'SDKSTORE123456';
const TOKEN = `vercel_blob_rw_${STORE_ID}_secret`;
const ENV_VARS = [
  'BLOB_READ_WRITE_TOKEN',
  'BLOB_STORE_ID',
  'VERCEL_OIDC_TOKEN',
  'VERCEL_OIDC_TOKEN_FILE',
  'VERCEL_BLOB_API_URL',
  'ECL_STORAGE',
  'ECL_BLOB_ACCESS',
  'ECL_BLOB_PATHNAME',
];

function createSdkFetchStub(options = {}) {
  const storeAccess = options.access || 'private';
  const listPageSize = options.listPageSize || 1000;
  const blobs = new Map();
  const calls = [];
  let etagCounter = 0;
  let beforePut = null;
  let passthroughFetch = null;

  function nextEtag() {
    etagCounter += 1;
    return `"etag-${etagCounter}"`;
  }

  function blobUrl(pathname, access = storeAccess) {
    return `https://${STORE_ID}.${access}.blob.vercel-storage.com/${pathname}`;
  }

  function json(data, status = 200) {
    return new Response(JSON.stringify(data), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }

  function apiError(code, message, status) {
    return json({ error: { code, message } }, status);
  }

  async function fetchStub(input, init = {}) {
    // Requests to the local test server (the ECL app's own HTTP API) use the
    // real fetch; only Vercel Blob traffic is answered by this stub.
    const rawUrl =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url || '';
    if (/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/)/.test(rawUrl)) {
      return passthroughFetch(input, init);
    }
    let url;
    let method;
    let headers;
    let body;
    if (input instanceof Request) {
      url = input.url;
      method = input.method.toUpperCase();
      headers = input.headers;
      body = Buffer.from(await input.arrayBuffer());
    } else {
      url = typeof input === 'string' ? input : String(input);
      method = (init.method || 'GET').toUpperCase();
      headers = new Headers(init.headers || {});
      body = init.body;
    }
    const parsed = new URL(url);
    const record = { url, method, headers, status: 0 };
    calls.push(record);
    const respond = (response) => {
      record.status = response.status;
      return response;
    };

    // 1. Blob content downloads (get()).
    if (parsed.hostname.endsWith('.blob.vercel-storage.com')) {
      record.kind = 'blob-get';
      const access = parsed.hostname.split('.')[1];
      const auth = headers.get('authorization') || '';
      if (!auth.startsWith('Bearer ')) return respond(new Response('Unauthorized', { status: 401 }));
      if (access !== storeAccess) return respond(new Response('Forbidden', { status: 403 }));
      record.pathname = decodeURIComponent(parsed.pathname.slice(1));
      record.ifNoneMatch = headers.get('if-none-match');
      const blob = blobs.get(record.pathname);
      if (!blob) return respond(new Response(null, { status: 404 }));
      const lastModified = new Date(blob.uploadedAt).toUTCString();
      if (record.ifNoneMatch && record.ifNoneMatch === blob.etag) {
        return respond(
          new Response(null, {
            status: 304,
            headers: { etag: blob.etag, 'last-modified': lastModified },
          }),
        );
      }
      return respond(
        new Response(blob.buffer, {
          status: 200,
          headers: {
            'content-type': blob.contentType,
            'content-length': String(blob.buffer.length),
            etag: blob.etag,
            'last-modified': lastModified,
          },
        }),
      );
    }

    // 2. Blob API calls (put / list / delete).
    const auth = headers.get('authorization') || '';
    if (!auth.startsWith('Bearer ')) return respond(apiError('forbidden', 'Access denied', 403));

    if (parsed.pathname.endsWith('/delete') && method === 'POST') {
      record.kind = 'api-delete';
      const payload = JSON.parse(String(body || '{}'));
      record.urls = payload.urls || [];
      for (const item of record.urls) {
        const pathname = String(item).replace(/^https?:\/\/[^/]+\//, '');
        blobs.delete(pathname);
      }
      return respond(json({ deleted: record.urls }));
    }

    if (method === 'PUT') {
      record.kind = 'api-put';
      record.pathname = parsed.searchParams.get('pathname');
      record.access = headers.get('x-vercel-blob-access');
      record.ifMatch = headers.get('x-if-match');
      record.allowOverwrite = headers.get('x-allow-overwrite');
      record.addRandomSuffix = headers.get('x-add-random-suffix');
      record.contentType = headers.get('x-content-type');
      if (record.access !== storeAccess) {
        return respond(apiError('forbidden', 'Access denied for this store', 403));
      }
      if (beforePut) await beforePut(record.pathname, headers);
      const existing = blobs.get(record.pathname);
      if (record.ifMatch) {
        if (!existing || existing.etag !== record.ifMatch) {
          return respond(apiError('precondition_failed', 'ETag mismatch', 412));
        }
      } else if (existing && record.allowOverwrite !== '1') {
        return respond(apiError('bad_request', 'Blob already exists', 409));
      }
      const buffer = Buffer.isBuffer(body) ? Buffer.from(body) : Buffer.from(body || '');
      const blob = {
        pathname: record.pathname,
        buffer,
        etag: nextEtag(),
        uploadedAt: new Date().toISOString(),
        contentType: record.contentType || 'application/octet-stream',
      };
      blobs.set(record.pathname, blob);
      return respond(
        json({
          url: blobUrl(blob.pathname),
          downloadUrl: `${blobUrl(blob.pathname)}?download=1`,
          pathname: blob.pathname,
          contentType: blob.contentType,
          contentDisposition: `attachment; filename="${blob.pathname}"`,
          etag: blob.etag,
        }),
      );
    }

    if (method === 'GET') {
      record.kind = 'api-list';
      record.prefix = parsed.searchParams.get('prefix') || '';
      record.cursor = parsed.searchParams.get('cursor') || null;
      const cursor = parsed.searchParams.get('cursor');
      const limit = Math.min(Number(parsed.searchParams.get('limit') || 1000), listPageSize);
      const matching = [...blobs.values()]
        .filter((blob) => blob.pathname.startsWith(record.prefix))
        .sort((a, b) => (a.pathname < b.pathname ? -1 : a.pathname > b.pathname ? 1 : 0));
      const start = cursor ? Number(cursor) : 0;
      const page = matching.slice(start, start + limit);
      const next = start + page.length;
      const hasMore = next < matching.length;
      return respond(
        json({
          blobs: page.map((blob) => ({
            url: blobUrl(blob.pathname),
            downloadUrl: `${blobUrl(blob.pathname)}?download=1`,
            pathname: blob.pathname,
            size: blob.buffer.length,
            uploadedAt: blob.uploadedAt,
            etag: blob.etag,
          })),
          hasMore,
          cursor: hasMore ? String(next) : undefined,
        }),
      );
    }

    throw new Error(`Unexpected Blob request: ${method} ${url}`);
  }

  return {
    fetch: fetchStub,
    blobs,
    calls,
    setBeforePut(fn) {
      beforePut = fn;
    },
    setPassthrough(fn) {
      passthroughFetch = fn;
    },
    backupNames() {
      return [...blobs.keys()].filter((name) => name.startsWith('backups/ECL-Database-')).sort();
    },
  };
}

function connectStubFetch(stub) {
  const originalFetch = globalThis.fetch;
  const savedEnv = {};
  for (const name of ENV_VARS) {
    savedEnv[name] = process.env[name];
    delete process.env[name];
  }
  process.env.BLOB_READ_WRITE_TOKEN = TOKEN;
  stub.setPassthrough(originalFetch);
  globalThis.fetch = stub.fetch;
  return () => {
    globalThis.fetch = originalFetch;
    for (const name of ENV_VARS) {
      if (savedEnv[name] === undefined) delete process.env[name];
      else process.env[name] = savedEnv[name];
    }
  };
}

function bootSdk(extra = {}) {
  return bootApp({ storage: 'blob', logger: { warn() {} }, ...extra });
}

function loanPayload(today, borrower) {
  const loanDate = addDays(today, -10);
  return {
    borrower_name: borrower,
    loan_date: loanDate,
    due_date: addDays(loanDate, 28),
    principal: 1000,
    term_weeks: 4,
  };
}

describe('@vercel/blob SDK integration (stubbed fetch)', () => {
  test('creates, updates, reloads and exports the workbook through the real SDK', async () => {
    const stub = createSdkFetchStub();
    const restore = connectStubFetch(stub);
    let a;
    let b;
    try {
      a = await bootSdk();
      const meta = await a.api.get('/api/meta');
      assert.equal(meta.status, 200);
      assert.deepEqual(meta.data.storage, {
        mode: 'excel',
        workbook_file: MASTER,
        backend: 'vercel-blob',
      });
      const today = meta.data.today;

      // Startup created the workbook with a create-only, no-suffix upload.
      const createPut = stub.calls.find((call) => call.kind === 'api-put');
      assert.equal(createPut.pathname, MASTER);
      assert.equal(createPut.access, 'private');
      assert.equal(createPut.allowOverwrite, '0');
      assert.equal(createPut.addRandomSuffix, '0');
      assert.equal(createPut.ifMatch, null);
      assert.equal(createPut.contentType, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      assert.ok(stub.blobs.has('ECL-Session-Secret.txt'), 'session secret is persisted in Blob');
      assert.equal(stub.blobs.size, 2);

      const loan = await a.api.post('/api/loans', loanPayload(today, 'Maria Santos'));
      assert.equal(loan.status, 201);
      const payment = await a.api.post(`/api/loans/${loan.data.id}/payments`, {
        payment_date: addDays(today, -3),
        amount: 250,
      });
      assert.equal(payment.status, 201);

      // Saves after the first one use an ETag precondition (conditional overwrite).
      const updatePuts = stub.calls.filter(
        (call) => call.kind === 'api-put' && call.pathname === MASTER && call.ifMatch,
      );
      assert.equal(updatePuts.length, 2);
      for (const put of updatePuts) assert.equal(put.allowOverwrite, '1');

      const stored = await parseMasterWorkbookBuffer(stub.blobs.get(MASTER).buffer, MASTER);
      assert.equal(stored.loans.length, 1);
      assert.equal(stored.payments.length, 1);

      // A cold instance has no cached ETag: first read downloads (200), the
      // next read is conditional and the store answers 304 Not Modified.
      const beforeColdStart = stub.calls.length;
      b = await bootSdk();
      const list = await b.api.get('/api/loans');
      assert.equal(list.status, 200);
      assert.equal(list.data.counts.all, 1);
      assert.equal(list.data.loans[0].paid_total, 250);
      assert.equal(list.data.loans[0].outstanding, 1350);

      const coldGets = stub.calls
        .slice(beforeColdStart)
        .filter((call) => call.kind === 'blob-get' && call.pathname === MASTER);
      assert.equal(coldGets[0].status, 200);
      assert.equal(coldGets[0].ifNoneMatch, null);
      assert.ok(
        coldGets.some((call) => call.status === 304 && call.ifNoneMatch),
        'the second read should be answered with 304 Not Modified',
      );
      assert.ok(coldGets.every((call) => call.status === 200 || call.status === 304));

      const exported = await b.api.get('/api/export');
      assert.equal(exported.status, 200);
      assert.ok(exported.buffer.length > 5000);
      assert.equal(exported.buffer.subarray(0, 2).toString(), 'PK');
    } finally {
      if (b) await b.close();
      if (a) await a.close();
      restore();
    }
  });

  test('a real 412 precondition response reloads and retries instead of losing a concurrent write', async () => {
    const stub = createSdkFetchStub();
    const restore = connectStubFetch(stub);
    let a;
    let b;
    try {
      a = await bootSdk();
      b = await bootSdk();
      const today = (await a.api.get('/api/meta')).data.today;
      let armed = true;
      let conflicts = 0;

      stub.setBeforePut(async (pathname, headers) => {
        if (pathname === MASTER && armed && headers.get('x-if-match')) {
          armed = false;
          conflicts += 1;
          const other = await a.api.post('/api/loans', loanPayload(today, 'Alice'));
          assert.equal(other.status, 201);
        }
      });

      const bob = await b.api.post('/api/loans', loanPayload(today, 'Bob'));
      stub.setBeforePut(null);

      assert.equal(conflicts, 1);
      assert.equal(bob.status, 201);
      assert.equal(bob.data.borrower_name, 'Bob');
      assert.equal(bob.data.id, 2);

      const failedPuts = stub.calls.filter((call) => call.kind === 'api-put' && call.status === 412);
      assert.equal(failedPuts.length, 1);

      const list = await b.api.get('/api/loans');
      assert.deepEqual(
        list.data.loans.map((loan) => loan.borrower_name).sort(),
        ['Alice', 'Bob'],
      );
    } finally {
      stub.setBeforePut(null);
      if (b) await b.close();
      if (a) await a.close();
      restore();
    }
  });

  test('backups are listed across pages and pruned with the real SDK', async () => {
    const stub = createSdkFetchStub({ listPageSize: 1 });
    const restore = connectStubFetch(stub);
    let tick = Date.parse('2026-06-01T00:00:00.000Z');
    const now = () => new Date((tick += 1000));
    let app;
    try {
      app = await bootSdk({ keepBlobBackups: 2, now });
      const today = (await app.api.get('/api/meta')).data.today;
      for (let i = 1; i <= 4; i += 1) {
        const res = await app.api.post('/api/loans', loanPayload(today, `Borrower ${i}`));
        assert.equal(res.status, 201);
      }

      const backups = stub.backupNames();
      assert.equal(backups.length, 2);
      const newest = await parseMasterWorkbookBuffer(stub.blobs.get(backups[1]).buffer, MASTER);
      assert.equal(newest.loans.length, 3);

      const listCalls = stub.calls.filter(
        (call) => call.kind === 'api-list' && call.prefix === 'backups/ECL-Database-',
      );
      assert.ok(listCalls.length >= 6);
      assert.ok(listCalls.some((call) => call.cursor), 'pagination should follow the cursor');

      const deleteCalls = stub.calls.filter((call) => call.kind === 'api-delete');
      assert.ok(deleteCalls.length >= 2);
      assert.ok(deleteCalls.every((call) => call.urls.length === 1));
      assert.ok(deleteCalls.every((call) => call.urls[0].startsWith('backups/ECL-Database-')));

      const stored = await parseMasterWorkbookBuffer(stub.blobs.get(MASTER).buffer, MASTER);
      assert.equal(stored.loans.length, 4);
    } finally {
      if (app) await app.close();
      restore();
    }
  });

  test('an access-mode mismatch reported by the real SDK becomes an actionable 503', async () => {
    const stub = createSdkFetchStub({ access: 'private' });
    const restore = connectStubFetch(stub);
    try {
      await assert.rejects(
        () => bootApp({ storage: 'blob', dataFile: null, blobAccess: 'public' }),
        (error) =>
          error instanceof AppError &&
          error.status === 503 &&
          /refused access/.test(error.message) &&
          /ECL_BLOB_ACCESS/.test(error.message),
      );
    } finally {
      restore();
    }
  });
});
