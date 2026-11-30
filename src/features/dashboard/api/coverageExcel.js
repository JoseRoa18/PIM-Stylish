// Listing Health → Coverage → Export: the coverage as an Excel, loaded on
// click. It is the catalog as the page counts it (archived products out,
// obsolete ones in or out as the page's switch says), whatever the search and
// the marketplace / status filters show. It is built from the Listing Health
// run the page already holds — the stores are not read again — plus the ids
// and page links. Only reads; the sheets are in lib/coverageExcel.js.

import { logActivity } from '@/features/activity/api/activityLog';
import { buildSectionedWorkbook } from '@/features/import/lib/sectionedXlsx';
import { CATEGORY_OPTIONS } from '@/features/products/lib/categories';
import { loadCoverageEvidenceForExport } from './coverage';
import { buildCoverage, coverageScope, summarizeCoverage } from '../lib/coverage';
import { coverageSheets, coverageFileName } from '../lib/coverageExcel';

const CATEGORY = new Map(CATEGORY_OPTIONS.map((c) => [c.value, c.label]));

function downloadBlob(blob, fileName) {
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
 * Build and download the Coverage Excel; returns { products, notListed, fileName }.
 * `products` / `byMarketplace`: the page's Listing Health run (useListingHealth).
 * `obsolete`: include the obsolete products (the page's switch).
 * `task` (optional taskProgress reporter): the reads 40%, the sheets 15%,
 * writing the workbook the rest.
 */
export async function downloadCoverageExcel({ products, byMarketplace, obsolete = false, task = null } = {}) {
  if (!products?.length) throw new Error('The catalog is not loaded yet.');
  task?.progress(0, 'Reading the marketplace ids and page links…');
  const evidence = await loadCoverageEvidenceForExport();
  task?.progress(0.4);
  if (task) await task.step('Building the sheets…');
  const { rows: all } = buildCoverage({ products, byMarketplace, evidence });
  const rows = coverageScope(all, { obsolete });
  if (!rows.length) throw new Error('No products to export.');
  const date = new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, the person's own day
  const sheets = coverageSheets({ rows, labels: { category: (key) => CATEGORY.get(key) ?? key }, date, leftOut: all.length - rows.length });
  task?.progress(0.55);
  const blob = await buildSectionedWorkbook(sheets, { task: task?.part(0.55, 1) });
  const fileName = coverageFileName(date);
  downloadBlob(blob, fileName);
  const summary = summarizeCoverage(rows);
  const result = { products: rows.length, notListed: summary.reduce((n, s) => n + s.not_listed, 0), fileName };
  logActivity({
    action: 'export',
    entityType: 'channel',
    entityId: 'coverage',
    target: 'pim',
    summary: `Marketplace coverage Excel: ${result.products} products, ${result.notListed} listings missing across ${summary.length} marketplaces`,
    metadata: { products: result.products, not_listed: Object.fromEntries(summary.map((s) => [s.key, s.not_listed])) },
  });
  return result;
}
