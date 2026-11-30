import { priceOff } from './priceTolerance.js';
import { linkedStores, readStores, downStores, wrongStores, pricedStores, stockStores } from './listingHealthPages.js';

/**
 * Listing Health — multi-marketplace readiness scoring.
 *
 * CANONICAL implementation, shared by two runtimes:
 *   - the browser app (src/features/dashboard/lib/listingHealth.js re-exports
 *     this file — do NOT fork the scoring logic there)
 *   - the `health-refresh` edge function (scheduled twice a day)
 * Keep this file pure JS — its only imports are other pure shared modules
 * (priceTolerance.js, listingHealthPages.js → pageStores.js), which a deploy
 * of a function that scores uploads with it.
 *
 * Each marketplace has:
 *   - its own list of checks with weights & severities
 *   - its own data source (live Wix cache, PIM, etc.)
 *
 * Score = (sum of passed weights / total weight) × 100.
 *
 * Severities:
 *   - critical: blocks a usable listing
 *   - major: required for a complete listing
 *   - minor: recommended for quality
 */

// ===================== Field checkers =====================

const hasText = (v) => typeof v === 'string' && v.trim().length > 0;
const hasNumber = (v) => typeof v === 'number' && Number.isFinite(v);
const hasArray = (v, min = 1) => Array.isArray(v) && v.length >= min;
const hasDims = (v) => v && typeof v === 'object' &&
  Object.values(v).some((x) => hasNumber(x));

function attr(product, key) {
  return product?.attributes?.[key] ?? null;
}

function countImages(media) {
  if (!Array.isArray(media)) return 0;
  return media.filter((m) => m.media_type === 'image').length;
}

function hasPrimaryImage(media) {
  if (!Array.isArray(media)) return false;
  return media.some((m) => m.is_primary && m.media_type === 'image');
}

// Wix-site section check against the snapshot's section-title fingerprint.
// Unknown (no snapshot / pre-fingerprint snapshot / unlinked) ≠ fail.
function wsSection(product, pattern) {
  const s = product._wixSite;
  if (!s || !Array.isArray(s.section_titles)) return true;
  return s.section_titles.some((t) => pattern.test(t));
}

function hasInfoSection(product, pattern) {
  const sections = product.additional_info_sections;
  if (!Array.isArray(sections) || sections.length === 0) return false;
  return sections.some((s) => {
    if (!s) return false;
    const title = (s.title ?? '').toString();
    const desc = (s.description ?? '').toString();
    return pattern.test(title) || (pattern.test(desc) && hasText(desc));
  });
}

// ===================== Shared field library =====================

const FIELDS = {
  sku: { label: 'SKU', check: (p) => hasText(p.sku) },
  product_name: { label: 'Product Name', check: (p) => hasText(p.model_name) && p.model_name.trim().length >= 10 },
  brand: { label: 'Brand', check: (p) => hasText(p.brand) },
  description: { label: 'Description', check: (p) => hasText(p.description) && p.description.length > 100 },
  price: { label: 'Price', check: (p) => hasNumber(p.msrp_cad) && p.msrp_cad > 0 },
  // Dealer costs are per channel group since 2026-08-12; having either
  // Canadian cost list counts as "has cost data".
  dealer_cost: { label: 'Dealer Cost', check: (p) => (hasNumber(p.cost_cad_rona_hd) && p.cost_cad_rona_hd > 0) || (hasNumber(p.cost_cad_wayfair_sod) && p.cost_cad_wayfair_sod > 0) },
  shipping_weight: { label: 'Shipping Weight', check: (p) => hasNumber(p.shipping_weight_lb) && p.shipping_weight_lb > 0 },
  material: { label: 'Material', check: (p) => hasText(p.material) },
  finish: { label: 'Finish', check: (p) => hasText(p.finish) },
  upc: { label: 'UPC', check: (p) => hasText(attr(p, 'upc')) },
  manufacturer: { label: 'Manufacturer', check: (p) => hasText(attr(p, 'manufacturer')) },
  warranty: { label: 'Warranty', check: (p) => hasText(attr(p, 'warranty')) },
  country_of_origin: { label: 'Country of Origin', check: (p) => hasText(attr(p, 'country_of_origin')) },
  hs_code: { label: 'HS Code', check: (p) => hasText(attr(p, 'hs_code')) },
  installation_type: { label: 'Installation Type', check: (p) => hasText(attr(p, 'installation_type')) || hasArray(attr(p, 'installation_type')) },
  // Sink-only specs: pass (not applicable) for faucets/accessories — an
  // accessory shouldn't lose points for having no gauge or bowls.
  gauge: {
    label: 'Gauge',
    // Gauge is sheet-metal thickness — only metal sinks carry it. Granite
    // composite, fireclay and porcelain sinks legitimately have none, so the
    // check applies only when the material says stainless/steel/copper.
    // (A metal sink with no material set is caught by the Material check.)
    check: (p) => {
      if (!/sink/.test(p.category ?? '')) return true;
      const material = `${p.material ?? ''} ${attr(p, 'material') ?? ''}`;
      if (!/stainless|steel|copper|metal/i.test(material)) return true;
      return hasText(attr(p, 'gauge')) || hasNumber(attr(p, 'gauge'));
    },
  },
  number_of_bowls: {
    label: 'Number of Bowls',
    check: (p) => !/sink/.test(p.category ?? '') || hasNumber(attr(p, 'number_of_bowls')),
  },
  // Faucets carry their dimensions as spout/height attributes, not the
  // external length×width box — accept either shape of dimensional data.
  external_dimensions: {
    label: 'External Dimensions',
    check: (p) =>
      // every faucet category (categories.js; this file stays import-free)
      /faucet|pot_filler|cold_water_tap/.test(p.category ?? '')
        ? hasNumber(attr(p, 'faucet_height_in')) || hasNumber(attr(p, 'spout_height_in')) || hasDims(attr(p, 'external_dimensions_in'))
        : hasDims(attr(p, 'external_dimensions_in')),
  },
  shipping_dimensions: { label: 'Shipping Dimensions', check: (p) => hasDims(attr(p, 'shipping_dimensions_in')) },
  bullet_points: { label: 'Bullet Points', check: (p) => hasArray(attr(p, 'bullet_points'), 4) },
  primary_image: { label: 'Primary Image', check: (p) => hasPrimaryImage(p._media) },
  multiple_images: { label: '5+ Images', check: (p) => countImages(p._media) >= 5 },
  linked_to_wix: { label: 'Linked to Wix', check: (p) => hasText(p.wix_product_id) },
  linked_to_wayfair: { label: 'Linked to Wayfair', check: (p) => hasText(p.wayfair_item_group_id) },
  linked_to_wayfair_usa: { label: 'Linked to Wayfair USA', check: (p) => hasText(p.wayfair_usa_item_group_id) },
  // Channel titles come from the marketing title, not the short internal
  // model name ("Topaz") — that's what pushes/exports actually send.
  marketing_title: {
    label: 'Marketing Title',
    check: (p) => hasText(attr(p, 'general_title_en')) && attr(p, 'general_title_en').trim().length >= 10,
  },
  // Spec-attribute sync per the latest Wayfair audit snapshot (the audit
  // covers the whole catalog — every category against its own Wayfair class):
  //   _wayfairAudit === undefined → no audit has run yet (unknown ≠ fail)
  //   _wayfairAudit === null      → audited run, but this SKU wasn't audited:
  //                                 fail only if it claims a Wayfair link —
  //                                 unlinked products are already flagged by
  //                                 "Linked to Wayfair", no double penalty.
  //   { changed }                 → audited; in sync when changed === 0
  wayfair_specs_synced: {
    label: 'Spec Attributes in Sync',
    check: (p) => {
      if (p._wayfairAudit === undefined) return true;
      if (p._wayfairAudit === null) return !hasText(p.wayfair_item_group_id);
      return p._wayfairAudit.changed === 0;
    },
  },
  // Same rule against the USA supplier's audit (channel wayfair_usa).
  wayfair_usa_specs_synced: {
    label: 'Spec Attributes in Sync',
    check: (p) => {
      if (p._wayfairAudit === undefined) return true;
      if (p._wayfairAudit === null) return !hasText(p.wayfair_usa_item_group_id);
      return p._wayfairAudit.changed === 0;
    },
  },
  // Best Buy offer checks — fed by the read-only offers snapshot.
  //   _bbOffer === undefined → no snapshot yet (unknown ≠ fail)
  //   _bbOffer === null      → snapshot exists, product has no offer
  //   { price, quantity, active, msrp } → live offer data
  listed_on_bestbuy: {
    label: 'Listed on Best Buy',
    check: (p) => p._bbOffer === undefined || p._bbOffer != null,
  },
  bb_offer_active: {
    label: 'Offer Active',
    check: (p) => !p._bbOffer || p._bbOffer.active === true,
  },
  bb_in_stock: {
    label: 'In Stock',
    check: (p) => !p._bbOffer || (p._bbOffer.quantity ?? 0) > 0,
  },
  // Best Buy sells at MAP CAD, within Price Alignment's margin. A promotion
  // goes as a discount: Mirakl's `price` is then the discounted one and
  // `origin_price` the offer's own, which is what stays at MAP. It was
  // measured against the MSRP until 2026-11-10, failing almost every offer.
  bb_price_matches: {
    label: 'Price Matches PIM MAP',
    check: (p) => {
      const o = p._bbOffer;
      const base = o?.origin_price ?? o?.price;
      if (!o || base == null || o.map == null) return true;
      return !priceOff(Number(base), Number(o.map));
    },
  },
  // Walmart US item checks — fed by the read-only items snapshot.
  // Same undefined/null/object semantics as _bbOffer. Prices are USD and the
  // PIM only holds CAD MSRPs, so price is informational, never scored.
  listed_on_walmart: {
    label: 'Listed on Walmart',
    check: (p) => p._wmItem === undefined || p._wmItem != null,
  },
  wm_published: {
    label: 'Published',
    check: (p) => !p._wmItem || p._wmItem.published === 'PUBLISHED',
  },
  wm_lifecycle_active: {
    label: 'Lifecycle Active',
    check: (p) => !p._wmItem || !p._wmItem.lifecycle || p._wmItem.lifecycle === 'ACTIVE',
  },
  visible_online: { label: 'Visible Online', check: (p) => p.visible_online === true },
  // A marketplace the PIM is not connected to (Amazon, Home Depot, Rona,
  // Lowe's, Menards, BB&B / Overstock — user, 2026-11-30): what the PIM knows
  // of the product there, built by listingHealthPages.js's buildPageMaps.
  //   _page === undefined → not loaded (unknown ≠ fail)
  //   _page === null      → nothing known of the product there: not listed
  //   { listed, stores }  → its id / page link, and what each page showed
  // A check about the page applies only where a page was read, so a product
  // listed by its id alone fails "Page Link in the PIM" and nothing else.
  pg_listed: {
    label: 'Listed on the Marketplace',
    check: (p) => p._page === undefined || p._page?.listed === true,
  },
  pg_link: {
    label: 'Page Link in the PIM',
    applies: (p) => p._page != null,
    check: (p) => linkedStores(p._page).length > 0,
  },
  pg_page_opens: {
    label: 'Page Opens',
    applies: (p) => readStores(p._page).length > 0,
    check: (p) => downStores(p._page).length === 0,
  },
  pg_right_product: {
    label: 'Page Shows This Product',
    applies: (p) => readStores(p._page).some((s) => !s.broken || s.wrong),
    check: (p) => wrongStores(p._page).length === 0,
  },
  // Price Alignment's own verdict of the page (the Pricing page's report).
  pg_price_aligned: {
    label: 'Price at Expected',
    applies: (p) => pricedStores(p._page).length > 0,
    check: (p) => !pricedStores(p._page).some((s) => s.priceStatus === 'problem'),
  },
  // Sold out there while we have units; with none in our warehouse it is not judged.
  pg_in_stock: {
    label: 'In Stock on the Store',
    applies: (p) => stockStores(p._page).length > 0,
    check: (p) => !stockStores(p._page).some((s) => s.inStock === false),
  },
  // The price the marketplace is expected at (Price Alignment's regular price).
  map_cad: { label: 'MAP (CAD)', check: (p) => Number(p.map_cad) > 0 },
  map_usd: { label: 'MAP (USD)', check: (p) => Number(p.map_usd) > 0 },
  // Wix-site checks — fed by each site's channel_health snapshot (compact
  // content fingerprint written by wix-pull-catalog). Same semantics as
  // _bbOffer: undefined → no snapshot yet (unknown ≠ fail); null → the site
  // snapshot exists but this SKU isn't linked there; object → live listing.
  ws_listed: {
    label: 'Listed on the site',
    check: (p) => p._wixSite === undefined || p._wixSite != null,
  },
  ws_live: {
    label: 'Visible in the store',
    check: (p) => !p._wixSite || p._wixSite.state === 'live',
  },
  ws_name: {
    label: 'Product Name',
    check: (p) => !p._wixSite || (hasText(p._wixSite.name) && p._wixSite.name.trim().length >= 10),
  },
  ws_price: {
    label: 'Price Set',
    check: (p) => !p._wixSite || (hasNumber(p._wixSite.price) && p._wixSite.price > 0),
  },
  ws_price_aligned: {
    label: 'Price at Expected',
    check: (p) => !p._wixSite || p._wixSite.price_diff !== true,
  },
  ws_description: {
    label: 'Description',
    // Older snapshots predate the content fingerprint — unknown ≠ fail.
    check: (p) => !p._wixSite || p._wixSite.description_length == null || p._wixSite.description_length > 100,
  },
  ws_main_image: {
    label: 'Main Image',
    check: (p) => !p._wixSite || p._wixSite.has_main_image !== false,
  },
  ws_images: {
    label: '5+ Images',
    check: (p) => !p._wixSite || p._wixSite.image_count == null || p._wixSite.image_count >= 5,
  },
  ws_section_dimensions: {
    label: 'Dimensions Tab',
    check: (p) => wsSection(p, /dimension|size|measurement/i),
  },
  ws_section_documents: {
    label: 'Documents to Download Tab',
    check: (p) => wsSection(p, /document|download|spec sheet|manual|installation/i),
  },
  ws_section_features: {
    label: 'Features Tab',
    check: (p) => wsSection(p, /feature|highlight|benefit/i),
  },
  // The pages whose WHERE TO BUY the PIM writes (Stylish, Azuni): the section
  // must be there while the PIM has links to show for the product, and is
  // not measured without one (user, 2026-11-04: "si no hay link, no hay where
  // to buy"). `_wtbExpected` is set by the caller that knows the links (the
  // product page's store card); unknown = not measured.
  ws_section_where_to_buy: {
    label: 'Where to Buy Tab',
    applies: (p) => p._wtbExpected === true,
    check: (p) => wsSection(p, /where\s*to\s*buy/i),
  },
  section_dimensions: { label: 'Dimensions Tab', check: (p) => hasInfoSection(p, /dimension|size|measurement/i) },
  section_documents: { label: 'Documents to Download Tab', check: (p) => hasInfoSection(p, /document|download|spec sheet|manual|installation/i) },
  section_features: { label: 'Features Tab', check: (p) => hasInfoSection(p, /feature|highlight|benefit/i) },
  section_accessories: { label: 'Recommended Accessories Tab', check: (p) => hasInfoSection(p, /accessor|recommend|companion|compatible/i) },
};

// ===================== Marketplace definitions =====================

export const MARKETPLACES = {
  wix: {
    key: 'wix',
    label: 'Sinks Direct Canada',
    subtitle: 'Wix Stores',
    dataSource: 'wix_cache',
    connectionType: 'api',
    requiresLink: true,
    checks: [
      { field: 'linked_to_wix', category: 'Identity', weight: 15, severity: 'critical' },
      { field: 'product_name', category: 'Identity', weight: 10, severity: 'critical' },
      { field: 'price', category: 'Pricing', weight: 10, severity: 'critical' },
      { field: 'description', category: 'Description', weight: 12, severity: 'critical' },
      { field: 'primary_image', category: 'Images', weight: 10, severity: 'critical' },
      { field: 'multiple_images', category: 'Images', weight: 5, severity: 'minor' },
      { field: 'section_dimensions', category: 'Info Tabs', weight: 8, severity: 'major' },
      { field: 'section_documents', category: 'Info Tabs', weight: 8, severity: 'major' },
      { field: 'section_features', category: 'Info Tabs', weight: 8, severity: 'major' },
      { field: 'section_accessories', category: 'Info Tabs', weight: 6, severity: 'minor' },
    ],
  },
  // The three other Wix sites are scored from their channel_health snapshots
  // (compact content fingerprint per listing — no per-product cache needed).
  // Wording/weights mirror the SinksDirect CA card, minus the accessories tab
  // (only the CA store curates one) and plus price alignment, which the
  // snapshot already knows.
  wix_sinksdirect_us: {
    key: 'wix_sinksdirect_us',
    label: 'Sinks Direct USA',
    subtitle: 'Wix Stores',
    dataSource: 'wix_site',
    connectionType: 'api',
    requiresLink: true,
    linkField: 'ws_listed',
    checks: [
      { field: 'ws_listed', category: 'Identity', weight: 15, severity: 'critical' },
      { field: 'ws_live', category: 'Identity', weight: 8, severity: 'major', needsLink: true },
      { field: 'ws_name', category: 'Identity', weight: 8, severity: 'critical', needsLink: true },
      { field: 'ws_price', category: 'Pricing', weight: 10, severity: 'critical', needsLink: true },
      { field: 'ws_price_aligned', category: 'Pricing', weight: 8, severity: 'major', needsLink: true },
      { field: 'ws_description', category: 'Description', weight: 12, severity: 'critical', needsLink: true },
      { field: 'ws_main_image', category: 'Images', weight: 10, severity: 'critical', needsLink: true },
      { field: 'ws_images', category: 'Images', weight: 5, severity: 'minor', needsLink: true },
      { field: 'ws_section_dimensions', category: 'Info Tabs', weight: 8, severity: 'major', needsLink: true },
      { field: 'ws_section_documents', category: 'Info Tabs', weight: 8, severity: 'major', needsLink: true },
      { field: 'ws_section_features', category: 'Info Tabs', weight: 8, severity: 'major', needsLink: true },
    ],
  },
  wix_stylish_ca: {
    key: 'wix_stylish_ca',
    excludedBrands: ['azuni'],
    label: 'Stylish Canada',
    subtitle: 'Wix Stores',
    dataSource: 'wix_site',
    connectionType: 'api',
    requiresLink: true,
    linkField: 'ws_listed',
    checks: [
      { field: 'ws_listed', category: 'Identity', weight: 15, severity: 'critical' },
      { field: 'ws_live', category: 'Identity', weight: 8, severity: 'major', needsLink: true },
      { field: 'ws_name', category: 'Identity', weight: 8, severity: 'critical', needsLink: true },
      { field: 'ws_price', category: 'Pricing', weight: 10, severity: 'critical', needsLink: true },
      { field: 'ws_price_aligned', category: 'Pricing', weight: 8, severity: 'major', needsLink: true },
      { field: 'ws_description', category: 'Description', weight: 12, severity: 'critical', needsLink: true },
      { field: 'ws_main_image', category: 'Images', weight: 10, severity: 'critical', needsLink: true },
      { field: 'ws_images', category: 'Images', weight: 5, severity: 'minor', needsLink: true },
      { field: 'ws_section_dimensions', category: 'Info Tabs', weight: 8, severity: 'major', needsLink: true },
      { field: 'ws_section_documents', category: 'Info Tabs', weight: 8, severity: 'major', needsLink: true },
      { field: 'ws_section_features', category: 'Info Tabs', weight: 8, severity: 'major', needsLink: true },
      { field: 'ws_section_where_to_buy', category: 'Info Tabs', weight: 8, severity: 'major', needsLink: true },
    ],
  },
  wix_stylish_us: {
    key: 'wix_stylish_us',
    excludedBrands: ['azuni'],
    label: 'Stylish USA',
    subtitle: 'Wix Stores',
    dataSource: 'wix_site',
    connectionType: 'api',
    requiresLink: true,
    linkField: 'ws_listed',
    checks: [
      { field: 'ws_listed', category: 'Identity', weight: 15, severity: 'critical' },
      { field: 'ws_live', category: 'Identity', weight: 8, severity: 'major', needsLink: true },
      { field: 'ws_name', category: 'Identity', weight: 8, severity: 'critical', needsLink: true },
      { field: 'ws_price', category: 'Pricing', weight: 10, severity: 'critical', needsLink: true },
      { field: 'ws_price_aligned', category: 'Pricing', weight: 8, severity: 'major', needsLink: true },
      { field: 'ws_description', category: 'Description', weight: 12, severity: 'critical', needsLink: true },
      { field: 'ws_main_image', category: 'Images', weight: 10, severity: 'critical', needsLink: true },
      { field: 'ws_images', category: 'Images', weight: 5, severity: 'minor', needsLink: true },
      { field: 'ws_section_dimensions', category: 'Info Tabs', weight: 8, severity: 'major', needsLink: true },
      { field: 'ws_section_documents', category: 'Info Tabs', weight: 8, severity: 'major', needsLink: true },
      { field: 'ws_section_features', category: 'Info Tabs', weight: 8, severity: 'major', needsLink: true },
      { field: 'ws_section_where_to_buy', category: 'Info Tabs', weight: 8, severity: 'major', needsLink: true },
    ],
  },
  // The Azuni brand store: only Azuni products belong to it.
  wix_azuni_ca: {
    key: 'wix_azuni_ca',
    onlyBrands: ['azuni'],
    label: 'Azuni Canada',
    subtitle: 'Wix Stores',
    dataSource: 'wix_site',
    connectionType: 'api',
    requiresLink: true,
    linkField: 'ws_listed',
    checks: [
      { field: 'ws_listed', category: 'Identity', weight: 15, severity: 'critical' },
      { field: 'ws_live', category: 'Identity', weight: 8, severity: 'major', needsLink: true },
      { field: 'ws_name', category: 'Identity', weight: 8, severity: 'critical', needsLink: true },
      { field: 'ws_price', category: 'Pricing', weight: 10, severity: 'critical', needsLink: true },
      { field: 'ws_price_aligned', category: 'Pricing', weight: 8, severity: 'major', needsLink: true },
      { field: 'ws_description', category: 'Description', weight: 12, severity: 'critical', needsLink: true },
      { field: 'ws_main_image', category: 'Images', weight: 10, severity: 'critical', needsLink: true },
      { field: 'ws_images', category: 'Images', weight: 5, severity: 'minor', needsLink: true },
      { field: 'ws_section_dimensions', category: 'Info Tabs', weight: 8, severity: 'major', needsLink: true },
      { field: 'ws_section_documents', category: 'Info Tabs', weight: 8, severity: 'major', needsLink: true },
      { field: 'ws_section_features', category: 'Info Tabs', weight: 8, severity: 'major', needsLink: true },
      { field: 'ws_section_where_to_buy', category: 'Info Tabs', weight: 8, severity: 'major', needsLink: true },
    ],
  },
  wayfair: {
    key: 'wayfair',
    // The Canadian supplier (31948): audit channel 'wayfair', ids in
    // wayfair_item_group_id. The USA supplier is the next entry.
    label: 'Wayfair Canada',
    subtitle: 'Product Catalog API',
    dataSource: 'wayfair',
    connectionType: 'api',
    requiresLink: true,
    linkField: 'linked_to_wayfair',
    checks: [
      { field: 'linked_to_wayfair', category: 'Identity', weight: 14, severity: 'critical' },
      { field: 'marketing_title', category: 'Identity', weight: 8, severity: 'critical' },
      { field: 'upc', category: 'Identity', weight: 6, severity: 'major' },
      { field: 'description', category: 'Content', weight: 10, severity: 'critical' },
      { field: 'bullet_points', category: 'Content', weight: 8, severity: 'major' },
      { field: 'warranty', category: 'Content', weight: 4, severity: 'minor' },
      { field: 'primary_image', category: 'Images', weight: 10, severity: 'critical' },
      { field: 'multiple_images', category: 'Images', weight: 5, severity: 'minor' },
      { field: 'external_dimensions', category: 'Specs', weight: 8, severity: 'critical' },
      { field: 'material', category: 'Specs', weight: 4, severity: 'major' },
      { field: 'finish', category: 'Specs', weight: 4, severity: 'major' },
      { field: 'gauge', category: 'Specs', weight: 3, severity: 'minor' },
      { field: 'number_of_bowls', category: 'Specs', weight: 3, severity: 'minor' },
      { field: 'shipping_weight', category: 'Shipping', weight: 5, severity: 'major' },
      { field: 'wayfair_specs_synced', category: 'Channel Sync', weight: 12, severity: 'major', needsLink: true },
    ],
  },
  wayfair_usa: {
    key: 'wayfair_usa',
    // The USA supplier (StylishUSAInc, 36896): its own audit channel and
    // its own listing ids.
    label: 'Wayfair USA',
    subtitle: 'Product Catalog API',
    dataSource: 'wayfair_usa',
    connectionType: 'api',
    requiresLink: true,
    linkField: 'linked_to_wayfair_usa',
    checks: [
      { field: 'linked_to_wayfair_usa', category: 'Identity', weight: 14, severity: 'critical' },
      { field: 'marketing_title', category: 'Identity', weight: 8, severity: 'critical' },
      { field: 'upc', category: 'Identity', weight: 6, severity: 'major' },
      { field: 'description', category: 'Content', weight: 10, severity: 'critical' },
      { field: 'bullet_points', category: 'Content', weight: 8, severity: 'major' },
      { field: 'warranty', category: 'Content', weight: 4, severity: 'minor' },
      { field: 'primary_image', category: 'Images', weight: 10, severity: 'critical' },
      { field: 'multiple_images', category: 'Images', weight: 5, severity: 'minor' },
      { field: 'external_dimensions', category: 'Specs', weight: 8, severity: 'critical' },
      { field: 'material', category: 'Specs', weight: 4, severity: 'major' },
      { field: 'finish', category: 'Specs', weight: 4, severity: 'major' },
      { field: 'gauge', category: 'Specs', weight: 3, severity: 'minor' },
      { field: 'number_of_bowls', category: 'Specs', weight: 3, severity: 'minor' },
      { field: 'shipping_weight', category: 'Shipping', weight: 5, severity: 'major' },
      { field: 'wayfair_usa_specs_synced', category: 'Channel Sync', weight: 12, severity: 'major', needsLink: true },
    ],
  },
  bestbuy: {
    key: 'bestbuy',
    label: 'Best Buy Canada',
    subtitle: 'Mirakl marketplace (read-only)',
    dataSource: 'bestbuy',
    connectionType: 'api',
    requiresLink: true,
    linkField: 'listed_on_bestbuy',
    checks: [
      { field: 'listed_on_bestbuy', category: 'Offer', weight: 15, severity: 'critical' },
      { field: 'bb_offer_active', category: 'Offer', weight: 8, severity: 'critical', needsLink: true },
      { field: 'bb_in_stock', category: 'Offer', weight: 8, severity: 'major', needsLink: true },
      { field: 'bb_price_matches', category: 'Offer', weight: 10, severity: 'major', needsLink: true },
      { field: 'marketing_title', category: 'Identity', weight: 8, severity: 'critical' },
      { field: 'upc', category: 'Identity', weight: 6, severity: 'major' },
      { field: 'description', category: 'Content', weight: 10, severity: 'critical' },
      { field: 'bullet_points', category: 'Content', weight: 6, severity: 'major' },
      { field: 'primary_image', category: 'Images', weight: 10, severity: 'critical' },
      { field: 'multiple_images', category: 'Images', weight: 4, severity: 'minor' },
      { field: 'price', category: 'Pricing', weight: 8, severity: 'critical' },
      { field: 'external_dimensions', category: 'Specs', weight: 6, severity: 'major' },
      { field: 'shipping_weight', category: 'Shipping', weight: 4, severity: 'minor' },
    ],
  },
  walmart_us: {
    key: 'walmart_us',
    label: 'Walmart US',
    subtitle: 'Marketplace API (read-only)',
    dataSource: 'walmart_us',
    connectionType: 'api',
    requiresLink: true,
    linkField: 'listed_on_walmart',
    checks: [
      { field: 'listed_on_walmart', category: 'Listing', weight: 15, severity: 'critical' },
      { field: 'wm_published', category: 'Listing', weight: 12, severity: 'critical', needsLink: true },
      { field: 'wm_lifecycle_active', category: 'Listing', weight: 6, severity: 'major', needsLink: true },
      { field: 'marketing_title', category: 'Identity', weight: 8, severity: 'critical' },
      { field: 'upc', category: 'Identity', weight: 6, severity: 'major' },
      { field: 'description', category: 'Content', weight: 10, severity: 'critical' },
      { field: 'bullet_points', category: 'Content', weight: 6, severity: 'major' },
      { field: 'primary_image', category: 'Images', weight: 10, severity: 'critical' },
      { field: 'multiple_images', category: 'Images', weight: 4, severity: 'minor' },
      { field: 'external_dimensions', category: 'Specs', weight: 6, severity: 'major' },
      { field: 'shipping_weight', category: 'Shipping', weight: 4, severity: 'minor' },
    ],
  },
  walmart_ca: {
    key: 'walmart_ca',
    label: 'Walmart CA',
    subtitle: 'Presence via inventory feed (read-only)',
    dataSource: 'walmart_ca',
    connectionType: 'api',
    requiresLink: true,
    // Walmart's item APIs don't serve the CA catalog — presence comes from
    // the daily MP_INVENTORY feed, so only listed/readiness can be scored.
    checks: [
      { field: 'listed_on_walmart', category: 'Listing', weight: 18, severity: 'critical' },
      { field: 'marketing_title', category: 'Identity', weight: 8, severity: 'critical' },
      { field: 'upc', category: 'Identity', weight: 6, severity: 'major' },
      { field: 'description', category: 'Content', weight: 10, severity: 'critical' },
      { field: 'bullet_points', category: 'Content', weight: 6, severity: 'major' },
      { field: 'primary_image', category: 'Images', weight: 10, severity: 'critical' },
      { field: 'multiple_images', category: 'Images', weight: 4, severity: 'minor' },
      { field: 'price', category: 'Pricing', weight: 8, severity: 'critical' },
      { field: 'external_dimensions', category: 'Specs', weight: 6, severity: 'major' },
      { field: 'shipping_weight', category: 'Shipping', weight: 4, severity: 'minor' },
    ],
  },
  // The marketplaces the PIM is not connected to (user, 2026-11-30: "podemos
  // agregar absolutamente todos los demás marketplaces" — the store + the
  // PIM's data). Nothing of a listing's content can be read there, so a
  // listing is scored on what its page showed (Listing, Store page) and on the
  // PIM having what the marketplace asks for (PIM data) — pageMarketplace below.
  amazon_ca: pageMarketplace('amazon_ca', 'Amazon Canada', 'map_cad'),
  amazon_us: pageMarketplace('amazon_us', 'Amazon USA', 'map_usd'),
  homedepot_ca: pageMarketplace('homedepot_ca', 'Home Depot Canada', 'map_cad'),
  homedepot_us: pageMarketplace('homedepot_us', 'Home Depot USA', 'map_usd'),
  rona: pageMarketplace('rona', 'Rona', 'map_cad'),
  lowes_us: pageMarketplace('lowes_us', "Lowe's", 'map_usd'),
  menards: pageMarketplace('menards', 'Menards', 'map_usd'),
  // Until 2026-11-30 a template-readiness definition that was never scored.
  bbb: pageMarketplace('bbb', 'BB&B / Overstock', 'map_usd'),
};

// A marketplace read from its store pages. `category` says where each check
// looks, so nobody reads a PIM gap as something missing on the store (the
// team's note of 2026-11-26): Listing = the id or page link the PIM holds,
// Store page = what the page showed, PIM data = the PIM's own fields.
function pageMarketplace(key, label, mapField) {
  return {
    key,
    label,
    subtitle: 'Read from the store pages',
    dataSource: 'page',
    connectionType: 'page',
    requiresLink: true,
    linkField: 'pg_listed',
    checks: [
      { field: 'pg_listed', category: 'Listing', weight: 15, severity: 'critical' },
      { field: 'pg_link', category: 'Listing', weight: 5, severity: 'major', needsLink: true },
      { field: 'pg_page_opens', category: 'Store page', weight: 10, severity: 'critical', needsLink: true },
      { field: 'pg_right_product', category: 'Store page', weight: 8, severity: 'critical', needsLink: true },
      { field: 'pg_price_aligned', category: 'Store page', weight: 10, severity: 'major', needsLink: true },
      { field: 'pg_in_stock', category: 'Store page', weight: 8, severity: 'major', needsLink: true },
      { field: 'marketing_title', category: 'PIM data', weight: 8, severity: 'critical' },
      { field: 'upc', category: 'PIM data', weight: 6, severity: 'major' },
      { field: 'description', category: 'PIM data', weight: 10, severity: 'critical' },
      { field: 'bullet_points', category: 'PIM data', weight: 6, severity: 'major' },
      { field: 'primary_image', category: 'PIM data', weight: 10, severity: 'critical' },
      { field: 'multiple_images', category: 'PIM data', weight: 4, severity: 'minor' },
      { field: mapField, category: 'PIM data', weight: 8, severity: 'critical' },
      { field: 'external_dimensions', category: 'PIM data', weight: 6, severity: 'major' },
      { field: 'shipping_weight', category: 'PIM data', weight: 4, severity: 'minor' },
    ],
  };
}

export const MARKETPLACE_KEYS = Object.keys(MARKETPLACES);

// The marketplaces with a live connection (an API the PIM reads).
export const API_MARKETPLACE_KEYS = MARKETPLACE_KEYS.filter(
  (k) => MARKETPLACES[k].connectionType === 'api',
);
// Every marketplace Listing Health scores: those, and the ones read from
// their store pages.
export const SCORED_MARKETPLACE_KEYS = MARKETPLACE_KEYS.filter(
  (k) => MARKETPLACES[k].connectionType === 'api' || MARKETPLACES[k].connectionType === 'page',
);

// Where each one sits on the screens (user, 2026-11-30: "todo lo de Wix
// separado", then the marketplaces in this order): our own Wix stores apart
// from the marketplaces, each under its country. `name` is the short name
// shown beside the country's.
export const HEALTH_GROUPS = [
  {
    key: 'wix',
    label: 'Wix stores',
    items: [
      { key: 'wix', name: 'Sinks Direct', market: 'ca' },
      { key: 'wix_stylish_ca', name: 'Stylish', market: 'ca' },
      { key: 'wix_azuni_ca', name: 'Azuni', market: 'ca' },
      { key: 'wix_sinksdirect_us', name: 'Sinks Direct', market: 'us' },
      { key: 'wix_stylish_us', name: 'Stylish', market: 'us' },
    ],
  },
  {
    key: 'marketplaces',
    label: 'Marketplaces',
    items: [
      { key: 'bestbuy', name: 'Best Buy', market: 'ca' },
      { key: 'walmart_ca', name: 'Walmart', market: 'ca' },
      { key: 'amazon_ca', name: 'Amazon', market: 'ca' },
      { key: 'homedepot_ca', name: 'Home Depot', market: 'ca' },
      { key: 'rona', name: 'Rona', market: 'ca' },
      { key: 'wayfair', name: 'Wayfair', market: 'ca' },
      { key: 'walmart_us', name: 'Walmart', market: 'us' },
      { key: 'amazon_us', name: 'Amazon', market: 'us' },
      { key: 'homedepot_us', name: 'Home Depot', market: 'us' },
      { key: 'lowes_us', name: "Lowe's", market: 'us' },
      { key: 'menards', name: 'Menards', market: 'us' },
      { key: 'bbb', name: 'BB&B / Overstock', market: 'us' },
      { key: 'wayfair_usa', name: 'Wayfair', market: 'us' },
    ],
  },
];
/** Every scored marketplace in the screens' order: the Wix stores, then the marketplaces. */
export const HEALTH_ORDER = HEALTH_GROUPS.flatMap((g) => g.items.map((i) => i.key));

// The rule for the excluded products (user, 2026-11-30: "Regla para los
// excluidos para Best Buy, Walmart Canada. Para USA es Walmart y Menards" —
// asked: "No cuenta como faltante", "Solo en esos cuatro"). A product switched
// off for one of these marketplaces (the product's Excluded marketplaces
// switch, products.channel_exclusions — here the switch's key is the
// marketplace's own) and NOT listed there is not scored there: nothing is sent
// to that marketplace for it, so its missing listing is the plan, not a gap.
// One that IS listed there although it is switched off is still scored — its
// listing is live. On every other marketplace a switched-off product keeps
// counting as not listed.
export const SWITCHED_OFF_LEFT_OUT = ['bestbuy', 'walmart_ca', 'walmart_us', 'menards'];
export const leavesOutSwitchedOff = (marketplace) => SWITCHED_OFF_LEFT_OUT.includes(marketplace);
/** Is the product switched off for a marketplace that leaves such products out of its score? */
export const isSwitchedOffFor = (product, marketplace) =>
  leavesOutSwitchedOff(marketplace) && Array.isArray(product?.channel_exclusions) && product.channel_exclusions.includes(marketplace);

// ===================== Scoring API =====================

export function scoreProduct(product, media, marketplace = 'wix') {
  const def = MARKETPLACES[marketplace];
  if (!def) throw new Error(`Unknown marketplace: ${marketplace}`);

  const enriched = { ...product, _media: media ?? [] };
  let earned = 0;
  let total = 0;
  const issues = [];
  const passed = [];

  // Channel-STATE checks (in sync, active, published, price aligned…) are
  // meaningless for a product that isn't linked/listed on the channel yet —
  // there is nothing to compare against. They're excluded from the score so
  // an unlisted product shows ONE actionable issue (the link) plus its PIM
  // readiness gaps, instead of a cascade of phantom channel failures.
  const linked = def.linkField ? Boolean(FIELDS[def.linkField]?.check(enriched)) : true;

  for (const c of def.checks) {
    const f = FIELDS[c.field];
    if (!f) continue;
    if (c.needsLink && !linked) continue;
    // A check that does not apply to this product is left out of the score.
    if (f.applies && !f.applies(enriched)) continue;
    total += c.weight;
    const entry = {
      key: c.field,
      label: f.label,
      category: c.category,
      weight: c.weight,
      severity: c.severity,
    };
    if (f.check(enriched)) {
      earned += c.weight;
      passed.push(entry);
    } else {
      issues.push(entry);
    }
  }

  return {
    score: total > 0 ? Math.round((earned / total) * 100) : 0,
    earned,
    total,
    issues,
    passed,
  };
}

export function categorizeScore(score) {
  if (score >= 90) return 'excellent';
  if (score >= 70) return 'good';
  if (score >= 50) return 'needs_work';
  return 'critical';
}

export const SCORE_CATEGORIES = {
  excellent: { label: 'Excellent', range: '90-100%' },
  good: { label: 'Good', range: '70-89%' },
  needs_work: { label: 'Needs Work', range: '50-69%' },
  critical: { label: 'Critical', range: '0-49%' },
};

// Aggregate across all products (for a single marketplace's scores)
export function aggregateStats(productScores) {
  const stats = {
    distribution: { excellent: 0, good: 0, needs_work: 0, critical: 0 },
    avgScore: 0,
    issuesByField: {},
    topIssues: [],
  };

  let sum = 0;
  for (const { sku, result } of productScores) {
    stats.distribution[categorizeScore(result.score)]++;
    sum += result.score;

    for (const issue of result.issues) {
      if (!stats.issuesByField[issue.key]) {
        stats.issuesByField[issue.key] = {
          ...issue,
          count: 0,
          skus: [],
        };
      }
      stats.issuesByField[issue.key].count++;
      if (stats.issuesByField[issue.key].skus.length < 20) {
        stats.issuesByField[issue.key].skus.push(sku);
      }
    }
  }

  stats.avgScore = productScores.length > 0
    ? Math.round(sum / productScores.length)
    : 0;

  const severityWeight = { critical: 3, major: 2, minor: 1 };
  stats.topIssues = Object.values(stats.issuesByField)
    .sort((a, b) => (b.count * severityWeight[b.severity]) - (a.count * severityWeight[a.severity]));

  return stats;
}

// ===================== Data assembly (pure) =====================
// Everything below takes already-fetched rows — no I/O — so the browser
// (supabase-js) and the edge function (REST fetch) share one pipeline.

export function extractWixData(wixRaw) {
  if (!wixRaw || typeof wixRaw !== 'object') return null;

  const media = [];
  const mainUrl =
    wixRaw.media?.mainMedia?.image?.url ??
    wixRaw.media?.mainMedia?.thumbnail?.url;
  if (mainUrl) {
    media.push({ media_type: 'image', storage_path: mainUrl, is_primary: true });
  }
  for (const item of wixRaw.media?.items ?? []) {
    const url = item.image?.url ?? item.thumbnail?.url;
    if (!url || url === mainUrl) continue;
    const type = (item.mediaType ?? 'image').toLowerCase();
    media.push({
      media_type: type.includes('video') ? 'video' : 'image',
      storage_path: url,
      is_primary: false,
    });
  }

  return {
    model_name: wixRaw.name ?? null,
    description: wixRaw.description ?? null,
    brand: wixRaw.brand ?? null,
    msrp_cad: typeof wixRaw.price?.price === 'number' ? wixRaw.price.price : null,
    additional_info_sections: Array.isArray(wixRaw.additionalInfoSections)
      ? wixRaw.additionalInfoSections.map((s) => ({
          title: s.title ?? '',
          description: s.description ?? '',
        }))
      : [],
    _wix_media: media,
    _wix_fetched_at: wixRaw._fetched_at ?? null,
  };
}

/**
 * Score the whole catalog for every API-connected marketplace.
 *
 * @param list      products rows including a `product_media` array
 * @param snapshots per-SKU Maps from the latest channel_health snapshots:
 *                  { wayfairMap, bestbuyMap, walmartMaps: { walmart_us, walmart_ca } }
 *                  A null map = no snapshot yet (checks treat unknown as pass).
 *                  `pageMaps` = buildPageMaps()'s maps for the marketplaces
 *                  read from their store pages. One without its map is NOT
 *                  scored at all — no row, no average: a score made of the
 *                  PIM's fields alone would read as a look at the store.
 * @returns {{ enriched, perMarketplaceData }} per marketplace: { products (the
 *                  scored rows), stats, cachedCount, linkedCount, switchedOff
 *                  (SKUs left out as switched off — SWITCHED_OFF_LEFT_OUT) }
 */
export function buildListingHealthData(list, { wayfairMap = null, wayfairUsaMap = null, bestbuyMap = null, walmartMaps = { walmart_us: null, walmart_ca: null }, wixSiteMaps = {}, pageMaps = null } = {}) {
  // Enrich each product once with parsed Wix data + base fields
  const enriched = list.map((p) => {
    const wixData = extractWixData(p.wix_raw);
    return {
      sku: p.sku,
      model_name: p.model_name,
      brand: p.brand,
      category: p.category,
      workflow_status: p.workflow_status,
      wix_product_id: p.wix_product_id,
      raw: p,
      wixData,
      hasWixCache: Boolean(wixData),
      pimMedia: p.product_media ?? [],
    };
  });

  // Per-marketplace scoring — the connected marketplaces, and the ones read
  // from their store pages that came with their map.
  const perMarketplaceData = {};
  for (const mkt of SCORED_MARKETPLACE_KEYS) {
    const def = MARKETPLACES[mkt];
    const pageMap = def.dataSource === 'page' ? pageMaps?.[mkt] ?? null : null;
    if (def.dataSource === 'page' && !pageMap) continue;
    // Brand scope: a store that never carries a brand doesn't score it at
    // all — those products are neither linked nor missing there (Azuni is
    // not sold on the Stylish brand sites, rule 2026-09-09).
    const excludedBrands = def.excludedBrands ?? [];
    const onlyBrands = def.onlyBrands ?? [];
    const inScope = onlyBrands.length
      ? enriched.filter((e) => onlyBrands.some((b) => (e.brand ?? '').toLowerCase().includes(b)))
      : excludedBrands.length
        ? enriched.filter((e) => !excludedBrands.some((b) => (e.brand ?? '').toLowerCase().includes(b)))
        : enriched;
    const rows = inScope.map((e) => {
      let product;
      let media;
      const auditMap = def.dataSource === 'wayfair' ? wayfairMap : def.dataSource === 'wayfair_usa' ? wayfairUsaMap : null;
      if (def.dataSource === 'wix_cache' && e.wixData) {
        product = { ...e.raw, ...e.wixData };
        media = e.wixData._wix_media;
      } else if (def.dataSource === 'wayfair' || def.dataSource === 'wayfair_usa') {
        product = {
          ...e.raw,
          _wayfairAudit: auditMap ? (auditMap.get(e.sku) ?? null) : undefined,
        };
        media = e.pimMedia;
      } else if (def.dataSource === 'bestbuy') {
        product = {
          ...e.raw,
          _bbOffer: bestbuyMap ? (bestbuyMap.get(e.sku) ?? null) : undefined,
        };
        media = e.pimMedia;
      } else if (def.dataSource in walmartMaps) {
        const wm = walmartMaps[def.dataSource];
        product = {
          ...e.raw,
          _wmItem: wm ? (wm.get(e.sku) ?? null) : undefined,
        };
        media = e.pimMedia;
      } else if (def.dataSource === 'wix_site') {
        const siteMap = wixSiteMaps[mkt] ?? null;
        product = {
          ...e.raw,
          _wixSite: siteMap ? (siteMap.get(e.sku) ?? null) : undefined,
        };
        media = e.pimMedia;
      } else if (def.dataSource === 'page') {
        product = { ...e.raw, _page: pageMap.get(e.sku) ?? null };
        media = e.pimMedia;
      } else {
        product = e.raw;
        media = e.pimMedia;
      }
      const result = scoreProduct(product, media, mkt);
      return {
        sku: e.sku,
        model_name: e.model_name,
        brand: e.brand,
        category: e.category,
        workflow_status: e.workflow_status,
        wix_product_id: e.wix_product_id,
        has_wix_cache: e.hasWixCache,
        source:
          def.dataSource === 'wix_cache'
            ? e.hasWixCache ? 'wix_cache' : (e.wix_product_id ? 'pim_fallback' : 'not_linked')
            : def.dataSource === 'wayfair'
              ? e.raw.wayfair_item_group_id ? 'pim' : 'not_linked'
              : def.dataSource === 'wayfair_usa'
                ? e.raw.wayfair_usa_item_group_id ? 'pim' : 'not_linked'
              : def.dataSource === 'bestbuy'
                ? (bestbuyMap && bestbuyMap.get(e.sku) ? 'offer' : 'not_linked')
                : def.dataSource in walmartMaps
                  ? (walmartMaps[def.dataSource]?.get(e.sku) ? 'offer' : 'not_linked')
                  : def.dataSource === 'wix_site'
                    ? (wixSiteMaps[mkt]?.get(e.sku) ? 'site' : 'not_linked')
                    : def.dataSource === 'page'
                      ? (pageMap.get(e.sku)?.listed ? 'page' : 'not_linked')
                      : 'pim',
        // The live site listing row (price/state/content fingerprint), for
        // the breakdown drawer.
        wix_site:
          def.dataSource === 'wix_site' && wixSiteMaps[mkt]
            ? wixSiteMaps[mkt].get(e.sku) ?? null
            : undefined,
        // Which spec attributes differ at Wayfair (from the audit),
        // so the breakdown can name them.
        wayfair_audit:
          auditMap ? auditMap.get(e.sku) ?? null : undefined,
        // The live Best Buy offer (price/stock/msrp), for the breakdown.
        bb_offer:
          def.dataSource === 'bestbuy' && bestbuyMap ? bestbuyMap.get(e.sku) ?? null : undefined,
        // The live Walmart item (US: published/lifecycle/price USD;
        // CA: feed presence).
        wm_item:
          def.dataSource in walmartMaps && walmartMaps[def.dataSource]
            ? walmartMaps[def.dataSource].get(e.sku) ?? null
            : undefined,
        // What the PIM knows of the product on a marketplace read from its
        // pages: its id there, its page links and what each page showed.
        page: def.dataSource === 'page' ? pageMap.get(e.sku) ?? null : undefined,
        result,
      };
    });
    // The rule for the excluded products (SWITCHED_OFF_LEFT_OUT): switched off
    // for this marketplace and not listed there = not scored here. `source`
    // already says whether the PIM sees the product listed.
    const off = leavesOutSwitchedOff(mkt)
      ? new Set(inScope.filter((e) => isSwitchedOffFor(e.raw, mkt)).map((e) => e.sku))
      : null;
    const switchedOff = off?.size ? rows.filter((s) => s.source === 'not_linked' && off.has(s.sku)).map((s) => s.sku) : [];
    const leftOut = new Set(switchedOff);
    const scores = leftOut.size ? rows.filter((s) => !leftOut.has(s.sku)) : rows;
    const stats = aggregateStats(scores);
    const cachedCount = scores.filter((s) => s.has_wix_cache).length;
    const linkedCount =
      def.dataSource === 'wayfair'
        ? enriched.filter((e) => e.raw.wayfair_item_group_id).length
        : def.dataSource === 'wayfair_usa'
          ? enriched.filter((e) => e.raw.wayfair_usa_item_group_id).length
        : def.dataSource === 'wix_site'
          ? scores.filter((s) => s.source === 'site').length
          : def.dataSource === 'page'
            ? scores.filter((s) => s.source === 'page').length
            : scores.filter((s) => s.wix_product_id).length;
    // `switchedOff`: the SKUs the rule above left out (not in `products`).
    perMarketplaceData[mkt] = { products: scores, stats, cachedCount, linkedCount, switchedOff };
  }

  return { enriched, perMarketplaceData };
}

/**
 * Collapse full per-marketplace data into the light summary shape the
 * Dashboard consumes — the same shape it reads back from the persisted
 * snapshots.
 */
export function summarizeForDashboard(perMarketplaceData) {
  const runAt = new Date().toISOString();
  const summaries = {};
  for (const [mkt, data] of Object.entries(perMarketplaceData)) {
    summaries[mkt] = {
      runAt,
      total: data.products.length,
      avgScore: data.stats.avgScore,
      distribution: data.stats.distribution,
      linkedCount: data.linkedCount,
      topIssues: data.stats.topIssues.slice(0, 10).map((i) => ({
        key: i.key,
        label: i.label,
        category: i.category,
        severity: i.severity,
        count: i.count,
      })),
    };
  }
  return summaries;
}

/**
 * A marketplace's checks by key — { label, category, severity, weight } — for
 * a reader that holds only the keys (the KPI snapshots list the checks a
 * listing fails by key).
 */
export function marketplaceChecks(marketplace) {
  const out = {};
  for (const c of MARKETPLACES[marketplace]?.checks ?? []) {
    const f = FIELDS[c.field];
    if (f) out[c.field] = { key: c.field, label: f.label, category: c.category, severity: c.severity, weight: c.weight };
  }
  return out;
}

/**
 * The channels' KPI snapshot rows of one day (table kpi_snapshots), the same
 * from the daily cron and from the browser. Two rows per marketplace:
 *   scope 'channel'         the totals Analytics compares week by week — the
 *                           listings scored, linked, the average, the score
 *                           bands, how many are at 100% (`complete`), how many
 *                           checks fail in all (`issues`) and per check
 *                           (`by_check`), and how many products were left out
 *                           as switched off (`switched_off`, since 2026-11-30);
 *   scope 'channel_detail'  each listing's score and the listings failing each
 *                           check, read only for the days being compared (the
 *                           history is never loaded whole: ~10 KB a row).
 * An issue = one check one listing fails.
 * @param {string} date  YYYY-MM-DD
 */
export function channelSnapshotRows(perMarketplaceData, date) {
  const rows = [];
  for (const [mkt, data] of Object.entries(perMarketplaceData)) {
    const scores = {};
    const missingSkus = {};
    const byCheck = {};
    let complete = 0;
    let issues = 0;
    for (const p of data.products) {
      scores[p.sku] = p.result.score;
      if (p.result.issues.length === 0) complete += 1;
      for (const i of p.result.issues) {
        (missingSkus[i.key] ??= []).push(p.sku);
        byCheck[i.key] = (byCheck[i.key] ?? 0) + 1;
        issues += 1;
      }
    }
    rows.push({
      snapshot_date: date,
      scope: 'channel',
      key: mkt,
      metrics: {
        total: data.products.length,
        linked: data.linkedCount,
        avg: data.stats.avgScore,
        distribution: data.stats.distribution,
        complete,
        issues,
        by_check: byCheck,
        switched_off: data.switchedOff?.length ?? 0,
      },
    });
    rows.push({ snapshot_date: date, scope: 'channel_detail', key: mkt, metrics: { scores, missing_skus: missingSkus } });
  }
  return rows;
}

/**
 * The `channel_health` rows (channel = 'listing_health', target = <mkt>)
 * that persist those summaries for the Dashboard to read.
 */
export function buildSummaryRows(perMarketplaceData) {
  const summaries = summarizeForDashboard(perMarketplaceData);
  return Object.entries(summaries).map(([mkt, summary]) => {
    const d = summary.distribution;
    return {
      channel: 'listing_health',
      target: mkt,
      total: summary.total,
      in_sync: d.excellent + d.good,
      with_diffs: d.needs_work,
      errors: d.critical,
      partial: false,
      top_offenders: {
        avgScore: summary.avgScore,
        distribution: d,
        linkedCount: summary.linkedCount,
        topIssues: summary.topIssues,
      },
    };
  });
}
