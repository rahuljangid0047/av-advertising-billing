const fs = require('node:fs');
const path = require('node:path');
const { nowIso } = require('./db');

const FILE_TYPE_MAP = {
  Excel: new Set(['.xlsx', '.xls', '.xlsm', '.xlsb']),
  CSV: new Set(['.csv']),
  PDF: new Set(['.pdf']),
  Word: new Set(['.docx', '.doc']),
  Images: new Set([
    '.jpg',
    '.jpeg',
    '.png',
    '.gif',
    '.bmp',
    '.webp',
    '.svg',
    '.tif',
    '.tiff',
    '.ico',
    '.heic',
    '.heif',
  ]),
  Videos: new Set([
    '.mp4',
    '.mkv',
    '.avi',
    '.mov',
    '.wmv',
    '.flv',
    '.webm',
    '.m4v',
    '.3gp',
    '.mpeg',
    '.mpg',
  ]),
};

function classifyFileType(extension) {
  const ext = String(extension || '').toLowerCase();
  for (const [category, extSet] of Object.entries(FILE_TYPE_MAP)) {
    if (extSet.has(ext)) return category;
  }
  return 'Other files';
}

function normalizePathKey(p) {
  return path.resolve(p).toLowerCase();
}

function createScannerError(message, statusCode = 400, code = 'INVALID_PATH') {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

/**
 * Validates that a user-supplied Windows path is syntactically valid, exists on disk,
 * is a directory, and is readable without modifying anything.
 */
function validateWindowsFolderPath(inputPath) {
  if (typeof inputPath !== 'string') {
    throw createScannerError('Folder path must be a string.', 400, 'INVALID_PATH');
  }

  let trimmed = inputPath.trim().replace(/^["']+|["']+$/g, '');
  if (!trimmed || trimmed.includes('\0')) {
    throw createScannerError('Please enter a valid Windows folder path (e.g. D:\\Business Data).', 400, 'INVALID_PATH');
  }

  // Normalize bare drive letter like "D:" -> "D:\\"
  if (/^[a-zA-Z]:$/.test(trimmed)) {
    trimmed = `${trimmed}\\`;
  }

  // On Windows, require either a drive-letter path (C:\...) or UNC path (\\server\share...)
  if (process.platform === 'win32' && !/^[a-zA-Z]:[\\/]/.test(trimmed) && !/^\\\\[^\\]+\\[^\\]+/.test(trimmed)) {
    throw createScannerError(
      'Please enter a full Windows folder path starting with a drive letter (e.g. D:\\Business Data) or UNC share.',
      400,
      'INVALID_PATH'
    );
  }

  const resolved = path.resolve(trimmed);

  let stats;
  try {
    stats = fs.statSync(resolved);
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw createScannerError(`Folder does not exist: "${resolved}"`, 400, 'NOT_FOUND');
    }
    if (err.code === 'EACCES' || err.code === 'EPERM') {
      throw createScannerError(`Permission denied accessing: "${resolved}"`, 403, 'PERMISSION_DENIED');
    }
    throw createScannerError(`Cannot access "${resolved}": ${err.message}`, 400, err.code || 'ACCESS_ERROR');
  }

  if (!stats.isDirectory()) {
    throw createScannerError(`The specified path is a file, not a folder: "${resolved}"`, 400, 'NOT_A_DIRECTORY');
  }

  // Confirm read permission on root directory
  try {
    const dir = fs.opendirSync(resolved);
    dir.closeSync();
  } catch (err) {
    if (err.code === 'EACCES' || err.code === 'EPERM') {
      throw createScannerError(`Permission denied reading folder contents: "${resolved}"`, 403, 'PERMISSION_DENIED');
    }
    throw createScannerError(`Unable to open folder "${resolved}": ${err.message}`, 400, err.code || 'OPEN_ERROR');
  }

  return resolved;
}

function isPathInsideRoot(candidatePath, authorizedRootPath) {
  const resolvedCandidate = path.resolve(candidatePath);
  const resolvedRoot = path.resolve(authorizedRootPath);
  const rel = path.relative(resolvedRoot, resolvedCandidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function getFolderDisplayName(resolvedPath) {
  const base = path.basename(resolvedPath);
  if (base) return base;
  return resolvedPath; // Drive root like D:\
}

/**
 * Recursively walks an authorized root folder in strictly read-only mode.
 * Skips symlinks/junctions that loop and records permission errors per-subfolder without aborting.
 */
function walkAuthorizedDirectoryReadOnly(rootPath) {
  const resolvedRoot = path.resolve(rootPath);
  const rootStat = fs.statSync(resolvedRoot);
  const rootCreated = (rootStat.birthtime && rootStat.birthtime.getTime() > 0 ? rootStat.birthtime : rootStat.mtime).toISOString();
  const rootModified = rootStat.mtime.toISOString();

  const folders = [];
  const files = [];
  const errors = [];
  const seenFiles = new Set();
  const seenFolders = new Set();
  const visitedRealDirs = new Set();
  const erroredFolderPrefixes = [];

  try {
    visitedRealDirs.add(fs.realpathSync(resolvedRoot).toLowerCase());
  } catch {
    visitedRealDirs.add(resolvedRoot.toLowerCase());
  }

  const rootNorm = normalizePathKey(resolvedRoot);
  seenFolders.add(rootNorm);
  folders.push({
    folder_name: getFolderDisplayName(resolvedRoot),
    full_path: resolvedRoot,
    full_path_normalized: rootNorm,
    relative_path: '.',
    parent_path: '',
    parent_folder_name: '',
    depth: 0,
    created_date: rootCreated,
    last_modified_date: rootModified,
  });

  const queue = [{ dirPath: resolvedRoot, depth: 0 }];

  while (queue.length > 0) {
    const { dirPath, depth } = queue.shift();
    let entries;
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch (err) {
      errors.push({
        path: dirPath,
        code: err.code || 'READ_ERROR',
        message: err.message,
      });
      erroredFolderPrefixes.push(normalizePathKey(dirPath));
      continue;
    }

    for (const entry of entries) {
      const childPath = path.join(dirPath, entry.name);
      const childNorm = normalizePathKey(childPath);

      // Avoid symlink cycles
      if (entry.isSymbolicLink()) {
        continue;
      }

      let st;
      try {
        st = fs.lstatSync(childPath);
      } catch (err) {
        errors.push({
          path: childPath,
          code: err.code || 'STAT_ERROR',
          message: err.message,
        });
        continue;
      }

      if (st.isSymbolicLink()) {
        continue;
      }

      const createdIso = (st.birthtime && st.birthtime.getTime() > 0 ? st.birthtime : st.mtime).toISOString();
      const modifiedIso = st.mtime.toISOString();
      const rel = path.relative(resolvedRoot, childPath).split(path.sep).join('/');
      const parentFolderName = getFolderDisplayName(dirPath);

      if (st.isDirectory()) {
        let realKey = childNorm;
        try {
          realKey = fs.realpathSync(childPath).toLowerCase();
        } catch {
          // ignore
        }
        if (visitedRealDirs.has(realKey) || seenFolders.has(childNorm)) {
          continue;
        }
        visitedRealDirs.add(realKey);
        seenFolders.add(childNorm);

        folders.push({
          folder_name: entry.name,
          full_path: childPath,
          full_path_normalized: childNorm,
          relative_path: rel,
          parent_path: normalizePathKey(dirPath),
          parent_folder_name: parentFolderName,
          depth: depth + 1,
          created_date: createdIso,
          last_modified_date: modifiedIso,
        });

        queue.push({ dirPath: childPath, depth: depth + 1 });
      } else if (st.isFile()) {
        if (seenFiles.has(childNorm)) continue;
        seenFiles.add(childNorm);

        const ext = path.extname(entry.name).toLowerCase();
        const fileType = classifyFileType(ext);

        files.push({
          file_name: entry.name,
          file_extension: ext,
          file_type: fileType,
          file_size: st.size,
          created_date: createdIso,
          last_modified_date: modifiedIso,
          full_path: childPath,
          full_path_normalized: childNorm,
          relative_path: rel,
          parent_path: normalizePathKey(dirPath),
          parent_folder_name: parentFolderName,
          depth: depth + 1,
        });
      }
    }
  }

  return {
    folders,
    files,
    errors,
    erroredFolderPrefixes,
  };
}

function syncScanToDatabase(db, rootRecord) {
  if (!rootRecord || !rootRecord.is_authorized) {
    throw createScannerError('Access denied: folder is not explicitly authorized.', 403, 'UNAUTHORIZED_FOLDER');
  }

  const validRoot = validateWindowsFolderPath(rootRecord.root_path);
  const scan = walkAuthorizedDirectoryReadOnly(validRoot);
  const ts = nowIso();

  let added = 0;
  let modified = 0;
  let deleted = 0;
  let unchanged = 0;

  db.exec('BEGIN IMMEDIATE');
  try {
    // Sync folders
    const existingFolders = db.prepare(`
      SELECT id, full_path_normalized, folder_name, last_modified_date
      FROM scanned_folders WHERE root_id = ?
    `).all(rootRecord.id);
    const existingFolderMap = new Map(existingFolders.map((f) => [f.full_path_normalized, f]));
    const seenFolderSet = new Set();

    const insertFolder = db.prepare(`
      INSERT INTO scanned_folders (
        root_id, folder_name, full_path, full_path_normalized, relative_path,
        parent_path, parent_folder_name, depth, created_date, last_modified_date
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const updateFolder = db.prepare(`
      UPDATE scanned_folders
      SET folder_name = ?, relative_path = ?, parent_path = ?, parent_folder_name = ?,
          depth = ?, created_date = ?, last_modified_date = ?
      WHERE id = ?
    `);

    for (const folder of scan.folders) {
      seenFolderSet.add(folder.full_path_normalized);
      const ex = existingFolderMap.get(folder.full_path_normalized);
      if (!ex) {
        insertFolder.run(
          rootRecord.id,
          folder.folder_name,
          folder.full_path,
          folder.full_path_normalized,
          folder.relative_path,
          folder.parent_path,
          folder.parent_folder_name,
          folder.depth,
          folder.created_date,
          folder.last_modified_date
        );
      } else if (ex.last_modified_date !== folder.last_modified_date || ex.folder_name !== folder.folder_name) {
        updateFolder.run(
          folder.folder_name,
          folder.relative_path,
          folder.parent_path,
          folder.parent_folder_name,
          folder.depth,
          folder.created_date,
          folder.last_modified_date,
          ex.id
        );
      }
    }

    const deleteFolder = db.prepare('DELETE FROM scanned_folders WHERE id = ?');
    for (const ex of existingFolders) {
      if (!seenFolderSet.has(ex.full_path_normalized)) {
        const insideErrored = scan.erroredFolderPrefixes.some(
          (prefix) => ex.full_path_normalized.startsWith(prefix)
        );
        if (!insideErrored) {
          deleteFolder.run(ex.id);
        }
      }
    }

    // Sync files (prevents duplicates via UNIQUE(root_id, full_path_normalized))
    const existingFiles = db.prepare(`
      SELECT id, full_path_normalized, file_name, file_size, last_modified_date
      FROM scanned_files WHERE root_id = ?
    `).all(rootRecord.id);
    const existingFileMap = new Map(existingFiles.map((f) => [f.full_path_normalized, f]));
    const seenFileSet = new Set();

    const insertFile = db.prepare(`
      INSERT INTO scanned_files (
        root_id, file_name, file_extension, file_type, file_size,
        created_date, last_modified_date, full_path, full_path_normalized,
        relative_path, parent_path, parent_folder_name, depth, last_seen_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const updateFile = db.prepare(`
      UPDATE scanned_files
      SET file_name = ?, file_extension = ?, file_type = ?, file_size = ?,
          created_date = ?, last_modified_date = ?, relative_path = ?,
          parent_path = ?, parent_folder_name = ?, depth = ?, last_seen_at = ?
      WHERE id = ?
    `);

    for (const file of scan.files) {
      seenFileSet.add(file.full_path_normalized);
      const ex = existingFileMap.get(file.full_path_normalized);
      if (!ex) {
        insertFile.run(
          rootRecord.id,
          file.file_name,
          file.file_extension,
          file.file_type,
          file.file_size,
          file.created_date,
          file.last_modified_date,
          file.full_path,
          file.full_path_normalized,
          file.relative_path,
          file.parent_path,
          file.parent_folder_name,
          file.depth,
          ts
        );
        added += 1;
      } else if (
        ex.file_size !== file.file_size ||
        ex.last_modified_date !== file.last_modified_date ||
        ex.file_name !== file.file_name
      ) {
        updateFile.run(
          file.file_name,
          file.file_extension,
          file.file_type,
          file.file_size,
          file.created_date,
          file.last_modified_date,
          file.relative_path,
          file.parent_path,
          file.parent_folder_name,
          file.depth,
          ts,
          ex.id
        );
        modified += 1;
      } else {
        unchanged += 1;
      }
    }

    const deleteFile = db.prepare('DELETE FROM scanned_files WHERE id = ?');
    for (const ex of existingFiles) {
      if (!seenFileSet.has(ex.full_path_normalized)) {
        const insideErrored = scan.erroredFolderPrefixes.some(
          (prefix) => ex.full_path_normalized.startsWith(prefix)
        );
        if (!insideErrored) {
          deleteFile.run(ex.id);
          deleted += 1;
        }
      }
    }

    const totals = db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM scanned_folders WHERE root_id = ?) AS total_folders,
        COUNT(*) AS total_files,
        COALESCE(SUM(file_size), 0) AS total_size_bytes
      FROM scanned_files
      WHERE root_id = ?
    `).get(rootRecord.id, rootRecord.id);

    const summary = {
      added,
      modified,
      deleted,
      unchanged,
      totalFolders: totals.total_folders,
      totalFiles: totals.total_files,
      totalSizeBytes: totals.total_size_bytes,
      skippedCount: scan.errors.length,
      errors: scan.errors.slice(0, 50),
    };

    db.prepare(`
      UPDATE authorized_folders
      SET last_scanned_at = ?,
          total_folders = ?,
          total_files = ?,
          total_size_bytes = ?,
          skipped_count = ?,
          last_scan_summary = ?,
          updated_at = ?
      WHERE id = ?
    `).run(
      ts,
      totals.total_folders,
      totals.total_files,
      totals.total_size_bytes,
      scan.errors.length,
      JSON.stringify(summary),
      ts,
      rootRecord.id
    );

    db.exec('COMMIT');

    const updatedFolder = db.prepare('SELECT * FROM authorized_folders WHERE id = ?').get(rootRecord.id);
    return { folder: updatedFolder, summary };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    throw err;
  }
}

function connectAndScanFolder(db, inputPath) {
  const validRoot = validateWindowsFolderPath(inputPath);
  const normRoot = normalizePathKey(validRoot);
  const ts = nowIso();

  let record = db.prepare('SELECT * FROM authorized_folders WHERE root_path_normalized = ?').get(normRoot);
  if (!record) {
    const info = db.prepare(`
      INSERT INTO authorized_folders (
        root_path, root_path_normalized, display_name, is_authorized, created_at, updated_at
      ) VALUES (?, ?, ?, 1, ?, ?)
    `).run(validRoot, normRoot, getFolderDisplayName(validRoot), ts, ts);
    record = db.prepare('SELECT * FROM authorized_folders WHERE id = ?').get(info.lastInsertRowid);
  } else if (!record.is_authorized) {
    db.prepare('UPDATE authorized_folders SET is_authorized = 1, updated_at = ? WHERE id = ?').run(ts, record.id);
    record = db.prepare('SELECT * FROM authorized_folders WHERE id = ?').get(record.id);
  }

  return syncScanToDatabase(db, record);
}

module.exports = {
  FILE_TYPE_MAP,
  classifyFileType,
  normalizePathKey,
  validateWindowsFolderPath,
  isPathInsideRoot,
  walkAuthorizedDirectoryReadOnly,
  syncScanToDatabase,
  connectAndScanFolder,
};
