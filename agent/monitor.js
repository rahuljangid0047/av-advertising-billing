const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const chokidar = require('chokidar');
const { openDatabase, getSetting } = require('../shared/db');
const {
  processDetectedFile,
  processDeletedFile,
  processDeletedDirectory,
  addMonitorLog,
  syncSpecificFolderClientsAndJobs,
} = require('../shared/pricingEngine');
const { isIgnoredFile } = require('../shared/parser');

function walkFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath));
    } else if (entry.isFile() && !isIgnoredFile(fullPath)) {
      results.push(fullPath);
    }
  }
  return results;
}

function scanDirectoryOnce(db, watchRoot, { silentStructureSkip = true } = {}) {
  return syncSpecificFolderClientsAndJobs(db, watchRoot);
}

function notifyWebServer(serverUrl, payload) {
  try {
    const url = new URL('/api/monitor/notify', serverUrl);
    const data = JSON.stringify(payload);
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port || 80,
        path: url.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(data),
        },
        timeout: 1500,
      },
      (res) => {
        res.resume();
      }
    );
    req.on('error', () => {
      // Web server might be offline while agent runs in background; DB already has the update.
    });
    req.write(data);
    req.end();
  } catch {
    // Ignore malformed notify URL
  }
}

function createFolderWatcher({ db, watchFolderOverride, serverUrl, onProcessed }) {
  let activeWatcher = null;
  let currentWatchFolder = null;
  let retryTimer = null;
  let settingsPollTimer = null;
  let stopped = false;

  function resolveWatchFolder() {
    if (watchFolderOverride) return path.resolve(watchFolderOverride);
    return path.resolve(getSetting(db, 'watch_folder', 'D:\\Printing Work'));
  }

  function handleFile(filePath) {
    if (stopped || !currentWatchFolder) return;
    if (isIgnoredFile(filePath)) return;
    try {
      const result = processDetectedFile(db, currentWatchFolder, filePath);
      if (result.outcome === 'created' || result.outcome === 'duplicate_format') {
        if (typeof onProcessed === 'function') {
          onProcessed(result);
        }
        if (serverUrl) {
          notifyWebServer(serverUrl, {
            outcome: result.outcome,
            jobId: result.job ? result.job.id : null,
            clientId: result.client ? result.client.id : null,
            filePath,
          });
        }
      }
    } catch (err) {
      console.error(`[Monitor] Error processing ${filePath}:`, err.message);
      try {
        addMonitorLog(db, {
          eventType: 'error',
          filePath,
          message: `Processing error: ${err.message}`,
        });
      } catch {
        // ignore logging failure
      }
    }
  }

  async function startWatching(targetFolder) {
    if (activeWatcher) {
      await activeWatcher.close();
      activeWatcher = null;
    }

    currentWatchFolder = targetFolder;

    if (!fs.existsSync(targetFolder)) {
      console.warn(`[Monitor] Watch folder does not exist yet: ${targetFolder}. Retrying every 10s...`);
      return false;
    }

    console.log(`[Monitor] Scanning existing files in: ${targetFolder}`);
    const summary = scanDirectoryOnce(db, targetFolder);
    console.log(
      `[Monitor] Initial scan complete — scanned: ${summary.scanned}, new jobs: ${summary.created}, linked formats: ${summary.duplicateFormat}, already known: ${summary.duplicateFile}`
    );

    if ((summary.created > 0 || summary.duplicateFormat > 0) && serverUrl) {
      notifyWebServer(serverUrl, { outcome: 'scan', summary });
    }

    activeWatcher = chokidar.watch(targetFolder, {
      persistent: true,
      ignoreInitial: true,
      depth: 10,
      awaitWriteFinish: {
        stabilityThreshold: 1200,
        pollInterval: 200,
      },
      ignored: (p) => {
        const base = path.basename(p);
        return base.startsWith('~$') || base.startsWith('.');
      },
    });

    activeWatcher.on('add', (filePath) => handleFile(filePath));
    activeWatcher.on('unlink', (filePath) => {
      if (stopped) return;
      try {
        const res = processDeletedFile(db, filePath);
        if (res.outcome === 'job_deleted' || res.outcome === 'file_unlinked') {
          if (typeof onProcessed === 'function') onProcessed(res);
          if (serverUrl) {
            notifyWebServer(serverUrl, {
              outcome: res.outcome,
              jobId: res.jobId,
              clientId: res.clientId,
              filePath,
            });
          }
        }
      } catch (err) {
        console.error(`[Monitor] Error handling deleted file ${filePath}:`, err.message);
      }
    });
    activeWatcher.on('unlinkDir', (dirPath) => {
      if (stopped) return;
      try {
        const res = processDeletedDirectory(db, dirPath);
        if (res.deletedFiles > 0) {
          if (typeof onProcessed === 'function') onProcessed({ outcome: 'dir_deleted', ...res });
          if (serverUrl) {
            notifyWebServer(serverUrl, { outcome: 'dir_deleted', ...res, dirPath });
          }
        }
      } catch (err) {
        console.error(`[Monitor] Error handling deleted folder ${dirPath}:`, err.message);
      }
    });
    activeWatcher.on('error', (err) => {
      console.error('[Monitor] Watcher error:', err.message);
    });

    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      activeWatcher.once('ready', done);
      setTimeout(done, 3000);
    });

    console.log(`[Monitor] Live watching started on: ${targetFolder}`);
    return true;
  }

  async function syncWatchFolder() {
    if (stopped) return;
    const desired = resolveWatchFolder();
    if (desired !== currentWatchFolder || (!activeWatcher && fs.existsSync(desired))) {
      await startWatching(desired);
    }
  }

  async function start() {
    await syncWatchFolder();
    retryTimer = setInterval(() => {
      if (!activeWatcher && !stopped) {
        syncWatchFolder().catch((err) => console.error('[Monitor] Retry error:', err.message));
      }
    }, 10000);

    settingsPollTimer = setInterval(() => {
      if (!stopped && !watchFolderOverride) {
        syncWatchFolder().catch((err) => console.error('[Monitor] Sync error:', err.message));
      }
    }, 10000);
  }

  async function stop() {
    stopped = true;
    if (retryTimer) clearInterval(retryTimer);
    if (settingsPollTimer) clearInterval(settingsPollTimer);
    if (activeWatcher) {
      await activeWatcher.close();
      activeWatcher = null;
    }
  }

  return {
    start,
    stop,
    getStatus: () => ({
      watching: Boolean(activeWatcher),
      watchFolder: currentWatchFolder || resolveWatchFolder(),
      folderExists: fs.existsSync(currentWatchFolder || resolveWatchFolder()),
    }),
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  let watchOverride = process.env.AV_WATCH_FOLDER || null;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--watch' && args[i + 1]) {
      watchOverride = args[i + 1];
      i += 1;
    }
  }

  const serverUrl = process.env.AV_SERVER_URL || 'http://127.0.0.1:3000';
  const db = openDatabase();
  const watcher = createFolderWatcher({
    db,
    watchFolderOverride: watchOverride,
    serverUrl,
    onProcessed: (res) => {
      if (res.outcome === 'created') {
        console.log(
          `[Monitor] + Job #${res.job.id} [${res.job.status}] ${res.client.name} / ${res.event.name} / ${res.job.primary_filename} => ₹${res.job.total_amount}`
        );
      } else if (res.outcome === 'duplicate_format') {
        console.log(
          `[Monitor] ~ Linked export to Job #${res.job.id} (${res.client.name} / ${res.event.name}) — no duplicate bill`
        );
      }
    },
  });

  watcher.start().catch((err) => {
    console.error('[Monitor] Fatal startup error:', err);
    process.exit(1);
  });

  const shutdown = async () => {
    console.log('\n[Monitor] Shutting down...');
    await watcher.stop();
    db.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = {
  walkFiles,
  scanDirectoryOnce,
  createFolderWatcher,
};
