'use strict';

const { createApp } = require('../server');

/** Add (or subtract) calendar days to a YYYY-MM-DD string using UTC math. */
function addDays(iso, days) {
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/**
 * Boot an isolated ECL app on an ephemeral port and return a tiny fetch client.
 * Pass `dataFile` (an .xlsx path) to exercise the Excel database; omit it (or
 * pass null) to keep everything in memory.
 */
async function bootApp(options = {}) {
  const started = await createApp({ dataFile: null, ...options });
  const server = await new Promise((resolve, reject) => {
    const s = started.app.listen(0, '127.0.0.1', () => resolve(s));
    s.on('error', reject);
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  async function request(method, path, body) {
    const headers = {};
    let payload;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = typeof body === 'string' ? body : JSON.stringify(body);
    }
    const res = await fetch(base + path, { method, headers, body: payload });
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
    return { status: res.status, headers: res.headers, data, buffer };
  }

  const api = {
    get: (path) => request('GET', path),
    post: (path, body) => request('POST', path, body),
    put: (path, body) => request('PUT', path, body),
    del: (path) => request('DELETE', path),
  };

  async function close() {
    await new Promise((resolve) => server.close(resolve));
    try {
      started.db.close();
    } catch {
      /* already closed */
    }
  }

  return { ...started, api, close, base };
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

module.exports = { addDays, bootApp, withApp };
