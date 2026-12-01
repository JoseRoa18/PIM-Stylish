// Bed Bath & Beyond / Overstock — the listing file (user, 2026-12-01).
//
// ONE file for both sites and for every category: Beyond's own "Product
// Export" (every listing as it stands there), kept in Templates. An export of
// any selection fills it:
//   a product already on Beyond   its row is rewritten from the PIM;
//   a product that is not         it is added as a new listing.
// Only the products involved go out — a Beyond product always whole, in the
// file's own order — so nothing else of the catalog is sent again. What each
// product becomes is lib/beyondPlan.js, what is written lib/beyondRules.js,
// the workbook itself lib/beyondFile.js.

import { supabase } from '@/lib/supabase';
import { logActivity } from '@/features/activity/api/activityLog';
import { loadJSZip, recalcOnOpen } from './templateFiller';
import { readBeyondWorkbook, writeBeyondSheet, dropListingComments, dropListingCommentShapes } from '../lib/beyondFile';
import { planBeyondExport, describeBeyondExport } from '../lib/beyondPlan';

/** The marketplace name the Aliases tab keeps Beyond's ids (Overstock SKU) under. */
export const BEYOND_ALIAS_MARKETPLACE = 'BB&B / Overstock';

/** Beyond's product file among a marketplace's templates: the general one (no category), the newest first. */
export function beyondTemplate(templates) {
  return [...(templates ?? [])]
    .filter((t) => /\.xlsx$/i.test(t.file_name ?? '') && !(t.categories ?? []).length)
    .sort((a, b) => String(b.uploaded_at ?? '').localeCompare(String(a.uploaded_at ?? '')))[0] ?? null;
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

/** The whole catalog, light, and Beyond's ids: what tells which row of the file is which product. */
async function loadCatalog() {
  const [catalog, aliases] = await Promise.all([
    allRows(() => supabase.from('products')
      .select('sku, brand, category, product_type, model_name, family_number, finish, general_title:attributes->>general_title_en')
      .order('sku')),
    allRows(() => supabase.from('product_aliases').select('sku, alias').eq('marketplace', BEYOND_ALIAS_MARKETPLACE).order('sku')),
  ]);
  return { catalog, aliases };
}

/**
 * Fills an opened workbook. Apart from the zip, everything is given: tests
 * run it on the real file with no network.
 *
 * @param {object} zip  JSZip of Beyond's file; its sheets are rewritten in place
 * @param {{ products: object[], mediaBySku: Map, catalog: object[], aliases: object[], withPrices?: boolean, task?: object }} o
 */
export async function fillBeyondWorkbook(zip, { products, mediaBySku, catalog, aliases, withPrices = false, task = null }) {
  const names = Object.keys(zip.files).filter((n) => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|styles\.xml|sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/.test(n));
  const parts = {};
  let read = 0;
  await Promise.all(names.map(async (n) => { parts[n] = await zip.file(n).async('string'); read += 1; task?.count(read, names.length, 'Reading the file…'); }));

  if (task) await task.step('Finding each product in the file…');
  const workbook = readBeyondWorkbook((p) => parts[p] ?? null);
  const { out, report } = planBeyondExport(workbook, { products, mediaBySku, catalog, aliases, withPrices });

  if (task) await task.step('Writing the rows…');
  for (const sheet of workbook.sheets) {
    zip.file(sheet.path, writeBeyondSheet(sheet, workbook.styles, out.get(sheet) ?? []));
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
  return { report, workbook };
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

/**
 * Fills Beyond's product file for `productList` and downloads it.
 *
 * @param {{ storage_path: string, file_name: string, uploaded_at?: string }} template  Beyond's product export, from Templates
 * @param {Array<{ product: object, media: object[] }>} productList
 * @param {{ task?: object, withPrices?: boolean }} [options]  `task`: a taskProgress reporter;
 *   `withPrices`: also rewrite cost, MAP and MSRP of the listings that exist (a new one always takes them)
 * @returns {{ count: number, files: number, message: string, report: object, reports: object[] }}
 */
export async function generateBeyondExport(template, productList, { task = null, withPrices = false } = {}) {
  if (!productList?.length) throw new Error('No products selected.');
  if (!template?.storage_path) throw new Error('Beyond\'s product file is not in Templates: upload the Product Export downloaded from the portal under BB&B / Overstock US, with no category.');

  task?.step('Downloading Beyond\'s file…');
  const [{ data: blob, error }, context, JSZip] = await Promise.all([
    supabase.storage.from('templates').download(template.storage_path),
    loadCatalog(),
    loadJSZip(),
  ]);
  if (error) throw new Error(`Could not download Beyond's file: ${error.message}`);
  task?.progress(0.2, 'Opening the file…');
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());

  const mediaBySku = new Map(productList.map((p) => [p.product.sku, p.media ?? []]));
  const { report } = await fillBeyondWorkbook(zip, {
    products: productList.map((p) => p.product), mediaBySku, ...context, withPrices, task: task?.part(0.2, 0.55),
  });
  const written = [...report.updated, ...report.added, ...report.options].map((e) => e.sku);
  if (!written.length) throw new Error(`Nothing to write. ${describeBeyondExport(report)}`);

  const writing = task?.part(0.55, 1);
  writing?.progress(0, 'Writing the file…');
  const output = await zip.generateAsync({
    type: 'blob',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    compression: 'DEFLATE',
  }, writing ? (meta) => writing.progress(meta.percent / 100) : undefined);
  const what = written.length === 1 ? written[0] : `${written.length}_products`;
  save(output, `BBB_Overstock_${what.replace(/[^\w-]+/g, '_')}_${new Date().toISOString().slice(0, 10)}.xlsx`);

  const fresh = report.added.length + report.options.length;
  logActivity({
    action: 'export',
    entityType: 'product',
    entityId: written.length === 1 ? written[0] : `${written.length} products`,
    target: 'bbb',
    summary: `Downloaded the BB&B / Overstock listing file for ${written.length === 1 ? written[0] : `${written.length} products`} (${report.updated.length} updated, ${fresh} new)`,
    // `listing` + `skus`: the shape the EOS ScoreCard counts (lib/listingExportLog.js).
    metadata: {
      listing: true, purpose: fresh ? 'new_listing' : 'update', count: written.length, skus: written,
      updated: report.updated.map((e) => e.sku), added: report.added.map((e) => e.sku),
      options: report.options.map((e) => `${e.sku} → ${e.of}`), skipped: report.skipped.map((e) => e.sku),
      file: template.file_name, with_prices: withPrices,
    },
  });
  return { count: written.length, files: 1, message: describeBeyondExport(report), report, reports: report.fill };
}
