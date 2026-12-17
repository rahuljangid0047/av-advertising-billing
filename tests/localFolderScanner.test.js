const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const ExcelJS = require('exceljs');

const { classifyFileType } = require('../shared/localFolderScanner');
const { parseDateMonthFolder, parseJpgJobFilename } = require('../shared/parser');
const { createApp } = require('../server/index');
const { createLocalFolderAgentApp } = require('../agent/localFolderAgent');

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'av-scanner-test-'));
}

function requestJson(baseUrl, method, route, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(route, baseUrl);
    const payload = body ? JSON.stringify(body) : null;
    const reqHeaders = { ...headers };
    if (payload) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        headers: reqHeaders,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode,
            data: text ? JSON.parse(text) : {},
          });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('Classifies Excel, CSV, PDF, Word, Images, Videos, and Other files', () => {
  assert.equal(classifyFileType('.xlsx'), 'Excel');
  assert.equal(classifyFileType('.xls'), 'Excel');
  assert.equal(classifyFileType('.csv'), 'CSV');
  assert.equal(classifyFileType('.pdf'), 'PDF');
  assert.equal(classifyFileType('.docx'), 'Word');
  assert.equal(classifyFileType('.doc'), 'Word');
  assert.equal(classifyFileType('.png'), 'Images');
  assert.equal(classifyFileType('.jpg'), 'Images');
  assert.equal(classifyFileType('.mp4'), 'Videos');
  assert.equal(classifyFileType('.mkv'), 'Videos');
  assert.equal(classifyFileType('.zip'), 'Other files');
  assert.equal(classifyFileType(''), 'Other files');
});

test('Connects real folder, scans hierarchy recursively, supports search/sort/filter, rescans add/modify/delete without duplicates, and preserves original files', async () => {
  const tempRoot = createTempDir();
  const dbPath = path.join(tempRoot, 'scanner.db');
  const businessDir = path.join(tempRoot, 'Business Data');
  const financeDir = path.join(businessDir, 'Finance', '2026');
  const mediaDir = path.join(businessDir, 'Media');
  fs.mkdirSync(financeDir, { recursive: true });
  fs.mkdirSync(mediaDir, { recursive: true });

  const xlsxFile = path.join(financeDir, 'Q1_Sales.xlsx');
  const csvFile = path.join(financeDir, 'Expenses.csv');
  const pdfFile = path.join(businessDir, 'Company_Profile.pdf');
  const imgFile = path.join(mediaDir, 'Logo.png');
  const vidFile = path.join(mediaDir, 'Promo.mp4');
  const docFile = path.join(mediaDir, 'Proposal.docx');
  const otherFile = path.join(mediaDir, 'notes.txt');

  fs.writeFileSync(xlsxFile, 'excel-bytes-12345');
  fs.writeFileSync(csvFile, 'a,b\n1,2');
  fs.writeFileSync(pdfFile, '%PDF-1.4 dummy');
  fs.writeFileSync(imgFile, 'png');
  fs.writeFileSync(vidFile, 'video-bytes-long-payload');
  fs.writeFileSync(docFile, 'word');
  fs.writeFileSync(otherFile, 'notes');

  const instance = createApp({ dbPath, embedMonitor: false });
  const server = instance.app.listen(0);

  try {
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Invalid paths must return clean errors
    const missingRes = await requestJson(baseUrl, 'POST', '/api/local-folders/connect', {
      folder_path: path.join(tempRoot, 'DoesNotExist'),
    });
    assert.equal(missingRes.status, 400);
    assert.match(missingRes.data.error, /does not exist/i);

    const fileAsFolderRes = await requestJson(baseUrl, 'POST', '/api/local-folders/connect', {
      folder_path: pdfFile,
    });
    assert.equal(fileAsFolderRes.status, 400);
    assert.match(fileAsFolderRes.data.error, /not a folder/i);

    // Connect valid Business Data folder
    const connectRes = await requestJson(baseUrl, 'POST', '/api/local-folders/connect', {
      folder_path: businessDir,
    });
    assert.equal(connectRes.status, 201);
    const folderId = connectRes.data.folder.id;
    assert.equal(connectRes.data.summary.added, 7);
    assert.equal(connectRes.data.folders.length, 4); // Business Data, Finance, 2026, Media
    assert.equal(connectRes.data.files.length, 7);
    assert.equal(connectRes.data.countsByType.Excel, 1);
    assert.equal(connectRes.data.countsByType.CSV, 1);
    assert.equal(connectRes.data.countsByType.PDF, 1);
    assert.equal(connectRes.data.countsByType.Word, 1);
    assert.equal(connectRes.data.countsByType.Images, 1);
    assert.equal(connectRes.data.countsByType.Videos, 1);
    assert.equal(connectRes.data.countsByType['Other files'], 1);

    // Verify metadata fields on scanned file
    const excelEntry = connectRes.data.files.find((f) => f.file_name === 'Q1_Sales.xlsx');
    assert.equal(excelEntry.file_extension, '.xlsx');
    assert.equal(excelEntry.file_type, 'Excel');
    assert.equal(excelEntry.file_size, 17);
    assert.equal(excelEntry.parent_folder_name, '2026');
    assert.equal(excelEntry.full_path, xlsxFile);
    assert.ok(excelEntry.created_date);
    assert.ok(excelEntry.last_modified_date);

    // Re-connecting same folder does NOT duplicate files
    const reconnectRes = await requestJson(baseUrl, 'POST', '/api/local-folders/connect', {
      folder_path: businessDir,
    });
    assert.equal(reconnectRes.status, 201);
    assert.equal(reconnectRes.data.files.length, 7);
    assert.equal(reconnectRes.data.summary.added, 0);

    // Search, sort, and file-type filtering
    const filterRes = await requestJson(
      baseUrl,
      'GET',
      `/api/local-folders/${folderId}/data?fileType=Videos&sortBy=file_size&sortDir=desc`
    );
    assert.equal(filterRes.status, 200);
    assert.equal(filterRes.data.files.length, 1);
    assert.equal(filterRes.data.files[0].file_name, 'Promo.mp4');

    const searchRes = await requestJson(
      baseUrl,
      'GET',
      `/api/local-folders/${folderId}/data?search=Expenses`
    );
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.data.files.length, 1);
    assert.equal(searchRes.data.files[0].file_name, 'Expenses.csv');

    // Add one file, modify one file, delete one file on disk -> Rescan must detect all 3
    fs.writeFileSync(path.join(financeDir, 'Q2_Sales.xls'), 'new-xls');
    fs.writeFileSync(csvFile, 'a,b\n1,2\n3,4\n5,6');
    fs.unlinkSync(otherFile);

    const rescanRes = await requestJson(baseUrl, 'POST', `/api/local-folders/${folderId}/rescan`);
    assert.equal(rescanRes.status, 200);
    assert.equal(rescanRes.data.summary.added, 1);
    assert.equal(rescanRes.data.summary.modified, 1);
    assert.equal(rescanRes.data.summary.deleted, 1);
    assert.equal(rescanRes.data.files.length, 7);

    // Unauthorized folder access returns 403
    const unauthRes = await requestJson(baseUrl, 'GET', '/api/local-folders/99999/data');
    assert.equal(unauthRes.status, 403);

    // Disconnecting removes DB index, original files on disk remain untouched
    const discRes = await requestJson(baseUrl, 'DELETE', `/api/local-folders/${folderId}`);
    assert.equal(discRes.status, 200);
    assert.equal(fs.existsSync(xlsxFile), true);
    assert.equal(fs.existsSync(pdfFile), true);
  } finally {
    server.close();
    await instance.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('Local Folder Agent enforces Bearer token authentication for online-hosted mode', async () => {
  const tempRoot = createTempDir();
  const dbPath = path.join(tempRoot, 'agent.db');
  const tokenPath = path.join(tempRoot, '.agent_token');
  const dataDir = path.join(tempRoot, 'ClientDocs');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'Report.pdf'), '%PDF-1.4');

  const agent = createLocalFolderAgentApp({ dbPath, tokenPath, authToken: 'secret-test-token' });
  const server = agent.app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));

  try {
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    const noTokenRes = await requestJson(baseUrl, 'GET', '/api/local-folders');
    assert.equal(noTokenRes.status, 401);

    const badTokenRes = await requestJson(baseUrl, 'GET', '/api/local-folders', null, {
      Authorization: 'Bearer wrong-token',
    });
    assert.equal(badTokenRes.status, 401);

    const connectRes = await requestJson(
      baseUrl,
      'POST',
      '/api/local-folders/connect',
      { folder_path: dataDir },
      { Authorization: 'Bearer secret-test-token' }
    );
    assert.equal(connectRes.status, 201);
    assert.equal(connectRes.data.files.length, 1);
  } finally {
    server.close();
    agent.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('Sq.Ft Rate Master + Specific Folder Sync creates Clients, Date/Month folders, and parses JPG Height/Width/Qty/P Name', async () => {
  const d1 = parseDateMonthFolder('16 Dec 2026');
  assert.equal(d1.isDateMonthFolder, true);
  assert.equal(d1.detectedDate, '2026-12-16');

  const d2 = parseDateMonthFolder('16-12-2026');
  assert.equal(d2.isDateMonthFolder, true);
  assert.equal(d2.detectedDate, '2026-12-16');

  const jpg1 = parseJpgJobFilename('10x5_2_Flex_Banner.jpg', ['Flex', 'Sunboard']);
  assert.equal(jpg1.ambiguous, false);
  assert.equal(jpg1.height, 10);
  assert.equal(jpg1.width, 5);
  assert.equal(jpg1.quantity, 2);
  assert.equal(jpg1.pName, 'Flex Banner');
  assert.equal(jpg1.material, 'Flex');

  const jpg2 = parseJpgJobFilename('Flex_12_8_4_Shop_Board.jpg', ['Flex']);
  assert.equal(jpg2.ambiguous, false);
  assert.equal(jpg2.height, 12);
  assert.equal(jpg2.width, 8);
  assert.equal(jpg2.quantity, 4);
  assert.equal(jpg2.pName, 'Flex Shop Board');

  const tempRoot = createTempDir();
  const dbPath = path.join(tempRoot, 'sync-test.db');
  const specificRoot = path.join(tempRoot, 'Specific Client Data');
  const rameshDateDir = path.join(specificRoot, 'Ramesh Traders', '16 Dec 2026');
  const emptyClientDateDir = path.join(specificRoot, 'Mehta Jewels', '18 Dec 2026');
  fs.mkdirSync(rameshDateDir, { recursive: true });
  fs.mkdirSync(emptyClientDateDir, { recursive: true });

  fs.writeFileSync(path.join(rameshDateDir, '10x5_2_Flex_Main_Board.jpg'), 'jpg-bytes');
  fs.writeFileSync(path.join(rameshDateDir, '4x3_5_UnknownMedia.jpg'), 'jpg-bytes');

  const instance = createApp({ dbPath, embedMonitor: false });
  const server = instance.app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));

  try {
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Add Material-only Per Square Foot rate (Flex = Rs. 25 / sq.ft)
    const rateRes = await requestJson(baseUrl, 'POST', '/api/rates', {
      material: 'Flex',
      rate: 25,
      notes: 'Outdoor flex per sqft',
    });
    assert.equal(rateRes.status, 201);
    assert.equal(rateRes.data.rate.pricing_method, 'Per Square Foot');

    // Connect specific folder & sync to billing
    const connectRes = await requestJson(baseUrl, 'POST', '/api/local-folders/connect', {
      folder_path: specificRoot,
    });
    assert.equal(connectRes.status, 201);
    const folderId = connectRes.data.folder.id;

    const syncRes = await requestJson(baseUrl, 'POST', `/api/local-folders/${folderId}/sync-billing`, {});
    assert.equal(syncRes.status, 200);
    assert.equal(syncRes.data.syncResult.clientsTotal, 2);
    assert.equal(syncRes.data.syncResult.clientsCreated, 2);
    assert.equal(syncRes.data.syncResult.dateFoldersDetected, 2);
    assert.equal(syncRes.data.syncResult.created, 2);

    // Check clients table has both client folder names
    const clientsRes = await requestJson(baseUrl, 'GET', '/api/clients');
    const names = clientsRes.data.clients.map((c) => c.name).sort();
    assert.deepEqual(names, ['Mehta Jewels', 'Ramesh Traders']);

    // Check jobs table has Height, Width, Qty, P Name, Date Folder, and Sq.Ft calculation (10*5*2*25 = 2500)
    const jobsRes = await requestJson(baseUrl, 'GET', '/api/jobs');
    const flexJob = jobsRes.data.jobs.find((j) => j.primary_filename === '10x5_2_Flex_Main_Board.jpg');
    assert.ok(flexJob);
    assert.equal(flexJob.client_name, 'Ramesh Traders');
    assert.equal(flexJob.date_folder, '16 Dec 2026');
    assert.equal(flexJob.job_date, '2026-12-16');
    assert.equal(flexJob.height, 10);
    assert.equal(flexJob.width, 5);
    assert.equal(flexJob.quantity, 2);
    assert.equal(flexJob.p_name, 'Flex');
    assert.equal(flexJob.area_sqft, 100);
    assert.equal(flexJob.applied_rate, 25);
    assert.equal(flexJob.pricing_method, 'Per Square Foot');
    assert.equal(flexJob.total_amount, 2500);
    assert.equal(flexJob.status, 'Auto-Billed');

    const unknownJob = jobsRes.data.jobs.find((j) => j.primary_filename === '4x3_5_UnknownMedia.jpg');
    assert.equal(unknownJob.status, 'Rate Verification Required');
    assert.equal(unknownJob.p_name, 'UnknownMedia');

    // Re-syncing same folder must NEVER duplicate rows
    const resyncBilling = await requestJson(baseUrl, 'POST', `/api/local-folders/${folderId}/sync-billing`, {});
    assert.equal(resyncBilling.data.syncResult.created, 0);
    const jobsAfterResync = await requestJson(baseUrl, 'GET', '/api/jobs');
    assert.equal(jobsAfterResync.data.jobs.length, 2);

    // Filtering by client, year, month, and exact date
    const ramesh = clientsRes.data.clients.find((c) => c.name === 'Ramesh Traders');
    const filteredJobs = await requestJson(
      baseUrl,
      'GET',
      `/api/jobs?clientId=${ramesh.id}&year=2026&month=12&date=2026-12-16&status=Auto-Billed`
    );
    assert.equal(filteredJobs.status, 200);
    assert.equal(filteredJobs.data.jobs.length, 1);
    assert.equal(filteredJobs.data.jobs[0].primary_filename, '10x5_2_Flex_Main_Board.jpg');

    // Export filtered jobs to real Excel (.xlsx)
    const excelBuffer = await new Promise((resolve, reject) => {
      http.get(
        `${baseUrl}/api/jobs/export.xlsx?clientId=${ramesh.id}&year=2026&month=12&date=2026-12-16&status=Auto-Billed`,
        (res) => {
          assert.equal(res.statusCode, 200);
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve(Buffer.concat(chunks)));
        }
      ).on('error', reject);
    });
    assert.equal(excelBuffer.subarray(0, 2).toString('utf8'), 'PK');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(excelBuffer);
    const ws = wb.getWorksheet('Jobs & Verification');
    assert.ok(ws);
    // Row 1 = header, Row 2 = filtered job, Row 3 = TOTAL row
    assert.equal(ws.rowCount, 3);
    assert.equal(ws.getRow(2).getCell(2).value, '10x5_2_Flex_Main_Board.jpg');
    assert.equal(ws.getRow(2).getCell(14).value, 2500);

    // Deleting a file from disk + resync removes it from Jobs table
    fs.unlinkSync(path.join(rameshDateDir, '4x3_5_UnknownMedia.jpg'));
    const syncAfterDelete = await requestJson(baseUrl, 'POST', `/api/local-folders/${folderId}/sync-billing`, {});
    assert.equal(syncAfterDelete.data.syncResult.deleted, 1);
    const jobsAfterDiskDelete = await requestJson(baseUrl, 'GET', '/api/jobs');
    assert.equal(jobsAfterDiskDelete.data.jobs.length, 1);
    assert.equal(jobsAfterDiskDelete.data.jobs[0].primary_filename, '10x5_2_Flex_Main_Board.jpg');
  } finally {
    server.close();
    await instance.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('Material sub-types, folder-based Material Type column, and Remarks column work end-to-end', async () => {
  const tempRoot = createTempDir();
  const dbPath = path.join(tempRoot, 'materials-test.db');
  const rootDir = path.join(tempRoot, 'Clients');

  // Layout 1: Client / Date / Material Subfolder / Photo.jpg (filename has no material word)
  const dir1 = path.join(rootDir, 'Surya', '16 Dec 2026', 'Solvent Vinyl with Sunboard');
  // Layout 2: Client / Material Subfolder / Date / Photo.jpg
  const dir2 = path.join(rootDir, 'Surya', 'White Plotter', '17 Dec 2026');
  fs.mkdirSync(dir1, { recursive: true });
  fs.mkdirSync(dir2, { recursive: true });

  fs.writeFileSync(path.join(dir1, '4x6_2_Reception_Board.jpg'), 'jpg');
  fs.writeFileSync(path.join(dir2, '3x5_4_Glass_Logo.jpg'), 'jpg');

  const instance = createApp({ dbPath, embedMonitor: false });
  const server = instance.app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));

  try {
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    await requestJson(baseUrl, 'POST', '/api/rates', {
      material: 'Solvent Vinyl with Sunboard',
      rate: 120,
    });
    await requestJson(baseUrl, 'POST', '/api/rates', {
      material: 'White Plotter',
      rate: 45,
    });

    const connectRes = await requestJson(baseUrl, 'POST', '/api/local-folders/connect', {
      folder_path: rootDir,
    });
    assert.equal(connectRes.status, 201);
    const syncRes = await requestJson(
      baseUrl,
      'POST',
      `/api/local-folders/${connectRes.data.folder.id}/sync-billing`,
      {}
    );
    assert.equal(syncRes.status, 200);
    assert.equal(syncRes.data.syncResult.created, 2);

    const jobsRes = await requestJson(baseUrl, 'GET', '/api/jobs');
    const j1 = jobsRes.data.jobs.find((j) => j.primary_filename === '4x6_2_Reception_Board.jpg');
    const j2 = jobsRes.data.jobs.find((j) => j.primary_filename === '3x5_4_Glass_Logo.jpg');

    assert.equal(j1.p_name, 'Solvent Vinyl with Sunboard');
    assert.equal(j1.material, 'Vinyl');
    assert.equal(j1.date_folder, '16 Dec 2026');
    assert.equal(j1.total_amount, 4 * 6 * 2 * 120);
    assert.equal(j1.status, 'Auto-Billed');

    assert.equal(j2.p_name, 'White Plotter');
    assert.equal(j2.material, 'Plotter');
    assert.equal(j2.date_folder, '17 Dec 2026');
    assert.equal(j2.total_amount, 3 * 5 * 4 * 45);
    assert.equal(j2.status, 'Auto-Billed');

    // Test Rate Master with Material + Material Type AND exact screenshot cases:
    // 1) 8x8FT._Black Back Flex_With Farme_1PC.tif
    // 2) A 20x10ft normal lfex 1pcs.tif inside "20x20ft sangeet floor" folder (sangeet must NOT be material!)
    const rateFlexRes = await requestJson(baseUrl, 'POST', '/api/rates', {
      material: 'Flex',
      material_type: 'Black Back Flex',
      rate: 35,
    });
    assert.equal(rateFlexRes.status, 201);
    const rateNormalFlexRes = await requestJson(baseUrl, 'POST', '/api/rates', {
      material: 'Flex',
      material_type: 'Normal Flex',
      rate: 25,
    });
    assert.equal(rateNormalFlexRes.status, 201);

    const rateFabricRes = await requestJson(baseUrl, 'POST', '/api/rates', {
      material: 'Fabric',
      material_type: 'Fabric',
      rate: 60,
    });
    assert.equal(rateFabricRes.status, 201);

    const tifDir = path.join(rootDir, 'Surya', '18 Dec 2026');
    const sangeetDir = path.join(rootDir, 'VIKAS', '20 NOV 2026', '20x20ft sangeet floor');
    fs.mkdirSync(tifDir, { recursive: true });
    fs.mkdirSync(sangeetDir, { recursive: true });
    fs.writeFileSync(path.join(tifDir, '8x8FT._Black Back Flex_With Farme_1PC.tif'), 'tif');
    fs.writeFileSync(path.join(sangeetDir, 'A 20x10ft normal lfex 1pcs.tif'), 'tif');
    fs.writeFileSync(path.join(sangeetDir, '2.5x6=1Fabric.tif'), 'tif');
    fs.writeFileSync(path.join(sangeetDir, '2.5x6=1Fabrics.tif'), 'tif');
    fs.writeFileSync(path.join(sangeetDir, '2.5x6=1Fabricc.tif'), 'tif');

    await requestJson(
      baseUrl,
      'POST',
      `/api/local-folders/${connectRes.data.folder.id}/sync-billing`,
      {}
    );
    const afterTif = await requestJson(baseUrl, 'GET', '/api/jobs');
    const tifJob = afterTif.data.jobs.find(
      (j) => j.primary_filename === '8x8FT._Black Back Flex_With Farme_1PC.tif'
    );
    assert.ok(tifJob);
    assert.equal(tifJob.width, 8);
    assert.equal(tifJob.height, 8);
    assert.equal(tifJob.quantity, 1);
    assert.equal(tifJob.area_sqft, 64);
    assert.equal(tifJob.p_name, 'Black Back Flex');
    assert.equal(tifJob.material, 'Flex');
    assert.equal(tifJob.function_name, '');
    assert.equal(tifJob.applied_rate, 35);
    assert.equal(tifJob.total_amount, 64 * 35);
    assert.equal(tifJob.status, 'Auto-Billed');

    const sangeetJob = afterTif.data.jobs.find(
      (j) => j.primary_filename === 'A 20x10ft normal lfex 1pcs.tif'
    );
    assert.ok(sangeetJob);
    assert.equal(sangeetJob.width, 20);
    assert.equal(sangeetJob.height, 10);
    assert.equal(sangeetJob.quantity, 1);
    assert.equal(sangeetJob.area_sqft, 200);
    assert.equal(sangeetJob.p_name, 'Normal Flex');
    assert.equal(sangeetJob.material, 'Flex');
    assert.equal(sangeetJob.function_name, '20x20ft sangeet floor');
    assert.equal(sangeetJob.applied_rate, 25);
    assert.equal(sangeetJob.total_amount, 200 * 25);
    assert.equal(sangeetJob.status, 'Auto-Billed');

    // Material folders must NEVER appear as function_name
    const j1Updated = afterTif.data.jobs.find((j) => j.primary_filename === '4x6_2_Reception_Board.jpg');
    assert.equal(j1Updated.function_name, '');

    // Fabric auto-detection from =1Fabric / =1Fabrics / =1Fabricc
    for (const fn of ['2.5x6=1Fabric.tif', '2.5x6=1Fabrics.tif', '2.5x6=1Fabricc.tif']) {
      const fJob = afterTif.data.jobs.find((j) => j.primary_filename === fn);
      assert.ok(fJob, `missing ${fn}`);
      assert.equal(fJob.width, 2.5);
      assert.equal(fJob.height, 6);
      assert.equal(fJob.quantity, 1);
      assert.equal(fJob.area_sqft, 15);
      assert.equal(fJob.p_name, 'Fabric');
      assert.equal(fJob.material, 'Fabric');
      assert.equal(fJob.function_name, '20x20ft sangeet floor');
      assert.equal(fJob.applied_rate, 60);
      assert.equal(fJob.total_amount, 900);
      assert.equal(fJob.status, 'Auto-Billed');
    }

    // Update Rate Master price for Black Back Flex (35 -> 45) and Apply Rate Master in Jobs & Verification
    await requestJson(baseUrl, 'PUT', `/api/rates/${rateFlexRes.data.rate.id}`, {
      rate: 45,
    });
    const recalcRes = await requestJson(baseUrl, 'POST', '/api/jobs/recalculate-rates', {
      jobIds: [tifJob.id],
    });
    assert.equal(recalcRes.status, 200);
    assert.equal(recalcRes.data.updatedCount, 1);
    const afterRecalc = await requestJson(baseUrl, 'GET', '/api/jobs');
    const updatedTif = afterRecalc.data.jobs.find((j) => j.id === tifJob.id);
    assert.equal(updatedTif.applied_rate, 45);
    assert.equal(updatedTif.total_amount, 64 * 45);

    // Client Add & Delete
    const addClientRes = await requestJson(baseUrl, 'POST', '/api/clients', {
      name: 'Temp Client',
      phone: '9999999999',
    });
    assert.equal(addClientRes.status, 201);
    const delClientRes = await requestJson(
      baseUrl,
      'DELETE',
      `/api/clients/${addClientRes.data.client.id}`
    );
    assert.equal(delClientRes.status, 200);
    assert.equal(delClientRes.data.deleted, true);

    // Update Remarks without altering Auto-Billed status
    const remarkRes = await requestJson(baseUrl, 'PUT', `/api/jobs/${j1.id}`, {
      remarks: 'Urgent lamination required',
    });
    assert.equal(remarkRes.status, 200);
    assert.equal(remarkRes.data.job.remarks, 'Urgent lamination required');
    assert.equal(remarkRes.data.job.status, 'Auto-Billed');
  } finally {
    server.close();
    await instance.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
