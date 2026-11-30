// Listing Health → Coverage (user, 2026-11-30: "poder ver qué listings están
// disponibles en cada uno de los marketplaces, o por ejemplo poder ver cuáles
// no están listados aún"): one status per product and marketplace.
//
//   listed      the product is on that marketplace
//   not_listed  it is not, and nothing says it should not be
//   off         switched off for that marketplace (Excluded marketplaces) and not listed there
//   not_sold    the brand rule: Azuni never on the Stylish stores, Stylish never on the Azuni one
//   unknown     a connected store the PIM has not read yet (never "not listed" by guess)
//
// How the PIM knows:
//   - a marketplace it is connected to (the five Wix stores, Wayfair, Best
//     Buy, Walmart) = what Listing Health reads from the store itself — the
//     product's row of that channel in computeListingHealth(), or the
//     channel's list of products left out as switched off (not listed);
//   - on Wayfair a working link to the product's own page says it too (user,
//     2026-11-30: A-02 read "Not listed" on Wayfair Canada with its page live —
//     "sí lo están"). The PIM's listing id there is the id of ONE supplier
//     account, and Wayfair.ca also sells what only the USA account lists: 55
//     of the 60 products without a Wayfair Canada id had a page the PIM had
//     read as live and as that product. Only the brand's supplier sells on
//     Wayfair, so the page is our listing. Not so on Walmart or Best Buy,
//     where a page can be another seller's or outlive our offer: there the
//     store's own list stays the only word;
//   - any other (Amazon, Home Depot, Rona, Lowe's, Menards, BB&B / Overstock)
//     = its id in the PIM (Aliases, the Amazon seller SKUs) or a Where to Buy
//     link to its page there that is not Broken. A product whose only sign is
//     a Broken link is not listed, and its note says so;
//   - Costco Canada (user, 2026-11-30: "Agrega las columnas de Costco…", and,
//     asked what counts there, "Tener precio de Costco"): the PIM keeps no id
//     and no page link for Costco, only the prices it sells at, so a product
//     with a Costco price counts as listed — and so would one with a Costco id
//     in Aliases. Costco is not a marketplace of the registry: it has no
//     switch, so no product is ever "switched off" there. Lowe's Canada has no
//     column: asked in the same breath, the user left it out (Lowes.ca no
//     longer exists, and the PIM holds nothing for it).
//
// Pure: the reads are in api/coverage.js. Nothing here says when or how a
// store or a link was read (standing rule).

import { MARKETPLACES, isExcluded } from '@/features/syndication/lib/marketplaces';
import { wixSiteSells } from '@/features/syndication/lib/wixSites';

export const COVERAGE_STATUSES = [
  { key: 'listed', label: 'Listed', hint: 'The product is on this marketplace.' },
  { key: 'not_listed', label: 'Not listed', hint: 'The product is not on this marketplace yet.' },
  { key: 'off', label: 'Switched off', hint: 'Switched off for this marketplace on the product\'s Marketplaces tab, and not listed there.' },
  { key: 'not_sold', label: 'Not sold', hint: 'This store does not sell the product\'s brand.' },
  { key: 'unknown', label: 'Not read yet', hint: 'The PIM has not read this store yet.' },
];
export const STATUS_LABEL = Object.fromEntries(COVERAGE_STATUSES.map((s) => [s.key, s.label]));
export const isCoverageStatus = (key) => Object.hasOwn(STATUS_LABEL, key);

// Where each marketplace's listings are known from.
//   health     its Listing Health channel (the store itself is read)
//   idField    the product column that holds its listing id
//   alias      its name in product_aliases.marketplace
//   amazon     its market in amazon_links
//   retailers  the Where to Buy stores that are this marketplace
//   idName     what its id is called
//   prices     the product columns that hold its prices there: having one is a sign of a listing
//   pageCounts a connected store where a working link to the product's page also says it is listed
const SOURCES = {
  wix_sinksdirect_ca: { health: 'wix', retailers: ['sinksdirect_ca'] },
  wix_stylish_ca: { health: 'wix_stylish_ca' },
  wix_azuni_ca: { health: 'wix_azuni_ca' },
  wayfair_ca: { health: 'wayfair', idField: 'wayfair_item_group_id', idName: 'Listing', retailers: ['wayfair_ca'], pageCounts: true },
  bestbuy: { health: 'bestbuy', alias: 'Best Buy CA', idName: 'Product id', retailers: ['bestbuy_ca'] },
  walmart_ca: { health: 'walmart_ca', alias: 'Walmart CA', idName: 'Walmart SKU', retailers: ['walmart_ca'] },
  amazon_ca: { amazon: 'ca', idName: 'Seller SKU', retailers: ['amazon_ca'] },
  homedepot_ca: { alias: 'Home Depot CA', idName: 'Item #', retailers: ['homedepot_ca'] },
  rona: { alias: 'Rona', idName: 'Article #', retailers: ['rona'] },
  wix_sinksdirect_us: { health: 'wix_sinksdirect_us', retailers: ['sinksdirect_us'] },
  wix_stylish_us: { health: 'wix_stylish_us' },
  wayfair_us: { health: 'wayfair_usa', idField: 'wayfair_usa_item_group_id', idName: 'Listing', retailers: ['wayfair_us'], pageCounts: true },
  walmart_us: { health: 'walmart_us', alias: 'Walmart US', idName: 'Walmart SKU', retailers: ['walmart_us'] },
  amazon_us: { amazon: 'us', idName: 'Seller SKU', retailers: ['amazon_us'] },
  homedepot_us: { alias: 'Home Depot US', idName: 'Item #', retailers: ['homedepot_us'] },
  lowes_us: { alias: "Lowe's US", idName: 'Item #', retailers: ['lowes_us'] },
  menards: { alias: 'Menards', idName: 'SKU', retailers: ['menards'] },
  bbb: { alias: 'BB&B / Overstock', idName: 'SKU', retailers: ['bbb_us', 'overstock_us'] },
  costco_ca: {
    alias: 'Costco',
    idName: 'Item #',
    prices: ['map_usd_costco', 'map_usd_costco_orange', 'map_usd_costco_purple', 'cost_usd_costco', 'cost_usd_costco_orange', 'cost_usd_costco_purple'],
  },
};

const RETAILER_LABEL = { bbb_us: 'Bed Bath & Beyond', overstock_us: 'Overstock' };

// A marketplace with a column here and no entry in the registry: the PIM keeps
// no switch for it (nothing is sent there), only what it knows of its listings.
const WITHOUT_A_SWITCH = [
  { key: 'costco_ca', label: 'Costco Canada', monogram: 'CO', market: 'ca' },
];

/** The columns of the view: the marketplaces registry and the ones without a switch, Canada then USA. */
export const COVERAGE_COLUMNS = [...MARKETPLACES, ...WITHOUT_A_SWITCH]
  .filter((m) => SOURCES[m.key])
  .map((m) => {
    const src = SOURCES[m.key];
    return {
      key: m.key,
      label: m.label,
      monogram: m.monogram,
      market: m.market,
      wixSite: m.wixSite ?? null,
      connected: Boolean(src.health),
      ...src,
      retailers: src.retailers ?? [],
    };
  })
  .sort((a, b) => (a.market === b.market ? 0 : a.market === 'ca' ? -1 : 1));

export const COVERAGE_MARKETS = [
  { key: 'ca', label: 'Canada' },
  { key: 'us', label: 'USA' },
];
export const coverageColumn = (key) => COVERAGE_COLUMNS.find((c) => c.key === key) ?? null;

/** What the evidence reads need: alias names, and the stores whose link is a sign of a listing. */
export const COVERAGE_ALIAS_NAMES = [...new Set(COVERAGE_COLUMNS.map((c) => c.alias).filter(Boolean))];
export const COVERAGE_LINK_RETAILERS = [...new Set(COVERAGE_COLUMNS.filter((c) => !c.connected || c.pageCounts).flatMap((c) => c.retailers))];
export const COVERAGE_PAGE_RETAILERS = [...new Set(COVERAGE_COLUMNS.flatMap((c) => c.retailers))];

const key2 = (a, b) => `${a}\u0000${b}`;
const sameUrl = (a, b) => String(a ?? '').trim() === String(b ?? '').trim();

// A connected store: Listing Health's own row of the product on that channel.
function fromStore(col, raw, healthRow, channelRead) {
  if (col.health === 'wix') {
    // Sinks Direct Canada: the product's own store link (and its cached page).
    if (!raw.wix_product_id) return { listed: false };
    return { listed: true, note: raw.wix_raw?.visible === false ? 'Hidden on the store' : null };
  }
  if (col.idField) return { listed: Boolean(raw[col.idField]) };
  if (!channelRead || !healthRow) return { listed: null };
  if (col.health === 'bestbuy') {
    const offer = healthRow.bb_offer;
    if (offer === undefined) return { listed: null };
    if (!offer) return { listed: false };
    return { listed: true, note: offer.active === false ? 'Offer inactive' : null };
  }
  if (col.health === 'walmart_us' || col.health === 'walmart_ca') {
    const item = healthRow.wm_item;
    if (item === undefined) return { listed: null };
    if (!item) return { listed: false };
    return { listed: true, note: item.published && item.published !== 'PUBLISHED' ? 'Not published' : null };
  }
  // The other Wix stores, from their catalog.
  const listing = healthRow.wix_site;
  if (listing === undefined) return { listed: null };
  if (!listing) return { listed: false };
  // The PIM's link points at a product the store no longer has.
  if (listing.state === 'missing') return { listed: false, note: 'The store no longer has the product the PIM links' };
  return { listed: true, note: listing.state === 'hidden' ? 'Hidden on the store' : null };
}

/**
 * The coverage of the catalog.
 * @param products      the catalog (Listing Health's `enriched` rows, or plain product rows)
 * @param byMarketplace computeListingHealth()'s perMarketplaceData
 * @param evidence      { aliases: [{ sku, marketplace, alias }], amazon: [{ marketplace, sku, seller_sku, asin }],
 *                        links: [{ sku, retailer, url }] — the Where to Buy links the PIM keeps,
 *                        linkProblems: [{ sku, retailer, url, verdict, sku_check }] — the broken ones and the ones that open another product }
 * @returns {{ rows: object[], archived: number }} one row per product that is not archived:
 *   { sku, model_name, brand, category, upc, obsolete, cells: { [marketplace key]: { status, note, id, idText, url, by } }, listed, expected }
 *   (`by`: what says it is listed — 'store', 'id', 'link' or 'price')
 */
export function buildCoverage({ products = [], byMarketplace = {}, evidence = {} } = {}) {
  const { aliases = [], amazon = [], links = [], linkProblems = [] } = evidence;

  const aliasOf = new Map();
  for (const a of aliases) if (a.alias) aliasOf.set(key2(a.marketplace, a.sku), a.alias);
  const amazonOf = new Map();
  for (const a of amazon) if (a.seller_sku || a.asin) amazonOf.set(key2(a.marketplace, a.sku), a);
  const linksOf = new Map();
  for (const l of links) {
    if (!l.url) continue;
    const k = key2(l.retailer, l.sku);
    if (!linksOf.has(k)) linksOf.set(k, []);
    linksOf.get(k).push(l);
  }
  const problemsOf = new Map();
  for (const p of linkProblems) {
    const k = key2(p.retailer, p.sku);
    if (!problemsOf.has(k)) problemsOf.set(k, []);
    problemsOf.get(k).push(p);
  }
  const health = new Map();
  // The products a channel's score leaves out because they are switched off
  // for it and not listed there (Listing Health's rule for the excluded
  // products): they have no row in its run, and they are not listed.
  const leftOut = new Map();
  for (const col of COVERAGE_COLUMNS) {
    if (!col.health || health.has(col.health)) continue;
    const data = byMarketplace[col.health];
    health.set(col.health, data ? new Map((data.products ?? []).map((r) => [r.sku, r])) : null);
    leftOut.set(col.health, new Set(data?.switchedOff ?? []));
  }

  let archived = 0;
  const rows = [];
  for (const p of products) {
    const raw = p.raw ?? p;
    if (raw.workflow_status === 'archived') { archived += 1; continue; }
    const cells = {};
    let listed = 0;
    let expected = 0;
    for (const col of COVERAGE_COLUMNS) {
      if (col.wixSite && !wixSiteSells(col.wixSite, raw)) { cells[col.key] = { status: 'not_sold' }; continue; }

      // The page links the PIM keeps for this marketplace, each with what the check found.
      const pages = col.retailers.flatMap((retailer) => (linksOf.get(key2(retailer, raw.sku)) ?? []).map((l) => {
        const found = (problemsOf.get(key2(retailer, raw.sku)) ?? []).filter((x) => sameUrl(x.url, l.url));
        return {
          retailer,
          url: l.url,
          broken: found.some((x) => x.verdict === 'broken'),
          wrong: found.some((x) => x.verdict !== 'broken' && (x.sku_check === 'other' || x.sku_check === 'variant')),
        };
      }));
      const working = pages.filter((x) => !x.broken);
      const broken = pages.filter((x) => x.broken);
      const brokenNote = broken.length
        ? (col.retailers.length > 1 ? `${broken.map((x) => RETAILER_LABEL[x.retailer] ?? x.retailer).join(' and ')} link broken` : 'Page link broken')
        : null;

      // Its id on the marketplace, where the PIM has one.
      const amz = col.amazon ? amazonOf.get(key2(col.amazon, raw.sku)) ?? null : null;
      const id = col.idField ? raw[col.idField] ?? null
        : col.amazon ? (amz?.seller_sku ?? amz?.asin ?? null)
          : col.alias ? aliasOf.get(key2(col.alias, raw.sku)) ?? null
            : null;
      const idText = !id ? null
        : col.amazon ? [amz?.seller_sku ? `Seller SKU ${amz.seller_sku}` : null, amz?.asin ? `ASIN ${amz.asin}` : null].filter(Boolean).join(' · ')
          : `${col.idName} ${id}`;

      let isListed;
      let note = null;
      let by; // what says it is listed: the store, its id or its page link
      if (col.connected) {
        const data = byMarketplace[col.health];
        const store = leftOut.get(col.health)?.has(raw.sku)
          ? { listed: false }
          : fromStore(col, raw, health.get(col.health)?.get(raw.sku) ?? null, Boolean(data));
        isListed = store.listed;
        note = store.note ?? null;
        by = isListed ? 'store' : null;
        // Its own page works there (Wayfair): it is listed, under a listing
        // the PIM holds no id for. A link that opens another product says nothing.
        if (col.pageCounts && isListed === false && working.some((x) => !x.wrong)) {
          isListed = true;
          by = 'link';
          note = `The PIM has no ${col.idName.toLowerCase()} id for it there`;
        }
      } else {
        // A price the PIM keeps for that marketplace (Costco): it sells there.
        const priced = (col.prices ?? []).some((field) => Number(raw[field]) > 0);
        isListed = Boolean(id) || working.length > 0 || priced;
        by = id ? 'id' : working.length ? 'link' : priced ? 'price' : null;
        // (Only where a link is the sign: a product known by its price has none to judge.)
        if (isListed) note = brokenNote ?? (!id && working.length > 0 && working.every((x) => x.wrong) ? 'Its link opens another product' : null);
        else if (broken.length) note = col.retailers.length > 1 ? 'Its links are broken' : 'Its link is broken';
      }

      const off = isExcluded(raw, col.key);
      const status = isListed == null ? 'unknown' : isListed ? 'listed' : off ? 'off' : 'not_listed';
      if (status === 'listed' && off) note = [note, 'Switched off in the PIM'].filter(Boolean).join(' · ');
      // The page to open: a working link; where a link is the only sign, the broken one too.
      const url = (working[0] ?? (col.connected ? null : broken[0]))?.url ?? null;
      cells[col.key] = { status, note, id: id ?? null, idText, url, by };
      if (status === 'listed') { listed += 1; expected += 1; } else if (status === 'not_listed') expected += 1;
    }
    rows.push({
      sku: raw.sku,
      model_name: raw.model_name ?? null,
      brand: raw.brand ?? null,
      category: raw.category ?? null,
      upc: raw.attributes?.upc ?? null,
      obsolete: Boolean(raw.is_obsolete),
      cells,
      listed,
      expected,
    });
  }
  rows.sort((a, b) => String(a.sku).localeCompare(String(b.sku)));
  return { rows, archived };
}

/** Per marketplace: how many of `rows` are listed, not listed, switched off, not sold; and its share listed. */
export function summarizeCoverage(rows, columns = COVERAGE_COLUMNS) {
  return columns.map((c) => {
    const n = { listed: 0, not_listed: 0, off: 0, not_sold: 0, unknown: 0, noted: 0 };
    for (const r of rows) {
      const cell = r.cells[c.key];
      if (!cell) continue;
      n[cell.status] += 1;
      if (cell.status === 'listed' && cell.note) n.noted += 1;
    }
    const expected = n.listed + n.not_listed;
    return { ...c, ...n, expected, pct: expected ? Math.round((n.listed / expected) * 100) : null };
  });
}

/**
 * The products the page is about: obsolete ones left out unless asked for, then
 * the brand and the category chosen. The tiles count this list.
 */
export function coverageScope(rows, { brand = 'all', category = 'all', obsolete = false } = {}) {
  return rows.filter((r) => (obsolete || !r.obsolete)
    && (brand === 'all' || r.brand === brand)
    && (category === 'all' || r.category === category));
}

/**
 * The rows the list shows: a search by SKU or model, and the status chosen —
 * on the marketplace chosen, or on any marketplace when none is.
 */
export function filterCoverage(rows, { q = '', marketplace = 'all', status = 'all' } = {}) {
  const needle = q.trim().toLowerCase();
  return rows.filter((r) => {
    if (needle && !String(r.sku).toLowerCase().includes(needle) && !String(r.model_name ?? '').toLowerCase().includes(needle)) return false;
    if (status === 'all') return true;
    if (marketplace !== 'all') return r.cells[marketplace]?.status === status;
    return COVERAGE_COLUMNS.some((c) => r.cells[c.key]?.status === status);
  });
}

/** How many marketplaces a product has the status on. */
export const statusCount = (row, status) => COVERAGE_COLUMNS.reduce((n, c) => n + (row.cells[c.key]?.status === status ? 1 : 0), 0);

/** "Listed · Item # 1001585648 · Page link broken" — one cell in words. */
export function cellText(cell) {
  if (!cell) return '';
  const how = cell.status !== 'listed' ? null
    : cell.idText ?? (cell.by === 'link' ? 'the PIM has its page link' : cell.by === 'price' ? 'the PIM has its price there' : null);
  return [STATUS_LABEL[cell.status] ?? cell.status, how, cell.note].filter(Boolean).join(' · ');
}
