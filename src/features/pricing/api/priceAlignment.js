import { supabase } from '@/lib/supabase';
import { buildBestBuyUpdate } from '../lib/bestBuyFix';
import { readInRounds } from '../lib/rereadRounds';
import { dropShared, latestReport, dropPageReadings } from './expectedPrices';
import { alignTargets } from '../../../../supabase/functions/_shared/priceAlignmentReport.js';
import { logActivity } from '@/features/activity/api/activityLog';
import { pushProductToWix, refreshWixCatalog } from '@/features/syndication/api/wixSync';
import { refreshBestBuyOffers, pushBestBuyPrices } from '@/features/syndication/api/bestbuySync';
import { refreshWalmartItems } from '@/features/syndication/api/walmartSync';
import { WIX_SITES, DEFAULT_WIX_SITE } from '@/features/syndication/lib/wixSites';

/**
 * Price Alignment Analyzer — the Wix sites, Best Buy, the two Walmarts and,
 * since 2026-10-20, the stores read from their own product pages (Wayfair,
 * Amazon, Home Depot, Rona, Lowe's, Menards, BB&B, Overstock and the dealers —
 * PAGE_STORES below).
 *
 * Expected price per site: SinksDirect sites follow the monthly promo (a SKU
 * in an ACTIVE promotion is expected at its market's promo price, everything
 * else at MAP, and the discounted price counts as the live price). Stylish
 * brand sites run their own storefront sales, so only the BASE price is
 * compared against MSRP — a percent-off sale there is not drift. Only PIM
 * products count — Wix-only orphans are out of scope by the source-of-truth
 * rule.
 *
 * Best Buy sells at the Canadian MAP (verified 2026-08-16: 252/275 offers
 * exactly at map_cad) and follows the monthly promo, so its expected price
 * is promo ?? MAP — computed here from the offers snapshot, which is raw
 * Mirakl data. Fixes go through bestbuy-push-price (OF24, price-only):
 * a stale MAP updates the offer price; a missing promo becomes a SCHEDULED
 * discount for the promo month (price stays at MAP, discount_price = promo
 * with the month's start/end dates), so it expires on its own.
 *
 * Walmart US sells at the US MAP (verified 2026-08-16: 158/205 items exactly
 * at map_usd) and follows the monthly promo. ANALYSIS ONLY: the Walmart
 * connection is read-only by design, so fixes go through Seller Center until
 * a price push is built.
 *
 * Reports are PERSISTED: the analysis reads each site's latest channel_health
 * snapshot — written by the twice-daily cron AND by "Run analysis" (which is
 * just a fresh pull + snapshot). Opening the tab shows the last report
 * without running anything.
 *
 * Classifications:
 *   promo_ok      — live price = active promo price ✓ (SinksDirect sites)
 *   map_ok        — live price = the site's regular price ✓
 *   promo_missing — promo member still at the regular price ⚠
 *   misaligned    — neither promo nor the regular price 🔴
 *   no_map        — nothing to compare against (no price in the PIM) ⚪
 *   missing       — linked but the Wix product no longer exists 🔴
 */

// Everything the alignment tab can point at: the four Wix sites (fixable
// with one click), Best Buy, the two Walmarts and the stores read from their
// pages (analysis only — PAGE_STORES in lib/pageStores.js).
export const ALIGN_TARGETS = alignTargets(WIX_SITES);
export const ALIGN_TARGET_KEYS = Object.keys(ALIGN_TARGETS);

/** Latest saved report for a target (cron or manual): instant, no live pull. */
export function loadLatestAlignment(target = DEFAULT_WIX_SITE, { task = null } = {}) {
  return latestReport(ALIGN_TARGETS[target], { task });
}

/**
 * Fresh live analysis — pulls the channel now and PERSISTS the snapshot. A
 * store read from its pages is not pulled (each page read costs a paid
 * unlocker request): its readings are read again as they are. `task`
 * (optional taskProgress reporter): the pull (one call, no share to
 * measure) up to 70%, then the report read again.
 */
export async function runPriceAlignment(target = DEFAULT_WIX_SITE, { task = null } = {}) {
  const cfg = ALIGN_TARGETS[target];
  if (cfg.kind === 'page') {
    dropPageReadings();
    return loadLatestAlignment(target, { task });
  }
  task?.step(`Pulling the live prices from ${cfg.label}…`);
  if (cfg.kind === 'bestbuy') await refreshBestBuyOffers();
  else if (cfg.kind === 'walmart') await refreshWalmartItems(cfg.market);
  else await refreshWixCatalog(target);
  task?.progress(0.7);
  dropShared(`snapshot:${cfg.channel}`); // the pull just wrote a new one
  dropPagePrices(cfg);
  return loadLatestAlignment(target, { task: task?.part(0.7, 1) });
}

// A channel whose products outside a promotion are compared at the price their
// own page on the store showed (`pagePrices`: Walmart Canada): that read is
// shared for a few seconds — dropped so the next report reads it fresh.
const dropPagePrices = (cfg) => { if (cfg?.pagePrices) dropShared(`page-prices:${cfg.pagePrices}`); };

/**
 * The report again without pulling the channel: after "Read again" on a
 * product whose price comes from its store page (Walmart Canada outside a
 * promotion), only that page changed.
 */
export function reloadAlignment(target = DEFAULT_WIX_SITE, { task = null } = {}) {
  dropPagePrices(ALIGN_TARGETS[target]);
  return loadLatestAlignment(target, { task });
}

// What a read of store pages found, in the Activity Log's words.
const readWords = (out) => `${out.read} read${out.waiting ? `, ${out.waiting} still answering` : ''}${out.broken ? `, ${out.broken} no longer on the store` : ''}${out.sign ? `, ${out.sign} opened without the product` : ''}${out.unanswered ? `, ${out.unanswered} without an answer` : ''}`;

// The pages of these products on the store, asked of the Where to Buy check
// until each has its answer (readInRounds). No Activity Log entry: the caller's.
async function readPages(cfg, retailer, skus, task) {
  const total = new Set(skus).size;
  const pages = (n) => (n === 1 ? 'page' : 'pages');
  task?.count(0, total, `Opening ${total === 1 ? 'the page' : `${total} pages`} on ${cfg.short}…`);
  const askPart = async (part) => {
    const { data, error } = await supabase.functions.invoke('where-to-buy-audit', { body: { mode: 'reread', retailer, skus: part } });
    if (error) {
      // The function's own words (a role that may not ask, a wrong store) stop
      // everything; anything else is a call without an answer.
      const said = await error.context?.json?.().catch(() => null);
      if (said?.error) throw { refused: new Error(said.error) };
      throw error;
    }
    if (data?.error) throw { refused: new Error(data.error) };
    return data?.links ?? [];
  };
  try {
    return await readInRounds(skus, askPart, {
      onProgress: ({ done, total: all, pending, waiting }) => task?.count(done, all, waiting
        ? `${done} of ${all} ${pages(all)} read on ${cfg.short} · waiting for ${pending} more…`
        : `${done} of ${all} ${pages(all)} read on ${cfg.short}`),
    });
  } finally {
    dropPageReadings(); // what was just read is read fresh
    dropPagePrices(cfg);
  }
}

/**
 * "Read again" (user, 2026-11-16: a store had changed a price hours after its
 * page was read — C233 on Wayfair.ca — and the list still showed the old one).
 * Opens NOW the pages of these products on a store read from its pages — or on
 * a channel that takes some prices from its pages (`pagePrices`: Walmart
 * Canada outside a promotion) — (where-to-buy-audit, mode "reread": admins and
 * editors) and keeps what each one shows, so the report read after it compares
 * today's price. Each page is a paid request: only what a person asks for goes
 * through here.
 * It keeps asking until each page has its answer (user, 2026-12-03: "que
 * realmente sí vuelva a leer"; lib/rereadRounds.js): a page the store hands
 * over late, or a call that ran out of time, is asked again every 20 seconds
 * for 6 minutes at most, and a page with no answer gets two more tries.
 * `task` (optional taskProgress reporter) counts the pages read.
 * → { asked, bySku: { [sku]: { state, price, note } }, read, broken, sign, waiting, unanswered }
 *   state: 'read' (the page was opened), 'broken' (the link no longer opens
 *   the product), 'sign' (a page opened without the product: the link keeps
 *   its status), 'waiting' (still on its way after the wait), 'unanswered'
 *   (the store gave no answer: the check tries it again by itself).
 */
export async function rereadStorePages(target, skus, { task = null } = {}) {
  const cfg = ALIGN_TARGETS[target];
  // The Where to Buy store whose links are opened.
  const retailer = cfg?.kind === 'page' ? cfg.retailer : cfg?.pagePrices;
  if (!retailer) throw new Error('Only a store read from its pages can be read again');
  const list = [...new Set(skus)];
  const out = await readPages(cfg, retailer, list, task);
  logActivity({
    action: 'sync',
    entityType: 'channel',
    entityId: cfg.key,
    target: 'pim',
    summary: `Price Alignment: ${list.length === 1 ? `the ${cfg.label} page of ${list[0]}` : `${list.length} ${cfg.label} pages`} read again (${readWords(out)})`,
    metadata: { store: cfg.key, asked: list.length, read: out.read, waiting: out.waiting, broken: out.broken, sign: out.sign, unanswered: out.unanswered, rounds: out.rounds, skus: list.slice(0, 200) },
  });
  return out;
}

// Calls of the Walmart connection for the products asked by name: one call has
// time for about forty promotions.
const STORE_READ_CALLS = 3;

/**
 * "Run fresh analysis" (user, 2026-12-03: "que realmente sí vuelva a leer todos
 * los productos, pero solamente los que están en problemas, no todos los que
 * estén listados"): reads again from the store, now, the products listed as
 * problems — and no other — so the report read after it shows what each one
 * sells at today.
 *   - a store read from its pages: the page of each problem (rereadStorePages);
 *   - Walmart Canada, which has a connection and takes the price of a product
 *     outside every promotion from its page (`pagePrices`): the page of the
 *     problems that came from one, and Walmart's own promotion read of the
 *     others — exactly those products, every other keeps its last reading.
 * Sinks Direct, Stylish, Azuni, Best Buy and Walmart USA hand over all their
 * prices in one answer (runPriceAlignment): nothing there is read one by one.
 * `problems`: rows of the report ({ sku, url? }: a row with its page came from it).
 * → the shape of rereadStorePages.
 */
export async function rereadProblems(target, problems, { task = null } = {}) {
  const cfg = ALIGN_TARGETS[target];
  if (cfg?.kind === 'page') return rereadStorePages(target, problems.map((p) => p.sku), { task });
  if (!cfg?.pagePrices) throw new Error(`${cfg?.label ?? 'This channel'} hands over every price in one answer: run the analysis instead`);
  const fromPage = [...new Set(problems.filter((p) => p.url).map((p) => p.sku))];
  const fromStore = [...new Set(problems.filter((p) => !p.url).map((p) => p.sku))].filter((sku) => !fromPage.includes(sku));
  const all = fromPage.length + fromStore.length;
  const share = all ? fromStore.length / all : 0;
  const bySku = {};
  if (fromStore.length) {
    const part = task?.part(0, share);
    part?.count(0, fromStore.length, `Reading ${fromStore.length === 1 ? 'the product' : `${fromStore.length} products`} on ${cfg.short}…`);
    for (const sku of fromStore) bySku[sku] = { state: 'unanswered', price: null, note: null };
    let left = fromStore;
    for (let call = 0; call < STORE_READ_CALLS && left.length; call += 1) {
      const r = await refreshWalmartItems(cfg.market, { skus: left });
      for (const sku of r.read) bySku[sku] = { state: 'read', price: null, note: null };
      left = r.left.filter((sku) => !r.unknown.includes(sku));
      part?.count(fromStore.length - left.length, fromStore.length, `${fromStore.length - left.length} of ${fromStore.length} read on ${cfg.short}`);
      if (!r.read.length) break; // a call that read none: Walmart is not answering now
    }
    dropShared(`snapshot:${cfg.channel}`); // the reads just wrote a new one
  }
  const pages = fromPage.length ? await readPages(cfg, cfg.pagePrices, fromPage, task?.part(share, 1)) : null;
  Object.assign(bySku, pages?.bySku ?? {});
  const skus = [...fromStore, ...fromPage];
  const count = (state) => skus.filter((sku) => bySku[sku].state === state).length;
  const out = { asked: skus.length, bySku, read: count('read'), broken: count('broken'), sign: count('sign'), waiting: count('waiting'), unanswered: count('unanswered') };
  logActivity({
    action: 'sync',
    entityType: 'channel',
    entityId: cfg.key,
    target: 'pim',
    summary: `Price Alignment: the ${skus.length === 1 ? `problem of ${cfg.label} (${skus[0]})` : `${skus.length} problems of ${cfg.label}`} read again (${readWords(out)})`,
    metadata: { store: cfg.key, asked: skus.length, from_the_connection: fromStore.length, from_their_page: fromPage.length, read: out.read, waiting: out.waiting, broken: out.broken, sign: out.sign, unanswered: out.unanswered, skus: skus.slice(0, 200) },
  });
  return out;
}

/**
 * Push ONE product's expected price. Wix sites: priceData only, so a fix can
 * never touch visibility or content. Best Buy: a single-line OF24 import
 * (price / scheduled discount only).
 */
export async function pushExpectedPrice(sku, expected, target = DEFAULT_WIX_SITE, problem = null) {
  const cfg = ALIGN_TARGETS[target];
  if (cfg.kind === 'bestbuy') {
    const res = await pushBestBuyPrices([buildBestBuyUpdate(problem ?? { sku, expected, source: 'map' })]);
    if (res.lines_in_error > 0) {
      throw new Error(`Best Buy rejected the update: ${res.error_report ?? `${res.lines_in_error} line(s) in error`}`);
    }
    return;
  }
  await pushProductToWix(sku, { [cfg.priceField]: expected }, ['priceData'], target);
}

/**
 * Fix a batch of analysis problems (the fixable ones). Wix sites push one by
 * one; Best Buy sends the whole batch as a single OF24 import — Mirakl
 * processes it atomically enough that per-line errors come back in one
 * report instead of N round-trips.
 */
export async function fixAlignment(problems, onProgress, target = DEFAULT_WIX_SITE) {
  const cfg = ALIGN_TARGETS[target];
  const fixable = problems.filter((p) => p.expected != null);

  if (cfg.kind === 'bestbuy') {
    onProgress?.({ done: 0, total: fixable.length });
    const res = await pushBestBuyPrices(fixable.map(buildBestBuyUpdate));
    onProgress?.({ done: fixable.length, total: fixable.length });
    const failures = res.lines_in_error > 0
      ? [`${res.lines_in_error} line(s) rejected by Best Buy${res.error_report ? ` — ${res.error_report.slice(0, 300)}` : ''}`]
      : [];
    if (res.still_processing) {
      failures.push('Import still processing on Best Buy — re-run the analysis in a minute to confirm.');
    }
    return { fixed: res.lines_in_error > 0 ? fixable.length - res.lines_in_error : fixable.length, failures };
  }

  let done = 0;
  const failures = [];
  for (const p of fixable) {
    try {
      await pushExpectedPrice(p.sku, p.expected, target);
    } catch (err) {
      failures.push(`${p.sku}: ${err.message}`);
    }
    done += 1;
    onProgress?.({ done, total: fixable.length });
  }
  logActivity({
    action: 'push',
    entityType: 'product',
    target: 'wix',
    summary: `Price alignment: pushed ${fixable.length - failures.length} corrected price${fixable.length - failures.length === 1 ? '' : 's'} to ${cfg.label}`,
    metadata: { site: target, fixed: fixable.length - failures.length, failures: failures.length },
  });
  return { fixed: fixable.length - failures.length, failures };
}
