import { supabase } from '@/lib/supabase';

// Marketplace-agnostic machinery for filling marketplace XLSX templates
// WITHOUT altering them: we edit the worksheet XML in place (JSZip) and inject
// data rows, so all formatting, data validations (dropdowns), helper sheets and
// Valid Values survive exactly as uploaded. (SheetJS would reconstruct the file
// and drop all of it.)
//
// Each marketplace exporter (wayfairExport, bbbExport, …) supplies its own
// header location, row-building rules and download flow on top of these pieces.

export async function loadJSZip() {
  const mod = await import('jszip');
  return mod.default;
}

export const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
export const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');

// A yes/no certification answer from the PIM: true, "Yes", or the mark's own
// name ("ADA Compliant", "cUPC Certified"). "No", "Not Certified", "No
// Compliant", "N Certified", "Does Not Apply", "Not Applicable"… are not.
export function isYes(v) {
  if (v === true) return true;
  const s = String(v ?? '').trim();
  if (!s || /^(n|no|not|na|n\/a|none|false|does not|doesn't|non)\b/i.test(s)) return false;
  return /^(yes|y|true)$/i.test(s) || /(compliant|certified|listed)$/i.test(s);
}
export const escapeXml = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
export const colToIndex = (col) => { let n = 0; for (const ch of col) n = n * 26 + (ch.charCodeAt(0) - 64); return n; };
export const indexToCol = (n) => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };

export function buildCell(ref, value, style = null) {
  if (value === '' || value == null) return '';
  const s = style ? ` s="${style}"` : '';
  if (typeof value === 'number') return `<c r="${ref}"${s}><v>${value}</v></c>`;
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
}

// A formula cell (no cached value: Excel computes it on open).
export function buildFormulaCell(ref, formula, style = null) {
  const s = style ? ` s="${style}"` : '';
  return `<c r="${ref}"${s}><f>${escapeXml(formula)}</f></c>`;
}

// Excel serial number for a calendar day "YYYY-MM-DD" (1900 date system).
export function excelSerial(day) {
  const [y, m, d] = String(day).slice(0, 10).split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
}

// A part that starts with a byte-order mark (every part of a file Syndigo
// writes) does not parse with it in front: the browser answers with an error
// document, which reads as a workbook with no sheets and no rows. Menards'
// own downloads could not be filled at all until 2026-11-26 ("No data sheet
// found").
export function parse(xml) {
  return new DOMParser().parseFromString(String(xml ?? '').replace(/^\uFEFF/, ''), 'application/xml');
}

export function parseSharedStrings(xml) {
  if (!xml) return [];
  const doc = parse(xml);
  const sis = doc.getElementsByTagNameNS(NS, 'si');
  const out = [];
  for (let i = 0; i < sis.length; i++) {
    const ts = sis[i].getElementsByTagNameNS(NS, 't');
    let txt = '';
    for (let j = 0; j < ts.length; j++) txt += ts[j].textContent ?? '';
    out.push(txt);
  }
  return out;
}

// worksheet name → "xl/worksheets/sheetN.xml"
export async function sheetPathByName(zip, name) {
  const wb = parse(await zip.file('xl/workbook.xml').async('string'));
  const rels = parse(await zip.file('xl/_rels/workbook.xml.rels').async('string'));
  const relMap = {};
  const relEls = rels.getElementsByTagName('Relationship');
  for (let i = 0; i < relEls.length; i++) relMap[relEls[i].getAttribute('Id')] = relEls[i].getAttribute('Target');
  const sheets = wb.getElementsByTagNameNS(NS, 'sheet');
  for (let i = 0; i < sheets.length; i++) {
    if (sheets[i].getAttribute('name') === name) {
      const rid =
        sheets[i].getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') ||
        sheets[i].getAttribute('r:id');
      const target = relMap[rid] || '';
      // Rel targets are usually relative to xl/ ("worksheets/sheet1.xml"),
      // but some writers (openpyxl among them) emit absolute targets
      // ("/xl/worksheets/sheet1.xml") — those already carry the full path.
      return target.startsWith('/') ? target.slice(1) : 'xl/' + target;
    }
  }
  return null;
}

// All worksheet names, in workbook order. Names are XML-entity decoded so
// they compare equal to what sheetPathByName (DOM-based) sees — sheet names
// with "&" (e.g. Walmart's "Home Decor, Kitchen, & Other") arrive encoded.
export function listSheetNames(workbookXml) {
  return [...workbookXml.matchAll(/<sheet[^>]*name="([^"]+)"/g)].map((m) =>
    m[1]
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&'),
  );
}

// Read a worksheet into a 2D array [rowIdx][colIdx] of text (resolving shared strings).
export function sheetToGrid(xml, shared) {
  const doc = parse(xml);
  const rows = doc.getElementsByTagNameNS(NS, 'row');
  const grid = [];
  for (let r = 0; r < rows.length; r++) {
    const rowNum = parseInt(rows[r].getAttribute('r') ?? String(r + 1), 10);
    const cells = rows[r].getElementsByTagNameNS(NS, 'c');
    const arr = [];
    for (let c = 0; c < cells.length; c++) {
      const ref = cells[c].getAttribute('r') || '';
      const col = (ref.match(/^[A-Z]+/) || ['A'])[0];
      const ci = colToIndex(col) - 1;
      const t = cells[c].getAttribute('t');
      let val = '';
      if (t === 'inlineStr') {
        const isEl = cells[c].getElementsByTagNameNS(NS, 'is')[0];
        if (isEl) { const ts = isEl.getElementsByTagNameNS(NS, 't'); for (let k = 0; k < ts.length; k++) val += ts[k].textContent ?? ''; }
      } else {
        const v = cells[c].getElementsByTagNameNS(NS, 'v')[0];
        const raw = v ? v.textContent ?? '' : '';
        val = t === 's' ? shared[parseInt(raw, 10)] ?? '' : raw;
      }
      arr[ci] = val;
    }
    grid[rowNum - 1] = arr;
  }
  return grid;
}

// Valid Values sheet → { fieldName: Map(normalizedOption → exactOption) }
export function buildValidMaps(vvGrid) {
  const maps = {};
  if (!vvGrid.length) return maps;
  (vvGrid[0] || []).forEach((h, ci) => {
    if (!h) return;
    const m = new Map();
    for (let r = 1; r < vvGrid.length; r++) {
      const v = vvGrid[r] && vvGrid[r][ci];
      if (v != null && v !== '') m.set(norm(v), v);
    }
    maps[h] = m;
  });
  return maps;
}

// Snap a (possibly "a; b; c" multi-)value onto the template's exact options.
export function snap(value, validMap) {
  if (!validMap || value === '' || value == null) return value;
  return String(value)
    .split(';')
    .map((part) => { const t = part.trim(); return t ? validMap.get(norm(t)) ?? t : ''; })
    .filter(Boolean)
    .join('; ');
}

// Download a template from the `templates` bucket and open it as a zip.
// `task` (optional src/lib/taskProgress reporter): the download is the first
// half (Storage reports nothing, so it shows only once done), opening it the rest.
export async function openTemplate(templateStoragePath, { task = null, downloads = null } = {}) {
  const JSZip = await loadJSZip();
  task?.step('Downloading the template…');
  // `downloads` (a Map the caller keeps for one export) holds a template that is
  // filled several times — a file per kind of product — so it is downloaded once.
  const download = async () => {
    const { data: blob, error } = await supabase.storage.from('templates').download(templateStoragePath);
    if (error) throw new Error(`Failed to download template: ${error.message}`);
    return blob.arrayBuffer();
  };
  if (downloads && !downloads.has(templateStoragePath)) downloads.set(templateStoragePath, download());
  const bytes = await (downloads?.get(templateStoragePath) ?? download());
  task?.progress(0.5, 'Opening the template…');
  const zip = await JSZip.loadAsync(bytes);
  const sharedFile = zip.file('xl/sharedStrings.xml');
  const shared = parseSharedStrings(sharedFile ? await sharedFile.async('string') : '');
  task?.progress(1);
  return { zip, shared };
}

// Merge new cells into an existing <row> element: cells we write replace the
// originals at the same ref, everything else (styles, defaults, formulas) is
// kept, and the result stays in column order as OOXML requires. Keys of
// newCellsByCol are 1-based column indexes (same as colToIndex).
// With keepStyle, a new cell that carries no style takes the style (s="…")
// of the cell it replaces, so a template's pre-formatted empty rows keep
// their date and currency formats.
export function mergeRowXml(rowXml, newCellsByCol, keepStyle = false) {
  const open = rowXml.match(/^<row ([^>]*?)\/?>/);
  const attrs = open[1].replace(/\/\s*$/, '').trim();
  const cells = new Map();
  for (const m of rowXml.matchAll(/<c r="([A-Z]+)\d+"[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g)) {
    cells.set(colToIndex(m[1]), m[0]);
  }
  for (const [ci, xml] of newCellsByCol) {
    let cell = xml;
    if (keepStyle && !/^<c [^>]*\ss="/.test(cell)) {
      const style = cells.get(ci)?.match(/^<c [^>]*\ss="(\d+)"/)?.[1];
      if (style) cell = cell.replace(/^<c r="([A-Z]+\d+)"/, `<c r="$1" s="${style}"`);
    }
    cells.set(ci, cell);
  }
  const body = [...cells.entries()].sort((a, b) => a[0] - b[0]).map(([, x]) => x).join('');
  return `<row ${attrs}>${body}</row>`;
}

// A sheet's default style per column (its <cols>), by 1-based column index. A
// cell written where the row has none takes no style from the column: it must
// carry the column's own, or it loses the format the template sets there (and,
// on a protected sheet, comes out locked — the default style is).
export function columnStyles(sheetXml) {
  const styles = new Map();
  const cols = sheetXml.match(/<cols>[\s\S]*?<\/cols>/)?.[0] ?? '';
  for (const [col] of cols.matchAll(/<col\b[^>]*>/g)) {
    const style = col.match(/\bstyle="(\d+)"/)?.[1];
    if (!style) continue;
    const min = Number(col.match(/\bmin="(\d+)"/)?.[1]);
    const max = Math.min(Number(col.match(/\bmax="(\d+)"/)?.[1]), 1024);
    for (let c = min; c <= max; c++) styles.set(c, style);
  }
  return styles;
}

// Walk a sheet's XML once, splicing merged rows in ascending order. For
// templates that ship with every data row already present (Lowe's, Home Depot
// Canada) — injecting rows there would duplicate row numbers.
export function mergeRows(sheetXml, cellsByRow, keepStyle = false) {
  let out = '';
  let cursor = 0;
  for (const rn of [...cellsByRow.keys()].sort((a, b) => a - b)) {
    const start = sheetXml.indexOf(`<row r="${rn}"`, cursor);
    if (start === -1) continue;
    const tagClose = sheetXml.indexOf('>', start);
    const end = sheetXml[tagClose - 1] === '/' ? tagClose + 1 : sheetXml.indexOf('</row>', tagClose) + '</row>'.length;
    out += sheetXml.slice(cursor, start) + mergeRowXml(sheetXml.slice(start, end), cellsByRow.get(rn), keepStyle);
    cursor = end;
  }
  return out + sheetXml.slice(cursor);
}

// Take rows out of a sheet and close the gaps: every row below a removed one
// moves up (its r attribute and its cells' refs are renumbered), and the
// dimension shrinks. Formulas or merged ranges pointing at moved rows are
// not rewritten — meant for plain list files (marketplace promo files).
export function removeRows(sheetXml, rowNums) {
  const gone = new Set(rowNums.map(Number));
  if (!gone.size) return sheetXml;
  let shift = 0;
  const out = sheetXml.replace(/<row r="(\d+)"([^>]*?)(\/>|>[\s\S]*?<\/row>)/g, (whole, r, attrs, rest) => {
    const rn = Number(r);
    if (gone.has(rn)) { shift += 1; return ''; }
    if (!shift) return whole;
    const nn = rn - shift;
    const body = rest.replace(/<c r="([A-Z]+)\d+"/g, `<c r="$1${nn}"`);
    return `<row r="${nn}"${attrs}${body}`;
  });
  const last = [...out.matchAll(/<row r="(\d+)"/g)].reduce((m, x) => Math.max(m, Number(x[1])), 1);
  return out.replace(/(<dimension ref="[A-Z]+\d+:[A-Z]+)\d+("\s*\/>)/, `$1${last}$2`);
}

// Keep only the data rows in `keep` (1-based numbers, all ≥ fromRow): the
// others are dropped and the kept ones renumbered consecutively from fromRow,
// cell refs included; the rows above fromRow (header, labels, instructions)
// stay as they are. Only for sheets without formulas, merges or validations
// below fromRow (Wayfair's Partner Home files) — nothing else is shifted.
export function keepOnlyRows(xml, fromRow, keep) {
  let next = fromRow;
  let removed = 0;
  const out = xml.replace(/<row r="(\d+)"[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g, (row, n) => {
    if (Number(n) < fromRow) return row;
    if (!keep.has(Number(n))) { removed += 1; return ''; }
    const to = next++;
    return row.replace(/^<row r="\d+"/, `<row r="${to}"`).replace(/(<c r="[A-Z]+)\d+"/g, `$1${to}"`);
  });
  const lastRow = next - 1;
  return { xml: out.replace(/(<dimension ref="[A-Z]+1:[A-Z]+)\d+/, `$1${lastRow}`), removed, lastRow };
}

// Remove the given rows (1-based numbers) and pull the rows below them up,
// cell refs, the dimension and an autoFilter range included. For files whose
// layout we don't control (Menards'): it refuses — returns null, the sheet
// untouched — when the sheet has formulas, merged cells, validations,
// conditional formats or hyperlinks, which shifting rows would break.
export function removeRowsSafely(xml, drop) {
  if (!drop?.size) return { xml, removed: 0 };
  if (/<f[ >]|<mergeCell |<dataValidation |<conditionalFormatting|<hyperlink /.test(xml)) return null;
  const sorted = [...drop].sort((a, b) => a - b);
  const shiftAt = (n) => { let k = 0; while (k < sorted.length && sorted[k] < n) k += 1; return k; };
  let removed = 0;
  const out = xml.replace(/<row r="(\d+)"[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g, (row, n) => {
    const r = Number(n);
    if (drop.has(r)) { removed += 1; return ''; }
    const shift = shiftAt(r);
    if (!shift) return row;
    const to = r - shift;
    return row.replace(/^<row r="\d+"/, `<row r="${to}"`).replace(/(<c r="[A-Z]+)\d+"/g, `$1${to}"`);
  });
  const shrink = (m, head, end) => `${head}${Math.max(1, Number(end) - shiftAt(Number(end) + 1))}`;
  return {
    xml: out
      .replace(/(<dimension ref="[A-Z]+\d+:[A-Z]+)(\d+)/, shrink)
      .replace(/(<autoFilter ref="[A-Z]+\d+:[A-Z]+)(\d+)/, shrink),
    removed,
  };
}

// A cell style with a number format the template lacks (e.g. "$"#,##0.00 for
// a cost Wayfair wants shown as $80.00): the format and an <xf> cloned from
// `baseXf` (the fill / border / font of the cells it replaces) are added to
// styles.xml once — an identical pair already there is reused. Returns the xf
// index to pass to buildCell, or null when the workbook has no styles part.
export async function ensureNumberFormat(zip, formatCode, baseXf = 0) {
  const file = zip.file('xl/styles.xml');
  if (!file) return null;
  let xml = await file.async('string');
  const unescape = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

  let id = null;
  for (const m of xml.matchAll(/<numFmt numFmtId="(\d+)" formatCode="([^"]*)"\s*\/>/g)) {
    if (unescape(m[2]) === formatCode) { id = Number(m[1]); break; }
  }
  if (id == null) {
    const ids = [...xml.matchAll(/<numFmt numFmtId="(\d+)"/g)].map((m) => Number(m[1]));
    id = Math.max(163, ...ids) + 1;
    const tag = `<numFmt numFmtId="${id}" formatCode="${escapeXml(formatCode)}"/>`;
    xml = /<numFmts\b/.test(xml)
      ? xml.replace(/<numFmts count="(\d+)">/, (m, n) => `<numFmts count="${Number(n) + 1}">`).replace('</numFmts>', `${tag}</numFmts>`)
      : xml.replace(/<styleSheet\b[^>]*>/, (m) => `${m}<numFmts count="1">${tag}</numFmts>`); // numFmts is the first child
  }

  const block = xml.match(/<cellXfs count="(\d+)">([\s\S]*?)<\/cellXfs>/);
  if (!block) return null;
  const xfs = [...block[2].matchAll(/<xf\b([^>]*?)(?:\/>|>([\s\S]*?)<\/xf>)/g)];
  const base = xfs[baseXf] ?? xfs[0];
  const inner = base[2] ?? '';
  const attrs = `${base[1].replace(/\s*numFmtId="\d+"/, '').replace(/\s*applyNumberFormat="\d+"/, '')} numFmtId="${id}" applyNumberFormat="1"`;
  const key = (a) => a.trim().split(/\s+/).sort().join(' ');
  const existing = xfs.findIndex((x) => key(x[1]) === key(attrs) && (x[2] ?? '') === inner);
  if (existing !== -1) { zip.file('xl/styles.xml', xml); return existing; }
  const newXf = inner ? `<xf${attrs}>${inner}</xf>` : `<xf${attrs}/>`;
  xml = xml.replace(/<cellXfs count="(\d+)">([\s\S]*?)<\/cellXfs>/, (m, n, body) => `<cellXfs count="${Number(n) + 1}">${body}${newXf}</cellXfs>`);
  zip.file('xl/styles.xml', xml);
  return xfs.length;
}

// Make Excel recalculate every formula when the file is opened. Formula cells
// we write (or a template's pre-formatted formula rows) carry no cached
// value, and Excel shows them blank until something triggers a recalc —
// fullCalcOnLoad on the workbook's calcPr is that trigger.
export async function recalcOnOpen(zip) {
  const file = zip.file('xl/workbook.xml');
  if (!file) return;
  let xml = await file.async('string');
  if (/<calcPr\b[^>]*\bfullCalcOnLoad="1"/.test(xml)) return;
  xml = /<calcPr\b/.test(xml)
    ? xml.replace(/<calcPr\b([^>]*?)\s*\/?>/, (m, attrs) => `<calcPr${attrs.replace(/\s*fullCalcOnLoad="[^"]*"/, '')} fullCalcOnLoad="1"/>`)
    : xml.replace(/<\/workbook>\s*$/, '<calcPr fullCalcOnLoad="1"/></workbook>');
  zip.file('xl/workbook.xml', xml);
}

// Inject prebuilt <row> XML before </sheetData> and bump the sheet dimension.
export function injectRows(sheetXml, rowsXml, lastRowNum) {
  let newXml = sheetXml.replace('</sheetData>', `${rowsXml}</sheetData>`);
  newXml = newXml.replace(/(<dimension ref="[A-Z]+1:[A-Z]+)\d+("\s*\/>)/, `$1${lastRowNum}$2`);
  return newXml;
}

const MIME_BY_EXT = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  // Macro-enabled workbooks (Amazon templates). The macros survive untouched —
  // we edit worksheet XML in place — but the download must keep the .xlsm
  // extension and mime or Excel refuses to open it.
  xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12',
};

// File extension of the source template ("xlsx" unless it's macro-enabled).
export function templateExt(storagePath) {
  const m = String(storagePath).toLowerCase().match(/\.(xlsx|xlsm)$/);
  return m ? m[1] : 'xlsx';
}

// A taskProgress reporter whose details start with `label` ("File 2 of 3:
// Downloading the template…"), its sub-slices included — for a run that
// fills several files one after the other on one card. No task, no label:
// the task itself.
export function labelTask(task, label) {
  if (!task || !label) return task;
  const say = (d) => (d == null ? d : `${label}: ${d}`);
  return {
    progress: (share, d) => task.progress(share, say(d)),
    count: (done, total, d) => task.count(done, total, say(d)),
    step: (d) => task.step(say(d)),
    paint: () => task.paint(),
    part: (start, end) => labelTask(task.part(start, end), label),
    counter: (d) => task.counter(typeof d === 'function' ? (done, total) => say(d(done, total)) : say(d)),
  };
}

// Serialize the zip and hand it to the browser as a download. `task`
// (optional taskProgress reporter) follows the compression.
export async function downloadZip(zip, fileName, ext = 'xlsx', { task = null } = {}) {
  task?.progress(0, 'Writing the file…');
  const out = await zip.generateAsync({
    type: 'blob',
    mimeType: MIME_BY_EXT[ext] ?? MIME_BY_EXT.xlsx,
    compression: 'DEFLATE',
  }, task ? (meta) => task.progress(meta.percent / 100) : undefined);
  saveBlob(out, `${fileName}_${new Date().toISOString().slice(0, 10)}.${ext}`);
  task?.progress(1);
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

// Give the formula cells of the rows we fill their RESULT as the cached
// value. Templates ship them with an empty <v/>, and Excel shows that until
// something makes it recalculate (Home Depot Canada's "Do not edit" columns
// came out blank, user 2026-10-05) — a vendor portal reading the file never
// recalculates at all. The formula itself is kept, untouched (shared
// formulas included). resultsByRow: Map<row number, Map<column letter, value>>.
export function setFormulaResults(sheetXml, resultsByRow) {
  if (!resultsByRow.size) return sheetXml;
  return sheetXml.replace(/<row r="(\d+)"[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g, (row, n) => {
    const results = resultsByRow.get(Number(n));
    if (!results) return row;
    return row.replace(/<c r="([A-Z]+)(\d+)"([^>]*?)>(<f\b[^>]*?(?:\/>|>[\s\S]*?<\/f>))[\s\S]*?<\/c>/g, (cell, col, rn, attrs, formula) => {
      if (!results.has(col)) return cell;
      const value = results.get(col);
      const a = attrs.replace(/\s+t="[^"]*"/, '');
      if (typeof value === 'number') return `<c r="${col}${rn}"${a}>${formula}<v>${value}</v></c>`;
      return `<c r="${col}${rn}"${a} t="str">${formula}<v>${escapeXml(value ?? '')}</v></c>`;
    });
  });
}

// A product's media file name in the bundles we hand to a marketplace:
// SKU.jpg for the first image, SKU_2.jpg, SKU_3.jpg… after it (user,
// 2026-10-05); the extension is the stored file's.
export function mediaFileName(sku, index, url, suffix = '') {
  const safe = String(sku).replace(/[\\/:*?"<>|\s]+/g, '-');
  const ext = (String(url ?? '').match(/\.([a-z0-9]{2,5})(?:[?#]|$)/i)?.[1] ?? 'jpg').toLowerCase().replace(/^jpeg$/, 'jpg');
  return `${safe}${suffix}${index > 0 ? `_${index + 1}` : ''}.${ext}`;
}

// Download media files (public Storage URLs) into a .zip next to the
// export: entries [{ name, url, folder? }]. `folder` puts the file in a
// sub-folder of the bundle — one per part number (Home Depot Canada, user
// 2026-10-05) — and a folder is never split between two parts. Paths are
// unique (a repeated one is dropped) and a URL used several times (the
// brand's one warranty PDF in every folder) is fetched once. A bundle past
// ~600 MB is closed and a new part started, so the browser never holds more
// than that; files that could not be fetched are listed in
// _could_not_download.txt. `task` (optional taskProgress reporter) counts
// the files fetched (95%) and follows the last part being written; a part
// closed on the way says so in the detail. `into` is a JSZip the first part
// starts from (the files of Lowe's set), written even with no media; `root`, a
// folder holding the media inside the bundle; `partName(part, isOnlyPart)`, the
// downloaded name when it is not <fileName>_media.
export async function downloadMediaZip(entries, fileName, { partBytes = 600 * 1024 * 1024, task = null, into = null, root = '', partName = null } = {}) {
  const safeFolder = (f) => String(f).replace(/[\\/:*?"<>|\s]+/g, '-');
  const groups = new Map(); // folder ('' = top level) → [{ path, url }]
  const seen = new Set();
  const uses = new Map();
  for (const e of entries) {
    if (!e?.name || !e?.url) continue;
    const folder = e.folder ? safeFolder(e.folder) : '';
    const path = `${root ? `${root}/` : ''}${folder ? `${folder}/` : ''}${e.name}`;
    if (seen.has(path)) continue;
    seen.add(path);
    uses.set(e.url, (uses.get(e.url) ?? 0) + 1);
    if (!groups.has(folder)) groups.set(folder, []);
    groups.get(folder).push({ path, url: e.url });
  }
  if (!seen.size && !into) return { files: 0, parts: 0, failed: [] };
  const JSZip = await loadJSZip();
  const day = new Date().toISOString().slice(0, 10);
  const failed = [];
  let zip = into ?? new JSZip();
  let bytes = 0;
  let inZip = into ? 1 : 0;
  let part = 0;
  let files = 0;
  const total = seen.size;
  const fetching = task?.part(0, 0.95);
  const writing = task?.part(0.95, 1);
  let fetched = 0;
  const fetchedOne = () => {
    fetched += 1;
    fetching?.count(fetched, total, `Downloading files ${fetched} of ${total}${part ? ` (part ${part + 1})` : ''}`);
  };
  const flush = async (last) => {
    if (!inZip && !(last && failed.length)) return;
    if (last && failed.length) zip.file('_could_not_download.txt', failed.map((f) => `${f.path}\t${f.url}`).join('\n'));
    part += 1;
    const name = partName?.(part, last && part === 1) ?? `${fileName}_media${last && part === 1 ? '' : `_part${part}`}_${day}.zip`;
    // A part closed on the way keeps the bar where the downloads are.
    const report = last ? writing : null;
    if (last) writing?.progress(0, part === 1 ? 'Writing the .zip…' : `Writing part ${part}…`);
    else task?.step(`Writing part ${part} (${Math.round(bytes / 1024 / 1024)} MB)…`);
    // JPEG/PNG/PDF are already compressed: STORE keeps the bundle fast.
    const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' }, report ? (meta) => report.progress(meta.percent / 100) : undefined);
    saveBlob(blob, name);
    zip = new JSZip();
    bytes = 0;
    inZip = 0;
  };
  // Storage turns part of a burst away (429 — 4 of 139 pictures in a run of
  // 2026-11-25) and a connection can drop: such a file is asked for again, three
  // times at most, a little later each time. A file that is not there (400 /
  // 404) is not asked for twice.
  const fetchBlob = async (url) => {
    for (let attempt = 0; ; attempt += 1) {
      let wait = 1500 * 2 ** attempt;
      try {
        const res = await fetch(url);
        if (res.ok) return await res.blob();
        if (res.status !== 429 && res.status < 500) return null;
        wait = Number(res.headers.get('retry-after')) * 1000 || wait;
      } catch {
        // a dropped connection: tried again like a refusal
      }
      if (attempt >= 3) return null;
      await new Promise((resolve) => setTimeout(resolve, Math.min(wait, 15000)));
    }
  };
  const sharedBlobs = new Map(); // url → Promise<Blob|null>, only for URLs used more than once
  const fetchOne = async ({ path, url }) => {
    let blob;
    if ((uses.get(url) ?? 0) < 2) blob = await fetchBlob(url);
    else {
      if (!sharedBlobs.has(url)) sharedBlobs.set(url, fetchBlob(url));
      blob = await sharedBlobs.get(url);
    }
    fetchedOne();
    return { path, url, blob };
  };
  const add = (g) => {
    zip.file(g.path, g.blob);
    bytes += g.blob.size;
    inZip += 1;
    files += 1;
  };
  fetching?.progress(0, `Downloading ${total} files…`);
  for (const [folder, list] of groups) {
    // Four downloads at a time, added in order.
    const got = [];
    for (let i = 0; i < list.length; i += 4) got.push(...await Promise.all(list.slice(i, i + 4).map(fetchOne)));
    const ok = got.filter((g) => g.blob);
    failed.push(...got.filter((g) => !g.blob));
    if (folder) {
      // The whole folder goes in one part.
      const size = ok.reduce((s, g) => s + g.blob.size, 0);
      if (inZip && bytes + size > partBytes) await flush(false);
      ok.forEach(add);
    } else {
      for (const g of ok) {
        if (inZip && bytes + g.blob.size > partBytes) await flush(false);
        add(g);
      }
    }
  }
  await flush(true);
  task?.progress(1);
  return { files, parts: part, failed: failed.map((f) => f.path) };
}

// ---- PIM media lookups shared by all exporters -------------------------------

export async function fetchImagesBySku(skus) {
  const bySku = {};
  for (let i = 0; i < skus.length; i += 40) {
    const { data } = await supabase
      .from('product_media')
      .select('sku, storage_path, is_primary, display_order, image_role, language')
      .in('sku', skus.slice(i, i + 40))
      .eq('media_type', 'image');
    for (const m of data ?? []) {
      // The gray-background SinksDirect hero never goes to other marketplaces.
      if (m.image_role === 'sinksdirect_main') continue;
      (bySku[m.sku] = bySku[m.sku] || []).push(m);
    }
  }
  for (const k in bySku) bySku[k].sort((a, b) => (b.is_primary - a.is_primary) || (a.display_order - b.display_order));
  return bySku;
}

// Video URLs per SKU, in display order. Only direct video files (uploaded to
// Storage or direct links) — page links (YouTube/Vimeo) aren't ingestible as
// marketplace video files.
const VIDEO_FILE_RE = /\.(mp4|webm|mov|m4v)(\?|#|$)|\/storage\/v1\/object\/public\//i;
export async function fetchVideosBySku(skus) {
  const bySku = {};
  for (let i = 0; i < skus.length; i += 40) {
    const { data } = await supabase
      .from('product_media')
      .select('sku, storage_path, display_order, language')
      .in('sku', skus.slice(i, i + 40))
      .eq('media_type', 'video');
    for (const m of data ?? []) {
      if (!VIDEO_FILE_RE.test(m.storage_path ?? '')) continue;
      (bySku[m.sku] = bySku[m.sku] || []).push(m);
    }
  }
  for (const k in bySku) bySku[k].sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0));
  return bySku;
}

// Documents per SKU. `typeMap` translates PIM document_type → marketplace label;
// `priority` orders them (first match wins the low slots).
export async function fetchDocsBySku(skus, typeMap = null, priority = []) {
  const bySku = {};
  for (let i = 0; i < skus.length; i += 40) {
    const { data } = await supabase
      .from('product_media')
      .select('sku, storage_path, document_type, language')
      .in('sku', skus.slice(i, i + 40))
      .eq('media_type', 'document');
    for (const m of data ?? []) {
      // Without a map: every document, under its own type.
      const mapped = typeMap ? typeMap[m.document_type] : m.document_type;
      if (mapped) (bySku[m.sku] = bySku[m.sku] || []).push({ url: m.storage_path, type: mapped, raw: m.document_type, lang: m.language ?? null });
    }
  }
  const rank = (t) => { const i = priority.indexOf(t); return i === -1 ? 99 : i; };
  for (const k in bySku) bySku[k].sort((a, b) => rank(a.raw) - rank(b.raw));
  return bySku;
}

// Column fill counts for the post-export readiness report. Exporters call
// hit(ci, value) wherever they write a cell, then attach report(labels, rows)
// to their result so the UI can list which columns came out empty or partial
// without the user opening the XLSX.
export function createFillTracker() {
  const filled = new Map();
  return {
    hit(ci, value) {
      if (value === '' || value == null) return;
      filled.set(ci, (filled.get(ci) ?? 0) + 1);
    },
    report(labels, rows) {
      const columns = [];
      for (let ci = 0; ci < labels.length; ci++) {
        const label = labels[ci];
        if (!label) continue;
        columns.push({ label: String(label).trim(), filled: filled.get(ci) ?? 0 });
      }
      return { rows, columns };
    },
  };
}
