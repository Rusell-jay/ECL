'use strict';

const { createApp } = require('../server');

const DEFAULT_ADMIN_USERNAME = 'aceyang';
const DEFAULT_ADMIN_PASSWORD = 'Code1191';

/** Add (or subtract) calendar days to a YYYY-MM-DD string using UTC math. */
function addDays(iso, days) {
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function extractAuthCookie(headers) {
  const lines =
    typeof headers.getSetCookie === 'function'
      ? headers.getSetCookie()
      : [headers.get('set-cookie')].filter(Boolean);
  for (const line of lines) {
    const pair = String(line).split(';')[0].trim();
    if (pair.startsWith('ecl_session=') && pair.length > 'ecl_session='.length) return pair;
  }
  return null;
}

/**
 * Boot an isolated ECL app on an ephemeral port and return a tiny fetch client.
 * Pass `dataFile` (an .xlsx path) to exercise the Excel database; omit it (or
 * pass null) to keep everything in memory.
 *
 * By default the returned `api` client signs in with the administrator
 * credentials so existing tests exercise the protected API. Pass
 * `authenticate: false` (or use `anonApi`) to test the sign-in gate itself.
 */
async function bootApp(options = {}) {
  const {
    authenticate = true,
    credentials = {},
    ...createOptions
  } = options;
  const started = await createApp({ dataFile: null, ...createOptions });
  const server = await new Promise((resolve, reject) => {
    const s = started.app.listen(0, '127.0.0.1', () => resolve(s));
    s.on('error', reject);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = null;

  async function request(method, path, body, requestOptions = {}) {
    const {
      headers: extraHeaders = {},
      cookie: cookieOverride,
      ...fetchOptions
    } = requestOptions;
    const headers = { ...extraHeaders };
    const activeCookie = cookieOverride === undefined ? cookie : cookieOverride;
    if (activeCookie) headers.Cookie = activeCookie;

    let payload;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = typeof body === 'string' ? body : JSON.stringify(body);
    }
    const res = await fetch(base + path, { method, headers, body: payload, ...fetchOptions });
    const type = res.headers.get('content-type') || '';
    let data = null;
    let buffer = null;
    if (type.includes('application/json')) {
      data = await res.json();
    } else {
      buffer = Buffer.from(await res.arrayBuffer());
      try {
        data = JSON.parse(buffer.toString('utf8'));
      } catch {
        data = null;
      }
    }
    return {
      status: res.status,
      headers: res.headers,
      data,
      buffer,
      authCookie: extractAuthCookie(res.headers),
    };
  }

  const anonApi = {
    get: (path, options) => request('GET', path, undefined, { cookie: null, ...options }),
    post: (path, body, options) => request('POST', path, body, { cookie: null, ...options }),
    put: (path, body, options) => request('PUT', path, body, { cookie: null, ...options }),
    del: (path, options) => request('DELETE', path, undefined, { cookie: null, ...options }),
  };

  const api = {
    get: (path, options) => request('GET', path, undefined, options),
    post: (path, body, options) => request('POST', path, body, options),
    put: (path, body, options) => request('PUT', path, body, options),
    del: (path, options) => request('DELETE', path, undefined, options),
  };

  async function login(
    username = credentials.username ?? DEFAULT_ADMIN_USERNAME,
    password = credentials.password ?? DEFAULT_ADMIN_PASSWORD,
    options = {},
  ) {
    const res = await request('POST', '/api/auth/login', { username, password }, { cookie: null, ...options });
    if (res.status === 200 && res.authCookie) cookie = res.authCookie;
    return res;
  }

  async function logout(options = {}) {
    const res = await request('POST', '/api/auth/logout', undefined, options);
    if (res.status === 200) cookie = null;
    return res;
  }

  if (authenticate) {
    const res = await login();
    if (res.status !== 200 || !cookie) {
      await new Promise((resolve) => server.close(resolve));
      try {
        started.db.close();
      } catch {
        /* already closed */
      }
      throw new Error(`Test sign-in failed (${res.status}): ${res.data?.error || 'no session cookie'}`);
    }
  }

  async function close() {
    await new Promise((resolve) => server.close(resolve));
    try {
      started.db.close();
    } catch {
      /* already closed */
    }
  }

  return {
    ...started,
    api,
    anonApi,
    request,
    rawRequest: request,
    login,
    logout,
    close,
    base,
    getCookie: () => cookie,
    setCookie: (value) => {
      cookie = value;
    },
    clearCookie: () => {
      cookie = null;
    },
  };
}

/** Run `fn` against a fresh in-memory app and always close it afterwards. */
async function withApp(fn, options = {}) {
  const ctx = await bootApp(options);
  try {
    return await fn(ctx);
  } finally {
    await ctx.close();
  }
}

module.exports = {
  addDays,
  bootApp,
  withApp,
  extractAuthCookie,
  DEFAULT_ADMIN_USERNAME,
  DEFAULT_ADMIN_PASSWORD,
};
