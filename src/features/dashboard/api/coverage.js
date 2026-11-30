// Listing Health → Coverage: what the view reads besides Listing Health's own
// shared run (computeListingHealth, which the page already has) — the ids and
// page links the PIM keeps for the marketplaces it is not connected to.
// Four light reads, shared for a minute; the rules are in lib/coverage.js.

import { supabase } from '@/lib/supabase';
import { COVERAGE_ALIAS_NAMES, COVERAGE_LINK_RETAILERS, COVERAGE_PAGE_RETAILERS } from '../lib/coverage';

const PAGE = 1000;
const SITES = ['stylish_ca', 'stylish_us', 'azuni_ca']; // the pages whose links the PIM writes and checks

// Every row of a query, page after page (the API returns at most 1,000), in a
// unique order so no row is read twice or skipped.
async function readAll(table, columns, { filter = (q) => q, order }) {
  const out = [];
  for (let from = 0; ; from += PAGE) {
    let q = filter(supabase.from(table).select(columns));
    for (const o of order) q = q.order(o);
    const { data, error } = await q.range(from, from + PAGE - 1);
    if (error) throw error;
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

// The links of `retailers` the PIM keeps, and of those the ones the check
// found broken or opening another product (a link with no such row is fine,
// or waiting for its first check: either way it is not Broken).
function readLinks(retailers) {
  return Promise.all([
    readAll('product_where_to_buy', 'sku, retailer, url', { filter: (q) => q.in('retailer', retailers), order: ['sku', 'retailer'] }),
    readAll('where_to_buy_links', 'id, sku, retailer, url, verdict, sku_check', {
      filter: (q) => q.in('site', SITES).eq('section', 'where_to_buy').in('retailer', retailers).not('url', 'is', null)
        .or('verdict.eq.broken,sku_check.in.(other,variant)'),
      order: ['id'],
    }),
  ]);
}

async function readEvidence(retailers) {
  const [aliases, amazon, [links, linkProblems]] = await Promise.all([
    readAll('product_aliases', 'id, sku, marketplace, alias', { filter: (q) => q.in('marketplace', COVERAGE_ALIAS_NAMES), order: ['id'] }),
    readAll('amazon_links', 'marketplace, sku, seller_sku, asin', { order: ['marketplace', 'sku'] }),
    readLinks(retailers),
  ]);
  return { aliases, amazon, links, linkProblems };
}

const SHARE_MS = 60 * 1000;
let shared = null; // { at, promise }

/**
 * The evidence the view needs: { aliases, amazon, links, linkProblems } — the
 * links only of the marketplaces the PIM is not connected to (their link is a
 * sign of a listing). `fresh` reads again.
 */
export function loadCoverageEvidence({ fresh = false } = {}) {
  if (fresh || !shared || Date.now() - shared.at >= SHARE_MS) {
    const promise = readEvidence(COVERAGE_LINK_RETAILERS);
    shared = { at: Date.now(), promise };
    promise.catch(() => { if (shared?.promise === promise) shared = null; });
  }
  return shared.promise;
}

/** The same with the page links of every marketplace that has one, for the Excel's Page column. */
export const loadCoverageEvidenceForExport = () => readEvidence(COVERAGE_PAGE_RETAILERS);
