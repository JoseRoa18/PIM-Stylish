import {
  FIELD_DEFS,
  ALIAS_LOOKUP,
  BULLET_RE,
  CATEGORY_MAP,
  VALUE_CANONICALS,
  normalizeHeader,
  IMAGE_LINK_RE,
} from './importSchema';
import { BRANDS, canonicalBrand } from '@/features/products/lib/brands';
import { hasCraftsmanship } from '@/features/products/lib/categories';
import { readMoney } from '@/lib/money';

// "Ask Technical Team" is the PTD's placeholder for an unknown answer, not a
// value: it lands as empty (user, 2026-10-06 — 253 of them were cleared).
const EMPTY_VALUES = new Set(['', 'n/a', 'na', '#n/a', '#n/d', '-', '—', 'null', 'none', 'ask technical team', 'ask the technical team']);
const CRAFTSMANSHIP_LABEL = FIELD_DEFS.find((d) => d.key === 'craftsmanship').label;

function cleanText(raw) {
  const s = String(raw ?? '').trim();
  return EMPTY_VALUES.has(s.toLowerCase()) ? null : s;
}

function coerce(type, raw) {
  const s = cleanText(raw);
  if (s === null) return null;

  switch (type) {
    case 'text':
      return s;
    case 'int': {
      const n = parseInt(s.replace(/[^\d-]/g, ''), 10);
      return isNaN(n) ? null : n;
    }
    case 'number': {
      // Tolerates "10mm", "R10", "3.5\"", "1,5"
      const cleaned = s.replace(',', '.').replace(/[^\d.-]/g, '');
      const n = parseFloat(cleaned);
      return isNaN(n) ? null : n;
    }
    case 'money':
      // "$1,234.50", "1234.5", "1 234,50" → 1234.5; a text that is no number
      // is null here and an error on its row (see the money check below).
      return readMoney(s).value;
    case 'bool': {
      const l = s.toLowerCase();
      if (['yes', 'y', 'true', '1', 'si', 'sí'].includes(l)) return true;
      if (['no', 'n', 'false', '0'].includes(l)) return false;
      return null;
    }
    case 'list':
      return s.split(/[;,\n]/).map((x) => x.trim()).filter(Boolean);
    case 'upc': {
      // Excel often mangles UPCs into scientific notation (8.40994E+11).
      if (/^\d+(\.\d+)?e\+?\d+$/i.test(s)) return Number(s).toFixed(0);
      return s.replace(/\.0+$/, '');
    }
    case 'category': {
      const mapped = CATEGORY_MAP[s.toLowerCase()];
      return mapped ?? null;
    }
    case 'brand':
      // Only Stylish and Azuni exist (rule 2026-09-29); any casing maps onto them.
      return canonicalBrand(s);
    case 'date': {
      // Already ISO → keep. Excel serial number → convert. Otherwise best-effort
      // parse; anything unrecognized is dropped (null) rather than risking a bad
      // insert into a DATE column — an impossible ISO day too (2026-02-30: the
      // database refuses it and the whole batch with it).
      if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
        const [y, m, d] = s.slice(0, 10).split('-').map(Number);
        const day = new Date(Date.UTC(y, m - 1, d));
        return day.getUTCFullYear() === y && day.getUTCMonth() === m - 1 && day.getUTCDate() === d ? s.slice(0, 10) : null;
      }
      if (/^\d+(\.\d+)?$/.test(s)) {
        const serial = parseFloat(s);
        const ms = Date.UTC(1899, 11, 30) + Math.round(serial) * 86400000;
        return new Date(ms).toISOString().slice(0, 10);
      }
      const t = Date.parse(s);
      return isNaN(t) ? null : new Date(t).toISOString().slice(0, 10);
    }
    case 'description': {
      // Plain text → simple HTML paragraphs (matches how descriptions are stored)
      const escaped = s
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      return escaped
        .split(/\n{2,}/)
        .map((p) => `<p>${p.replace(/\n/g, ' ').trim()}</p>`)
        .join('');
    }
    default:
      return s;
  }
}

/**
 * Maps raw parsed rows into import-ready product rows with per-row validation
 * and completeness info.
 */
export function buildImportRows(parsed) {
  const { headers, rows } = parsed;

  // Resolve each spreadsheet header to a field def (or bullet slot)
  const headerMap = [];
  const unknownHeaders = [];
  const matchedFieldKeys = new Set();

  for (const h of headers) {
    const norm = normalizeHeader(h);
    const bullet = norm.match(BULLET_RE);
    if (bullet) {
      headerMap.push({ header: h, bullet: { index: parseInt(bullet[1], 10), lang: bullet[2] } });
      matchedFieldKeys.add(`bullets_${bullet[2]}`);
      continue;
    }
    const def = ALIAS_LOOKUP.get(norm);
    if (def) {
      headerMap.push({ header: h, def });
      matchedFieldKeys.add(def.key);
    } else if (IMAGE_LINK_RE.test(norm)) {
      // the PIM export's image links: read-only, never imported
    } else {
      unknownHeaders.push(h);
    }
  }

  const seenSkus = new Set();
  const built = rows.map((raw, idx) => {
    const columns = {};
    const attributes = {};
    const dims = {};
    // marketplace key → true (switched off there) / false, from the
    // "Excluded: <marketplace>" columns; a cell left empty is not in it
    const exclusions = {};
    const bulletsEn = [];
    const bulletsFr = [];
    const errors = [];
    const filledLabels = new Set();
    const missingLabels = [];

    for (const entry of headerMap) {
      const rawVal = raw[entry.header];

      if (entry.bullet) {
        const text = cleanText(rawVal);
        if (text) {
          const target = entry.bullet.lang === 'en' ? bulletsEn : bulletsFr;
          target[entry.bullet.index - 1] = text;
        }
        continue;
      }

      const def = entry.def;
      let value = coerce(def.type, rawVal);

      // Field-specific normalization (e.g. installation_type collapses
      // "Undermount; Drop-In" into "Dual Mount").
      if (def.transform && value != null) value = def.transform(value) || null;

      // Snap known-dirty values to their canonical form (or drop them)
      const canon = VALUE_CANONICALS[def.key];
      if (canon && typeof value === 'string') {
        const mapped = canon[value.trim().toLowerCase()];
        if (mapped !== undefined) value = mapped;
      }

      if (value === null || (Array.isArray(value) && value.length === 0)) {
        // Category present-but-unmappable is an error, not just missing
        if (def.type === 'category' && cleanText(rawVal)) {
          errors.push(`Unknown category "${cleanText(rawVal)}"`);
        }
        if (def.type === 'brand' && cleanText(rawVal)) {
          errors.push(`Unknown brand "${cleanText(rawVal)}" — only ${BRANDS.join(' or ')}`);
        }
        // A price that cannot be read is said, never guessed or skipped (user,
        // 2026-11-11): "39O" used to be read as 39.
        if (def.type === 'money' && cleanText(rawVal)) {
          errors.push(`${def.label}: "${cleanText(rawVal)}" is not a price`);
        }
        continue;
      }

      filledLabels.add(def.label);
      if (def.target.col) columns[def.target.col] = value;
      else if (def.target.attr) attributes[def.target.attr] = value;
      else if (def.target.dim) {
        const [group, axis] = def.target.dim;
        if (!dims[group]) dims[group] = {};
        dims[group][axis] = value;
      } else if (def.target.exclusion) exclusions[def.target.exclusion] = value;
    }

    // Only a sink has a craftsmanship (user, 2026-11-22). A file that still has
    // the column on another product's row — the vendor's sheet, a PIM Excel
    // downloaded before that day, a Full Report — does not write it there, nor
    // count it as missing.
    const noCraftsmanship = !hasCraftsmanship(columns.category);
    if (noCraftsmanship) {
      delete attributes.craftsmanship;
      filledLabels.delete(CRAFTSMANSHIP_LABEL);
    }

    // Assemble dimension groups
    for (const [group, obj] of Object.entries(dims)) {
      attributes[group] = obj;
    }

    // Bullets → compact arrays without holes
    const compactEn = bulletsEn.filter(Boolean);
    const compactFr = bulletsFr.filter(Boolean);
    if (compactEn.length > 0) {
      attributes.bullet_points = compactEn;
      filledLabels.add('Bullets (EN)');
    }
    if (compactFr.length > 0) {
      attributes.bullet_points_fr = compactFr;
      filledLabels.add('Bullets (FR)');
    }

    // Bathroom-faucet sheets carry the product name only in the QuickBooks
    // Description column; use it as the name when Model Name is absent/empty.
    if (!columns.model_name && columns.quickbooks_description) {
      columns.model_name = columns.quickbooks_description;
    }

    // Required checks
    const sku = columns.sku ?? null;
    if (!sku) errors.push('Missing Model Number (SKU)');
    else if (seenSkus.has(sku)) errors.push(`Duplicate SKU in file: ${sku}`);
    else seenSkus.add(sku);
    if (!columns.brand) errors.push('Missing Brand');
    if (!columns.category) {
      if (!errors.some((e) => e.startsWith('Unknown category'))) {
        errors.push('Missing Category');
      }
    }

    // Completeness: which expected fields are missing on this row — only the
    // columns its own sheet has (a sink's row never misses a faucet column of
    // another sheet in the same file), never an optional one (the obsolete
    // details are empty on every product that is not obsolete)
    const ownKeys = new Set(headerMap.filter((e) => e.def && Object.hasOwn(raw, e.header)).map((e) => e.def.key));
    for (const def of FIELD_DEFS) {
      if (!ownKeys.has(def.key)) continue; // column absent from this row's sheet
      if (def.optional) continue;
      if (noCraftsmanship && def.key === 'craftsmanship') continue;
      if (!filledLabels.has(def.label)) missingLabels.push(def.label);
    }
    if (matchedFieldKeys.has('bullets_en') && compactEn.length === 0) missingLabels.push('Bullets (EN)');
    if (matchedFieldKeys.has('bullets_fr') && compactFr.length === 0) missingLabels.push('Bullets (FR)');

    // the row as the person sees it: its sheet row, with the sheet's name when
    // the file has several (the PIM export puts each category on its own)
    const sheetRow = raw.__row ?? idx + 2;
    return {
      rowNumber: parsed.sheets > 1 && raw.__sheet ? `${raw.__sheet} · ${sheetRow}` : sheetRow,
      sku,
      columns,
      attributes,
      ...(Object.keys(exclusions).length ? { exclusions } : {}),
      errors,
      filledCount: filledLabels.size,
      missing: missingLabels,
    };
  });

  return { rows: built, unknownHeaders, matchedFieldKeys };
}
