const express = require('express');
const { normalizeText, nowIso } = require('../../shared/db');

function createRatesRouter(db, broadcast) {
  const router = express.Router();

  router.get('/', (req, res) => {
    const rows = db.prepare(`
      SELECT *
      FROM rate_master
      ORDER BY material_normalized ASC, material_type_normalized ASC, width ASC, height ASC, id ASC
    `).all();

    // Count active duplicates so UI can highlight ambiguous Rate Master combos
    const activeComboCounts = new Map();
    for (const r of rows) {
      if (r.is_active) {
        const typeKey = r.material_type_normalized || '';
        const key =
          r.pricing_method === 'Per Square Foot' && Number(r.width) === 1 && Number(r.height) === 1
            ? `${r.material_normalized}|${typeKey}|sqft`
            : `${r.material_normalized}|${typeKey}|${r.width}|${r.height}`;
        activeComboCounts.set(key, (activeComboCounts.get(key) || 0) + 1);
      }
    }

    const enriched = rows.map((r) => {
      const typeKey = r.material_type_normalized || '';
      const key =
        r.pricing_method === 'Per Square Foot' && Number(r.width) === 1 && Number(r.height) === 1
          ? `${r.material_normalized}|${typeKey}|sqft`
          : `${r.material_normalized}|${typeKey}|${r.width}|${r.height}`;
      return {
        ...r,
        has_duplicate_combo: r.is_active ? activeComboCounts.get(key) > 1 : false,
      };
    });

    res.json({ rates: enriched });
  });

  router.post('/', (req, res) => {
    const {
      material,
      material_type = '',
      width = 1,
      height = 1,
      pricing_method = 'Per Square Foot',
      rate,
      is_active = 1,
      notes = '',
    } = req.body || {};

    const cleanMaterial = String(material || '').trim();
    const cleanType = String(material_type || '').trim();
    const w = Number(width) || 1;
    const h = Number(height) || 1;
    const price = Number(rate);
    const validMethods = ['Per Sheet', 'Per Piece', 'Per Square Foot'];

    if (!cleanMaterial) {
      return res.status(400).json({ error: 'Material name is required.' });
    }
    if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(h) || h <= 0) {
      return res.status(400).json({ error: 'Width and height must be positive numbers.' });
    }
    if (!validMethods.includes(pricing_method)) {
      return res.status(400).json({ error: 'Pricing method must be Per Square Foot.' });
    }
    if (!Number.isFinite(price) || price < 0) {
      return res.status(400).json({ error: 'Rate must be a valid non-negative number.' });
    }

    const ts = nowIso();
    const info = db.prepare(`
      INSERT INTO rate_master (
        material, material_normalized, material_type, material_type_normalized,
        width, height, pricing_method, rate, is_active, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      cleanMaterial,
      normalizeText(cleanMaterial),
      cleanType,
      normalizeText(cleanType),
      w,
      h,
      pricing_method,
      price,
      is_active ? 1 : 0,
      String(notes || '').trim(),
      ts,
      ts
    );

    const created = db.prepare('SELECT * FROM rate_master WHERE id = ?').get(info.lastInsertRowid);
    broadcast({ type: 'rates_updated', rate: created });
    res.status(201).json({ rate: created });
  });

  router.put('/:id', (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM rate_master WHERE id = ?').get(id);
    if (!existing) {
      return res.status(404).json({ error: 'Rate not found.' });
    }

    const { material, material_type, width, height, pricing_method, rate, is_active, notes } = req.body || {};
    const cleanMaterial = material !== undefined ? String(material).trim() : existing.material;
    const cleanType = material_type !== undefined ? String(material_type).trim() : existing.material_type || '';
    const w = width !== undefined ? Number(width) : existing.width;
    const h = height !== undefined ? Number(height) : existing.height;
    const method = pricing_method !== undefined ? pricing_method : existing.pricing_method;
    const price = rate !== undefined ? Number(rate) : existing.rate;
    const active = is_active !== undefined ? (is_active ? 1 : 0) : existing.is_active;
    const cleanNotes = notes !== undefined ? String(notes).trim() : existing.notes;

    const validMethods = ['Per Sheet', 'Per Piece', 'Per Square Foot'];
    if (!cleanMaterial) {
      return res.status(400).json({ error: 'Material name is required.' });
    }
    if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(h) || h <= 0) {
      return res.status(400).json({ error: 'Width and height must be positive numbers.' });
    }
    if (!validMethods.includes(method)) {
      return res.status(400).json({ error: 'Invalid pricing method.' });
    }
    if (!Number.isFinite(price) || price < 0) {
      return res.status(400).json({ error: 'Rate must be non-negative.' });
    }

    const ts = nowIso();
    // Updating Rate Master only affects future detected jobs.
    // Historical print_jobs keep their snapshotted applied_rate and total_amount untouched.
    db.prepare(`
      UPDATE rate_master
      SET material = ?, material_normalized = ?, material_type = ?, material_type_normalized = ?,
          width = ?, height = ?, pricing_method = ?, rate = ?, is_active = ?, notes = ?, updated_at = ?
      WHERE id = ?
    `).run(
      cleanMaterial,
      normalizeText(cleanMaterial),
      cleanType,
      normalizeText(cleanType),
      w,
      h,
      method,
      price,
      active,
      cleanNotes,
      ts,
      id
    );

    const updated = db.prepare('SELECT * FROM rate_master WHERE id = ?').get(id);
    broadcast({ type: 'rates_updated', rate: updated });
    res.json({ rate: updated });
  });

  router.delete('/:id', (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM rate_master WHERE id = ?').get(id);
    if (!existing) {
      return res.status(404).json({ error: 'Rate not found.' });
    }

    db.prepare('DELETE FROM rate_master WHERE id = ?').run(id);
    broadcast({ type: 'rates_updated', deletedId: id });
    res.json({ deleted: true, id });
  });

  return router;
}

module.exports = createRatesRouter;
