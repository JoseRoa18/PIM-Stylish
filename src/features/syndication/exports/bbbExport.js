// Bed Bath & Beyond / Overstock — the listing files (user, 2026-12-01).
//
// Beyond is one portal for both sites and works with two files, each with ONE
// job ("ese archivo era solo para actualizar"):
//   Update listing   its "Product Export" — every listing as it stands there.
//                    A selected product that is on Beyond has its row
//                    rewritten from the PIM; only the listings involved go
//                    out, a Beyond product always whole and in its order.
//   New listing      its "First Cost" files — empty sheets, a file per group
//                    of categories. A selected product that is not on Beyond
//                    is written on its category's sheet. The Product Export
//                    is read too: it says who is on Beyond already and where
//                    each kind of product lives.
// Both are kept in Templates (BB&B / Overstock US) under their purpose. What
// each product becomes is lib/beyondPlan.js, what is written lib/beyondRules.js,
// the workbook itself lib/beyondFile.js.

import { supabase } from '@/lib/supabase';
import { logActivity } from '@/features/activity/api/activityLog';
import { loadJSZip, recalcOnOpen } from './templateFiller';
import { readBeyondWorkbook, writeBeyondSheet, dropListingComments, dropListingCommentShapes } from '../lib/beyondFile';
import { planBeyondExport, describeBeyondExport } from '../lib/beyondPlan';

/** The marketplace name the Aliases tab keeps Beyond's ids (Overstock SKU) under. */
export const BEYOND_ALIAS_MARKETPLACE = 'BB&B / Overstock';

const purposeOf = (t) => t?.purpose ?? 'new_listing';
const newestFirst = (list) => [...list].sort((a, b) => String(b.uploaded_at ?? '').localeCompare(String(a.uploaded_at ?? '')));

/**
 * Beyond's files among a marketplace's templates: the Product Export (the
 * newest "Update listing" workbook) and the First Cost workbooks ("New
 * listing"), the newest first.
 */
export function beyondTemplates(templates) {
  const books = (templates ?? []).filter((t) => /\.xlsx$/i.test(t.file_name ?? ''));
  return {
    productExport: newestFirst(books.filter((t) => purposeOf(t) === 'update'))[0] ?? null,
    firstCost: newestFirst(books.filter((t) => purposeOf(t) === 'new_listing')),
  };
}

// Every row of a read: the API returns at most 1,000 a request.
async function allRows(build) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999);
    if (error) throw error;
    out.push(...(data ?? []));
    if ((data ?? []).length < 1000) return out;
  }
}

/** The whole catalog, light, and Beyond's ids: what tells which listing is which product. */
async function loadCatalog() {
  const [catalog, aliases] = await Promise.all([
    allRows(() => supabase.from('products')
      .select('sku, brand, category, product_type, model_name, family_number, finish, general_title:attributes->>general_title_en')
      .order('sku')),
    allRows(() => supabase.from('product_aliases').select('sku, alias').eq('marketplace', BEYOND_ALIAS_MARKETPLACE).order('sku')),
  ]);
  return { catalog, aliases };
}

/** An opened workbook, read: `{ zip, workbook }`. */
export async function openBeyondWorkbook(zip) {
  const names = Object.keys(zip.files).filter((n) => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|styles\.xml|sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/.test(n));
  const parts = {};
  await Promise.all(names.map(async (n) => { parts[n] = await zip.file(n).async('string'); }));
  return { zip, workbook: readBeyondWorkbook((p) => parts[p] ?? null) };
}

/** Writes a plan's rows into an opened workbook: every category sheet takes its rows and no other listing. */
export async function writeBeyondWorkbook({ zip, workbook }, out) {
  for (const sheet of workbook.sheets) {
    const rows = out.get(sheet) ?? [];
    // A sheet with no listing before and none now is left as the file has it.
    if (!rows.length && !sheet.rows.length) continue;
    zip.file(sheet.path, writeBeyondSheet(sheet, rows));
    if (!sheet.rows.length) continue;
    // Beyond's notes on the old rows would sit on other listings now.
    const rels = zip.file(sheet.path.replace(/worksheets\/(sheet\d+\.xml)$/, 'worksheets/_rels/$1.rels'));
    if (!rels) continue;
    for (const m of (await rels.async('string')).matchAll(/Target="\.\.\/([^"]+)"/g)) {
      const file = zip.file(`xl/${m[1]}`);
      if (!file) continue;
      if (/comments\d*\.xml$/.test(m[1])) zip.file(`xl/${m[1]}`, dropListingComments(await file.async('string'), sheet.headerRow));
      else if (/vmlDrawing\d*\.vml$/.test(m[1])) zip.file(`xl/${m[1]}`, dropListingCommentShapes(await file.async('string'), sheet.headerRow));
    }
  }
  // The description's counter is a formula: Excel works it out again on opening.
  await recalcOnOpen(zip);
}

/**
 * The export itself, on opened workbooks. Apart from the zips, everything is
 * given: tests run it on the real files with no network.
 *
 * @param {object} o
 * @param {'update'|'new'} o.mode
 * @param {object|null} o.reference  JSZip of the Product Export (written in `update`, only read in `new`)
 * @param {Array<{ name: string, zip: object }>} [o.targets]  `new`: the First Cost files, the newest first
 * @returns {{ report: object, files: Array<{ name: string, zip: object }> }}  the files that took rows
 */
export async function fillBeyond({ mode, reference = null, targets = [], products, mediaBySku, catalog, aliases, withPrices = false }) {
  const ref = reference ? await openBeyondWorkbook(reference) : null;
  const opened = mode === 'new' ? await Promise.all(targets.map(async (t) => ({ ...t, ...(await openBeyondWorkbook(t.zip)) }))) : [];
  const { out, report } = planBeyondExport({
    mode, reference: ref?.workbook ?? null, targets: opened.map((t) => t.workbook), products, mediaBySku, catalog, aliases, withPrices,
  });
  const files = [];
  if (mode === 'update') {
    await writeBeyondWorkbook(ref, out);
    files.push({ name: null, zip: ref.zip });
  } else {
    for (const t of opened) {
      if (!t.workbook.sheets.some((s) => (out.get(s) ?? []).length)) continue;
      await writeBeyondWorkbook(t, out);
      files.push({ name: t.name, zip: t.zip });
    }
  }
  return { report, files };
}

function save(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * Fills Beyond's file for `productList` and downloads it.
 *
 * @param {object[]} templates  every BB&B / Overstock US template (both purposes: a new listing also reads the Product Export)
 * @param {Array<{ product: object, media: object[] }>} productList
 * @param {{ purpose?: 'new_listing'|'update', task?: object, withPrices?: boolean }} [options]
 *   `purpose`: which file — asked of the person when Templates has both; `task`: a taskProgress reporter;
 *   `withPrices`: an update also rewrites cost, MAP and MSRP (a new listing always takes them)
 * @returns {{ count: number, files: number, message: string, report: object, reports: object[] }}
 */
export async function generateBeyondExport(templates, productList, { purpose = null, task = null, withPrices = false } = {}) {
  if (!productList?.length) throw new Error('No products selected.');
  const { productExport, firstCost } = beyondTemplates(templates);
  const mode = purpose === 'update' || (!purpose && productExport && !firstCost.length) ? 'update' : 'new';
  if (mode === 'update' && !productExport) {
    throw new Error("Beyond's Product Export is not in Templates: download it from the portal and upload it under BB&B / Overstock US as \"Update listing\".");
  }
  if (mode === 'new' && !firstCost.length) {
    throw new Error("No First Cost file is in Templates: download it from the portal for the categories you need and upload it under BB&B / Overstock US as \"New listing\".");
  }

  task?.step(mode === 'update' ? "Downloading Beyond's Product Export…" : "Downloading Beyond's files…");
  const wanted = mode === 'update' ? [productExport] : [...firstCost, ...(productExport ? [productExport] : [])];
  let got = 0;
  const fetching = task?.part(0, 0.2);
  const [context, JSZip, ...blobs] = await Promise.all([
    loadCatalog(),
    loadJSZip(),
    ...wanted.map(async (t) => {
      const { data, error } = await supabase.storage.from('templates').download(t.storage_path);
      if (error) throw new Error(`Could not download ${t.file_name}: ${error.message}`);
      got += 1;
      fetching?.count(got, wanted.length);
      return data;
    }),
  ]);
  if (task) await task.step('Finding each product on Beyond…');
  const zips = await Promise.all(blobs.map(async (b) => JSZip.loadAsync(await b.arrayBuffer())));
  const zipOf = (t) => zips[wanted.indexOf(t)];

  const mediaBySku = new Map(productList.map((p) => [p.product.sku, p.media ?? []]));
  const { report, files } = await fillBeyond({
    mode,
    reference: productExport && wanted.includes(productExport) ? zipOf(productExport) : null,
    targets: mode === 'new' ? firstCost.map((t) => ({ name: t.file_name, zip: zipOf(t) })) : [],
    products: productList.map((p) => p.product), mediaBySku, ...context, withPrices,
  });
  const written = [...report.updated, ...report.added, ...report.options].map((e) => e.sku);
  if (!written.length) throw new Error(describeBeyondExport(report));

  const writing = task?.part(0.45, 1);
  writing?.progress(0, 'Writing the file…');
  const blobsOut = [];
  for (const [i, f] of files.entries()) {
    const slice = writing?.part(i / files.length, (i + 1) / files.length);
    blobsOut.push(await f.zip.generateAsync({ type: 'blob', mimeType: XLSX, compression: 'DEFLATE' }, slice ? (meta) => slice.progress(meta.percent / 100) : undefined));
  }
  const day = new Date().toISOString().slice(0, 10);
  const what = (written.length === 1 ? written[0] : `${written.length}_products`).replace(/[^\w-]+/g, '_');
  const tag = mode === 'update' ? 'Update' : 'New';
  if (files.length === 1) save(blobsOut[0], `BBB_Overstock_${tag}_${what}_${day}.xlsx`);
  else {
    // Several First Cost files took products: one ZIP, each under its own name.
    const bundle = new JSZip();
    files.forEach((f, i) => bundle.file(f.name, blobsOut[i]));
    save(await bundle.generateAsync({ type: 'blob', compression: 'DEFLATE' }), `BBB_Overstock_${tag}_${what}_${day}.zip`);
  }

  const fresh = report.added.length + report.options.length;
  logActivity({
    action: 'export',
    entityType: 'product',
    entityId: written.length === 1 ? written[0] : `${written.length} products`,
    target: 'bbb',
    summary: `Downloaded the BB&B / Overstock ${mode === 'update' ? 'update' : 'new listing'} file for ${written.length === 1 ? written[0] : `${written.length} products`} (${report.updated.length} updated, ${fresh} new)`,
    // `listing` + `skus`: the shape the EOS ScoreCard counts (lib/listingExportLog.js).
    metadata: {
      listing: true, purpose: mode === 'update' ? 'update' : 'new_listing', count: written.length, skus: written,
      updated: report.updated.map((e) => e.sku), added: report.added.map((e) => e.sku),
      options: report.options.map((e) => `${e.sku} → ${e.of}`), skipped: report.skipped.map((e) => e.sku),
      files: mode === 'update' ? [productExport.file_name] : files.map((f) => f.name), with_prices: withPrices,
    },
  });
  return { count: written.length, files: files.length, message: describeBeyondExport(report), report, reports: report.fill };
}
