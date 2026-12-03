import { supabase } from '@/lib/supabase';
import { insertSnapshot } from '@/features/syndication/lib/channels';

// Walmart US Marketplace — STRICTLY READ-ONLY integration. The edge function
// only GETs the seller's items; nothing is ever written to Walmart from
// the PIM.

async function invokeWalmart(body = {}) {
  const { data, error } = await supabase.functions.invoke('walmart-pull-items', { body });
  if (error) {
    let detail = error.message;
    try {
      if (error.context && typeof error.context.text === 'function') {
        const text = await error.context.text();
        try {
          detail = JSON.parse(text).error ?? text;
        } catch {
          detail = text || detail;
        }
      }
    } catch {
      // fall back to error.message
    }
    throw new Error(detail);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

/**
 * Pull the seller's Walmart items and persist a channel_health snapshot
 * (read-only against Walmart; the snapshot lives in our own DB).
 *
 * market 'us': full item list (published/lifecycle/price USD — price is
 * stored for display but never scored against msrp_cad).
 * market 'ca': Walmart's item APIs don't serve the CA catalog; presence
 * comes from the latest MP_INVENTORY feed detail (SKU + ingestion status).
 *
 * `skus` (Canada): the promotion of exactly these products is read now and
 * every other product keeps its last reading — Price Alignment's "Run fresh
 * analysis". → also `read` (the ones read) and `left` (the ones the call had
 * no time for, or Walmart's item list does not hold): ask again for those.
 */
export async function refreshWalmartItems(market = 'us', { skus = null } = {}) {
  const named = market === 'ca' && skus?.length ? [...new Set(skus)] : null;
  const answer = await invokeWalmart(market === 'ca' ? { market: 'ca', ...(named ? { skus: named } : {}) } : {});
  const { total, items } = answer;

  const isCa = market === 'ca';
  const okCount = isCa
    ? items.filter((i) => i.feedStatus === 'SUCCESS').length
    : items.filter((i) => i.published === 'PUBLISHED').length;

  await insertSnapshot({
    channel: isCa ? 'walmart_ca' : 'walmart_us',
    target: 'marketplace.walmartapis.com',
    total,
    in_sync: okCount,
    with_diffs: total - okCount,
    errors: 0,
    partial: false,
    results: items,
  });

  if (!named) return { total, okCount };
  // A function that does not know `skus` yet (an older deploy) read by its
  // own order: what it read of the ones asked is told by the reading's time.
  const since = Date.now() - 3 * 60_000;
  const read = answer.asked_read
    ?? items.filter((i) => named.includes(i.sku) && Date.parse(i.promo_checked_at ?? '') >= since).map((i) => i.sku);
  return { total, okCount, read, left: named.filter((sku) => !read.includes(sku)), unknown: answer.asked_unknown ?? [] };
}
