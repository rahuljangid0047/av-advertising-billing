const fs = require('node:fs');
const path = require('node:path');
const { normalizeText, nowIso, todayDate, getSetting } = require('./db');
const {
  DEFAULT_KNOWN_MATERIALS,
  isIgnoredFile,
  normalizeMaterial,
  tokenizeStem,
  findMaterialMatches,
  parseRelativeJobPath,
  parseJobFilename,
  parseDateMonthFolder,
  parseJpgJobFilename,
} = require('./parser');
const { getCanonicalMaterialType, getParentMaterial } = require('./materialCatalog');

function roundCurrency(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function calculateJobTotals({ width, height, quantity, pricingMethod, rate }) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  const q = Number(quantity) || 0;
  const r = Number(rate) || 0;
  const areaSqft = w > 0 && h > 0 && q > 0 ? roundCurrency(w * h * q) : 0;

  let totalAmount = 0;
  if (q > 0 && r >= 0) {
    if (pricingMethod === 'Per Square Foot') {
      totalAmount = w > 0 && h > 0 ? roundCurrency(w * h * q * r) : 0;
    } else if (pricingMethod === 'Per Sheet' || pricingMethod === 'Per Piece') {
      totalAmount = roundCurrency(q * r);
    }
  }

  return { areaSqft, totalAmount };
}

function runInTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback errors
    }
    throw err;
  }
}

function ensureClientAndEvent(db, clientName, eventName, ts, eventDate = null) {
  const clientNorm = normalizeText(clientName);
  let client = db.prepare('SELECT * FROM clients WHERE name_normalized = ?').get(clientNorm);
  if (!client) {
    const info = db.prepare(`
      INSERT INTO clients (name, name_normalized, created_at, updated_at)
      VALUES (?, ?, ?, ?)
    `).run(clientName.trim(), clientNorm, ts, ts);
    client = db.prepare('SELECT * FROM clients WHERE id = ?').get(info.lastInsertRowid);
  }

  const eventNorm = normalizeText(eventName);
  let event = db.prepare(`
    SELECT * FROM client_events WHERE client_id = ? AND name_normalized = ?
  `).get(client.id, eventNorm);
  if (!event) {
    const info = db.prepare(`
      INSERT INTO client_events (client_id, name, name_normalized, event_date, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(client.id, eventName.trim(), eventNorm, eventDate || todayDate(), ts, ts);
    event = db.prepare('SELECT * FROM client_events WHERE id = ?').get(info.lastInsertRowid);
  }

  return { client, event };
}

function findExactRates(db, materialNormalized, width, height, materialTypeNormalized = null) {
  const typeClause =
    materialTypeNormalized !== null ? 'AND material_type_normalized = ?' : '';
  const baseParams =
    materialTypeNormalized !== null
      ? [materialNormalized, materialTypeNormalized]
      : [materialNormalized];

  const exactSizeMatches = db.prepare(`
    SELECT *
    FROM rate_master
    WHERE is_active = 1
      AND material_normalized = ?
      ${typeClause}
      AND ABS(width - ?) < 0.0001
      AND ABS(height - ?) < 0.0001
      AND NOT (pricing_method = 'Per Square Foot' AND ABS(width - 1) < 0.0001 AND ABS(height - 1) < 0.0001)
    ORDER BY id ASC
  `).all(...baseParams, width, height);

  if (exactSizeMatches.length > 0) {
    return exactSizeMatches;
  }

  // Material-level Per Square Foot rates apply to any height x width
  return db.prepare(`
    SELECT *
    FROM rate_master
    WHERE is_active = 1
      AND material_normalized = ?
      ${typeClause}
      AND pricing_method = 'Per Square Foot'
    ORDER BY id ASC
  `).all(...baseParams);
}

function findMatchingRateCandidates(db, parsed) {
  // 1. Exact (Material, Material Type) match (e.g. Flex + Black Back Flex)
  if (parsed.materialNormalized && parsed.materialTypeNormalized) {
    const exactTypeMatches = findExactRates(
      db,
      parsed.materialNormalized,
      parsed.width,
      parsed.height,
      parsed.materialTypeNormalized
    );
    if (exactTypeMatches.length > 0) return exactTypeMatches;
  }

  // 2. Rate saved directly under material_type as material (legacy rows with empty material_type)
  if (parsed.materialTypeNormalized) {
    const legacyTypeMatches = findExactRates(
      db,
      parsed.materialTypeNormalized,
      parsed.width,
      parsed.height,
      ''
    );
    if (legacyTypeMatches.length > 0) return legacyTypeMatches;
  }

  // 3. Generic parent Material rate (material_type = '' meaning All Types)
  if (parsed.materialNormalized) {
    const genericParentMatches = findExactRates(
      db,
      parsed.materialNormalized,
      parsed.width,
      parsed.height,
      ''
    );
    if (genericParentMatches.length > 0) return genericParentMatches;
  }

  return [];
}

function getActiveRateMaterials(db) {
  const rows = db.prepare('SELECT DISTINCT material, material_type FROM rate_master WHERE is_active = 1').all();
  const out = new Set();
  for (const r of rows) {
    if (r.material) out.add(r.material);
    if (r.material_type) out.add(r.material_type);
  }
  return Array.from(out);
}

function addMonitorLog(db, { eventType, filePath = '', clientName = '', eventName = '', message, jobId = null }) {
  db.prepare(`
    INSERT INTO monitor_logs (event_type, file_path, client_name, event_name, message, job_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(eventType, filePath, clientName, eventName, message, jobId, nowIso());
}

/**
 * Processes a newly detected (or scanned) file inside the monitored D:\Printing Work directory.
 * Guarantees:
 * - Same file path never bills twice.
 * - Different export formats (.cdr, .pdf, .jpg, .png, etc.) of the same design in the same client/event attach to the existing job without duplicate billing.
 * - Missing/ambiguous filename details or missing/duplicate Rate Master entries route to "Rate Verification Required".
 * - Applied rate is stored as an immutable historical snapshot on print_jobs.
 */
function processDetectedFile(db, watchRoot, fullPath, options = {}) {
  const resolvedFullPath = path.resolve(fullPath);
  const fullPathNormalized = resolvedFullPath.toLowerCase();

  if (isIgnoredFile(resolvedFullPath)) {
    return { outcome: 'ignored', reason: 'Unsupported or temporary file' };
  }

  const knownMaterials = getActiveRateMaterials(db);
  const relInfo = parseRelativeJobPath(watchRoot, resolvedFullPath, knownMaterials);
  if (!relInfo.valid) {
    if (!options.silentStructureSkip) {
      addMonitorLog(db, {
        eventType: 'error',
        filePath: resolvedFullPath,
        message: relInfo.reason,
      });
    }
    return { outcome: 'invalid_structure', reason: relInfo.reason };
  }

  // Quick check outside transaction if exact file was already processed
  const existingFile = db.prepare('SELECT * FROM job_files WHERE full_path_normalized = ?').get(fullPathNormalized);
  if (existingFile) {
    return { outcome: 'duplicate_file', jobId: existingFile.job_id };
  }

  let fileSize = 0;
  try {
    if (options.fileSize !== undefined) {
      fileSize = Number(options.fileSize) || 0;
    } else if (fs.existsSync(resolvedFullPath)) {
      fileSize = fs.statSync(resolvedFullPath).size;
    }
  } catch {
    fileSize = 0;
  }

  const ts = nowIso();
  const dateFolderInfo = parseDateMonthFolder(relInfo.eventName);
  const jobDate = options.jobDate || dateFolderInfo.detectedDate || todayDate();

  return runInTransaction(db, () => {
    // Re-check inside transaction to avoid races
    const fileDup = db.prepare('SELECT * FROM job_files WHERE full_path_normalized = ?').get(fullPathNormalized);
    if (fileDup) {
      return { outcome: 'duplicate_file', jobId: fileDup.job_id };
    }

    const { client, event } = ensureClientAndEvent(
      db,
      relInfo.clientName,
      relInfo.eventName,
      ts,
      dateFolderInfo.detectedDate || jobDate
    );

    // Check if another export format (.cdr, .pdf, .jpg, .png, etc.) of the same design already exists
    const existingJob = db.prepare(`
      SELECT * FROM print_jobs
      WHERE client_id = ? AND event_id = ? AND design_key = ?
    `).get(client.id, event.id, relInfo.designKey);

    if (existingJob) {
      db.prepare(`
        INSERT INTO job_files (job_id, full_path, full_path_normalized, filename, extension, file_size, detected_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        existingJob.id,
        resolvedFullPath,
        fullPathNormalized,
        relInfo.filename,
        relInfo.extension,
        fileSize,
        ts
      );

      addMonitorLog(db, {
        eventType: 'duplicate_format',
        filePath: resolvedFullPath,
        clientName: client.name,
        eventName: event.name,
        jobId: existingJob.id,
        message: `Attached ${relInfo.extension.toUpperCase()} export (${relInfo.filename}) to existing job "${existingJob.primary_filename}" — skipped duplicate billing.`,
      });

      return {
        outcome: 'duplicate_format',
        client,
        event,
        job: existingJob,
      };
    }

    // Parse job specs from filename:
    // JPG/JPEG photos inside Date & Month folders use 1st=Height, 2nd=Width, 3rd=Qty, rest=P Name
    const isJpgPhoto = relInfo.extension === '.jpg' || relInfo.extension === '.jpeg';
    const parsed = isJpgPhoto
      ? parseJpgJobFilename(relInfo.filename, knownMaterials, relInfo.folderMaterialType)
      : parseJobFilename(relInfo.filename, knownMaterials, relInfo.folderMaterialType);
    const pName = parsed.materialType || parsed.pName || parsed.material || parsed.stem;
    const dateFolder = relInfo.eventName;
    const functionName = relInfo.functionName || '';
    const folderMaterialType = relInfo.folderMaterialType || '';

    let status = 'Rate Verification Required';
    let verificationReason = '';
    let pricingMethod = '';
    let appliedRate = 0;
    let totalAmount = 0;
    let areaSqft = 0;
    let rateMasterId = null;

    if (parsed.ambiguous) {
      status = 'Rate Verification Required';
      verificationReason = parsed.reasons.join('; ');
      if (parsed.width && parsed.height && parsed.quantity) {
        areaSqft = roundCurrency(parsed.width * parsed.height * parsed.quantity);
      }
    } else {
      const matches = findMatchingRateCandidates(db, parsed);
      if (matches.length === 0) {
        status = 'Rate Verification Required';
        verificationReason = `No matching rate in Rate Master for "${pName || parsed.material}"`;
        areaSqft = roundCurrency(parsed.width * parsed.height * parsed.quantity);
      } else if (matches.length > 1) {
        status = 'Rate Verification Required';
        verificationReason = `Multiple matching rates (${matches.length}) found in Rate Master for "${pName || parsed.material}"`;
        areaSqft = roundCurrency(parsed.width * parsed.height * parsed.quantity);
      } else {
        const matchedRate = matches[0];
        status = 'Auto-Billed';
        rateMasterId = matchedRate.id;
        pricingMethod = matchedRate.pricing_method;
        appliedRate = matchedRate.rate;
        const calc = calculateJobTotals({
          width: parsed.width,
          height: parsed.height,
          quantity: parsed.quantity,
          pricingMethod,
          rate: appliedRate,
        });
        areaSqft = calc.areaSqft;
        totalAmount = calc.totalAmount;
      }
    }

    const insertJob = db.prepare(`
      INSERT INTO print_jobs (
        client_id, event_id, design_key, job_name, p_name, date_folder, function_name, folder_material_type, remarks, primary_filename,
        material, width, height, area_sqft, quantity,
        pricing_method, applied_rate, total_amount, rate_master_id,
        status, verification_reason, is_manual_override,
        detected_at, job_date, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
    `).run(
      client.id,
      event.id,
      relInfo.designKey,
      parsed.stem,
      pName || '',
      dateFolder,
      functionName,
      folderMaterialType,
      relInfo.filename,
      parsed.material || '',
      parsed.width,
      parsed.height,
      areaSqft,
      parsed.quantity || 0,
      pricingMethod,
      appliedRate,
      totalAmount,
      rateMasterId,
      status,
      verificationReason,
      ts,
      jobDate,
      ts
    );

    const jobId = Number(insertJob.lastInsertRowid);

    db.prepare(`
      INSERT INTO job_files (job_id, full_path, full_path_normalized, filename, extension, file_size, detected_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      jobId,
      resolvedFullPath,
      fullPathNormalized,
      relInfo.filename,
      relInfo.extension,
      fileSize,
      ts
    );

    const job = db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(jobId);

    addMonitorLog(db, {
      eventType: status === 'Auto-Billed' ? 'detected' : 'verification_required',
      filePath: resolvedFullPath,
      clientName: client.name,
      eventName: event.name,
      jobId,
      message:
        status === 'Auto-Billed'
          ? `Auto-billed ${relInfo.filename}: ${parsed.width}x${parsed.height} ${parsed.material} × ${parsed.quantity} @ ₹${appliedRate} (${pricingMethod}) = ₹${totalAmount}`
          : `Verification required for ${relInfo.filename}: ${verificationReason}`,
    });

    return {
      outcome: 'created',
      client,
      event,
      job,
    };
  });
}

function walkFilesUnderDir(dir) {
  const results = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFilesUnderDir(fullPath));
    } else if (entry.isFile() && !isIgnoredFile(fullPath)) {
      results.push(fullPath);
    }
  }
  return results;
}

/**
 * Syncs a specific Windows folder into the website's Clients, Date/Month Folders, and Print Jobs:
 * - Level 1 subfolders => Client Names
 * - Level 2 subfolders => Date & Month folders (stored in client_events & date_folder)
 * - JPG/print files inside Level 2+ => parsed & priced automatically
 */
function syncSpecificFolderClientsAndJobs(db, rootPath) {
  const resolvedRoot = path.resolve(rootPath);
  if (!fs.existsSync(resolvedRoot)) {
    return {
      exists: false,
      clientsCreated: 0,
      clientsTotal: 0,
      dateFoldersDetected: 0,
      scanned: 0,
      created: 0,
      duplicateFormat: 0,
      duplicateFile: 0,
      verificationRequired: 0,
      skipped: 0,
    };
  }

  let clientsCreated = 0;
  let clientsTotal = 0;
  let dateFoldersDetected = 0;
  let scanned = 0;
  let created = 0;
  let duplicateFormat = 0;
  let duplicateFile = 0;
  let verificationRequired = 0;
  let skipped = 0;

  let clientEntries = [];
  try {
    clientEntries = fs.readdirSync(resolvedRoot, { withFileTypes: true }).filter((e) => e.isDirectory());
  } catch {
    clientEntries = [];
  }

  const ts = nowIso();

  for (const clientDir of clientEntries) {
    const clientName = clientDir.name.trim();
    if (!clientName || clientName.startsWith('.')) continue;

    clientsTotal += 1;
    const clientNorm = normalizeText(clientName);
    let clientRow = db.prepare('SELECT * FROM clients WHERE name_normalized = ?').get(clientNorm);
    if (!clientRow) {
      const info = db.prepare(`
        INSERT INTO clients (name, name_normalized, created_at, updated_at)
        VALUES (?, ?, ?, ?)
      `).run(clientName, clientNorm, ts, ts);
      clientRow = db.prepare('SELECT * FROM clients WHERE id = ?').get(info.lastInsertRowid);
      clientsCreated += 1;
    }

    const clientFullPath = path.join(resolvedRoot, clientDir.name);
    let subEntries = [];
    try {
      subEntries = fs.readdirSync(clientFullPath, { withFileTypes: true }).filter((e) => e.isDirectory());
    } catch {
      subEntries = [];
    }

    for (const dateDir of subEntries) {
      const dateFolderName = dateDir.name.trim();
      if (!dateFolderName || dateFolderName.startsWith('.')) continue;

      const dateFolderFullPath = path.join(clientFullPath, dateDir.name);
      const dateInfo = parseDateMonthFolder(dateFolderName);
      if (dateInfo.isDateMonthFolder) {
        ensureClientAndEvent(
          db,
          clientName,
          dateFolderName,
          ts,
          dateInfo.detectedDate || todayDate()
        );
        dateFoldersDetected += 1;
      } else {
        // Check if nested subfolders under a material folder are Date & Month folders
        let nestedDirs = [];
        try {
          nestedDirs = fs.readdirSync(dateFolderFullPath, { withFileTypes: true }).filter((e) => e.isDirectory());
        } catch {
          nestedDirs = [];
        }
        const nestedDates = nestedDirs.filter((d) => parseDateMonthFolder(d.name).isDateMonthFolder);
        if (nestedDates.length > 0) {
          for (const nd of nestedDates) {
            const ndInfo = parseDateMonthFolder(nd.name);
            ensureClientAndEvent(db, clientName, nd.name.trim(), ts, ndInfo.detectedDate || todayDate());
            dateFoldersDetected += 1;
          }
        } else {
          ensureClientAndEvent(db, clientName, dateFolderName, ts, todayDate());
          dateFoldersDetected += 1;
        }
      }

      const files = walkFilesUnderDir(dateFolderFullPath);
      scanned += files.length;

      for (const filePath of files) {
        const res = processDetectedFile(db, resolvedRoot, filePath, { silentStructureSkip: true });
        if (res.outcome === 'created') {
          created += 1;
          if (res.job && res.job.status === 'Rate Verification Required') {
            verificationRequired += 1;
          }
        } else if (res.outcome === 'duplicate_format') {
          duplicateFormat += 1;
        } else if (res.outcome === 'duplicate_file') {
          duplicateFile += 1;
        } else {
          skipped += 1;
        }
      }
    }
  }

  // Prune any previously synced files under this rootPath that no longer exist on disk
  const rootNorm = resolvedRoot.toLowerCase();
  const rootPrefix = rootNorm.endsWith('\\') || rootNorm.endsWith('/') ? rootNorm : `${rootNorm}${path.sep}`;
  const existingTrackedFiles = db.prepare(`
    SELECT id, full_path FROM job_files WHERE full_path_normalized LIKE ?
  `).all(`${rootPrefix}%`);

  let deleted = 0;
  for (const tf of existingTrackedFiles) {
    if (!fs.existsSync(tf.full_path)) {
      const delRes = processDeletedFile(db, tf.full_path);
      if (delRes.outcome === 'job_deleted' || delRes.outcome === 'file_unlinked') {
        deleted += 1;
      }
    }
  }

  return {
    exists: true,
    clientsCreated,
    clientsTotal,
    dateFoldersDetected,
    scanned,
    created,
    deleted,
    duplicateFormat,
    duplicateFile,
    verificationRequired,
    skipped,
  };
}

/**
 * Syncs files picked directly in the user's browser (via directory picker)
 * into clients, events, and print_jobs using the same parser and pricing rules.
 */
function syncBrowserSelectedFiles(db, watchRootLabel, files = [], options = {}) {
  const safeFiles = Array.isArray(files) ? files : [];
  const rawLabel = String(watchRootLabel || options.folderName || 'Selected Folder').trim() || 'Selected Folder';
  const folderSlug = String(options.folderName || path.basename(rawLabel.replace(/[\\/]+$/, '')) || 'selected-folder')
    .replace(/[^a-zA-Z0-9._ -]/g, '_')
    .trim() || 'selected-folder';

  const isWin = process.platform === 'win32';
  const resolvedRoot = isWin && (/^[A-Za-z]:[\\/]/.test(rawLabel) || rawLabel.startsWith('\\\\'))
    ? path.resolve(rawLabel)
    : path.resolve(path.sep, 'browser-sync', folderSlug);

  // Chromium <input webkitdirectory> prefixes every relativePath with the picked root folder name.
  const splitEntries = safeFiles
    .map((entry) => {
      const rawRel = String((entry && (entry.relativePath || entry.webkitRelativePath || entry.name)) || '');
      const parts = rawRel
        .split(/[\\/]+/)
        .map((s) => s.trim())
        .filter((s) => s && s !== '.' && s !== '..');
      return { entry, parts };
    })
    .filter((item) => item.parts.length >= 2);

  const firstSegments = new Set(splitEntries.map((item) => item.parts[0].toLowerCase()));
  const pickedFolderNorm = String(options.folderName || '').trim().toLowerCase();
  const shouldStripRoot =
    splitEntries.length > 0 &&
    firstSegments.size === 1 &&
    (options.stripRoot !== false) &&
    (pickedFolderNorm ? firstSegments.has(pickedFolderNorm) : splitEntries.every((item) => item.parts.length >= 4));

  const seenClientNorms = new Set();
  const seenDateFolders = new Set();
  const syncedPathsNorm = new Set();

  let clientsCreated = 0;
  let scanned = 0;
  let created = 0;
  let duplicateFormat = 0;
  let duplicateFile = 0;
  let verificationRequired = 0;
  let skipped = 0;

  const ts = nowIso();

  // Also ensure any empty client/date subfolders passed from DirectoryHandle are registered
  const safeDirs = Array.isArray(options.directories) ? options.directories : [];
  for (const rawDir of safeDirs) {
    const dirParts = String(rawDir || '')
      .split(/[\\/]+/)
      .map((s) => s.trim())
      .filter((s) => s && s !== '.' && s !== '..');
    const relDirParts =
      pickedFolderNorm && dirParts.length > 0 && dirParts[0].toLowerCase() === pickedFolderNorm
        ? dirParts.slice(1)
        : dirParts;
    if (relDirParts.length >= 1) {
      const cName = relDirParts[0];
      const cNorm = normalizeText(cName);
      if (cNorm && !seenClientNorms.has(cNorm)) {
        seenClientNorms.add(cNorm);
        let cRow = db.prepare('SELECT id FROM clients WHERE name_normalized = ?').get(cNorm);
        if (!cRow) {
          db.prepare(`
            INSERT INTO clients (name, name_normalized, created_at, updated_at)
            VALUES (?, ?, ?, ?)
          `).run(cName, cNorm, ts, ts);
          clientsCreated += 1;
        }
      }
      if (relDirParts.length === 2) {
        const dName = relDirParts[1];
        const dInfo = parseDateMonthFolder(dName);
        if (dInfo.isDateMonthFolder) {
          ensureClientAndEvent(db, cName, dName, ts, dInfo.detectedDate || todayDate());
          seenDateFolders.add(`${cNorm}::${dName.toLowerCase()}`);
        }
      }
    }
  }

  for (const { entry, parts } of splitEntries) {
    const relParts = shouldStripRoot ? parts.slice(1) : parts;
    if (relParts.length < 3) {
      skipped += 1;
      continue;
    }

    const fullPath = path.join(resolvedRoot, ...relParts);
    if (isIgnoredFile(fullPath)) {
      continue;
    }

    scanned += 1;
    syncedPathsNorm.add(path.resolve(fullPath).toLowerCase());

    const clientName = relParts[0];
    const clientNorm = normalizeText(clientName);
    if (clientNorm && !seenClientNorms.has(clientNorm)) {
      seenClientNorms.add(clientNorm);
      const existingClient = db.prepare('SELECT id FROM clients WHERE name_normalized = ?').get(clientNorm);
      if (!existingClient) clientsCreated += 1;
    }

    const dateFolderKey = `${clientNorm}::${relParts[1].toLowerCase()}`;
    if (!seenDateFolders.has(dateFolderKey)) {
      seenDateFolders.add(dateFolderKey);
    }

    const res = processDetectedFile(db, resolvedRoot, fullPath, {
      fileSize: Number(entry.size) || 0,
      silentStructureSkip: true,
    });

    if (res.outcome === 'created') {
      created += 1;
      if (res.job && res.job.status === 'Rate Verification Required') {
        verificationRequired += 1;
      }
    } else if (res.outcome === 'duplicate_format') {
      duplicateFormat += 1;
    } else if (res.outcome === 'duplicate_file') {
      duplicateFile += 1;
    } else {
      skipped += 1;
    }
  }

  // Prune previously synced files under this virtual/resolved root that are no longer present
  let deleted = 0;
  if (scanned > 0 || options.allowEmpty) {
    const rootNorm = resolvedRoot.toLowerCase();
    const rootPrefix = rootNorm.endsWith(path.sep) ? rootNorm : `${rootNorm}${path.sep}`;
    const existingTrackedFiles = db.prepare(`
      SELECT id, full_path, full_path_normalized FROM job_files WHERE full_path_normalized LIKE ?
    `).all(`${rootPrefix}%`);

    for (const tf of existingTrackedFiles) {
      if (!syncedPathsNorm.has(tf.full_path_normalized)) {
        const delRes = processDeletedFile(db, tf.full_path);
        if (delRes.outcome === 'job_deleted' || delRes.outcome === 'file_unlinked') {
          deleted += 1;
        }
      }
    }
  }

  // Ensure existing un-overridden jobs benefit from any updated parser/material rules
  refreshExistingJobsFromFilenames(db);

  return {
    exists: true,
    browserSynced: true,
    watchRoot: resolvedRoot,
    clientsCreated,
    clientsTotal: seenClientNorms.size,
    dateFoldersDetected: seenDateFolders.size,
    scanned,
    created,
    deleted,
    duplicateFormat,
    duplicateFile,
    verificationRequired,
    skipped,
    ts,
  };
}

/**
 * Removes a deleted file from job_files and deletes the parent print_jobs row
 * if no remaining export files exist for that job.
 */
function processDeletedFile(db, fullPath) {
  const resolvedFullPath = path.resolve(fullPath);
  const fullPathNormalized = resolvedFullPath.toLowerCase();

  return runInTransaction(db, () => {
    const jobFile = db.prepare('SELECT * FROM job_files WHERE full_path_normalized = ?').get(fullPathNormalized);
    if (!jobFile) {
      return { outcome: 'not_found' };
    }

    const job = db.prepare(`
      SELECT pj.*, c.name AS client_name, ce.name AS event_name
      FROM print_jobs pj
      JOIN clients c ON c.id = pj.client_id
      JOIN client_events ce ON ce.id = pj.event_id
      WHERE pj.id = ?
    `).get(jobFile.job_id);

    db.prepare('DELETE FROM job_files WHERE id = ?').run(jobFile.id);

    const remaining = db.prepare('SELECT * FROM job_files WHERE job_id = ? ORDER BY id ASC').all(jobFile.job_id);
    if (remaining.length === 0) {
      db.prepare('DELETE FROM print_jobs WHERE id = ?').run(jobFile.job_id);
      if (job) {
        addMonitorLog(db, {
          eventType: 'deleted',
          filePath: resolvedFullPath,
          clientName: job.client_name,
          eventName: job.event_name,
          jobId: job.id,
          message: `Removed job "${job.primary_filename}" from ${job.client_name} / ${job.event_name} — file deleted from folder.`,
        });
      }
      return {
        outcome: 'job_deleted',
        jobId: jobFile.job_id,
        clientId: job ? job.client_id : null,
      };
    }

    if (job && job.primary_filename === jobFile.filename) {
      db.prepare('UPDATE print_jobs SET primary_filename = ?, updated_at = ? WHERE id = ?').run(
        remaining[0].filename,
        nowIso(),
        job.id
      );
    }

    if (job) {
      addMonitorLog(db, {
        eventType: 'deleted',
        filePath: resolvedFullPath,
        clientName: job.client_name,
        eventName: job.event_name,
        jobId: job.id,
        message: `Removed export "${jobFile.filename}" from job "${remaining[0].filename}" (remaining export kept).`,
      });
    }

    return {
      outcome: 'file_unlinked',
      jobId: jobFile.job_id,
      clientId: job ? job.client_id : null,
    };
  });
}

function processDeletedDirectory(db, dirPath) {
  const resolvedDir = path.resolve(dirPath);
  const dirNorm = resolvedDir.toLowerCase();
  const prefix = dirNorm.endsWith('\\') || dirNorm.endsWith('/') ? dirNorm : `${dirNorm}${path.sep}`;
  const files = db.prepare('SELECT full_path FROM job_files WHERE full_path_normalized LIKE ?').all(`${prefix}%`);

  let deletedJobs = 0;
  for (const f of files) {
    const res = processDeletedFile(db, f.full_path);
    if (res.outcome === 'job_deleted') deletedJobs += 1;
  }
  return { deletedFiles: files.length, deletedJobs };
}

/**
 * Re-parses existing auto-detected print_jobs (is_manual_override = 0) so updated
 * P Name (material sub-type) & parent Material rules apply retroactively to existing records
 * without altering historical Auto-Billed rate snapshots.
 */
function refreshExistingJobsFromFilenames(db) {
  const jobs = db.prepare(`
    SELECT pj.*
    FROM print_jobs pj
    WHERE pj.is_manual_override = 0 AND pj.status != 'Voided'
  `).all();

  if (jobs.length === 0) return { updated: 0 };

  const knownMaterials = getActiveRateMaterials(db);
  const combinedCandidates = [...DEFAULT_KNOWN_MATERIALS, ...knownMaterials];
  const watchFolder = getSetting(db, 'watch_folder', 'D:\\Printing Work');
  const getPrimaryFileStmt = db.prepare('SELECT full_path FROM job_files WHERE job_id = ? ORDER BY id ASC LIMIT 1');
  let updated = 0;
  const ts = nowIso();

  runInTransaction(db, () => {
    for (const j of jobs) {
      let cleanFolderMaterial = '';
      let nextFunctionName = j.function_name || '';

      const fileRow = getPrimaryFileStmt.get(j.id);
      if (fileRow && fileRow.full_path) {
        const rel = parseRelativeJobPath(watchFolder, fileRow.full_path, knownMaterials);
        if (rel.valid) {
          cleanFolderMaterial = rel.folderMaterialType || '';
          nextFunctionName = rel.functionName || '';
        }
      }

      if (!cleanFolderMaterial && j.folder_material_type) {
        const fm = findMaterialMatches(tokenizeStem(j.folder_material_type), combinedCandidates);
        if (fm.length >= 1) {
          cleanFolderMaterial = getCanonicalMaterialType(fm[0].display);
        }
      }

      const ext = path.extname(j.primary_filename || '').toLowerCase();
      const isJpg = ext === '.jpg' || ext === '.jpeg';
      const parsed = isJpg
        ? parseJpgJobFilename(j.primary_filename, knownMaterials, cleanFolderMaterial)
        : parseJobFilename(j.primary_filename, knownMaterials, cleanFolderMaterial);

      const nextPName = parsed.materialType || parsed.pName || parsed.material || '';
      const nextMaterial = parsed.material || '';
      const nextWidth = parsed.width ?? j.width;
      const nextHeight = parsed.height ?? j.height;
      const nextQty = parsed.quantity ?? j.quantity;
      const nextArea =
        nextWidth && nextHeight && nextQty
          ? roundCurrency(nextWidth * nextHeight * nextQty)
          : j.area_sqft;

      let nextStatus = j.status;
      let nextReason = j.verification_reason;
      let nextMethod = j.pricing_method;
      let nextRate = j.applied_rate;
      let nextTotal = j.total_amount;
      let nextRateId = j.rate_master_id;

      // Only auto-bill pending verification jobs if newly parsed specs now match uniquely
      if (j.status === 'Rate Verification Required' && !parsed.ambiguous) {
        const matches = findMatchingRateCandidates(db, parsed);
        if (matches.length === 1) {
          const matchedRate = matches[0];
          nextStatus = 'Auto-Billed';
          nextReason = '';
          nextRateId = matchedRate.id;
          nextMethod = matchedRate.pricing_method;
          nextRate = matchedRate.rate;
          nextTotal = calculateJobTotals({
            width: nextWidth,
            height: nextHeight,
            quantity: nextQty,
            pricingMethod: nextMethod,
            rate: nextRate,
          }).totalAmount;
        } else if (matches.length === 0) {
          nextReason = `No matching rate in Rate Master for "${nextPName || nextMaterial}"`;
        }
      }

      if (
        nextPName !== j.p_name ||
        nextMaterial !== j.material ||
        nextFunctionName !== (j.function_name || '') ||
        cleanFolderMaterial !== (j.folder_material_type || '') ||
        nextWidth !== j.width ||
        nextHeight !== j.height ||
        nextQty !== j.quantity ||
        nextArea !== j.area_sqft ||
        nextStatus !== j.status ||
        nextTotal !== j.total_amount
      ) {
        db.prepare(`
          UPDATE print_jobs
          SET p_name = ?, material = ?, function_name = ?, folder_material_type = ?, width = ?, height = ?, quantity = ?, area_sqft = ?,
              status = ?, verification_reason = ?, pricing_method = ?, applied_rate = ?,
              total_amount = ?, rate_master_id = ?, updated_at = ?
          WHERE id = ?
        `).run(
          nextPName || '',
          nextMaterial,
          nextFunctionName,
          cleanFolderMaterial,
          nextWidth,
          nextHeight,
          nextQty,
          nextArea,
          nextStatus,
          nextReason,
          nextMethod,
          nextRate,
          nextTotal,
          nextRateId,
          ts,
          j.id
        );
        updated += 1;
      }
    }
  });

  return { updated };
}

/**
 * Updates rates & recalculates total_amount on jobs in Jobs & Verification according to Rate Master.
 */
function recalculateJobsFromRateMaster(db, jobIds = null) {
  // Re-run filename & AI fuzzy material detection on non-overridden jobs first
  refreshExistingJobsFromFilenames(db);

  let jobs;
  if (Array.isArray(jobIds) && jobIds.length > 0) {
    const placeholders = jobIds.map(() => '?').join(',');
    jobs = db.prepare(`
      SELECT * FROM print_jobs WHERE id IN (${placeholders}) AND status != 'Voided'
    `).all(...jobIds.map(Number));
  } else {
    jobs = db.prepare(`SELECT * FROM print_jobs WHERE status != 'Voided'`).all();
  }

  let updatedCount = 0;
  let verificationRequiredCount = 0;
  const ts = nowIso();

  runInTransaction(db, () => {
    for (const j of jobs) {
      const typeName = getCanonicalMaterialType(j.p_name || j.material || '');
      const matName = getParentMaterial(j.material || typeName);
      const parsedLike = {
        materialNormalized: normalizeMaterial(matName),
        materialTypeNormalized: normalizeMaterial(typeName),
        width: j.width,
        height: j.height,
      };

      const matches = findMatchingRateCandidates(db, parsedLike);
      if (matches.length === 1 && j.quantity > 0) {
        const matchedRate = matches[0];
        const calc = calculateJobTotals({
          width: j.width,
          height: j.height,
          quantity: j.quantity,
          pricingMethod: matchedRate.pricing_method,
          rate: matchedRate.rate,
        });
        const nextStatus = j.status === 'Verified' ? 'Verified' : 'Auto-Billed';
        db.prepare(`
          UPDATE print_jobs
          SET rate_master_id = ?, pricing_method = ?, applied_rate = ?,
              area_sqft = ?, total_amount = ?, status = ?, verification_reason = '',
              updated_at = ?
          WHERE id = ?
        `).run(
          matchedRate.id,
          matchedRate.pricing_method,
          matchedRate.rate,
          calc.areaSqft,
          calc.totalAmount,
          nextStatus,
          ts,
          j.id
        );
        updatedCount += 1;
      } else {
        verificationRequiredCount += 1;
      }
    }
  });

  return {
    totalChecked: jobs.length,
    updatedCount,
    verificationRequiredCount,
  };
}

module.exports = {
  roundCurrency,
  calculateJobTotals,
  processDetectedFile,
  processDeletedFile,
  processDeletedDirectory,
  findExactRates,
  findMatchingRateCandidates,
  ensureClientAndEvent,
  addMonitorLog,
  syncSpecificFolderClientsAndJobs,
  syncBrowserSelectedFiles,
  refreshExistingJobsFromFilenames,
  recalculateJobsFromRateMaster,
};
