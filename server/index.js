const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const { openDatabase } = require('../shared/db');
const { refreshExistingJobsFromFilenames } = require('../shared/pricingEngine');
const { createFolderWatcher } = require('../agent/monitor');
const createRatesRouter = require('./routes/rates');
const createClientsRouter = require('./routes/clients');
const createJobsRouter = require('./routes/jobs');
const createInvoicesRouter = require('./routes/invoices');
const createDashboardRouter = require('./routes/dashboard');
const createMonitorRouter = require('./routes/monitor');
const { createLocalFoldersRouter } = require('./routes/localFolders');

function createApp(options = {}) {
  const db = options.db || openDatabase(options.dbPath);
  refreshExistingJobsFromFilenames(db);
  const app = express();
  const sseClients = new Set();

  function broadcast(event) {
    const payload = `data: ${JSON.stringify({ ...event, ts: new Date().toISOString() })}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  let watcher = null;
  if (options.embedMonitor) {
    watcher = createFolderWatcher({
      db,
      watchFolderOverride: options.watchFolderOverride,
      onProcessed: (result) => {
        broadcast({ type: 'job_detected', outcome: result.outcome });
      },
    });
  }

  // Detect external writes from the standalone Windows monitoring agent via SQLite data_version
  let dbPollTimer = null;
  if (!options.serverless) {
    let lastDataVersion = db.prepare('PRAGMA data_version').get().data_version;
    dbPollTimer = setInterval(() => {
      try {
        const currentVersion = db.prepare('PRAGMA data_version').get().data_version;
        if (currentVersion !== lastDataVersion) {
          lastDataVersion = currentVersion;
          if (sseClients.size > 0) {
            broadcast({ type: 'db_changed' });
          }
        }
      } catch {
        // Ignore if DB closed during shutdown
      }
    }, 1200);
    if (typeof dbPollTimer.unref === 'function') {
      dbPollTimer.unref();
    }
  }

  app.use(express.json({ limit: '5mb' }));

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, service: 'av-advertising-billing', timestamp: new Date().toISOString() });
  });

  app.use('/api/rates', createRatesRouter(db, broadcast));
  app.use('/api/clients', createClientsRouter(db, broadcast));
  app.use('/api/jobs', createJobsRouter(db, broadcast));
  app.use('/api/invoices', createInvoicesRouter(db, broadcast));
  app.use('/api/dashboard', createDashboardRouter(db));
  app.use('/api/local-folders', createLocalFoldersRouter(db, broadcast));
  app.use(
    '/api/monitor',
    createMonitorRouter(db, {
      broadcast,
      sseClients,
      getWatcherStatus: watcher ? () => watcher.getStatus() : null,
    })
  );

  // Serve built React frontend if present
  const clientDistDir = path.resolve(__dirname, '..', 'client', 'dist');
  if (fs.existsSync(clientDistDir)) {
    app.use(express.static(clientDistDir));
    app.get(/^(?!\/api\/).*/, (req, res) => {
      res.sendFile(path.join(clientDistDir, 'index.html'));
    });
  }

  app.use((err, req, res, next) => {
    console.error('[Server Error]', err);
    if (res.headersSent) return next(err);
    res.status(500).json({ error: err.message || 'Internal server error' });
  });

  async function close() {
    if (dbPollTimer) {
      clearInterval(dbPollTimer);
    }
    if (watcher) {
      await watcher.stop();
    }
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
    if (!options.db) {
      db.close();
    }
  }

  return { app, db, watcher, broadcast, close };
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const embedMonitor = process.env.AV_EMBED_MONITOR === '1';
  const instance = createApp({ embedMonitor });

  const server = instance.app.listen(port, () => {
    console.log(`[AV Advertising] Billing API & Website running at http://localhost:${port}`);
    if (instance.watcher) {
      instance.watcher.start().catch((err) => {
        console.error('[AV Advertising] Embedded monitor error:', err.message);
      });
    }
  });

  const shutdown = async () => {
    console.log('\n[AV Advertising] Shutting down server...');
    server.close();
    await instance.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createApp };
