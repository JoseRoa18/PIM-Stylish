// Beyond's product workbook — the "Product Export" of Bed Bath & Beyond /
// Overstock (user, 2026-12-01: "usa solo el que te subí"). One file for both
// sites and for every category:
//
//   "Field Definitions"   what each column asks
//   "hs" (hidden)         every closed list, one per row, reached through the
//                         workbook's names hidden2, hidden3…
//   one sheet per Beyond category ("Kitchen Sinks", "Drains & Strainers"…):
//     row 1  A = the category's path          rows 1-4  C:D = the legend
//     row 5  the bands (Product Details, Shipping, Media, Attributes)
//     row 6  the level of each column: Product, Variation or Product/Variation
//     row 7  the headers (a required one is drawn in red)
//     row 8… a row per listing: "Product" opens a product and is also its
//            first option; the "Add Variation" rows under it are its other
//            options. Those groups are Beyond's own families and are kept as
//            the file has them.
//
// A cell Beyond does not let a supplier change is LOCKED by its style (the
// sheets are protected): Product ID, Supplier SKU, Overstock SKU, UPC, the
// site status and the image types of a listing that exists. The PIM never
// writes one. Everything here is pure: strings in, strings out.

const dec = (s) => String(s ?? '')
  .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const esc = (s) => String(s)
  // Characters XML 1.0 does not allow would make Excel "repair" the file.
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// A part some tools write with a byte-order mark in front: without it.
const BOM = String.fromCharCode(0xfeff);
const unbom = (s) => { const t = String(s ?? ''); return t.startsWith(BOM) ? t.slice(1) : t; };

export const colToIndex = (col) => { let n = 0; for (const ch of col) n = n * 26 + (ch.charCodeAt(0) - 64); return n; };
export const indexToCol = (n) => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };

const ROW_RE = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
const CELL_RE = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
const attr = (text, name) => (text.match(new RegExp(`\\b${name}="([^"]*)"`)) ?? [])[1];

function readCells(body, shared) {
  const cells = {};
  for (const m of (body ?? '').matchAll(CELL_RE)) {
    const col = (attr(m[1], 'r') ?? '').replace(/\d+$/, '');
    if (!col) continue;
    const t = attr(m[1], 't');
    const inner = m[2] ?? '';
    let v;
    if (t === 'inlineStr') v = dec([...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join(''));
    else {
      const raw = (inner.match(/<v>([\s\S]*?)<\/v>/) ?? [])[1] ?? '';
      v = t === 's' ? shared[Number(raw)] ?? '' : dec(raw);
    }
    cells[col] = { s: attr(m[1], 's'), v, f: /<f[\s>]/.test(inner), xml: m[0] };
  }
  return cells;
}

/** The tab name of a workbook part, the same for a person and for the rules. */
const tidy = (s) => String(s ?? '').trim();

// What a custom validation asks of a cell: Beyond writes them all the same
// way — LEN($D8)<=128, or ISNUMBER(…) with its decimals and its range.
function limitsOf(formula) {
  const f = String(formula ?? '');
  const out = {};
  const max = f.match(/LEN\(\$?[A-Z]+\$?\d+\)<=(\d+)/);
  const min = f.match(/LEN\(\$?[A-Z]+\$?\d+\)>=(\d+)/);
  if (max) out.maxLength = Number(max[1]);
  if (min) out.minLength = Number(min[1]);
  if (/ISNUMBER/.test(f)) {
    out.number = true;
    const d = f.match(/FIND\("\.",[^)]*\)<=(\d+)/);
    if (d) out.decimals = Number(d[1]);
    const lo = f.match(/VALUE\(\$?[A-Z]+\$?\d+\)>=([\d.]+)/);
    const hi = f.match(/VALUE\(\$?[A-Z]+\$?\d+\)<=([\d.]+)/);
    if (lo) out.min = Number(lo[1]);
    if (hi) out.max = Number(hi[1]);
  }
  return out;
}

/**
 * Reads a Beyond workbook.
 *
 * @param {(path: string) => string | null} part  the text of a part of the .xlsx
 * @returns {{ sheets: object[], styles: object, problems: string[] }}
 */
export function readBeyondWorkbook(part) {
  const wb = unbom(part('xl/workbook.xml'));
  const rels = unbom(part('xl/_rels/workbook.xml.rels'));
  if (!wb || !rels) throw new Error('This file is not an Excel workbook.');
  const target = Object.fromEntries([...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => [attr(m[0], 'Id'), attr(m[0], 'Target')]));
  const all = [...wb.matchAll(/<sheet\b[^>]*>/g)].map((m) => ({
    name: dec(attr(m[0], 'name')),
    path: `xl/${String(target[attr(m[0], 'r:id')] ?? '').replace(/^\/?xl\//, '')}`,
  }));
  const names = Object.fromEntries([...wb.matchAll(/<definedName\b[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/definedName>/g)].map((m) => [m[1], dec(m[2])]));

  const sst = unbom(part('xl/sharedStrings.xml'));
  const shared = sst ? [...sst.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => dec([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(''))) : [];

  // Styles: which ones lock a cell, which ones a typed cell takes, and the
  // red of a required header.
  const stylesXml = unbom(part('xl/styles.xml'));
  const xfs = [...((stylesXml.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/) ?? [])[1] ?? '').matchAll(/<xf\b([^>]*?)(?:\/>|>([\s\S]*?)<\/xf>)/g)]
    .map((m) => ({ numFmt: attr(m[1], 'numFmtId') ?? '0', font: Number(attr(m[1], 'fontId') ?? 0), locked: !/locked="false"/.test(m[2] ?? '') }));
  const fonts = [...((stylesXml.match(/<fonts[^>]*>([\s\S]*?)<\/fonts>/) ?? [])[1] ?? '').matchAll(/<font>([\s\S]*?)<\/font>|<font\/>/g)]
    .map((m) => (((m[1] ?? '').match(/<color[^>]*rgb="([^"]+)"/) ?? [])[1] ?? '').toUpperCase());
  const customFmt = Object.fromEntries([...stylesXml.matchAll(/<numFmt\b[^>]*>/g)].map((m) => [attr(m[0], 'numFmtId'), dec(attr(m[0], 'formatCode'))]));
  const open = (test) => { const i = xfs.findIndex((x) => !x.locked && test(x)); return i < 0 ? null : String(i); };
  const text = open((x) => x.numFmt === '49') ?? open(() => true) ?? '0';
  const styles = {
    text,
    number: open((x) => x.numFmt === '2') ?? text,
    integer: open((x) => customFmt[x.numFmt] === '#' || x.numFmt === '1') ?? open((x) => x.numFmt === '2') ?? text,
    locked: (s) => (s == null ? false : xfs[Number(s)]?.locked ?? false),
    required: (s) => /E40012$/.test(fonts[xfs[Number(s)]?.font] ?? ''),
  };

  // The lists.
  const hsPart = all.find((s) => s.name === 'hs');
  const hs = new Map();
  if (hsPart) {
    for (const r of unbom(part(hsPart.path)).matchAll(ROW_RE)) hs.set(Number(attr(r[1], 'r')), readCells(r[2], shared));
  }
  const listOf = (formula) => {
    const ref = names[formula] ?? formula;
    const m = String(ref).match(/^'?hs'?!\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/);
    if (!m) return /^".*"$/.test(formula) ? formula.slice(1, -1).split(',').map(tidy) : null;
    const out = [];
    for (let r = Number(m[2]); r <= Number(m[4] ?? m[2]); r++) {
      const row = hs.get(r) ?? {};
      for (let i = colToIndex(m[1]); i <= colToIndex(m[3] ?? m[1]); i++) { const v = row[indexToCol(i)]?.v; if (v) out.push(v); }
    }
    return out;
  };

  const sheets = [];
  for (const entry of all) {
    if (entry === hsPart || /field definitions/i.test(entry.name)) continue;
    const xml = unbom(part(entry.path));
    if (!xml) continue;
    const sheet = readSheet(entry, xml, { shared, styles, listOf });
    if (sheet) sheets.push({ ...sheet, styles });
  }
  if (!sheets.length) throw new Error('No category sheet found: this is not Beyond\'s product file (a sheet per category with "Supplier SKU" among its headers).');
  return { sheets, styles, hasListingIds: sheets.some((s) => s.byHeader.has('Overstock SKU')) };
}

function readSheet(entry, xml, { shared, styles, listOf }) {
  // The header row is the first one that names "Supplier SKU".
  let headerRow = 0;
  let headerEnd = 0;
  const top = new Map();
  ROW_RE.lastIndex = 0;
  let m;
  while ((m = ROW_RE.exec(xml))) {
    const n = Number(attr(m[1], 'r'));
    const cells = readCells(m[2], shared);
    top.set(n, cells);
    if (Object.values(cells).some((c) => c.v === 'Supplier SKU')) { headerRow = n; headerEnd = m.index + m[0].length; break; }
    if (n > 40) break;
  }
  if (!headerRow) return null;

  const validations = new Map();
  for (const d of xml.matchAll(/<dataValidation\b([^>]*)>([\s\S]*?)<\/dataValidation>/g)) {
    const formula = dec((d[2].match(/<formula1>([\s\S]*?)<\/formula1>/) ?? [])[1] ?? '');
    for (const ref of String(attr(d[1], 'sqref') ?? '').split(/\s+/)) {
      const col = (ref.match(/^([A-Z]+)/) ?? [])[1];
      if (col && !validations.has(col)) validations.set(col, { type: attr(d[1], 'type'), formula });
    }
  }

  const header = top.get(headerRow);
  const level = top.get(headerRow - 1) ?? {};
  const columns = Object.keys(header)
    .sort((a, b) => colToIndex(a) - colToIndex(b))
    .filter((col) => tidy(header[col].v))
    .map((col) => {
      const v = validations.get(col);
      return {
        col,
        header: tidy(header[col].v),
        level: tidy(level[col]?.v),
        required: styles.required(header[col].s),
        list: v?.type === 'list' ? listOf(v.formula) : null,
        ...(v?.type === 'custom' ? limitsOf(v.formula) : {}),
      };
    });
  const byHeader = new Map(columns.map((c) => [c.header, c]));
  const byCol = new Map(columns.map((c) => [c.col, c]));
  const typeCol = byHeader.get('Type')?.col ?? 'A';

  // The listings, and one empty row of the template to copy.
  const rows = [];
  let blank = null;
  let lastRow = headerRow;
  ROW_RE.lastIndex = headerEnd;
  while ((m = ROW_RE.exec(xml))) {
    const n = Number(attr(m[1], 'r'));
    lastRow = Math.max(lastRow, n);
    // A quick look before the cells are read: 5,000 rows a sheet, 15 sheets.
    const filled = (m[2] ?? '').includes(`r="${typeCol}${n}"`);
    const cells = filled || !blank ? readCells(m[2], shared) : null;
    const type = filled ? tidy(cells[typeCol]?.v) : '';
    if (!type) { blank ??= { n, xml: m[0], open: m[1], cells: cells ?? readCells(m[2], shared) }; continue; }
    rows.push({ n, type, open: m[1], cells });
  }
  const groups = [];
  for (const row of rows) {
    if (row.type === 'Product' || !groups.length) groups.push({ rows: [row] });
    else groups.at(-1).rows.push(row);
  }
  const value = (row, name) => { const c = byHeader.get(name); return c ? tidy(row.cells[c.col]?.v) : ''; };

  return {
    name: entry.name, path: entry.path, xml, headerRow, headerEnd, lastRow,
    categoryPath: tidy(top.get(1)?.A?.v), columns, byHeader, byCol, rows, groups, blank, value,
    descriptionCol: byHeader.get('Description')?.col ?? null,
    counterCol: columns.find((c) => /^Character Count/.test(c.header))?.col ?? null,
  };
}

// ── Writing ───────────────────────────────────────────────────────────────────

/** A row's XML at another row number: its own number, its cells' and its formulas'. */
function renumber(rowXml, from, to) {
  if (from === to) return rowXml;
  return rowXml
    .replace(new RegExp(`(<row\\b[^>]*\\br=")${from}"`), `$1${to}"`)
    .replace(new RegExp(`(<c\\b[^>]*\\br="[A-Z]+)${from}"`, 'g'), `$1${to}"`)
    .replace(/<f>([\s\S]*?)<\/f>/g, (_, f) => `<f>${f.replace(new RegExp(`([A-Z]+)${from}(?!\\d)`, 'g'), `$1${to}`)}</f>`);
}

function cellXml(ref, value, style) {
  if (value === '' || value == null) return `<c r="${ref}" s="${style}"/>`;
  if (typeof value === 'number') return `<c r="${ref}" s="${style}" t="n"><v>${value}</v></c>`;
  return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${esc(value)}</t></is></c>`;
}

/**
 * One row of the output.
 * @param {object} sheet
 * @param {number} n          the row number it is written at
 * @param {object|null} from  the listing's own row in the file, or null for a new one
 * @param {Map<string, string|number>} set  column letter → value ('' empties the cell)
 */
function rowXml(sheet, styles, n, from, set) {
  // A new listing starts from one of the template's own empty rows.
  const src = from ?? sheet.blank;
  const base = src?.cells ?? {};
  const baseN = src?.n ?? n;
  const cols = new Set([...Object.keys(base), ...set.keys()]);
  const cells = [...cols].sort((a, b) => colToIndex(a) - colToIndex(b)).map((col) => {
    const old = base[col];
    // A kept cell moves with its row; so does its formula (the description's
    // counter, whose stored result follows the description written).
    if (!set.has(col)) {
      if (!old) return '';
      let xml = followRow(old.xml.replace(/\br="[A-Z]+\d+"/, `r="${col}${n}"`), baseN, n);
      if (old.f && col === sheet.counterCol && sheet.descriptionCol) {
        const text = set.has(sheet.descriptionCol) ? set.get(sheet.descriptionCol) : base[sheet.descriptionCol]?.v;
        if (text) xml = xml.replace(/<v>[^<]*<\/v>/, `<v>${String(text).length}</v>`);
      }
      return xml;
    }
    const value = set.get(col);
    if (typeof value === 'number') return cellXml(`${col}${n}`, value, sheet.byCol.get(col)?.decimals === 0 ? styles.integer : styles.number);
    return cellXml(`${col}${n}`, value, styles.text);
  });
  const open = /\br="\d+"/.test(src?.open ?? '') ? src.open.replace(/\br="\d+"/, `r="${n}"`) : ` r="${n}"`;
  return `<row${open}>${cells.join('')}</row>`;
}

function followRow(cell, from, to) {
  if (from === to || !cell.includes('<f>')) return cell;
  return cell.replace(/<f>([\s\S]*?)<\/f>/g, (_, f) => `<f>${f.replace(new RegExp(`([A-Z]+)${from}(?!\\d)`, 'g'), `$1${to}`)}</f>`);
}

/**
 * The sheet with only `out` as its listings, from the first data row down;
 * the rows after them are the template's own empty rows, so a person can
 * still type more. Rows above the listings (legend, headers) are untouched.
 *
 * @param {Array<{ from: object|null, set: Map<string, string|number> }>} out
 */
export function writeBeyondSheet(sheet, out) {
  const { styles } = sheet;
  const start = sheet.headerRow + 1;
  const parts = [sheet.xml.slice(0, sheet.headerEnd)];
  out.forEach((row, i) => parts.push(rowXml(sheet, styles, start + i, row.from, row.set)));
  if (sheet.blank) {
    for (let n = start + out.length; n <= sheet.lastRow; n++) parts.push(renumber(sheet.blank.xml, sheet.blank.n, n));
  }
  parts.push(sheet.xml.slice(sheet.xml.indexOf('</sheetData>')));
  return parts.join('');
}

/**
 * Beyond's notes on the listings ("This is not a valid image…") are pinned to
 * the cells of the file they came in. The rows move, so they come off: the
 * headers' own help (rows up to the header row) stays.
 */
export function dropListingComments(commentsXml, headerRow) {
  return String(commentsXml ?? '').replace(/<comment\b[^>]*\bref="[A-Z]+(\d+)"[^>]*>[\s\S]*?<\/comment>/g, (all, n) => (Number(n) > headerRow ? '' : all));
}
export function dropListingCommentShapes(vmlXml, headerRow) {
  return String(vmlXml ?? '').replace(/<v:shape\b[\s\S]*?<\/v:shape>/g, (all) => {
    const row = (all.match(/<x:Row>(\d+)<\/x:Row>/) ?? [])[1];
    return row != null && Number(row) + 1 > headerRow ? '' : all;
  });
}

// ── A value, held to what its column takes ────────────────────────────────────

const plain = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** The list's own spelling of `value`, or null when the list does not have it. */
export function onList(list, value) {
  if (!list?.length || value == null || value === '') return null;
  const key = plain(value);
  return list.find((x) => x === value) ?? list.find((x) => plain(x) === key) ?? null;
}

function cutAtWord(text, max) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max + 1);
  const at = cut.lastIndexOf(' ');
  return (at > max * 0.6 ? cut.slice(0, at) : text.slice(0, max)).replace(/[\s,;:-]+$/, '');
}

/**
 * `value` as the column takes it: a list's own entry, a number with the
 * column's decimals inside its range, a text within its length.
 * @returns {{ value?: string|number, problem?: string }}
 */
export function fitValue(column, value) {
  if (value == null || value === '') return {};
  if (column.list) {
    const hit = onList(column.list, value);
    return hit ? { value: hit } : { problem: `"${value}" is not on Beyond's list` };
  }
  if (column.number) {
    const n = Number(value);
    if (!Number.isFinite(n)) return { problem: `"${value}" is not a number` };
    const d = column.decimals ?? 2;
    const rounded = Math.round(n * 10 ** d) / 10 ** d;
    if (column.min != null && rounded < column.min) return { problem: `${rounded} is under ${column.min}` };
    if (column.max != null && rounded > column.max) return { problem: `${rounded} is over ${column.max}` };
    return { value: rounded };
  }
  let text = String(value).trim();
  if (column.minLength && text.length < column.minLength) return { problem: `${text.length} characters, and Beyond asks for ${column.minLength} or more` };
  if (column.maxLength && text.length > column.maxLength) {
    text = cutAtWord(text, column.maxLength);
    return { value: text, cut: true };
  }
  return { value: text };
}
