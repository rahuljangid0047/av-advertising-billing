const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DEFAULT_DATA_DIR = process.env.VERCEL
  ? path.join(os.tmpdir(), 'av-advertising-data')
  : path.resolve(__dirname, '..', 'data');
const DEFAULT_DB_PATH = process.env.AV_DB_PATH
  ? path.resolve(process.env.AV_DB_PATH)
  : path.join(DEFAULT_DATA_DIR, 'av_advertising.db');

function normalizeText(value) {
  return String(value || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function nowIso() {
  return new Date().toISOString();
}

function todayDate() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function openDatabase(dbPath = DEFAULT_DB_PATH) {
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  initSchema(db);
  return db;
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rate_master (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      material TEXT NOT NULL,
      material_normalized TEXT NOT NULL,
      material_type TEXT NOT NULL DEFAULT '',
      material_type_normalized TEXT NOT NULL DEFAULT '',
      width REAL NOT NULL CHECK (width > 0),
      height REAL NOT NULL CHECK (height > 0),
      pricing_method TEXT NOT NULL CHECK (pricing_method IN ('Per Sheet', 'Per Piece', 'Per Square Foot')),
      rate REAL NOT NULL CHECK (rate >= 0),
      is_active INTEGER NOT NULL DEFAULT 1,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_rate_master_lookup
      ON rate_master (material_normalized, width, height, is_active);

    CREATE TABLE IF NOT EXISTS clients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      name_normalized TEXT NOT NULL UNIQUE,
      phone TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      gstin TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS client_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      name_normalized TEXT NOT NULL,
      event_date TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(client_id, name_normalized)
    );

    CREATE INDEX IF NOT EXISTS idx_client_events_client
      ON client_events (client_id);

    CREATE TABLE IF NOT EXISTS print_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      event_id INTEGER NOT NULL REFERENCES client_events(id) ON DELETE CASCADE,
      design_key TEXT NOT NULL,
      job_name TEXT NOT NULL,
      p_name TEXT NOT NULL DEFAULT '',
      date_folder TEXT NOT NULL DEFAULT '',
      function_name TEXT NOT NULL DEFAULT '',
      folder_material_type TEXT NOT NULL DEFAULT '',
      remarks TEXT NOT NULL DEFAULT '',
      primary_filename TEXT NOT NULL,
      material TEXT NOT NULL DEFAULT '',
      width REAL,
      height REAL,
      area_sqft REAL NOT NULL DEFAULT 0,
      quantity REAL NOT NULL DEFAULT 0,
      pricing_method TEXT NOT NULL DEFAULT '',
      applied_rate REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      rate_master_id INTEGER REFERENCES rate_master(id) ON DELETE SET NULL,
      status TEXT NOT NULL CHECK (status IN ('Auto-Billed', 'Rate Verification Required', 'Verified', 'Voided')),
      verification_reason TEXT NOT NULL DEFAULT '',
      is_manual_override INTEGER NOT NULL DEFAULT 0,
      detected_at TEXT NOT NULL,
      job_date TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(client_id, event_id, design_key)
    );

    CREATE INDEX IF NOT EXISTS idx_print_jobs_client_date
      ON print_jobs (client_id, job_date DESC);

    CREATE INDEX IF NOT EXISTS idx_print_jobs_status
      ON print_jobs (status);

    CREATE INDEX IF NOT EXISTS idx_print_jobs_date
      ON print_jobs (job_date);

    CREATE TABLE IF NOT EXISTS job_files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id INTEGER NOT NULL REFERENCES print_jobs(id) ON DELETE CASCADE,
      full_path TEXT NOT NULL,
      full_path_normalized TEXT NOT NULL UNIQUE,
      filename TEXT NOT NULL,
      extension TEXT NOT NULL,
      file_size INTEGER NOT NULL DEFAULT 0,
      detected_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_job_files_job
      ON job_files (job_id);

    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_number TEXT NOT NULL UNIQUE,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      event_id INTEGER REFERENCES client_events(id) ON DELETE SET NULL,
      invoice_date TEXT NOT NULL,
      subtotal REAL NOT NULL DEFAULT 0,
      discount_amount REAL NOT NULL DEFAULT 0,
      final_total REAL NOT NULL DEFAULT 0,
      paid_amount REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL CHECK (status IN ('Paid', 'Partial', 'Unpaid')),
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_invoices_client
      ON invoices (client_id, invoice_date DESC);

    CREATE TABLE IF NOT EXISTS invoice_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      job_id INTEGER REFERENCES print_jobs(id) ON DELETE SET NULL,
      event_name TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL,
      material TEXT NOT NULL DEFAULT '',
      size_label TEXT NOT NULL DEFAULT '',
      quantity REAL NOT NULL DEFAULT 0,
      pricing_method TEXT NOT NULL DEFAULT '',
      rate REAL NOT NULL DEFAULT 0,
      amount REAL NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      event_id INTEGER REFERENCES client_events(id) ON DELETE SET NULL,
      invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
      amount REAL NOT NULL CHECK (amount > 0),
      payment_date TEXT NOT NULL,
      payment_method TEXT NOT NULL DEFAULT 'UPI',
      reference_no TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_payments_client_date
      ON payments (client_id, payment_date DESC);

    CREATE TABLE IF NOT EXISTS monitor_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL,
      file_path TEXT NOT NULL DEFAULT '',
      client_name TEXT NOT NULL DEFAULT '',
      event_name TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL,
      job_id INTEGER,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_monitor_logs_created
      ON monitor_logs (created_at DESC);

    CREATE TABLE IF NOT EXISTS authorized_folders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      root_path TEXT NOT NULL,
      root_path_normalized TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      is_authorized INTEGER NOT NULL DEFAULT 1,
      last_scanned_at TEXT NOT NULL DEFAULT '',
      total_folders INTEGER NOT NULL DEFAULT 0,
      total_files INTEGER NOT NULL DEFAULT 0,
      total_size_bytes INTEGER NOT NULL DEFAULT 0,
      skipped_count INTEGER NOT NULL DEFAULT 0,
      last_scan_summary TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scanned_folders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      root_id INTEGER NOT NULL REFERENCES authorized_folders(id) ON DELETE CASCADE,
      folder_name TEXT NOT NULL,
      full_path TEXT NOT NULL,
      full_path_normalized TEXT NOT NULL,
      relative_path TEXT NOT NULL,
      parent_path TEXT NOT NULL,
      parent_folder_name TEXT NOT NULL,
      depth INTEGER NOT NULL DEFAULT 0,
      created_date TEXT NOT NULL,
      last_modified_date TEXT NOT NULL,
      UNIQUE(root_id, full_path_normalized)
    );

    CREATE INDEX IF NOT EXISTS idx_scanned_folders_root_parent
      ON scanned_folders (root_id, parent_path);

    CREATE TABLE IF NOT EXISTS scanned_files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      root_id INTEGER NOT NULL REFERENCES authorized_folders(id) ON DELETE CASCADE,
      file_name TEXT NOT NULL,
      file_extension TEXT NOT NULL,
      file_type TEXT NOT NULL,
      file_size INTEGER NOT NULL DEFAULT 0,
      created_date TEXT NOT NULL,
      last_modified_date TEXT NOT NULL,
      full_path TEXT NOT NULL,
      full_path_normalized TEXT NOT NULL,
      relative_path TEXT NOT NULL,
      parent_path TEXT NOT NULL,
      parent_folder_name TEXT NOT NULL,
      depth INTEGER NOT NULL DEFAULT 1,
      last_seen_at TEXT NOT NULL,
      UNIQUE(root_id, full_path_normalized)
    );

    CREATE INDEX IF NOT EXISTS idx_scanned_files_root_type
      ON scanned_files (root_id, file_type);

    CREATE INDEX IF NOT EXISTS idx_scanned_files_root_parent
      ON scanned_files (root_id, parent_path);
  `);

  migrateSchema(db);
  seedDefaults(db);
}

function migrateSchema(db) {
  const rateCols = db.prepare('PRAGMA table_info(rate_master)').all().map((c) => c.name);
  if (!rateCols.includes('material_type')) {
    db.exec("ALTER TABLE rate_master ADD COLUMN material_type TEXT NOT NULL DEFAULT ''");
  }
  if (!rateCols.includes('material_type_normalized')) {
    db.exec("ALTER TABLE rate_master ADD COLUMN material_type_normalized TEXT NOT NULL DEFAULT ''");
  }

  const cols = db.prepare('PRAGMA table_info(print_jobs)').all().map((c) => c.name);
  if (!cols.includes('p_name')) {
    db.exec("ALTER TABLE print_jobs ADD COLUMN p_name TEXT NOT NULL DEFAULT ''");
  }
  if (!cols.includes('date_folder')) {
    db.exec("ALTER TABLE print_jobs ADD COLUMN date_folder TEXT NOT NULL DEFAULT ''");
  }
  if (!cols.includes('function_name')) {
    db.exec("ALTER TABLE print_jobs ADD COLUMN function_name TEXT NOT NULL DEFAULT ''");
  }
  if (!cols.includes('folder_material_type')) {
    db.exec("ALTER TABLE print_jobs ADD COLUMN folder_material_type TEXT NOT NULL DEFAULT ''");
  }
  if (!cols.includes('remarks')) {
    db.exec("ALTER TABLE print_jobs ADD COLUMN remarks TEXT NOT NULL DEFAULT ''");
  }
}

function getSetting(db, key, fallback = '') {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function setSetting(db, key, value) {
  const ts = nowIso();
  db.prepare(`
    INSERT INTO app_settings (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(key, String(value), ts);
}

function getAllSettings(db) {
  const rows = db.prepare('SELECT key, value FROM app_settings').all();
  const out = {};
  for (const row of rows) {
    out[row.key] = row.value;
  }
  return out;
}

function seedDefaults(db) {
  const ts = nowIso();
  const defaultSettings = {
    watch_folder: process.env.AV_WATCH_FOLDER || 'D:\\Printing Work',
    business_name: 'AV Advertising',
    business_tagline: 'Large Format Printing, Signage & Display Solutions',
    business_phone: '+91 98765 43210',
    business_email: 'billing@avadvertising.in',
    business_address: 'Main Market Road, Printing Hub',
    business_gstin: '',
    invoice_prefix: 'AV',
  };

  const insertSetting = db.prepare(`
    INSERT OR IGNORE INTO app_settings (key, value, updated_at)
    VALUES (?, ?, ?)
  `);

  for (const [k, v] of Object.entries(defaultSettings)) {
    insertSetting.run(k, v, ts);
  }

  const alreadySeeded = getSetting(db, 'seeded_rates', '0');
  const rateCount = db.prepare('SELECT COUNT(*) AS cnt FROM rate_master').get().cnt;
  if (alreadySeeded !== '1' && rateCount === 0) {
    const starterRates = [
      { material: 'Flex', width: 2, height: 2, pricing_method: 'Per Sheet', rate: 2000, notes: 'Standard 2x2 Flex sheet' },
      { material: 'Flex', width: 2, height: 3, pricing_method: 'Per Sheet', rate: 2500, notes: 'Standard 2x3 Flex sheet' },
      { material: 'Sunboard', width: 2, height: 2, pricing_method: 'Per Sheet', rate: 1500, notes: 'Standard 2x2 Sunboard sheet' },
      { material: 'Vinyl', width: 3, height: 4, pricing_method: 'Per Sheet', rate: 1800, notes: '3x4 Vinyl print sheet' },
      { material: 'Backlit', width: 4, height: 6, pricing_method: 'Per Sheet', rate: 4800, notes: '4x6 Backlit display sheet' },
      { material: 'Foam Board', width: 2, height: 3, pricing_method: 'Per Piece', rate: 1650, notes: '2x3 Foam Board piece' },
    ];

    const insertRate = db.prepare(`
      INSERT INTO rate_master (
        material, material_normalized, width, height, pricing_method, rate, is_active, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
    `);

    for (const r of starterRates) {
      insertRate.run(
        r.material,
        normalizeText(r.material),
        r.width,
        r.height,
        r.pricing_method,
        r.rate,
        r.notes,
        ts,
        ts
      );
    }
    setSetting(db, 'seeded_rates', '1');
  }
}

module.exports = {
  DEFAULT_DB_PATH,
  openDatabase,
  normalizeText,
  nowIso,
  todayDate,
  getSetting,
  setSetting,
  getAllSettings,
};
