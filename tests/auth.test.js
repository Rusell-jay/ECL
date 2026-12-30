'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { bootApp, withApp, extractAuthCookie } = require('./helpers');
const { createFakeBlobStore } = require('./blob-fake');
const {
  DEFAULT_ADMIN_USERNAME,
  resolveAuthConfig,
  verifyCredentials,
  createSessionToken,
  verifySessionToken,
  createAuthController,
} = require('../src/auth');

const ADMIN_PASSWORD = 'Code1191';

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecl-auth-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function findSetCookie(response, name = 'ecl_session') {
  const lines =
    typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [response.headers.get('set-cookie')].filter(Boolean);
  return lines.find((line) => line.startsWith(`${name}=`)) || null;
}

describe('auth primitives', () => {
  test('default administrator credentials are aceyang / Code1191 and override cleanly', () => {
    const config = resolveAuthConfig({ env: {} });
    assert.equal(DEFAULT_ADMIN_USERNAME, 'aceyang');
    assert.equal(config.adminUsername, 'aceyang');
    assert.match(config.passwordHash, /^[0-9a-f]{128}$/);
    assert.equal(verifyCredentials(config, 'aceyang', ADMIN_PASSWORD), true);
    assert.equal(verifyCredentials(config, ' aceyang ', ADMIN_PASSWORD), true);
    assert.equal(verifyCredentials(config, 'aceyang', 'code1191'), false);
    assert.equal(verifyCredentials(config, 'Aceyang', ADMIN_PASSWORD), false);
    assert.equal(verifyCredentials(config, 'someone', ADMIN_PASSWORD), false);
    assert.equal(verifyCredentials(config, 'aceyang', ''), false);
    assert.equal(verifyCredentials(config, '', ADMIN_PASSWORD), false);

    const custom = resolveAuthConfig({
      env: {
        ECL_ADMIN_USERNAME: 'manager',
        ECL_ADMIN_PASSWORD: 'AnotherPass9',
        ECL_SESSION_SECRET: 'deployment-secret',
        ECL_SESSION_DAYS: '2',
      },
    });
    assert.equal(custom.adminUsername, 'manager');
    assert.equal(custom.sessionDays, 2);
    assert.equal(verifyCredentials(custom, 'manager', 'AnotherPass9'), true);
    assert.equal(verifyCredentials(custom, 'aceyang', ADMIN_PASSWORD), false);

    const customHash = crypto
      .scryptSync('HashedPass7', 'ecl-admin-v1-7f3c9a2d5e8b4c61', 64, { N: 16384, r: 8, p: 1 })
      .toString('hex');
    const hashed = resolveAuthConfig({ env: { ECL_ADMIN_PASSWORD_HASH: customHash } });
    assert.equal(verifyCredentials(hashed, 'aceyang', 'HashedPass7'), true);
    assert.throws(
      () => resolveAuthConfig({ env: { ECL_ADMIN_PASSWORD_HASH: 'not-a-hash' } }),
      /128-character/,
    );
    assert.throws(
      () => createAuthController({ env: {} }),
      /session signing secret is required/i,
    );
  });

  test('session tokens are signed, expire, and are invalidated by a password change', () => {
    const now = Date.parse('2026-12-30T00:00:00Z');
    const config = resolveAuthConfig({
      env: {},
      sessionSecret: 'unit-test-secret',
      now: () => now,
    });
    const token = createSessionToken('aceyang', config, now);
    assert.equal(token.split('.').length, 2);
    assert.deepEqual(
      { username: verifySessionToken(token, config, now).username },
      { username: 'aceyang' },
    );
    assert.equal(verifySessionToken(token, config, now + config.sessionTtlMs + 1), null);
    assert.equal(verifySessionToken(`${token}tampered`, config, now), null);
    assert.equal(verifySessionToken('not-a-token', config, now), null);

    const otherSecret = resolveAuthConfig({
      env: {},
      sessionSecret: 'another-secret',
      now: () => now,
    });
    assert.equal(verifySessionToken(token, otherSecret, now), null);

    const changedPassword = resolveAuthConfig({
      env: {},
      sessionSecret: 'unit-test-secret',
      adminPassword: 'ChangedPass2',
      now: () => now,
    });
    assert.equal(verifySessionToken(token, changedPassword, now), null);
  });
});

describe('HTTP authentication', () => {
  test('all pages and APIs require sign-in; login/logout manage a signed HttpOnly cookie', async () => {
    await withApp(
      async ({ anonApi, api, rawRequest, setCookie }) => {
        // Public health and session endpoints.
        const health = await anonApi.get('/api/health');
        assert.equal(health.status, 200);
        assert.deepEqual(health.data, { ok: true, service: 'ECL' });

        const before = await anonApi.get('/api/auth/session');
        assert.equal(before.status, 200);
        assert.deepEqual(before.data, { authenticated: false, username: null });

        const loginPage = await anonApi.get('/login');
        assert.equal(loginPage.status, 200);
        assert.equal(loginPage.headers.get('cache-control'), 'no-store');
        const loginHtml = loginPage.buffer.toString('utf8');
        assert.match(loginHtml, /id="login-form"/);
        assert.match(loginHtml, /id="username"/);
        assert.match(loginHtml, /id="password"/);
        assert.doesNotMatch(loginHtml, /sidebar-workbook-file/);
        assert.doesNotMatch(loginHtml, /Code1191/);

        // Protected UI pages and static app assets redirect to /login.
        for (const [route, accept, expectedLocation] of [
          ['/', 'text/html', '/login'],
          ['/loans', 'text/html', '/login?next=%2Floans'],
          ['/css/base.css', 'text/css', '/login'],
          ['/js/core.js', '*/*', '/login'],
        ]) {
          const res = await anonApi.get(route, { headers: { Accept: accept }, redirect: 'manual' });
          assert.equal(res.status, 302, route);
          assert.equal(res.headers.get('location'), expectedLocation, route);
          assert.equal(res.headers.get('cache-control'), 'no-store');
        }

        // Every non-auth API route is rejected until signed in.
        for (const endpoint of [
          '/api/meta',
          '/api/months',
          '/api/dashboard',
          '/api/loans',
          '/api/payments',
          '/api/expenses',
          '/api/reports/monthly',
          '/api/export',
          '/api/does-not-exist',
        ]) {
          const res = await anonApi.get(endpoint);
          assert.equal(res.status, 401, endpoint);
          assert.equal(res.data.code, 'AUTH_REQUIRED');
          assert.equal(res.data.error, 'Authentication required. Please sign in.');
        }

        const blockedLoan = await anonApi.post('/api/loans', {
          borrower_name: 'Intruder',
          loan_date: '2026-12-01',
          due_date: '2026-12-29',
          principal: 1000,
        });
        assert.equal(blockedLoan.status, 401);

        // Wrong credentials are rejected without issuing a cookie.
        for (const payload of [
          { username: 'aceyang', password: 'wrong' },
          { username: 'wrong', password: ADMIN_PASSWORD },
          { username: '', password: '' },
        ]) {
          const bad = await anonApi.post('/api/auth/login', payload);
          assert.equal(bad.status, 401);
          assert.equal(bad.data.error, 'Incorrect username or password.');
          assert.equal(bad.authCookie, null);
          assert.equal(findSetCookie(bad), null);
        }

        // Correct credentials issue a Secure, HttpOnly, SameSite cookie behind HTTPS.
        const loginRes = await anonApi.post(
          '/api/auth/login',
          { username: 'aceyang', password: ADMIN_PASSWORD },
          { headers: { 'X-Forwarded-Proto': 'https' } },
        );
        assert.equal(loginRes.status, 200);
        assert.equal(loginRes.data.authenticated, true);
        assert.equal(loginRes.data.username, 'aceyang');
        assert.match(loginRes.data.expires_at, /^\d{4}-\d{2}-\d{2}T/);
        assert.ok(loginRes.authCookie);
        const cookieHeader = findSetCookie(loginRes);
        assert.ok(cookieHeader);
        assert.match(cookieHeader, /^ecl_session=/);
        assert.match(cookieHeader, /HttpOnly/);
        assert.match(cookieHeader, /SameSite=Lax/);
        assert.match(cookieHeader, /Path=\//);
        assert.match(cookieHeader, /Max-Age=\d+/);
        assert.match(cookieHeader, /Secure/);

        setCookie(loginRes.authCookie);
        const after = await api.get('/api/auth/session');
        assert.equal(after.status, 200);
        assert.equal(after.data.authenticated, true);
        assert.equal(after.data.username, 'aceyang');

        // Signed-in requests can use the UI and API, and responses are not cached.
        const meta = await api.get('/api/meta');
        assert.equal(meta.status, 200);
        assert.equal(meta.headers.get('cache-control'), 'no-store');
        assert.deepEqual(meta.data.account, { username: 'aceyang' });

        const home = await api.get('/', { headers: { Accept: 'text/html' } });
        assert.equal(home.status, 200);
        assert.equal(home.headers.get('cache-control'), 'no-store');
        const homeHtml = home.buffer.toString('utf8');
        assert.match(homeHtml, /sidebar-username/);
        assert.match(homeHtml, /data-action="logout"/);

        const asset = await api.get('/css/base.css');
        assert.equal(asset.status, 200);

        const authedLoginPage = await api.get('/login', { redirect: 'manual' });
        assert.equal(authedLoginPage.status, 302);
        assert.equal(authedLoginPage.headers.get('location'), '/');

        const noLoans = await api.get('/api/loans');
        assert.equal(noLoans.data.counts.all, 0);

        const today = meta.data.today;
        const loan = await api.post('/api/loans', {
          borrower_name: 'Secure Borrower',
          loan_date: today,
          due_date: new Date(Date.parse(`${today}T00:00:00Z`) + 28 * 86400000)
            .toISOString()
            .slice(0, 10),
          principal: 1000,
        });
        assert.equal(loan.status, 201);

        const exported = await api.get(`/api/export?month=${meta.data.current_month}`);
        assert.equal(exported.status, 200);
        assert.equal(exported.buffer.subarray(0, 2).toString('utf8'), 'PK');

        // A tampered cookie is rejected.
        setCookie('ecl_session=forged.signature');
        const forged = await api.get('/api/loans');
        assert.equal(forged.status, 401);
        assert.equal(forged.data.code, 'AUTH_REQUIRED');
        setCookie(loginRes.authCookie);

        // Logout clears the cookie.
        const logoutRes = await api.post('/api/auth/logout');
        assert.equal(logoutRes.status, 200);
        assert.deepEqual(logoutRes.data, { authenticated: false });
        const cleared = findSetCookie(logoutRes);
        assert.ok(cleared);
        assert.match(cleared, /^ecl_session=;/);
        assert.match(cleared, /Max-Age=0/);

        setCookie(extractAuthCookie(logoutRes.headers) || '');
        const signedOut = await api.get('/api/auth/session');
        assert.equal(signedOut.data.authenticated, false);

        const rawCheck = await rawRequest('GET', '/api/loans', undefined, { cookie: null });
        assert.equal(rawCheck.status, 401);
      },
      { authenticate: false },
    );
  });

  test('repeated failed sign-ins are rate-limited and recover after the window', async () => {
    let now = Date.parse('2026-12-30T08:00:00Z');
    await withApp(
      async ({ anonApi }) => {
        for (let attempt = 1; attempt <= 2; attempt += 1) {
          const res = await anonApi.post('/api/auth/login', {
            username: 'aceyang',
            password: 'wrong',
          });
          assert.equal(res.status, 401);
        }

        const limited = await anonApi.post('/api/auth/login', {
          username: 'aceyang',
          password: ADMIN_PASSWORD,
        });
        assert.equal(limited.status, 429);
        assert.match(limited.data.error, /Too many failed sign-in attempts/);
        assert.match(limited.headers.get('retry-after'), /^\d+$/);
        assert.equal(limited.authCookie, null);

        now += 61_000;
        const recovered = await anonApi.post('/api/auth/login', {
          username: 'aceyang',
          password: ADMIN_PASSWORD,
        });
        assert.equal(recovered.status, 200);
        assert.equal(recovered.data.authenticated, true);
      },
      {
        authenticate: false,
        auth: {
          maxLoginAttempts: 2,
          loginWindowMs: 60_000,
          now: () => now,
        },
      },
    );
  });

  test('file mode persists the session secret so sign-in survives a restart', async (t) => {
    const dir = makeTempDir(t);
    const file = path.join(dir, 'ECL-Database.xlsx');
    const first = await bootApp({ dataFile: file, authenticate: false });
    let cookie;
    try {
      const loginRes = await first.login();
      assert.equal(loginRes.status, 200);
      cookie = loginRes.authCookie;
      assert.ok(cookie);
      const secretPath = path.join(dir, '.ecl-session-secret');
      assert.ok(fs.existsSync(secretPath));
      assert.match(fs.readFileSync(secretPath, 'utf8').trim(), /^[0-9a-f]{96}$/);
    } finally {
      await first.close();
    }

    const second = await bootApp({ dataFile: file, authenticate: false });
    try {
      second.setCookie(cookie);
      const loans = await second.api.get('/api/loans');
      assert.equal(loans.status, 200);
      assert.equal(loans.data.counts.all, 0);
    } finally {
      await second.close();
    }
  });

  test('public Vercel Blob stores require ECL_SESSION_SECRET instead of storing a secret publicly', async () => {
    const fake = createFakeBlobStore({ access: 'public' });
    const baseOptions = {
      storage: 'blob',
      blob: fake.sdk,
      blobPathname: 'ECL-Database.xlsx',
      blobAccess: 'public',
      logger: { warn() {} },
      authenticate: false,
    };

    await assert.rejects(
      () => bootApp(baseOptions),
      /configured for public access.*ECL_SESSION_SECRET/i,
    );
    assert.equal(fake.blobs.has('ECL-Session-Secret.txt'), false);

    const started = await bootApp({
      ...baseOptions,
      auth: { sessionSecret: 'a'.repeat(64) },
    });
    try {
      assert.equal(fake.blobs.has('ECL-Session-Secret.txt'), false);
      const loginRes = await started.login();
      assert.equal(loginRes.status, 200);
      const loans = await started.api.get('/api/loans');
      assert.equal(loans.status, 200);
    } finally {
      await started.close();
    }
  });

  test('Vercel Blob mode shares the persisted session secret across instances', async () => {
    const fake = createFakeBlobStore({ access: 'private' });
    const appOptions = {
      storage: 'blob',
      blob: fake.sdk,
      blobPathname: 'ECL-Database.xlsx',
      blobAccess: 'private',
      logger: { warn() {} },
      authenticate: false,
    };
    const first = await bootApp(appOptions);
    let second;
    try {
      const loginRes = await first.login();
      assert.equal(loginRes.status, 200);
      assert.ok(loginRes.authCookie);
      assert.ok(fake.blobs.has('ECL-Session-Secret.txt'));
      assert.match(fake.blobs.get('ECL-Session-Secret.txt').buffer.toString('utf8'), /^[0-9a-f]{96}$/);

      second = await bootApp(appOptions);
      second.setCookie(loginRes.authCookie);
      const loans = await second.api.get('/api/loans');
      assert.equal(loans.status, 200);
      assert.equal(loans.data.counts.all, 0);
    } finally {
      await first.close();
      if (second) await second.close();
    }
  });
});
