// One channel's saved Price Alignment report reduced to its overview bar —
// shared by the Price Alignment tab and the Dashboard card so both read the
// same numbers from the same report (nothing is recomputed or pulled).

// Status segments in a fixed order; every segment is also named in the
// legend and in the row text, so identity never rides on color alone.
// Colors alternate lightness (dark-light-dark-light in BOTH themes) so
// adjacent segments stay separable under color-vision deficiency —
// validated with the palette checker, worst adjacent ΔE ≈ 38.
export const OVERVIEW_SEGMENTS = [
  { key: 'aligned', label: 'Aligned', cls: 'bg-success', of: (c) => (c.promo_ok ?? 0) + (c.map_ok ?? 0) },
  { key: 'promo_missing', label: 'Promo missing', cls: 'bg-warning-container', of: (c) => c.promo_missing ?? 0 },
  { key: 'misaligned', label: 'Misaligned / broken', cls: 'bg-error', of: (c) => (c.misaligned ?? 0) + (c.missing ?? 0) },
  { key: 'no_map', label: 'No price in PIM', cls: 'bg-outline-variant', of: (c) => c.no_map ?? 0 },
];

// What a channel holds and the report could not compare, by the report's own
// counters, in the order the screens say it — the products waiting for a new
// reading first. "63/130" alone read as "only 130 products are listed" (user,
// 2026-12-03, the morning a promotion changed and 201 Wayfair Canada pages
// waited to be read again): a row also says how many products the channel
// holds and why the others are not in the comparison. `text(n, page)` is the
// short wording of a row; `page` = a store read from its pages.
export const NOT_COMPARED = [
  { key: 'readBeforeChange', text: (n) => `${n} to read again` },
  { key: 'soldOutNoStock', text: (n) => `${n} sold out, none in our warehouse` },
  { key: 'soldOut', text: (n) => `${n} sold out, no price shown` },
  // Amazon's lost Buy Boxes are compared by the offer behind the button: only one with no new offer read is left out.
  { key: 'buyBoxLost', text: (n) => `${n} without the Buy Box, no offer to compare` },
  { key: 'noPrice', text: (n) => `${n} without a price` },
  { key: 'noPriceOnFile', text: (n) => `${n} with no price to compare` },
  { key: 'otherProduct', text: (n) => `${n} on another product or finish` },
  { key: 'otherCurrency', text: (n) => `${n} in another currency` },
  { key: 'notOnStore', text: (n, page) => (page ? `${n} broken link${n === 1 ? '' : 's'}` : `${n} not on the store`) },
];

/**
 * @param report  loadLatestAlignment() result, or null
 * @param opts    { page } — a store read from its pages (the wording of a
 *                link the store no longer answers)
 * @returns { counts, parts, total, comparable, aligned, pct, left, notCompared,
 *          products, waiting } — counts null when there is no usable report
 *          (none saved yet, or a legacy one). `left` = what was not compared,
 *          each { key, n, text }; `notCompared` their sum; `products` = what
 *          the channel holds for the PIM (compared + not compared); `waiting`
 *          = the ones left out until their page is read again.
 */
export function alignmentSummary(report, { page = false } = {}) {
  const counts = report && !report.legacy ? report.counts : null;
  const parts = counts ? OVERVIEW_SEGMENTS.map((s) => ({ ...s, n: s.of(counts) })) : [];
  const total = parts.reduce((a, p) => a + p.n, 0);
  // % over what's comparable — a SKU with no price in the PIM says nothing
  // about the channel being right or wrong.
  const comparable = total - (counts?.no_map ?? 0);
  const aligned = parts.find((p) => p.key === 'aligned')?.n ?? 0;
  const pct = comparable > 0 ? Math.round((aligned / comparable) * 100) : null;
  const left = counts
    ? NOT_COMPARED.map((r) => ({ key: r.key, n: Number(report[r.key]) || 0, text: r.text(Number(report[r.key]) || 0, page) })).filter((r) => r.n > 0)
    : [];
  const notCompared = left.reduce((a, r) => a + r.n, 0);
  const waiting = left.find((r) => r.key === 'readBeforeChange')?.n ?? 0;
  return { counts, parts, total, comparable, aligned, pct, left, notCompared, products: total + notCompared, waiting };
}
