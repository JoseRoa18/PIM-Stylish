// What an export to Beyond (Bed Bath & Beyond / Overstock) does with each
// selected product, and the rows it writes (user, 2026-12-01). Beyond works
// with two files and each has ONE job:
//
//   Update listing   Beyond's "Product Export": every listing as it stands.
//                    A selected product that is on Beyond has its own row
//                    rewritten from the PIM, inside the product it belongs to
//                    there. The families are Beyond's: a product's rows go
//                    out together and in their order, the ones that were not
//                    selected exactly as the file has them. One more finish
//                    of a product that is on Beyond is a new option of it,
//                    and goes here too. A product that is not on Beyond is
//                    left out and named.
//   New listing      the "First Cost" files: empty sheets, a file per group
//                    of categories. A selected product that is not on Beyond
//                    is written on the sheet where its kind already lives
//                    (read from the Product Export), as a product of its own;
//                    new products of one PIM family in different finishes go
//                    as one product with options. A product that is on Beyond
//                    already is left out and named.
//
// A listing that exists keeps what the PIM has nothing for, what Beyond locks
// (ids, UPC, status), how it is grouped and what its options are called, the
// account's answers (ship mode, lead time…) and — unless asked — its prices.
// A list (pictures, PDFs, an attribute with several values) is replaced whole.

import { fitValue, onList } from './beyondFile';
import { beyondValues, beyondKind, BEYOND_SHEET_FOR, setSize, BEYOND_IMAGES, BEYOND_VIDEOS, BEYOND_PDFS } from './beyondRules';

const low = (s) => String(s ?? '').trim().toLowerCase();
const same = (a, b) => {
  const x = String(a ?? '').trim(); const y = String(b ?? '').trim();
  if (x === y) return true;
  const nx = Number(x); const ny = Number(y);
  return x !== '' && y !== '' && Number.isFinite(nx) && Number.isFinite(ny) && Math.abs(nx - ny) < 0.005;
};
// An option's name is free text although its column carries a list.
const FREE_ATTRS = new Set(['Exact Color', 'Exact Size']);
const FREE_SLOT = /^Attribute: (Exact Color|Exact Size) Value \d$/;
const slotName = (name, k) => `Attribute: ${name} Value ${k}`;

/** The columns "Attribute: <name> Value 1", "… Value 2"… of a sheet. */
function slotsOf(sheet, name) {
  const out = [];
  for (let k = 1; k <= 9; k++) { const c = sheet.byHeader.get(slotName(name, k)); if (!c) break; out.push(c); }
  return out;
}

/**
 * The cells of one row.
 *
 * @param {object} o
 * @param {object} o.sheet
 * @param {object} o.styles
 * @param {object|null} o.row       the listing's row in the file (null: a new one)
 * @param {'Product'|'Add Variation'} o.type
 * @param {object} o.values         beyondValues() of the product
 * @param {object|null} o.parent    for an option: { final(col), picks } of its product's row
 * @param {Set<string>} o.keep      headers of an existing row that are never touched
 * @param {boolean} o.withPrices    also the prices on an existing listing
 * @param {object} o.extra          more scalars (Type, Product ID, Variation Attribute 1, the option's name)
 */
function cellsFor({ sheet, styles, row, type, values, parent = null, keep = new Set(), withPrices = false, extra = {} }) {
  const isNew = !row;
  const set = new Map();
  const notes = [...values.notes];
  const picksByName = {};
  const old = (col) => String(row?.cells[col]?.v ?? '').trim();
  const applies = (column) => type === 'Product' || /variation/i.test(column.level) || column.level === '';
  const locked = (column) => !isNew && styles.locked(row.cells[column.col]?.s);

  const put = (column, value) => {
    if (same(old(column.col), value)) return;
    set.set(column.col, value);
  };
  const scalar = (header, value) => {
    const column = sheet.byHeader.get(header);
    if (!column || value == null || value === '' || !applies(column) || keep.has(header)) return;
    if (locked(column)) { if (old(column.col) && !same(old(column.col), value)) notes.push(`${header}: Beyond locks it (it keeps ${old(column.col)}; the PIM has ${value})`); return; }
    const fit = fitValue(FREE_SLOT.test(header) ? { ...column, list: null } : column, value);
    if (fit.problem) { notes.push(`${header}: ${fit.problem}`); return; }
    if (fit.cut) notes.push(`${header}: cut to ${column.maxLength} characters`);
    // An option only says what differs from its product, or what it already said.
    if (type !== 'Product' && column.level === 'Product/Variation' && parent && !old(column.col) && same(parent.final(column.col), fit.value)) return;
    put(column, fit.value);
  };

  const scalars = isNew
    ? { ...values.fresh, ...values.prices, ...values.fields, ...extra }
    : { ...values.fields, ...(withPrices ? values.prices : {}) };
  for (const [header, value] of Object.entries(scalars)) scalar(header, value);

  const attrs = isNew ? { ...values.freshAttrs, ...values.attrs } : values.attrs;
  for (const [name, candidates] of Object.entries(attrs)) {
    const slots = slotsOf(sheet, name);
    if (!slots.length || !applies(slots[0]) || keep.has(slotName(name, 1))) continue;
    let picks = [];
    if (FREE_ATTRS.has(name)) picks = candidates.slice(0, 1);
    else {
      for (const c of candidates) {
        const hit = onList(slots[0].list, c);
        if (hit && hit !== 'N/A' && !picks.includes(hit)) picks.push(hit);
      }
      if (!picks.length && candidates.includes('N/A') && onList(slots[0].list, 'N/A')) picks = ['N/A'];
      // No candidate on this sheet's list: nothing is written and Beyond's stays.
      if (!picks.length) continue;
      picks = picks.slice(0, slots.length);
    }
    picksByName[name] = picks;
    if (slots.some((s) => locked(s))) continue;
    // The same values in another order are not a change.
    const held = slots.map((s) => old(s.col)).filter(Boolean);
    if (held.length === picks.length && picks.every((x) => held.includes(x))) continue;
    if (type !== 'Product' && slots[0].level === 'Product/Variation' && parent && !old(slots[0].col)) {
      const theirs = parent.picks[name] ?? slots.map((s) => parent.final(s.col)).filter(Boolean);
      if (theirs.join('|') === picks.join('|')) continue;
    }
    slots.forEach((column, k) => {
      if (k < picks.length) put(column, picks[k]);
      else if (old(column.col)) set.set(column.col, '');
    });
  }

  // The PIM's files replace the listing's, slot by slot; a slot it has
  // nothing for is emptied, so the listing shows the PIM's set and no other.
  const block = (count, headerOf, items, also = null) => {
    if (!items.length) return;
    for (let k = 1; k <= count; k++) {
      const column = sheet.byHeader.get(headerOf(k));
      if (!column || !applies(column) || locked(column)) continue;
      const item = items[k - 1];
      if (item) put(column, typeof item === 'string' ? item : item.url);
      else if (old(column.col)) set.set(column.col, '');
      if (also) {
        const second = sheet.byHeader.get(also(k));
        if (second && !locked(second)) { if (item?.type) scalar(also(k), item.type); else if (old(second.col)) set.set(second.col, ''); }
      }
    }
  };
  block(BEYOND_IMAGES, (k) => `Product Image ${k}`, values.images);
  block(BEYOND_IMAGES, (k) => `Variation Image ${k}`, values.images);
  block(BEYOND_VIDEOS, (k) => `Product Video ${k}`, values.videos);
  block(BEYOND_PDFS, (k) => `Product PDF ${k}`, values.pdfs, (k) => `PDF ${k} Type`);

  const final = (col) => (set.has(col) ? set.get(col) : old(col));
  return { set, notes, picks: picksByName, final };
}

/** The required columns of a new row that end up empty. */
function missingRequired(sheet, type, final) {
  return sheet.columns
    .filter((c) => c.required && (type === 'Product' || /variation/i.test(c.level)) && !/^(Site Status|Status Reason)$/.test(c.header))
    .filter((c) => { const v = final(c.col); return v == null || v === ''; })
    .map((c) => c.header.replace(/^Attribute: /, '').replace(/ Value 1$/, ''));
}

function commonRoot(skus) {
  let root = skus[0];
  for (const s of skus.slice(1)) { let i = 0; while (i < root.length && i < s.length && root[i] === s[i]) i++; root = root.slice(0, i); }
  root = root.replace(/[-\s._]+$/, '');
  return root.length >= 3 ? root : skus[0];
}

/**
 * @param {object} o
 * @param {'update'|'new'} o.mode
 * @param {object|null} o.reference  Beyond's Product Export, read: the listings as they stand. In `update` it is
 *   also the file written; in `new` it only says who is on Beyond already and where each kind of product lives.
 * @param {object[]} [o.targets]     for `new`: the "First Cost" workbooks, the newest first
 * @param {object[]} o.products      the selected products, whole
 * @param {Map<string, object[]>} o.mediaBySku
 * @param {object[]} o.catalog       every PIM product, light: sku, category, product_type, model_name, family_number, finish, general_title
 * @param {Array<{ sku: string, alias: string }>} o.aliases  the PIM's Beyond ids (Overstock SKU)
 * @param {boolean} [o.withPrices]
 */
export function planBeyondExport({ mode = 'update', reference = null, targets = [], products, mediaBySku, catalog, aliases, withPrices = false }) {
  const refSheets = reference?.sheets ?? [];
  const writes = mode === 'update' ? refSheets : targets.flatMap((w) => w.sheets);
  const light = new Map(catalog.map((p) => [p.sku, { ...p, attributes: { general_title_en: p.general_title, ...(p.attributes ?? {}) } }]));
  for (const p of products) light.set(p.sku, p);
  const bySkuLow = new Map([...light.keys()].map((sku) => [low(sku), sku]));

  // 1. Which PIM product each listing of the export is: by Beyond's own id
  //    first (Aliases); a product without one, by a Supplier SKU that is
  //    exactly ours, then by the Manufacturer Part # (Beyond keeps some
  //    listings under an older Supplier SKU: "B-104G-OLD", "P-211H-1").
  const skuOfAlias = new Map(aliases.map((a) => [String(a.alias).trim(), a.sku]));
  const withAlias = new Set(aliases.map((a) => a.sku));
  const at = new Map(); // sku → { sheet, group, row, by }
  const skuOfRow = new Map();
  const KEY = { alias: null, sku: 'Supplier SKU', part: 'Manufacturer Part #' };
  for (const pass of Object.keys(KEY)) {
    for (const sheet of refSheets) for (const group of sheet.groups) for (const row of group.rows) {
      if (skuOfRow.has(row)) continue;
      const sku = pass === 'alias' ? skuOfAlias.get(sheet.value(row, 'Overstock SKU')) : bySkuLow.get(low(sheet.value(row, KEY[pass])));
      if (!sku || at.has(sku) || !light.has(sku)) continue;
      at.set(sku, { sheet, group, row, by: pass });
      skuOfRow.set(row, sku);
    }
  }

  // 2. Where each kind of product already is on Beyond (the sheet's name).
  const tally = new Map();
  for (const [sku, where] of at) {
    const kind = beyondKind(light.get(sku));
    const counts = tally.get(kind) ?? tally.set(kind, new Map()).get(kind);
    counts.set(where.sheet.name, (counts.get(where.sheet.name) ?? 0) + 1);
  }
  const usual = (kind) => [...(tally.get(kind) ?? [])].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  // A new listing is written on the newest file that has its category's sheet.
  const targetNamed = (name) => (name ? writes.find((s) => low(s.name) === low(name)) ?? null : null);

  const report = { mode, updated: [], added: [], options: [], skipped: [], noAlias: [] };
  const skip = (product, why) => report.skipped.push({ sku: product.sku, why });
  const touched = new Map(); // sheet → Map(group → { rebuilt: Map(row → product), added: product[] })
  const fresh = new Map();   // sheet → product[] (new products)
  const involve = (sheet, group) => {
    const groups = touched.get(sheet) ?? touched.set(sheet, new Map()).get(sheet);
    return groups.get(group) ?? groups.set(group, { rebuilt: new Map(), added: [] }).get(group);
  };
  const idOf = (where) => where.sheet.value(where.group.rows[0], 'Product ID') || where.sheet.value(where.group.rows[0], 'Supplier SKU');

  for (const product of products) {
    const where = at.get(product.sku);
    if (where) {
      if (mode === 'new') { skip(product, 'already on Beyond: it goes in the Update listing file'); continue; }
      involve(where.sheet, where.group).rebuilt.set(where.row, product);
      // On Beyond, and the PIM's Aliases do not have its id there yet.
      const id = where.sheet.value(where.row, 'Overstock SKU');
      if (where.by !== 'alias' && id) report.noAlias.push({ sku: product.sku, id });
      continue;
    }
    if (withAlias.has(product.sku)) {
      // The PIM holds a Beyond id for it and the export at hand does not have that listing.
      skip(product, mode === 'new' ? 'already on Beyond (it has a Beyond id in Aliases): it goes in the Update listing file'
        : 'its Beyond id is not in this Product Export: download a fresh one from the portal');
      continue;
    }

    // Not on Beyond. Is it one more finish of a product that is?
    const kind = beyondKind(product);
    const family = product.family_number == null ? [] : [...light.values()].filter((p) => p.sku !== product.sku && p.family_number === product.family_number && at.has(p.sku));
    const peers = family.filter((p) => setSize(p) === setSize(product));
    const homes = [...new Set(peers.map((p) => at.get(p.sku).group))];
    if (homes.length === 1) {
      const home = at.get(peers[0].sku);
      const head = home.group.rows[0];
      const byColor = home.sheet.value(head, 'Variation Attribute 1') === 'Exact Color' && !home.sheet.value(head, 'Variation Attribute 2');
      const names = home.group.rows.map((r) => low(home.sheet.value(r, slotName('Exact Color', 1))));
      const label = low(product.finish);
      const queued = (touched.get(home.sheet)?.get(home.group)?.added ?? []).some((p) => low(p.finish) === label);
      if (byColor && label && !names.includes(label) && !queued) {
        // An option of a listing that exists is a change to that listing.
        if (mode === 'new') skip(product, `it is one more option of ${idOf(home)}, which is on Beyond: it goes in the Update listing file`);
        else involve(home.sheet, home.group).added.push(product);
        continue;
      }
    }
    if (mode === 'update') { skip(product, 'not on Beyond yet: it goes in the New listing file'); continue; }

    const wanted = [...new Set([family.length ? at.get(family[0].sku).sheet.name : null, usual(kind), ...(BEYOND_SHEET_FOR[kind] ?? [])].filter(Boolean))];
    const sheet = wanted.map(targetNamed).find(Boolean) ?? null;
    if (!sheet) {
      skip(product, wanted.length
        ? `no New listing file in Templates has the "${wanted[0]}" sheet: download that category's First Cost file from the portal`
        : 'no Beyond category is known for this kind of product');
      continue;
    }
    (fresh.get(sheet) ?? fresh.set(sheet, []).get(sheet)).push(product);
  }

  // 3. The rows.
  const out = new Map(); // sheet → [{ from, set }]
  const fill = new Map(); // sheet name → { rows, counts: Map(header → rows that hold it) }
  const describe = (sheet, product, action, cells, type, isNew, parent = null) => {
    const entry = { sku: product.sku, sheet: sheet.name, action, changed: cells.set.size, notes: cells.notes };
    // An option holds what its product holds, wherever it says nothing of its own.
    const final = (col) => {
      const own = cells.final(col);
      return own == null || own === '' ? (type !== 'Product' && parent ? parent.final(col) : own) : own;
    };
    if (isNew) entry.missing = missingRequired(sheet, type, final);
    // How full the required columns end up, for the readiness report. A column
    // an option takes from its product counts as held.
    const f = fill.get(sheet.name) ?? fill.set(sheet.name, { rows: 0, counts: new Map() }).get(sheet.name);
    f.rows += 1;
    for (const c of sheet.columns) {
      if (!c.required) continue;
      const held = (type !== 'Product' && !/variation/i.test(c.level)) || String(final(c.col) ?? '') !== '';
      f.counts.set(c.header, (f.counts.get(c.header) ?? 0) + (held ? 1 : 0));
    }
    return entry;
  };
  const valuesOf = (product, sheet, grouped) => beyondValues(product, mediaBySku.get(product.sku) ?? [], { sheet, grouped });
  // A Product ID is one product's: never one a listing already has.
  const taken = new Set(refSheets.flatMap((s) => s.rows.map((r) => low(s.value(r, 'Product ID')))));

  for (const sheet of writes) {
    const rows = [];
    const styles = sheet.styles;
    for (const group of touched.has(sheet) ? sheet.groups : []) {
      const plan = touched.get(sheet).get(group);
      if (!plan) continue;
      const head = group.rows[0];
      const grouped = group.rows.length + plan.added.length > 1;
      // What makes the options: never renamed, never regrouped.
      const keep = new Set(['Variation Attribute 1', 'Variation Attribute 2', 'Variation Attribute 3']);
      for (const k of [1, 2, 3]) { const name = sheet.value(head, `Variation Attribute ${k}`); if (name) keep.add(slotName(name, 1)); }
      let parent = { final: (col) => String(head.cells[col]?.v ?? '').trim(), picks: {} };
      for (const row of group.rows) {
        const product = plan.rebuilt.get(row);
        if (!product) { rows.push({ from: row, set: new Map() }); continue; }
        const type = row === head ? 'Product' : 'Add Variation';
        const cells = cellsFor({ sheet, styles, row, type, values: valuesOf(product, sheet, grouped), parent: row === head ? null : parent, keep, withPrices });
        if (row === head) parent = { final: cells.final, picks: cells.picks };
        rows.push({ from: row, set: cells.set });
        report.updated.push(describe(sheet, product, 'updated', cells, type, false, row === head ? null : parent));
      }
      for (const product of plan.added) {
        const values = valuesOf(product, sheet, true);
        const cells = cellsFor({ sheet, styles, row: null, type: 'Add Variation', values, parent, extra: { Type: 'Add Variation', [slotName('Exact Color', 1)]: values.label } });
        rows.push({ from: null, set: cells.set });
        report.options.push({ ...describe(sheet, product, 'new option', cells, 'Add Variation', true, parent), of: sheet.value(head, 'Product ID') || sheet.value(head, 'Supplier SKU') });
      }
    }

    // New products: the ones of one PIM family in different finishes are one product.
    const pending = [...(fresh.get(sheet) ?? [])].sort((a, b) => a.sku.localeCompare(b.sku));
    const sets = new Map();
    for (const p of pending) {
      const key = p.family_number == null ? `own:${p.sku}` : `${p.family_number}:${setSize(p)}`;
      (sets.get(key) ?? sets.set(key, []).get(key)).push(p);
    }
    for (const members of sets.values()) {
      const finishes = members.map((p) => low(p.finish));
      const together = members.length > 1 && finishes.every(Boolean) && new Set(finishes).size === members.length;
      for (const set of together ? [members] : members.map((p) => [p])) {
        let id = set.length > 1 ? commonRoot(set.map((p) => p.sku)) : set[0].sku;
        if (taken.has(low(id))) id = set[0].sku;
        taken.add(low(id));
        let parent = null;
        set.forEach((product, i) => {
          const values = valuesOf(product, sheet, set.length > 1);
          const type = i === 0 ? 'Product' : 'Add Variation';
          const extra = { Type: type, [slotName('Exact Color', 1)]: values.label, ...(i === 0 ? { 'Product ID': id, 'Variation Attribute 1': 'Exact Color' } : {}) };
          const cells = cellsFor({ sheet, styles, row: null, type, values, parent, extra });
          const entry = describe(sheet, product, i === 0 ? 'new product' : 'new option', cells, type, true, parent);
          if (i === 0) parent = { final: cells.final, picks: cells.picks };
          rows.push({ from: null, set: cells.set });
          if (i === 0) report.added.push({ ...entry, options: set.length });
          else report.options.push({ ...entry, of: id });
        });
      }
    }
    out.set(sheet, rows);
  }
  report.fill = [...fill].map(([file, f]) => ({ file, rows: f.rows, columns: [...f.counts].map(([label, filled]) => ({ label, filled })) }));
  return { out, report };
}

const list = (items, max = 8) => `${items.slice(0, max).join(', ')}${items.length > max ? ` and ${items.length - max} more` : ''}`;

/** The export in a few sentences, for the person who pressed the button. */
export function describeBeyondExport(report) {
  const parts = [];
  if (report.updated.length) parts.push(`${report.updated.length} updated`);
  if (report.added.length) parts.push(`${report.added.length} new product${report.added.length === 1 ? '' : 's'} (${list(report.added.map((e) => e.sku))})`);
  const byHome = new Map();
  for (const e of report.options) (byHome.get(e.of) ?? byHome.set(e.of, []).get(e.of)).push(e.sku);
  for (const [home, skus] of byHome) parts.push(`${list(skus)} as ${skus.length === 1 ? 'a new option' : 'new options'} of ${home}`);
  let text = parts.length ? `${parts.join(' · ')}.` : 'Nothing was written.';
  if (report.skipped.length) {
    const byWhy = new Map();
    for (const e of report.skipped) (byWhy.get(e.why) ?? byWhy.set(e.why, []).get(e.why)).push(e.sku);
    text += ` Left out — ${[...byWhy].map(([why, skus]) => `${list(skus, 6)}: ${why}`).join('; ')}.`;
  }
  if (report.noAlias.length) text += ` Found by their SKU, their Beyond id is not in Aliases yet: ${list(report.noAlias.map((e) => `${e.sku} (${e.id})`), 6)}.`;

  const fresh = [...report.added, ...report.options].filter((e) => e.missing?.length);
  if (fresh.length) {
    const byGap = new Map();
    for (const e of fresh) { const key = e.missing.join(', '); (byGap.get(key) ?? byGap.set(key, []).get(key)).push(e.sku); }
    text += ` Required and still empty — ${[...byGap].slice(0, 4).map(([gap, skus]) => `${list(skus, 5)}: ${gap}`).join('; ')}.`;
  }
  const noted = [...report.updated, ...report.added, ...report.options].filter((e) => e.notes.length);
  if (noted.length) {
    const byNote = new Map();
    for (const e of noted) for (const n of e.notes) (byNote.get(n) ?? byNote.set(n, []).get(n)).push(e.sku);
    text += ` To look at — ${[...byNote].slice(0, 6).map(([note, skus]) => `${list(skus, 4)}: ${note}`).join('; ')}${byNote.size > 6 ? `; and ${byNote.size - 6} more notes` : ''}.`;
  }
  return text;
}
