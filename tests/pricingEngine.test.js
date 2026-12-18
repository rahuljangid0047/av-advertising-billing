const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { openDatabase } = require('../shared/db');
const { parseJobFilename } = require('../shared/parser');
const { processDetectedFile } = require('../shared/pricingEngine');
const { scanDirectoryOnce, createFolderWatcher } = require('../agent/monitor');
const { createApp } = require('../server/index');

function createTempContext() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'av-billing-test-'));
  const dbPath = path.join(tempDir, 'test.db');
  const watchRoot = path.join(tempDir, 'Printing Work');
  fs.mkdirSync(watchRoot, { recursive: true });
  return { tempDir, dbPath, watchRoot };
}

function cleanupTempContext(ctx, db) {
  try {
    if (db) db.close();
  } catch {
    // ignore
  }
  fs.rmSync(ctx.tempDir, { recursive: true, force: true });
}

function requestJson(baseUrl, method, route, body = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(route, baseUrl);
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        headers: payload
          ? {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload),
            }
          : {},
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const contentType = res.headers['content-type'] || '';
          if (contentType.includes('application/pdf')) {
            resolve({ status: res.statusCode, buffer: buf, headers: res.headers });
          } else {
            const text = buf.toString('utf8');
            resolve({
              status: res.statusCode,
              data: text ? JSON.parse(text) : {},
              headers: res.headers,
            });
          }
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('Filename parser extracts dimensions, material, quantity and rejects ambiguous files', () => {
  const p1 = parseJobFilename('2x2_Flex_Qty5.pdf', ['Flex', 'Sunboard']);
  assert.equal(p1.ambiguous, false);
  assert.equal(p1.width, 2);
  assert.equal(p1.height, 2);
  assert.equal(p1.material, 'Flex');
  assert.equal(p1.quantity, 5);

  const p2 = parseJobFilename('2x3-Sunboard-4pcs.cdr', ['Flex', 'Sunboard']);
  assert.equal(p2.ambiguous, false);
  assert.equal(p2.width, 2);
  assert.equal(p2.height, 3);
  assert.equal(p2.material, 'Sunboard');
  assert.equal(p2.quantity, 4);

  const p3 = parseJobFilename('4x6_Foam_Board_Q3.jpg', ['Foam Board', 'Flex']);
  assert.equal(p3.ambiguous, false);
  assert.equal(p3.width, 4);
  assert.equal(p3.height, 6);
  assert.equal(p3.material, 'Foam Board');
  assert.equal(p3.quantity, 3);

  // Must NOT treat year 2026 as quantity
  const pYear = parseJobFilename('Wedding_2026_2x2_Flex.pdf', ['Flex']);
  assert.equal(pYear.ambiguous, true);
  assert.equal(pYear.quantity, null);

  const pMissing = parseJobFilename('Stage_Backdrop_Final.pdf', ['Flex']);
  assert.equal(pMissing.ambiguous, true);
});

test('Auto pricing calculation, multi-format deduplication, verification rules, and historical snapshot', () => {
  const ctx = createTempContext();
  const db = openDatabase(ctx.dbPath);

  try {
    // 1. Automatic Calculation Example: Ashok / Wedding 2026 / 2x2_Flex_Qty5.pdf => 5 * 2000 = 10000
    const jobDir = path.join(ctx.watchRoot, 'Ashok', 'Wedding 2026');
    fs.mkdirSync(jobDir, { recursive: true });
    const pdfPath = path.join(jobDir, '2x2_Flex_Qty5.pdf');
    fs.writeFileSync(pdfPath, 'dummy pdf');

    const res1 = processDetectedFile(db, ctx.watchRoot, pdfPath);
    assert.equal(res1.outcome, 'created');
    assert.equal(res1.client.name, 'Ashok');
    assert.equal(res1.event.name, 'Wedding 2026');
    assert.equal(res1.job.status, 'Auto-Billed');
    assert.equal(res1.job.applied_rate, 2000);
    assert.equal(res1.job.total_amount, 10000);
    assert.equal(res1.job.area_sqft, 20);

    // 2. Same design exported as CDR, JPG, PNG -> NO duplicate billing!
    for (const ext of ['.cdr', '.jpg', '.png']) {
      const exportPath = path.join(jobDir, `2x2_Flex_Qty5${ext}`);
      fs.writeFileSync(exportPath, `dummy ${ext}`);
      const dupRes = processDetectedFile(db, ctx.watchRoot, exportPath);
      assert.equal(dupRes.outcome, 'duplicate_format');
      assert.equal(dupRes.job.id, res1.job.id);
    }

    // Re-scanning directory should create 0 new jobs
    const scanRes = scanDirectoryOnce(db, ctx.watchRoot);
    assert.equal(scanRes.created, 0);
    assert.equal(scanRes.duplicateFile, 4);

    // Verify only 1 job exists and total billed is still 10000
    const jobCount = db.prepare('SELECT COUNT(*) AS cnt FROM print_jobs').get().cnt;
    assert.equal(jobCount, 1);

    // 3. Missing rate -> Never guesses, marks "Rate Verification Required"
    const missingRatePath = path.join(jobDir, '5x10_Vinyl_Qty2.pdf');
    fs.writeFileSync(missingRatePath, 'dummy');
    const resMissing = processDetectedFile(db, ctx.watchRoot, missingRatePath);
    assert.equal(resMissing.outcome, 'created');
    assert.equal(resMissing.job.status, 'Rate Verification Required');
    assert.equal(resMissing.job.total_amount, 0);
    assert.match(resMissing.job.verification_reason, /No matching rate/i);

    // 4. Historical snapshot protection: update 2x2 Flex rate to 3000; old job stays 10000
    db.prepare(`
      UPDATE rate_master SET rate = 3000 WHERE material_normalized = 'flex' AND width = 2 AND height = 2
    `).run();

    const oldJob = db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(res1.job.id);
    assert.equal(oldJob.applied_rate, 2000);
    assert.equal(oldJob.total_amount, 10000);

    // New job after rate change gets new rate 3000 * 2 = 6000
    const newJobPath = path.join(jobDir, '2x2_Flex_Qty2_Stage.pdf');
    fs.writeFileSync(newJobPath, 'dummy');
    const resNewRate = processDetectedFile(db, ctx.watchRoot, newJobPath);
    assert.equal(resNewRate.job.applied_rate, 3000);
    assert.equal(resNewRate.job.total_amount, 6000);

    // 5. Multiple matching rates -> Rate Verification Required
    db.prepare(`
      INSERT INTO rate_master (material, material_normalized, width, height, pricing_method, rate, is_active, created_at, updated_at)
      VALUES ('Flex', 'flex', 2, 2, 'Per Piece', 3200, 1, datetime('now'), datetime('now'))
    `).run();
    const ambigRatePath = path.join(jobDir, '2x2_Flex_Qty1_Extra.pdf');
    fs.writeFileSync(ambigRatePath, 'dummy');
    const resDupRate = processDetectedFile(db, ctx.watchRoot, ambigRatePath);
    assert.equal(resDupRate.job.status, 'Rate Verification Required');
    assert.match(resDupRate.job.verification_reason, /Multiple matching rates/i);
  } finally {
    cleanupTempContext(ctx, db);
  }
});

test('End-to-end API: Rate Master, Ledger, Payments, Dashboard KPIs, and PDF Invoice', async () => {
  const ctx = createTempContext();
  const instance = createApp({ dbPath: ctx.dbPath, embedMonitor: false });
  const server = instance.app.listen(0);

  try {
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Add Per Square Foot rate: 3x4 Acrylic @ Rs. 100 / sq.ft
    const rateRes = await requestJson(baseUrl, 'POST', '/api/rates', {
      material: 'Acrylic',
      width: 3,
      height: 4,
      pricing_method: 'Per Square Foot',
      rate: 100,
    });
    assert.equal(rateRes.status, 201);

    // Simulate Ashok / Wedding 2026 / 2x2_Flex_Qty5.pdf (Rs. 10,000)
    const sim1 = await requestJson(baseUrl, 'POST', '/api/jobs/simulate', {
      client_name: 'Ashok',
      event_name: 'Wedding 2026',
      filename: '2x2_Flex_Qty5.pdf',
    });
    assert.equal(sim1.status, 200);
    assert.equal(sim1.data.job.total_amount, 10000);

    // Simulate Acrylic per sq ft job: 3 * 4 * 2 * 100 = 2400
    const sim2 = await requestJson(baseUrl, 'POST', '/api/jobs/simulate', {
      client_name: 'Ashok',
      event_name: 'Wedding 2026',
      filename: '3x4_Acrylic_Qty2.pdf',
    });
    assert.equal(sim2.status, 200);
    assert.equal(sim2.data.job.total_amount, 2400);

    const clientId = sim1.data.client.id;
    const eventId = sim1.data.event.id;

    // Record partial payment of Rs. 4,400
    const payRes = await requestJson(baseUrl, 'POST', `/api/clients/${clientId}/payments`, {
      amount: 4400,
      payment_method: 'UPI',
      event_id: eventId,
      reference_no: 'UTR123456',
    });
    assert.equal(payRes.status, 201);

    // Check client ledger totals & running balance
    const ledgerRes = await requestJson(baseUrl, 'GET', `/api/clients/${clientId}/ledger`);
    assert.equal(ledgerRes.status, 200);
    assert.equal(ledgerRes.data.summary.total_billed, 12400);
    assert.equal(ledgerRes.data.summary.total_paid, 4400);
    assert.equal(ledgerRes.data.summary.remaining_balance, 8000);
    assert.equal(ledgerRes.data.transactions.length, 3);

    // Generate Invoice for Wedding 2026 with Rs. 400 discount
    const invRes = await requestJson(baseUrl, 'POST', '/api/invoices', {
      client_id: clientId,
      event_id: eventId,
      discount_amount: 400,
      use_client_payments: true,
    });
    assert.equal(invRes.status, 201);
    assert.equal(invRes.data.invoice.subtotal, 12400);
    assert.equal(invRes.data.invoice.final_total, 12000);
    assert.equal(invRes.data.invoice.paid_amount, 4400);
    assert.equal(invRes.data.invoice.status, 'Partial');

    // Download generated PDF & verify valid PDF header
    const pdfRes = await requestJson(baseUrl, 'GET', `/api/invoices/${invRes.data.invoice.id}/pdf`);
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.buffer.subarray(0, 5).toString('utf8'), '%PDF-');
    assert.ok(pdfRes.buffer.length > 1000);

    // Check Dashboard KPIs
    const dashRes = await requestJson(baseUrl, 'GET', '/api/dashboard');
    assert.equal(dashRes.status, 200);
    assert.equal(dashRes.data.kpis.total_billed, 12400);
    assert.equal(dashRes.data.kpis.total_paid, 4400);
    assert.equal(dashRes.data.kpis.total_pending_payments, 8000);
    assert.equal(dashRes.data.kpis.total_production_quantity, 7);
    assert.equal(dashRes.data.kpis.total_production_area_sqft, 44);
    assert.equal(dashRes.data.kpis.invoices_unpaid_count, 1);
  } finally {
    server.close();
    await instance.close();
    cleanupTempContext(ctx);
  }
});

test('Live folder watcher shares SQLite DB with web server and serves built frontend', async () => {
  const ctx = createTempContext();
  const instance = createApp({ dbPath: ctx.dbPath, embedMonitor: false });
  const server = instance.app.listen(0);
  const agentDb = openDatabase(ctx.dbPath);
  let watcher;

  try {
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Verify Express serves built frontend HTML & assets
    const htmlRes = await new Promise((resolve, reject) => {
      http.get(`${baseUrl}/`, (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => resolve({ status: res.statusCode, body: data }));
      }).on('error', reject);
    });
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.body, /AV Advertising/);

    // Start separate monitoring agent instance sharing the same SQLite DB
    const processedEvents = [];
    watcher = createFolderWatcher({
      db: agentDb,
      watchFolderOverride: ctx.watchRoot,
      serverUrl: baseUrl,
      onProcessed: (r) => processedEvents.push(r),
    });
    await watcher.start();

    // Drop a new job file into the watched folder
    const eventDir = path.join(ctx.watchRoot, 'Rohan', 'Expo 2026');
    fs.mkdirSync(eventDir, { recursive: true });
    fs.writeFileSync(path.join(eventDir, '2x3_Flex_Qty4.pdf'), 'live pdf bytes');

    // Wait up to 4 seconds for chokidar awaitWriteFinish + processing
    const deadline = Date.now() + 4500;
    while (processedEvents.length < 1 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 150));
    }

    assert.equal(processedEvents.length, 1);
    assert.equal(processedEvents[0].outcome, 'created');

    // Verify immediately reflected via Web Server API (2x3 Flex = 2500 * 4 = 10000)
    const jobsRes = await requestJson(baseUrl, 'GET', '/api/jobs');
    assert.equal(jobsRes.status, 200);
    assert.equal(jobsRes.data.jobs.length, 1);
    assert.equal(jobsRes.data.jobs[0].client_name, 'Rohan');
    assert.equal(jobsRes.data.jobs[0].event_name, 'Expo 2026');
    assert.equal(jobsRes.data.jobs[0].total_amount, 10000);

    // Delete file from disk -> live watcher must remove it from website DB immediately
    const liveFilePath = path.join(eventDir, '2x3_Flex_Qty4.pdf');
    fs.unlinkSync(liveFilePath);

    const delDeadline = Date.now() + 4500;
    while (processedEvents.length < 2 && Date.now() < delDeadline) {
      await new Promise((r) => setTimeout(r, 150));
    }

    assert.equal(processedEvents.length, 2);
    assert.equal(processedEvents[1].outcome, 'job_deleted');

    const jobsAfterDelete = await requestJson(baseUrl, 'GET', '/api/jobs');
    assert.equal(jobsAfterDelete.data.jobs.length, 0);
  } finally {
    if (watcher) await watcher.stop();
    server.close();
    await instance.close();
    cleanupTempContext(ctx, agentDb);
  }
});

test('AI fuzzy material detection, bulk client delete, and unsync folder work end-to-end', async () => {
  const blackback = parseJobFilename('B 4x6ft blackback 1pcs.tif');
  assert.equal(blackback.ambiguous, false);
  assert.equal(blackback.materialType, 'Black Back Flex');
  assert.equal(blackback.material, 'Flex');

  const blackbackWithFlex = parseJobFilename('7_7x7ft blackback flex 1pcs.tif');
  assert.equal(blackbackWithFlex.ambiguous, false);
  assert.equal(blackbackWithFlex.materialType, 'Black Back Flex');
  assert.equal(blackbackWithFlex.material, 'Flex');

  const matteTypo = parseJobFilename('2x4ft matte fler 2pcs.tif');
  assert.equal(matteTypo.ambiguous, false);
  assert.equal(matteTypo.materialType, 'Matte Flex');
  assert.equal(matteTypo.material, 'Flex');

  const solventTypo = parseJobFilename('A 2x3ft sovletn vinyl sunboard 1pcs.tif');
  assert.equal(solventTypo.ambiguous, false);
  assert.equal(solventTypo.materialType, 'Solvent Vinyl with Sunboard');
  assert.equal(solventTypo.material, 'Vinyl');

  const customTypo = parseJobFilename('2x2ft acylic miror 3pcs.pdf', ['Acrylic Mirror']);
  assert.equal(customTypo.ambiguous, false);
  assert.equal(customTypo.materialType, 'Acrylic Mirror');

  const whatsapp = parseJobFilename('WhatsApp Image 2026-11-21 at 22.51.19.jpeg');
  assert.equal(whatsapp.ambiguous, true);
  assert.equal(whatsapp.material, '');

  const ctx = createTempContext();
  const instance = createApp({ dbPath: ctx.dbPath, embedMonitor: false });
  const server = instance.app.listen(0);

  try {
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Sync 3 clients via browser sync
    const syncRes = await requestJson(baseUrl, 'POST', '/api/monitor/sync-browser-files', {
      folderName: 'vsb event',
      watch_folder: 'vsb event',
      files: [
        { relativePath: 'vsb event/August 2026/Nov 2026/B 4x6ft blackback 1pcs.tif', size: 1000 },
        { relativePath: 'vsb event/Dec 2026/Nov 2026/A 2x3ft sovletn vinyl sunboard 1pcs.tif', size: 1000 },
        { relativePath: 'vsb event/Nov 2026/Nov 2026/2x4ft matte fler 2pcs.tif', size: 1000 },
      ],
    });
    assert.equal(syncRes.status, 200);
    assert.equal(syncRes.data.summary.created, 3);

    const clientsBefore = await requestJson(baseUrl, 'GET', '/api/clients');
    assert.equal(clientsBefore.data.clients.length, 3);

    // Bulk delete 2 of the 3 clients
    const delIds = clientsBefore.data.clients.slice(0, 2).map((c) => c.id);
    const bulkRes = await requestJson(baseUrl, 'POST', '/api/clients/bulk-delete', { ids: delIds });
    assert.equal(bulkRes.status, 200);
    assert.equal(bulkRes.data.deletedCount, 2);

    const clientsAfterBulk = await requestJson(baseUrl, 'GET', '/api/clients');
    assert.equal(clientsAfterBulk.data.clients.length, 1);

    // Unsync folder removes remaining synced job & client cleanly
    const unsyncRes = await requestJson(baseUrl, 'POST', '/api/monitor/unsync', {});
    assert.equal(unsyncRes.status, 200);
    assert.equal(unsyncRes.data.deletedJobs, 1);
    assert.equal(unsyncRes.data.deletedClients, 1);

    const clientsFinal = await requestJson(baseUrl, 'GET', '/api/clients');
    assert.equal(clientsFinal.data.clients.length, 0);
  } finally {
    server.close();
    await instance.close();
    cleanupTempContext(ctx);
  }
});
