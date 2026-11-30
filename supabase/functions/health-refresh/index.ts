// Stylish PIM — scheduled channel + listing-health refresh.
//
// Runs twice a day via pg_cron (11:00 & 18:00 UTC = 7 am & 2 pm Venezuela):
//   1. Pulls the read-only channel states (Best Buy offers, Walmart US items,
//      Walmart CA feed) by invoking the existing pull functions, and persists
//      the same channel_health snapshots the browser flows write.
//   2. Re-scores the whole catalog with the shared listing-health pipeline
//      (supabase/functions/_shared/listingHealth.js — the exact same rules
//      the app uses) and persists the per-marketplace summaries the
//      Dashboard reads (channel = 'listing_health'). Since 2026-11-30 that
//      includes the marketplaces the PIM is not connected to (Amazon, Home
//      Depot, Rona, Lowe's, Menards, BB&B / Overstock): nothing is pulled for
//      them — their rows are built from the ids and page links the PIM keeps,
//      the last reading of each store page and Price Alignment's own report
//      (loadPageMaps below).
//
// Shared files a deploy uploads with it: listingHealth.js, listingHealthPages.js,
// pageStores.js, priceAlignmentReport.js, homeDepotCaNlp.js, priceTolerance.js,
// promoCalendar.ts, wixSites.ts, completeness.js and what that one imports.
//
// The Wayfair spec audit is NOT run here — it stays a manual ~1 min run from
// the Wayfair workspace; the re-score simply uses its latest snapshot.
//
// Auth: `x-cron-secret` header matching the CRON_SECRET function secret
// (deployed with --no-verify-jwt so pg_net can call it), or the service_role
// key as Bearer for manual runs and for the functions that ask for one
// channel's snapshot ({ only: [...] }, see runOnly). Body {"sync": true} waits for completion
// and returns the full report (for testing); otherwise the work continues
// in the background and a 202 is returned immediately so short pg_net
// timeouts can't kill the run.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
// @ts-ignore — plain JS module shared with the browser app
import { buildListingHealthData, buildSummaryRows, channelSnapshotRows } from "../_shared/listingHealth.js";
// @ts-ignore — plain JS module shared with the browser app
import { buildPageMaps, PAGE_ALIAS_NAMES, PAGE_HEALTH_RETAILERS } from "../_shared/listingHealthPages.js";
// @ts-ignore — plain JS module shared with the browser app
import { alignTargets, createPriceAlignment } from "../_shared/priceAlignmentReport.js";
// @ts-ignore — plain JS module shared with the browser app
import { completenessContext, inCompleteness, scoreCompleteness, snapshotMetrics } from "../_shared/completeness.js";
import { etToday, promoWindow, windowContains } from "../_shared/promoCalendar.ts";
import { WIX_SITES, siteSells, type WixSite } from "../_shared/wixSites.ts";
import { priceOff } from "../_shared/priceTolerance.js";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function rest(path: string, init: RequestInit = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) throw new Error(`${path} → ${res.status}: ${await res.text()}`);
  return res;
}

async function restSelect(path: string) {
  return (await rest(path)).json();
}

async function restInsert(table: string, rows: unknown) {
  await rest(table, {
    method: "POST",
    body: JSON.stringify(rows),
    headers: { Prefer: "return=minimal" },
  });
}

// Invoke a sibling edge function with the service key.
async function invokeFn(name: string, body: unknown = {}) {
  const res = await fetch(`${SUPABASE_URL}/functions/v1/${name}`, {
    method: "POST",
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok || data?.error) throw new Error(data?.error ?? `${name} ${res.status}`);
  return data;
}

async function latestSnapshotMap(channel: string) {
  try {
    const rows = await restSelect(
      `channel_health?channel=eq.${channel}&select=results&order=run_at.desc&limit=1`,
    );
    const results = rows?.[0]?.results;
    if (Array.isArray(results)) {
      return new Map(results.map((r: { sku: string }) => [r.sku, r]));
    }
  } catch {
    // score without sync data rather than failing the run
  }
  return null;
}

// ---- The marketplaces read from their store pages ----
//
// The app's api/listingHealthPages.js, server side: the same reads, the same
// builder (buildPageMaps). Nothing is asked of a store. Null when a read
// fails: those marketplaces are then left out of the run — no summary, no KPI
// row — instead of scored on the PIM's fields alone.
async function loadPageMaps(list: { sku: string }[]) {
  const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  // Every row of a read, 1,000 at a time (the API's limit), in a stable order.
  // deno-lint-ignore no-explicit-any
  async function readAll(table: string, columns: string, filter: (q: any) => any, order: string[]) {
    const out: Record<string, unknown>[] = [];
    for (let from = 0; ; from += 1000) {
      let q = filter(db.from(table).select(columns));
      for (const o of order) q = q.order(o);
      const { data, error } = await q.range(from, from + 999);
      if (error) throw new Error(`${table}: ${error.message}`);
      out.push(...(data ?? []));
      if (!data || data.length < 1000) break;
    }
    return out;
  }
  // One run reads each thing once.
  const memo = new Map<string, Promise<unknown>>();
  const sharedLoad = (key: string, loader: () => Promise<unknown>) => {
    if (!memo.has(key)) memo.set(key, loader());
    return memo.get(key);
  };
  const alignment = createPriceAlignment({ db, sharedLoad });
  const targets = alignTargets(WIX_SITES) as Record<string, unknown>;

  const [aliases, amazon, links, readings, inventory, ...reports] = await Promise.all([
    // deno-lint-ignore no-explicit-any
    readAll("product_aliases", "id, sku, marketplace, alias", (q: any) => q.in("marketplace", PAGE_ALIAS_NAMES), ["id"]),
    // deno-lint-ignore no-explicit-any
    readAll("amazon_links", "marketplace, sku, seller_sku, asin", (q: any) => q, ["marketplace", "sku"]),
    // deno-lint-ignore no-explicit-any
    readAll("product_where_to_buy", "sku, retailer, url", (q: any) => q.in("retailer", PAGE_HEALTH_RETAILERS), ["sku", "retailer"]),
    alignment.pageReadings() as Promise<{ retailer: string }[]>,
    // deno-lint-ignore no-explicit-any
    readAll("product_inventory", "market, sku, available", (q: any) => q, ["market", "sku"]),
    // A store's report failing leaves its price unjudged, nothing else.
    ...(PAGE_HEALTH_RETAILERS as string[]).map((retailer) => alignment.latestReport(targets[retailer]).catch(() => null)),
  ]);
  const stock: Record<string, Map<string, number>> = { ca: new Map(), us: new Map() };
  for (const r of inventory as { market: string; sku: string; available: number | null }[]) stock[r.market]?.set(r.sku, Number(r.available) || 0);
  return buildPageMaps({
    products: list,
    aliases,
    amazon,
    links,
    readings: readings.filter((r) => (PAGE_HEALTH_RETAILERS as string[]).includes(r.retailer)),
    reports: Object.fromEntries((PAGE_HEALTH_RETAILERS as string[]).map((retailer, i) => [retailer, reports[i]])),
    stock,
  });
}

// ---- Channel pulls (mirror the browser flows in bestbuySync/walmartSync) ----

async function refreshBestBuy() {
  const { total, offers } = await invokeFn("bestbuy-pull-offers");
  // Best Buy sells at MAP CAD (its MSRP was the reference until 2026-11-10 and
  // nearly every offer read as a price difference).
  const prods = await restSelect("products?select=sku,map_cad");
  const mapBySku = new Map(prods.map((p: { sku: string; map_cad: number }) => [p.sku, p.map_cad]));

  const results = offers.map((o: { sku: string; price: number | null }) => ({
    ...o,
    map: mapBySku.get(o.sku) ?? null,
  }));
  const priceMismatches = results.filter(
    // `origin_price`: the offer's own price; `price` is the discounted one while a promotion runs.
    (o: { map: number | null; price: number | null; origin_price?: number | null }) => o.map != null && (o.origin_price ?? o.price) != null && priceOff(Number(o.origin_price ?? o.price), Number(o.map)),
  ).length;

  await restInsert("channel_health", [{
    channel: "bestbuy",
    target: "marketplace.bestbuy.ca",
    total,
    in_sync: results.filter((o: { active: boolean }) => o.active).length,
    with_diffs: priceMismatches,
    errors: results.filter((o: { quantity: number | null }) => (o.quantity ?? 0) === 0).length,
    partial: false,
    results,
  }]);
  return { total, priceMismatches };
}

// Walmart Canada reads 40 promotions a pull, the ones the report would flag
// first. When more are left — the morning a monthly promotion changes, every
// member is — the next pulls are left to channel-deals, which takes an owed
// snapshot every 10 minutes (its state's `photo`): the report is whole within
// the hour instead of after three more daily pulls (user, 2026-11-13).
async function oweWalmartCaSnapshot() {
  try {
    const rows = await restSelect("app_settings?key=eq.channel_deals_state&select=value");
    const value = (rows?.[0]?.value ?? {}) as Record<string, Record<string, unknown>>;
    value.walmart_ca = { sig: "", next_at: 0, ...(value.walmart_ca ?? {}), photo: true, photos: 0 };
    await rest("app_settings?on_conflict=key", {
      method: "POST",
      body: JSON.stringify([{ key: "channel_deals_state", value, updated_at: new Date().toISOString() }]),
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    });
  } catch (err) {
    console.error("health-refresh: the next Walmart Canada snapshot was not asked for:", (err as Error).message);
  }
}

async function refreshWalmart(market: "us" | "ca") {
  const pulled = await invokeFn("walmart-pull-items", market === "ca" ? { market: "ca" } : {});
  const { total, items } = pulled;

  const okCount = market === "ca"
    ? items.filter((i: { feedStatus: string }) => i.feedStatus === "SUCCESS").length
    : items.filter((i: { published: string }) => i.published === "PUBLISHED").length;

  await restInsert("channel_health", [{
    channel: market === "ca" ? "walmart_ca" : "walmart_us",
    target: "marketplace.walmartapis.com",
    total,
    in_sync: okCount,
    with_diffs: total - okCount,
    errors: 0,
    partial: false,
    results: items,
  }]);
  const left = market === "ca" ? Math.max(0, Number(pulled.suspects ?? 0) - Number(pulled.promos_checked_now ?? 0)) : 0;
  if (left > 0) await oweWalmartCaSnapshot();
  return { total, okCount, ...(market === "ca" ? { promos_read: pulled.promos_checked_now ?? 0, promos_left: left } : {}) };
}

// Mirror of wixSync.refreshWixCatalog — fleet-level PIM↔Wix drift snapshot,
// one per Wix site. Expected price per site: SinksDirect sites follow the
// monthly promo (market's promo price for members, else MAP; discounted
// price counts as live). Stylish brand sites run their own storefront sales,
// so only the BASE price is compared against MSRP.
async function refreshWix(site: WixSite) {
  const { total, products: wixProducts } = await invokeFn("wix-pull-catalog", { site: site.key });
  const prods = await restSelect(`products?select=sku,brand,base:${site.priceField}`);
  const links = await restSelect(`wix_links?select=sku,wix_product_id&site=eq.${site.key}`);
  // Brand scope: products of a brand this store never carries are out of
  // scope — neither drift nor a broken link (Azuni on the Stylish sites).
  const outOfScope = new Set(
    (prods as { sku: string; brand: string | null }[]).filter((p) => !siteSells(site, p.brand)).map((p) => p.sku),
  );
  let skippedBrand = 0;

  const promoField = site.market === "us" ? "promo_price_usd" : "promo_price_cad";
  const promoBySku = new Map<string, number>();
  if (site.promoAware) {
    const activePromos = await restSelect(
      `promotions?select=period,starts_on,ends_on,ca_starts_on,ca_ends_on,us_starts_on,us_ends_on,promotion_prices(sku,${promoField})&status=eq.active&kind=eq.monthly&order=period.asc`,
    );
    // Market calendar: USA runs the 1st → month end; Canada runs first
    // Thursday → the day before the next first Thursday.
    const day = etToday();
    for (const promo of activePromos as { period: string; starts_on?: string | null; ends_on?: string | null; ca_starts_on?: string | null; ca_ends_on?: string | null; us_starts_on?: string | null; us_ends_on?: string | null; promotion_prices: Record<string, unknown>[] }[]) {
      if (!windowContains(promoWindow(promo, site.market as "us" | "ca"), day)) continue;
      for (const row of promo.promotion_prices ?? []) {
        const v = row[promoField] as number | null;
        if (v != null) promoBySku.set(row.sku as string, v);
      }
    }
  }

  type WixItem = {
    id: string; sku: string | null; name: string; visible: boolean;
    price: number | null; discountedPrice: number | null;
    descriptionLength?: number; imageCount?: number; hasMainImage?: boolean;
    sectionTitles?: string[];
  };
  const wixById = new Map((wixProducts as WixItem[]).map((w) => [w.id, w]));
  const baseBySku = new Map(prods.map((p: { sku: string; base: number | null }) => [p.sku, p.base]));

  const results: Record<string, unknown>[] = [];
  let inSync = 0;
  let priceDiffs = 0;
  let broken = 0;
  for (const p of links as { sku: string; wix_product_id: string }[]) {
    if (outOfScope.has(p.sku)) { skippedBrand += 1; continue; }
    const w = wixById.get(p.wix_product_id);
    if (!w) {
      broken += 1;
      results.push({ sku: p.sku, wix_id: p.wix_product_id, state: "missing" });
      continue;
    }
    const base = (baseBySku.get(p.sku) ?? null) as number | null;
    const livePrice = site.promoAware ? (w.discountedPrice ?? w.price) : w.price;
    const promoPrice = promoBySku.get(p.sku);
    const expected = promoPrice ?? base;
    const priceDiff = priceOff(livePrice, expected); // within ±10 / ±5 counts as aligned (_shared/priceTolerance.js)
    if (priceDiff) priceDiffs += 1;
    if (w.visible) inSync += 1;
    results.push({
      sku: p.sku, wix_id: p.wix_product_id, state: w.visible ? "live" : "hidden",
      name: w.name, price: livePrice, expected: expected ?? null,
      expected_source: promoPrice != null ? "promo" : "map",
      map: base, price_diff: priceDiff,
      // Content fingerprint for listing-health scoring (see wix-pull-catalog).
      description_length: w.descriptionLength ?? null,
      image_count: w.imageCount ?? null,
      has_main_image: w.hasMainImage ?? null,
      section_titles: w.sectionTitles ?? null,
    });
  }
  const pimSkus = new Set(prods.map((p: { sku: string }) => p.sku));
  const orphans = (wixProducts as WixItem[])
    .filter((w) => w.sku && !pimSkus.has(w.sku))
    .map((w) => ({ sku: w.sku, wix_id: w.id, state: "not_in_pim", name: w.name }));

  await restInsert("channel_health", [{
    channel: site.channel,
    target: site.key === "sinksdirect_ca" ? "wixapis.com" : site.key,
    total,
    in_sync: inSync,
    with_diffs: priceDiffs,
    errors: broken,
    partial: false,
    top_offenders: results.filter((r) => r.state === "missing" || r.price_diff).slice(0, 10),
    results: [...results, ...orphans],
  }]);
  return { total, linked: links.length - skippedBrand, skippedBrand, inSync, priceDiffs, broken, orphans: orphans.length };
}

// ---- The full refresh ----

async function runRefresh() {
  const report: {
    ok: boolean;
    steps: Record<string, unknown>;
    errors: string[];
  } = { ok: true, steps: {}, errors: [] };

  // Channel pulls in parallel; one channel being down must not stop the rest.
  const wixSites = Object.values(WIX_SITES);
  const settled = await Promise.allSettled([
    refreshBestBuy(),
    refreshWalmart("us"),
    refreshWalmart("ca"),
    ...wixSites.map((site) => refreshWix(site)),
  ]);
  const [bb, wmUs, wmCa, ...wixResults] = settled;
  if (bb.status === "fulfilled") report.steps.bestbuy = bb.value;
  else report.errors.push(`bestbuy: ${(bb.reason as Error)?.message ?? bb.reason}`);
  if (wmUs.status === "fulfilled") report.steps.walmart_us = wmUs.value;
  else report.errors.push(`walmart_us: ${(wmUs.reason as Error)?.message ?? wmUs.reason}`);
  if (wmCa.status === "fulfilled") report.steps.walmart_ca = wmCa.value;
  else report.errors.push(`walmart_ca: ${(wmCa.reason as Error)?.message ?? wmCa.reason}`);
  wixSites.forEach((site, i) => {
    const r = wixResults[i];
    if (r.status === "fulfilled") report.steps[site.channel] = r.value;
    else report.errors.push(`${site.channel}: ${(r.reason as Error)?.message ?? r.reason}`);
  });

  // Re-score the catalog against the (now fresh) snapshots.
  try {
    const list = await restSelect(
      "products?select=*,product_media(id,storage_path,media_type,is_primary,display_order,image_role,language,document_type)&limit=2000",
    );
    // The marketplaces read from their store pages: left out of this run when
    // they cannot be read, and the run says so.
    const pageMaps = await loadPageMaps(list).catch((err) => {
      report.errors.push(`page marketplaces: ${(err as Error)?.message ?? err}`);
      return null;
    });
    const { perMarketplaceData } = buildListingHealthData(list, {
      pageMaps,
      wayfairMap: await latestSnapshotMap("wayfair"),
      wayfairUsaMap: await latestSnapshotMap("wayfair_usa"),
      bestbuyMap: await latestSnapshotMap("bestbuy"),
      walmartMaps: {
        walmart_us: await latestSnapshotMap("walmart_us"),
        walmart_ca: await latestSnapshotMap("walmart_ca"),
      },
      wixSiteMaps: {
        wix_sinksdirect_us: await latestSnapshotMap("wix_sinksdirect_us"),
        wix_stylish_ca: await latestSnapshotMap("wix_stylish_ca"),
        wix_stylish_us: await latestSnapshotMap("wix_stylish_us"),
        wix_azuni_ca: await latestSnapshotMap("wix_azuni_ca"),
      },
    });
    await restInsert("channel_health", buildSummaryRows(perMarketplaceData));
    report.steps.listing_health = Object.fromEntries(
      Object.entries(perMarketplaceData).map(
        ([mkt, data]) => [mkt, (data as { stats: { avgScore: number } }).stats.avgScore],
      ),
    );

    // Daily KPI snapshot (Analytics): PIM completeness totals per category
    // plus channel coverage. Upsert, so the second run of the day just
    // refreshes the row. History = weekly progress.
    try {
      const today = new Date().toISOString().slice(0, 10);
      const active = (list as Record<string, unknown>[]).filter((p) => p.workflow_status !== "archived");
      // The UPC check sees every non-archived product; obsolete ones are not
      // scored (user, 2026-10-16).
      const ctx = completenessContext(active);
      const scored = active.filter(inCompleteness).map((p) => ({
        sku: p.sku,
        category: p.category,
        workflow_status: p.workflow_status,
        result: scoreCompleteness(p, (p.product_media as unknown[]) ?? [], ctx),
      }));
      const rows = snapshotMetrics(scored, today) as Record<string, unknown>[];
      // Each marketplace's totals — at 100%, issues in all and per check — and,
      // in a row apart, each listing's score and what it fails (Analytics →
      // Progress to 100%). One shape for the cron and the browser.
      rows.push(...(channelSnapshotRows(perMarketplaceData, today) as Record<string, unknown>[]));
      // Price alignment per Wix site from each site's latest catalog pull
      // (rows carry expected + price_diff), and Wayfair spec sync from the
      // latest audit — the same reports the Pricing and Wayfair tabs show.
      const priceSites: [string, string][] = [
        ["sinksdirect_ca", "wix"],
        ["sinksdirect_us", "wix_sinksdirect_us"],
        ["stylish_ca", "wix_stylish_ca"],
        ["stylish_us", "wix_stylish_us"],
        ["azuni_ca", "wix_azuni_ca"],
      ];
      for (const [site, channel] of priceSites) {
        const map = await latestSnapshotMap(channel);
        if (!map) continue;
        let total = 0;
        let aligned = 0;
        for (const r of map.values() as Iterable<Record<string, unknown>>) {
          if (r.state === "not_in_pim" || r.state === "missing" || !("expected" in r) || r.expected == null) continue;
          total += 1;
          if (!r.price_diff) aligned += 1;
        }
        rows.push({ snapshot_date: today, scope: "price", key: site, metrics: { total, aligned, pct: total ? Math.round((aligned / total) * 100) : 0 } });
      }
      for (const key of ["wayfair", "wayfair_usa"]) {
        try {
          const wf = await restSelect(`channel_health?channel=eq.${key}&select=total,in_sync,with_diffs,errors,run_at&order=run_at.desc&limit=1`);
          if (wf?.[0]) {
            const w = wf[0];
            const checked = (w.in_sync ?? 0) + (w.with_diffs ?? 0);
            rows.push({ snapshot_date: today, scope: "sync", key, metrics: { total: w.total, in_sync: w.in_sync, with_diffs: w.with_diffs, errors: w.errors, pct: checked ? Math.round(((w.in_sync ?? 0) / checked) * 100) : 0, audited_at: w.run_at } });
          }
        } catch { /* no audit yet */ }
      }
      await rest("kpi_snapshots?on_conflict=snapshot_date,scope,key", {
        method: "POST",
        body: JSON.stringify(rows.map((r) => ({ ...r, taken_at: new Date().toISOString() }))),
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      });
      report.steps.kpi_snapshot = rows.length;
    } catch (err) {
      report.errors.push(`kpi_snapshot: ${(err as Error).message}`);
    }
  } catch (err) {
    report.errors.push(`listing_health: ${(err as Error).message}`);
  }

  report.ok = report.errors.length === 0;
  console.log("health-refresh report:", JSON.stringify(report));
  return report;
}

// ---- Some channels' snapshots only ----
//
// Price Alignment and Listing Health read a channel's LAST snapshot, and the
// full refresh runs twice a day. A function that has just changed prices on a
// store asks for that store's snapshot here (sinksdirect-deals, 2026-11-13: a
// deal made, changed or ended during the day read as wrong prices until the
// next daily run). Body { only: ["sinksdirect_ca", "bestbuy", "walmart_ca"] }:
// those pulls and their snapshots, without the re-score or the KPI snapshot.
// `afterMs`: wait first — a store's catalog can take a few seconds to show a
// price that was just changed.
async function runOnly(only: string[], afterMs = 0) {
  const report: { ok: boolean; only: string[]; steps: Record<string, unknown>; errors: string[] } = { ok: true, only, steps: {}, errors: [] };
  if (afterMs > 0) await new Promise((r) => setTimeout(r, Math.min(afterMs, 60_000)));
  await Promise.all(only.map(async (key) => {
    try {
      if (key === "bestbuy") report.steps[key] = await refreshBestBuy();
      else if (key === "walmart_us") report.steps[key] = await refreshWalmart("us");
      else if (key === "walmart_ca") report.steps[key] = await refreshWalmart("ca");
      else if (WIX_SITES[key]) report.steps[key] = await refreshWix(WIX_SITES[key]);
      else throw new Error("not a channel with a snapshot");
    } catch (err) {
      report.errors.push(`${key}: ${(err as Error)?.message ?? err}`);
    }
  }));
  report.ok = report.errors.length === 0;
  console.log("health-refresh (only) report:", JSON.stringify(report));
  return report;
}

Deno.serve(async (req) => {
  const cronSecret = Deno.env.get("CRON_SECRET");
  const providedSecret = req.headers.get("x-cron-secret");
  const auth = req.headers.get("authorization") ?? "";
  const authorized =
    (cronSecret && providedSecret === cronSecret) || auth === `Bearer ${SERVICE_KEY}`;
  if (!authorized) return json({ error: "unauthorized" }, 401);

  let sync = false;
  let only: string[] | null = null;
  let afterMs = 0;
  try {
    const body = await req.json();
    sync = body?.sync === true;
    if (Array.isArray(body?.only) && body.only.length) only = [...new Set(body.only.map(String))] as string[];
    if (Number.isFinite(Number(body?.after_ms))) afterMs = Math.max(0, Number(body.after_ms));
  } catch {
    // empty body → background mode
  }

  if (only) {
    if (sync) return json(await runOnly(only, afterMs));
    // @ts-ignore — EdgeRuntime is provided by the Supabase runtime
    EdgeRuntime.waitUntil(runOnly(only, afterMs));
    return json({ ok: true, started: true, only }, 202);
  }

  if (sync) return json(await runRefresh());

  // Background mode: acknowledge immediately so the pg_net caller can
  // disconnect; the refresh keeps running to completion.
  // @ts-ignore — EdgeRuntime is provided by the Supabase runtime
  EdgeRuntime.waitUntil(runRefresh());
  return json({ ok: true, started: true }, 202);
});
