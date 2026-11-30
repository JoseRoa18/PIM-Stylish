// Listing Health's marketplaces without a connection (Amazon, Home Depot,
// Rona, Lowe's, Menards, BB&B / Overstock — user, 2026-11-30): what the page
// reads for them. Nothing is read from a store here: the ids and page links
// the PIM keeps, the last reading of each page, our own stock and Price
// Alignment's saved reports — the reads the Coverage view and the Pricing
// page already make, shared with them. The rules are in
// supabase/functions/_shared/listingHealthPages.js (the daily snapshot's too).

import { supabase } from '@/lib/supabase';
import { WIX_SITES } from '@/features/syndication/lib/wixSites';
import { loadCoverageEvidence } from './coverage';
import { buildPageMaps, PAGE_HEALTH_RETAILERS } from '../../../../supabase/functions/_shared/listingHealthPages.js';

// Our units in one country's warehouse (product_inventory: Canada CBG, USA
// ATL). A product Odoo does not track has no row. A failed read leaves the
// country without figures: the stock check then judges every sold-out page,
// as it does for a product that is not tracked.
async function loadStock(market) {
  const { data, error } = await supabase.from('product_inventory').select('sku, available').eq('market', market).order('sku').range(0, 999);
  if (error) return null;
  return new Map((data ?? []).map((r) => [r.sku, Number(r.available) || 0]));
}

/**
 * The maps buildListingHealthData takes as `pageMaps` — or null when they
 * could not be read, and those marketplaces are then not scored at all.
 * @param products the catalog rows ([{ sku }])
 */
export async function loadPageMaps(products) {
  try {
    // Loaded here, not at the top: the Pricing code is not part of the
    // Dashboard's first load. The report is the Pricing page's own.
    const [{ pageReadings, latestReport }, { alignTargets }] = await Promise.all([
      import('@/features/pricing/api/expectedPrices'),
      import('../../../../supabase/functions/_shared/priceAlignmentReport.js'),
    ]);
    const targets = alignTargets(WIX_SITES);
    const [evidence, readings, ca, us, ...reports] = await Promise.all([
      loadCoverageEvidence(),
      pageReadings(),
      loadStock('ca'),
      loadStock('us'),
      // A store's report failing leaves its price unjudged, nothing else.
      ...PAGE_HEALTH_RETAILERS.map((retailer) => latestReport(targets[retailer]).catch(() => null)),
    ]);
    return buildPageMaps({
      products,
      aliases: evidence.aliases,
      amazon: evidence.amazon,
      links: evidence.links,
      readings: readings.filter((r) => PAGE_HEALTH_RETAILERS.includes(r.retailer)),
      reports: Object.fromEntries(PAGE_HEALTH_RETAILERS.map((retailer, i) => [retailer, reports[i]])),
      stock: { ca, us },
    });
  } catch {
    return null;
  }
}
