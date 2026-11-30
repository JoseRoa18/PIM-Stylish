// Every marketplace the PIM talks to, with the key used for per-product
// exclusions (products.channel_exclusions, rule 2026-09-22): a product
// switched off for a marketplace gets NOTHING there — no content or media
// pushes, no new listings, no template exports, no promotion files or
// promo pushes. The keys match the promotion channels (promoChannels.js)
// and the Wix sites (wixSites.js, prefixed wix_).

export const MARKETPLACES = [
  { key: 'wix_sinksdirect_ca', label: 'Sinks Direct Canada', monogram: 'SD', market: 'ca', wixSite: 'sinksdirect_ca', alwaysOn: true },
  { key: 'wix_stylish_ca', label: 'Stylish Canada', monogram: 'ST', market: 'ca', wixSite: 'stylish_ca', alwaysOn: true },
  // Every Azuni product is always on the Azuni store, as every Stylish one is on the Stylish stores (user, 2026-11-04).
  { key: 'wix_azuni_ca', label: 'Azuni Canada', monogram: 'AZ', market: 'ca', wixSite: 'azuni_ca', alwaysOn: true },
  { key: 'wayfair_ca', label: 'Wayfair Canada', monogram: 'WF', market: 'ca' },
  { key: 'bestbuy', label: 'Best Buy Canada', monogram: 'BB', market: 'ca' },
  { key: 'walmart_ca', label: 'Walmart Canada', monogram: 'WM', market: 'ca' },
  { key: 'amazon_ca', label: 'Amazon Canada', monogram: 'AM', market: 'ca' },
  { key: 'homedepot_ca', label: 'Home Depot Canada', monogram: 'HD', market: 'ca' },
  { key: 'rona', label: 'Rona', monogram: 'RO', market: 'ca' },
  { key: 'wix_sinksdirect_us', label: 'Sinks Direct USA', monogram: 'SD', market: 'us', wixSite: 'sinksdirect_us', alwaysOn: true },
  { key: 'wix_stylish_us', label: 'Stylish USA', monogram: 'ST', market: 'us', wixSite: 'stylish_us', alwaysOn: true },
  { key: 'wayfair_us', label: 'Wayfair USA', monogram: 'WF', market: 'us' },
  { key: 'walmart_us', label: 'Walmart USA', monogram: 'WM', market: 'us' },
  { key: 'amazon_us', label: 'Amazon USA', monogram: 'AM', market: 'us' },
  { key: 'homedepot_us', label: 'Home Depot USA', monogram: 'HD', market: 'us' },
  { key: 'lowes_us', label: "Lowe's USA", monogram: 'LO', market: 'us' },
  { key: 'menards', label: 'Menards', monogram: 'ME', market: 'us' },
  { key: 'bbb', label: 'Bed Bath & Beyond / Overstock', monogram: 'BO', market: 'us' }, // one switch for both Beyond portals
];

export const marketplaceLabel = (key) => MARKETPLACES.find((m) => m.key === key)?.label ?? key;

// The price floor (user, 2026-11-30): a product whose MAP is under 49 in the
// marketplace's own currency is switched off for Best Buy Canada and Walmart
// Canada (CAD), Walmart USA and Menards (USD). The database keeps the switch
// (products_price_floor_exclusions), so `isExcluded` below already says it;
// `belowPriceFloor(product, key)` says WHY, for the screens.
export { PRICE_FLOOR, PRICE_FLOOR_KEYS, priceFloorGroup, belowPriceFloor } from '../../../../supabase/functions/_shared/priceFloor.js';

/** The exclusion key of a Wix site ('sinksdirect_ca' → 'wix_sinksdirect_ca'). */
export const wixExclusionKey = (site) => `wix_${site}`;

/** Is the product switched off for this marketplace key? */
// The Sinks Direct and Stylish websites carry EVERY product of the brands
// they sell (user rule 2026-10-05): they can't be switched off, and the
// database drops them from channel_exclusions (20261005_websites_always_on.sql).
// The brand rule stays on top (wixSiteSells): Azuni is never on the Stylish
// websites, Stylish never on the Azuni one (user, 2026-10-06).
export const ALWAYS_ON_KEYS = new Set(MARKETPLACES.filter((m) => m.alwaysOn).map((m) => m.key));

export const isExcluded = (product, key) => !ALWAYS_ON_KEYS.has(key) && Array.isArray(product?.channel_exclusions) && product.channel_exclusions.includes(key);

/** Keys the product is excluded from, in MARKETPLACES order. */
export const excludedKeys = (product) => MARKETPLACES.filter((m) => isExcluded(product, m.key)).map((m) => m.key);

/**
 * The exclusion key of a template's marketplace name ("Amazon US",
 * "BB&B / Overstock US", "Home Depot CA", "Wayfair CA"…), or null when the
 * name is not one of ours.
 */
export function templateMarketplaceKey(name) {
  const n = String(name ?? '').toLowerCase();
  const ca = /\b(ca|canada)\b/.test(n);
  if (/wayfair/.test(n)) return ca ? 'wayfair_ca' : 'wayfair_us';
  if (/amazon/.test(n)) return ca ? 'amazon_ca' : 'amazon_us';
  if (/walmart/.test(n)) return ca ? 'walmart_ca' : 'walmart_us';
  if (/home ?depot/.test(n)) return ca ? 'homedepot_ca' : 'homedepot_us';
  if (/lowe/.test(n)) return 'lowes_us';
  if (/menards/.test(n)) return 'menards';
  if (/bb&b|bbb|overstock/.test(n)) return 'bbb';
  if (/rona/.test(n)) return 'rona';
  if (/best ?buy/.test(n)) return 'bestbuy';
  return null;
}
