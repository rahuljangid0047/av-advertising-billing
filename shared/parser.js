const path = require('node:path');
const {
  ALL_MATERIAL_TYPES,
  getCanonicalMaterialType,
  getParentMaterial,
} = require('./materialCatalog');

const DEFAULT_KNOWN_MATERIALS = ALL_MATERIAL_TYPES;

const SUPPORTED_EXTENSIONS = new Set([
  '.pdf',
  '.cdr',
  '.jpg',
  '.jpeg',
  '.png',
  '.tif',
  '.tiff',
  '.psd',
  '.ai',
  '.eps',
  '.svg',
]);

const IGNORED_FILENAMES = new Set([
  'thumbs.db',
  'desktop.ini',
  '.ds_store',
]);

function normalizeMaterial(value) {
  return String(value || '')
    .trim()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function isIgnoredFile(filePath) {
  const base = path.basename(filePath);
  const lower = base.toLowerCase();
  if (!base || base.startsWith('~$') || base.startsWith('.')) {
    return true;
  }
  if (IGNORED_FILENAMES.has(lower)) {
    return true;
  }
  const ext = path.extname(lower);
  if (!ext || ext === '.tmp' || ext === '.bak' || ext === '.part' || ext === '.crdownload') {
    return true;
  }
  return !SUPPORTED_EXTENSIONS.has(ext);
}

/**
 * Resolves Client Name, Date/Event Folder, Material Type from Folder Name, and Design Key.
 * Supports:
 * - <watchRoot>/<Client>/<DateFolder>/<Filename>
 * - <watchRoot>/<Client>/<DateFolder>/<MaterialFolder>/<Filename>
 * - <watchRoot>/<Client>/<MaterialFolder>/<DateFolder>/<Filename>
 */
function parseRelativeJobPath(watchRoot, fullPath, rateMasterMaterials = []) {
  const rel = path.relative(path.resolve(watchRoot), path.resolve(fullPath));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return { valid: false, reason: 'File is outside the monitored folder.' };
  }

  const segments = rel.split(path.sep).filter(Boolean);
  if (segments.length < 3) {
    return {
      valid: false,
      reason: `Expected <Client>/<Event>/<Filename> structure, got "${rel}".`,
      relativePath: rel,
    };
  }

  const clientName = segments[0].trim();
  const middleFolders = segments.slice(1, -1).map((s) => s.trim());
  const filename = segments[segments.length - 1];
  const ext = path.extname(filename).toLowerCase();
  const stem = filename.slice(0, filename.length - ext.length);
  const innerSubdirs = segments.slice(2, -1).map((s) => s.trim().toLowerCase());
  const designStemNormalized = stem.trim().replace(/\s+/g, ' ').toLowerCase();
  const designKey = [...innerSubdirs, designStemNormalized].join('/');

  const combinedMaterials = [...rateMasterMaterials, ...DEFAULT_KNOWN_MATERIALS];

  // Detect Date & Month folder and ONLY real Material / Material Type matches from folder names
  let eventName = middleFolders[0];
  let folderMaterialType = '';

  const matchMaterialInFolder = (folderName) => {
    const m = findMaterialMatches(tokenizeStem(folderName), combinedMaterials);
    return m.length >= 1 ? getCanonicalMaterialType(m[0].display) : '';
  };

  if (middleFolders.length >= 2) {
    const firstDate = parseDateMonthFolder(middleFolders[0]);
    const secondDate = parseDateMonthFolder(middleFolders[1]);

    if (!firstDate.isDateMonthFolder && secondDate.isDateMonthFolder) {
      // Layout: <Client>/<MaterialFolder>/<DateFolder>/.../<File>
      eventName = middleFolders[1];
    } else {
      // Layout: <Client>/<DateFolder>/<Subfolder>/.../<File>
      eventName = middleFolders[0];
    }

    // Check deepest folder upward for an actual material keyword (never use non-material names like "sangeet floor")
    for (let i = middleFolders.length - 1; i >= 0; i -= 1) {
      const hit = matchMaterialInFolder(middleFolders[i]);
      if (hit) {
        folderMaterialType = hit;
        break;
      }
    }
  } else {
    folderMaterialType = matchMaterialInFolder(middleFolders[0]);
  }

  // Function Name: any middle folder that is NEITHER a Date/Month folder NOR a Material/Material Type
  const functionFolders = [];
  for (const folder of middleFolders) {
    const isDate = parseDateMonthFolder(folder).isDateMonthFolder;
    const isMaterialFolder = Boolean(matchMaterialInFolder(folder));
    if (!isDate && !isMaterialFolder) {
      functionFolders.push(folder);
    }
  }
  const functionName = functionFolders.join(' / ');

  return {
    valid: true,
    relativePath: rel,
    clientName,
    eventName,
    functionName,
    folderMaterialType,
    filename,
    stem,
    extension: ext,
    designKey,
  };
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function tokenizeStem(stem) {
  const cleaned = stem
    .replace(/[_-]+/g, ' ')
    .replace(/(?<!\d)\.|\.(?!\d)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return ` ${cleaned} `;
}

function findMaterialMatches(cleanedStem, candidateMaterials) {
  const uniqueNorm = new Map();
  for (const mat of candidateMaterials) {
    const trimmed = String(mat || '').trim();
    if (!trimmed) continue;
    const norm = normalizeMaterial(trimmed);
    if (!uniqueNorm.has(norm)) {
      uniqueNorm.set(norm, trimmed);
    }
  }

  // Sort longest first so multi-word names like "Foam Board" match before "Foam"
  const sorted = Array.from(uniqueNorm.entries()).sort((a, b) => b[0].length - a[0].length);
  const lowerCleaned = cleanedStem.toLowerCase();
  const matched = [];
  let maskedText = lowerCleaned;

  for (const [norm, display] of sorted) {
    const pattern = new RegExp(`(^|[^a-z0-9])${escapeRegExp(norm)}([^a-z0-9]|$)`, 'i');
    if (pattern.test(maskedText)) {
      matched.push({ display, normalized: norm });
      // Mask out matched phrase so sub-words (e.g. "Flex" inside "Backlit Flex") don't double-match
      const globalPattern = new RegExp(`(^|[^a-z0-9])${escapeRegExp(norm)}([^a-z0-9]|$)`, 'gi');
      maskedText = maskedText.replace(globalPattern, '$1   $2');
    }
  }

  return matched;
}

/**
 * Extracts width, height, material, and quantity from a print job filename.
 * Marks result as ambiguous if required fields are missing or conflicting.
 */
function parseJobFilename(filename, rateMasterMaterials = [], folderMaterialType = '') {
  const ext = path.extname(filename).toLowerCase();
  const stem = ext ? filename.slice(0, filename.length - ext.length) : filename;
  const cleaned = tokenizeStem(stem);

  const reasons = [];

  // 1. Extract Dimensions (e.g. 2x2, 2.5x4, 3X4, 4*6, 8x8FT.)
  const dimRegex = /(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)\s*[xX×*]\s*(\d+(?:\.\d+)?)(?:\s*(?:ft|feet|foot|in|inch))?(?=$|[^a-z0-9.])/gi;
  const dimMatches = [];
  let match;
  while ((match = dimRegex.exec(cleaned)) !== null) {
    const w = Number.parseFloat(match[1]);
    const h = Number.parseFloat(match[2]);
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      dimMatches.push({ width: w, height: h, raw: match[0].trim() });
    }
  }

  let width = null;
  let height = null;
  if (dimMatches.length === 0) {
    reasons.push('Size (Width x Height) not found in filename');
  } else {
    const uniqueDims = new Set(dimMatches.map((d) => `${d.width}x${d.height}`));
    if (uniqueDims.size > 1) {
      reasons.push(`Ambiguous sizes found in filename (${Array.from(uniqueDims).join(', ')})`);
    } else {
      width = dimMatches[0].width;
      height = dimMatches[0].height;
    }
  }

  // Remove matched dimension tokens before searching for quantity so "2x2" doesn't confuse qty regex
  const withoutDims = cleaned.replace(dimRegex, ' ');

  // 2. Extract Quantity (requires explicit Qty/Q/pcs/sheets/nos/copies/xN/=N marker)
  const qtyValues = [];
  const qtyPatterns = [
    /(?:^|[^a-z0-9])(?:qty|q)\s*[:._-]?\s*(\d+(?:\.\d+)?)(?=$|[^a-z0-9.])/gi,
    /(?:^|[^a-z0-9])(\d+(?:\.\d+)?)\s*(?:pcs|pc|pieces|piece|sheets|sheet|nos|no|copies|copy)(?=$|[^a-z0-9])/gi,
    /(?:^|\s)[xX×]\s*(\d+(?:\.\d+)?)(?=$|[^a-z0-9.])/g,
    /(?:^|[^a-z0-9.])=\s*(\d+(?:\.\d+)?)(?=$|[^0-9.])/g,
  ];

  let withoutDimsAndQty = withoutDims;
  for (const qp of qtyPatterns) {
    let qm;
    while ((qm = qp.exec(withoutDims)) !== null) {
      const val = Number.parseFloat(qm[1]);
      if (Number.isFinite(val) && val > 0) {
        qtyValues.push(val);
      }
    }
    withoutDimsAndQty = withoutDimsAndQty.replace(qp, ' ');
  }
  withoutDimsAndQty = withoutDimsAndQty.replace(/(\d)([a-zA-Z])/g, '$1 $2');

  let quantity = null;
  if (qtyValues.length === 0) {
    reasons.push('Quantity not explicitly found in filename (e.g. Qty5, 5pcs, 5sheets)');
  } else {
    const uniqueQty = new Set(qtyValues);
    if (uniqueQty.size > 1) {
      reasons.push(`Ambiguous quantities found in filename (${Array.from(uniqueQty).join(', ')})`);
    } else {
      quantity = qtyValues[0];
    }
  }

  // 3. Extract Material Type (P Name) & Parent Material Category (longest match wins)
  const combinedCandidates = [...DEFAULT_KNOWN_MATERIALS, ...rateMasterMaterials];
  const materialMatches = findMaterialMatches(withoutDimsAndQty, combinedCandidates);

  let materialType = '';
  let material = '';
  if (materialMatches.length === 0) {
    if (folderMaterialType) {
      materialType = getCanonicalMaterialType(folderMaterialType);
      material = getParentMaterial(materialType);
    } else {
      reasons.push('Material not identified in filename');
    }
  } else if (materialMatches.length > 1) {
    reasons.push(`Multiple materials matched in filename (${materialMatches.map((m) => m.display).join(', ')})`);
  } else {
    materialType = getCanonicalMaterialType(materialMatches[0].display);
    material = getParentMaterial(materialType);
  }

  return {
    stem,
    extension: ext,
    width,
    height,
    pName: materialType,
    materialType,
    materialTypeNormalized: normalizeMaterial(materialType),
    material,
    materialNormalized: normalizeMaterial(material),
    quantity,
    ambiguous: reasons.length > 0,
    reasons,
  };
}

const MONTH_INDEX = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * Parses a subfolder name containing Date & Month (e.g. "16 Dec", "16-12-2026", "Dec 2026", "2026-12-16").
 * Preserves the original folder name and extracts YYYY-MM-DD when possible.
 */
function parseDateMonthFolder(folderName) {
  const raw = String(folderName || '').trim();
  const currentYear = new Date().getFullYear();
  if (!raw) {
    return { raw: '', detectedDate: null, isDateMonthFolder: false };
  }

  // 1. YYYY-MM-DD or YYYY/MM/DD or YYYY_MM_DD
  let m = raw.match(/\b(20\d{2})[-_/.\s](\d{1,2})[-_/.\s](\d{1,2})\b/);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return {
        raw,
        detectedDate: `${year}-${pad2(month)}-${pad2(day)}`,
        isDateMonthFolder: true,
      };
    }
  }

  // 2. DD-MM-YYYY or DD/MM/YYYY or DD_MM_YY
  m = raw.match(/\b(\d{1,2})[-_/.](\d{1,2})[-_/.](\d{2,4})\b/);
  if (m) {
    const day = Number(m[1]);
    const month = Number(m[2]);
    let year = Number(m[3]);
    if (year < 100) year += 2000;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return {
        raw,
        detectedDate: `${year}-${pad2(month)}-${pad2(day)}`,
        isDateMonthFolder: true,
      };
    }
  }

  // 3. DD Month [YYYY] (e.g. "16 Dec", "16 Dec 2026", "16-December")
  m = raw.match(/\b(\d{1,2})[-_.\s]+([a-zA-Z]+)(?:[-_.\s]+(20\d{2}|\d{2}))?\b/);
  if (m && MONTH_INDEX[m[2].toLowerCase()]) {
    const day = Number(m[1]);
    const month = MONTH_INDEX[m[2].toLowerCase()];
    let year = m[3] ? Number(m[3]) : currentYear;
    if (year < 100) year += 2000;
    if (day >= 1 && day <= 31) {
      return {
        raw,
        detectedDate: `${year}-${pad2(month)}-${pad2(day)}`,
        isDateMonthFolder: true,
      };
    }
  }

  // 4. Month DD [YYYY] (e.g. "Dec 16", "Dec 16 2026")
  m = raw.match(/\b([a-zA-Z]+)[-_.\s]+(\d{1,2})(?:[-_.,\s]+(20\d{2}|\d{2}))?\b/);
  if (m && MONTH_INDEX[m[1].toLowerCase()]) {
    const month = MONTH_INDEX[m[1].toLowerCase()];
    const day = Number(m[2]);
    let year = m[3] ? Number(m[3]) : currentYear;
    if (year < 100) year += 2000;
    if (day >= 1 && day <= 31) {
      return {
        raw,
        detectedDate: `${year}-${pad2(month)}-${pad2(day)}`,
        isDateMonthFolder: true,
      };
    }
  }

  // 5. Month YYYY or DD-MM (e.g. "Dec 2026", "December", "16-12")
  m = raw.match(/\b([a-zA-Z]+)(?:[-_.\s]+(20\d{2}))?\b/);
  if (m && MONTH_INDEX[m[1].toLowerCase()]) {
    const month = MONTH_INDEX[m[1].toLowerCase()];
    const year = m[2] ? Number(m[2]) : currentYear;
    return {
      raw,
      detectedDate: `${year}-${pad2(month)}-01`,
      isDateMonthFolder: true,
    };
  }

  m = raw.match(/\b(\d{1,2})[-_/.](\d{1,2})\b/);
  if (m) {
    const day = Number(m[1]);
    const month = Number(m[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return {
        raw,
        detectedDate: `${currentYear}-${pad2(month)}-${pad2(day)}`,
        isDateMonthFolder: true,
      };
    }
  }

  return { raw, detectedDate: null, isDateMonthFolder: false };
}

/**
 * Parses JPG photo filenames inside Date & Month folders:
 * - 1st number => height
 * - 2nd number => width
 * - 3rd number => quantity
 * - remaining characters => p_name (Product/Print Name)
 */
function parseJpgJobFilename(filename, rateMasterMaterials = [], folderMaterialType = '') {
  const ext = path.extname(filename).toLowerCase();
  const stem = ext ? filename.slice(0, filename.length - ext.length) : filename;

  const numRegex = /\d+(?:\.\d+)?/g;
  const matches = [];
  let m;
  while ((m = numRegex.exec(stem)) !== null) {
    matches.push({
      value: Number.parseFloat(m[0]),
      start: m.index,
      end: m.index + m[0].length,
    });
  }

  const reasons = [];
  const height = matches.length >= 1 && matches[0].value > 0 ? matches[0].value : null;
  const width = matches.length >= 2 && matches[1].value > 0 ? matches[1].value : null;
  const quantity = matches.length >= 3 && matches[2].value > 0 ? matches[2].value : null;

  if (matches.length < 3) {
    reasons.push(
      `Expected 3 numbers (Height, Width, Quantity) in JPG filename; found ${matches.length}`
    );
  } else if (height === null || width === null || quantity === null) {
    reasons.push('Height, Width, and Quantity must all be greater than zero');
  }

  // Build p_name from remaining characters after removing the first up-to-3 numbers
  // and any pure dimension/qty separators (x, ×, *, _, -) directly between them.
  const removeCount = Math.min(3, matches.length);
  let remaining = '';
  let cursor = 0;

  for (let i = 0; i < removeCount; i += 1) {
    const cur = matches[i];
    const between = stem.slice(cursor, cur.start);
    const isConnectorBetweenNumbers = i > 0 && /^[\s_\-xX×*]+$/.test(between);
    if (!isConnectorBetweenNumbers) {
      remaining += between;
    } else {
      remaining += ' ';
    }
    cursor = cur.end;
  }
  remaining += stem.slice(cursor);

  const pName = remaining
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!pName) {
    reasons.push('Product / Material name (P Name) not found in remaining filename characters');
  }

  // Match material from combined catalog & Rate Master against pName (longest match wins)
  const combinedCandidates = [...DEFAULT_KNOWN_MATERIALS, ...rateMasterMaterials];
  const materialMatches = pName ? findMaterialMatches(` ${pName} `, combinedCandidates) : [];

  let materialType = '';
  let material = '';
  if (materialMatches.length === 1) {
    materialType = getCanonicalMaterialType(materialMatches[0].display);
    material = getParentMaterial(materialType);
  } else if (materialMatches.length > 1) {
    reasons.push(`Multiple materials matched in P Name (${materialMatches.map((x) => x.display).join(', ')})`);
  } else if (folderMaterialType) {
    materialType = getCanonicalMaterialType(folderMaterialType);
    material = getParentMaterial(materialType);
  } else {
    reasons.push('Material not identified in filename or folder');
  }

  return {
    stem,
    extension: ext,
    height,
    width,
    quantity,
    pName,
    materialType,
    materialTypeNormalized: normalizeMaterial(materialType),
    material,
    materialNormalized: normalizeMaterial(material),
    ambiguous: reasons.length > 0,
    reasons,
  };
}

module.exports = {
  DEFAULT_KNOWN_MATERIALS,
  SUPPORTED_EXTENSIONS,
  normalizeMaterial,
  tokenizeStem,
  findMaterialMatches,
  isIgnoredFile,
  parseRelativeJobPath,
  parseJobFilename,
  parseDateMonthFolder,
  parseJpgJobFilename,
};
