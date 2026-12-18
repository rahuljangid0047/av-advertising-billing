const path = require('node:path');
const {
  MATERIAL_TYPO_ALIASES,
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

const NON_MATERIAL_STOPLIST = new Set([
  'ft', 'feet', 'foot', 'in', 'inch', 'cm', 'mm', 'px', 'qty', 'pc', 'pcs', 'piece', 'pieces',
  'sheet', 'sheets', 'no', 'nos', 'copy', 'copies', 'with', 'from', 'and', 'for', 'the', 'of',
  'img', 'dsc', 'pic', 'pics', 'photo', 'photos', 'file', 'files', 'print', 'printing', 'work',
  'whatsapp', 'image', 'images', 'unknown', 'at', 'on', 'by', 'to', 'in',
  'design', 'final', 'new', 'old', 'edit', 'edited', 'frame', 'farme', 'border', 'floor',
  'box', 'stage', 'welcome', 'entry', 'haldi', 'mehndi', 'mehendi', 'sangeet', 'mayra',
  'bharat', 'baraat', 'wedding', 'poster', 'enhancer', 'picsart', 'portrait', 'name', 'page',
  'side', 'left', 'right', 'top', 'bottom', 'date', 'time', 'size', 'data', 'banner',
  'a', 'b', 'c', 'd', 'e', 'p', 'x', 'am', 'pm',
]);

// Wait: 'printing' IS part of "Paper Printing", so keep 'printing' ONLY when paired with 'paper',
// or exclude standalone 'printing' from NON_MATERIAL_STOPLIST? Let's remove 'printing' from stoplist
// because "Paper Printing" is a real material and standalone "printing" is handled by phrase matching!
NON_MATERIAL_STOPLIST.delete('printing');

const COMPACT_PHRASE_MAP = new Map(
  MATERIAL_TYPO_ALIASES.map(([alias, canonical]) => [
    alias.toLowerCase().replace(/[^a-z0-9]/g, ''),
    canonical.toLowerCase(),
  ])
);

function damerauLevenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;

  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
    }
  }
  return dp[m][n];
}

function buildFuzzyLookups(candidateMaterials) {
  const vocab = new Set();
  const compactMap = new Map(COMPACT_PHRASE_MAP);

  for (const mat of candidateMaterials) {
    const norm = normalizeMaterial(mat);
    if (!norm) continue;
    const canonical = normalizeMaterial(getCanonicalMaterialType(mat));
    const compactNorm = norm.replace(/[^a-z0-9]/g, '');
    const compactCanonical = canonical.replace(/[^a-z0-9]/g, '');
    if (compactNorm.length >= 6 && !compactMap.has(compactNorm)) {
      compactMap.set(compactNorm, canonical || norm);
    }
    if (compactCanonical.length >= 6 && !compactMap.has(compactCanonical)) {
      compactMap.set(compactCanonical, canonical || norm);
    }

    const words = (canonical || norm).split(/\s+/);
    for (const w of words) {
      if (w.length >= 3 && w !== 'with' && w !== 'and' && w !== 'for' && w !== 'the' && w !== 'one' && w !== 'way') {
        vocab.add(w);
      }
    }
  }

  return {
    vocab: Array.from(vocab),
    compactEntries: Array.from(compactMap.entries()),
  };
}

function fuzzyCorrectToken(word, lookups) {
  if (!word || /^\d+$/.test(word) || word.length < 3) return word;
  if (NON_MATERIAL_STOPLIST.has(word)) return word;
  if (lookups.vocab.includes(word)) return word;

  const compactExact = COMPACT_PHRASE_MAP.get(word);
  if (compactExact) return compactExact;

  // Check concatenated multi-word material names (e.g. blakback -> black back flex, mattefler -> matte flex)
  if (word.length >= 6) {
    let bestCompact = null;
    let bestCompactDist = Infinity;
    const maxCompactDist = word.length >= 9 ? 2 : 1;
    for (const [compactKey, expanded] of lookups.compactEntries) {
      if (Math.abs(word.length - compactKey.length) > maxCompactDist) continue;
      if (word[0] !== compactKey[0]) continue;
      const dist = damerauLevenshtein(word, compactKey);
      if (dist <= maxCompactDist && dist < bestCompactDist) {
        bestCompactDist = dist;
        bestCompact = expanded;
      }
    }
    if (bestCompact) return bestCompact;
  }

  // Check single-word spelling correction (e.g. sovletn -> solvent, fler -> flex, lfex -> flex)
  let bestWord = null;
  let bestDist = Infinity;
  let tie = false;

  for (const v of lookups.vocab) {
    const maxDist = v.length >= 7 && word.length >= 5 ? 2 : v.length >= 4 && word.length >= 3 ? 1 : 0;
    if (maxDist === 0) continue;
    if (Math.abs(word.length - v.length) > maxDist) continue;

    // For short 4-char targets, require same starting letter OR first-two-letter transposition (lfex -> flex)
    if (v.length === 4) {
      const sameFirst = word[0] === v[0];
      const transposedStart = word.length >= 2 && v.length >= 2 && word[0] === v[1] && word[1] === v[0];
      if (!sameFirst && !transposedStart) continue;
    } else if (v.length >= 5 && maxDist === 2) {
      const sameFirst = word[0] === v[0];
      const transposedStart = word.length >= 2 && word[0] === v[1] && word[1] === v[0];
      if (!sameFirst && !transposedStart) continue;
    }

    const dist = damerauLevenshtein(word, v);
    if (dist <= maxDist) {
      if (dist < bestDist) {
        bestDist = dist;
        bestWord = v;
        tie = false;
      } else if (dist === bestDist) {
        tie = true;
      }
    }
  }

  if (bestWord && !tie) {
    return bestWord;
  }
  return word;
}

function collapseMatchedMaterials(matched) {
  const byCanon = new Map();
  for (const item of matched) {
    const canon = getCanonicalMaterialType(item.display);
    const canonNorm = normalizeMaterial(canon);
    const parent = getParentMaterial(canon);
    const parentNorm = normalizeMaterial(parent);
    if (!byCanon.has(canonNorm)) {
      byCanon.set(canonNorm, {
        display: canon,
        normalized: canonNorm,
        parentNorm,
        isSpecificType: canonNorm !== parentNorm,
      });
    }
  }

  const list = Array.from(byCanon.values());
  const specificParents = new Set(list.filter((x) => x.isSpecificType).map((x) => x.parentNorm));
  const hasVinylWithSunboard = list.some(
    (x) => x.normalized === 'solvent vinyl with sunboard' || x.normalized === 'eco vinyl with sunboard'
  );

  return list
    .filter((x) => {
      if (!x.isSpecificType && specificParents.has(x.normalized)) return false;
      if (hasVinylWithSunboard && x.normalized === 'sunboard') return false;
      return true;
    })
    .map(({ display, normalized }) => ({ display, normalized }));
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

  // Sort longest first so multi-word names like "Solvent Vinyl with Sunboard" or "Foam Board" match before sub-words
  const sorted = Array.from(uniqueNorm.entries()).sort((a, b) => b[0].length - a[0].length);
  const lowerCleaned = cleanedStem.toLowerCase();

  // Build a second normalized form where misspelled/concatenated tokens are AI-corrected
  const lookups = buildFuzzyLookups(candidateMaterials);
  const rawTokens = lowerCleaned.match(/[a-z0-9]+/g) || [];
  const correctedText = rawTokens.length > 0
    ? ` ${rawTokens.map((tok) => fuzzyCorrectToken(tok, lookups)).join(' ')} `
    : lowerCleaned;

  // Test fuzzy-corrected text first (prevents partial exact sub-matches like "Vinyl" splitting "sovletn vinyl sunboard")
  for (const candidateText of [correctedText, lowerCleaned]) {
    const matched = [];
    let maskedText = candidateText;
    for (const [norm, display] of sorted) {
      const pattern = new RegExp(`(^|[^a-z0-9])${escapeRegExp(norm)}([^a-z0-9]|$)`, 'i');
      if (pattern.test(maskedText)) {
        matched.push({ display, normalized: norm });
        const globalPattern = new RegExp(`(^|[^a-z0-9])${escapeRegExp(norm)}([^a-z0-9]|$)`, 'gi');
        maskedText = maskedText.replace(globalPattern, '$1   $2');
      }
    }
    if (matched.length > 0) {
      return collapseMatchedMaterials(matched);
    }
  }

  return [];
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
