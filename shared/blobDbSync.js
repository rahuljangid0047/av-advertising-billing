const fs = require('node:fs');
const path = require('node:path');
const { DEFAULT_DB_PATH } = require('./db');

const DEFAULT_BLOB_PATHNAME = 'av-advertising/av_advertising.db';

function isBlobSyncEnabled() {
  return Boolean(
    process.env.VERCEL &&
      (process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID)
  );
}

async function readStreamToBuffer(stream) {
  if (!stream) return Buffer.alloc(0);
  if (Buffer.isBuffer(stream)) return stream;
  return Buffer.from(await new Response(stream).arrayBuffer());
}

function unlinkSidecars(dbPath) {
  for (const suffix of ['-wal', '-shm']) {
    try {
      fs.rmSync(`${dbPath}${suffix}`, { force: true });
    } catch {
      // ignore
    }
  }
}

function createServerlessAppHandler({
  createAppFn,
  dbPath = DEFAULT_DB_PATH,
  pathname = DEFAULT_BLOB_PATHNAME,
  blobSdk = null,
  enableBlobSync = isBlobSyncEnabled(),
  minCheckIntervalMs = 400,
} = {}) {
  let instance = null;
  let cachedEtag = null;
  let lastVerifiedAt = 0;
  let mutex = Promise.resolve();

  function resolveBlobSdk() {
    if (blobSdk) return blobSdk;
    return require('@vercel/blob');
  }

  function ensureInstance() {
    if (!instance) {
      instance = createAppFn({ embedMonitor: false, serverless: true, dbPath });
    }
    return instance;
  }

  async function closeInstance() {
    if (instance) {
      await instance.close();
      instance = null;
    }
  }

  async function pushSnapshotToBlob() {
    if (!enableBlobSync || !instance) return;
    const sdk = resolveBlobSdk();
    const snapshotPath = `${dbPath}.snapshot.${Date.now()}`;
    try {
      fs.rmSync(snapshotPath, { force: true });
      const escaped = snapshotPath.replace(/'/g, "''");
      instance.db.exec(`VACUUM INTO '${escaped}'`);
      const buf = fs.readFileSync(snapshotPath);
      const putRes = await sdk.put(pathname, buf, {
        access: 'private',
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: 'application/x-sqlite3',
      });
      if (putRes && putRes.etag) {
        cachedEtag = putRes.etag;
      } else if (typeof sdk.head === 'function') {
        try {
          const meta = await sdk.head(putRes?.url || pathname);
          cachedEtag = meta?.etag || null;
        } catch {
          cachedEtag = null;
        }
      } else {
        cachedEtag = null;
      }
      lastVerifiedAt = Date.now();
    } finally {
      try {
        fs.rmSync(snapshotPath, { force: true });
      } catch {
        // ignore cleanup failure
      }
    }
  }

  async function syncDownBeforeRequest(forceCheck = false) {
    if (!enableBlobSync) {
      return ensureInstance();
    }

    const now = Date.now();
    if (!forceCheck && instance && fs.existsSync(dbPath) && now - lastVerifiedAt < minCheckIntervalMs) {
      return instance;
    }

    const sdk = resolveBlobSdk();
    const canUseEtag = Boolean(cachedEtag && fs.existsSync(dbPath));
    let getRes = null;

    try {
      getRes = await sdk.get(pathname, {
        access: 'private',
        useCache: false,
        ifNoneMatch: canUseEtag ? cachedEtag : undefined,
      });
    } catch (err) {
      const msg = String(err?.message || '');
      if (err?.name === 'BlobNotFoundError' || /not\s*found/i.test(msg)) {
        getRes = null;
      } else {
        throw err;
      }
    }

    if (!getRes) {
      const inst = ensureInstance();
      await pushSnapshotToBlob();
      return inst;
    }

    if (getRes.statusCode === 304) {
      lastVerifiedAt = Date.now();
      return ensureInstance();
    }

    if (getRes.statusCode === 200) {
      const buf = await readStreamToBuffer(getRes.stream);
      if (buf.length > 0) {
        await closeInstance();
        const dir = path.dirname(dbPath);
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
        }
        const tempDownload = `${dbPath}.download.${Date.now()}`;
        fs.writeFileSync(tempDownload, buf);
        unlinkSidecars(dbPath);
        fs.renameSync(tempDownload, dbPath);
        cachedEtag = getRes.blob?.etag || null;
        lastVerifiedAt = Date.now();
      }
      return ensureInstance();
    }

    return ensureInstance();
  }

  function runExpressAndPersist(inst, req, res, isMutation) {
    return new Promise((resolve) => {
      if (!isMutation || !enableBlobSync) {
        res.once('finish', resolve);
        res.once('close', resolve);
        inst.app(req, res);
        return;
      }

      const origWrite = res.write.bind(res);
      const origEnd = res.end.bind(res);
      const chunks = [];
      let endHandled = false;

      res.write = (chunk, encoding, cb) => {
        if (chunk !== undefined && chunk !== null) {
          chunks.push(
            Buffer.isBuffer(chunk)
              ? chunk
              : Buffer.from(String(chunk), typeof encoding === 'string' ? encoding : 'utf8')
          );
        }
        if (typeof encoding === 'function') encoding();
        else if (typeof cb === 'function') cb();
        return true;
      };

      res.end = (chunk, encoding, cb) => {
        if (endHandled) return res;
        endHandled = true;

        if (chunk !== undefined && chunk !== null && typeof chunk !== 'function') {
          chunks.push(
            Buffer.isBuffer(chunk)
              ? chunk
              : Buffer.from(String(chunk), typeof encoding === 'string' ? encoding : 'utf8')
          );
        }
        const doneCb =
          typeof chunk === 'function' ? chunk : typeof encoding === 'function' ? encoding : cb;

        const finishResponse = () => {
          const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
          res.write = origWrite;
          res.end = origEnd;
          res.once('finish', resolve);
          res.once('close', resolve);
          if (body !== undefined) {
            origEnd(body, doneCb);
          } else {
            origEnd(doneCb);
          }
        };

        if (res.statusCode < 400) {
          pushSnapshotToBlob().then(finishResponse, (err) => {
            console.error('[BlobSync] Snapshot upload failed:', err);
            finishResponse();
          });
        } else {
          finishResponse();
        }
        return res;
      };

      inst.app(req, res);
    });
  }

  function handleRequest(req, res) {
    const task = mutex.then(async () => {
      const method = String(req.method || 'GET').toUpperCase();
      const isMutation = !['GET', 'HEAD', 'OPTIONS'].includes(method);
      const reqUrl = String(req.url || '');

      if (method === 'GET' && reqUrl.startsWith('/api/health')) {
        const inst = ensureInstance();
        return runExpressAndPersist(inst, req, res, false);
      }

      const inst = await syncDownBeforeRequest(isMutation);
      return runExpressAndPersist(inst, req, res, isMutation);
    });

    mutex = task.catch((err) => {
      console.error('[BlobSync] Request error:', err);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: err?.message || 'Database sync error' }));
      }
    });

    return task;
  }

  return {
    handleRequest,
    close: closeInstance,
  };
}

module.exports = {
  createServerlessAppHandler,
  isBlobSyncEnabled,
};
