const express = require('express');
const fs = require('node:fs');
const { getAllSettings, setSetting } = require('../../shared/db');
const { scanDirectoryOnce } = require('../../agent/monitor');
const { addMonitorLog } = require('../../shared/pricingEngine');

function createMonitorRouter(db, { broadcast, sseClients, getWatcherStatus }) {
  const router = express.Router();

  router.get('/status', (req, res) => {
    const settings = getAllSettings(db);
    const logs = db.prepare(`
      SELECT * FROM monitor_logs ORDER BY id DESC LIMIT 60
    `).all();
    const watchFolder = settings.watch_folder || 'D:\\Printing Work';

    res.json({
      settings,
      watcher: typeof getWatcherStatus === 'function'
        ? getWatcherStatus()
        : { watching: false, watchFolder, folderExists: fs.existsSync(watchFolder) },
      logs,
    });
  });

  router.put('/settings', (req, res) => {
    const allowedKeys = [
      'watch_folder',
      'business_name',
      'business_tagline',
      'business_phone',
      'business_email',
      'business_address',
      'business_gstin',
      'invoice_prefix',
    ];
    const body = req.body || {};
    for (const key of allowedKeys) {
      if (body[key] !== undefined) {
        setSetting(db, key, String(body[key]).trim());
      }
    }

    const updated = getAllSettings(db);
    broadcast({ type: 'settings_updated', settings: updated });
    res.json({ settings: updated });
  });

  router.post('/scan', (req, res) => {
    const settings = getAllSettings(db);
    const watchFolder = (req.body && req.body.watch_folder) || settings.watch_folder || 'D:\\Printing Work';
    const summary = scanDirectoryOnce(db, watchFolder, { silentStructureSkip: true });

    if (summary.exists) {
      addMonitorLog(db, {
        eventType: 'scan',
        filePath: watchFolder,
        message: `Manual scan of "${watchFolder}": ${summary.scanned} files, ${summary.created} new job(s), ${summary.duplicateFormat} linked export(s).`,
      });
    } else {
      addMonitorLog(db, {
        eventType: 'error',
        filePath: watchFolder,
        message: `Watch folder not found: "${watchFolder}".`,
      });
    }

    broadcast({ type: 'scan_complete', summary });
    res.json({ summary, watchFolder });
  });

  router.post('/notify', (req, res) => {
    broadcast({ type: 'agent_event', payload: req.body || {} });
    res.json({ ok: true });
  });

  router.get('/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    res.write(`data: ${JSON.stringify({ type: 'connected', ts: new Date().toISOString() })}\n\n`);
    sseClients.add(res);

    const heartbeat = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(heartbeat);
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
    });
  });

  return router;
}

module.exports = createMonitorRouter;
