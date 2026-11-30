// The price floor of four marketplaces (user, 2026-11-30: "si el producto
// cuesta -49 dólares, entonces será excluido" of Best Buy and Walmart Canada,
// and in the USA of Walmart and Menards — asked: the MAP of each country, kept
// by the PIM itself, the products already listed there too).
//
// A product whose regular MAP (Blue) is under 49 in a marketplace's own
// currency is switched off for that marketplace: CAD for Best Buy Canada and
// Walmart Canada, USD for Walmart USA and Menards. Switched off is the
// product's Excluded marketplaces switch (products.channel_exclusions), so
// nothing is sent there for it — no listing, file, push or promotion.
//
// THE DATABASE KEEPS IT: the trigger products_price_floor_exclusions
// (20261130_price_floor_exclusions.sql) adds those marketplaces to the
// product's list whoever writes the price or the list, and takes them off
// again when the MAP reaches 49 — only the ones it had added itself
// (products.price_floor_exclusions); a marketplace a person switched off stays
// off. Change the rule there, never only here: this file is the same rule for
// what the screens say (the product's switch, the Pricing tab's note, the
// import preview, the Walmart USA lots, the assistant's price cards).
//
// Lives in supabase/functions/_shared so the `assistant` edge function and the
// app run the same code (priceRules.js imports it;
// src/features/syndication/lib/marketplaces.js re-exports it).

/** A MAP under this, in the marketplace's own currency, excludes the product. */
export const PRICE_FLOOR = 49;

// `field` = the products column compared; `keys` = the marketplaces' keys in
// products.channel_exclusions, `labels` their names in the same order.
export const PRICE_FLOOR_GROUPS = [
  { field: 'map_cad', currency: 'CAD', keys: ['bestbuy', 'walmart_ca'], labels: ['Best Buy Canada', 'Walmart Canada'] },
  { field: 'map_usd', currency: 'USD', keys: ['walmart_us', 'menards'], labels: ['Walmart USA', 'Menards'] },
];

/** The marketplaces that have the floor. */
export const PRICE_FLOOR_KEYS = PRICE_FLOOR_GROUPS.flatMap((g) => g.keys);

/** The floor's group of a marketplace key ({ field, currency, keys, labels }), or null when it has none. */
export const priceFloorGroup = (key) => PRICE_FLOOR_GROUPS.find((g) => g.keys.includes(key)) ?? null;

const price = (v) => (v == null || v === '' ? null : Number(v));
const under = (v) => { const n = price(v); return n != null && n > 0 && n < PRICE_FLOOR; };

/** Is the group's MAP of these values under the floor? No price is not under it. */
export const groupBelowFloor = (values, group) => under(values?.[group.field]);

/** Is the product excluded from this marketplace by its price? (false for a marketplace without the floor) */
export function belowPriceFloor(product, key) {
  const group = priceFloorGroup(key);
  return group ? groupBelowFloor(product, group) : false;
}
