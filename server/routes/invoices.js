const express = require('express');
const { nowIso, todayDate, getAllSettings } = require('../../shared/db');
const { roundCurrency } = require('../../shared/pricingEngine');
const { generateInvoicePdfBuffer } = require('../invoicePdf');

function generateNextInvoiceNumber(db, prefix = 'AV') {
  const year = new Date().getFullYear();
  const basePrefix = `${prefix}-${year}-`;
  const rows = db.prepare(`
    SELECT invoice_number FROM invoices WHERE invoice_number LIKE ?
  `).all(`${basePrefix}%`);

  let maxSeq = 0;
  for (const r of rows) {
    const tail = r.invoice_number.slice(basePrefix.length);
    const num = Number.parseInt(tail, 10);
    if (Number.isFinite(num) && num > maxSeq) maxSeq = num;
  }

  return `${basePrefix}${String(maxSeq + 1).padStart(4, '0')}`;
}

function createInvoicesRouter(db, broadcast) {
  const router = express.Router();

  router.get('/', (req, res) => {
    const { clientId, status } = req.query;
    const clauses = [];
    const params = [];

    if (clientId) {
      clauses.push('inv.client_id = ?');
      params.push(Number(clientId));
    }
    if (status && status !== 'ALL') {
      clauses.push('inv.status = ?');
      params.push(status);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const invoices = db.prepare(`
      SELECT
        inv.*,
        c.name AS client_name,
        ce.name AS event_name,
        (SELECT COUNT(*) FROM invoice_items ii WHERE ii.invoice_id = inv.id) AS item_count
      FROM invoices inv
      JOIN clients c ON c.id = inv.client_id
      LEFT JOIN client_events ce ON ce.id = inv.event_id
      ${where}
      ORDER BY inv.invoice_date DESC, inv.id DESC
    `).all(...params);

    const enriched = invoices.map((inv) => ({
      ...inv,
      remaining_balance: roundCurrency(Math.max(0, Number(inv.final_total) - Number(inv.paid_amount))),
    }));

    res.json({ invoices: enriched });
  });

  router.get('/:id', (req, res) => {
    const id = Number(req.params.id);
    const invoice = db.prepare(`
      SELECT inv.*, c.name AS client_name, c.phone AS client_phone, c.email AS client_email,
             c.address AS client_address, c.gstin AS client_gstin, ce.name AS event_name
      FROM invoices inv
      JOIN clients c ON c.id = inv.client_id
      LEFT JOIN client_events ce ON ce.id = inv.event_id
      WHERE inv.id = ?
    `).get(id);

    if (!invoice) {
      return res.status(404).json({ error: 'Invoice not found.' });
    }

    const items = db.prepare('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC').all(id);
    res.json({
      invoice: {
        ...invoice,
        remaining_balance: roundCurrency(Math.max(0, Number(invoice.final_total) - Number(invoice.paid_amount))),
      },
      items,
    });
  });

  router.post('/', (req, res) => {
    const {
      client_id,
      event_id = null,
      job_ids = null,
      discount_amount = 0,
      paid_amount = null,
      invoice_date = todayDate(),
      notes = '',
      use_client_payments = false,
    } = req.body || {};

    const clientId = Number(client_id);
    const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(clientId);
    if (!client) {
      return res.status(404).json({ error: 'Client not found.' });
    }

    const evId = event_id ? Number(event_id) : null;
    if (evId) {
      const ev = db.prepare('SELECT * FROM client_events WHERE id = ? AND client_id = ?').get(evId, clientId);
      if (!ev) return res.status(400).json({ error: 'Selected event does not belong to this client.' });
    }

    let jobs;
    if (Array.isArray(job_ids) && job_ids.length > 0) {
      const placeholders = job_ids.map(() => '?').join(',');
      jobs = db.prepare(`
        SELECT pj.*, ce.name AS event_name
        FROM print_jobs pj
        JOIN client_events ce ON ce.id = pj.event_id
        WHERE pj.client_id = ? AND pj.id IN (${placeholders}) AND pj.status IN ('Auto-Billed', 'Verified')
        ORDER BY pj.job_date ASC, pj.id ASC
      `).all(clientId, ...job_ids.map(Number));
    } else if (evId) {
      jobs = db.prepare(`
        SELECT pj.*, ce.name AS event_name
        FROM print_jobs pj
        JOIN client_events ce ON ce.id = pj.event_id
        WHERE pj.client_id = ? AND pj.event_id = ? AND pj.status IN ('Auto-Billed', 'Verified')
        ORDER BY pj.job_date ASC, pj.id ASC
      `).all(clientId, evId);
    } else {
      jobs = db.prepare(`
        SELECT pj.*, ce.name AS event_name
        FROM print_jobs pj
        JOIN client_events ce ON ce.id = pj.event_id
        WHERE pj.client_id = ? AND pj.status IN ('Auto-Billed', 'Verified')
        ORDER BY pj.job_date ASC, pj.id ASC
      `).all(clientId);
    }

    if (jobs.length === 0) {
      return res.status(400).json({
        error: 'No verified or auto-billed print jobs found for this selection. Resolve any jobs needing verification first.',
      });
    }

    const subtotal = roundCurrency(jobs.reduce((acc, j) => acc + (Number(j.total_amount) || 0), 0));
    const discount = roundCurrency(Math.max(0, Number(discount_amount) || 0));
    const finalTotal = roundCurrency(Math.max(0, subtotal - discount));

    let paid = Number(paid_amount);
    if (paid_amount === null || paid_amount === undefined || paid_amount === '') {
      if (use_client_payments) {
        const clientPaidRow = evId
          ? db.prepare('SELECT COALESCE(SUM(amount), 0) AS total FROM payments WHERE client_id = ? AND event_id = ?').get(clientId, evId)
          : db.prepare('SELECT COALESCE(SUM(amount), 0) AS total FROM payments WHERE client_id = ?').get(clientId);
        paid = Math.min(finalTotal, roundCurrency(clientPaidRow.total));
      } else {
        paid = 0;
      }
    }
    paid = roundCurrency(Math.max(0, paid || 0));

    let status = 'Unpaid';
    if (finalTotal <= 0 || paid >= finalTotal) {
      status = 'Paid';
    } else if (paid > 0) {
      status = 'Partial';
    }

    const settings = getAllSettings(db);
    const invoiceNumber = generateNextInvoiceNumber(db, settings.invoice_prefix || 'AV');
    const ts = nowIso();

    db.exec('BEGIN IMMEDIATE');
    let invoiceId;
    try {
      const info = db.prepare(`
        INSERT INTO invoices (
          invoice_number, client_id, event_id, invoice_date,
          subtotal, discount_amount, final_total, paid_amount, status, notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        invoiceNumber,
        clientId,
        evId,
        String(invoice_date).slice(0, 10),
        subtotal,
        discount,
        finalTotal,
        paid,
        status,
        String(notes || '').trim(),
        ts,
        ts
      );

      invoiceId = Number(info.lastInsertRowid);
      const insertItem = db.prepare(`
        INSERT INTO invoice_items (
          invoice_id, job_id, event_name, description, material, size_label, quantity, pricing_method, rate, amount
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const j of jobs) {
        const sizeLabel = j.width && j.height ? `${j.width}x${j.height}` : '-';
        insertItem.run(
          invoiceId,
          j.id,
          j.event_name,
          j.primary_filename,
          j.material || '-',
          sizeLabel,
          j.quantity,
          j.pricing_method || '-',
          j.applied_rate,
          j.total_amount
        );
      }

      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }

    const created = db.prepare(`
      SELECT inv.*, c.name AS client_name, ce.name AS event_name
      FROM invoices inv
      JOIN clients c ON c.id = inv.client_id
      LEFT JOIN client_events ce ON ce.id = inv.event_id
      WHERE inv.id = ?
    `).get(invoiceId);

    broadcast({ type: 'invoice_created', invoice: created });
    res.status(201).json({
      invoice: {
        ...created,
        remaining_balance: roundCurrency(Math.max(0, Number(created.final_total) - Number(created.paid_amount))),
      },
    });
  });

  router.put('/:id', (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM invoices WHERE id = ?').get(id);
    if (!existing) {
      return res.status(404).json({ error: 'Invoice not found.' });
    }

    const { discount_amount, paid_amount, notes } = req.body || {};
    const discount = discount_amount !== undefined ? roundCurrency(Math.max(0, Number(discount_amount) || 0)) : existing.discount_amount;
    const finalTotal = roundCurrency(Math.max(0, Number(existing.subtotal) - discount));
    const paid = paid_amount !== undefined ? roundCurrency(Math.max(0, Number(paid_amount) || 0)) : existing.paid_amount;

    let status = 'Unpaid';
    if (finalTotal <= 0 || paid >= finalTotal) {
      status = 'Paid';
    } else if (paid > 0) {
      status = 'Partial';
    }

    db.prepare(`
      UPDATE invoices
      SET discount_amount = ?, final_total = ?, paid_amount = ?, status = ?, notes = ?, updated_at = ?
      WHERE id = ?
    `).run(
      discount,
      finalTotal,
      paid,
      status,
      notes !== undefined ? String(notes).trim() : existing.notes,
      nowIso(),
      id
    );

    const updated = db.prepare('SELECT * FROM invoices WHERE id = ?').get(id);
    broadcast({ type: 'invoice_updated', invoice: updated });
    res.json({ invoice: updated });
  });

  router.delete('/:id', (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM invoices WHERE id = ?').get(id);
    if (!existing) {
      return res.status(404).json({ error: 'Invoice not found.' });
    }
    db.prepare('DELETE FROM invoices WHERE id = ?').run(id);
    broadcast({ type: 'invoice_deleted', id });
    res.json({ deleted: true, id });
  });

  router.get('/:id/pdf', async (req, res) => {
    const id = Number(req.params.id);
    const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(id);
    if (!invoice) {
      return res.status(404).json({ error: 'Invoice not found.' });
    }

    const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(invoice.client_id);
    const event = invoice.event_id
      ? db.prepare('SELECT * FROM client_events WHERE id = ?').get(invoice.event_id)
      : null;
    const items = db.prepare('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC').all(id);
    const settings = getAllSettings(db);

    const pdfBuffer = await generateInvoicePdfBuffer({ invoice, items, client, event, settings });
    const disposition = req.query.preview === '1' ? 'inline' : 'attachment';

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${disposition}; filename="${invoice.invoice_number}.pdf"`);
    res.send(pdfBuffer);
  });

  return router;
}

module.exports = createInvoicesRouter;
