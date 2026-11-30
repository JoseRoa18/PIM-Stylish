// The Coverage Excel (Listing Health → Coverage → Export): which products are
// listed on each marketplace, in the PIM Excel's look. The sheets are built
// here from the coverage rows (lib/coverage.js); api/coverageExcel.js reads the
// data and downloads the file.
//
//   Summary     each marketplace's counts
//   Coverage    the matrix: a row per product, a column per marketplace
//   Not listed  a row per product and marketplace it is missing on
//   Listed      a row per product and marketplace it is on, with its id and page
//   Notes       what each status and column means
//
// Nothing in the file says when or how a store or a link was read.

import { COVERAGE_COLUMNS, COVERAGE_MARKETS, COVERAGE_STATUSES, STATUS_LABEL, summarizeCoverage } from './coverage';

const FILL = { listed: 'E6F4EA', not_listed: 'FDE7E9', off: 'ECEFF1', not_sold: 'F5F5F5', unknown: 'FFF4D6' };
const STATUS_KEY = new Map(COVERAGE_STATUSES.map((s) => [s.label, s.key]));
const MARKET_LABEL = Object.fromEntries(COVERAGE_MARKETS.map((m) => [m.key, m.label]));
const BAND = { product: '1F3864', ca: 'B71C1C', us: '01579B', totals: '455A64', where: '1E5631' };
const KNOWN_BY = { store: 'The store itself', id: 'Its id in the PIM', link: 'Its page link in the PIM', price: 'Its price there in the PIM' };

export const coverageFileName = (date) => `Stylish_PIM_Marketplace_Coverage_${date}.xlsx`;

// A marketplace known by its prices (Costco): the PIM keeps no page link for it.
const byPrice = (c) => Boolean(c.prices?.length);
const howKnown = (c) => (c.connected
  ? (c.pageCounts ? 'The store itself (the PIM is connected to it), or a working link to the product\'s page there' : 'The store itself (the PIM is connected to it)')
  : byPrice(c)
    ? 'Its price there in the PIM (Pricing), or its id (Aliases)'
    : 'Its id in the PIM (Aliases) or a working page link (Where to Buy)');

/**
 * @param rows     the coverage rows to write (buildCoverage, obsolete ones in or out as on the page)
 * @param labels   { category: (key) → label }
 * @param date     'YYYY-MM-DD', the day of the export
 * @param leftOut  how many obsolete products were left out
 */
export function coverageSheets({ rows, labels, date, leftOut = 0 }) {
  const columns = COVERAGE_COLUMNS;
  const summary = summarizeCoverage(rows, columns);
  const PRODUCT = { title: 'Product', color: BAND.product, headers: ['SKU', 'Model Name', 'Brand', 'Category', 'UPC', 'Obsolete'] };
  const productCells = (r) => [r.sku, r.model_name ?? '', r.brand ?? '', r.category ? labels.category(r.category) : '', r.upc ?? '', r.obsolete ? 'Yes' : ''];

  // ---- the matrix ----
  const marketSections = COVERAGE_MARKETS.map((m) => ({ title: m.label, color: BAND[m.key], headers: columns.filter((c) => c.market === m.key).map((c) => c.label) }));
  const matrixSections = [PRODUCT, ...marketSections, { title: 'Totals', color: BAND.totals, headers: ['Listed On', 'Not Listed On'] }];
  const ordered = COVERAGE_MARKETS.flatMap((m) => columns.filter((c) => c.market === m.key));
  const first = PRODUCT.headers.length;
  const matrixRows = rows.map((r) => [
    ...productCells(r),
    ...ordered.map((c) => STATUS_LABEL[r.cells[c.key]?.status] ?? ''),
    r.listed,
    r.expected - r.listed,
  ]);
  const matrix = {
    name: 'Coverage',
    sections: matrixSections,
    rows: matrixRows,
    widths: [14, 30, 10, 20, 15, 10, ...ordered.map(() => 13), 9, 10],
    cellColor: (values, c) => {
      if (c < first || c >= first + ordered.length) return null;
      const fill = FILL[STATUS_KEY.get(values[c])];
      return fill ? { fill, bold: values[c] === STATUS_LABEL.not_listed } : null;
    },
  };

  // ---- one row per product and marketplace ----
  const pairs = (status) => ordered.flatMap((c) => rows
    .filter((r) => r.cells[c.key]?.status === status)
    .map((r) => ({ r, c, cell: r.cells[c.key] })));
  const missingSections = [PRODUCT, { title: 'Where it is not listed', color: BAND.where, headers: ['Marketplace', 'Country', 'Marketplace ID', 'Note', 'Page'] }];
  const missingRows = pairs('not_listed').map(({ r, c, cell }) => [...productCells(r), c.label, MARKET_LABEL[c.market], cell.idText ?? '', cell.note ?? '', cell.url ?? '']);
  const missing = {
    name: 'Not listed',
    sections: missingSections,
    rows: missingRows,
    formats: missingSections.flatMap((s) => s.headers).map((h) => (h === 'Page' ? 'link' : null)),
    widths: [14, 30, 10, 20, 15, 10, 28, 10, 26, 44, 46],
  };
  const listedSections = [PRODUCT, { title: 'Where it is listed', color: BAND.where, headers: ['Marketplace', 'Country', 'Known By', 'Marketplace ID', 'Note', 'Page'] }];
  const listedRows = pairs('listed').map(({ r, c, cell }) => [...productCells(r), c.label, MARKET_LABEL[c.market], KNOWN_BY[cell.by] ?? '', cell.idText ?? '', cell.note ?? '', cell.url ?? '']);
  const listed = {
    name: 'Listed',
    sections: listedSections,
    rows: listedRows,
    formats: listedSections.flatMap((s) => s.headers).map((h) => (h === 'Page' ? 'link' : null)),
    widths: [14, 30, 10, 20, 15, 10, 28, 10, 24, 30, 36, 46],
  };

  // ---- summary ----
  const sum = (key) => summary.reduce((n, s) => n + s[key], 0);
  const anyUnknown = sum('unknown') > 0;
  const summarySheet = {
    name: 'Summary',
    title: 'Marketplace coverage',
    subtitle: `Which products are listed on each marketplace · ${rows.length} products${leftOut ? ` · ${leftOut} obsolete left out` : ''} · exported ${date}`,
    widths: [34, 10, 11, 11, 13, 10, ...(anyUnknown ? [13] : []), 12, 56],
    blocks: [
      {
        title: 'By marketplace',
        note: 'Share listed = listed ÷ (listed + not listed). Switched off and Not sold are not expected there.',
        headers: ['Marketplace', 'Country', 'Listed', 'Not listed', 'Switched off', 'Not sold', ...(anyUnknown ? ['Not read yet'] : []), 'Share listed', 'How the PIM knows'],
        formats: ['topic', 'center', 'count', 'count', 'count', 'count', ...(anyUnknown ? ['count'] : []), 'percent', 'wrap'],
        rows: summary.map((s) => [
          s.label, MARKET_LABEL[s.market], s.listed, s.not_listed, s.off, s.not_sold, ...(anyUnknown ? [s.unknown] : []),
          s.expected ? Math.round((s.listed / s.expected) * 10000) / 10000 : '',
          howKnown(s),
        ]),
        total: ['All marketplaces', '', sum('listed'), sum('not_listed'), sum('off'), sum('not_sold'), ...(anyUnknown ? [sum('unknown')] : []), '', ''],
      },
    ],
  };

  // ---- notes ----
  const notes = {
    name: 'Notes',
    title: 'How to read this file',
    subtitle: 'Listing Health → Coverage → Export',
    widths: [30, 118],
    blocks: [
      {
        title: 'The sheets',
        headers: ['Sheet', 'What it holds'],
        formats: ['topic', 'wrap'],
        rows: [
          ['Summary', 'Each marketplace\'s counts.'],
          ['Coverage', 'One row per product and one column per marketplace: its status there.'],
          ...(missingRows.length ? [['Not listed', 'One row per product and marketplace it is not listed on — the list to work from.']] : []),
          ...(listedRows.length ? [['Listed', 'One row per product and marketplace it is listed on, with its id there and its page where the PIM has them.']] : []),
        ],
      },
      {
        title: 'What each status means',
        headers: ['Status', 'Meaning'],
        formats: ['topic', 'wrap'],
        rows: [
          ['Listed', 'The product is on that marketplace.'],
          ['Not listed', 'The product is not on that marketplace yet.'],
          ['Switched off', 'The product is switched off for that marketplace on its Marketplaces tab (Excluded marketplaces), and it is not listed there. Nothing is sent to that marketplace for it.'],
          ['Not sold', 'That store does not sell the product\'s brand: Azuni is never on the Stylish stores, Stylish never on the Azuni store.'],
          ...(anyUnknown ? [['Not read yet', 'The PIM has not read that store yet, so it does not say.']] : []),
        ],
      },
      {
        title: 'How the PIM knows a product is listed',
        headers: ['Marketplaces', 'What counts'],
        formats: ['topic', 'wrap'],
        rows: [
          [columns.filter((c) => c.connected).map((c) => c.label).join(', '), 'The PIM is connected to these: the store\'s own list says whether the product is there.'],
          ...(columns.some((c) => c.pageCounts) ? [[columns.filter((c) => c.pageCounts).map((c) => c.label).join(', '), 'On these a link to the product\'s own page that works (its Where to Buy tab) also counts: the PIM\'s listing id is the id of one supplier account, and the store also sells what the other account lists. Such a product is Listed with the note that the PIM has no listing id for it there.']] : []),
          [columns.filter((c) => !c.connected && !byPrice(c)).map((c) => c.label).join(', '), 'The PIM is not connected to these. A product counts as listed when the PIM has its id there (the product\'s Aliases tab) or a link to its page there that works (its Where to Buy tab). A product whose only sign is a broken link counts as not listed.'],
          ...columns.filter(byPrice).map((c) => [c.label, 'The PIM is not connected to it and keeps no page link for it. A product counts as listed when the PIM has a price for it there (the product\'s Pricing tab) or its id there (its Aliases tab). It has no switch: no product is ever "Switched off" there.']),
        ],
      },
      {
        title: 'The columns',
        headers: ['Column', 'What it holds'],
        formats: ['topic', 'wrap'],
        rows: [
          ['Marketplace ID', 'The product\'s own code on that marketplace, where the PIM has one: its listing id, item or article number, or seller SKU.'],
          ['Known By', 'What says the product is listed: the store itself, its id in the PIM, its page link in the PIM, or its price there in the PIM.'],
          ['Note', 'What to look at: hidden on the store, offer inactive, not published, a broken page link, a link that opens another product, or a product listed although it is switched off in the PIM.'],
          ['Page', 'The product\'s page on that marketplace, where the PIM keeps its link.'],
          ['Listed On / Not Listed On', 'On how many marketplaces the product is listed, and on how many it is still missing.'],
        ],
      },
      {
        title: 'Not in this file',
        headers: ['What', 'Why'],
        formats: ['topic', 'wrap'],
        rows: [
          ['Archived products', 'They are left out.'],
          ['Lowe\'s Canada and the dealers', 'The PIM holds nothing about a listing there: Lowes.ca no longer exists, and the dealers are stores of the Where to Buy pages, not marketplaces the company lists on.'],
        ],
      },
    ],
  };

  return [summarySheet, matrix, ...(missingRows.length ? [missing] : []), ...(listedRows.length ? [listed] : []), notes];
}
