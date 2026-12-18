const express = require('express');
const { normalizeText, nowIso, todayDate } = require('../../shared/db');
const { roundCurrency } = require('../../shared/pricingEngine');

function recalculateInvoicePaidStatus(db, invoiceId) {
  if (!invoiceId) return;
  const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
  if (!inv) return;

  const linkedPaid = db.prepare(`
    SELECT COALESCE(SUM(amount), 0) AS total
    FROM payments
    WHERE invoice_id = ?
  `).get(invoiceId).total;

  const finalTotal = Number(inv.final_total) || 0;
  const paidAmount = roundCurrency(linkedPaid);
  let status = 'Unpaid';
  if (finalTotal <= 0 || paidAmount >= finalTotal) {
    status = 'Paid';
  } else if (paidAmount > 0) {
    status = 'Partial';
  }

  db.prepare(`
    UPDATE invoices SET paid_amount = ?, status = ?, updated_at = ? WHERE id = ?
  `).run(paidAmount, status, nowIso(), invoiceId);
}

function createClientsRouter(db, broadcast) {
  const router = express.Router();

  router.get('/', (req, res) => {
    const rows = db.prepare(`
      SELECT
        c.*,
        COALESCE(j.total_jobs, 0) AS total_jobs,
        COALESCE(j.verification_pending_count, 0) AS verification_pending_count,
        COALESCE(j.total_billed, 0) AS total_billed,
        COALESCE(j.total_quantity, 0) AS total_quantity,
        COALESCE(j.total_area_sqft, 0) AS total_area_sqft,
        COALESCE(p.total_paid, 0) AS total_paid,
        COALESCE(e.event_count, 0) AS event_count,
        j.last_job_date
      FROM clients c
      LEFT JOIN (
        SELECT
          client_id,
          COUNT(*) FILTER (WHERE status != 'Voided') AS total_jobs,
          COUNT(*) FILTER (WHERE status = 'Rate Verification Required') AS verification_pending_count,
          SUM(CASE WHEN status != 'Voided' THEN total_amount ELSE 0 END) AS total_billed,
          SUM(CASE WHEN status != 'Voided' THEN quantity ELSE 0 END) AS total_quantity,
          SUM(CASE WHEN status != 'Voided' THEN area_sqft ELSE 0 END) AS total_area_sqft,
          MAX(job_date) AS last_job_date
        FROM print_jobs
        GROUP BY client_id
      ) j ON j.client_id = c.id
      LEFT JOIN (
        SELECT client_id, SUM(amount) AS total_paid
        FROM payments
        GROUP BY client_id
      ) p ON p.client_id = c.id
      LEFT JOIN (
        SELECT client_id, COUNT(*) AS event_count
        FROM client_events
        GROUP BY client_id
      ) e ON e.client_id = c.id
      ORDER BY total_billed DESC, c.name ASC
    `).all();

    const clients = rows.map((r) => {
      const billed = roundCurrency(r.total_billed);
      const paid = roundCurrency(r.total_paid);
      return {
        ...r,
        total_billed: billed,
        total_paid: paid,
        remaining_balance: roundCurrency(billed - paid),
      };
    });

    res.json({ clients });
  });

  router.post('/', (req, res) => {
    const { name, phone = '', email = '', address = '', gstin = '', notes = '' } = req.body || {};
    const cleanName = String(name || '').trim();
    if (!cleanName) {
      return res.status(400).json({ error: 'Client name is required.' });
    }

    const norm = normalizeText(cleanName);
    const existing = db.prepare('SELECT * FROM clients WHERE name_normalized = ?').get(norm);
    if (existing) {
      return res.status(409).json({ error: `Client "${existing.name}" already exists.` });
    }

    const ts = nowIso();
    const info = db.prepare(`
      INSERT INTO clients (name, name_normalized, phone, email, address, gstin, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      cleanName,
      norm,
      String(phone).trim(),
      String(email).trim(),
      String(address).trim(),
      String(gstin).trim(),
      String(notes).trim(),
      ts,
      ts
    );

    const created = db.prepare('SELECT * FROM clients WHERE id = ?').get(info.lastInsertRowid);
    broadcast({ type: 'clients_updated', client: created });
    res.status(201).json({ client: created });
  });

  router.put('/:id', (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM clients WHERE id = ?').get(id);
    if (!existing) {
      return res.status(404).json({ error: 'Client not found.' });
    }

    const { name, phone, email, address, gstin, notes } = req.body || {};
    const cleanName = name !== undefined ? String(name).trim() : existing.name;
    if (!cleanName) {
      return res.status(400).json({ error: 'Client name cannot be empty.' });
    }

    const norm = normalizeText(cleanName);
    const conflict = db.prepare('SELECT id FROM clients WHERE name_normalized = ? AND id != ?').get(norm, id);
    if (conflict) {
      return res.status(409).json({ error: 'Another client with this name already exists.' });
    }

    db.prepare(`
      UPDATE clients
      SET name = ?, name_normalized = ?, phone = ?, email = ?, address = ?, gstin = ?, notes = ?, updated_at = ?
      WHERE id = ?
    `).run(
      cleanName,
      norm,
      phone !== undefined ? String(phone).trim() : existing.phone,
      email !== undefined ? String(email).trim() : existing.email,
      address !== undefined ? String(address).trim() : existing.address,
      gstin !== undefined ? String(gstin).trim() : existing.gstin,
      notes !== undefined ? String(notes).trim() : existing.notes,
      nowIso(),
      id
    );

    const updated = db.prepare('SELECT * FROM clients WHERE id = ?').get(id);
    broadcast({ type: 'clients_updated', client: updated });
    res.json({ client: updated });
  });

  router.post('/bulk-delete', (req, res) => {
    const rawIds = Array.isArray(req.body && req.body.ids) ? req.body.ids : [];
    const ids = Array.from(new Set(rawIds.map((v) => Number(v)).filter((v) => Number.isInteger(v) && v > 0)));
    if (ids.length === 0) {
      return res.status(400).json({ error: 'Select at least one client to delete.' });
    }

    const placeholders = ids.map(() => '?').join(',');
    let deletedCount = 0;
    db.exec('BEGIN');
    try {
      const info = db.prepare(`DELETE FROM clients WHERE id IN (${placeholders})`).run(...ids);
      deletedCount = info.changes || 0;
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }

    broadcast({ type: 'clients_deleted', ids });
    res.json({ deleted: true, deletedCount, ids });
  });

  router.delete('/:id', (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM clients WHERE id = ?').get(id);
    if (!existing) {
      return res.status(404).json({ error: 'Client not found.' });
    }

    db.prepare('DELETE FROM clients WHERE id = ?').run(id);
    broadcast({ type: 'clients_deleted', id });
    res.json({ deleted: true, id });
  });

  router.get('/:id/ledger', (req, res) => {
    const id = Number(req.params.id);
    const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(id);
    if (!client) {
      return res.status(404).json({ error: 'Client not found.' });
    }

    const events = db.prepare(`
      SELECT
        ce.*,
        COUNT(pj.id) FILTER (WHERE pj.status != 'Voided') AS job_count,
        COUNT(pj.id) FILTER (WHERE pj.status = 'Rate Verification Required') AS pending_count,
        COALESCE(SUM(CASE WHEN pj.status != 'Voided' THEN pj.total_amount ELSE 0 END), 0) AS total_billed,
        COALESCE(SUM(CASE WHEN pj.status != 'Voided' THEN pj.quantity ELSE 0 END), 0) AS total_quantity,
        COALESCE(SUM(CASE WHEN pj.status != 'Voided' THEN pj.area_sqft ELSE 0 END), 0) AS total_area_sqft
      FROM client_events ce
      LEFT JOIN print_jobs pj ON pj.event_id = ce.id
      WHERE ce.client_id = ?
      GROUP BY ce.id
      ORDER BY ce.created_at DESC
    `).all(id);

    const eventPaidRows = db.prepare(`
      SELECT event_id, COALESCE(SUM(amount), 0) AS paid
      FROM payments
      WHERE client_id = ? AND event_id IS NOT NULL
      GROUP BY event_id
    `).all(id);
    const eventPaidMap = new Map(eventPaidRows.map((r) => [r.event_id, roundCurrency(r.paid)]));

    const enrichedEvents = events.map((ev) => {
      const billed = roundCurrency(ev.total_billed);
      const paid = eventPaidMap.get(ev.id) || 0;
      return {
        ...ev,
        total_billed: billed,
        total_paid: paid,
        remaining_balance: roundCurrency(billed - paid),
      };
    });

    const rawJobs = db.prepare(`
      SELECT pj.*, ce.name AS event_name
      FROM print_jobs pj
      JOIN client_events ce ON ce.id = pj.event_id
      WHERE pj.client_id = ?
      ORDER BY pj.job_date DESC, pj.id DESC
    `).all(id);

    const files = db.prepare(`
      SELECT jf.*
      FROM job_files jf
      JOIN print_jobs pj ON pj.id = jf.job_id
      WHERE pj.client_id = ?
      ORDER BY jf.id ASC
    `).all(id);

    const filesByJob = new Map();
    for (const f of files) {
      if (!filesByJob.has(f.job_id)) filesByJob.set(f.job_id, []);
      filesByJob.get(f.job_id).push(f);
    }

    const jobs = rawJobs.map((j) => ({
      ...j,
      files: filesByJob.get(j.id) || [],
    }));

    const payments = db.prepare(`
      SELECT p.*, ce.name AS event_name, inv.invoice_number
      FROM payments p
      LEFT JOIN client_events ce ON ce.id = p.event_id
      LEFT JOIN invoices inv ON inv.id = p.invoice_id
      WHERE p.client_id = ?
      ORDER BY p.payment_date DESC, p.id DESC
    `).all(id);

    const invoices = db.prepare(`
      SELECT inv.*, ce.name AS event_name
      FROM invoices inv
      LEFT JOIN client_events ce ON ce.id = inv.event_id
      WHERE inv.client_id = ?
      ORDER BY inv.invoice_date DESC, inv.id DESC
    `).all(id);

    // Date-wise chronological transaction ledger with running balance
    const chronoEntries = [];
    for (const j of jobs) {
      if (j.status === 'Voided') continue;
      chronoEntries.push({
        uid: `job-${j.id}`,
        type: 'BILL',
        date: j.job_date,
        timestamp: j.detected_at,
        event_name: j.event_name,
        description: `${j.primary_filename} (${j.p_name || j.material || 'Unknown'}${j.material && j.p_name && j.material !== j.p_name ? ` - Material: ${j.material}` : ''} ${j.width && j.height ? `${j.width}x${j.height}` : '-'}, Qty ${j.quantity || 0})`,
        status: j.status,
        debit: roundCurrency(j.total_amount),
        credit: 0,
        job_id: j.id,
      });
    }

    for (const p of payments) {
      chronoEntries.push({
        uid: `pay-${p.id}`,
        type: 'PAYMENT',
        date: p.payment_date,
        timestamp: p.created_at,
        event_name: p.event_name || 'Account Payment',
        description: `${p.payment_method}${p.reference_no ? ` (${p.reference_no})` : ''}${p.notes ? ` — ${p.notes}` : ''}`,
        status: 'Paid',
        debit: 0,
        credit: roundCurrency(p.amount),
        payment_id: p.id,
      });
    }

    chronoEntries.sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      return a.timestamp.localeCompare(b.timestamp);
    });

    let running = 0;
    const transactions = chronoEntries.map((entry) => {
      running = roundCurrency(running + entry.debit - entry.credit);
      return {
        ...entry,
        running_balance: running,
      };
    });

    const totalBilled = roundCurrency(
      jobs.filter((j) => j.status !== 'Voided').reduce((acc, j) => acc + (Number(j.total_amount) || 0), 0)
    );
    const totalPaid = roundCurrency(
      payments.reduce((acc, p) => acc + (Number(p.amount) || 0), 0)
    );
    const totalQuantity = roundCurrency(
      jobs.filter((j) => j.status !== 'Voided').reduce((acc, j) => acc + (Number(j.quantity) || 0), 0)
    );
    const totalArea = roundCurrency(
      jobs.filter((j) => j.status !== 'Voided').reduce((acc, j) => acc + (Number(j.area_sqft) || 0), 0)
    );
    const pendingVerification = jobs.filter((j) => j.status === 'Rate Verification Required').length;

    res.json({
      client,
      summary: {
        total_billed: totalBilled,
        total_paid: totalPaid,
        remaining_balance: roundCurrency(totalBilled - totalPaid),
        total_jobs: jobs.filter((j) => j.status !== 'Voided').length,
        pending_verification: pendingVerification,
        total_quantity: totalQuantity,
        total_area_sqft: totalArea,
      },
      events: enrichedEvents,
      jobs,
      payments,
      invoices,
      transactions: [...transactions].reverse(),
    });
  });

  router.post('/:id/payments', (req, res) => {
    const clientId = Number(req.params.id);
    const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(clientId);
    if (!client) {
      return res.status(404).json({ error: 'Client not found.' });
    }

    const {
      amount,
      payment_date,
      payment_method = 'UPI',
      event_id = null,
      invoice_id = null,
      reference_no = '',
      notes = '',
    } = req.body || {};

    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      return res.status(400).json({ error: 'Payment amount must be greater than zero.' });
    }

    const pDate = String(payment_date || todayDate()).slice(0, 10);
    const evId = event_id ? Number(event_id) : null;
    const invId = invoice_id ? Number(invoice_id) : null;

    if (evId) {
      const ev = db.prepare('SELECT id FROM client_events WHERE id = ? AND client_id = ?').get(evId, clientId);
      if (!ev) return res.status(400).json({ error: 'Selected event does not belong to this client.' });
    }
    if (invId) {
      const inv = db.prepare('SELECT id FROM invoices WHERE id = ? AND client_id = ?').get(invId, clientId);
      if (!inv) return res.status(400).json({ error: 'Selected invoice does not belong to this client.' });
    }

    const info = db.prepare(`
      INSERT INTO payments (client_id, event_id, invoice_id, amount, payment_date, payment_method, reference_no, notes, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      clientId,
      evId,
      invId,
      roundCurrency(amt),
      pDate,
      String(payment_method || 'UPI').trim(),
      String(reference_no || '').trim(),
      String(notes || '').trim(),
      nowIso()
    );

    if (invId) {
      recalculateInvoicePaidStatus(db, invId);
    }

    const payment = db.prepare('SELECT * FROM payments WHERE id = ?').get(info.lastInsertRowid);
    broadcast({ type: 'payment_recorded', clientId, payment });
    res.status(201).json({ payment });
  });

  router.delete('/payments/:paymentId', (req, res) => {
    const paymentId = Number(req.params.paymentId);
    const existing = db.prepare('SELECT * FROM payments WHERE id = ?').get(paymentId);
    if (!existing) {
      return res.status(404).json({ error: 'Payment not found.' });
    }

    db.prepare('DELETE FROM payments WHERE id = ?').run(paymentId);
    if (existing.invoice_id) {
      recalculateInvoicePaidStatus(db, existing.invoice_id);
    }

    broadcast({ type: 'payment_deleted', clientId: existing.client_id, paymentId });
    res.json({ deleted: true, id: paymentId });
  });

  return router;
}

module.exports = createClientsRouter;
