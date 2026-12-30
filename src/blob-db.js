'use strict';

/**
 * Vercel Blob storage adapter for the ECL Excel database.
 *
 * Vercel Functions have a read-only filesystem and no persistent disk, so when
 * ECL runs on Vercel the master workbook lives in a Vercel Blob store instead
 * of `data/ECL-Database.xlsx`. The in-memory SQLite ledger is still rebuilt
 * from the workbook; Blob is the durable copy.
 *
 * Consistency model (serverless functions can scale to several instances):
 *   - `sync(store)` asks Blob for the workbook with `ifNoneMatch: <last ETag>`.
 *     A 304 means the cached ledger is current; a 200 re-imports the ledger
 *     from the downloaded workbook. If the workbook does not exist yet (or was
 *     removed), it is (re)created from the current in-memory ledger.
 *   - `save(bundle)` uploads the new workbook with `ifMatch: <last ETag>` so a
 *     concurrent write from another instance fails with a precondition error
 *     instead of silently overwriting newer data. The caller reloads and
 *     retries its mutation. After a successful write, the previous workbook
 *     version is copied to `backups/` (best effort, latest 20 kept).
 */

const crypto = require('node:crypto');
const path = require('node:path');
const { buildExcelBuffer } = require('./excel');
const {
  parseMasterWorkbookBuffer,
  BACKUP_LIMIT,
} = require('./excel-db');
const { currentMonth } = require('./dates');
const { AppError } = require('./errors');

const DEFAULT_BLOB_PATHNAME = 'ECL-Database.xlsx';
const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const VALID_ACCESS = new Set(['private', 'public']);
const BOOTSTRAP_ATTEMPTS = 3;
const MAX_BACKUP_PAGES = 50;

/** Thrown when another instance wrote the workbook first; the caller reloads and retries. */
class BlobPreconditionError extends Error {
  constructor(message = 'The Excel database was modified by another writer.') {
    super(message);
    this.name = 'BlobPreconditionError';
    this.code = 'ECL_BLOB_PRECONDITION';
  }
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function pad3(n) {
  return String(n).padStart(3, '0');
}

/** UTC timestamp used in backup pathnames; lexicographic order is chronological. */
function timestampSlug(date = new Date()) {
  return (
    `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}-` +
    `${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}${pad3(date.getUTCMilliseconds())}`
  );
}

function normalizePathname(value) {
  const cleaned = String(value ?? '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = cleaned.split('/');
  if (!cleaned || parts.some((part) => !part || part === '.' || part === '..')) {
    throw new AppError(
      `Invalid Vercel Blob pathname "${value}". Use a file path such as "${DEFAULT_BLOB_PATHNAME}".`,
      503,
    );
  }
  return cleaned;
}

function loadBlobSdk() {
  try {
    // Required lazily so local file / Docker deployments never load the SDK.
    return require('@vercel/blob');
  } catch (error) {
    throw new AppError(
      `Vercel Blob support needs the "@vercel/blob" package (${error?.message || error}). Run "npm install" and redeploy.`,
      503,
    );
  }
}

/** Read a Web ReadableStream / Node stream from `@vercel/blob`'s get() into a Buffer. */
async function readStreamToBuffer(stream) {
  if (!stream) return Buffer.alloc(0);
  if (typeof stream.getReader === 'function') {
    const reader = stream.getReader();
    const chunks = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  }
  if (typeof stream[Symbol.asyncIterator] === 'function') {
    const chunks = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
  }
  if (typeof stream.arrayBuffer === 'function') {
    return Buffer.from(await stream.arrayBuffer());
  }
  throw new Error('Unsupported response stream from Vercel Blob.');
}

/**
 * Create a Vercel Blob database adapter.
 *
 * @param {object} [options]
 * @param {object} [options.sdk] Inject the `@vercel/blob` module (tests).
 * @param {string} [options.pathname] Blob pathname of the master workbook.
 * @param {'private'|'public'} [options.access] Must match the Blob store's access mode.
 * @param {number} [options.keepBackups] Number of backup workbooks kept (default 20).
 * @param {() => Date} [options.now] Clock (tests).
 * @param {{warn: Function}} [options.logger] Logger for best-effort backup warnings.
 */
function createBlobDatabase(options = {}) {
  const sdk = options.sdk || loadBlobSdk();
  const access = String(options.access ?? 'private').trim().toLowerCase() || 'private';
  if (!VALID_ACCESS.has(access)) {
    throw new AppError(
      `Invalid ECL_BLOB_ACCESS value "${options.access}". Use "private" (recommended) or "public" to match the Blob store's access mode.`,
      503,
    );
  }
  const pathname = normalizePathname(options.pathname ?? DEFAULT_BLOB_PATHNAME);
  const fileName = path.posix.basename(pathname);
  const folder = path.posix.dirname(pathname);
  const base = fileName.replace(/\.xlsx$/i, '');
  const backupDir = folder === '.' ? 'backups' : `${folder}/backups`;
  const backupPrefix = `${backupDir}/${base}-`;
  const secretPathname =
    folder === '.' ? 'ECL-Session-Secret.txt' : `${folder}/ECL-Session-Secret.txt`;
  const keepBackups =
    Number.isInteger(options.keepBackups) && options.keepBackups >= 0
      ? options.keepBackups
      : BACKUP_LIMIT;
  const now = typeof options.now === 'function' ? options.now : () => new Date();
  const logger = options.logger === undefined ? console : options.logger;

  // Last known remote state. `etag` is the optimistic-concurrency token;
  // `cachedBuffer` is the workbook the in-memory ledger was built from.
  let etag = null;
  let cachedBuffer = null;

  function isError(error, className) {
    if (!error) return false;
    const Ctor = sdk?.[className];
    if (typeof Ctor === 'function' && error instanceof Ctor) return true;
    return error.name === className || error.code === className;
  }

  function isPrecondition(error) {
    if (!error) return false;
    if (error instanceof BlobPreconditionError) return true;
    if (isError(error, 'BlobPreconditionFailedError')) return true;
    const text = `${error.name || ''} ${error.message || ''}`;
    return /precondition/i.test(text) && /etag|match/i.test(text);
  }

  function isAlreadyExists(error) {
    const text = `${error?.name || ''} ${error?.message || ''} ${error?.code || ''}`;
    return /already_exists|already exists|blob_already_exists/i.test(text);
  }

  function mapBlobError(error, action, subject = 'the Excel database') {
    if (error instanceof AppError) return error;
    const detail = error?.message || String(error || 'Unknown error');
    const isSecret = subject !== 'the Excel database';
    const doing =
      action === 'save'
        ? `save ${subject} to Vercel Blob`
        : action === 'create'
          ? `create ${subject} in Vercel Blob`
          : `read ${subject} from Vercel Blob`;
    const notSaved =
      action === 'save' ? (isSecret ? ' Sign-in is unavailable.' : ' Your change was not saved.') : '';

    const accessProblem =
      isError(error, 'BlobAccessError') ||
      isError(error, 'BlobStoreNotFoundError') ||
      isError(error, 'BlobStoreSuspendedError') ||
      isError(error, 'BlobClientTokenExpiredError') ||
      isError(error, 'BlobContentTypeNotAllowedError') ||
      isError(error, 'BlobPathnameMismatchError') ||
      /oidc is enabled for this project|not allowed to access|access denied|forbidden|failed to fetch blob:\s*(401|403)\b/i.test(
        detail,
      );
    if (accessProblem) {
      return new AppError(
        `Vercel Blob refused access while trying to ${doing}. Check that a Blob store is connected to this Vercel project (Storage tab), that it uses Private access, and that ECL_BLOB_ACCESS matches the store's access mode (currently "${access}"; set ECL_BLOB_ACCESS=public if your store is Public).${notSaved} (${detail})`,
        503,
      );
    }

    if (
      /no blob credentials|no read-write token|oidcToken was passed|BLOB_STORE_ID|VERCEL_OIDC_TOKEN|BLOB_READ_WRITE_TOKEN/i.test(
        detail,
      )
    ) {
      return new AppError(
        `Vercel Blob is not configured while trying to ${doing}. Connect a Blob store to this Vercel project (Storage tab) and redeploy, or set BLOB_READ_WRITE_TOKEN.${notSaved} (${detail})`,
        503,
      );
    }

    if (
      isError(error, 'BlobServiceNotAvailable') ||
      isError(error, 'BlobServiceRateLimited') ||
      isError(error, 'BlobRequestAbortedError') ||
      error?.name === 'BlobServiceRateLimited' ||
      /service is currently not available|too many requests/i.test(detail)
    ) {
      const retryAfter = Number.isFinite(error?.retryAfter) ? ` Try again in ${error.retryAfter} seconds.` : '';
      return new AppError(
        `Vercel Blob is temporarily unavailable while trying to ${doing}. Please try again.${retryAfter}${notSaved} (${detail})`,
        503,
      );
    }

    return new AppError(
      `Could not ${doing}${detail ? ` (${detail})` : ''}.${notSaved}`,
      500,
    );
  }

  async function parseRemoteWorkbook(buffer) {
    try {
      return await parseMasterWorkbookBuffer(buffer, fileName);
    } catch (error) {
      throw new AppError(
        `The workbook stored in Vercel Blob at "${pathname}" could not be used: ${error.message} The ledger was not changed. Restore a valid workbook from the "${backupDir}/" folder in the Blob store.`,
        500,
      );
    }
  }

  /**
   * Create the remote workbook when the Blob store has none yet:
   *  - re-upload the cached workbook if this instance already had one, or
   *  - build a fresh workbook from the current (empty) ledger.
   * Uploads never overwrite (`allowOverwrite: false`); if another instance
   * wins the race, its workbook is downloaded and imported instead.
   */
  async function bootstrap(store) {
    let buffer = cachedBuffer;
    if (!buffer) {
      try {
        buffer = await buildExcelBuffer(store.getExportBundle(currentMonth()));
      } catch (error) {
        throw new AppError(
          `Could not build the initial Excel workbook for Vercel Blob${error?.message ? ` (${error.message})` : ''}.`,
          500,
        );
      }
    }

    let lastError = null;
    for (let attempt = 0; attempt < BOOTSTRAP_ATTEMPTS; attempt += 1) {
      try {
        const result = await sdk.put(pathname, buffer, {
          access,
          addRandomSuffix: false,
          allowOverwrite: false,
          contentType: XLSX_CONTENT_TYPE,
          cacheControlMaxAge: 60,
        });
        cachedBuffer = buffer;
        etag = result?.etag ?? null;
        return { changed: false, initialized: true };
      } catch (error) {
        lastError = error;
        // Either another instance created the workbook between our read and
        // write, or the upload failed. Check whether a remote workbook exists.
        let existing;
        try {
          existing = await sdk.get(pathname, { access, useCache: false });
        } catch {
          throw mapBlobError(error, 'create');
        }
        if (existing && existing.statusCode === 200 && existing.stream) {
          let remoteBuffer;
          try {
            remoteBuffer = await readStreamToBuffer(existing.stream);
          } catch (readError) {
            throw mapBlobError(readError, 'read');
          }
          const workbook = await parseRemoteWorkbook(remoteBuffer);
          cachedBuffer = remoteBuffer;
          etag = existing.blob?.etag ?? null;
          if (typeof store?.importData === 'function') store.importData(workbook);
          return { changed: true, initialized: true, workbook };
        }
        // No remote workbook yet: retry the create (transient failure).
      }
    }
    throw mapBlobError(lastError, 'create');
  }

  /**
   * Bring the in-memory ledger up to date with the remote workbook.
   *
   * @returns {Promise<{changed: boolean, initialized: boolean, workbook?: object}>}
   */
  async function sync(store) {
    let result;
    try {
      const getOptions = { access, useCache: false };
      if (etag) getOptions.ifNoneMatch = etag;
      result = await sdk.get(pathname, getOptions);
    } catch (error) {
      throw mapBlobError(error, 'read');
    }

    if (result == null) {
      // Remote workbook missing: create/re-upload it from this ledger.
      return bootstrap(store);
    }

    if (result.statusCode === 304) {
      if (result.blob?.etag) etag = result.blob.etag;
      return { changed: false, initialized: false };
    }

    if (result.statusCode !== 200 || !result.stream) {
      throw new AppError(
        `Unexpected response from Vercel Blob while reading "${pathname}" (HTTP ${result.statusCode}). The ledger was not changed.`,
        502,
      );
    }

    const remoteEtag = result.blob?.etag ?? null;
    if (etag && remoteEtag && remoteEtag === etag) {
      return { changed: false, initialized: false };
    }

    let buffer;
    try {
      buffer = await readStreamToBuffer(result.stream);
    } catch (error) {
      throw mapBlobError(error, 'read');
    }
    const workbook = await parseRemoteWorkbook(buffer);
    etag = remoteEtag;
    cachedBuffer = buffer;
    if (typeof store?.importData === 'function') store.importData(workbook);
    return { changed: true, initialized: false, workbook };
  }

  async function uploadBackup(buffer) {
    const stamp = timestampSlug(now());
    const suffix = crypto.randomBytes(3).toString('hex');
    const backupPathname = `${backupPrefix}${stamp}-${suffix}.xlsx`;
    await sdk.put(backupPathname, buffer, {
      access,
      addRandomSuffix: false,
      allowOverwrite: false,
      contentType: XLSX_CONTENT_TYPE,
      cacheControlMaxAge: 60,
    });
    return backupPathname;
  }

  async function pruneBackups() {
    const all = [];
    let cursor;
    for (let page = 0; page < MAX_BACKUP_PAGES; page += 1) {
      const listed = await sdk.list({ prefix: backupPrefix, cursor, limit: 1000 });
      for (const blob of listed?.blobs || []) all.push(blob);
      if (!listed?.hasMore || !listed.cursor) break;
      cursor = listed.cursor;
    }
    all.sort((a, b) => (a.pathname < b.pathname ? -1 : a.pathname > b.pathname ? 1 : 0));
    const excess = all.slice(0, Math.max(0, all.length - keepBackups));
    if (excess.length) {
      await sdk.del(excess.map((blob) => blob.pathname));
    }
    return { total: all.length, deleted: excess.length };
  }

  /**
   * Upload a new workbook version with an ETag precondition.
   * Throws BlobPreconditionError if another writer got there first.
   *
   * @param {object} bundle Export bundle from `store.getExportBundle(month)`.
   */
  async function save(bundle) {
    let buffer;
    try {
      buffer = await buildExcelBuffer(bundle);
    } catch (error) {
      throw new AppError(
        `Could not build the Excel workbook${error?.message ? ` (${error.message})` : ''}. Your change was not saved.`,
        500,
      );
    }

    const hadRemoteVersion = Boolean(etag);
    const previousBuffer = cachedBuffer;
    const putOptions = {
      access,
      addRandomSuffix: false,
      contentType: XLSX_CONTENT_TYPE,
      cacheControlMaxAge: 60,
    };
    if (etag) {
      putOptions.ifMatch = etag;
      putOptions.allowOverwrite = true;
    } else {
      putOptions.allowOverwrite = false;
    }

    let result;
    try {
      result = await sdk.put(pathname, buffer, putOptions);
    } catch (error) {
      if (isPrecondition(error)) throw new BlobPreconditionError();
      if (!etag && isAlreadyExists(error)) throw new BlobPreconditionError();
      throw mapBlobError(error, 'save');
    }

    cachedBuffer = buffer;
    if (result?.etag) etag = result.etag;

    let backup = null;
    if (hadRemoteVersion && previousBuffer && !previousBuffer.equals(buffer)) {
      try {
        backup = await uploadBackup(previousBuffer);
        await pruneBackups();
      } catch (error) {
        // Backups are a safety net; never fail the actual save because of them.
        if (typeof logger?.warn === 'function') {
          logger.warn(`  Vercel Blob backup warning: ${error?.message || error}`);
        }
      }
    }

    return { etag, bytes: buffer.length, backup, saved_at: now().toISOString() };
  }

  /**
   * Load the session-signing secret shared by all serverless instances, or
   * create it once in the Blob store. Keeping it out of the (public) source
   * tree and the workbook lets sessions stay valid across instances/restarts
   * without exposing a forgeable signing key.
   */
  async function getOrCreateSessionSecret() {
    if (access !== 'private') {
      throw new AppError(
        'The Vercel Blob store is configured for public access, so the session-signing secret cannot be stored in it. Set ECL_SESSION_SECRET to a private random value of at least 32 characters, or connect a Private Blob store.',
        503,
      );
    }

    async function readSecret() {
      let result;
      try {
        result = await sdk.get(secretPathname, { access, useCache: false });
      } catch (error) {
        throw mapBlobError(error, 'read', 'the session secret');
      }
      if (result == null) return null;
      if (result.statusCode !== 200 || !result.stream) {
        throw new AppError(
          `Unexpected response from Vercel Blob while reading "${secretPathname}" (HTTP ${result.statusCode}). Sign-in is unavailable.`,
          502,
        );
      }
      let text;
      try {
        text = (await readStreamToBuffer(result.stream)).toString('utf8').trim();
      } catch (error) {
        throw mapBlobError(error, 'read', 'the session secret');
      }
      if (!/^[0-9a-f]{64,256}$/i.test(text)) {
        throw new AppError(
          `The session secret stored in Vercel Blob at "${secretPathname}" is invalid. Delete that blob and redeploy to generate a new one.`,
          500,
        );
      }
      return text.toLowerCase();
    }

    const existing = await readSecret();
    if (existing) return existing;

    const generated = crypto.randomBytes(48).toString('hex');
    try {
      await sdk.put(secretPathname, Buffer.from(generated, 'utf8'), {
        access,
        addRandomSuffix: false,
        allowOverwrite: false,
        contentType: 'text/plain; charset=utf-8',
        cacheControlMaxAge: 60,
      });
      return generated;
    } catch (error) {
      // Another instance may have created the secret between read and write.
      let raced = null;
      try {
        raced = await readSecret();
      } catch {
        /* report the original create failure below */
      }
      if (raced) return raced;
      throw mapBlobError(error, 'create', 'the session secret');
    }
  }

  /** Forget the cached ETag so the next sync() re-reads the remote workbook. */
  function invalidate() {
    etag = null;
  }

  return {
    kind: 'vercel-blob',
    pathname,
    fileName,
    access,
    backupDir,
    backupPrefix,
    secretPathname,
    keepBackups,
    sync,
    save,
    invalidate,
    getOrCreateSessionSecret,
    get etag() {
      return etag;
    },
    get cachedSize() {
      return cachedBuffer ? cachedBuffer.length : 0;
    },
  };
}

module.exports = {
  DEFAULT_BLOB_PATHNAME,
  XLSX_CONTENT_TYPE,
  BlobPreconditionError,
  createBlobDatabase,
  // exported for tests
  timestampSlug,
  normalizePathname,
};
