const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { getAllSettings, setSetting } = require('../../shared/db');
const { scanDirectoryOnce } = require('../../agent/monitor');
const { addMonitorLog, syncBrowserSelectedFiles } = require('../../shared/pricingEngine');

function openWindowsFolderDialog(initialPath) {
  return new Promise((resolve, reject) => {
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms | Out-Null',
      '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
      '$dialog.Description = "Select Monitored Printing Folder"',
      '$dialog.ShowNewFolderButton = $true',
      'if ($env:AV_INITIAL_FOLDER -and (Test-Path $env:AV_INITIAL_FOLDER)) { $dialog.SelectedPath = $env:AV_INITIAL_FOLDER }',
      '$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }',
      '$result = $dialog.ShowDialog($owner)',
      '$owner.Dispose()',
      'if ($result -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dialog.SelectedPath }',
    ].join('; ');

    execFile(
      'powershell.exe',
      ['-NoProfile', '-STA', '-Command', script],
      {
        timeout: 120000,
        windowsHide: false,
        env: {
          ...process.env,
          AV_INITIAL_FOLDER: initialPath && fs.existsSync(initialPath) ? initialPath : '',
        },
      },
      (err, stdout) => {
        if (err) {
          return reject(err);
        }
        const selected = String(stdout || '').trim();
        resolve(selected);
      }
    );
  });
}

function createMonitorRouter(db, { broadcast, sseClients, getWatcherStatus }) {
  const router = express.Router();

  router.get('/status', (req, res) => {
    const settings = getAllSettings(db);
    const logs = db.prepare(`
      SELECT * FROM monitor_logs ORDER BY id DESC LIMIT 60
    `).all();
    const watchFolder = settings.watch_folder || 'D:\\Printing Work';
    const isCloud = Boolean(process.env.VERCEL);
    const canBrowseLocal = process.platform === 'win32' && !isCloud;
    const baseWatcher = typeof getWatcherStatus === 'function'
      ? getWatcherStatus()
      : { watching: false, watchFolder, folderExists: fs.existsSync(watchFolder) };

    res.json({
      settings,
      runtime: {
        isCloud,
        platform: process.platform,
        canBrowseLocal,
      },
      watcher: {
        ...baseWatcher,
        watchFolder,
        folderExists: fs.existsSync(watchFolder),
      },
      logs,
    });
  });

  router.post('/browse-folder', async (req, res) => {
    if (process.platform !== 'win32' || process.env.VERCEL) {
      return res.status(400).json({
        code: 'CLOUD_ENV',
        error: 'Native Windows folder dialog is only available when running locally on Windows.',
      });
    }

    const settings = getAllSettings(db);
    const initialPath = (req.body && req.body.initial_path) || settings.watch_folder || '';

    try {
      const selectedPath = await openWindowsFolderDialog(initialPath);
      if (!selectedPath) {
        return res.json({ cancelled: true, path: '' });
      }
      setSetting(db, 'watch_folder', selectedPath);
      const updated = getAllSettings(db);
      broadcast({ type: 'settings_updated', settings: updated });
      res.json({ cancelled: false, path: selectedPath, settings: updated });
    } catch (err) {
      res.status(500).json({
        code: 'BROWSE_FAILED',
        error: err.message || 'Unable to open folder selection dialog.',
      });
    }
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
    const requestedFolder = req.body && req.body.watch_folder ? String(req.body.watch_folder).trim() : '';
    const watchFolder = requestedFolder || settings.watch_folder || 'D:\\Printing Work';
    const isCloud = Boolean(process.env.VERCEL);
    const summary = scanDirectoryOnce(db, watchFolder, { silentStructureSkip: true });

    if (summary.exists) {
      if (requestedFolder && requestedFolder !== settings.watch_folder) {
        setSetting(db, 'watch_folder', watchFolder);
        broadcast({ type: 'settings_updated', settings: getAllSettings(db) });
      }
      addMonitorLog(db, {
        eventType: 'scan',
        filePath: watchFolder,
        message: `Manual scan of "${watchFolder}": ${summary.scanned} files, ${summary.created} new job(s), ${summary.duplicateFormat} linked export(s).`,
      });
    } else {
      addMonitorLog(db, {
        eventType: 'error',
        filePath: watchFolder,
        message: isCloud
          ? `Cloud server cannot access PC path "${watchFolder}". Use Select Folder in the browser to scan.`
          : `Watch folder not found: "${watchFolder}".`,
      });
    }

    broadcast({ type: 'scan_complete', summary });
    res.json({ summary, watchFolder, isCloud });
  });

  router.post('/sync-browser-files', (req, res) => {
    const body = req.body || {};
    const files = Array.isArray(body.files) ? body.files : [];
    const directories = Array.isArray(body.directories) ? body.directories : [];
    const allowEmpty = Boolean(body.allowEmpty);
    const folderName = String(body.folderName || '').trim();
    const rawWatchFolder = String(body.watch_folder || folderName || '').trim();

    if (files.length === 0 && !allowEmpty) {
      return res.status(400).json({ error: 'Selected folder contains no files to scan.' });
    }

    const label = rawWatchFolder || folderName || 'Selected Folder';
    const summary = syncBrowserSelectedFiles(db, label, files, {
      folderName,
      directories,
      allowEmpty,
    });

    if (label) {
      setSetting(db, 'watch_folder', label);
    }

    const updated = getAllSettings(db);
    addMonitorLog(db, {
      eventType: 'scan',
      filePath: label,
      message: `Browser folder sync of "${label}": ${summary.scanned} supported file(s), ${summary.clientsTotal} client(s) (${summary.clientsCreated} new), ${summary.created} new job(s), ${summary.deleted} deleted, ${summary.duplicateFormat} linked export(s).`,
    });

    broadcast({ type: 'settings_updated', settings: updated });
    broadcast({ type: 'scan_complete', summary });
    res.json({ summary, watchFolder: updated.watch_folder, settings: updated });
  });

  router.post('/unsync', (req, res) => {
    const prevFolder = getAllSettings(db).watch_folder || '';
    let deletedJobs = 0;
    let deletedClients = 0;

    db.exec('BEGIN');
    try {
      const jobInfo = db.prepare(`
        DELETE FROM print_jobs
        WHERE id IN (SELECT DISTINCT job_id FROM job_files)
      `).run();
      deletedJobs = jobInfo.changes || 0;

      db.prepare(`
        DELETE FROM client_events
        WHERE id NOT IN (SELECT DISTINCT event_id FROM print_jobs WHERE event_id IS NOT NULL)
          AND id NOT IN (SELECT DISTINCT event_id FROM invoices WHERE event_id IS NOT NULL)
          AND id NOT IN (SELECT DISTINCT event_id FROM payments WHERE event_id IS NOT NULL)
      `).run();

      const clientInfo = db.prepare(`
        DELETE FROM clients
        WHERE id NOT IN (SELECT DISTINCT client_id FROM print_jobs)
          AND id NOT IN (SELECT DISTINCT client_id FROM invoices)
          AND id NOT IN (SELECT DISTINCT client_id FROM payments)
      `).run();
      deletedClients = clientInfo.changes || 0;

      setSetting(db, 'watch_folder', 'D:\\Printing Work');
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }

    const updated = getAllSettings(db);
    addMonitorLog(db, {
      eventType: 'deleted',
      filePath: prevFolder,
      message: `Removed synced folder "${prevFolder}": deleted ${deletedJobs} synced job(s) and ${deletedClients} empty client(s) from website.`,
    });

    broadcast({ type: 'settings_updated', settings: updated });
    broadcast({ type: 'scan_complete', summary: { unsynced: true, deletedJobs, deletedClients } });
    res.json({
      unsynced: true,
      deletedJobs,
      deletedClients,
      watchFolder: updated.watch_folder,
      settings: updated,
    });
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
