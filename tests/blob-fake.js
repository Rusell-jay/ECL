'use strict';

/**
 * In-memory stand-in for `@vercel/blob` used by the blob storage tests.
 * It mirrors the parts of the real SDK that ECL relies on: access modes,
 * ETag preconditions, conditional get (304), paginated list and delete.
 * No credentials or network access are needed.
 */
function createFakeBlobStore(options = {}) {
  let storeAccess = options.access || 'private';
  const listPageSize = options.listPageSize || 1000;
  const blobs = new Map();
  const ops = { get: 0, put: 0, list: 0, del: 0 };
  let etagCounter = 0;
  let beforePut = null;
  let putError = null;

  class BlobError extends Error {
    constructor(message) {
      super(`Vercel Blob: ${message}`);
      this.name = 'BlobError';
    }
  }
  class BlobAccessError extends BlobError {
    constructor() {
      super('Access denied');
      this.name = 'BlobAccessError';
    }
  }
  class BlobNotFoundError extends BlobError {
    constructor() {
      super('The requested blob does not exist');
      this.name = 'BlobNotFoundError';
    }
  }
  class BlobPreconditionFailedError extends BlobError {
    constructor() {
      super('Precondition failed: ETag mismatch.');
      this.name = 'BlobPreconditionFailedError';
    }
  }
  class BlobStoreNotFoundError extends BlobError {
    constructor() {
      super('Store not found');
      this.name = 'BlobStoreNotFoundError';
    }
  }
  class BlobServiceNotAvailable extends BlobError {
    constructor() {
      super('The blob service is currently not available. Please try again.');
      this.name = 'BlobServiceNotAvailable';
    }
  }
  class BlobServiceRateLimited extends BlobError {
    constructor(seconds) {
      super('Too many requests');
      this.name = 'BlobServiceRateLimited';
      this.retryAfter = seconds;
    }
  }
  class BlobUnknownError extends BlobError {
    constructor() {
      super('Unknown error');
      this.name = 'BlobUnknownError';
    }
  }

  function checkAccess(requestedAccess) {
    if ((requestedAccess || 'private') !== storeAccess) throw new BlobAccessError();
  }

  function meta(blob) {
    return {
      url: `https://fake-store.blob.vercel-storage.com/${blob.pathname}`,
      downloadUrl: `https://fake-store.blob.vercel-storage.com/${blob.pathname}?download=1`,
      pathname: blob.pathname,
      contentType: blob.contentType,
      contentDisposition: `attachment; filename="${blob.pathname}"`,
      cacheControl: 'public, max-age=60',
      size: blob.buffer.length,
      uploadedAt: blob.uploadedAt,
      etag: blob.etag,
    };
  }

  function setBlob(pathname, buffer, contentType) {
    etagCounter += 1;
    const blob = {
      pathname,
      buffer: Buffer.from(buffer),
      etag: `"etag-${etagCounter}"`,
      uploadedAt: new Date(),
      contentType: contentType || 'application/octet-stream',
    };
    blobs.set(pathname, blob);
    return blob;
  }

  const sdk = {
    BlobError,
    BlobAccessError,
    BlobNotFoundError,
    BlobPreconditionFailedError,
    BlobStoreNotFoundError,
    BlobServiceNotAvailable,
    BlobServiceRateLimited,
    BlobUnknownError,

    async put(pathname, body, putOptions = {}) {
      ops.put += 1;
      if (beforePut) await beforePut(pathname, putOptions);
      checkAccess(putOptions.access);
      if (putError) {
        const error = putError(pathname, putOptions);
        if (error) throw error;
      }
      const existing = blobs.get(pathname);
      if (putOptions.ifMatch !== undefined) {
        if (!existing || existing.etag !== putOptions.ifMatch) throw new BlobPreconditionFailedError();
      } else if (existing && !putOptions.allowOverwrite) {
        const error = new BlobError('Blob already exists');
        error.name = 'BlobAlreadyExistsError';
        throw error;
      }
      const buffer = Buffer.isBuffer(body) ? Buffer.from(body) : Buffer.from(body);
      const blob = setBlob(pathname, buffer, putOptions.contentType);
      return meta(blob);
    },

    async get(pathname, getOptions = {}) {
      ops.get += 1;
      checkAccess(getOptions.access);
      const blob = blobs.get(pathname);
      if (!blob) return null;
      if (getOptions.ifNoneMatch && getOptions.ifNoneMatch === blob.etag) {
        return {
          statusCode: 304,
          stream: null,
          headers: new Headers(),
          blob: { ...meta(blob), contentType: null, size: null },
        };
      }
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(blob.buffer));
          controller.close();
        },
      });
      return { statusCode: 200, stream, headers: new Headers(), blob: meta(blob) };
    },

    async head(pathname, headOptions = {}) {
      checkAccess(headOptions.access);
      const blob = blobs.get(pathname);
      if (!blob) throw new BlobNotFoundError();
      return meta(blob);
    },

    async list(listOptions = {}) {
      ops.list += 1;
      const prefix = listOptions.prefix || '';
      const matching = [...blobs.values()]
        .filter((blob) => blob.pathname.startsWith(prefix))
        .sort((a, b) => (a.pathname < b.pathname ? -1 : a.pathname > b.pathname ? 1 : 0));
      const start = listOptions.cursor ? Number(listOptions.cursor) : 0;
      const limit = Math.min(listOptions.limit || 1000, listPageSize);
      const page = matching.slice(start, start + limit);
      const next = start + page.length;
      const hasMore = next < matching.length;
      return {
        blobs: page.map(meta),
        hasMore,
        cursor: hasMore ? String(next) : undefined,
      };
    },

    async del(urls, delOptions = {}) {
      ops.del += 1;
      checkAccess(delOptions.access);
      const list = Array.isArray(urls) ? urls : [urls];
      for (const item of list) {
        const pathname = String(item).replace(/^https?:\/\/[^/]+\//, '');
        blobs.delete(pathname);
      }
    },
  };

  return {
    sdk,
    blobs,
    ops,
    get access() {
      return storeAccess;
    },
    setAccess(next) {
      storeAccess = next;
    },
    setBeforePut(fn) {
      beforePut = fn;
    },
    setPutError(fn) {
      putError = fn;
    },
    /** Seed/replace a blob directly (bypasses access checks and ETag preconditions). */
    putRaw(pathname, buffer, contentType) {
      return setBlob(pathname, buffer, contentType);
    },
  };
}

module.exports = { createFakeBlobStore };
