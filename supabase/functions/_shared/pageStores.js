// The stores whose prices come from their own product pages (user,
// 2026-10-20: "traer el precio para el price alignment"): none has an API the
// PIM reads, so the Where to Buy check reads the price each page shows when
// it opens the link — every 3 days, at no extra cost (_shared/pageProduct.js
// writes it on where_to_buy_links). Analysis only: the store sets its own
// price. Expected = MAP of the market, or the promotion running there — the
// market's monthly promo for its members and a flash deal / special event on
// that marketplace; BB&B and Overstock take flash deals at Purple (levelByKind,
// as their promo files). The small online dealers take no promotion at all
// (`sod`, below). Sinks Direct, Best Buy and Walmart keep their API
// reads. A plain list (no imports) so the product page can tell which
// readings Price Alignment uses without loading the alignment code.

// The small online dealers (SOD: the stores below with no promo channel,
// marked `sod`) are always expected at MAP: no promotion applies to them
// (user, 2026-12-02, with Build with Rise's December problems all reading
// "Promo": "no tomar SOD en cuenta para promos"). The rule of 2026-11-11,
// "los SOD todos van en MAP hasta diciembre", had been read as "until
// December's promotion starts", so from Dec 1 they were expected at the
// monthly promotion's price again — wrong.
// SOD_PROMOS_FROM stays null while that holds. Should the user ever say that
// they follow the monthly promotion again, it takes that promotion's `period`
// ('YYYY-MM-01'): the promotions from that month on are their expected price.
export const SOD_PROMOS_FROM = null;

// Is a monthly promotion of that period this store's expected price?
export const followsMonthlyPromo = (store, period) => !store?.sod
  || (SOD_PROMOS_FROM != null && String(period ?? '') >= SOD_PROMOS_FROM);

export const PAGE_STORES = [
  { key: 'wayfair_ca', label: 'Wayfair Canada', short: 'Wayfair CA', market: 'ca', promoChannel: 'wayfair_ca' },
  { key: 'amazon_ca', label: 'Amazon Canada', short: 'Amazon CA', market: 'ca', promoChannel: 'amazon_ca' },
  // Home Depot Canada's NLP workbook leaves out a kitchen sink whose promo is
  // under its 5% minimum (homeDepotCaNlp.js): that sink stays at MAP there.
  { key: 'homedepot_ca', label: 'Home Depot Canada', short: 'Home Depot CA', market: 'ca', promoChannel: 'homedepot_ca', nlpMinimum: true },
  { key: 'rona', label: 'Rona', short: 'Rona', market: 'ca', promoChannel: 'rona' },
  // Cabinet Depot was here until 2026-11-22: its online shop is closed (user:
  // "si cerró vamos a quitar todo eso y no lo contamos").
  // Build with Rise sits under Canada on the Stylish pages, but its store
  // sells in USD only (every price = the USD MAP, 2026-10-20): compared in USD.
  { key: 'build_with_rise', label: 'Build with Rise', short: 'Build with Rise', market: 'us', promoChannel: null, sod: true },
  { key: 'wayfair_us', label: 'Wayfair USA', short: 'Wayfair US', market: 'us', promoChannel: 'wayfair_us' },
  { key: 'amazon_us', label: 'Amazon USA', short: 'Amazon US', market: 'us', promoChannel: 'amazon_us' },
  { key: 'homedepot_us', label: 'Home Depot USA', short: 'Home Depot US', market: 'us', promoChannel: 'homedepot_us' },
  { key: 'lowes_us', label: "Lowe's USA", short: "Lowe's", market: 'us', promoChannel: 'lowes_us' },
  { key: 'menards', label: 'Menards', short: 'Menards', market: 'us', promoChannel: 'menards' },
  // BB&B and Overstock keep a price in a sold-out page's data (user,
  // 2026-11-06): a page read sold out or with its SKU not confirmed is still
  // listed with the problems but counts in no tile and no score (`unsureUncounted`).
  // Their deals go live at ~10-11 PM of the start day (user, 2026-11-06), so the
  // audit's deal reads begin the next morning and Price Alignment expects the
  // deal's price from that day (`dealStartsAtNight`).
  { key: 'bbb_us', label: 'Bed Bath & Beyond', short: 'BB&B', market: 'us', promoChannel: 'bbb', levelByKind: { flash: 'purple', mk_event: 'purple' }, unsureUncounted: true, dealStartsAtNight: true },
  { key: 'overstock_us', label: 'Overstock', short: 'Overstock', market: 'us', promoChannel: 'overstock', levelByKind: { flash: 'purple', mk_event: 'purple' }, unsureUncounted: true, dealStartsAtNight: true },
  { key: 'kbauthority', label: 'Kitchen & Bath Authority', short: 'KBA', market: 'us', promoChannel: null, sod: true },
  { key: 'warehouse_usa', label: 'Warehouse-USA', short: 'Warehouse USA', market: 'us', promoChannel: null, sod: true },
  // Dealers that sell Stylish but are NOT on the Stylish pages' Where to Buy
  // (user, 2026-10-20: cover what Price2Spy watched before it is cancelled).
  // Their links are kept apart (where_to_buy_links site "dealers", section
  // "price_watch" — scripts/import-dealer-links.mjs) and only read for price.
  // From Price2Spy's Canada report of 2026-06-22; Aqualuxe and Amati Canada
  // no longer carry Stylish (every link 404, nothing Stylish in their search)
  // and Houzz's shop is closed (user: discontinued).
  { key: 'aquarina', label: 'Aquarina', short: 'Aquarina', market: 'ca', promoChannel: null, sod: true, dealer: true, host: /(^|\.)aquarina\.ca$/ },
  { key: 'plumbing_market', label: 'Plumbing Market', short: 'Plumbing Market', market: 'ca', promoChannel: null, sod: true, dealer: true, host: /(^|\.)plumbingmarket\.ca$/ },
  { key: 'vatero', label: 'Vatero', short: 'Vatero', market: 'ca', promoChannel: null, sod: true, dealer: true, host: /(^|\.)vatero\.com$/ },
];

// The dealers watched for price only (not on the Stylish pages).
export const DEALER_STORES = PAGE_STORES.filter((s) => s.dealer);

export const PAGE_STORE_KEYS = new Set(PAGE_STORES.map((s) => s.key));

// With how many units of ours, in the store's own country, there is nothing to
// sell on that store. None for every store; on Menards ONE unit is as good as
// none (user, 2026-12-03: "todo producto que tenga una unidad en Atlanta
// disponible, el status automático va a ser out of stock … el link puede que
// esté roto, pero como tiene una sola unidad, debería marcarme por encima del
// link roto out of stock" — five Menards links stood Broken that day, each of
// a product with 1 unit in Atlanta). Read by the Where to Buy check (a page
// that is down: Out of stock, not Broken; which sold-out links are read again
// every day) and by Listing Health's "In Stock on the Store".
export const NOTHING_TO_SELL_AT = { menards: 1 };

/**
 * Are that many units of ours, in the store's country, nothing to sell on that
 * store? A product Odoo does not track has no figure (null / undefined): never
 * taken as none.
 */
export const nothingToSell = (retailer, units) => units != null && Number.isFinite(Number(units))
  && Number(units) <= (NOTHING_TO_SELL_AT[retailer] ?? 0);

// Is this reading of a store page compared by Price Alignment? Only a page on
// this very product (or one that names no model at all), with a price.
export const readingCounts = (row) => row?.price != null
  && (row.sku_check === 'match' || (row.sku_check === 'unknown' && !row.page_model));
