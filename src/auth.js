'use strict';

const crypto = require('node:crypto');

const DEFAULT_ADMIN_USERNAME = 'aceyang';
const DEFAULT_SESSION_DAYS = 7;
const SESSION_COOKIE_NAME = 'ecl_session';
const SESSION_VERSION = 1;

// The default password is stored as a salted scrypt hash, never as plaintext.
// Set ECL_ADMIN_PASSWORD or ECL_ADMIN_PASSWORD_HASH (and ECL_ADMIN_USERNAME) to
// override the administrator credentials without changing the source.
const PASSWORD_SALT = 'ecl-admin-v1-7f3c9a2d5e8b4c61';
const PASSWORD_KEY_LENGTH = 64;
const DEFAULT_PASSWORD_HASH =
  '4cfe3203f4afa13f030b984db9a05cfccb4255c83dac4c7b5af81165e0520d94762e285c60054419ccc6e3fb87621e950a76d4ada338f6f029dd74f8bbe68a2b';

const DEFAULT_LOGIN_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_MAX_LOGIN_ATTEMPTS = 10;

function hashPassword(password) {
  return crypto
    .scryptSync(String(password), PASSWORD_SALT, PASSWORD_KEY_LENGTH, { N: 16384, r: 8, p: 1 })
    .toString('hex');
}

function normalizeHash(value) {
  const hash = String(value ?? '').trim().toLowerCase();
  return /^[0-9a-f]{128}$/.test(hash) ? hash : null;
}

function resolveAuthConfig(options = {}) {
  const env = options.env ?? process.env;

  const rawUsername = options.adminUsername ?? env.ECL_ADMIN_USERNAME;
  const adminUsername = String(rawUsername ?? '').trim() || DEFAULT_ADMIN_USERNAME;

  let passwordHash = null;
  if (options.adminPasswordHash !== undefined) {
    passwordHash = normalizeHash(options.adminPasswordHash);
    if (!passwordHash) {
      throw new Error('auth.adminPasswordHash must be a 128-character hex scrypt hash.');
    }
  } else if (options.adminPassword !== undefined && options.adminPassword !== null) {
    passwordHash = hashPassword(options.adminPassword);
  } else if (env.ECL_ADMIN_PASSWORD_HASH) {
    passwordHash = normalizeHash(env.ECL_ADMIN_PASSWORD_HASH);
    if (!passwordHash) {
      throw new Error('ECL_ADMIN_PASSWORD_HASH must be a 128-character hex scrypt hash.');
    }
  } else if (env.ECL_ADMIN_PASSWORD) {
    passwordHash = hashPassword(env.ECL_ADMIN_PASSWORD);
  } else {
    passwordHash = DEFAULT_PASSWORD_HASH;
  }

  const rawSecret = options.sessionSecret ?? env.ECL_SESSION_SECRET;
  const sessionSecret = String(rawSecret ?? '').trim() || null;

  const rawDays = Number(options.sessionDays ?? env.ECL_SESSION_DAYS);
  const sessionDays =
    Number.isFinite(rawDays) && rawDays > 0 ? Math.min(rawDays, 365) : DEFAULT_SESSION_DAYS;
  const sessionTtlMs = Math.round(sessionDays * 24 * 60 * 60 * 1000);

  const rawMaxAttempts = Number(options.maxLoginAttempts);
  const maxLoginAttempts =
    Number.isFinite(rawMaxAttempts) && rawMaxAttempts >= 1
      ? Math.floor(rawMaxAttempts)
      : DEFAULT_MAX_LOGIN_ATTEMPTS;
  const rawWindow = Number(options.loginWindowMs);
  const loginWindowMs =
    Number.isFinite(rawWindow) && rawWindow > 0 ? rawWindow : DEFAULT_LOGIN_WINDOW_MS;

  const now = typeof options.now === 'function' ? options.now : Date.now;

  return {
    adminUsername,
    passwordHash,
    sessionSecret,
    sessionDays,
    sessionTtlMs,
    maxLoginAttempts,
    loginWindowMs,
    now,
  };
}

function sessionSigningKey(config) {
  if (!config.sessionSecret) {
    throw new Error('A session signing secret is required.');
  }
  return crypto
    .createHash('sha256')
    .update(
      `${config.sessionSecret}\n${config.adminUsername}\n${config.passwordHash}\n${SESSION_VERSION}`,
      'utf8',
    )
    .digest();
}

function createSessionToken(username, config, nowMs = config.now()) {
  const payload = Buffer.from(
    JSON.stringify({
      v: SESSION_VERSION,
      sub: String(username),
      iat: Math.floor(nowMs),
      exp: Math.floor(nowMs + config.sessionTtlMs),
    }),
    'utf8',
  ).toString('base64url');
  const signature = crypto
    .createHmac('sha256', sessionSigningKey(config))
    .update(payload)
    .digest('base64url');
  return `${payload}.${signature}`;
}

function verifySessionToken(token, config, nowMs = config.now()) {
  if (typeof token !== 'string' || token.length > 4096) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return null;
  const payloadPart = token.slice(0, dot);
  const signaturePart = token.slice(dot + 1);
  if (!payloadPart || !signaturePart || payloadPart.length > 2048 || signaturePart.length > 128) {
    return null;
  }

  const expected = crypto
    .createHmac('sha256', sessionSigningKey(config))
    .update(payloadPart)
    .digest('base64url');
  const givenBuffer = Buffer.from(signaturePart, 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  if (
    givenBuffer.length !== expectedBuffer.length ||
    !crypto.timingSafeEqual(givenBuffer, expectedBuffer)
  ) {
    return null;
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || payload.v !== SESSION_VERSION || payload.sub !== config.adminUsername) {
    return null;
  }
  if (!Number.isFinite(payload.iat) || !Number.isFinite(payload.exp) || payload.exp <= nowMs) {
    return null;
  }

  return {
    username: payload.sub,
    issued_at: payload.iat,
    expires_at: payload.exp,
  };
}

function safeEqualText(left, right) {
  const a = crypto.createHash('sha256').update(String(left), 'utf8').digest();
  const b = crypto.createHash('sha256').update(String(right), 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

function verifyCredentials(config, username, password) {
  const user = typeof username === 'string' ? username.trim() : '';
  const pass = typeof password === 'string' ? password : '';
  const userOk = safeEqualText(user, config.adminUsername);
  const candidate = Buffer.from(hashPassword(pass), 'hex');
  const expected = Buffer.from(config.passwordHash, 'hex');
  const passOk =
    candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
  return userOk && passOk && user.length > 0 && pass.length > 0;
}

function parseCookies(header) {
  const cookies = {};
  if (typeof header !== 'string' || !header) return cookies;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name && !(name in cookies)) cookies[name] = value;
  }
  return cookies;
}

function isSecureRequest(req) {
  if (req.secure) return true;
  const forwardedProto = String(req.headers?.['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return forwardedProto === 'https';
}

function buildSessionCookie(token, req, config) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(1, Math.floor(config.sessionTtlMs / 1000))}`,
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  return parts.join('; ');
}

function buildClearSessionCookie(req) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  return parts.join('; ');
}

function createAuthController(options = {}) {
  const config = resolveAuthConfig(options);
  if (!config.sessionSecret) {
    throw new Error(
      'A session signing secret is required. Set ECL_SESSION_SECRET or start ECL through server.js so one can be generated.',
    );
  }
  const failures = new Map();

  function getSession(req) {
    const cookies = parseCookies(req.headers?.cookie);
    return verifySessionToken(cookies[SESSION_COOKIE_NAME], config, config.now());
  }

  function clientKey(req) {
    const forwarded = req.headers?.['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim()) {
      return forwarded.split(',')[0].trim();
    }
    return req.ip || req.socket?.remoteAddress || 'unknown';
  }

  function cleanupFailures(now) {
    if (failures.size < 500) return;
    for (const [key, entry] of failures) {
      if (entry.resetAt <= now) failures.delete(key);
    }
  }

  function getFailure(req, now) {
    const key = clientKey(req);
    const entry = failures.get(key);
    if (!entry) return { key, entry: null };
    if (entry.resetAt <= now) {
      failures.delete(key);
      return { key, entry: null };
    }
    return { key, entry };
  }

  function recordFailure(key, now) {
    const entry = failures.get(key);
    if (!entry || entry.resetAt <= now) {
      failures.set(key, { count: 1, resetAt: now + config.loginWindowMs });
    } else {
      entry.count += 1;
    }
    cleanupFailures(now);
  }

  function login(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    const now = config.now();
    const { key, entry } = getFailure(req, now);
    if (entry && entry.count >= config.maxLoginAttempts) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({
        error: `Too many failed sign-in attempts. Please try again in ${retryAfter} second${retryAfter === 1 ? '' : 's'}.`,
        errors: {},
      });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (!verifyCredentials(config, body.username, body.password)) {
      recordFailure(key, now);
      res.status(401).json({ error: 'Incorrect username or password.', errors: {} });
      return;
    }

    failures.delete(key);
    const token = createSessionToken(config.adminUsername, config, now);
    res.setHeader('Set-Cookie', buildSessionCookie(token, req, config));
    res.json({
      authenticated: true,
      username: config.adminUsername,
      expires_at: new Date(now + config.sessionTtlMs).toISOString(),
    });
  }

  function logout(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Set-Cookie', buildClearSessionCookie(req));
    res.json({ authenticated: false });
  }

  function sessionInfo(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    const session = getSession(req);
    if (!session) {
      res.json({ authenticated: false, username: null });
      return;
    }
    res.json({
      authenticated: true,
      username: session.username,
      expires_at: new Date(session.expires_at).toISOString(),
    });
  }

  function requireApiAuth(req, res, next) {
    const session = getSession(req);
    if (!session) {
      res.status(401).json({
        error: 'Authentication required. Please sign in.',
        code: 'AUTH_REQUIRED',
        errors: {},
      });
      return;
    }
    req.auth = session;
    next();
  }

  function requirePageAuth(req, res, next) {
    if (!getSession(req)) {
      res.setHeader('Cache-Control', 'no-store');
      let location = '/login';
      const accept = String(req.headers?.accept || '');
      const requested = String(req.originalUrl || req.url || '/');
      if (
        String(req.method || 'GET').toUpperCase() === 'GET' &&
        accept.includes('text/html') &&
        requested.startsWith('/') &&
        !requested.startsWith('//') &&
        requested !== '/'
      ) {
        location = `/login?next=${encodeURIComponent(requested)}`;
      }
      res.redirect(302, location);
      return;
    }
    next();
  }

  return {
    config,
    getSession,
    login,
    logout,
    sessionInfo,
    requireApiAuth,
    requirePageAuth,
  };
}

module.exports = {
  DEFAULT_ADMIN_USERNAME,
  DEFAULT_SESSION_DAYS,
  SESSION_COOKIE_NAME,
  resolveAuthConfig,
  verifyCredentials,
  createSessionToken,
  verifySessionToken,
  createAuthController,
};
