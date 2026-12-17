const express = require('express');
const {
  connectAndScanFolder,
  syncScanToDatabase,
  normalizePathKey,
} = require('../../shared/localFolderScanner');
const { syncSpecificFolderClientsAndJobs, refreshExistingJobsFromFilenames, addMonitorLog } = require('../../shared/pricingEngine');
const { setSetting } = require('../../shared/db');

const VALID_SORT_COLUMNS = {
  file_name: 'LOWER(file_name)',
  file_extension: 'LOWER(file_extension)',
  file_type: 'LOWER(file_type)',
  file_size: 'file_size',
  created_date: 'created_date',
  last_modified_date: 'last_modified_date',
  parent_folder_name: 'LOWER(parent_folder_name)',
};

function queryAuthorizedFolderData(db, rootRecord, query = {}) {
  const {
    search = '',
    fileType = 'ALL',
    folderPath = '',
    includeSubfolders = '1',
    sortBy = 'file_name',
    sortDir = 'asc',
  } = query;

  const folders = db.prepare(`
    SELECT *
    FROM scanned_folders
    WHERE root_id = ?
    ORDER BY depth ASC, LOWER(folder_name) ASC
  `).all(rootRecord.id);

  // Compute counts by file type for the whole connected root (or selected branch)
  const countsRows = db.prepare(`
    SELECT file_type, COUNT(*) AS cnt, COALESCE(SUM(file_size), 0) AS bytes
    FROM scanned_files
    WHERE root_id = ?
    GROUP BY file_type
  `).all(rootRecord.id);

  const countsByType = {
    Excel: 0,
    CSV: 0,
    PDF: 0,
    Word: 0,
    Images: 0,
    Videos: 0,
    'Other files': 0,
  };
  for (const row of countsRows) {
    countsByType[row.file_type] = row.cnt;
  }

  const clauses = ['root_id = ?'];
  const params = [rootRecord.id];

  if (fileType && fileType !== 'ALL') {
    clauses.push('file_type = ?');
    params.push(fileType);
  }

  if (folderPath) {
    const targetNorm = normalizePathKey(folderPath);
    if (includeSubfolders === '0') {
      clauses.push('parent_path = ?');
      params.push(targetNorm);
    } else {
      // Match direct children OR anything nested inside this folder
      const prefix = targetNorm.endsWith('\\') || targetNorm.endsWith('/') ? targetNorm : `${targetNorm}\\`;
      clauses.push('(parent_path = ? OR full_path_normalized LIKE ?)');
      params.push(targetNorm, `${prefix}%`);
    }
  }

  if (search && String(search).trim()) {
    const q = `%${String(search).trim().toLowerCase()}%`;
    clauses.push('(LOWER(file_name) LIKE ? OR LOWER(parent_folder_name) LIKE ? OR LOWER(full_path) LIKE ? OR LOWER(file_extension) LIKE ?)');
    params.push(q, q, q, q);
  }

  const sortCol = VALID_SORT_COLUMNS[sortBy] || VALID_SORT_COLUMNS.file_name;
  const dir = String(sortDir).toLowerCase() === 'desc' ? 'DESC' : 'ASC';

  const files = db.prepare(`
    SELECT *
    FROM scanned_files
    WHERE ${clauses.join(' AND ')}
    ORDER BY ${sortCol} ${dir}, LOWER(file_name) ASC
    LIMIT 5000
  `).all(...params);

  let parsedSummary = null;
  if (rootRecord.last_scan_summary) {
    try {
      parsedSummary = JSON.parse(rootRecord.last_scan_summary);
    } catch {
      parsedSummary = null;
    }
  }

  return {
    folder: {
      ...rootRecord,
      last_scan_summary: parsedSummary,
    },
    folders,
    files,
    countsByType,
  };
}

function createLocalFoldersRouter(db, broadcast) {
  const router = express.Router();

  router.get('/', (req, res) => {
    const rows = db.prepare(`
      SELECT * FROM authorized_folders
      WHERE is_authorized = 1
      ORDER BY updated_at DESC, id DESC
    `).all();

    const folders = rows.map((r) => {
      let parsedSummary = null;
      if (r.last_scan_summary) {
        try {
          parsedSummary = JSON.parse(r.last_scan_summary);
        } catch {
          parsedSummary = null;
        }
      }
      return { ...r, last_scan_summary: parsedSummary };
    });

    res.json({ folders });
  });

  router.post('/connect', (req, res) => {
    const { folder_path } = req.body || {};
    try {
      const result = connectAndScanFolder(db, folder_path);
      if (typeof broadcast === 'function') {
        broadcast({ type: 'local_folder_connected', folderId: result.folder.id });
      }
      const data = queryAuthorizedFolderData(db, result.folder, {});
      res.status(201).json({
        ...data,
        summary: result.summary,
      });
    } catch (err) {
      res.status(err.statusCode || 400).json({ error: err.message, code: err.code || 'SCAN_ERROR' });
    }
  });

  router.post('/:id/rescan', (req, res) => {
    const id = Number(req.params.id);
    const record = db.prepare('SELECT * FROM authorized_folders WHERE id = ?').get(id);
    if (!record || !record.is_authorized) {
      return res.status(403).json({ error: 'Folder not found or access is not authorized.' });
    }

    try {
      const result = syncScanToDatabase(db, record);
      if (typeof broadcast === 'function') {
        broadcast({ type: 'local_folder_rescanned', folderId: id });
      }
      const data = queryAuthorizedFolderData(db, result.folder, req.query || {});
      res.json({
        ...data,
        summary: result.summary,
      });
    } catch (err) {
      res.status(err.statusCode || 400).json({ error: err.message, code: err.code || 'RESCAN_ERROR' });
    }
  });

  router.get('/:id/data', (req, res) => {
    const id = Number(req.params.id);
    const record = db.prepare('SELECT * FROM authorized_folders WHERE id = ?').get(id);
    if (!record || !record.is_authorized) {
      return res.status(403).json({ error: 'Access denied: folder is not explicitly authorized.' });
    }

    res.json(queryAuthorizedFolderData(db, record, req.query));
  });

  router.post('/:id/sync-billing', (req, res) => {
    const id = Number(req.params.id);
    const record = db.prepare('SELECT * FROM authorized_folders WHERE id = ?').get(id);
    if (!record || !record.is_authorized) {
      return res.status(403).json({ error: 'Folder not found or access is not authorized.' });
    }

    try {
      const syncResult = syncSpecificFolderClientsAndJobs(db, record.root_path);
      refreshExistingJobsFromFilenames(db);
      if (req.body && req.body.set_as_watch_folder) {
        setSetting(db, 'watch_folder', record.root_path);
      }
      addMonitorLog(db, {
        eventType: 'scan',
        filePath: record.root_path,
        message: `Synced "${record.root_path}": ${syncResult.clientsTotal} client(s) (${syncResult.clientsCreated} new), ${syncResult.dateFoldersDetected} date/month folder(s), ${syncResult.created} new job(s).`,
      });
      if (typeof broadcast === 'function') {
        broadcast({ type: 'billing_synced', folderId: id, syncResult });
      }
      res.json({ syncResult, folder: record });
    } catch (err) {
      res.status(err.statusCode || 400).json({ error: err.message });
    }
  });

  router.delete('/:id', (req, res) => {
    const id = Number(req.params.id);
    const record = db.prepare('SELECT * FROM authorized_folders WHERE id = ?').get(id);
    if (!record) {
      return res.status(404).json({ error: 'Connected folder not found.' });
    }

    // Removes scanned metadata and revokes access in DB; never touches files on disk.
    db.prepare('DELETE FROM authorized_folders WHERE id = ?').run(id);
    if (typeof broadcast === 'function') {
      broadcast({ type: 'local_folder_disconnected', id });
    }
    res.json({ disconnected: true, id });
  });

  return router;
}

module.exports = {
  createLocalFoldersRouter,
  queryAuthorizedFolderData,
};
