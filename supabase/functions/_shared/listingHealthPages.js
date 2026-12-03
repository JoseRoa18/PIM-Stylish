// Listing Health for the marketplaces the PIM is NOT connected to (user,
// 2026-11-30: "en el Listing Health podemos agregar absolutamente todos los
// demás marketplaces" — he chose "the store + the PIM's data"): Amazon, Home
// Depot, Rona, Lowe's, Menards and BB&B / Overstock. The PIM cannot read a
// listing's content there (title, description, photos, attributes). What it
// knows of each product on each of them:
//   - whether it is listed: its id there (Aliases, the Amazon seller SKU) or a
//     link to its page that is not Broken — the Coverage view's own rule;
//   - what the Where to Buy check read on that page: it opens, it shows this
//     product, it is in stock;
//   - what Price Alignment says of that page's price — the Pricing page's own
//     report, handed in by the caller, never worked out again here.
// Pure: the reads are the callers' (the app's api/listingHealthPages.js and
// the health-refresh function), so both build the same rows.
import { PAGE_STORES, nothingToSell } from './pageStores.js';

// Each marketplace: its country, where its id is kept and the stores (the
// Where to Buy retailers) that are its pages. The keys are the product's
// "Excluded marketplaces" switches.
export const PAGE_MARKETPLACES = {
  amazon_ca: { market: 'ca', amazon: 'ca', idName: 'Seller SKU', retailers: ['amazon_ca'] },
  amazon_us: { market: 'us', amazon: 'us', idName: 'Seller SKU', retailers: ['amazon_us'] },
  homedepot_ca: { market: 'ca', alias: 'Home Depot CA', idName: 'Item #', retailers: ['homedepot_ca'] },
  homedepot_us: { market: 'us', alias: 'Home Depot US', idName: 'Item #', retailers: ['homedepot_us'] },
  rona: { market: 'ca', alias: 'Rona', idName: 'Article #', retailers: ['rona'] },
  lowes_us: { market: 'us', alias: "Lowe's US", idName: 'Item #', retailers: ['lowes_us'] },
  menards: { market: 'us', alias: 'Menards', idName: 'SKU', retailers: ['menards'] },
  // One switch and one id for both Beyond portals; each has its own page.
  bbb: { market: 'us', alias: 'BB&B / Overstock', idName: 'SKU', retailers: ['bbb_us', 'overstock_us'] },
};
export const PAGE_MARKETPLACE_KEYS = Object.keys(PAGE_MARKETPLACES);

/** What the reads need: the alias names and the stores whose pages are read. */
export const PAGE_ALIAS_NAMES = [...new Set(Object.values(PAGE_MARKETPLACES).map((m) => m.alias).filter(Boolean))];
export const PAGE_HEALTH_RETAILERS = [...new Set(Object.values(PAGE_MARKETPLACES).flatMap((m) => m.retailers))];

const STORE = new Map(PAGE_STORES.map((s) => [s.key, s]));
const key2 = (a, b) => `${a}\u0000${b}`;
const sameUrl = (a, b) => String(a ?? '').trim() === String(b ?? '').trim();

// A store's Price Alignment report as sku → { status, live, expected, source }.
// 'problem' = the tiles' own problems (missing promo price, misaligned); a
// product with no price in the PIM has nothing to compare (the MAP check says
// it). On BB&B and Overstock a page read sold out or with its SKU not
// confirmed counts in no tile (`unsureUncounted`), so it is no problem here.
function priceVerdicts(report, store) {
  const out = new Map();
  if (!report) return out;
  // `buyBox`: Amazon shows no featured offer, and the price judged is the offer's behind "See All Buying Options".
  // `buyUsed`: the offer Amazon features is a used unit, and the price judged is that unit's.
  const box = (r) => ({ buyBox: r.buy_box?.lost === true, buyUsed: r.buy_box?.used === true ? { condition: r.buy_box.condition ?? null, seller: r.buy_box.seller ?? null } : null });
  for (const r of report.aligned ?? []) out.set(r.sku, { status: 'aligned', live: r.live ?? null, expected: r.expected ?? null, source: r.source ?? null, ...box(r) });
  for (const r of report.problems ?? []) {
    if (r.status === 'no_map') continue;
    if (store?.unsureUncounted && (r.in_stock === false || r.unconfirmed)) continue;
    out.set(r.sku, { status: 'problem', kind: r.status, live: r.live ?? null, expected: r.expected ?? null, source: r.source ?? null, ...box(r) });
  }
  return out;
}

/**
 * Every product on every marketplace the PIM is not connected to.
 * @param products  [{ sku }] — the catalog
 * @param aliases   [{ sku, marketplace, alias }] — product_aliases
 * @param amazon    [{ marketplace, sku, seller_sku, asin }] — amazon_links
 * @param links     [{ sku, retailer, url }] — product_where_to_buy, the PIM's own links
 * @param readings  where_to_buy_readings rows: the last read of each store page
 *                  ({ sku, retailer, url, verdict, sku_check, page_model, page_note, price, currency, in_stock })
 * @param reports   { [retailer]: Price Alignment's latest report of that store, or null }
 * @param stock     { ca: Map(sku → our units), us: Map } — product_inventory; a product
 *                  Odoo does not track has no entry (not tracked is never 0)
 * @returns { [marketplace key]: Map(sku → { listed, by, id, idText, stores: [...] }) }
 *   a store: { retailer, label, market, url, read, readAt, broken, wrong, model, note,
 *              inStock, price, currency, priceStatus, priceKind, live, expected, expectedSource, ourStock }
 *   (`readAt` is for the assistant, which says the day a finding was read; no screen shows it)
 */
export function buildPageMaps({ products = [], aliases = [], amazon = [], links = [], readings = [], reports = {}, stock = {} } = {}) {
  const aliasOf = new Map();
  for (const a of aliases) if (a.alias) aliasOf.set(key2(a.marketplace, a.sku), a.alias);
  const amazonOf = new Map();
  for (const a of amazon) if (a.seller_sku || a.asin) amazonOf.set(key2(a.marketplace, a.sku), a);
  const linkOf = new Map();
  for (const l of links) if (l.url && !linkOf.has(key2(l.retailer, l.sku))) linkOf.set(key2(l.retailer, l.sku), l.url);
  const readingOf = new Map();
  for (const r of readings) if (!readingOf.has(key2(r.retailer, r.sku))) readingOf.set(key2(r.retailer, r.sku), r);
  const verdictsOf = new Map(PAGE_HEALTH_RETAILERS.map((retailer) => [retailer, priceVerdicts(reports[retailer], STORE.get(retailer))]));

  const maps = {};
  for (const [mkt, def] of Object.entries(PAGE_MARKETPLACES)) {
    const ours = stock[def.market] ?? null;
    const map = new Map();
    for (const p of products) {
      const sku = p.sku;
      const amz = def.amazon ? amazonOf.get(key2(def.amazon, sku)) ?? null : null;
      const id = def.amazon ? (amz?.seller_sku ?? amz?.asin ?? null) : aliasOf.get(key2(def.alias, sku)) ?? null;
      const idText = !id ? null
        : def.amazon ? [amz?.seller_sku ? `Seller SKU ${amz.seller_sku}` : null, amz?.asin ? `ASIN ${amz.asin}` : null].filter(Boolean).join(' · ')
          : `${def.idName} ${id}`;
      const stores = def.retailers.map((retailer) => {
        const url = linkOf.get(key2(retailer, sku)) ?? null;
        const label = STORE.get(retailer)?.label ?? retailer;
        const base = { retailer, label, market: def.market, url, read: false, readAt: null, broken: false, wrong: false, model: null, note: null, inStock: null, price: null, currency: null, priceStatus: null, priceKind: null, live: null, expected: null, expectedSource: null, ourStock: ours ? (ours.has(sku) ? ours.get(sku) : null) : null };
        if (!url) return base;
        // The reading counts only when it is of the address the PIM holds now,
        // and a link waiting to be checked by hand says nothing yet.
        const r = readingOf.get(key2(retailer, sku));
        if (!r || !sameUrl(r.url, url) || r.verdict === 'manual') return base;
        const wrong = r.sku_check === 'other' || r.sku_check === 'variant';
        const price = wrong || r.verdict === 'broken' ? null : verdictsOf.get(retailer)?.get(sku) ?? null;
        return {
          ...base,
          read: true,
          readAt: r.read_at ?? null,
          broken: r.verdict === 'broken',
          wrong,
          model: r.page_model ?? null,
          note: r.page_note ?? null,
          inStock: typeof r.in_stock === 'boolean' ? r.in_stock : null,
          price: r.price ?? null,
          currency: r.currency ?? null,
          priceStatus: price?.status ?? null,
          priceKind: price?.kind ?? null,
          live: price?.live ?? null,
          expected: price?.expected ?? null,
          expectedSource: price?.source ?? null,
          buyBoxLost: Boolean(price?.buyBox),
          buyUsed: price?.buyUsed ?? null,
        };
      });
      // Coverage's rule: its id there, or a page link that is not Broken.
      const working = stores.some((s) => s.url && !s.broken);
      map.set(sku, { listed: Boolean(id) || working, by: id ? 'id' : working ? 'link' : null, id: id ?? null, idText, stores });
    }
    maps[mkt] = map;
  }
  return maps;
}

// ---- What each check looks at (also used by listingHealth.js's checks) ----

const stores = (page) => page?.stores ?? [];
/** The stores the PIM has a page link for. */
export const linkedStores = (page) => stores(page).filter((s) => s.url);
/** Of those, the ones whose page has been read. */
export const readStores = (page) => linkedStores(page).filter((s) => s.read);
/** The read pages that are down (a page that opens another product is not down: it is the wrong page). */
export const downStores = (page) => readStores(page).filter((s) => s.broken && !s.wrong);
/** The read pages that show another product or another option of it. */
export const wrongStores = (page) => readStores(page).filter((s) => s.wrong);
/** The pages whose price Price Alignment judged. */
export const pricedStores = (page) => stores(page).filter((s) => s.priceStatus);
/**
 * The pages whose stock is judged: this product's own page, open, that says
 * whether it is in stock. A page sold out while OUR warehouse of that country
 * has none either is left out — there is nothing to sell (the rule of Price
 * Alignment and of the Where to Buy check, 2026-11-26). Not tracked is never 0.
 * On Menards one unit of ours is none (`nothingToSell`, 2026-12-03).
 */
export const stockStores = (page) => readStores(page).filter((s) => !s.broken && !s.wrong && s.inStock != null
  && !(s.inStock === false && nothingToSell(s.retailer, s.ourStock)));

const money = (v, market) => (v == null ? '—' : `${market === 'us' ? '$' : 'C$'}${Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const COUNTRY = { ca: 'Canada', us: 'the USA' };
const names = (list) => list.map((s) => s.label).join(' and ');

/**
 * What a failing check of these marketplaces read, in a few words — for the
 * page's breakdown and for the assistant. Null when there is nothing to add.
 */
export function pageFound(key, page) {
  if (!page) return null;
  switch (key) {
    case 'pg_listed': {
      const dead = linkedStores(page).filter((s) => s.broken);
      return dead.length
        ? `The PIM has no id for it there and its ${names(dead)} link is broken.`
        : 'The PIM has no id and no page link for it there. It may still be listed under an id nobody loaded.';
    }
    case 'pg_link':
      return `Listed by its id (${page.idText ?? 'in the PIM'}), but the PIM has no link to its page, so the page cannot be read.`;
    case 'pg_page_opens':
      return `The ${names(downStores(page))} page did not open.`;
    case 'pg_right_product':
      return wrongStores(page).map((s) => `The ${s.label} link opens another product${s.model ? ` (${s.model})` : ''}.`).join(' ');
    case 'pg_price_aligned':
      return pricedStores(page).filter((s) => s.priceStatus === 'problem').map((s) => {
        // A lost Buy Box: the store shows no price of its own — the one judged is behind the button.
        // A Buy Used: the price the store shows is a used unit's, the offer it features.
        const used = s.buyUsed ? [s.buyUsed.condition, s.buyUsed.seller ? `sold by ${s.buyUsed.seller}` : null].filter(Boolean).join(', ') : '';
        const shows = s.buyBoxLost
          ? `${s.label} has no featured offer; the offer behind "See All Buying Options" is ${money(s.live, s.market)}`
          : s.buyUsed
            ? `${s.label} features a used unit (Buy Used${used ? `: ${used}` : ''}) at ${money(s.live, s.market)}`
            : `${s.label} shows ${money(s.live, s.market)}`;
        return s.priceKind === 'promo_missing'
          ? `${shows} and the promotion price is ${money(s.expected, s.market)}.`
          : `${shows} and the PIM expects ${money(s.expected, s.market)}.`;
      }).join(' ');
    case 'pg_in_stock':
      return stockStores(page).filter((s) => s.inStock === false).map((s) => (
        s.ourStock != null
          ? `Sold out on ${s.label}; we have ${s.ourStock} in ${COUNTRY[s.market]}.`
          : `Sold out on ${s.label}.`
      )).join(' ');
    default:
      return null;
  }
}
