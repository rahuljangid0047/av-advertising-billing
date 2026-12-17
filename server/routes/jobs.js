const express = require('express');
const path = require('node:path');
const ExcelJS = require('exceljs');
const { normalizeText, nowIso, todayDate, getSetting } = require('../../shared/db');
const {
  roundCurrency,
  calculateJobTotals,
  processDetectedFile,
  recalculateJobsFromRateMaster,
  addMonitorLog,
} = require('../../shared/pricingEngine');

function attachFilesToJobs(db, jobs) {
  if (jobs.length === 0) return [];
  const ids = jobs.map((j) => j.id);
  const placeholders = ids.map(() => '?').join(',');
  const files = db.prepare(`SELECT * FROM job_files WHERE job_id IN (${placeholders}) ORDER BY id ASC`).all(...ids);
  const map = new Map();
  for (const f of files) {
    if (!map.has(f.job_id)) map.set(f.job_id, []);
    map.get(f.job_id).push(f);
  }
  return jobs.map((j) => ({
    ...j,
    files: map.get(j.id) || [],
  }));
}

function queryFilteredJobs(db, query = {}, limit = 1000) {
  const {
    status,
    clientId,
    clientName,
    eventId,
    material,
    search,
    year,
    month,
    date,
    fromDate,
    toDate,
  } = query;

  const clauses = [];
  const params = [];

  if (status && status !== 'ALL') {
    clauses.push('pj.status = ?');
    params.push(status);
  }
  if (clientId && clientId !== 'ALL') {
    clauses.push('pj.client_id = ?');
    params.push(Number(clientId));
  }
  if (clientName && String(clientName).trim()) {
    clauses.push('LOWER(c.name) LIKE ?');
    params.push(`%${String(clientName).trim().toLowerCase()}%`);
  }
  if (eventId) {
    clauses.push('pj.event_id = ?');
    params.push(Number(eventId));
  }
  if (material) {
    clauses.push('LOWER(pj.material) = ?');
    params.push(normalizeText(material));
  }
  if (year && year !== 'ALL') {
    clauses.push('substr(pj.job_date, 1, 4) = ?');
    params.push(String(year).trim());
  }
  if (month && month !== 'ALL') {
    clauses.push('substr(pj.job_date, 6, 2) = ?');
    params.push(String(month).padStart(2, '0'));
  }
  if (date) {
    clauses.push('pj.job_date = ?');
    params.push(String(date).slice(0, 10));
  }
  if (fromDate) {
    clauses.push('pj.job_date >= ?');
    params.push(fromDate);
  }
  if (toDate) {
    clauses.push('pj.job_date <= ?');
    params.push(toDate);
  }
  if (search && String(search).trim()) {
    const q = `%${String(search).trim().toLowerCase()}%`;
    clauses.push(
      '(LOWER(pj.primary_filename) LIKE ? OR LOWER(c.name) LIKE ? OR LOWER(ce.name) LIKE ? OR LOWER(pj.date_folder) LIKE ? OR LOWER(pj.function_name) LIKE ? OR LOWER(pj.p_name) LIKE ? OR LOWER(pj.material) LIKE ? OR LOWER(pj.folder_material_type) LIKE ? OR LOWER(pj.remarks) LIKE ?)'
    );
    params.push(q, q, q, q, q, q, q, q, q);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db.prepare(`
    SELECT pj.*, c.name AS client_name, ce.name AS event_name
    FROM print_jobs pj
    JOIN clients c ON c.id = pj.client_id
    JOIN client_events ce ON ce.id = pj.event_id
    ${where}
    ORDER BY pj.job_date DESC, pj.id DESC
    LIMIT ?
  `).all(...params, limit);

  // Defensive uniqueness by job.id
  const uniqueMap = new Map();
  for (const r of rows) {
    if (!uniqueMap.has(r.id)) uniqueMap.set(r.id, r);
  }
  return attachFilesToJobs(db, Array.from(uniqueMap.values()));
}

function createJobsRouter(db, broadcast) {
  const router = express.Router();

  router.get('/', (req, res) => {
    const jobs = queryFilteredJobs(db, req.query, 1000);
    res.json({ jobs });
  });

  router.get('/export.xlsx', async (req, res) => {
    const jobs = queryFilteredJobs(db, req.query, 10000);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'AV Advertising';
    workbook.created = new Date();

    const sheet = workbook.addWorksheet('Jobs & Verification');

    sheet.columns = [
      { header: 'Date', key: 'job_date', width: 14 },
      { header: 'File Name', key: 'primary_filename', width: 30 },
      { header: 'Client Name', key: 'client_name', width: 22 },
      { header: 'Date / Month Folder', key: 'date_folder', width: 20 },
      { header: 'Function Name', key: 'function_name', width: 24 },
      { header: 'P Name (Material Type)', key: 'p_name', width: 24 },
      { header: 'Material', key: 'material', width: 18 },
      { header: 'Height (ft)', key: 'height', width: 12 },
      { header: 'Width (ft)', key: 'width', width: 12 },
      { header: 'Quantity', key: 'quantity', width: 11 },
      { header: 'Area (Sq.Ft)', key: 'area_sqft', width: 14 },
      { header: 'Rate (Rs.)', key: 'applied_rate', width: 13 },
      { header: 'Pricing Method', key: 'pricing_method', width: 17 },
      { header: 'Total Amount (Rs.)', key: 'total_amount', width: 18 },
      { header: 'Status', key: 'status', width: 24 },
      { header: 'Remarks', key: 'remarks', width: 28 },
      { header: 'Notes', key: 'verification_reason', width: 30 },
    ];

    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0F172A' },
    };
    headerRow.alignment = { vertical: 'middle' };
    headerRow.height = 24;

    let sumQty = 0;
    let sumArea = 0;
    let sumAmount = 0;

    for (const j of jobs) {
      const qty = Number(j.quantity) || 0;
      const area = Number(j.area_sqft) || 0;
      const amt = Number(j.total_amount) || 0;
      if (j.status !== 'Voided') {
        sumQty += qty;
        sumArea += area;
        sumAmount += amt;
      }

      sheet.addRow({
        job_date: j.job_date || '',
        primary_filename: j.primary_filename || '',
        client_name: j.client_name || '',
        date_folder: j.date_folder || j.event_name || '',
        function_name: j.function_name || '',
        p_name: j.p_name || j.material || '',
        material: j.material || '',
        height: j.height ?? '',
        width: j.width ?? '',
        quantity: qty,
        area_sqft: area,
        applied_rate: Number(j.applied_rate) || 0,
        pricing_method: j.pricing_method || '',
        total_amount: amt,
        status: j.status || '',
        remarks: j.remarks || '',
        verification_reason: j.verification_reason || '',
      });
    }

    const totalRow = sheet.addRow({
      job_date: 'TOTAL',
      primary_filename: `${jobs.length} Job(s)`,
      client_name: '',
      date_folder: '',
      function_name: '',
      p_name: '',
      material: '',
      height: '',
      width: '',
      quantity: roundCurrency(sumQty),
      area_sqft: roundCurrency(sumArea),
      applied_rate: '',
      pricing_method: '',
      total_amount: roundCurrency(sumAmount),
      status: '',
      remarks: '',
      verification_reason: '',
    });
    totalRow.font = { bold: true };
    totalRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFF1F5F9' },
    };

    const buffer = await workbook.xlsx.writeBuffer();
    const filename = `AV_Jobs_Export_${todayDate()}.xlsx`;
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(Buffer.from(buffer));
  });

  router.post('/recalculate-rates', (req, res) => {
    const { jobIds = null } = req.body || {};
    const result = recalculateJobsFromRateMaster(db, jobIds);
    addMonitorLog(db, {
      eventType: 'manual_verify',
      message: `Applied Rate Master to ${result.updatedCount} job(s) (${result.verificationRequiredCount} still need verification).`,
    });
    broadcast({ type: 'jobs_recalculated', result });
    res.json(result);
  });

  router.put('/:id', (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare(`
      SELECT pj.*, c.name AS client_name, ce.name AS event_name
      FROM print_jobs pj
      JOIN clients c ON c.id = pj.client_id
      JOIN client_events ce ON ce.id = pj.event_id
      WHERE pj.id = ?
    `).get(id);

    if (!existing) {
      return res.status(404).json({ error: 'Print job not found.' });
    }

    const {
      material,
      p_name,
      function_name,
      folder_material_type,
      remarks,
      width,
      height,
      quantity,
      pricing_method,
      applied_rate,
      total_amount,
      status,
      verification_reason,
      job_date,
      save_to_rate_master = false,
      recalculate = false,
    } = req.body || {};

    const nextMaterial = material !== undefined ? String(material).trim() : existing.material;
    const nextPName = p_name !== undefined ? String(p_name).trim() : existing.p_name;
    const nextFunctionName =
      function_name !== undefined ? String(function_name).trim() : existing.function_name || '';
    const nextFolderMaterialType =
      folder_material_type !== undefined
        ? String(folder_material_type).trim()
        : existing.folder_material_type || '';
    const nextRemarks = remarks !== undefined ? String(remarks).trim() : existing.remarks || '';
    const nextWidth = width !== undefined && width !== null && width !== '' ? Number(width) : existing.width;
    const nextHeight = height !== undefined && height !== null && height !== '' ? Number(height) : existing.height;
    const nextQty = quantity !== undefined ? Number(quantity) : existing.quantity;
    const nextMethod = pricing_method !== undefined ? String(pricing_method) : existing.pricing_method;
    const nextRate = applied_rate !== undefined ? Number(applied_rate) : existing.applied_rate;
    const nextDate = job_date !== undefined ? String(job_date).slice(0, 10) : existing.job_date;

    const validStatuses = ['Auto-Billed', 'Rate Verification Required', 'Verified', 'Voided'];
    const isRemarksOnly =
      remarks !== undefined &&
      material === undefined &&
      applied_rate === undefined &&
      total_amount === undefined &&
      status === undefined;
    const nextStatus = status !== undefined ? status : isRemarksOnly ? existing.status : 'Verified';
    if (!validStatuses.includes(nextStatus)) {
      return res.status(400).json({ error: 'Invalid job status.' });
    }

    const calc = calculateJobTotals({
      width: nextWidth,
      height: nextHeight,
      quantity: nextQty,
      pricingMethod: nextMethod,
      rate: nextRate,
    });

    let nextTotal = existing.total_amount;
    if (total_amount !== undefined && !recalculate) {
      nextTotal = roundCurrency(Number(total_amount));
    } else if (nextMethod && Number.isFinite(nextRate) && Number.isFinite(nextQty)) {
      nextTotal = calc.totalAmount;
    }

    if (!Number.isFinite(nextTotal) || nextTotal < 0) {
      return res.status(400).json({ error: 'Total amount must be a valid non-negative number.' });
    }

    const ts = nowIso();
    const nextReason =
      verification_reason !== undefined
        ? String(verification_reason)
        : nextStatus === 'Verified'
          ? ''
          : existing.verification_reason;

    db.prepare(`
      UPDATE print_jobs
      SET material = ?, p_name = ?, function_name = ?, folder_material_type = ?, remarks = ?, width = ?, height = ?, area_sqft = ?, quantity = ?,
          pricing_method = ?, applied_rate = ?, total_amount = ?,
          status = ?, verification_reason = ?, is_manual_override = 1,
          job_date = ?, updated_at = ?
      WHERE id = ?
    `).run(
      nextMaterial,
      nextPName || '',
      nextFunctionName,
      nextFolderMaterialType,
      nextRemarks,
      Number.isFinite(nextWidth) ? nextWidth : null,
      Number.isFinite(nextHeight) ? nextHeight : null,
      calc.areaSqft,
      Number.isFinite(nextQty) ? nextQty : 0,
      nextMethod,
      Number.isFinite(nextRate) ? roundCurrency(nextRate) : 0,
      nextTotal,
      nextStatus,
      nextReason,
      nextDate,
      ts,
      id
    );

    if (
      save_to_rate_master &&
      nextMaterial &&
      ['Per Sheet', 'Per Piece', 'Per Square Foot'].includes(nextMethod) &&
      Number.isFinite(nextRate) &&
      nextRate >= 0
    ) {
      const matNorm = normalizeText(nextMaterial);
      const saveW = nextMethod === 'Per Square Foot' ? 1 : (Number.isFinite(nextWidth) && nextWidth > 0 ? nextWidth : 1);
      const saveH = nextMethod === 'Per Square Foot' ? 1 : (Number.isFinite(nextHeight) && nextHeight > 0 ? nextHeight : 1);
      const dup = db.prepare(`
        SELECT id FROM rate_master
        WHERE is_active = 1 AND material_normalized = ? AND ABS(width - ?) < 0.0001 AND ABS(height - ?) < 0.0001
      `).get(matNorm, saveW, saveH);

      if (!dup) {
        db.prepare(`
          INSERT INTO rate_master (
            material, material_normalized, width, height, pricing_method, rate, is_active, notes, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
        `).run(
          nextMaterial,
          matNorm,
          saveW,
          saveH,
          nextMethod,
          roundCurrency(nextRate),
          'Added during manual job verification',
          ts,
          ts
        );
      }
    }

    addMonitorLog(db, {
      eventType: 'manual_verify',
      clientName: existing.client_name,
      eventName: existing.event_name,
      jobId: id,
      message: `Updated ${existing.primary_filename}: status=${nextStatus}, total=₹${nextTotal}`,
    });

    const updated = db.prepare(`
      SELECT pj.*, c.name AS client_name, ce.name AS event_name
      FROM print_jobs pj
      JOIN clients c ON c.id = pj.client_id
      JOIN client_events ce ON ce.id = pj.event_id
      WHERE pj.id = ?
    `).get(id);

    broadcast({ type: 'job_updated', job: updated });
    res.json({ job: attachFilesToJobs(db, [updated])[0] });
  });

  // Simulate detecting a job in the watch folder hierarchy (useful for quick testing)
  router.post('/simulate', (req, res) => {
    const { client_name, event_name, filename, job_date } = req.body || {};
    if (!client_name || !event_name || !filename) {
      return res.status(400).json({ error: 'client_name, event_name, and filename are required.' });
    }

    const watchRoot = getSetting(db, 'watch_folder', 'D:\\Printing Work');
    const simulatedPath = path.join(watchRoot, String(client_name).trim(), String(event_name).trim(), String(filename).trim());
    const result = processDetectedFile(db, watchRoot, simulatedPath, {
      fileSize: 1024,
      jobDate: job_date || undefined,
    });

    if (result.outcome === 'created' || result.outcome === 'duplicate_format') {
      broadcast({ type: 'job_detected', result });
    }

    res.json(result);
  });

  return router;
}

module.exports = createJobsRouter;
