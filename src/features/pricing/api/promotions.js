import { supabase } from '@/lib/supabase';
import { etToday, promoWindow } from '../lib/promoCalendar';
import { logActivity, getActivityActor } from '@/features/activity/api/activityLog';
import { pushProductToWix } from '@/features/syndication/api/wixSync';
import { pushBestBuyPrices } from '@/features/syndication/api/bestbuySync';
import { getAppSetting } from '@/features/settings/api/appSettings';
import { batchTicker } from '../lib/fileProgress';
import { pastDaysProblem, pastMonthProblem } from '../lib/promoDays';
import { discountFor, STYLISH_CHANNELS } from '../lib/stylishDiscount';
import { scheduledDiscountClears } from '../lib/bestBuyFix';

/**
 * Monthly promotions. Promo prices come from the user's official lists (one
 * price per SKU — never computed), one promotion per month, applying to all
 * marketplaces. "Apply" copies the CAD promo price into the products'
 * on_sale/sale_price_cad (what the Wix push reads).
 *
 * Application is AUTOMATED where an API can write prices (rule of 2026-08-18,
 * switches in /settings): the promo-apply cron applies the month's promo at
 * 00:00 on the 1st (VET) and pushes the SinksDirect Wix sites; Best Buy gets
 * its discounts SCHEDULED in Mirakl when the list is loaded (see
 * autoScheduleBestBuyPromo) and Mirakl flips them at the start date itself.
 * Everything else (content pushes, channels without a price API) stays manual.
 */

export async function listPromotions() {
  const { data, error } = await supabase
    .from('promotions')
    .select('id, name, period, status, kind, marketplaces, stylish_discount, starts_on, ends_on, ca_starts_on, ca_ends_on, us_starts_on, us_ends_on, created_at, created_by, activated_at, ended_at, bb_scheduled_at, bb_schedule, ca_applied_at, us_applied_at, wm_ca_scheduled_at, wm_ca_schedule, wm_us_scheduled_at, wm_us_schedule, file_tasks, promotion_prices(count), creator:profiles(full_name, email)')
    .order('period', { ascending: false })
    .order('created_at', { ascending: false });
  if (error) throw error;
  return (data ?? []).map((p) => ({
    ...p,
    sku_count: p.promotion_prices?.[0]?.count ?? 0,
    created_by_name: p.creator?.full_name || p.creator?.email || null,
  }));
}

/**
 * The promotion as the database holds it NOW (dates, kind, portals, file
 * tasks), over the page's copy — every file is generated from this, so a
 * change made in another session since the page loaded is never missed.
 */
export async function refreshPromotion(promotion) {
  const { data, error } = await supabase
    .from('promotions')
    .select('id, name, period, status, kind, marketplaces, stylish_discount, starts_on, ends_on, ca_starts_on, ca_ends_on, us_starts_on, us_ends_on, file_tasks, bb_scheduled_at, wm_ca_scheduled_at, wm_us_scheduled_at')
    .eq('id', promotion.id)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error(`"${promotion.name}" no longer exists — reload the page.`);
  return { ...promotion, ...data };
}

export async function getPromotionPrices(promotionId) {
  const { data, error } = await supabase
    .from('promotion_prices')
    .select('id, sku, promo_price_cad, promo_price_usd, promo_costs, in_ca, in_us, set_price_cad, set_price_usd, set_costs')
    .eq('promotion_id', promotionId)
    .order('sku');
  if (error) throw error;
  return data ?? [];
}

// The market each promotion channel sells in. The USA and the Canada
// promotions are independent lists (user rule 2026-09-30): a channel only
// ever gets the products on its own market's list.
const CA_CHANNELS = new Set(['wix_sinksdirect_ca', 'wix_azuni_ca', 'wix_stylish_ca', 'bestbuy', 'wayfair_ca', 'homedepot_ca', 'rona', 'amazon_ca', 'walmart_ca']);
const US_CHANNELS = new Set(['wix_sinksdirect_us', 'wix_stylish_us', 'wayfair_us', 'walmart_us', 'amazon_us', 'homedepot_us', 'lowes_us', 'menards', 'bbb', 'overstock']);
export function channelMarket(channelKey) {
  if (CA_CHANNELS.has(channelKey)) return 'ca';
  if (US_CHANNELS.has(channelKey)) return 'us';
  return null;
}
/** Is the row on that market's list? (in_ca / in_us; older rows: a price there) */
export function onMarketList(row, market) {
  const flag = market === 'us' ? row.in_us : row.in_ca;
  if (flag != null) return flag;
  return (market === 'us' ? row.promo_price_usd : row.promo_price_cad) != null;
}

/**
 * SKUs (among `skus`) switched off for a marketplace — products.channel_exclusions
 * carries the promo channel keys a product must stay out of (rule 2026-09-22).
 */
export async function excludedSkus(channelKey, skus) {
  const out = new Set();
  const list = [...new Set(skus)];
  for (let i = 0; i < list.length; i += 200) {
    const { data, error } = await supabase
      .from('products')
      .select('sku')
      .contains('channel_exclusions', [channelKey])
      .in('sku', list.slice(i, i + 200));
    if (error) throw error;
    for (const p of data ?? []) out.add(p.sku);
  }
  return out;
}

/**
 * The promotion's rows for a channel: only its market's list (a Canada
 * channel never gets a USA-only product, and the reverse), minus the
 * products excluded on `channelKey`.
 */
export async function promotionMembersFor(promotion, channelKey) {
  const market = channelMarket(channelKey);
  const prices = (await getPromotionPrices(promotion.id)).filter((r) => !market || onMarketList(r, market));
  const ex = channelKey ? await excludedSkus(channelKey, prices.map((r) => r.sku)) : new Set();
  return { rows: prices.filter((r) => !ex.has(r.sku)), excluded: [...ex].sort() };
}

/**
 * Parse a pasted price list ("SKU<tab or spaces>price" per line; $ and
 * thousands commas tolerated). Returns { rows, skipped } — rows are NOT
 * validated against the PIM here; createPromotion does that.
 */
export function parsePriceList(text) {
  const rows = [];
  const skipped = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^(\S+)[\s\t]+\$?([\d,]+(?:\.\d+)?)\s*$/);
    if (!m) { skipped.push(line); continue; }
    const price = Number(m[2].replace(/,/g, ''));
    if (!Number.isFinite(price) || price <= 0) { skipped.push(line); continue; }
    rows.push({ sku: m[1], price });
  }
  return { rows, skipped };
}

/**
 * Create a promotion with its price rows. `currency` decides which column
 * the pasted prices fill ('cad' | 'usd'). SKUs missing from the PIM are
 * returned, never inserted (FK would reject them anyway).
 */
/**
 * Parse a pasted SKU list: one SKU per line (a price after it, if any, is
 * ignored — prices come from the product's price level). Returns unique
 * SKUs in order and the lines that held nothing usable.
 */
export function parseSkuList(text) {
  const skus = [];
  const seen = new Set();
  const skipped = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)(?:[\s,;].*)?$/);
    if (!m) { skipped.push(line); continue; }
    const sku = m[1].toUpperCase();
    if (seen.has(sku)) continue;
    seen.add(sku);
    skus.push(sku);
  }
  return { skus, skipped };
}

// The product columns that hold each price level, keyed like the promotion
// rows (promo_price_* and the promo_costs slugs), so a promotion built from
// a level carries the same shape the channels already read.
export const LEVEL_FIELDS = {
  orange: {
    promo_price_cad: 'map_orange_cad',
    promo_price_usd: 'map_orange_usd',
    costs: { rona_hd_cad: 'cost_cad_rona_hd_orange', sod_cad: 'cost_cad_wayfair_sod_orange', lowes_sod_bbb_usd: 'cost_usd_lowes_sod_bbb_orange', wayfair_usd: 'cost_usd_wayfair_orange', wayfair_ca_usd: 'cost_usd_wayfair_ca_orange', menards_usd: 'cost_usd_menards_orange' },
  },
  purple: {
    promo_price_cad: 'map_purple_cad',
    promo_price_usd: 'map_purple_usd',
    costs: { rona_hd_cad: 'cost_cad_rona_hd_purple', sod_cad: 'cost_cad_wayfair_sod_purple', lowes_sod_bbb_usd: 'cost_usd_lowes_sod_bbb_purple', wayfair_usd: 'cost_usd_wayfair_purple', wayfair_ca_usd: 'cost_usd_wayfair_ca_purple', menards_usd: 'cost_usd_menards_purple' },
  },
};

// The price level each promotion kind runs at, on every market (user rule
// 2026-09-28): monthly promotions and flash deals at Orange, special events
// at Purple. A channel can pin a kind to another level for its own file
// (`levelByKind` in promoChannels — Bed Bath & Beyond and Overstock take
// flash deals at Purple); promotionLevel resolves both.
//
// Where a promotion's prices come from (the database trigger
// promotion_prices_from_level() derives promo_price_* / promo_costs):
//   · Monthly promotions (user rule 2026-10-02,
//     20261002_promotion_prices_us_monthly_orange.sql): Canada takes what the
//     FILE says over the Orange price, and a product the file gives no price
//     takes Orange; the USA takes the ORANGE price over the file (a file
//     price only fills a product without an Orange price), costs alike.
//   · Flash deals and special events: the file's prices first, else their
//     level (rule 2026-09-30, 20260930_promotion_prices_file_first.sql).
//   · A SKU-only list (pasted, or a file without prices) takes everything
//     from the level, and a level change in Pricing refreshes those rows.
// Each market keeps its own list (in_ca / in_us). The same levels live in
// KIND_LEVEL here and in promotion_level_of() there — keep them in step.
export const KIND_LEVEL = { monthly: 'orange', flash: 'orange', mk_event: 'orange', special: 'purple' };
export const levelLabel = (tier) => (tier === 'purple' ? 'Purple' : 'Orange');
export function promotionLevel(promotion, channel = null) {
  const kind = promotion?.kind ?? 'monthly';
  return channel?.levelByKind?.[kind] ?? KIND_LEVEL[kind] ?? 'orange';
}

/**
 * The promotion rows a SKU list gets from a price level (the kind's level,
 * see KIND_LEVEL: Orange for flash deals, Purple for special events): promo
 * MAP CAD/USD and the WC of each channel group. The rows are what every
 * channel file reads, except a channel that pins the kind to another level
 * (Beyond's flash deals), which reads the products at generation time.
 */
/**
 * The promotion rows a SKU list gets from a price level: promo MAP CAD/USD
 * and the WC of each channel group, read from the products. SKUs not in the
 * PIM are reported, and so are those with no price on that level at all
 * (still returned, so the files can report them). `task` (optional
 * taskProgress reporter) counts the batches of 200.
 */
async function levelPriceRows(skus, tier, task = null) {
  const level = LEVEL_FIELDS[tier];
  if (!level) throw new Error(`Unknown price level "${tier}".`);
  const wanted = [...new Set(skus)];
  const cols = ['sku', level.promo_price_cad, level.promo_price_usd, ...Object.values(level.costs)].join(', ');
  const found = new Map();
  const tick = batchTicker(task, wanted.length, 200, `Reading the ${levelLabel(tier)} prices`);
  for (let i = 0; i < wanted.length; i += 200) {
    tick(i);
    const { data, error } = await supabase.from('products').select(cols).in('sku', wanted.slice(i, i + 200));
    if (error) throw error;
    for (const p of data ?? []) found.set(p.sku, p);
  }
  const valid = wanted.filter((s) => found.has(s));
  const notInPim = wanted.filter((s) => !found.has(s));
  const num = (v) => (v == null || v === '' ? null : Number(v));
  const noLevel = [];
  const rows = valid.map((sku) => {
    const p = found.get(sku);
    const costs = {};
    for (const [slug, col] of Object.entries(level.costs)) if (num(p[col]) != null) costs[slug] = num(p[col]);
    // A SKU-only list: on both markets, every price from the level (no
    // given values — the rows keep following the level in Pricing).
    const row = { sku, in_ca: true, in_us: true, promo_price_cad: num(p[level.promo_price_cad]), promo_price_usd: num(p[level.promo_price_usd]), promo_costs: costs };
    if (row.promo_price_cad == null && row.promo_price_usd == null && !Object.keys(costs).length) noLevel.push(sku);
    return row;
  });
  return { rows, valid, notInPim, noLevel };
}

/**
 * Replace the SKU list of a flash deal / special event: SKUs added get
 * their prices from the level, SKUs no longer listed are removed, the rest
 * keep what they have. Returns what changed. `task` (optional taskProgress
 * reporter): the list, the level prices, the inserts in batches of 200, the
 * removals.
 */
export async function setPromotionSkusFromLevel(promotion, skus, tier = promotionLevel(promotion), { task = null } = {}) {
  const wanted = [...new Set((skus ?? []).map((s) => String(s).trim().toUpperCase()).filter(Boolean))];
  if (!wanted.length) throw new Error('Keep at least one SKU.');
  task?.progress(0, "Reading the promotion's products…");
  const current = await getPromotionPrices(promotion.id);
  task?.progress(0.1);
  const have = new Set(current.map((r) => r.sku));
  const toAdd = wanted.filter((s) => !have.has(s));
  const keep = new Set(wanted);
  const toRemove = current.filter((r) => !keep.has(r.sku));
  const { rows, valid, notInPim, noLevel } = toAdd.length ? await levelPriceRows(toAdd, tier, task?.part(0.1, 0.5)) : { rows: [], valid: [], notInPim: [], noLevel: [] };
  if (!valid.length && toRemove.length === current.length) throw new Error('None of the SKUs in the list exist in the PIM.');
  const tick = batchTicker(task?.part(0.5, 0.9), rows.length, 200, `Adding ${rows.length} SKUs`);
  for (let i = 0; i < rows.length; i += 200) {
    tick(i);
    const { error } = await supabase.from('promotion_prices').insert(rows.slice(i, i + 200).map((r) => ({ promotion_id: promotion.id, ...r })));
    if (error) throw error;
  }
  if (toRemove.length) {
    task?.progress(0.9, `Removing ${toRemove.length} SKUs…`);
    const { error } = await supabase.from('promotion_prices').delete().in('id', toRemove.map((r) => r.id));
    if (error) throw error;
  }
  task?.progress(1);
  logActivity({
    action: 'update',
    entityType: 'promotion',
    entityId: String(promotion.id),
    summary: `SKUs of "${promotion.name}" changed: ${valid.length} added, ${toRemove.length} removed (${tier} level)`,
    metadata: { added: valid.slice(0, 100), removed: toRemove.map((r) => r.sku).slice(0, 100), not_in_pim: notInPim.slice(0, 50), no_level: noLevel.slice(0, 50), tier },
  });
  return { added: valid.length, removed: toRemove.length, notInPim, noLevel };
}

// A Stylish event goes only to the Stylish stores (user, 2026-11-09); the
// database refuses the mix too (promotions_stylish_alone).
function assertStylishAlone(portals) {
  const stylish = portals.filter((key) => STYLISH_CHANNELS.includes(key));
  if (stylish.length && stylish.length !== portals.length) throw new Error('An event for the Stylish stores goes only to them: take the other portals off.');
}

// `marketplaces` are the PROMO_CHANNELS keys the promotion is made for
// (flash deals and special events go to the portals picked on creation,
// one or several); empty/null means every marketplace (monthly).
// `task` (optional taskProgress reporter): the level prices in batches of
// 200, the promotion, its rows in batches of 200.
export async function createPromotionFromLevels({ name, period, kind = 'flash', starts_on = null, ends_on = null, skus, tier = null, marketplaces = [], stylish_discount = null, task = null }) {
  assertKindDates(kind, starts_on, ends_on, period);
  await assertMonthFree(kind, period);
  const portals = [...new Set((marketplaces ?? []).filter(Boolean))];
  if (kind !== 'monthly' && !portals.length) throw new Error(`Pick at least one portal this ${KIND_NOUN[kind] ?? kind} is for.`);
  assertStylishAlone(portals);
  const wanted = [...new Set(skus)];
  if (!wanted.length) throw new Error('Paste at least one SKU.');
  const level = tier ?? promotionLevel({ kind });
  const { rows, valid, notInPim, noLevel } = await levelPriceRows(wanted, level, task?.part(0, 0.45));
  if (!valid.length) throw new Error('None of the SKUs in the list exist in the PIM.');

  task?.progress(0.45, 'Creating the promotion…');
  const { data: promo, error } = await supabase
    .from('promotions')
    .insert({ name, period, status: 'draft', kind, ...dateColumns(kind, starts_on, ends_on), marketplaces: portals.length ? portals : null, stylish_discount, created_by: getActivityActor()?.id ?? null })
    .select()
    .single();
  if (error) throw error;

  const priceRows = rows.map((r) => ({ promotion_id: promo.id, ...r }));
  const tick = batchTicker(task?.part(0.5, 1), priceRows.length, 200, `Saving ${priceRows.length} SKUs`);
  for (let i = 0; i < priceRows.length; i += 200) {
    tick(i);
    const { error: insErr } = await supabase.from('promotion_prices').insert(priceRows.slice(i, i + 200));
    if (insErr) throw insErr;
  }
  task?.progress(1);

  logActivity({
    action: 'create',
    entityType: 'promotion',
    entityId: String(promo.id),
    summary: `Created ${KIND_NOUN[kind] ?? kind} "${name}" from the ${level} level (${valid.length} SKUs${portals.length ? `, for ${portals.join(', ')}` : ''})`,
    metadata: { period, kind, tier: level, marketplaces: portals, skus: valid.length, not_in_pim: notInPim.length, no_level: noLevel.length },
  });
  return { promotion: promo, added: valid.length, notInPim, noLevel };
}

/** Change the portals a flash deal / special event goes to (at least one). */
export async function updatePromotionMarketplaces(promotion, marketplaces) {
  const portals = [...new Set((marketplaces ?? []).filter(Boolean))];
  if ((promotion.kind ?? 'monthly') !== 'monthly' && !portals.length) throw new Error('Keep at least one portal.');
  assertStylishAlone(portals);
  const { error } = await supabase.from('promotions').update({ marketplaces: portals.length ? portals : null }).eq('id', promotion.id);
  if (error) throw error;
  logActivity({
    action: 'update',
    entityType: 'promotion',
    entityId: String(promotion.id),
    summary: `Portals of "${promotion.name}" set to ${portals.join(', ') || 'every marketplace'}`,
    metadata: { before: promotion.marketplaces ?? [], after: portals },
  });
  return portals;
}

/** Every SKU a price-mode Stylish discount lists. */
export const stylishPricedSkus = (discount) => (discount?.mode === 'price' ? [...new Set(Object.values(discount.prices ?? {}).flatMap((list) => Object.keys(list)))] : []);

/**
 * Refuses a Stylish price that cannot go (user's rule: store price = what the
 * customer pays ÷ 0.3): a SKU the PIM does not have, or a store price that is
 * not under the MSRP — a MAP typed by mistake lands there.
 */
export async function checkStylishDiscount(discount) {
  const skus = stylishPricedSkus(discount);
  if (!skus.length) return;
  const found = new Map();
  for (let i = 0; i < skus.length; i += 200) {
    const { data, error } = await supabase.from('products').select('sku, msrp_cad, msrp_usd').in('sku', skus.slice(i, i + 200));
    if (error) throw error;
    for (const p of data ?? []) found.set(p.sku, p);
  }
  const missing = skus.filter((s) => !found.has(s));
  if (missing.length) throw new Error(`Not in the PIM: ${missing.slice(0, 10).join(', ')}`);
  const bad = [];
  for (const [market, list] of Object.entries(discount.prices ?? {})) {
    for (const sku of Object.keys(list)) {
      const d = discountFor(discount, found.get(sku)[market === 'us' ? 'msrp_usd' : 'msrp_cad'], market, sku);
      if (d.skip) bad.push(`${sku} (${market === 'us' ? 'USA' : 'Canada'}): ${d.skip}`);
    }
  }
  if (bad.length) throw new Error(`These Stylish prices cannot go: ${bad.slice(0, 6).join(' · ')}${bad.length > 6 ? ` and ${bad.length - 6} more` : ''}`);
}

/** How a special event discounts the Stylish stores; the next run applies it. */
export async function updatePromotionStylishDiscount(promotion, discount) {
  await checkStylishDiscount(discount);
  const { error } = await supabase.from('promotions').update({ stylish_discount: discount }).eq('id', promotion.id);
  if (error) throw error;
  const priced = stylishPricedSkus(discount);
  if (priced.length) {
    const current = (await getPromotionPrices(promotion.id)).map((r) => r.sku);
    const have = new Set(current);
    if (priced.some((s) => !have.has(s))) await setPromotionSkusFromLevel(promotion, [...current, ...priced]);
  }
  logActivity({
    action: 'update',
    entityType: 'promotion',
    entityId: String(promotion.id),
    summary: `Stylish discount of "${promotion.name}" set to ${discount.mode === 'percent' ? `${discount.percent}% off` : `by price (${priced.length} products)`}`,
    metadata: { before: promotion.stylish_discount ?? null, after: discount },
  });
}

// Promotion kinds: 'monthly' follows the market calendar and is automated on
// its boundaries; 'flash' (flash deal) and 'special' (special event) always run
// on their own dates and are exported by hand from their sections — except on
// the Sinks Direct stores (api/sinksDirectDeals.js) and the Stylish stores,
// where the price goes on and off by itself on the deal's dates.
// 'special' keeps its key; people read Peak Season Events (user, 2026-11-09).
export const PROMOTION_KINDS = { monthly: 'Monthly promotion', flash: 'Flash deal', mk_event: 'MK event', special: 'Peak season event' };
/** The word inside a sentence (MK keeps its capitals). `coupon`: the Coupons tab's overview. */
export const KIND_NOUN = { monthly: 'monthly promotion', flash: 'flash deal', mk_event: 'MK event', special: 'peak season event', coupon: 'coupon' };
function assertKindDates(kind, starts_on, ends_on, period = null) {
  if (kind !== 'monthly' && !(starts_on && ends_on)) throw new Error(`This ${KIND_NOUN[kind] ?? kind} needs a first and a last day.`);
  // Never before today (user, 2026-11-20): the days chosen, or — a monthly
  // promotion on its market calendar — a month that is already over.
  const past = starts_on && ends_on ? pastDaysProblem(starts_on, ends_on) : kind === 'monthly' ? pastMonthProblem(period) : null;
  if (past) throw new Error(past);
}

/**
 * The monthly promotion a month already has (one that is not ended), or null.
 * A month has ONE monthly promotion (user, 2026-11-11): the nightly automation
 * takes one per market and day, so a second one was left out without a word.
 * The database refuses it too (promotions_one_monthly_per_month).
 */
export async function monthlyOfPeriod(period, exceptId = null) {
  let query = supabase.from('promotions').select('id, name, status').eq('kind', 'monthly').eq('period', period).neq('status', 'ended');
  if (exceptId != null) query = query.neq('id', exceptId);
  const { data, error } = await query.limit(1);
  if (error) throw error;
  return data?.[0] ?? null;
}
const monthName = (period) => new Date(`${String(period).slice(0, 7)}-15T12:00:00`).toLocaleDateString('en-CA', { month: 'long', year: 'numeric' });
/** What the form says when the month is taken. */
export const monthTakenText = (period, taken) => `${monthName(period)} already has a monthly promotion: "${taken.name}". A month has only one — open that one and use Import list to change its products.`;
async function assertMonthFree(kind, period) {
  if (kind !== 'monthly') return;
  const taken = await monthlyOfPeriod(period);
  if (taken) throw new Error(monthTakenText(period, taken));
}
// Dates are per country (rule 2026-09-30): a monthly promotion created with
// custom dates gets them on both markets (each is changed on its card) and
// on the promotion-wide pair (older readers of that pair see the same days);
// flash deals / special events keep one pair — the portal's dates.
function dateColumns(kind, starts_on, ends_on) {
  if (kind === 'monthly' && starts_on && ends_on) {
    return { starts_on, ends_on, ca_starts_on: starts_on, ca_ends_on: ends_on, us_starts_on: starts_on, us_ends_on: ends_on };
  }
  return { starts_on, ends_on };
}

export async function createPromotion({ name, period, currency, rows, kind = 'monthly', starts_on = null, ends_on = null }) {
  assertKindDates(kind, starts_on, ends_on, period);
  await assertMonthFree(kind, period);
  const { data: prods, error: prodErr } = await supabase.from('products').select('sku');
  if (prodErr) throw prodErr;
  const pimSkus = new Set((prods ?? []).map((p) => p.sku));

  const valid = rows.filter((r) => pimSkus.has(r.sku));
  const notInPim = rows.filter((r) => !pimSkus.has(r.sku)).map((r) => r.sku);
  if (!valid.length) throw new Error('None of the SKUs in the list exist in the PIM.');

  const { data: promo, error } = await supabase
    .from('promotions')
    .insert({ name, period, status: 'draft', kind, ...dateColumns(kind, starts_on, ends_on), created_by: getActivityActor()?.id ?? null })
    .select()
    .single();
  if (error) throw error;

  const col = currency === 'usd' ? 'promo_price_usd' : 'promo_price_cad';
  const priceRows = valid.map((r) => ({ promotion_id: promo.id, sku: r.sku, [col]: r.price }));
  for (let i = 0; i < priceRows.length; i += 200) {
    const { error: insErr } = await supabase.from('promotion_prices').insert(priceRows.slice(i, i + 200));
    if (insErr) throw insErr;
  }

  logActivity({
    action: 'create',
    entityType: 'promotion',
    entityId: String(promo.id),
    summary: `Created promotion "${name}" (${valid.length} SKUs)`,
    metadata: { period, currency, skus: valid.length, not_in_pim: notInPim.length },
  });
  return { promotion: promo, added: valid.length, notInPim };
}

/**
 * Create a promotion from full row objects (the file-import path):
 *   [{ sku, markets?, promo_price_cad, promo_price_usd, promo_costs }]
 * `markets` (['ca'] / ['us'] / both) says whose list a row is on; a row
 * without prices takes them from the level. `source: 'list'` = the rows come
 * from the lists pasted per market (2026-11-11), not from files — only the
 * wording changes. `task` (optional taskProgress reporter): the PIM's SKUs,
 * the promotion, its rows in batches of 200.
 *
 * A peak season event is made the same way (user, 2026-11-13: "subir template
 * al igual que en Monthly dentro de Peak Season Events y que el sistema
 * respete los precios"): `marketplaces` = the portals it goes to, and the
 * file's prices and costs ARE the event's — the trigger takes the file first
 * for every kind but monthly, and the level only for what a row leaves empty.
 */
export async function createPromotionFromFile({ name, period, rows, kind = 'monthly', starts_on = null, ends_on = null, marketplaces = [], source = 'file', task = null }) {
  assertKindDates(kind, starts_on, ends_on, period);
  await assertMonthFree(kind, period);
  const portals = [...new Set((marketplaces ?? []).filter(Boolean))];
  if (kind !== 'monthly' && !portals.length) throw new Error(`Pick at least one portal this ${KIND_NOUN[kind] ?? kind} is for.`);
  // A Stylish store takes the event's own discount on the MSRP, never a MAP file.
  if (portals.some((key) => STYLISH_CHANNELS.includes(key))) throw new Error('An event for the Stylish stores takes its discount (a percentage or a price per product), not a price file.');
  task?.progress(0, 'Checking the SKUs against the PIM…');
  const { data: prods, error: prodErr } = await supabase.from('products').select('sku');
  if (prodErr) throw prodErr;
  task?.progress(0.2);
  const pimSkus = new Set((prods ?? []).map((p) => p.sku));

  const valid = rows.filter((r) => pimSkus.has(r.sku));
  const notInPim = rows.filter((r) => !pimSkus.has(r.sku)).map((r) => r.sku);
  if (!valid.length) throw new Error(`None of the SKUs in the ${source === 'list' ? 'list' : 'file'} exist in the PIM.`);

  task?.progress(0.2, 'Creating the promotion…');
  const { data: promo, error } = await supabase
    .from('promotions')
    .insert({ name, period, status: 'draft', kind, ...dateColumns(kind, starts_on, ends_on), marketplaces: portals.length ? portals : null, created_by: getActivityActor()?.id ?? null })
    .select()
    .single();
  if (error) throw error;

  // Each market's list is the SKUs of its own file (rule 2026-09-30). The
  // file's prices and costs are stored as given; the trigger decides what
  // wins — Canada the file over Orange, the USA Orange over the file (monthly
  // rule 2026-10-02). `markets` says which file a row came from (the form
  // merges the Canada and the USA file).
  const priceRows = valid.map((r) => {
    const inCa = r.markets ? r.markets.includes('ca') : (r.promo_price_cad != null || hasMarketCost(r.promo_costs, 'ca'));
    const inUs = r.markets ? r.markets.includes('us') : (r.promo_price_usd != null || hasMarketCost(r.promo_costs, 'us'));
    return {
      promotion_id: promo.id,
      sku: r.sku,
      in_ca: inCa,
      in_us: inUs,
      set_price_cad: inCa ? r.promo_price_cad ?? null : null,
      set_price_usd: inUs ? r.promo_price_usd ?? null : null,
      set_costs: r.promo_costs ?? {},
    };
  });
  const tick = batchTicker(task?.part(0.25, 1), priceRows.length, 200, `Saving ${priceRows.length} SKUs`);
  for (let i = 0; i < priceRows.length; i += 200) {
    tick(i);
    const { error: insErr } = await supabase.from('promotion_prices').insert(priceRows.slice(i, i + 200));
    if (insErr) throw insErr;
  }
  task?.progress(1);
  const counts = { ca: priceRows.filter((r) => r.in_ca).length, us: priceRows.filter((r) => r.in_us).length };

  logActivity({
    action: 'create',
    entityType: 'promotion',
    entityId: String(promo.id),
    summary: `Created ${kind === 'monthly' ? 'promotion' : KIND_NOUN[kind] ?? kind} "${name}" from ${source === 'list' ? 'pasted lists' : 'file'} (${valid.length} SKUs — Canada ${counts.ca}, USA ${counts.us}${portals.length ? `, for ${portals.join(', ')}` : ''})`,
    metadata: { period, kind, skus: valid.length, source, marketplaces: portals, not_in_pim: notInPim.length },
  });
  return { promotion: promo, added: valid.length, notInPim, counts };
}

// Which promo cost slugs belong to each market's file.
const MARKET_COST_SLUGS = {
  ca: ['rona_hd_cad', 'sod_cad', 'wayfair_ca_usd'],
  us: ['lowes_sod_bbb_usd', 'wayfair_usd', 'menards_usd'],
};
function hasMarketCost(costs, market) {
  return MARKET_COST_SLUGS[market].some((slug) => costs?.[slug] != null);
}
function withoutMarketCosts(costs, market) {
  const out = { ...(costs ?? {}) };
  for (const slug of MARKET_COST_SLUGS[market]) delete out[slug];
  return out;
}

/**
 * Import one market's file into an existing promotion: the file IS that
 * market's list (rule 2026-09-30 — the USA and the Canada promotions are
 * independent). Its SKUs go on the market's list with the file's prices and
 * costs stored as given — for a monthly promotion Canada takes them over
 * Orange and the USA takes Orange over them (rule 2026-10-02, decided by the
 * trigger); SKUs of the promotion that are not in the file leave that
 * market's list, and a row on neither list is removed. The other market is
 * never touched. `task` (optional taskProgress reporter): the PIM's SKUs, the
 * promotion's rows, the saves in batches of 200, the removals. `source:
 * 'list'` = the rows come from a pasted list (`marketListRows`); only the
 * wording changes. A file or a list with no SKU of the PIM is refused: it
 * would empty the market's list.
 */
export async function addFileToPromotion(promotion, rows, market, { task = null, source = 'file' } = {}) {
  if (market !== 'ca' && market !== 'us') throw new Error('Pick the market this file is for.');
  // A SKU goes once (the readers say which rows repeat it; this is the
  // backstop — two rows of one SKU in the same save fail in the database).
  const twice = [...new Set(rows.map((r) => r.sku).filter((sku, i, all) => all.indexOf(sku) !== i))];
  if (twice.length) throw new Error(`${twice.length === 1 ? 'This SKU is' : 'These SKUs are'} more than once in the ${source === 'list' ? 'list' : 'file'}: ${twice.slice(0, 10).join(', ')}${twice.length > 10 ? ` and ${twice.length - 10} more` : ''}. A SKU goes once.`);
  task?.progress(0, 'Checking the SKUs against the PIM…');
  const { data: prods, error: prodErr } = await supabase.from('products').select('sku');
  if (prodErr) throw prodErr;
  task?.progress(0.15, "Reading the promotion's products…");
  const pimSkus = new Set((prods ?? []).map((p) => p.sku));
  const valid = rows.filter((r) => pimSkus.has(r.sku));
  const notInPim = rows.filter((r) => !pimSkus.has(r.sku)).map((r) => r.sku);
  if (!valid.length) throw new Error(`None of the SKUs in the ${source === 'list' ? 'list' : 'file'} exist in the PIM — the ${market === 'us' ? 'USA' : 'Canada'} list was left as it is.`);

  const existing = await getPromotionPrices(promotion.id);
  task?.progress(0.25);
  const bySku = new Map(existing.map((r) => [r.sku, r]));
  const inFile = new Set(valid.map((r) => r.sku));
  const priceKey = market === 'us' ? 'promo_price_usd' : 'promo_price_cad';
  const flag = market === 'us' ? 'in_us' : 'in_ca';
  const setKey = market === 'us' ? 'set_price_usd' : 'set_price_cad';
  const otherFlag = market === 'us' ? 'in_ca' : 'in_us';
  const otherSetKey = market === 'us' ? 'set_price_cad' : 'set_price_usd';
  const other = market === 'us' ? 'ca' : 'us';

  // One shape for every upserted row (PostgREST needs the same columns).
  const rowOf = (sku, prev, patch) => ({
    promotion_id: promotion.id,
    sku,
    in_ca: prev ? onMarketList(prev, 'ca') : false,
    in_us: prev ? onMarketList(prev, 'us') : false,
    set_price_cad: prev?.set_price_cad ?? null,
    set_price_usd: prev?.set_price_usd ?? null,
    set_costs: prev?.set_costs ?? {},
    ...patch,
  });

  const upserts = [];
  for (const r of valid) {
    const prev = bySku.get(r.sku);
    const fileCosts = Object.fromEntries(Object.entries(r.promo_costs ?? {}).filter(([slug]) => MARKET_COST_SLUGS[market].includes(slug)));
    upserts.push(rowOf(r.sku, prev, {
      [flag]: true,
      [setKey]: r[priceKey] ?? null,
      set_costs: { ...withoutMarketCosts(prev?.set_costs, market), ...fileCosts },
    }));
  }
  const toDelete = [];
  const leftSkus = [];
  let left = 0;
  for (const prev of existing) {
    if (inFile.has(prev.sku) || !onMarketList(prev, market)) continue;
    left += 1;
    leftSkus.push(prev.sku);
    if (!onMarketList(prev, other)) { toDelete.push(prev.id); continue; }
    upserts.push(rowOf(prev.sku, prev, {
      [flag]: false,
      [setKey]: null,
      [otherFlag]: true,
      [otherSetKey]: prev[otherSetKey] ?? null,
      set_costs: withoutMarketCosts(prev.set_costs, market),
    }));
  }
  const tickSave = batchTicker(task?.part(0.25, toDelete.length ? 0.9 : 1), upserts.length, 200, `Saving ${upserts.length} SKUs`);
  for (let i = 0; i < upserts.length; i += 200) {
    tickSave(i);
    const { error } = await supabase
      .from('promotion_prices')
      .upsert(upserts.slice(i, i + 200), { onConflict: 'promotion_id,sku' });
    if (error) throw error;
  }
  const tickDelete = batchTicker(task?.part(0.9, 1), toDelete.length, 200, `Removing ${toDelete.length} SKUs`);
  for (let i = 0; i < toDelete.length; i += 200) {
    tickDelete(i);
    const { error } = await supabase.from('promotion_prices').delete().in('id', toDelete.slice(i, i + 200));
    if (error) throw error;
  }
  task?.progress(1);

  const label = market === 'us' ? 'USA' : 'Canada';
  logActivity({
    action: 'update',
    entityType: 'promotion',
    entityId: String(promotion.id),
    summary: `${source === 'list' ? `Pasted the ${label} list` : `Imported the ${label} file`} into promotion "${promotion.name}" (${valid.length} SKUs on the ${label} list${left ? `, ${left} left it` : ''})`,
    metadata: { market, source, skus: valid.length, left_the_list: left, removed_rows: toDelete.length, not_in_pim: notInPim.length },
  });
  // Joined = on this market's list now and not before (what an API channel
  // already scheduled still lacks); left = the reverse.
  const joinedSkus = valid.filter((r) => { const prev = bySku.get(r.sku); return !prev || !onMarketList(prev, market); }).map((r) => r.sku);
  return { added: valid.length, left, removed: toDelete.length, notInPim, leftSkus, joinedSkus };
}

/**
 * A pasted SKU list as the rows `addFileToPromotion` takes, for one market of
 * an existing promotion. A list names products, not prices: a SKU already on
 * that market's list keeps the price and costs its file gave it, a new one
 * takes everything from the level.
 */
export function marketListRows(existing, skus, market) {
  const bySku = new Map((existing ?? []).map((r) => [r.sku, r]));
  return [...new Set(skus)].map((sku) => {
    const prev = bySku.get(sku);
    const member = prev && onMarketList(prev, market);
    return {
      sku,
      promo_price_cad: member && market === 'ca' ? prev.set_price_cad ?? null : null,
      promo_price_usd: member && market === 'us' ? prev.set_price_usd ?? null : null,
      promo_costs: member ? Object.fromEntries(Object.entries(prev.set_costs ?? {}).filter(([slug]) => MARKET_COST_SLUGS[market].includes(slug))) : {},
    };
  });
}

/**
 * Take products off a promotion (user, 2026-11-26: "check box para seleccionar
 * los productos en las promociones y poder eliminarlos") — the ones ticked in
 * its card's table. `market` 'ca' / 'us' = off that country's list only: a
 * product still on the other country's list keeps its row, without this
 * country's file price and costs (the very row a file that leaves it out
 * writes); `market` null = off the promotion whole (a deal with one list for
 * both countries). Nothing else on the list changes, so the products that stay
 * keep the prices their file gave them.
 *
 * A list keeps at least one product. A Stylish event by price also
 * forgets the prices given for the products that leave: left there, the next
 * save of its discount would put them back on the list.
 *
 * Returns what `addFileToPromotion` returns of a list that shrank (`leftSkus`),
 * so what follows a list change follows this one too. `task` (optional
 * taskProgress reporter): the promotion's rows, the saves, the removals.
 */
export async function removePromotionSkus(promotion, skus, { market = null, task = null } = {}) {
  if (market != null && market !== 'ca' && market !== 'us') throw new Error('Pick the country whose list the products leave.');
  const wanted = new Set((skus ?? []).filter(Boolean));
  if (!wanted.size) throw new Error('Select at least one product.');
  task?.progress(0, "Reading the promotion's products…");
  const existing = await getPromotionPrices(promotion.id);
  task?.progress(0.2);
  const other = market === 'us' ? 'ca' : 'us';
  const leaving = existing.filter((r) => wanted.has(r.sku) && (!market || onMarketList(r, market)));
  if (!leaving.length) throw new Error(`${wanted.size === 1 ? 'That product is' : 'Those products are'} no longer on the list — it changed since this page loaded. Nothing was removed.`);
  // A list keeps at least one product, as when it is edited or imported: an
  // emptied Canada list would send Best Buy nothing, and the discounts already
  // scheduled there would stay.
  const label = market === 'us' ? 'USA' : 'Canada';
  const listNow = market ? existing.filter((r) => onMarketList(r, market)) : existing;
  if (leaving.length === listNow.length) {
    throw new Error(market
      ? `That is every product on the ${label} list of "${promotion.name}". Keep at least one.`
      : `That is every product of "${promotion.name}". Keep at least one — or delete the promotion.`);
  }
  // On the other country's list too: the row stays, off this country's list.
  const staysOnOther = (r) => Boolean(market) && onMarketList(r, other);
  const toKeep = leaving.filter(staysOnOther);
  const toDelete = leaving.filter((r) => !staysOnOther(r));

  const upserts = toKeep.map((prev) => ({
    promotion_id: promotion.id,
    sku: prev.sku,
    in_ca: market !== 'ca',
    in_us: market !== 'us',
    set_price_cad: market === 'ca' ? null : prev.set_price_cad ?? null,
    set_price_usd: market === 'us' ? null : prev.set_price_usd ?? null,
    set_costs: withoutMarketCosts(prev.set_costs, market),
  }));
  const tickSave = batchTicker(task?.part(0.2, toDelete.length ? 0.6 : 1), upserts.length, 200, `Taking ${upserts.length} SKUs off the list`);
  for (let i = 0; i < upserts.length; i += 200) {
    tickSave(i);
    const { error } = await supabase.from('promotion_prices').upsert(upserts.slice(i, i + 200), { onConflict: 'promotion_id,sku' });
    if (error) throw error;
  }
  const tickDelete = batchTicker(task?.part(upserts.length ? 0.6 : 0.2, 1), toDelete.length, 200, `Removing ${toDelete.length} SKUs`);
  for (let i = 0; i < toDelete.length; i += 200) {
    tickDelete(i);
    const { error } = await supabase.from('promotion_prices').delete().in('id', toDelete.slice(i, i + 200).map((r) => r.id));
    if (error) throw error;
  }

  // A Stylish event by price: the prices given for the products that left go
  // with them (read fresh — the page's copy may be older than the last save).
  if (promotion.stylish_discount?.mode === 'price') {
    const { data: fresh, error } = await supabase.from('promotions').select('stylish_discount').eq('id', promotion.id).maybeSingle();
    if (error) throw error;
    const discount = fresh?.stylish_discount;
    if (discount?.mode === 'price') {
      const gone = new Set(leaving.map((r) => r.sku));
      let dropped = 0;
      const prices = Object.fromEntries(Object.entries(discount.prices ?? {}).map(([m, list]) => {
        if (market && m !== market) return [m, list];
        const kept = Object.fromEntries(Object.entries(list ?? {}).filter(([sku]) => !gone.has(sku)));
        dropped += Object.keys(list ?? {}).length - Object.keys(kept).length;
        return [m, kept];
      }));
      if (dropped) {
        const { error: saveErr } = await supabase.from('promotions').update({ stylish_discount: { ...discount, prices } }).eq('id', promotion.id);
        if (saveErr) throw saveErr;
      }
    }
  }
  task?.progress(1);

  logActivity({
    action: 'update',
    entityType: 'promotion',
    entityId: String(promotion.id),
    summary: `Removed ${leaving.length} product${leaving.length === 1 ? '' : 's'} from ${market ? `the ${label} list of ` : ''}"${promotion.name}"`,
    // What each one held, so a product removed by mistake can be put back as it was.
    metadata: {
      market,
      removed_rows: toDelete.length,
      kept_on_the_other_list: toKeep.length,
      products: leaving.slice(0, 200).map((r) => ({ sku: r.sku, in_ca: onMarketList(r, 'ca'), in_us: onMarketList(r, 'us'), set_price_cad: r.set_price_cad ?? null, set_price_usd: r.set_price_usd ?? null, set_costs: r.set_costs ?? {} })),
    },
  });
  return { market, left: leaving.length, removed: toDelete.length, leftSkus: leaving.map((r) => r.sku), joinedSkus: [], notInPim: [] };
}

/**
 * Mark a draft promotion as active WITHOUT touching store pricing — for
 * promotions that were already uploaded to the marketplaces outside the PIM.
 */
/**
 * A monthly promotion's days PER MARKET (user rule 2026-09-30: "las fechas de
 * las promo son por país" — October: Canada Oct 1–21, USA Oct 1–31). `dates`
 * = { us, ca }, each { starts_on, ends_on } or null for that market's
 * calendar. A market's dates rule every channel of that market: files, Wix
 * pricing, Best Buy, Walmart and the activation cron.
 */
export async function updatePromotionMarketDates(promotion, dates) {
  // The promotion-wide pair carries Canada's days (else the USA's) for code
  // that reads only that pair — deployed edge functions until they know the
  // per-market pairs; promoWindow() prefers each market's own.
  const wide = dates?.ca ?? dates?.us ?? null;
  const patch = { starts_on: wide?.starts_on ?? null, ends_on: wide?.ends_on ?? null };
  const parts = [];
  for (const [m, label] of [['us', 'USA'], ['ca', 'Canada']]) {
    const d = dates?.[m] ?? null;
    const both = Boolean(d?.starts_on) && Boolean(d?.ends_on);
    if ((d?.starts_on || d?.ends_on) && !both) throw new Error(`${label}: set both dates, or leave it on the calendar.`);
    if (both && d.ends_on < d.starts_on) throw new Error(`${label}: the end date is before the start date.`);
    // A day that is changed is never before today; the days the market already had stay (user, 2026-11-20).
    const had = promoWindow(promotion, m);
    const past = both ? pastDaysProblem(d.starts_on, d.ends_on, { was: { start: had.start, end: had.end }, label }) : null;
    if (past) throw new Error(past);
    patch[`${m}_starts_on`] = both ? d.starts_on : null;
    patch[`${m}_ends_on`] = both ? d.ends_on : null;
    parts.push(`${label} ${both ? `${d.starts_on} to ${d.ends_on}` : 'on its calendar'}`);
  }
  const { error } = await supabase.from('promotions').update(patch).eq('id', promotion.id);
  if (error) throw error;
  logActivity({
    action: 'update',
    entityType: 'promotion',
    entityId: String(promotion.id),
    target: 'pim',
    summary: `"${promotion.name}" dates: ${parts.join(' · ')}`,
    metadata: patch,
  });
}

/**
 * Rename a promotion of any kind and any status (user, 2026-11-11: "habilita
 * la opción de cambiar nombre de promociones, tanto monthly como todas las
 * demás"). The name is a label: files, sends and automations go by the
 * promotion's id, dates and lists, so nothing else changes — the Activity Log
 * keeps the name each entry was written with, and this change's own entry
 * carries both.
 */
export async function renamePromotion(promotion, name) {
  const clean = String(name ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) throw new Error('The promotion needs a name.');
  if (clean === promotion.name) return clean;
  const { error } = await supabase.from('promotions').update({ name: clean }).eq('id', promotion.id);
  if (error) throw error;
  logActivity({
    action: 'update',
    entityType: 'promotion',
    entityId: String(promotion.id),
    target: 'pim',
    summary: `Renamed ${KIND_NOUN[promotion.kind ?? 'monthly'] ?? 'promotion'} "${promotion.name}" to "${clean}"`,
    metadata: { before: promotion.name, after: clean },
  });
  return clean;
}

/**
 * Custom dates for a flash deal / special event (both or none) — one pair,
 * the portal's dates, for every market. Pass nulls to go back to the
 * calendar. Monthly promotions use updatePromotionMarketDates.
 */
export async function updatePromotionDates(promotion, { starts_on, ends_on }) {
  const both = Boolean(starts_on) && Boolean(ends_on);
  if ((starts_on || ends_on) && !both) throw new Error('Set both dates, or clear both to use the market calendar.');
  if (both && ends_on < starts_on) throw new Error('The end date is before the start date.');
  // A day that is changed is never before today; the days it already had stay (user, 2026-11-20).
  const past = both ? pastDaysProblem(starts_on, ends_on, { was: { start: promotion.starts_on, end: promotion.ends_on } }) : null;
  if (past) throw new Error(past);
  const { error } = await supabase
    .from('promotions')
    .update({ starts_on: both ? starts_on : null, ends_on: both ? ends_on : null })
    .eq('id', promotion.id);
  if (error) throw error;
  logActivity({
    action: 'update',
    entityType: 'promotion',
    entityId: String(promotion.id),
    target: 'pim',
    summary: both ? `"${promotion.name}" runs on custom dates ${starts_on} to ${ends_on}` : `"${promotion.name}" back on the market calendar`,
    metadata: { starts_on: both ? starts_on : null, ends_on: both ? ends_on : null },
  });
}

/**
 * Which of `skus` are already in a MONTHLY promotion that runs on a day of
 * [startsOn, endsOn]: { promotion, skus, rows: [{ sku, market, price }] } — a
 * row per market whose own window overlaps and whose list holds the product,
 * with the price the promotion gives it there. Used before creating a flash
 * deal or an event (rule 2026-09-22): the caller says "adds nothing" only
 * where the deal's price is not under that one (a Purple event lowers an
 * Orange monthly price — the warning used to name those too, 2026-11-12).
 */
export async function monthlyOverlap(startsOn, endsOn, skus) {
  const { data, error } = await supabase
    .from('promotions')
    .select('id, name, period, starts_on, ends_on, ca_starts_on, ca_ends_on, us_starts_on, us_ends_on, promotion_prices(sku, in_ca, in_us, promo_price_cad, promo_price_usd)')
    .eq('kind', 'monthly')
    .in('status', ['draft', 'active']);
  if (error) throw error;
  const wanted = new Set(skus);
  for (const p of data ?? []) {
    const rows = [];
    for (const market of ['ca', 'us']) {
      const w = promoWindow(p, market);
      if (!(w.start <= endsOn && w.end >= startsOn)) continue;
      for (const r of p.promotion_prices ?? []) {
        if (wanted.has(r.sku) && onMarketList(r, market)) rows.push({ sku: r.sku, market, price: market === 'us' ? r.promo_price_usd : r.promo_price_cad });
      }
    }
    if (rows.length) return { promotion: p.name, skus: [...new Set(rows.map((r) => r.sku))].sort(), rows };
  }
  return { promotion: null, skus: [], rows: [] };
}

export async function markPromotionActive(promotion) {
  const { error } = await supabase
    .from('promotions')
    .update({ status: 'active', activated_at: new Date().toISOString() })
    .eq('id', promotion.id);
  if (error) throw error;
  logActivity({
    action: 'update',
    entityType: 'promotion',
    entityId: String(promotion.id),
    summary: `Marked promotion "${promotion.name}" as active (already live on marketplaces)`,
  });
}

/**
 * Merge more pasted rows into an existing promotion (upsert by SKU).
 */
export async function addPricesToPromotion(promotionId, { currency, rows }) {
  const { data: prods, error: prodErr } = await supabase.from('products').select('sku');
  if (prodErr) throw prodErr;
  const pimSkus = new Set((prods ?? []).map((p) => p.sku));
  const valid = rows.filter((r) => pimSkus.has(r.sku));
  const notInPim = rows.filter((r) => !pimSkus.has(r.sku)).map((r) => r.sku);

  const col = currency === 'usd' ? 'promo_price_usd' : 'promo_price_cad';
  const priceRows = valid.map((r) => ({ promotion_id: promotionId, sku: r.sku, [col]: r.price }));
  for (let i = 0; i < priceRows.length; i += 200) {
    const { error } = await supabase
      .from('promotion_prices')
      .upsert(priceRows.slice(i, i + 200), { onConflict: 'promotion_id,sku' });
    if (error) throw error;
  }
  return { added: valid.length, notInPim };
}

export async function removePromotionPrice(rowId) {
  const { error } = await supabase.from('promotion_prices').delete().eq('id', rowId);
  if (error) throw error;
}

/**
 * The discounts a monthly promotion scheduled on Best Buy, taken off — before
 * the promotion is deleted, while the PIM still knows what it sent
 * (`scheduledDiscountClears`). Nothing to send is an outcome, not an error.
 * When Best Buy cannot be reached it throws, and the promotion is NOT
 * deleted: deleted first, its discounts would stay on Best Buy with nothing
 * in the PIM that knew of them (2026-12-03: 14 offers sold under their MAP
 * on a discount a promotion deleted three weeks before had scheduled).
 * → { cleared, skipped?, import_id?, lines_in_error? }
 */
export async function clearBestBuySchedule(promotion, { task = null } = {}) {
  const { lines, skipped } = scheduledDiscountClears(promotion);
  if (!lines.length) return { cleared: 0, skipped };
  const settings = await getAppSetting('promo_automation', {});
  // Best Buy's sends are switched off in Settings: nothing is sent there, and the outcome says so.
  if (settings.enabled === false || settings.bestbuy === false) return { cleared: 0, skipped: 'automation off', left: lines.length };
  task?.step(`Taking ${lines.length} scheduled discount${lines.length === 1 ? '' : 's'} off Best Buy…`);
  let res;
  try {
    res = await pushBestBuyPrices(lines);
  } catch (err) {
    // Every product of the schedule is switched off for Best Buy: the price function sends them nothing.
    if (/excluded from Best Buy/i.test(err?.message ?? '')) return { cleared: 0, skipped: 'switched off for Best Buy' };
    throw new Error(`Best Buy could not take off the ${lines.length} discount${lines.length === 1 ? '' : 's'} this promotion scheduled there, so it was not deleted — try again in a minute. (${err?.message ?? 'no answer'})`, { cause: err });
  }
  return { cleared: Math.max(0, (res?.pushed ?? lines.length) - (res?.lines_in_error ?? 0)), import_id: res?.import_id ?? null, lines_in_error: res?.lines_in_error ?? 0 };
}

/**
 * Deletes a promotion with its price list. A monthly promotion's discounts
 * on Best Buy come off first (`clearBestBuySchedule`); a deal's prices on the
 * stores are taken back by their own automations once the deal is gone.
 * → { bestBuy } — what happened on Best Buy, for the page's message.
 */
export async function deletePromotion(promotionId, { task = null } = {}) {
  const { data: promo, error: readErr } = await supabase
    .from('promotions')
    .select('id, name, kind, bb_schedule')
    .eq('id', promotionId)
    .maybeSingle();
  if (readErr) throw readErr;
  const bestBuy = promo ? await clearBestBuySchedule(promo, { task }) : { cleared: 0 };
  const { error } = await supabase.from('promotions').delete().eq('id', promotionId);
  if (error) throw error;
  logActivity({
    action: 'delete',
    entityType: 'promotion',
    entityId: String(promotionId),
    summary: `Deleted promotion #${promotionId}${promo?.name ? ` "${promo.name}"` : ''}` +
      (bestBuy.cleared ? ` — the ${bestBuy.cleared} discount${bestBuy.cleared === 1 ? '' : 's'} it had scheduled on Best Buy taken off` : '') +
      (bestBuy.skipped === 'automation off' ? ` — Best Buy's sends are off in Settings: its ${bestBuy.left} scheduled discount${bestBuy.left === 1 ? '' : 's'} stay there` : ''),
    metadata: { name: promo?.name ?? null, kind: promo?.kind ?? null, bestbuy: bestBuy, ...(promo?.bb_schedule ? { bb_schedule: promo.bb_schedule } : {}) },
  });
  return { bestBuy };
}

/**
 * Apply the promotion to the store pricing: for every member SKU with a CAD
 * promo price, set on_sale + sale_price_cad in the PIM. Does NOT push —
 * pushes are always a separate, manual step. `task` (optional taskProgress
 * reporter) counts the products.
 */
export async function applyPromotion(promotion, { task = null } = {}) {
  task?.progress(0, "Reading the promotion's products…");
  const prices = await getPromotionPrices(promotion.id);
  const withCad = prices.filter((r) => r.promo_price_cad != null);
  const each = task?.part(0.05, 0.95);
  for (const [i, row] of withCad.entries()) {
    each?.count(i, withCad.length, `Product ${i + 1} of ${withCad.length} · ${row.sku}`);
    const { error } = await supabase
      .from('products')
      .update({ on_sale: true, sale_price_cad: row.promo_price_cad })
      .eq('sku', row.sku);
    if (error) throw error;
  }
  task?.progress(0.95, 'Marking the promotion active…');
  const { error } = await supabase
    .from('promotions')
    .update({ status: 'active', activated_at: new Date().toISOString() })
    .eq('id', promotion.id);
  if (error) throw error;
  task?.progress(1);

  logActivity({
    action: 'update',
    entityType: 'promotion',
    entityId: String(promotion.id),
    summary: `Applied promotion "${promotion.name}" to PIM pricing (${withCad.length} SKUs on sale)`,
    metadata: { skus: withCad.length },
  });
  return { applied: withCad.length };
}

/**
 * End the promotion: clear on_sale/sale_price_cad on every member SKU.
 * Does NOT push — same manual rule. `task` (optional taskProgress reporter)
 * counts the products.
 */
export async function endPromotion(promotion, { task = null } = {}) {
  // A flash deal, MK event or peak season event only ends: it never owned the
  // products' sale fields (clearing them took November's price off the members
  // of an Amazon deal). What it put on a Sinks Direct store goes back by
  // itself (sinksdirect-deals).
  if ((promotion.kind ?? 'monthly') !== 'monthly') {
    const { error } = await supabase
      .from('promotions')
      .update({ status: 'ended', ended_at: new Date().toISOString() })
      .eq('id', promotion.id);
    if (error) throw error;
    task?.progress(1);
    logActivity({
      action: 'update',
      entityType: 'promotion',
      entityId: String(promotion.id),
      summary: `Ended ${KIND_NOUN[promotion.kind] ?? 'promotion'} "${promotion.name}"`,
    });
    return { cleared: 0, deal: true };
  }
  task?.progress(0, "Reading the promotion's products…");
  const prices = await getPromotionPrices(promotion.id);
  const each = task?.part(0.05, 0.95);
  for (const [i, row] of prices.entries()) {
    each?.count(i, prices.length, `Product ${i + 1} of ${prices.length} · ${row.sku}`);
    const { error } = await supabase
      .from('products')
      .update({ on_sale: false, sale_price_cad: null })
      .eq('sku', row.sku);
    if (error) throw error;
  }
  task?.progress(0.95, 'Marking the promotion ended…');
  const { error } = await supabase
    .from('promotions')
    .update({ status: 'ended', ended_at: new Date().toISOString() })
    .eq('id', promotion.id);
  if (error) throw error;
  task?.progress(1);

  logActivity({
    action: 'update',
    entityType: 'promotion',
    entityId: String(promotion.id),
    summary: `Ended promotion "${promotion.name}" (${prices.length} SKUs back to regular price)`,
    metadata: { skus: prices.length },
  });
  return { cleared: prices.length };
}

/**
 * Schedule the promotion's CAD prices on Best Buy as Mirakl SCHEDULED
 * discounts for exactly the promo month — Mirakl turns them on at 00:00 of
 * the start date and off after the end date on its own, so nothing needs to
 * run at midnight. Called automatically after a promo list is loaded or
 * updated (honors the 'promo_automation' switches; re-running overwrites the
 * previous schedule, so updates are safe). Only SKUs with a live Best Buy
 * offer in the latest snapshot are sent; the regular price rides along as the
 * PIM MAP so stale MAPs get corrected in the same import. `task` (optional
 * taskProgress reporter) only says what it is doing: one Mirakl import has
 * no share to measure, so the card keeps its moving stripe.
 */
export async function autoScheduleBestBuyPromo(promotion, { task = null } = {}) {
  task?.step('Checking the automation switches…');
  const settings = await getAppSetting('promo_automation', {});
  if (settings.enabled === false || settings.bestbuy === false) return { skipped: 'automation off' };

  const window = promoWindow(promotion, 'ca');
  if (window.end < etToday()) return { skipped: 'past promotion' };

  task?.step("Reading the promotion's Best Buy products…");
  const { rows: prices, excluded } = await promotionMembersFor(promotion, 'bestbuy');
  const members = prices.filter((r) => r.promo_price_cad != null);
  if (!members.length) return { skipped: excluded.length ? 'every member is excluded from Best Buy' : 'no CAD prices yet' };

  task?.step('Reading the Best Buy offers and MAPs…');
  const { data: snap, error: snapErr } = await supabase
    .from('channel_health')
    .select('results')
    .eq('channel', 'bestbuy')
    .order('run_at', { ascending: false })
    .limit(1);
  if (snapErr) throw snapErr;
  const listed = new Set((snap?.[0]?.results ?? []).map((o) => o.sku));

  const mapBySku = new Map();
  const skus = members.map((r) => r.sku);
  for (let i = 0; i < skus.length; i += 100) {
    const { data, error } = await supabase
      .from('products')
      .select('sku, map_cad')
      .in('sku', skus.slice(i, i + 100));
    if (error) throw error;
    for (const p of data ?? []) mapBySku.set(p.sku, p.map_cad);
  }

  // Canada window (first Thursday → day before the next first Thursday). A
  // window that already began goes live right away (bestbuy-push-price moves
  // its start to a couple of minutes from now).
  const start = window.start > etToday() ? window.start : etToday();
  const end = window.end;
  const updates = [];
  const skippedAtOrAboveMap = [];
  for (const m of members) {
    if (!listed.has(m.sku)) continue;
    const map = mapBySku.get(m.sku);
    if (map != null && m.promo_price_cad >= map) { skippedAtOrAboveMap.push(m.sku); continue; }
    updates.push({
      sku: m.sku,
      ...(map != null ? { price: map } : {}),
      discount_price: m.promo_price_cad,
      discount_start_date: start,
      discount_end_date: end,
    });
  }
  const notListed = members.length - updates.length - skippedAtOrAboveMap.length;
  // SKUs this promotion scheduled before that left its Canada list (a new
  // file replaces the list) lose the discount — only one that began in this
  // promotion's window, so another promotion's discount stays.
  const sending = new Set(updates.map((u) => u.sku));
  const left = (promotion.bb_schedule?.skus ?? []).filter((s) => !sending.has(s));
  const clears = left.map((sku) => ({ sku, clear_discount: { start: window.start, end: window.end } }));

  // An offer holds ONE discount: offers still running another promotion's
  // discount (next month's list loaded early) keep it — promo-apply sends
  // them the day before this window, or on its first day.
  let res = null;
  if (updates.length || clears.length) {
    task?.step(`Sending ${updates.length + clears.length} offer${updates.length + clears.length === 1 ? '' : 's'} to Best Buy…`);
    res = await pushBestBuyPrices([...updates, ...clears], { protectRunning: { start: window.start, end: window.end } });
  }
  task?.step('Saving the schedule…');
  const kept = new Set(res?.kept_running ?? []);

  const report = {
    at: new Date().toISOString(),
    period: promotion.period,
    start,
    end,
    scheduled: Math.max(0, updates.length - kept.size - (res?.lines_in_error ?? 0)),
    attempted: updates.length,
    not_listed: notListed,
    skipped_at_or_above_map: skippedAtOrAboveMap,
    kept_running: [...kept],
    cleared: clears.length,
    skus: updates.map((u) => u.sku).filter((s) => !kept.has(s)),
    import_id: res?.import_id ?? null,
    lines_in_error: res?.lines_in_error ?? 0,
  };
  // With offers left for later the promotion stays unstamped, so the
  // automation's pass sends them.
  const { error: upErr } = await supabase
    .from('promotions')
    .update({ bb_scheduled_at: kept.size ? null : report.at, bb_schedule: report })
    .eq('id', promotion.id);
  if (upErr) throw upErr;

  logActivity({
    action: 'push',
    entityType: 'promotion',
    entityId: String(promotion.id),
    target: 'bestbuy',
    summary: `Scheduled "${promotion.name}" on Best Buy — ${report.scheduled} discounts for ${start} → ${end}` +
      (notListed ? ` · ${notListed} not listed there` : '') +
      (kept.size ? ` · ${kept.size} still running another promotion (sent when this one starts)` : '') +
      (clears.length ? ` · discount removed from ${clears.length} no longer on the list` : ''),
    metadata: report,
  });
  return report;
}

export const WALMART_MARKETS = { ca: 'Walmart Canada', us: 'Walmart USA' };

/** What Walmart holds today as the promotion of one SKU on a market (their SKU, i.e. the alias when there is one). Read-only. */
export async function readWalmartPromo(sku, market = 'ca') {
  const { data, error } = await supabase.functions.invoke('walmart-push-promo', { body: { mode: 'promo', market, sku } });
  if (error) throw new Error(error.message ?? 'walmart-push-promo failed');
  if (data?.error) throw new Error(data.error);
  return data;
}

/**
 * Schedule the promotion on a Walmart market as promotional prices —
 * Canada: feed PRICE_AND_PROMOTION (regular price = MAP CAD, promo = promo
 * MAP CAD, the Canada window); USA: feed `promo` (promo MAP USD against MAP
 * USD, the USA window). Walmart turns it on and off by itself. The
 * promo-apply cron does this the day before each window opens; here it is
 * by hand. `skus` restricts the push (controlled tests, no stamp); `dryRun`
 * returns the lines and the payload and sends nothing.
 */
export async function scheduleWalmartPromo(promotion, market = 'ca', { skus = null, dryRun = false } = {}) {
  const { data, error } = await supabase.functions.invoke('walmart-push-promo', {
    body: { mode: 'push', market, promotionId: promotion.id, dryRun, ...(skus ? { skus } : {}) },
  });
  if (error) throw new Error(error.message ?? 'walmart-push-promo failed');
  if (data?.error) throw new Error(data.error);
  if (!dryRun) {
    logActivity({
      action: 'push',
      entityType: 'promotion',
      entityId: String(promotion.id),
      target: `walmart_${market}`,
      summary: `Scheduled "${promotion.name}" on ${WALMART_MARKETS[market] ?? market} — ${data.attempted} promo prices (feed ${data.feedId ?? '?'})` +
        (data.itemsFailed ? ` · ${data.itemsFailed} rejected` : '') + (data.not_listed ? ` · ${data.not_listed} not listed there` : ''),
      metadata: { market, feed_id: data.feedId, attempted: data.attempted, failed: data.itemsFailed ?? 0, not_listed: data.not_listed, skus: skus ?? null },
    });
  }
  return data;
}

/**
 * Takes the promotion's Walmart Canada promo off SKUs that left its Canada
 * list — the function reads each SKU's live promo and deletes only the one
 * of this promotion's window. `dryRun` returns the payload.
 */
export async function removeWalmartPromo(promotion, skus, { dryRun = false } = {}) {
  const { data, error } = await supabase.functions.invoke('walmart-push-promo', {
    body: { mode: 'delete', market: 'ca', promotionId: promotion.id, skus, dryRun },
  });
  if (error) throw new Error(error.message ?? 'walmart-push-promo failed');
  if (data?.error) throw new Error(data.error);
  if (!dryRun && data.to_delete) {
    logActivity({
      action: 'push',
      entityType: 'promotion',
      entityId: String(promotion.id),
      target: 'walmart_ca',
      summary: `Removed "${promotion.name}" from ${data.to_delete} SKU${data.to_delete === 1 ? '' : 's'} on Walmart Canada (no longer on the Canada list, feed ${data.feedId ?? '?'})`,
      metadata: { feed_id: data.feedId, skus, no_promo: data.no_promo },
    });
  }
  return data;
}

/**
 * After a new Canada file replaced the list of a promotion already scheduled
 * on Walmart Canada: SKUs that left lose its promo there. SKUs that joined
 * are NOT sent from here — after a list was emptied every SKU "joins" and
 * Walmart already holds most of them; they go from the Walmart row of the
 * Marketplaces panel (preview first). The removal runs only once
 * walmart-push-promo knows the delete mode (a dry run answers `to_delete`).
 */
// `task` (optional taskProgress reporter) only says what it is doing (the
// card keeps its moving stripe: two calls to Walmart, nothing to count).
export async function syncWalmartCaList(promotion, { leftSkus = [], task = null } = {}) {
  if (!leftSkus.length) return {};
  // An older walmart-push-promo reads mode "delete" as a push: its dry run
  // fails or answers without `to_delete` — nothing is sent either way.
  task?.step(`Checking the Walmart Canada promo of ${leftSkus.length} SKU${leftSkus.length === 1 ? '' : 's'} that left the list…`);
  const probe = await removeWalmartPromo(promotion, leftSkus, { dryRun: true }).catch((err) => ({ probeError: err.message }));
  if (probe?.to_delete === undefined) return { skipped: probe?.probeError ?? 'walmart-push-promo has no delete mode yet' };
  if (!probe.to_delete) return { removed: probe };
  task?.step(`Removing the promo from ${probe.to_delete} SKU${probe.to_delete === 1 ? '' : 's'} on Walmart Canada…`);
  return { removed: await removeWalmartPromo(promotion, leftSkus) };
}

/**
 * Push the promotion's member products to Wix (only those linked), one by
 * one with progress. Used after apply AND after end — it just syncs the
 * products' current pricing state to the store.
 */
export async function pushPromotionToWix(promotion, onProgress) {
  const prices = await getPromotionPrices(promotion.id);
  const skus = prices.map((r) => r.sku);
  const { data: prods, error } = await supabase
    .from('products')
    .select('sku, wix_product_id')
    .in('sku', skus);
  if (error) throw error;
  const linked = (prods ?? []).filter((p) => p.wix_product_id).map((p) => p.sku);

  let done = 0;
  const failures = [];
  for (const sku of linked) {
    try {
      await pushProductToWix(sku);
    } catch (err) {
      failures.push(`${sku}: ${err.message}`);
    }
    done += 1;
    onProgress?.({ done, total: linked.length });
  }
  return { pushed: done - failures.length, total: linked.length, notLinked: skus.length - linked.length, failures };
}
