// "Where to Buy" audit for the Stylish brand sites (Stylish Canada / USA).
//
// mode "scan"  — reads every product of both sites through the Wix API and
//                writes one row per store link. Since 2026-10-19 the PIM owns
//                the links (product_where_to_buy, one list per product that
//                builds both pages' section — _shared/whereToBuy.js): a PIM
//                product's rows come from that list and its live WHERE TO
//                BUY section is compared with it (a hand edit in Wix shows up
//                in `differs`); a page whose SKU the PIM lacks is left out
//                (only PIM products are audited). Flags the portals a page lacks (the ones most products
//                link), replaces the site's rows (the checker's state carries
//                over by URL) and keeps standard portals + differences in
//                app_settings.where_to_buy_scan. The store locator, document
//                links and unknown sites are not checked (user, 2026-10-19).
// mode "sync"  — { skus }: a product's links were saved in the PIM; rebuilds
//                its rows on both sites and checks the new addresses at once.
// mode "check" — opens a batch of due links (~110 s budget) and records the
//                verdict. Each retailer has a ROUTE: the server's own probe
//                ("direct") where the site lets it in; otherwise Bright
//                Data's Web Unlocker (primary, pay per success) and
//                ScraperAPI (backup, Hobby plan) — tested store by store on
//                2026-10-19. Menards only opens through Bright Data's ASYNC
//                mode from a US exit (minutes per page), so its links are
//                submitted as jobs and collected on a later pass. A page the
//                unlocker does not hand over in the minute a request may
//                last is asked for and collected by a later call (2026-11-27,
//                see "ask now, collect later"). Rhythm
//                (user, 2026-12-03): every link from Monday to Friday, from
//                1 AM Eastern (it was Monday, Wednesday and Friday since
//                2026-10-26), a new one right away, a link without an answer
//                again within the hour and through that day
//                (`next_check_at`, see "check days"), all of it inside the
//                month's Bright Data limit (see "Bright Data's month").
//                Called by cron every 10 minutes (each call chains
//                the next batch until nothing is due) and from the UI;
//                `skus: [...]` re-checks those products' links now.
// mode "p2s"   — applies a Price2Spy matrix report (parsed in the browser:
//                one row per SKU × site with the URL Price2Spy monitors and
//                its status). Price2Spy visits the retailers with residential
//                IPs, so it settles the links the server cannot open: a price
//                seen or a page without price → ok, an inactive URL → broken.
//                Only rows still pending, or last checked before the report
//                date, are touched.
// mode "p2s-file" — same as "p2s" but receives the xlsx itself (base64) and
//                parses it here: the Gmail Apps Script posts the daily
//                Price2Spy attachments this way, authenticated with the
//                P2S_INBOUND_SECRET header (x-p2s-secret).
// mode "suggest" — the right link, suggested (user, 2026-10-20): for a link
//                that opens another option or product, a broken link, or a
//                store a product has no link to yet, looks for the product's
//                own page at that store (another link that opens it, an
//                option a page lists, an id the PIM keeps) and opens each
//                candidate before it is shown (where_to_buy_suggestions).
//                Cron every 10 minutes; the candidates are looked for hourly
//                and opened on the check days.
// mode "problem-reread" — the pages Price Alignment lists as price problems
//                are made due again, so each one is confirmed by a second
//                read (user, 2026-11-16: "solo los que tienen errores"). Cron
//                where-to-buy-problem-reread, 10 AM Eastern on the pass days.
// mode "daily-reread" — the links that need attention are read every day, not
//                only on the pass days (user, 2026-11-26): Broken, Wrong
//                product, Other finish, and Out of stock when we do have
//                stock of the product in the store's country. Cron
//                where-to-buy-daily-reread, 1 AM Eastern; see dailyReread.
// mode "midday-reread" — the Broken links, and the Out of stock ones of
//                products we have stock of, are read again at 10 AM and at
//                2 PM Eastern, every day (user, 2026-11-27). Cron
//                where-to-buy-midday-reread; see MIDDAY_PLAN.
// mode "reread" — { retailer, skus, since? }: "Read again" — those products'
//                pages of that store are opened now, in this call (admins and
//                editors). Price Alignment asks it for a store read from its
//                pages; the product's Where to Buy tab for any store of the
//                list, one product at a time (user, 2026-11-25), with `since`
//                = when the person asked: how long the read took is kept per
//                store (app_settings.where_to_buy_read_times), and that tab
//                counts the time left from it.
// mode "publish" — writes the next products of the publish queue to the
//                Stylish pages (cron every 5 minutes; the check calls also
//                drain it when they have time left).
// mode "pass-report" — how whole today's read is, store by store: the
//                addresses of each store, how many have their answer since the
//                read began, and what was said for the ones without (user,
//                2026-12-03: "asegurándonos de leer todos los MKs"). It only
//                reads; the check keeps the day's own copy at 8 AM and at
//                6 PM Eastern (app_settings.where_to_buy_pass_report, see
//                passReport).
// mode "budget" — ScraperAPI's credits and today's share of them, and Bright
//                Data's month: spent, the limit and today's plan (reads the
//                two accounts; spends nothing).
// mode "status"— count of rows due for a probe.
//
// Verdicts (user rules 2026-09-15 and 2026-10-19 — the list says OK or Broken):
//   ok       the link opens and shows the product (through an unlocker: the
//            page names Stylish / Azuni or the SKU — title, product data or text)
//   broken   there is a link but it does not work: 404 / 410, a "not found"
//            page, a redirect to a login / home page, or an invalid address.
//            Weaker evidence — Menards' unlocker giving up, a page that opens
//            without the product — needs repeated answers (SOFT_RULE: two
//            days; Menards four tries 6 h apart).
//   missing  the page has no link to a portal that most products of the
//            site (same market) do link — shown as a KPI of links to add
//   pending  not verified yet (never checked, or no service answered yet)
//   manual   a site no service can open (the Loblaw banners):
//            checked by hand
// The `note` column carries the reason, `checked_via` who answered.
//
// The page a check opens is also READ (user, 2026-10-20 — _shared/pageProduct.js):
// the model it shows (`page_model`, `sku_check`: match / variant / other /
// unknown) and its price (`price`, `was_price`, `currency`, `in_stock`,
// `read_at`) for Price Alignment. A page on ANOTHER PIM product is a soft
// sign: twice in a row (two days apart) and the link is Broken — "Opens
// another product".
//
// A page that says the product is sold out stays OK, with `in_stock` false:
// the link leaves the Stylish pages until the store has it again (user,
// 2026-10-26: "Ocultar hasta que vuelva" — isHiddenLink) and is read again
// on every pass meanwhile. Best Buy takes the product page down (404) while our offer
// has no stock: such a 404 on the offer's own page is "sold out" too, from
// the latest Best Buy snapshot (channel_health 'bestbuy', twice a day). And
// since 2026-11-26 any store's page that is down while we have no stock of the
// product in that store's country is sold out as well (downWithoutStock) — on
// Menards with one unit of ours too (2026-12-03).
//
// An Amazon page that shows no featured offer is a LOST BUY BOX (user,
// 2026-12-03 — _shared/buyBox.js): the link stays OK and on the websites, its
// row keeps `buy_box` = { lost, offers } — the offers behind "See All Buying
// Options", read with one more request in the link's turn (`unlocked`).
// A page whose featured offer is a USED unit is a BUY USED (the same day): the
// link stays OK, its price is that unit's, and the row keeps `buy_box` =
// { used, condition, seller, ships_from }.
//
// Auth: `x-cron-secret` (cron) or a signed-in user's JWT. Deployed with
// --no-verify-jwt so the cron call (no JWT) reaches the handler.

import { resolveWixSite, siteSells } from "../_shared/wixSites.ts";
import { WTB_RETAILERS, wtbRetailer, cleanWtbUrl, linksToShow, isHiddenLink, withWhereToBuySection } from "../_shared/whereToBuy.js";
import { readProductPage, menardsRead, lowesRecordRead, pimCatalog, skuCheck, SURE_READERS, ronaServiceUrl, withRonaService, ronaServiceFor, ronaInfoFor, ronaServiceRead, ronaServicePage, ronaPricePage, buyBoxOffersUrl, withBuyBoxOffers } from "../_shared/pageProduct.js";
import { normSku } from "../_shared/pageReaders/common.js";
import { PAGE_STORES, readingCounts, followsMonthlyPromo, nothingToSell } from "../_shared/pageStores.js";
import { priceOff } from "../_shared/priceTolerance.js";
import { etToday, periodOfDay, prevPeriod, promoWindow, shiftDay, PROMO_DATE_COLUMNS, type Market } from "../_shared/promoCalendar.ts";
// Price Alignment's own report (the Pricing page's code), for the problems
// read again: priceAlignmentReport.js and what it imports (homeDepotCaNlp.js
// with the files above) go up with the function.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { createPriceAlignment, alignTargets } from "../_shared/priceAlignmentReport.js";

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const WIX_API_KEY = Deno.env.get("WIX_API_KEY") ?? "";
const CRON_SECRET = Deno.env.get("CRON_SECRET") ?? "";
const P2S_INBOUND_SECRET = Deno.env.get("P2S_INBOUND_SECRET") ?? "";
const BRIGHTDATA_API_TOKEN = Deno.env.get("BRIGHTDATA_API_TOKEN") ?? "";
const BRIGHTDATA_ZONE = Deno.env.get("BRIGHTDATA_ZONE") ?? "web_unlocker1";
const SCRAPERAPI_KEY = Deno.env.get("SCRAPERAPI_KEY") ?? "";

// The pages whose WHERE TO BUY the PIM writes: both Stylish sites, and the
// Azuni store since 2026-11-04 (user). Each carries only its brands (siteSells).
const SITES = ["stylish_ca", "stylish_us", "azuni_ca"];
const sellsOn = (siteKey: string, brand: string | null | undefined) => siteSells(resolveWixSite(siteKey), brand);
const SIGN_HOURS = 48;      // the gap between two soft signals
// No answer: the link is tried again the same day — 20 minutes later, then 40,
// an hour and two hours, then 3 h, 6 h, 9 h… at most a day (within the pass
// day: onPass). Until 2026-12-03 the first retry came 3 hours later and the
// third 9 hours after the second, so a store that turned requests away for an
// hour left its links unread until the evening, or until the next pass: that
// morning 54 of Rona's 330 addresses missed three tries in twenty minutes
// while its service blocked ("Page block detected"), and the same addresses
// answered 15 times in 16 when asked again that afternoon (user: "haz que las
// lecturas se hagan perfectas … y completas"). A try the services turn down
// is not billed, so the earlier tries cost nothing.
const RETRY_MIN = [20, 40, 60, 120];
const RETRY_STEP_HOURS = 3; // after those: 3 h, 6 h, 9 h…
const retryAfterMs = (fails: number) =>
  (fails <= RETRY_MIN.length ? RETRY_MIN[Math.max(1, fails) - 1] : Math.min(RETRY_STEP_HOURS * (fails - RETRY_MIN.length), 24) * 60) * 60e3;
const JOB_POLL_MIN = 10;    // Menards async job: first look after 10 minutes
const JOB_GIVEUP_HOURS = 6; // … still running after 6 h counts as a soft signal
const LEASE_MIN = 15;       // a batch claims its links for 15 min (no double work)
const BATCH_MS = 110000;    // one check call (the runtime cuts at ~150 s)
const START_MS = 55000;     // no link starts after this point of the call
const MAX_CHAIN = 5;        // cron chain (every 10 min): at most 5 more batches per call
const STANDARD_SHARE = 0.6; // a portal is "standard" when 60% of the pages link it
const NEVER = "2999-01-01T00:00:00.000Z"; // scan-time verdicts are never probed

// ---------------------------------------------------------------- check days
// The links are checked every weekday (user, 2026-12-03: "que se lean más
// seguido" — "Sí, de lunes a viernes", from 1 AM as before; it was Monday,
// Wednesday and Friday since 2026-10-26, "a partir de la 1am hora Canadá
// Cambridge"): a link with an answer is due again at 1:00 AM Eastern on the
// next weekday, and the check calls (every 10 minutes) work through them that
// day; one that got no answer is tried again the same day (retryAfterMs), else
// at the next pass. A link never verified yet (new or changed — checked right
// away) and the promotion re-reads (promoReread, dealReread) go on any day.
// On Saturday and Sunday only the links that need attention are read
// (dailyReread, middayReread). What the month's Bright Data limit cannot pay
// for is dropped a weekday at a time (see "Bright Data's month").
const PASS_TZ = "America/Toronto";     // Cambridge, Ontario
const PASS_WEEKDAYS = [1, 2, 3, 4, 5]; // Monday to Friday
const PASS_HOUR = 1;                   // from 1:00 AM
// BB&B and Overstock go through ScraperAPI's counted credits (Overstock 10 a
// page; BB&B 30 on its ultra premium route when Bright Data does not open it),
// 100,000 a month. They are checked on Monday, Wednesday and Friday (user,
// 2026-12-03, told that the credits allow three passes a week and not five:
// "Sí, dale"; it was Monday and Friday since 2026-10-31, "2 por semana"). A
// pass of both took ~4,000 credits that week, with Bright Data opening most of
// BB&B: 13 passes a month and the days between them (DAILY_SCRAPERAPI_MAX)
// stay under the plan.
const PASS_WEEKDAYS_FOR: Record<string, number[]> = { bbb_us: [1, 3, 5], overstock_us: [1, 3, 5] };
const passWeekdays = (retailer?: string) => (retailer && PASS_WEEKDAYS_FOR[retailer]) || PASS_WEEKDAYS;
const WEEKDAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
// The local day ("2026-10-26"), weekday and hour of an instant in Eastern time.
function eastern(t: Date): { day: string; weekday: number; hour: number } {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: PASS_TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23", weekday: "short",
  }).formatToParts(t).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, weekday: WEEKDAY[p.weekday], hour: Number(p.hour) };
}
// The instant of that hour on that Eastern day (EDT or EST).
function easternAt(day: string, hour: number): Date {
  const [y, m, d] = day.split("-").map(Number);
  for (const offset of [4, 5]) {
    const t = new Date(Date.UTC(y, m - 1, d, hour + offset));
    const e = eastern(t);
    if (e.day === day && e.hour === hour) return t;
  }
  return new Date(Date.UTC(y, m - 1, d, hour + 5));
}
// Whether an instant falls on a check day (of that store), from 1 AM to midnight.
const inPass = (t: Date, retailer?: string) => { const e = eastern(t); return passWeekdays(retailer).includes(e.weekday) && e.hour >= PASS_HOUR; };
// The start of the next pass (of that store) after an instant.
function nextPassAt(t: Date = new Date(), retailer?: string): string {
  const today = eastern(t).day;
  for (let i = 0; i <= 7; i++) {
    const day = shiftDay(today, i);
    const start = easternAt(day, PASS_HOUR);
    if (passWeekdays(retailer).includes(new Date(`${day}T12:00:00Z`).getUTCDay()) && start > t) return start.toISOString();
  }
  return new Date(t.getTime() + 86400e3).toISOString();
}
// The instant itself when it falls within a pass, else the next pass.
const onPass = (t: Date, retailer?: string) => (inPass(t, retailer) ? t.toISOString() : nextPassAt(t, retailer));

// ---------------------------------------------------------------- retailers
// The stores the PIM keeps — one registry for the product page, this audit
// and the push to Wix (supabase/functions/_shared/whereToBuy.js). The store
// locator, document links and unknown sites are not checked (user, 2026-10-19).
const retailerFor = (host: string): { key: string; market: string; label: string } | null =>
  WTB_RETAILERS.find((r: { host: RegExp }) => r.host.test(host)) ?? null;

// How each retailer's links are opened, in order — measured on 2026-10-19
// with the same links through every service:
//   Bright Data opens Wayfair, Home Depot CA / USA, Best Buy, Amazon.ca and
//   Rona (ScraperAPI never does). ScraperAPI opens Overstock (Akamai turns
//   Bright Data away, 1-2 of 5) and eBay. BB&B (2026-10-29): ScraperAPI's
//   standard proxies no longer open it (500 on every link) and its ultra
//   premium ones do (2 of 3, 30 credits a page, a failure costs nothing),
//   while Bright Data opened 272 BB&B pages on 10-27 — Bright Data first,
//   ScraperAPI's ultra premium behind it (SCRAPERAPI_OPTIONS). Amazon lets the
//   server in, but without its prices (see below). Menards goes through
//   Bright Data's ready-made scraper ("scraper", see SCRAPERS).
//   Lowe's has changed sides twice. It opened 7 of 8 links through the Web
//   Unlocker on 2026-10-19 and put a captcha in front of it the next day, so
//   its links went to Bright Data's "Lowes.com" scraper. From 2026-11-20 that
//   scraper stopped reading them — Lowe's turned it away ("Access Denied" on
//   111 of 252 pages), then it timed out waiting for parts of the page, and
//   on 11-25 it answered "no_peers" for 246 of 254 — while the Web Unlocker
//   opened Lowe's again: 38 of 40 links that had gone a week without an
//   answer, 34 at the first try, ~17 s a page, each with the stored model
//   and price (user, 2026-11-25: "Sí, hazlo y despliega"). So: the Web
//   Unlocker first, with a second try in the link's own turn
//   (UNLOCKER_SECOND_TRY), and the scraper as the backup (toScraper).
// Anything not listed: the server's probe, then one Bright Data try.
type Method = "direct" | "brightdata" | "scraperapi" | "scraper";
const ROUTES: Record<string, Method[]> = {
  wayfair_us: ["brightdata", "scraperapi"],
  wayfair_ca: ["brightdata", "scraperapi"],
  homedepot_ca: ["brightdata", "scraperapi"],
  homedepot_us: ["brightdata", "scraperapi"],
  bestbuy_ca: ["brightdata", "scraperapi"],
  lowes_us: ["brightdata", "scraper"],
  rona: ["brightdata"],
  menards: ["scraper"],
  bbb_us: ["brightdata", "scraperapi"],
  overstock_us: ["scraperapi", "brightdata"],
  ebay: ["scraperapi", "brightdata"],
  // Amazon hides the price from the server's own probe (Amazon.ca: a US
  // address, "Deliver to United States", no buy box; Amazon.com: the coupon
  // but no price — 2026-10-20), so its pages go through Bright Data first
  // (it exits in the store's country) and the probe only settles the link
  // when Bright Data does not answer (~10 USD a month for both stores).
  amazon_ca: ["brightdata", "direct", "scraperapi"],
  amazon_us: ["brightdata", "direct", "scraperapi"],
  // Aquarina (a dealer watched for price, pageStores.js) answers the server
  // with Cloudflare's "Attention Required" (403); Bright Data opens it.
  aquarina: ["brightdata", "scraperapi"],
};
const routeFor = (retailer: string, host: string): Method[] =>
  DOC_HOST.test(host) ? ["direct"] : ROUTES[retailer] ?? ["direct", "brightdata"];
// Sites neither service opens (2026-10-19): checked by hand.
const MANUAL_HOST = /(^|\.)(loblaws\.ca|fortinos\.ca|provigo\.ca)$/;

// Wayfair addresses need the product sku ("…-tkjs1238.html"); a cut link
// without it lands on a 404 (verified 2026-09-15). Wayfair blocks robots, so
// this is the one shape rule kept — the rest is decided by opening the link.
const WAYFAIR_SKU_RE = /-[a-z]{1,4}\d{4,10}(?:\.html|$|\?|#)|[?&](?:redir|piid)=[a-z]{1,4}\d{4,10}/i;

// ---------------------------------------------------------------- html
const decode = (s: string) =>
  s.replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const text = (html: string) => decode(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

interface Anchor { url: string; label: string; heading: string | null }
// Anchors in document order, each tagged with the closest preceding bold
// heading ("Online in Canada:", "In Stores in Canada:"…).
function anchors(html: string): Anchor[] {
  const out: Anchor[] = [];
  const re = /<strong[^>]*>([\s\S]*?)<\/strong>|<a\b[^>]*href\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;
  let heading: string | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m[1] !== undefined) {
      const h = text(m[1]);
      if (h && !/<a\b/i.test(m[1])) heading = h;
      continue;
    }
    out.push({ url: decode(m[2]).trim(), label: text(m[3]), heading });
  }
  return out;
}

// ---------------------------------------------------------------- rest
async function rest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json", Prefer: "return=minimal", ...(init.headers ?? {}) },
  });
  if (!r.ok) throw new Error(`REST ${r.status} ${path.slice(0, 80)}: ${(await r.text()).slice(0, 200)}`);
  if (init.method && init.method !== "GET") return undefined as T;
  return (await r.json()) as T;
}
async function restAll<T>(path: string): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const page = await rest<T[]>(path, { headers: { Range: `${from}-${from + 999}`, Prefer: "count=none" } });
    out.push(...page);
    if (page.length < 1000) break;
  }
  return out;
}
const chunk = <T>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const inList = (v: string[]) => `in.(${v.map((s) => `"${s.replace(/"/g, '\\"')}"`).join(",")})`;

// ---------------------------------------------------------------- wix
interface WixProduct {
  id?: string; sku?: string; name?: string; visible?: boolean;
  additionalInfoSections?: Array<{ title?: string; description?: string }>;
  productPageUrl?: { base?: string; path?: string };
  variants?: Array<{ variant?: { sku?: string } }>;
}
async function wixCatalog(siteKey: string): Promise<WixProduct[]> {
  const site = resolveWixSite(siteKey);
  const products: WixProduct[] = [];
  for (let offset = 0; ;) {
    const resp = await fetch("https://www.wixapis.com/stores/v1/products/query", {
      method: "POST",
      headers: { Authorization: WIX_API_KEY, "wix-site-id": site.siteId, "Content-Type": "application/json" },
      body: JSON.stringify({ query: { sort: '[{"numericId":"asc"}]', paging: { limit: 100, offset } }, includeHiddenProducts: true }),
    });
    if (!resp.ok) throw new Error(`Wix ${siteKey} ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
    const data = await resp.json();
    const batch: WixProduct[] = data.products ?? [];
    products.push(...batch);
    const total = data.totalResults ?? data.metadata?.count ?? products.length;
    offset += batch.length;
    if (!batch.length || offset >= total) break;
  }
  return products;
}
const skuOf = (p: WixProduct) => (p.sku?.trim() || p.variants?.[0]?.variant?.sku?.trim() || null);

// ---------------------------------------------------------------- scan
// What the page last said about its product (see pageProduct.js).
interface Reading {
  page_model: string | null; page_item_id: string | null; sku_check: string | null; page_note: string | null;
  price: number | null; was_price: number | null; currency: string | null; in_stock: boolean | null; read_at: string | null;
  page_options: OptionLink[] | null;
  // How many reviews the store shows for the product and its average out of 5
  // (pageReaders/reviews.js). Kept when a later read does not say: only a page
  // that shows them writes them.
  review_count?: number | null;
  rating?: number | null;
  // Amazon: the page shows no featured offer — a lost Buy Box — with the
  // offers behind "See All Buying Options" (_shared/buyBox.js) —, or its
  // featured offer is a used unit, a Buy Used. null = the page features a new
  // offer; kept when a copy of the page cannot tell.
  buy_box?: BuyBox | BuyUsed | null;
}
interface BuyBoxOffer { price: number; currency: string | null; delivery: number | null; seller: string | null; ships_from: string | null; condition: string | null }
interface BuyBox { lost: true; offers: BuyBoxOffer[] | null }
interface BuyUsed { used: true; condition: string | null; seller: string | null; ships_from: string | null }
const NO_READING: Reading = { page_model: null, page_item_id: null, sku_check: null, page_note: null, price: null, was_price: null, currency: null, in_stock: null, read_at: null, page_options: null, review_count: null, rating: null, buy_box: null };
interface Row extends Reading {
  site: string; sku: string; wix_product_id: string | null; section: string; market: string | null;
  retailer: string; label: string | null; url: string | null; host: string | null;
  retailer_id: string | null; expected_id: string | null; verdict: string;
  http_status: number | null; final_url: string | null; note: string | null;
  scanned_at: string; checked_at: string | null;
  next_check_at: string | null; checked_via: string | null; fail_count: number; signal_count: number; signal_at: string | null;
  job_id: string | null; job_at: string | null;
}
// The checker's state on a link, carried over by URL when a scan rebuilds the rows.
type LinkState = Pick<Row, "verdict" | "http_status" | "final_url" | "note" | "checked_at" | "next_check_at" | "checked_via" | "fail_count" | "signal_count" | "signal_at" | "job_id" | "job_at" | keyof Reading>;
const STATE_COLUMNS = "url,verdict,http_status,final_url,note,checked_at,next_check_at,checked_via,fail_count,signal_count,signal_at,job_id,job_at,page_model,page_item_id,sku_check,page_note,price,was_price,currency,in_stock,read_at,page_options,review_count,rating,buy_box";
type Base = { site: string; sku: string; wix_product_id: string | null; scanned_at: string };
type Link = { retailer: string; url: string };
interface PimLinks { skus: Set<string>; brands: Map<string, string>; links: Map<string, Link[]> }

// The PIM's own list (product_where_to_buy) — the source of every Stylish
// page's WHERE TO BUY section since 2026-10-19.
async function loadPimLinks(skus?: string[]): Promise<PimLinks> {
  const only = skus?.length ? `&sku=${inList(skus)}` : "";
  const products = await restAll<{ sku: string; brand: string | null }>(`products?select=sku,brand${only}`);
  const links = new Map<string, Link[]>();
  for (const r of await restAll<{ sku: string } & Link>(`product_where_to_buy?select=sku,retailer,url${only}`)) {
    if (!links.has(r.sku)) links.set(r.sku, []);
    links.get(r.sku)!.push({ retailer: r.retailer, url: r.url });
  }
  return { skus: new Set(products.map((p) => p.sku)), brands: new Map(products.map((p) => [p.sku, p.brand ?? ""])), links };
}

// The checker's state of the links — from either site, as both pages carry
// the same address: every ok / broken verdict it reached, however old, and
// every pending link's retries, soft signals and Menards job. A verdict is
// kept until a new answer replaces it: it used to be dropped after a week,
// so links a store kept turning away for that long (BB&B behind its captcha,
// 48 of them on 2026-10-30) went back to "Not checked yet" and lost their
// readings. Kept by
// SKU + address (whether the page shows THIS product is the SKU's own
// answer) and by address alone for a SKU that just got an address another
// product already has.
interface Prior { bySkuUrl: Map<string, LinkState>; byUrl: Map<string, LinkState> }
async function priorState(skus?: string[]): Promise<Prior> {
  const prior: Prior = { bySkuUrl: new Map(), byUrl: new Map() };
  const filter = skus?.length ? `&sku=${inList(skus)}` : "";
  // A verdict beats "pending"; between two of a kind, the newer answer.
  const better = (prev: LinkState | undefined, r: LinkState) => !prev || (prev.verdict === "pending" && r.verdict !== "pending")
    || ((prev.verdict === "pending") === (r.verdict === "pending") && (r.checked_at ?? "") > (prev.checked_at ?? ""));
  for (const r of await restAll<{ url: string; sku: string } & LinkState>(
    `where_to_buy_links?select=sku,${STATE_COLUMNS}&url=not.is.null${filter}&or=(verdict.eq.pending,and(verdict.in.(ok,broken),checked_via.not.is.null))`,
  )) {
    const k = `${r.sku}|${r.url}`;
    if (better(prior.bySkuUrl.get(k), r)) prior.bySkuUrl.set(k, r);
    if (better(prior.byUrl.get(r.url), r)) prior.byUrl.set(r.url, r);
  }
  return prior;
}

// The state a SKU's link carries: its own, else the address's — only what
// holds for the address itself (it opens, or it is dead); what the page said
// about ITS product (the reading, the SKU check, its signs) was another SKU's,
// so the link is read for this one at once. A Broken that came from such a
// sign is checked again.
function carriedState(prior: Prior, sku: string, url: string): LinkState | undefined {
  const own = prior.bySkuUrl.get(`${sku}|${url}`);
  if (own) return own;
  const shared = prior.byUrl.get(url);
  if (!shared) return undefined;
  const fresh = { ...shared, ...NO_READING, signal_count: 0, signal_at: null, next_check_at: null };
  if (shared.verdict === "broken" && /^Opens (another product|a page without the product)/.test(shared.note ?? "")) {
    return { ...fresh, verdict: "pending", note: null, checked_at: null, checked_via: null, fail_count: 0 };
  }
  return fresh;
}

// One row per store link of a page. Decided without opening it: an address
// that is not a URL, or a Wayfair link cut before the sku, cannot open; a
// site no service opens is checked by hand. Everything else starts pending
// (or carries the checker's state) and the checker decides.
function linkRows(base: Base, links: Link[], prior: Prior): Row[] {
  const rows: Row[] = [];
  const seen = new Set<string>();
  for (const l of links) {
    const r = wtbRetailer(l.retailer);
    const key = `${l.retailer}|${l.url}`;
    if (!r || seen.has(key)) continue;
    seen.add(key);
    let host: string | null = null;
    let parsed: URL | null = null;
    try { parsed = new URL(l.url); host = parsed.hostname.toLowerCase(); } catch { parsed = null; }
    let verdict = "pending";
    let note: string | null = null;
    if (!parsed || !/^https?:$/.test(parsed.protocol) || !host) { verdict = "broken"; note = "Not a valid web address"; }
    else if ((r.key === "wayfair_ca" || r.key === "wayfair_us") && !WAYFAIR_SKU_RE.test(l.url)) { verdict = "broken"; note = "Cut address: Wayfair links need the product sku at the end"; }
    else if (MANUAL_HOST.test(host)) { verdict = "manual"; note = "Check by hand: this site turns every automatic check away"; }
    const carried = verdict === "pending" ? carriedState(prior, base.sku, l.url) : undefined;
    const fresh: LinkState = {
      verdict, http_status: null, final_url: null, note, checked_at: null,
      next_check_at: verdict === "pending" ? null : NEVER, checked_via: null,
      fail_count: 0, signal_count: 0, signal_at: null, job_id: null, job_at: null, ...NO_READING,
    };
    const { url: _u, sku: _s, ...state } = (carried ?? fresh) as LinkState & { url?: string; sku?: string };
    rows.push({ ...base, section: "where_to_buy", market: r.market, retailer: r.key, label: r.label, url: l.url, host, retailer_id: null, expected_id: null, ...state });
  }
  return rows;
}

// Links to add: the site's STANDARD portals are the retailers linked by at
// least STANDARD_SHARE of the products that have links (2026-09-15:
// SinksDirect, Amazon, Wayfair, Home Depot CA, Rona, Best Buy, Walmart CA on
// both sites). A product without one of them (for a country it lists) gets a
// "missing" row; a product with no link at all gets one per standard portal.
function missingRows(base: Base, links: Link[], standard: string[]): Row[] {
  const present = new Set(links.map((l) => l.retailer));
  const markets = new Set(links.map((l) => wtbRetailer(l.retailer)?.market).filter(Boolean));
  const rows: Row[] = [];
  for (const k of standard) {
    if (present.has(k)) continue;
    const market = wtbRetailer(k)?.market ?? null;
    if (links.length && market && !markets.has(market)) continue;
    rows.push({
      ...base, section: "where_to_buy", market, retailer: k, label: null, url: null, host: null, retailer_id: null, expected_id: null,
      verdict: "missing", http_status: null, final_url: null, note: links.length ? "No link to this store yet (most products have one)" : "No Where to Buy links yet", checked_at: null,
      next_check_at: null, checked_via: null, fail_count: 0, signal_count: 0, signal_at: null, job_id: null, job_at: null, ...NO_READING,
    });
  }
  return rows;
}

// PostgREST takes a batch only when every row has the same keys. On
// 2026-11-10 the rows carried from earlier ones had review_count and the new
// ones did not: the scan's insert was refused after Stylish Canada's rows had
// been deleted, and the site stood empty until the scan ran again.
function sameKeys(rows: Row[]): Row[] {
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return rows.map((r) => Object.fromEntries(keys.map((k) => [k, (r as unknown as Record<string, unknown>)[k] ?? null])) as unknown as Row);
}

// A site's rows (or those of `skus` on it) replaced in one transaction:
// where_to_buy_replace_rows (20261110_where_to_buy_replace_rows.sql) deletes and
// inserts together, and refuses a scan that would leave under half the rows.
async function replaceRows(siteKey: string, skus: string[] | null, rows: Row[]) {
  await rest("rpc/where_to_buy_replace_rows", { method: "POST", body: JSON.stringify({ p_site: siteKey, p_skus: skus, p_rows: rows }) });
}

function dedupeRows(rows: Row[]): Row[] {
  const seen = new Set<string>();
  return rows.filter((r) => {
    const k = `${r.sku}|${r.section}|${r.retailer}|${r.url ?? ""}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// The store links of a live WHERE TO BUY section.
function liveLinks(html: string): Link[] {
  const out: Link[] = [];
  for (const a of anchors(html)) {
    let host = "";
    try { host = new URL(a.url).hostname.toLowerCase(); } catch { continue; }
    const r = retailerFor(host);
    if (r) out.push({ retailer: r.key, url: a.url });
  }
  return out;
}
const linkSet = (links: Link[]) => links.map((l) => `${l.retailer}|${cleanWtbUrl(l.url)}`).sort().join("\n");

async function scanSite(siteKey: string, now: string, pim: PimLinks) {
  const site = resolveWixSite(siteKey);
  const catalog = await wixCatalog(siteKey);
  // Open Box listings (SKUs like A-802B-B-OB-A, or "Open Box" in the name)
  // are one-off clearance pages — never audited (user rule, 2026-09-15).
  const isOpenBox = (sku: string, name: string) => /-OB(-|$)/i.test(sku) || /open\s*box/i.test(name);
  const withSku = catalog
    .map((p) => ({ p, sku: skuOf(p) }))
    .filter((x): x is { p: WixProduct; sku: string } => Boolean(x.sku) && !isOpenBox(x.sku!, x.p.name ?? ""));
  const prior = await priorState();

  // A SKU listed twice on Wix (B-122NG) counts once — its visible listing.
  const bestBySku = new Map<string, { p: WixProduct; sku: string }>();
  for (const x of withSku) {
    const prev = bestBySku.get(x.sku);
    if (!prev || (prev.p.visible === false && x.p.visible !== false)) bestBySku.set(x.sku, x);
  }

  // The PIM must know each page to write it (wix_links). A PIM product found
  // on the site without that link gets it by its SKU (user, 2026-10-20: 52
  // Stylish USA pages had none and kept their hand-made section) — only a
  // product of a brand the site sells (never Azuni on Stylish, nor Stylish on
  // Azuni), and never a Wix product already linked to another SKU.
  const known = await restAll<{ sku: string; wix_product_id: string }>(`wix_links?select=sku,wix_product_id&site=eq.${siteKey}`);
  const linkedSku = new Set(known.map((k) => k.sku));
  const linkedId = new Set(known.map((k) => k.wix_product_id));
  const newLinks = [...bestBySku.values()]
    .filter(({ p, sku }) => p.id && pim.skus.has(sku) && !linkedSku.has(sku) && !linkedId.has(p.id) && sellsOn(siteKey, pim.brands.get(sku)))
    .map(({ p, sku }) => ({ site: siteKey, sku, wix_product_id: p.id! }));
  for (const part of chunk(newLinks, 200)) await rest("wix_links", { method: "POST", body: JSON.stringify(part) });

  const rows: Row[] = [];
  const counts = { products: 0, links: 0, broken: 0, missing: 0, notInPim: 0, newlyLinked: newLinks.map((l) => l.sku), differsFromPim: [] as string[], standardPortals: [] as string[] };
  const perProduct: Array<{ base: Base; links: Link[] }> = [];
  for (const { p, sku } of bestBySku.values()) {
    // Only the PIM's products are audited (user, 2026-10-19): a Wix page
    // whose SKU the PIM does not have (spare parts like RSH-K107B, old
    // listings) is left out.
    if (!pim.skus.has(sku)) { counts.notInPim += 1; continue; }
    if (!sellsOn(siteKey, pim.brands.get(sku))) continue; // a stale page of a brand the site does not sell
    counts.products += 1;
    const wtb = (p.additionalInfoSections ?? []).find((s) => /where\s*to\s*buy/i.test(s.title ?? ""));
    const live = liveLinks(wtb?.description ?? "");
    const base: Base = { site: siteKey, sku, wix_product_id: p.id ?? null, scanned_at: now };
    // Checked from the PIM's list; the live section is compared with it
    // (a hand edit in Wix shows up as a difference).
    const links = pim.links.get(sku) ?? [];
    const lr = linkRows(base, links, prior);
    // What the page should show: the list without its broken, wrong-product and sold-out links.
    const shown = lr.filter((r) => !isHiddenLink(r.verdict, r.sku_check, r.in_stock)).map((r) => ({ retailer: r.retailer, url: r.url as string }));
    if (links.length && linkSet(live) !== linkSet(shown)) counts.differsFromPim.push(sku);
    counts.links += lr.length;
    counts.broken += lr.filter((r) => r.verdict === "broken").length;
    rows.push(...lr);
    perProduct.push({ base, links });
  }

  const withLinks = perProduct.filter((x) => x.links.length);
  const tally = new Map<string, number>();
  for (const x of withLinks) for (const k of new Set(x.links.map((l) => l.retailer))) tally.set(k, (tally.get(k) ?? 0) + 1);
  const standard = [...tally.entries()].filter(([, n]) => n >= withLinks.length * STANDARD_SHARE).map(([k]) => k);
  counts.standardPortals = standard;
  for (const x of perProduct) {
    const mr = missingRows(x.base, x.links, standard);
    counts.missing += mr.length;
    rows.push(...mr);
  }

  // One row per (sku, section, retailer, url) — the table's unique key.
  const unique = sameKeys(dedupeRows(rows));
  // One transaction: a refused insert undoes the delete, so a site is never left empty (2026-11-10).
  await replaceRows(siteKey, null, unique);
  return { site: siteKey, label: site.label, rows: unique.length, ...counts };
}

// What the last scan learned, kept for the panel and for "sync": each site's
// standard portals and the products whose live section differs from the PIM.
const SCAN_KEY = "where_to_buy_scan";
type ScanState = { scanned_at?: string; standard?: Record<string, string[]>; differs?: Record<string, string[]> };
async function readScanState(): Promise<ScanState> {
  const r = await rest<Array<{ value: ScanState }>>(`app_settings?select=value&key=eq.${SCAN_KEY}`);
  return r[0]?.value ?? {};
}
async function writeScanState(value: ScanState) {
  await rest("app_settings?on_conflict=key", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ key: SCAN_KEY, value, updated_at: new Date().toISOString() }),
  });
}

// After a product's links are saved (and pushed to Wix) in the PIM: rebuild
// its rows on both sites from the new list — keeping the checker's state of
// the addresses that did not change; the new ones are due at once.
async function syncSkus(skus: string[]) {
  const now = new Date().toISOString();
  const pim = await loadPimLinks(skus);
  const state = await readScanState();
  const out: Array<{ site: string; sku: string; links: number; missing: number }> = [];
  for (const siteKey of SITES) {
    // Only the brands the site sells: an Azuni product keeps stale links to
    // pages of the Stylish sites (A906–A913, C122, C233) that it never has.
    const onSite = (await rest<Array<{ sku: string; wix_product_id: string }>>(`wix_links?select=sku,wix_product_id&site=eq.${siteKey}&sku=${inList(skus)}`))
      .filter((w) => sellsOn(siteKey, pim.brands.get(w.sku)));
    if (!onSite.length) continue;
    const prior = await priorState(onSite.map((x) => x.sku));
    const rows: Row[] = [];
    for (const w of onSite) {
      const base: Base = { site: siteKey, sku: w.sku, wix_product_id: w.wix_product_id, scanned_at: now };
      const links = pim.links.get(w.sku) ?? [];
      const lr = linkRows(base, links, prior);
      const mr = missingRows(base, links, state.standard?.[siteKey] ?? []);
      rows.push(...lr, ...mr);
      out.push({ site: siteKey, sku: w.sku, links: lr.length, missing: mr.length });
    }
    await replaceRows(siteKey, onSite.map((x) => x.sku), sameKeys(dedupeRows(rows)));
  }
  // The pages were just pushed from the PIM: they no longer differ.
  if (state.differs) {
    const differs = Object.fromEntries(Object.entries(state.differs).map(([k, v]) => [k, v.filter((s) => !skus.includes(s))]));
    await writeScanState({ ...state, differs });
  }
  // A suggestion whose address is now the product's link was used.
  await settleSuggestions(skus, pim);
  return out;
}

// ---------------------------------------------------------------- check
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36";
// A browser's request headers: the Shopify dealers (Cabinet Depot, Build with
// Rise) answer 429 "Too many requests" to a request without the sec-ch-ua /
// Sec-Fetch-* headers (2026-10-20), which sent them to Bright Data.
const BROWSER_HEADERS: Record<string, string> = {
  "User-Agent": UA,
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "sec-ch-ua": '"Chromium";v="128", "Not;A=Brand";v="24", "Google Chrome";v="128"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"Windows"',
  "Sec-Fetch-Dest": "document",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "none",
  "Sec-Fetch-User": "?1",
  "Upgrade-Insecure-Requests": "1",
};
const NOT_FOUND_RE = /<title[^>]*>[^<]*(?:not found|page not found|no longer available|isn.t available|couldn.t find|404)[^<]*<\/title>|"pageType"\s*:\s*"(?:404|notFound)"/i;
const BOT_RE = /<title[^>]*>[^<]*(?:pardon our interruption|access denied|are you a human|robot or human|verify your identity|just a moment|attention required|robot check)[^<]*<\/title>/i;
// Amazon's captcha page is titled just "Amazon.ca" (seen 2026-10-19).
const BOT_BODY_RE = /validateCaptcha|Enter the characters you see below/i;

// Document hosts (Dropbox, SharePoint, our own storage) answer with a
// status code alone — no body to read, so they run faster and in parallel.
const DOC_HOST = /dropbox\.com|sharepoint\.com|supabase\.co/;
const laneConfig = (host: string) =>
  /wayfair/.test(host) ? { pace: 3000, lanes: 1 } : DOC_HOST.test(host) ? { pace: 300, lanes: 3 } : { pace: 1200, lanes: 1 };

interface Probe { verdict: "ok" | "broken" | "pending"; http_status: number | null; final_url: string | null; note: string | null; title?: string; body?: string; down?: boolean }

// Only the head of a page is downloaded: the readers find the product in its
// first ~300 KB (Sinks Direct's Wix pages are 3 MB, the title and product at
// ~235 KB). Reading whole pages ran every check call out of resources
// (WORKER_RESOURCE_LIMIT, 2026-10-21 20:41 → 10-22 10:00 ET) once Sinks
// Direct's ~850 links came due together. Amazon pages run up to 2 MB, their
// "Product details" rows past the first 1.2 MB (2026-10-20).
const bodyLimit = (host: string) => (/(^|\.)amazon\./.test(host) ? 3_000_000 : 600_000);
async function readHead(r: Response, max: number): Promise<string> {
  if (!r.body) return "";
  const reader = r.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  try {
    while (bytes < max) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    try { await reader.cancel(); } catch { /* already closed */ }
  }
  return text;
}

async function probe(url: string): Promise<Probe> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 12000);
  try {
    const r = await fetch(url.replace(/ /g, "%20"), { headers: BROWSER_HEADERS, redirect: "follow", signal: ctrl.signal });
    const status = r.status;
    const finalUrl = r.url || url;
    let body = "";
    const host = new URL(finalUrl).hostname;
    if (DOC_HOST.test(host)) { try { await r.body?.cancel(); } catch { /* ignore */ } }
    else { try { body = await readHead(r, bodyLimit(host)); } catch { body = ""; } }
    if (status === 404 || status === 410) return { verdict: "broken", http_status: status, final_url: finalUrl, note: `HTTP ${status}`, down: true };
    // 401/403/429 and 5xx from retailers are robot blocks (Amazon answers
    // 500/503 to datacenter traffic) — the link is not verified, try later.
    if (status === 401 || status === 403 || status === 429 || status >= 500) return { verdict: "pending", http_status: status, final_url: finalUrl, note: `Blocked by the site (HTTP ${status})` };
    if (BOT_RE.test(body) || BOT_BODY_RE.test(body)) return { verdict: "pending", http_status: status, final_url: finalUrl, note: "Blocked by the site (bot check page)" };
    if (NOT_FOUND_RE.test(body)) return { verdict: "broken", http_status: status, final_url: finalUrl, note: "The page says the product was not found", down: true };
    try {
      const a = new URL(url); const b = new URL(finalUrl);
      const rootHost = (h: string) => h.replace(/^www\./, "");
      if (rootHost(a.hostname) !== rootHost(b.hostname)) return { verdict: "broken", http_status: status, final_url: finalUrl, note: `Redirects to ${b.hostname}` };
      if (/password|login|signin/i.test(b.pathname)) return { verdict: "broken", http_status: status, final_url: finalUrl, note: "Redirects to a login / password page" };
      if ((b.pathname === "/" || b.pathname === "") && a.pathname.length > 1) return { verdict: "broken", http_status: status, final_url: finalUrl, note: "Redirects to the home page" };
    } catch { /* keep ok */ }
    if (status >= 200 && status < 400) return { verdict: "ok", http_status: status, final_url: finalUrl, note: null, title: pageTitle(body), body };
    return { verdict: "pending", http_status: status, final_url: finalUrl, note: `HTTP ${status}` };
  } catch (e) {
    const msg = (e as Error).name === "AbortError" ? "No answer in 12 s" : /error sending request|connection|reset|refused/i.test((e as Error).message) ? "Connection dropped by the site" : (e as Error).message.slice(0, 120);
    return { verdict: "pending", http_status: null, final_url: null, note: msg };
  } finally { clearTimeout(t); }
}

// ---------------------------------------------------------------- publish
// The PIM writes the WHERE TO BUY section of the Stylish pages (and, since
// 2026-11-04, of the Azuni store's) itself, with
// every link of the product's list but the broken ones and the ones that open
// another product or another option of it (user, 2026-10-20: "solo dejar los
// OK" — such a link stays in the PIM to be fixed but leaves the website, and
// comes back when it opens the product again; a link not verified yet is
// shown), nor the ones whose page says sold out (2026-10-26, until the store
// has it again). Only that section changes — the rest of the page is read from Wix
// and sent back as it is. Pages to (re)write wait in a queue
// (app_settings.where_to_buy_publish_queue) that every check call drains a
// little at a time: Wix lets ~30 changes through, then asks to wait.
const QUEUE_KEY = "where_to_buy_publish_queue";
const WIX_BASE = "https://www.wixapis.com";
const PUBLISH_MAX = 20; // product pages written per call

type PublishStatus = "published" | "up_to_date" | "no_links" | "not_linked" | "not_found" | "error" | "later";
interface PublishResult { sku: string; site: string; status: PublishStatus; error?: string }

// The addresses each product's pages leave out (isHiddenLink: broken,
// opening another product / option, or sold out). Kept per SKU: one address
// can be wrong for one product (it opens A-801N) and right for the next
// (A-801N's own).
async function hiddenUrls(skus: string[]): Promise<Map<string, Set<string>>> {
  type Hidden = { sku: string; url: string; verdict: string; sku_check: string | null; in_stock: boolean | null };
  const rows: Hidden[] = [];
  for (const part of chunk(skus, 100)) {
    rows.push(...await restAll<Hidden>(`where_to_buy_links?select=sku,url,verdict,sku_check,in_stock&url=not.is.null&or=(verdict.eq.broken,sku_check.in.(variant,other),in_stock.is.false)&sku=${inList(part)}`));
  }
  const out = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!isHiddenLink(r.verdict, r.sku_check, r.in_stock)) continue; // a sold-out "Other finish" page stays
    if (!out.has(r.sku)) out.set(r.sku, new Set());
    out.get(r.sku)!.add(r.url);
  }
  return out;
}

async function publishSkus(skus: string[], deadline: number, maxPushes = PUBLISH_MAX): Promise<PublishResult[]> {
  if (!skus.length) return [];
  const [pim, broken, wix, products] = await Promise.all([
    loadPimLinks(skus),
    hiddenUrls(skus),
    restAll<{ site: string; sku: string; wix_product_id: string }>(`wix_links?select=site,sku,wix_product_id&site=${inList(SITES)}&sku=${inList(skus)}`),
    restAll<{ sku: string; brand: string | null }>(`products?select=sku,brand&sku=${inList(skus)}`),
  ]);
  const brand = new Map(products.map((p) => [p.sku, p.brand ?? ""]));
  const linked = new Map(wix.map((w) => [`${w.site}|${w.sku}`, w.wix_product_id]));
  const out: PublishResult[] = [];
  let pushes = 0;
  let wixSaysWait = false;
  for (const sku of skus) {
    if (!brand.has(sku)) continue;
    for (const siteKey of SITES) {
      if (!sellsOn(siteKey, brand.get(sku))) continue; // Azuni only on its store, Stylish only on theirs
      const id = linked.get(`${siteKey}|${sku}`);
      if (!id) { out.push({ sku, site: siteKey, status: "not_linked" }); continue; }
      if (wixSaysWait || pushes >= maxPushes || Date.now() + 8000 > deadline) { out.push({ sku, site: siteKey, status: "later" }); continue; }
      try {
        const site = resolveWixSite(siteKey);
        const headers = { Authorization: WIX_API_KEY, "wix-site-id": site.siteId, "Content-Type": "application/json" };
        const g = await fetch(`${WIX_BASE}/stores/v1/products/${id}`, { headers, signal: AbortSignal.timeout(20000) });
        if (g.status === 404) { out.push({ sku, site: siteKey, status: "not_found" }); continue; }
        if (g.status === 429) { wixSaysWait = true; out.push({ sku, site: siteKey, status: "later" }); continue; }
        if (!g.ok) throw new Error(`Wix read ${g.status}`);
        const sections = (await g.json()).product?.additionalInfoSections ?? [];
        const all = pim.links.get(sku) ?? [];
        const next = withWhereToBuySection(sections, linksToShow(all, broken.get(sku) ?? new Set()), siteKey, { owned: all.length > 0 });
        if (!next) { out.push({ sku, site: siteKey, status: all.length ? "up_to_date" : "no_links" }); continue; }
        const p = await fetch(`${WIX_BASE}/stores/v1/products/${id}`, {
          method: "PATCH", headers, body: JSON.stringify({ product: { additionalInfoSections: next } }), signal: AbortSignal.timeout(25000),
        });
        pushes += 1;
        if (!p.ok) {
          const text = await p.text();
          if (p.status === 429 || /retry after/i.test(text)) { wixSaysWait = true; out.push({ sku, site: siteKey, status: "later" }); continue; }
          throw new Error(`Wix write ${p.status}: ${text.slice(0, 120)}`);
        }
        out.push({ sku, site: siteKey, status: "published" });
      } catch (e) {
        out.push({ sku, site: siteKey, status: "error", error: (e as Error).message.slice(0, 160) });
      }
    }
  }
  return out;
}

async function readQueue(): Promise<string[]> {
  const r = await rest<Array<{ value: { skus?: string[] } }>>(`app_settings?select=value&key=eq.${QUEUE_KEY}`);
  return r[0]?.value?.skus ?? [];
}
async function writeQueue(skus: string[]) {
  await rest("app_settings?on_conflict=key", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ key: QUEUE_KEY, value: { skus }, updated_at: new Date().toISOString() }),
  });
}
// The queue is one stored list, read and then written: two calls adding at
// the same moment (two chains since 2026-12-02, and the publish job taking
// products off it) could lose one's products. So an addition is read back a
// moment later and made again while a product of it is missing.
async function enqueuePublish(skus: string[]) {
  if (!skus.length) return;
  for (let round = 0; round < 3; round++) {
    const q = new Set(await readQueue());
    const before = q.size;
    for (const s of skus) q.add(s);
    if (q.size === before) return;
    await writeQueue([...q]);
    await new Promise((ok) => setTimeout(ok, 400 + round * 300));
  }
}
// Write a few queued products; the ones Wix or the clock put off stay queued.
async function drainPublishQueue(deadline: number) {
  const queued = await readQueue();
  if (!queued.length) return null;
  const batch = queued.slice(0, Math.ceil(PUBLISH_MAX / 2));
  const res = await publishSkus(batch, deadline);
  const later = new Set(res.filter((r) => r.status === "later").map((r) => r.sku));
  const done = new Set(batch.filter((s) => !later.has(s)));
  const now = await readQueue(); // keep what other calls queued meanwhile
  await writeQueue(now.filter((s) => !done.has(s)));
  // A page just written (or found equal) no longer differs from the PIM.
  const settled = new Set(res.filter((r) => r.status === "published" || r.status === "up_to_date").map((r) => r.sku));
  if (settled.size) {
    const state = await readScanState();
    if (state.differs) {
      await writeScanState({ ...state, differs: Object.fromEntries(Object.entries(state.differs).map(([k, v]) => [k, v.filter((s) => !settled.has(s))])) });
    }
  }
  return {
    published: res.filter((r) => r.status === "published").length,
    errors: res.filter((r) => r.status === "error").map((r) => `${r.sku} ${r.site}: ${r.error}`),
    queued: now.length - done.size,
  };
}

// ---------------------------------------------------------------- sinks direct
// The Sinks Direct links follow the Sinks Direct stores themselves (user,
// 2026-10-20): every scan reads both catalogs and gives each product the
// address of its own page there; a product hidden on that store loses its
// link (a hidden page answers 404) and gets it back once it is shown again.
// A SKU the store does not list is left as it is. Wix writes the address
// as base + path with a double slash ("sinksdirect.ca//product-page/…").
async function refreshSinksDirect(pim: PimLinks, now: string) {
  const changed = new Set<string>();
  const counts: Record<string, { set: number; removed: number }> = {};
  for (const retailer of ["sinksdirect_ca", "sinksdirect_us"]) {
    const store = new Map<string, { visible: boolean; url: string | null }>();
    for (const p of await wixCatalog(retailer)) {
      const sku = skuOf(p);
      if (!sku) continue;
      const url = p.productPageUrl?.base ? `${p.productPageUrl.base}${p.productPageUrl.path ?? ""}`.replace(/^(https?:\/\/[^/]+)\/\/+/, "$1/") : null;
      const visible = p.visible !== false && Boolean(url);
      const prev = store.get(sku);
      if (!prev || (!prev.visible && visible)) store.set(sku, { visible, url });
    }
    const upserts: Array<Record<string, unknown>> = [];
    const removed: string[] = [];
    for (const sku of pim.skus) {
      const page = store.get(sku);
      if (!page) continue;
      const list = pim.links.get(sku) ?? [];
      const current = list.find((l) => l.retailer === retailer);
      if (page.visible && page.url) {
        if (current?.url === page.url) continue;
        upserts.push({ sku, retailer, url: page.url, source: "auto", updated_at: now, updated_by: null });
        pim.links.set(sku, [...list.filter((l) => l.retailer !== retailer), { retailer, url: page.url }]);
        changed.add(sku);
      } else if (current) {
        removed.push(sku);
        pim.links.set(sku, list.filter((l) => l.retailer !== retailer));
        changed.add(sku);
      }
    }
    for (const part of chunk(upserts, 500)) {
      await rest("product_where_to_buy?on_conflict=sku,retailer", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(part) });
    }
    for (const part of chunk(removed, 100)) await rest(`product_where_to_buy?retailer=eq.${retailer}&sku=${inList(part)}`, { method: "DELETE" });
    counts[retailer] = { set: upserts.length, removed: removed.length };
  }
  return { changed: [...changed], counts };
}

// ---------------------------------------------------------------- unlockers
// What one attempt on a link came to:
//   ok / broken  a verdict (broken = 404 / 410 or a "not found" page)
//   soft         weak sign of a dead link (two on different days = broken)
//   none         no answer (blocked, timeout, no credits) — tried again later
//   waiting      a scraper's job still running, or a page asked of the
//                unlocker not there yet; submitted: one was just asked for
//   later        not tried: the call ran out of time
type Kind = "ok" | "broken" | "soft" | "none" | "waiting" | "submitted" | "later";
// What an OK page says about its product (pageProduct.js).
interface OptionLink { model: string | null; name: string | null; subSku: string | null; itemId: string | null; gtin: string | null; url: string }
interface PageRead {
  ids: string[]; options: string[]; gtins: string[]; price: number | null; wasPrice: number | null; currency: string | null;
  inStock: boolean | null; itemId: string | null; source: string | null; optionDefaulted: boolean; gone: boolean; note: string | null;
  subSku: string | null; reviewCount?: number | null; rating?: number | null; optionLinks: OptionLink[]; canonical: string | null; optionStale?: boolean; choiceCount?: number | null;
  movedFrom?: string | null;
  // Amazon's Buy Box (pageProduct.js): lost / not lost / this copy cannot tell, and the offers behind it.
  buyBoxLost?: boolean | null; buyBox?: BuyBox | null;
  // Amazon: the featured offer is a used unit (Buy Used).
  buyUsed?: { condition: string | null; seller: string | null; ships_from: string | null } | null;
}
// `refused`: the service itself turned the request down (a bad address) — asking again changes nothing.
// `fromService`: the reading is the store's item service's, not a page's (Rona, ronaByService).
// `priceOnly`: the reading is a price and a stock alone, for a link whose rows hold their model check (Rona between two reads of its record).
// `until`: a link put off ("later") is due again then — not at once, nor five minutes later.
interface Outcome { kind: Kind; via?: Method; status?: number | null; note?: string | null; finalUrl?: string | null; jobId?: string; page?: PageRead | null; priceBlind?: boolean; fromService?: boolean; priceOnly?: boolean; until?: string; title?: string; soldOut?: string; down?: boolean; refused?: boolean }

const METHOD_LABEL: Record<Method, string> = { direct: "Direct", brightdata: "Bright Data", scraperapi: "ScraperAPI", scraper: "Bright Data scraper" };
// ScraperAPI works on a page for up to 70 seconds before it gives up (a 500,
// not charged), and charges a request "cancelled from your side before giving
// us enough time to finish" (its documentation; its own code templates wait
// 75 s: "cancelling earlier still bills the request"). The check waited
// exactly 70 s until 2026-12-02, so a page that took the whole time could be
// cut a moment early — paid for, and counted as no answer.
const SCRAPERAPI_WAIT_MS = 75000;
// Time an attempt may take, so a call never starts one it cannot finish.
const METHOD_MS: Record<Method, number> = { direct: 14000, brightdata: 67000, scraperapi: SCRAPERAPI_WAIT_MS + 2000, scraper: 35000 };

const pageTitle = (html: string) => decode((html.match(/<title[^>]*>([^<]*)/i)?.[1] ?? "").replace(/\s+/g, " ").trim());
// An address as the services accept it: spaces and non-ASCII letters
// percent-encoded. Bright Data refused Wayfair Canada addresses holding an
// en dash or an "É" ("url must be a valid uri", 31 links on 2026-10-20).
function asUri(url: string): string {
  try { return new URL(url.replace(/ /g, "%20")).href; } catch { return url.replace(/ /g, "%20"); }
}
const PAGE_NOT_FOUND_TITLE = /not found|introuvable|no longer available|isn.t available|couldn.t find|\b404\b|page unavailable/i;
// Not-found pages whose title says nothing (checked 2026-10-19):
// Home Depot USA, Menards ("SORRY!"), Lowe's.
const PAGE_NOT_FOUND_BODY = /The product you are trying to view is not currently available|The page you are looking for can not be found|404 File Not Found/i;
const PAGE_BLOCKED_TITLE = /access denied|pardon our interruption|are you a human|robot or human|verify your identity|just a moment|attention required|robot check|captcha|security check|request unsuccessful/i;
// Denial and challenge pages whose title says nothing: Chrome's own "Access
// to www.lowes.com was denied" (Akamai), Akamai's "You don't have
// authorization", Imperva's challenge, PerimeterX's press-and-hold.
const BLOCK_BODY_RE = /Access to [^<]{1,80} was denied|You don't have authorization to view this page|_Incapsula_Resource|px-captcha|Press &amp; Hold|Press & Hold to confirm/i;
const skuPattern = (sku: string) => new RegExp(`\\b${sku.replace(/[-\s]/g, "").split("").map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[-\\s]?")}\\b`, "i");
// Stores whose answer to the server can be a bot page dressed as a normal
// one (2026-10-19): their direct OK must show the product.
const BOT_PRONE = new Set(["walmart_ca", "walmart_us", "amazon_ca", "amazon_us"]);
// The page names the brand in its text (Amazon: "Visit the STYLISH Store", "Brand: STYLISH").
const BRAND_IN_TEXT = /Visit the (?:stylish|azuni) Store|Brand:?\s*(?:<[^>]*>\s*)*(?:stylish|azuni)\b/i;
// The product's data on the page names its brand (JSON-LD / microdata).
const BRAND_IN_DATA = /"(?:brand|vendor)"\s*:\s*(?:\{[^{}]{0,200}?"name"\s*:\s*)?"\s*(?:stylish|azuni)\b/i;
// A product page names the brand or the SKU in its title — or, when the
// title does not (Best Buy: "33"L x 18"W Double Basin… | Best Buy Canada"),
// in its product data or text. A short SKU (A-02) is only trusted in the title.
function showsProduct(title: string, body: string, sku: string): boolean {
  if (/\b(stylish|azuni)\b/i.test(title) || skuPattern(sku).test(title)) return true;
  if (BRAND_IN_DATA.test(body) || BRAND_IN_TEXT.test(body)) return true;
  return sku.replace(/[-\s]/g, "").length >= 5 && skuPattern(sku).test(body);
}

// A page read through an unlocker: it shows the product when its title names
// the brand or the SKU (every product page seen on 2026-10-19 does: "STYLISH
// 30 inch…", "Stylish® Versa… at Menards®", "Azuni…"). A store's home or
// category page instead is a soft sign; a bot page is no answer at all. An
// OK page is read for its product's model and price.
function judgePage(status: number | null, body: string, row: DueRow, via: Method): Outcome {
  const title = pageTitle(body);
  if (status === 404 || status === 410) return { kind: "broken", via, status, note: `HTTP ${status}`, down: true };
  if (PAGE_NOT_FOUND_TITLE.test(title)) return { kind: "broken", via, status, note: "The page says the product was not found", down: true };
  if (PAGE_BLOCKED_TITLE.test(title)) return { kind: "none", via, status, note: `bot check page ("${title.slice(0, 40)}")` };
  // A bot or denial page dressed as a normal one — Amazon's captcha titled
  // just "Amazon.ca", Walmart's "Robot or human?", Lowe's Akamai page titled
  // "www.lowes.com" ("Access to www.lowes.com was denied … HTTP ERROR 403",
  // which made five Lowe's links look dead on 2026-10-20) — is no answer.
  if (BOT_RE.test(body) || BOT_BODY_RE.test(body) || BLOCK_BODY_RE.test(body)) return { kind: "none", via, status, note: "bot check page" };
  // A page that shows the product is OK even if a "not available" sentence
  // sits in it: Home Depot USA's live E-120 page (new, regional stock) carried
  // "The product you are trying to view is not currently available" and was
  // marked Broken on 2026-10-20. Those sentences only count on a page that
  // does not show the product (Home Depot's real not-found page has no title).
  // The store's reader finding a product counts too: Wayfair keeps its home
  // page's title on a listing moved to a new id (TKJS1142 → C003260802).
  const page = status !== null && status >= 200 && status < 300 ? readProductPage(body, row.retailer, row.url) : null;
  if (page && !page.gone && (page.ids.length || page.price !== null)) return { kind: "ok", via, status, note: null, page, title };
  if (status !== null && status >= 200 && status < 300 && title && showsProduct(title, body, row.sku)) {
    return { kind: "ok", via, status, note: null, page, title };
  }
  if (PAGE_NOT_FOUND_BODY.test(body)) return { kind: "broken", via, status, note: "The page says the product was not found", down: true };
  if (status !== null && status >= 200 && status < 300 && title) return { kind: "soft", via, status, note: `Opens a page without the product: "${title.slice(0, 80)}"` };
  return { kind: "none", via, status, note: status ? `HTTP ${status}, empty page` : "no page" };
}

// Bright Data turned a burst away ("Your account exceeded the allowed rate
// limits" on 611 links of the first full pass, 2026-10-19) until the account
// was verified. On 2026-10-20 that answer no longer came, even 60 at once to
// one store (only Bright Data's per-site "global adaptive rate limit" on 7 of
// them): 20 pages at a time per call (each store at most 2), and after a
// rate-limit answer every lane waits 20 s. A link the limit turned away is
// tried again soon, not counted as a failure.
const brightData = { inFlight: { a: 0, b: 0 }, coolUntil: 0, limited: 0 };
const BD_MAX_IN_FLIGHT = 20;
// Two chains read the links since 2026-12-02 (user, asked whether the reads
// could go faster: "Sí, hazlo y despliega" — "las lecturas son en la
// madrugada, recuerda"). The 20 pages at a time were the whole check's: with
// every store due — the 1 AM passes, a re-read after an outage — the stores
// shared them, each at half the pace its own three lanes allow, and reading
// everything took about two hours. Now the stores of LANE_B have a chain of
// their own (cron where-to-buy-check-b, body lane "b"), with its own 20; the
// first chain keeps every other store. A store's own pace is as it was (three
// at a time, UNLOCKER_PER_HOST a call), so no store sees more of us at once
// than it already could.
//   - In the second chain: stores Bright Data opens by itself, with no
//     scraper behind them. Not Rona (its service is one failure away from
//     Bright Data's brake: one chain), not Lowe's (its scraper's jobs go as
//     one batch a call), not the stores ScraperAPI opens first (its plan
//     takes 10 requests at a time, and its credits are paced by the day), and
//     nothing the server opens itself (one paced lane a host).
//   - The first chain reads everything, as before, whenever the second one
//     has not finished a call in LANE_ALIVE_MS (its job removed, or failing):
//     LANE_KEY holds when it last did. Removing the job is the way back.
//   - The counts are kept by group of stores, not by call: two calls may
//     share an instance of the function or not, and either way each group has
//     its own 20 (ScraperAPI: 7 and 3 of its 10). With one chain it is 20 in
//     all, as it was.
const LANE_B = new Set(["wayfair_us", "wayfair_ca", "amazon_us", "amazon_ca", "homedepot_us"]);
const LANE_KEY = "where_to_buy_lane_b";
const LANE_ALIVE_MS = 25 * 60e3;
type Lane = "a" | "b";
const laneOf = (retailer: string): Lane => (LANE_B.has(retailer) ? "b" : "a");
let twoChains = false; // set by each check of the chains (not by a read a person asked for)
const bdBusy = (g: Lane) => (twoChains ? brightData.inFlight[g] : brightData.inFlight.a + brightData.inFlight.b) >= BD_MAX_IN_FLIGHT;
const BUY_BOX_MS = 15000; // Amazon's offers panel answers in 1–3 s through the unlocker
const RONA_SERVICE_MS = 25000; // Rona's item service answers in ~8 s through the unlocker
const RATE_LIMIT_RE = /rate limit/i;
// What the unlocker said about a page it did not deliver: its sentence with
// its code, "Page block detected [page_block]" (x-brd-error and
// x-brd-error-code, or x-brd-err-code for an error of the proxy level). The
// sentence can change with the request; the code is what Bright Data's
// documentation and support go by (user, 2026-12-02, after a day spent telling
// a disabled account from a store's block: "Sí, haz las dos primeras").
function brdSaid(sentence: string | null | undefined, code: string | null | undefined): string | null {
  const s = (sentence ?? "").trim();
  const c = (code ?? "").trim();
  if (s && c && !s.includes(c)) return `${s} [${c}]`;
  return s || (c ? `[${c}]` : null);
}
const brdSaidIn = (h: Record<string, string> | undefined): string | null => brdSaid(h?.["x-brd-error"], h?.["x-brd-error-code"] ?? h?.["x-brd-err-code"]);
// Amazon shows a product as unavailable to a visitor whose delivery place it
// is not sold to: K-151S, a kitchen faucet, read "Currently unavailable. We
// don't know when or if this item will be back in stock." — no price, no buy
// button — from a Los Angeles exit, and in stock at $87 from every other place
// of the country (user, 2026-11-25: his link stayed Out of stock "cuando en
// realidad sí tiene stock"; 5 of ~50 reads that day, each one "Los Angeles
// 90060" where the place was noted). The unlocker exits somewhere else at each
// request, so a page that says unavailable — or that Amazon moved to another
// option — is asked for again, twice at most: the link is sold out only when
// every read says so. A read that shows the product in stock is the answer.
const SECOND_LOOK = new Set(["amazon_us", "amazon_ca"]);
const SECOND_LOOKS = 2;
const SECOND_LOOK_MS = 25000;
const looksSoldOut = (o: Outcome | null) => !!o && o.kind === "ok" && !!o.page && (o.page.inStock === false || !!o.page.movedFrom);
const showsInStock = (o: Outcome | null) => !!o && o.kind === "ok" && !!o.page && o.page.inStock === true && !o.page.movedFrom;
async function lookAgain(row: DueRow, first: Outcome, deadline: number, open: () => Promise<Outcome | null>): Promise<Outcome> {
  if (!SECOND_LOOK.has(row.retailer) || !looksSoldOut(first)) return first;
  for (let n = 0; n < SECOND_LOOKS && Date.now() + SECOND_LOOK_MS < deadline; n++) {
    const again = await open().catch(() => null);
    if (showsInStock(again)) return again!;
  }
  return first;
}
// Stores the unlocker turns down now and then on a page it opens at the next
// request: the page is asked for once more in the link's own turn. Lowe's
// (2026-11-25): 34 of 40 pages opened at the first try and 38 with a second
// ("captcha or protection page found", a navigation timeout, "no_peer" on the
// others). A try the unlocker turns down is not billed.
const UNLOCKER_SECOND_TRY = new Set(["lowes_us"]);
const SECOND_TRY_MS = 45000; // a Lowe's page took up to 38 s
// One more copy of the row's page through Bright Data (null: no page this time).
async function brightDataAgain(row: DueRow, ms = SECOND_LOOK_MS): Promise<Outcome | null> {
  const r = await fetch("https://api.brightdata.com/request", {
    method: "POST",
    headers: { Authorization: `Bearer ${BRIGHTDATA_API_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ zone: BRIGHTDATA_ZONE, url: asUri(row.url), format: "json" }),
    signal: AbortSignal.timeout(ms),
  });
  if (!r.ok) return null;
  const j = await r.json() as { status_code?: number; body?: string };
  return j.status_code === 200 ? judgePage(200, j.body ?? "", row, "brightdata") : null;
}

// A page the unlocker handed over — at once, or collected later — judged, with
// the second looks its store needs. `code` = the store's own status, `said` =
// what the unlocker said about it (x-brd-error).
async function unlocked(row: DueRow, code: number | null, body: string, said: string | null, deadline: number): Promise<Outcome> {
  // 5xx / 403 / 429 here are the store or the unlocker turning the page down.
  if (code === null || code >= 500 || code === 403 || code === 429) {
    const miss: Outcome = { kind: "none", via: "brightdata", status: code, note: said ?? `HTTP ${code}` };
    if (!UNLOCKER_SECOND_TRY.has(row.retailer) || Date.now() + SECOND_TRY_MS + 3000 >= deadline) return miss;
    return (await brightDataAgain(row, SECOND_TRY_MS).catch(() => null)) ?? miss;
  }
  const out = await lookAgain(row, judgePage(code, body, row, "brightdata"), deadline, () => brightDataAgain(row));
  // Lowe's: now and then the unlocker hands over a copy of the product's
  // page without its data — 2 of the first ~100 reads on 2026-11-25
  // (K-150SM, K-135S: their stored price and model were emptied, and one
  // took a sign toward Broken), each read whole at the next request, 3 of
  // 3. Such a copy is asked for once more, and the copy with the product
  // is the answer; only two copies without it count as a page without the
  // product.
  if (UNLOCKER_SECOND_TRY.has(row.retailer) && (out.kind === "soft" || (out.kind === "ok" && !out.page)) && Date.now() + SECOND_TRY_MS + 3000 < deadline) {
    const again = await brightDataAgain(row, SECOND_TRY_MS).catch(() => null);
    if (again?.kind === "ok" && again.page) return again;
  }
  // Rona's new page (2026-11) has no price in it: its own item service gives
  // the price and the stock — one more request, in this link's own turn. A
  // call with no time left for it leaves the link for the next one (5
  // minutes): on the first afternoon 11 of ~80 products were read at the end
  // of a call and kept no price, with the service answering for each. The
  // service is asked twice at most; without an answer the reading stays as
  // the page gave it (no price, and its note says so) until the next pass.
  const ask = out.kind === "ok" && out.page ? ronaServiceUrl(out.page) : null;
  if (ask) {
    if (Date.now() + RONA_SERVICE_MS + 3000 >= deadline) return { kind: "later", via: "brightdata" };
    for (let attempt = 0; attempt < 2 && ronaServiceUrl(out.page!) && Date.now() + RONA_SERVICE_MS + 3000 < deadline; attempt++) {
      try {
        const r2 = await fetch("https://api.brightdata.com/request", {
          method: "POST",
          headers: { Authorization: `Bearer ${BRIGHTDATA_API_TOKEN}`, "Content-Type": "application/json" },
          body: JSON.stringify({ zone: BRIGHTDATA_ZONE, url: ask, format: "json" }),
          signal: AbortSignal.timeout(RONA_SERVICE_MS),
        });
        const j2 = r2.ok ? await r2.json() as { status_code?: number; body?: string } : null;
        if (j2?.status_code === 200) out.page = withRonaService(out.page!, j2.body ?? "");
      } catch { /* no answer in time */ }
    }
  }
  // Amazon: a page without a featured offer is a LOST BUY BOX (user,
  // 2026-12-03), and its offers are behind "See All Buying Options" — a
  // panel of its own, asked for here, in the link's turn (one more request,
  // about a second: ~150 such pages that day). Without time left, or without
  // an answer, the link is still written as a lost Buy Box and its offers
  // are read at its next turn.
  // Now and then the panel comes back short, listing nothing (1 of 6 requests
  // that day): it is asked for up to three times, while the reading still
  // wants it.
  const offersUrl = out.kind === "ok" && out.page ? buyBoxOffersUrl(out.page, row.url) : null;
  for (let attempt = 0; offersUrl && attempt < 3 && buyBoxOffersUrl(out.page!, row.url) && Date.now() + BUY_BOX_MS + 3000 < deadline; attempt++) {
    try {
      const r3 = await fetch("https://api.brightdata.com/request", {
        method: "POST",
        headers: { Authorization: `Bearer ${BRIGHTDATA_API_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({ zone: BRIGHTDATA_ZONE, url: offersUrl, format: "json" }),
        signal: AbortSignal.timeout(BUY_BOX_MS),
      });
      const j3 = r3.ok ? await r3.json() as { status_code?: number; body?: string } : null;
      if (j3?.status_code === 200) out.page = withBuyBoxOffers(out.page!, j3.body ?? "", row.url);
    } catch { /* no answer in time: the offers wait for the next turn */ }
  }
  return out;
}

// ---------------------------------------------------------------- rona from its item service
// Rona's PRODUCT pages stopped opening through the unlocker on 2026-11-30 at
// about 6:40 AM Eastern: 260 of its 329 addresses were read in that morning's
// pass and none after it — on the Bright Data account of that day, which went
// on answering for the other stores until 12-01, and on the one that replaced
// it on 12-02. Tried on 2026-12-02 (user: "me preocupa lo de Rona … necesito
// que se lean absolutamente todas las websites"): the unlocker answers "Page
// block detected" (page_block), "Captcha resolve failed" or "captcha or
// protection page found" — plain, with a Canadian or a US exit, with a forced
// browser, with a mobile user agent; a page asked for to be collected comes
// back "Request retries exceeded" (2 pages of about 100 came, a quarter of an
// hour later); ScraperAPI fails in its three modes; Bright Data's "Rona" data
// set takes no links. Rona's home page and its ITEM SERVICE still open.
// That service is what Rona's own page asks, and its two routes say everything
// the check read on the page (pageProduct.js ronaServicePage, pageReaders/
// lowesRona.js): base-info the model #, the GTIN, the reviews and the path of
// the product's page; availability the price, the regular price and the stock
// — and a Rona address ends with the article # both want. So:
//   - A Rona link is read from the SERVICE, both routes at once, and the
//     reading is judged like a page's: the SKU check, the reviews, the price,
//     the stock, for every row of the address and whatever the link's state (a
//     new link is verified this way too). The record must be the product of
//     the address's own article — else it is no reading; when Rona has moved
//     that product's page to another address, the reading's note says so.
//   - Each route: about three requests in four answer, in 7–59 s (most under
//     25 s), and a failed one answers when asked again. So two requests, the
//     second RONA_HEDGE_MS after the first unless that one answered (after a
//     short pause when it failed sooner), and the first answer is used. When
//     Bright Data says to wait (its rate limit, or its brake on a site that
//     keeps failing: "auto-throttled due to low success rate"), no second one.
//   - No reading: a miss like any other, tried again in ten minutes the first
//     RONA_QUICK_RETRIES times (patchFor), then by the usual rule. The link's
//     PAGE is not asked for: no service opens it, every try is one more
//     failure on rona.ca, and Bright Data brakes a site whose requests keep
//     failing (under 70% by its documentation — the service answers about
//     75%). So a link whose article Rona no longer has is not found Broken
//     this way: it shows as a link that keeps missing (where_to_buy_misses).
//   - Bright Data's word to wait is a HOLD, never a miss (the audit of the
//     first day: counted as misses, a brake of half an hour would have used up
//     every link's retries and left Rona unread until the next pass). Its
//     brake on the site ("auto-throttled … 10/min", sr_rate_limit) stops every
//     request to Rona for RONA_HOLD_MS, in this call and the next ones of the
//     same instance; that, like its account rate limit, puts the link off five
//     minutes with its miss counter as it was.
//   - The service's requests take their turn among the 20 at a time like any
//     page's (they wait for a free one, and for the rate limit's pause).
const RONA_ALONE_MS = 50000; // what a link may spend on the service
const RONA_HEDGE_MS = 18000;
const RONA_RETRY_PAUSE_MS = 3000;
const RONA_QUICK_RETRIES = 2;
const RONA_HOLD_MS = 120000;
let ronaHoldUntil = 0;
const RONA_WAIT_NOTE = { throttled: "Bright Data's brake on rona.ca [sr_rate_limit]", limited: "Bright Data's rate limit", busy: "no free place among the requests in flight" };
type RonaStop = "limited" | "throttled" | "busy";
type RonaAnswer = { body: string } | { stop: RonaStop } | null;
/**
 * One request of an address of the item service, over by `stopAt` (null: no
 * body, or stopped; `stop`: Bright Data said to wait). `why` takes what was
 * said when no body came, for the link's note.
 */
async function ronaAsk(url: string, stopAt: number, stop: AbortSignal, why: (reason: string) => void): Promise<RonaAnswer> {
  // A free place among the requests in flight, and the rate limit's pause over, as for any page (brightDataNow).
  while (Date.now() < ronaHoldUntil || bdBusy("a") || Date.now() < brightData.coolUntil) {
    if (stop.aborted) return null;
    if (Date.now() < ronaHoldUntil) return { stop: "throttled" };
    if (Date.now() + 8000 > stopAt) return { stop: Date.now() < brightData.coolUntil ? "limited" : "busy" };
    await new Promise((ok) => setTimeout(ok, 500));
  }
  if (stop.aborted) return null;
  brightData.inFlight.a += 1;
  try {
    const r = await fetch("https://api.brightdata.com/request", {
      method: "POST",
      headers: { Authorization: `Bearer ${BRIGHTDATA_API_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ zone: BRIGHTDATA_ZONE, url, format: "json" }),
      signal: AbortSignal.any([AbortSignal.timeout(Math.max(1000, stopAt - Date.now())), stop]),
    });
    if (r.status === 429) { await r.body?.cancel().catch(() => {}); brightData.limited += 1; brightData.coolUntil = Date.now() + 20000; why("HTTP 429 from the service"); return { stop: "limited" }; }
    if (!r.ok) { await r.body?.cancel().catch(() => {}); why(`HTTP ${r.status} from the service`); return null; }
    const j = await r.json() as { status_code?: number; headers?: Record<string, string>; body?: unknown };
    const said = j.headers?.["x-brd-error"] ?? "";
    if (RATE_LIMIT_RE.test(said)) { brightData.limited += 1; brightData.coolUntil = Date.now() + 20000; why(brdSaidIn(j.headers) ?? "rate limit"); return { stop: "limited" }; }
    if (j.status_code === 429 || j.headers?.["x-brd-error-code"] === "sr_rate_limit" || /throttl/i.test(said)) { ronaHoldUntil = Date.now() + RONA_HOLD_MS; why(brdSaidIn(j.headers) ?? "HTTP 429"); return { stop: "throttled" }; }
    const body = typeof j.body === "string" ? j.body : j.body ? JSON.stringify(j.body) : "";
    if (j.status_code === 200 && body) return { body };
    why(brdSaidIn(j.headers) ?? `HTTP ${j.status_code ?? "?"}, no answer`);
    return null;
  } catch (e) {
    // Stopped because the other route gave nothing: not a reason of its own.
    if ((e as Error).name === "TimeoutError") why("no answer in time");
    else if (!stop.aborted) why((e as Error).message.slice(0, 60));
    return null;
  } finally { brightData.inFlight.a -= 1; }
}
/** One address asked twice at most (see above): the first body `accept` takes, Bright Data's word to wait, or null. */
function ronaHedged(url: string, accept: (body: string) => boolean, stopAt: number, stop: AbortSignal, why: (reason: string) => void): Promise<RonaAnswer> {
  return new Promise<RonaAnswer>((settle) => {
    let started = 0, pending = 0, done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (v: RonaAnswer) => { if (done) return; done = true; clearTimeout(timer); settle(v); };
    const start = () => {
      if (done) return;
      const left = stopAt - Date.now();
      if (started >= 2 || stop.aborted || left < 8000) { if (!pending) finish(null); return; }
      started += 1; pending += 1;
      ronaAsk(url, stopAt, stop, why).then((a) => {
        pending -= 1;
        // A body is the service's answer, good or not: asking again would bring the same one.
        if (a && "body" in a) {
          let good = false;
          try { good = accept(a.body); } catch { /* a body the readers do not understand */ }
          if (!good) why("an answer that is not the product's");
          return finish(good ? a : null);
        }
        if (a && "stop" in a) return finish(a);
        if (stop.aborted || started >= 2) { if (!pending) finish(null); return; }
        // The first one failed before the second went: that one goes after a short pause.
        clearTimeout(timer);
        timer = setTimeout(start, RONA_RETRY_PAUSE_MS);
      }).catch(() => finish(null)); // nothing above throws; if it ever did, the link's turn must still end
    };
    timer = setTimeout(start, RONA_HEDGE_MS);
    start();
  });
}
// The RECORD is asked once a week (2026-12-03: every weekday is read now, and
// the reads must be whole — that morning 54 of Rona's 330 addresses went
// unread while the service blocked half its requests). A product's record —
// its model, GTIN, reviews and the path of its page — does not change from one
// day to the next; its price and stock do. So for an address whose rows all
// stand OK on a confirmed match (`known`), the record is asked on
// RONA_RECORD_WEEKDAY, and when a person asks for the link, and the other days
// the reading is the price route's alone (ronaPricePage: the rows keep the
// model check they have): one answer instead of two, and half the requests on
// a service that turns one in four away. On such an address a record that
// gives nothing no longer loses the price that came with it. An address not
// confirmed yet — new, changed, or last read on another product — needs both,
// as before; and a record that ANSWERS as another product, or as none, is
// never papered over with the price: no reading.
const RONA_RECORD_WEEKDAY = 1; // Monday
/**
 * A Rona link read from Rona's item service: an OK outcome with the reading a
 * page gives (or, `priceOnly`, its price and stock alone), `later` when Bright
 * Data says to wait (its rate limit, or its brake on the site), or null (not a
 * Rona product address, no time left, or no reading this time). `why` takes
 * what each route said when it gave nothing ("record: …", "price: …").
 */
async function ronaByService(row: DueRow, deadline: number, why: string[] = []): Promise<Outcome | null> {
  if (row.retailer !== "rona" || !BRIGHTDATA_API_TOKEN) return null;
  const info = ronaInfoFor(row.url);
  const price = ronaServiceFor(row.url);
  const stopAt = Math.min(Date.now() + RONA_ALONE_MS, deadline - 3000);
  if (!info || !price || stopAt - Date.now() < 20000) return null;
  const known = row.known === true;
  const wantRecord = !known || row.record !== false;
  const stop = new AbortController();
  const said = (route: string) => (reason: string) => { const line = `${route}: ${reason}`; if (!why.includes(line)) why.push(line); };
  const nothing = (a: RonaAnswer) => !a || "stop" in a;
  // What the record's answer was — the first body decides (ronaHedged): this
  // address's product, or not (another product's, or one the reader cannot read).
  let recordIs: boolean | null = null;
  const isRecord = (body: string) => { const ok = ronaServicePage(body, null, row.url) !== null; recordIs ??= ok; return ok; };
  // No reading without the price: a price route that gave nothing ends the
  // other one. The record's ends the price route only where the reading needs
  // the record — an address not confirmed yet, or a record that is not the product's.
  const [record, offer] = await Promise.all([
    wantRecord
      ? ronaHedged(info, isRecord, stopAt, stop.signal, said("record")).then((a) => { if (nothing(a) && (!known || recordIs === false)) stop.abort(); return a; })
      : Promise.resolve<RonaAnswer>(null),
    ronaHedged(price, (body) => ronaServiceRead(body) !== null, stopAt, stop.signal, said("price")).then((a) => { if (nothing(a)) stop.abort(); return a; }),
  ]);
  stop.abort(); // a request that lost, if one is still out
  const waits = (a: RonaAnswer): a is { stop: RonaStop } => Boolean(a) && "stop" in (a as object);
  if (waits(offer)) return { kind: "later", via: "brightdata", note: RONA_WAIT_NOTE[offer.stop] };
  if (!known && waits(record)) return { kind: "later", via: "brightdata", note: RONA_WAIT_NOTE[record.stop] };
  // A record that answered as another product is never papered over with the price.
  if (recordIs === false || !offer || !("body" in offer)) return null;
  if (record && "body" in record) {
    const page = ronaServicePage(record.body, offer.body, row.url) as PageRead | null;
    return page ? { kind: "ok", via: "brightdata", status: 200, note: null, page, fromService: true } : null;
  }
  if (!known) return null;
  const page = ronaPricePage(offer.body, row.url) as PageRead | null;
  return page ? { kind: "ok", via: "brightdata", status: 200, note: null, page, fromService: true, priceOnly: true } : null;
}

// One request that waits for the page: Bright Data cuts it at 60 seconds.
async function brightDataNow(row: DueRow, deadline: number): Promise<Outcome> {
  const group = laneOf(row.retailer);
  while (bdBusy(group) || Date.now() < brightData.coolUntil) {
    if (Date.now() + METHOD_MS.brightdata > deadline) return { kind: "later", via: "brightdata" };
    await new Promise((ok) => setTimeout(ok, 500));
  }
  brightData.inFlight[group] += 1;
  try {
    const r = await fetch("https://api.brightdata.com/request", {
      method: "POST",
      headers: { Authorization: `Bearer ${BRIGHTDATA_API_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ zone: BRIGHTDATA_ZONE, url: asUri(row.url), format: "json" }),
      signal: AbortSignal.timeout(65000),
    });
    // The rate limit puts the link off, no miss — with a word of why, so the day's tally counts it (noteMisses).
    if (r.status === 429) { brightData.limited += 1; brightData.coolUntil = Date.now() + 20000; return { kind: "later", via: "brightdata", note: "Bright Data's rate limit" }; }
    if (!r.ok) return { kind: "none", via: "brightdata", note: `HTTP ${r.status} from the service`, refused: r.status < 500 };
    const j = await r.json() as { status_code?: number; headers?: Record<string, string>; body?: string };
    if (RATE_LIMIT_RE.test(j.headers?.["x-brd-error"] ?? "")) { brightData.limited += 1; brightData.coolUntil = Date.now() + 20000; return { kind: "later", via: "brightdata", note: "Bright Data's rate limit" }; }
    return await unlocked(row, j.status_code ?? null, j.body ?? "", brdSaidIn(j.headers), deadline);
  } catch (e) {
    return { kind: "none", via: "brightdata", note: (e as Error).name === "TimeoutError" ? "no answer in 60 s" : (e as Error).message.slice(0, 80) };
  } finally { brightData.inFlight[group] -= 1; }
}

// ---------------------------------------------------------------- ask now, collect later
// A request that waits for its page is cut by Bright Data at 60 seconds, and
// some stores take longer than that on a bad day. On Friday 2026-11-27 Best
// Buy's pages did not come in the minute at all (7 of 8 requests cut, also one
// page at a time; 187 of its 302 addresses had no answer seven hours into the
// pass) and Home Depot Canada's took ~54 s when they came (103 of 349
// unanswered) — user: "revisa la documentación y hazlo", "tenemos que arreglar
// ese problema de Best Buy". The same unlocker also takes a page to be
// COLLECTED LATER (its asynchronous requests, read in its documentation that
// day and tried on our zone as it is):
//   POST /unblocker/req?zone=…  { url }      → { response_id }, at once
//   GET  /unblocker/get_result?zone=…&response_id=…
//        202 while it works on it; 200 with the page itself as the body and
//        the store's status in the x-brd-status-code header — or, for a page
//        the store does not have, a small JSON { status_code: 404, error:
//        true }; kept 48 hours; collecting costs nothing.
// Tried that day on addresses the pass had missed: Best Buy 8 of 8 pages (five
// within 141 s, the last at 357 s), Home Depot Canada 6 of 6 in 16–141 s, Rona
// 3 of 3 in 32–48 s, and an address that does not exist answered 404.
//   - Any store read through the unlocker: when the request that waits ends
//     without a page, the page is asked for to be collected (`later` "after")
//     instead of counting a miss — also for a read a person asked for, whose
//     tab keeps asking until the page is there.
//   - Best Buy and Home Depot Canada in the passes: asked for straight away
//     (LATER_FIRST), so no request sits a minute in a lane for nothing.
// The id is kept in the row's job_id, with a prefix that tells it from a
// scraper's job; a later call collects the page (a minute after, then every 2
// minutes; 3 hours without one is a miss) and judges it like any other. The
// suggestions' candidates have no row to keep an id in: they only wait.
const LATER_PREFIX = "u:";
const isLaterJob = (id?: string | null): boolean => Boolean(id?.startsWith(LATER_PREFIX));
const LATER_FIRST = new Set(["bestbuy_ca", "homedepot_ca"]);
const LATER_FIRST_LOOK_MS = 60e3; // a page asked for is looked for a minute later,
const LATER_LOOK_MS = 2 * 60e3;   // then every 2 minutes (a call starts about that often while links are due)
const LATER_GIVEUP_HOURS = 3;     // no page after 3 hours: no answer
const LATER_POOL = 120;           // rows a call collects (both sites' rows of an address)
const LATER_LANES = 6;
// The exit the pages were asked through when they were tried (a Canadian visitor for a Canadian store).
const LATER_COUNTRY: Record<string, string> = { bestbuy_ca: "ca", homedepot_ca: "ca" };
type LaterMode = "never" | "after" | "first";
const laterApi = (path: string) => `https://api.brightdata.com/unblocker/${path}${path.includes("?") ? "&" : "?"}zone=${encodeURIComponent(BRIGHTDATA_ZONE)}`;

// Ask for the row's page, to be collected by a later call (null: not taken).
async function askLater(row: DueRow): Promise<Outcome | null> {
  try {
    const r = await fetch(laterApi("req"), {
      method: "POST",
      headers: { Authorization: `Bearer ${BRIGHTDATA_API_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ url: asUri(row.url), ...(LATER_COUNTRY[row.retailer] ? { country: LATER_COUNTRY[row.retailer] } : {}) }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return null;
    const id = ((await r.json().catch(() => null)) as { response_id?: string } | null)?.response_id ?? r.headers.get("x-response-id");
    return id ? { kind: "submitted", via: "brightdata", jobId: `${LATER_PREFIX}${id}` } : null;
  } catch { return null; }
}

// The page asked for earlier: there (judged), still coming, or never came.
async function collectLater(row: DueRow, deadline: number): Promise<Outcome> {
  const hours = (Date.now() - Date.parse(row.job_at ?? "")) / 3600e3;
  const still: Outcome = !Number.isFinite(hours) || hours >= LATER_GIVEUP_HOURS
    ? { kind: "none", via: "brightdata", note: `no page in ${LATER_GIVEUP_HOURS} h` }
    : { kind: "waiting", via: "brightdata" };
  // Nothing else is asked here, whatever comes back: these calls run in the
  // lanes that collect every store's pages, and a request that waits would
  // hold one. A Rona row that still has a page on its way (asked for before
  // the service was the only route) is read from the service at its next turn.
  try {
    const r = await fetch(laterApi(`get_result?response_id=${encodeURIComponent((row.job_id ?? "").slice(LATER_PREFIX.length))}`), {
      headers: { Authorization: `Bearer ${BRIGHTDATA_API_TOKEN}` },
      signal: AbortSignal.timeout(45000),
    });
    if (r.status === 404) return { kind: "none", via: "brightdata", note: "the page asked for was not kept" };
    if (r.status !== 200) { await r.body?.cancel().catch(() => {}); return still; }
    const body = await r.text();
    const said = brdSaid(r.headers.get("x-brd-error"), r.headers.get("x-brd-error-code") ?? r.headers.get("x-brd-err-code"));
    const code = Number(r.headers.get("x-brd-status-code")) || null;
    // What the store or the unlocker refused comes as a small JSON, not a page.
    if (body.length < 2000 && body.trimStart().startsWith("{")) {
      let j: { status_code?: number; message?: string; error?: boolean } | null = null;
      try { j = JSON.parse(body); } catch { /* a short page after all */ }
      if (j?.error) return await unlocked(row, Number(j.status_code) || code, "", said ?? j.message ?? null, deadline);
    }
    return await unlocked(row, code ?? 200, body, said, deadline);
  } catch { return still; }
}

// `later`: what to do when the page does not come in the minute a request may
// last — "never" (the miss stands), "after" (ask for it to be collected), or
// "first" (ask for it straight away, without the wait).
async function viaBrightData(row: DueRow, deadline: number, later: LaterMode = "never"): Promise<Outcome> {
  if (!BRIGHTDATA_API_TOKEN) return { kind: "none", via: "brightdata", note: "not configured" };
  // The month's limit is reached: nothing more is asked of Bright Data, and the link waits for its next read.
  const held = bdHeld(row);
  if (held) return held;
  // Rona is read from its item service (ronaByService): a reading, Bright
  // Data's word to wait (the link is put off, no miss), or a miss, tried again
  // soon the first times (patchFor). Its page is never asked for.
  if (row.retailer === "rona" && ronaServiceFor(row.url)) {
    const why: string[] = [];
    const read = await ronaByService(row, deadline, why);
    if (read) return read;
    return { kind: "none", via: "brightdata", note: `Rona's item service gave no reading${why.length ? ` — ${why.slice(0, 4).join("; ")}` : ""}` };
  }
  if (later === "first") {
    const asked = await askLater(row);
    if (asked) return asked;
  }
  const o = await brightDataNow(row, deadline);
  if (later === "never" || o.kind !== "none" || o.refused) return o;
  return (await askLater(row)) ?? o;
}

// ScraperAPI's Hobby plan (user, 2026-10-29 — it was the free plan's 1,000
// credits): 100,000 credits a month, 20 requests at a time; up to 10 are used
// so the backup leaves room. The balance is read once per call and spent
// conservatively (10 per page).
const SCRAPERAPI_MAX_IN_FLIGHT = 10;
// Per store: the extra request parameters and what a page costs.
const SCRAPERAPI_OPTIONS: Record<string, { params: string; credits: number }> = {
  bbb_us: { params: "&ultra_premium=true", credits: 30 },
};
// The month's credits last until the plan renews and are spent to the end
// (user, 2026-11-02: "que cumplamos el mes justos, no sobrados" — a pass of
// BB&B + Overstock took ~10,000 and eight were left with 69,265 credits).
// Every Eastern day gets an allowance, fixed by its first call: a pass day of
// the ScraperAPI stores (PASS_WEEKDAYS_FOR) an equal share of what is left —
// the credits less SCRAPERAPI_RESERVE, divided by the passes left before the
// renewal, that one included — and any other day SCRAPERAPI_OFF_DAY (new
// links, retries). Once the day's allowance is spent the rest of its links
// keep their verdict and wait for the next pass; each pass shares again what
// is really left, so the month ends near zero.
const SCRAPERAPI_BUDGET_KEY = "scraperapi_budget";
const SCRAPERAPI_RESERVE = 1500;
const SCRAPERAPI_OFF_DAY = 500;
type ScraperBudget = { day: string; start: number; allowance: number; pass: boolean; passesLeft: number | null; renews: string | null };
const scraperApi = { credits: 0, inFlight: { a: 0, b: 0 }, floor: 0, budget: null as ScraperBudget | null };
// The plan takes SCRAPERAPI_MAX_IN_FLIGHT requests at a time, whatever calls send them: with two chains (LANE_B) 7 and 3.
const SCRAPERAPI_LANE_B_SHARE = 3;
const saBusy = (g: Lane) => (twoChains
  ? scraperApi.inFlight[g] >= (g === "b" ? SCRAPERAPI_LANE_B_SHARE : SCRAPERAPI_MAX_IN_FLIGHT - SCRAPERAPI_LANE_B_SHARE)
  : scraperApi.inFlight.a + scraperApi.inFlight.b >= SCRAPERAPI_MAX_IN_FLIGHT);
async function refreshScraperCredits() {
  scraperApi.credits = 0;
  scraperApi.floor = 0;
  if (!SCRAPERAPI_KEY) return;
  let renews: Date | null = null;
  try {
    const r = await fetch(`https://api.scraperapi.com/account?api_key=${SCRAPERAPI_KEY}`, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) return;
    const j = await r.json();
    scraperApi.credits = Number(j.creditsLeft ?? 0);
    renews = j.nextBillingDate ? new Date(j.nextBillingDate) : null;
  } catch { return; /* leave 0: ScraperAPI is skipped this call */ }
  try {
    scraperApi.budget = await scraperBudgetFor(new Date(), renews);
    scraperApi.floor = scraperApi.budget.start - scraperApi.budget.allowance;
  } catch { scraperApi.floor = SCRAPERAPI_RESERVE; /* no budget read: keep the reserve */ }
}
// The ScraperAPI stores' passes from today (when today is one) until the plan renews.
function scraperPassesLeft(now: Date, renews: Date | null): number {
  const until = renews && renews > now ? renews : new Date(now.getTime() + 30 * 86400e3);
  const today = eastern(now).day;
  let n = 0;
  for (let i = 0; i <= 40; i++) {
    const day = shiftDay(today, i);
    if (i > 0 && easternAt(day, PASS_HOUR) >= until) break;
    if (passWeekdays("bbb_us").includes(new Date(`${day}T12:00:00Z`).getUTCDay())) n += 1;
  }
  return Math.max(1, n);
}
// Today's allowance: read, or fixed by the day's first call (from the credits
// left then, so concurrent calls of the day share one floor).
async function scraperBudgetFor(now: Date, renews: Date | null): Promise<ScraperBudget> {
  const today = eastern(now).day;
  const saved = (await rest<Array<{ value: ScraperBudget }>>(`app_settings?select=value&key=eq.${SCRAPERAPI_BUDGET_KEY}`))[0]?.value;
  if (saved?.day === today) return saved;
  const pass = passWeekdays("bbb_us").includes(eastern(now).weekday);
  const free = Math.max(0, scraperApi.credits - SCRAPERAPI_RESERVE);
  const passesLeft = pass ? scraperPassesLeft(now, renews) : null;
  const budget: ScraperBudget = {
    day: today, start: scraperApi.credits, pass, passesLeft, renews: renews?.toISOString() ?? null,
    allowance: pass ? Math.floor(free / passesLeft!) : Math.min(SCRAPERAPI_OFF_DAY, free),
  };
  await rest("app_settings?on_conflict=key", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ key: SCRAPERAPI_BUDGET_KEY, value: budget, updated_at: now.toISOString() }),
  });
  return budget;
}
async function viaScraperApi(row: DueRow, deadline: number): Promise<Outcome> {
  const url = row.url;
  const opt = SCRAPERAPI_OPTIONS[row.retailer] ?? { params: "", credits: 10 };
  if (scraperApi.credits < opt.credits + 15) return { kind: "none", via: "scraperapi", note: SCRAPERAPI_KEY ? "no credits left this month" : "not configured" };
  if (scraperApi.credits - opt.credits < scraperApi.floor) return { kind: "none", via: "scraperapi", note: "ScraperAPI's share for today is used — waits for the next pass" };
  const group = laneOf(row.retailer);
  while (saBusy(group)) {
    // A request must have its whole wait inside the call: one that cannot goes to the next call.
    if (Date.now() + METHOD_MS.scraperapi > deadline) return { kind: "later", via: "scraperapi" };
    await new Promise((ok) => setTimeout(ok, 500));
  }
  scraperApi.inFlight[group] += 1;
  scraperApi.credits -= opt.credits;
  try {
    const r = await fetch(`https://api.scraperapi.com/?api_key=${SCRAPERAPI_KEY}&url=${encodeURIComponent(asUri(url))}${opt.params}`, { signal: AbortSignal.timeout(SCRAPERAPI_WAIT_MS) });
    const body = await r.text();
    if (r.status === 404 || r.status === 410) return { kind: "broken", via: "scraperapi", status: r.status, note: `HTTP ${r.status}`, down: true };
    if (r.status >= 400) return { kind: "none", via: "scraperapi", status: r.status, note: r.status === 500 ? "could not open the page" : `HTTP ${r.status}` };
    return judgePage(r.status, body, row, "scraperapi");
  } catch (e) {
    return { kind: "none", via: "scraperapi", note: (e as Error).name === "TimeoutError" ? `no answer in ${SCRAPERAPI_WAIT_MS / 1000} s` : (e as Error).message.slice(0, 80) };
  } finally { scraperApi.inFlight[group] -= 1; }
}

// Stores read through one of Bright Data's ready-made scrapers (Web Scraper
// API) instead of their pages: a call sends the store's due links as one
// snapshot job (`job_id`) and a later call reads the snapshot (minutes).
//   Menards (Imperva + hCaptcha) — dataset "Menards Products", tested
//     2026-10-20 on links of known answer: B-108G and S-613W live (title,
//     brand, our SKU as `mpn`), B-112N gone ("HTTP 404 — product page not
//     found", error_code dead_page), one pass of ~2 minutes. The Web Unlocker
//     gave up on some live Menards pages (B-108G).
//   Lowe's — dataset "Lowes.com", since 2026-10-20: Lowe's put a captcha in
//     front of the Web Unlocker ("captcha or protection page found" on 70
//     links, with or without a US exit) while its scraper read the same links
//     (B-112C, P-227H, S-306TG: model_number, upc, final_price /
//     initial_price, in_stock). Since 2026-11-25 it is Lowe's BACKUP: the
//     scraper stopped reading Lowe's on 11-20 and the Web Unlocker opens it
//     again (see ROUTES, toScraper).
type ScrapedRecord = Record<string, unknown>;
interface ScraperStore { dataset: string; label: string; read: (rec: ScrapedRecord, siblings: ScrapedRecord[]) => PageRead | null }
const SCRAPERS: Record<string, ScraperStore> = {
  menards: { dataset: "gd_motp6b7s1n9zlq6lwj", label: "Menards", read: (rec, siblings) => (rec.title ? menardsRead(rec, siblings) : null) },
  lowes_us: { dataset: "gd_lnvl79pfftqh18u2o", label: "Lowe's", read: (rec) => lowesRecordRead(rec) },
};
const SCRAPER_RETAILERS = Object.keys(SCRAPERS);
// Which links go to their store's scraper. A store whose route STARTS with
// the scraper is read only there (Menards). One that lists it after the Web
// Unlocker (Lowe's) is read through the unlocker, and the scraper is its
// backup: a link with a scraper job in flight, and one link's turn in three
// once the unlocker has missed it twice in a row (fail_count 2, 5, 8…:
// unlocker, unlocker, scraper) — so a store that turns one of the two away,
// as Lowe's has done to each in turn, is still read by the other, and a
// broken scraper never holds a link for good. `asked` — a person, or a
// caller that names the products, wants these links read now — keeps such a
// store on the unlocker, which answers in seconds where a scraper job takes
// minutes.
const SCRAPER_FIRST = new Set(SCRAPER_RETAILERS.filter((k) => ROUTES[k]?.[0] === "scraper"));
const SCRAPER_TURN = 3;
function toScraper(row: { retailer: string; job_id?: string | null; fail_count?: number | null }, asked = false): boolean {
  if (!SCRAPERS[row.retailer]) return false;
  if (SCRAPER_FIRST.has(row.retailer)) return true;
  // Its page was asked of the unlocker, to be collected: that answer comes first.
  if (isLaterJob(row.job_id)) return false;
  if (asked || !ROUTES[row.retailer]?.includes("scraper")) return false;
  return Boolean(row.job_id) || (row.fail_count ?? 0) % SCRAPER_TURN === SCRAPER_TURN - 1;
}
const SCRAPER_BATCH = 300;      // links per job
const SCRAPER_GIVEUP_HOURS = 3; // a job still running after 3 h: no answer

// The record of the address itself among the ones the scraper returned for
// it: the same page (address without its query), else the same store id
// (Menards ".../p-1642874277884313-c-8509.htm"), else the first one (the
// scraper lists the page's own product first).
const recordPath = (u: unknown) => String(u ?? "").split(/[?#]/)[0].toLowerCase().replace(/\/+$/, "");
const menardsId = (u: unknown) => String(u ?? "").match(/\/p-(\d{6,})(?:-c-|\.htm)/i)?.[1] ?? null;
function ownRecord(recs: ScrapedRecord[], url: string): ScrapedRecord | null {
  if (!recs.length) return null;
  const id = menardsId(url);
  return recs.find((r) => r.url && recordPath(r.url) === recordPath(url))
    ?? (id ? recs.find((r) => String(r.item_id ?? "") === id || menardsId(r.url) === id) : undefined)
    ?? recs[0];
}

async function checkScrapers(leads: DueRow[]): Promise<Array<{ row: DueRow; o: Outcome }>> {
  const byStore = new Map<string, DueRow[]>();
  for (const r of leads) { if (!byStore.has(r.retailer)) byStore.set(r.retailer, []); byStore.get(r.retailer)!.push(r); }
  return (await Promise.all([...byStore].map(([retailer, rows]) => checkScraper(SCRAPERS[retailer], rows)))).flat();
}

async function checkScraper(store: ScraperStore, leads: DueRow[]): Promise<Array<{ row: DueRow; o: Outcome }>> {
  const out: Array<{ row: DueRow; o: Outcome }> = [];
  if (!leads.length) return out;
  if (!BRIGHTDATA_API_TOKEN) return leads.map((row) => ({ row, o: { kind: "none", via: "scraper", note: "not configured" } }));
  const auth = { Authorization: `Bearer ${BRIGHTDATA_API_TOKEN}`, "Content-Type": "application/json" };
  // Jobs in flight: read the ones that are done.
  const byJob = new Map<string, DueRow[]>();
  for (const r of leads) if (r.job_id) { if (!byJob.has(r.job_id)) byJob.set(r.job_id, []); byJob.get(r.job_id)!.push(r); }
  for (const [job, rows] of byJob) {
    try {
      const p = await (await fetch(`https://api.brightdata.com/datasets/v3/progress/${encodeURIComponent(job)}`, { headers: auth, signal: AbortSignal.timeout(20000) })).json();
      if (p.status !== "ready" && p.status !== "failed") {
        const hours = (Date.now() - Date.parse(rows[0].job_at ?? "")) / 3600e3;
        for (const row of rows) out.push({ row, o: hours >= SCRAPER_GIVEUP_HOURS ? { kind: "none", via: "scraper", note: `the ${store.label} scraper gave no answer` } : { kind: "waiting", via: "scraper" } });
        continue;
      }
      const s = await fetch(`https://api.brightdata.com/datasets/v3/snapshot/${encodeURIComponent(job)}?format=json`, { headers: auth, signal: AbortSignal.timeout(60000) });
      const records = s.ok ? await s.json().catch(() => []) : [];
      // The scraper returns, for each address, one record per finish of the
      // product — the page's own and its siblings', all under the same input
      // (K-142N's link also brings K-142S's record). Taking the last one gave
      // the K-142N link K-142S's model and price (2026-10-20).
      const byInput = new Map<string, Array<Record<string, unknown>>>();
      for (const rec of Array.isArray(records) ? records : []) {
        const u = (rec?.input as { url?: string } | undefined)?.url ?? (rec?.url as string | undefined);
        if (!u) continue;
        if (!byInput.has(u)) byInput.set(u, []);
        byInput.get(u)!.push(rec);
      }
      for (const row of rows) {
        const recs = byInput.get(row.url) ?? byInput.get(row.url.replace(/ /g, "%20")) ?? [];
        const rec = ownRecord(recs, row.url);
        const page = rec && !rec.error ? store.read(rec, recs.filter((x) => x !== rec)) : null;
        if (!rec) out.push({ row, o: { kind: "none", via: "scraper", note: `the ${store.label} scraper returned nothing for it` } });
        // A scraper's "page gone" is a sign, not a verdict: on 2026-11-03
        // Menards' answered dead_page for P-203's LIVE page (Model P-203, $82
        // in the user's browser) and the link had left both Stylish pages.
        // Broken only when it repeats (SOFT_RULE: Menards 4 times 6 h apart).
        else if (rec.error_code === "dead_page" || /\b404\b|not found/i.test(String(rec.error ?? ""))) out.push({ row, o: { kind: "soft", via: "scraper", status: 404, note: `${store.label}: the scraper found the product page gone (404)`, down: true } });
        else if (rec.error) out.push({ row, o: { kind: "none", via: "scraper", note: `${store.label} scraper: ${String(rec.error).slice(0, 80)}` } });
        else if (page?.gone) out.push({ row, o: { kind: "broken", via: "scraper", status: 200, note: page.note ?? `${store.label} no longer sells it`, page, down: true } });
        else if (page) out.push({ row, o: { kind: "ok", via: "scraper", status: 200, page } });
        else out.push({ row, o: { kind: "none", via: "scraper", note: `the ${store.label} scraper read no product` } });
      }
    } catch (e) {
      for (const row of rows) out.push({ row, o: { kind: "none", via: "scraper", note: (e as Error).message.slice(0, 80) } });
    }
  }
  // New ones: one job for the batch — none at the month's limit (the links wait for their next read).
  const fresh: DueRow[] = [];
  for (const row of leads.filter((r) => !r.job_id).slice(0, SCRAPER_BATCH)) {
    const held = bdHeld(row);
    if (held) out.push({ row, o: { ...held, via: "scraper" } }); else fresh.push(row);
  }
  if (fresh.length) {
    try {
      const r = await fetch(`https://api.brightdata.com/datasets/v3/trigger?dataset_id=${store.dataset}&include_errors=true&format=json`, {
        method: "POST", headers: auth, body: JSON.stringify(fresh.map((x) => ({ url: x.url }))), signal: AbortSignal.timeout(30000),
      });
      const j = await r.json().catch(() => ({}));
      for (const row of fresh) out.push({ row, o: j.snapshot_id ? { kind: "submitted", via: "scraper", jobId: j.snapshot_id } : { kind: "none", via: "scraper", note: `job not accepted (HTTP ${r.status})` } });
    } catch (e) {
      for (const row of fresh) out.push({ row, o: { kind: "none", via: "scraper", note: (e as Error).message.slice(0, 80) } });
    }
  }
  return out;
}

// ---------------------------------------------------------------- Bright Data's month
// The reads have a monthly limit on Bright Data: 250 USD (user, 2026-12-03:
// "que se lean más seguido, con un límite mensual de 250$" — "solo Bright";
// ScraperAPI's plan is apart, paced by its own credits above). A full read of
// every store cost about 7 USD that week (4,469 pages on 2026-12-02: 6.70 USD,
// at 1.50 USD a thousand pages the unlocker hands over), so a read every
// weekday is about 200 USD a month with the reads of the links that need
// attention: under the limit — and the limit is kept by the check itself.
//   - WHAT IS SPENT is Bright Data's own word: GET /zone/cost of the
//     unlocker's zone (`back_m0` = the month so far, its months and days being
//     UTC's; read again every BD_COST_FRESH_MS), plus the records its
//     ready-made scrapers delivered this month (Menards; Lowe's when it is the
//     backup) at BD_SCRAPER_USD each — their cost is in no answer this key may
//     read, so that part is an estimate (~200 records a pass).
//   - EACH DAY, the first check call from 1 AM decides whether the day's full
//     read fits (bdPlanDay): what is left of the limit, less BD_SAFETY_USD,
//     against what the rest of the month costs — a day with a full read (the
//     median of the last ones as Bright Data billed them, BD_PASS_DAY_USD
//     until there are two) and a day without one. While every weekday fits,
//     every weekday is read. When they do not, weekdays are dropped in this
//     order — Tuesday and Thursday first (the rhythm it had before), then
//     Wednesday, then Friday, then Monday (BD_TIERS) — and the widest set the
//     money still pays for is the rhythm from that day, decided again each
//     morning. On a weekday that is dropped, the links of the stores Bright
//     Data reads wait for the next read (deferPass) and the ones that need
//     attention — Broken, Wrong product, Other finish, Out of stock with
//     stock of ours — are read all the same ("dejando primero los links con
//     problema", as he was told). The stores that cost Bright Data nothing
//     keep their read that day: the ones the PIM opens by itself (Sinks
//     Direct and the dealers), and BB&B and Overstock on their own days.
//   - AT THE LIMIT the automatic reads stop until the month turns (`stop`:
//     spent ≥ limit − BD_SAFETY_USD, the cost being minutes old), and a read a
//     person asks for stops at the limit itself (`stopAsked`). A link held
//     this way is put off to its next read with no miss counted (bdHeld); the
//     pages the PIM opens by itself and ScraperAPI's stores go on.
//   - When Bright Data's cost cannot be read, the last figure stands; one
//     older than a day counts as the limit reached only when it already stood
//     within three days' reads of it — far from the limit, a cost that cannot
//     be read must not stop the reads.
// app_settings.brightdata_budget holds it: the month, what is spent, the day's
// plan with its reason, and the last days' cost. `limit` there is the figure
// in force (BD_MONTH_USD when it holds none); mode "budget" shows it all.
const BD_BUDGET_KEY = "brightdata_budget";
const BD_MONTH_USD = 250;
const BD_SAFETY_USD = 5;
const BD_COST_FRESH_MS = 15 * 60e3;
const BD_SCRAPERS_FRESH_MS = 60 * 60e3; // the scrapers' records: once an hour is enough
const BD_BLIND_MS = 24 * 3600e3;
const BD_PASS_DAY_USD = 9;   // a day with a full read, until the last ones say
const BD_OFF_DAY_USD = 1.5;  // a day without one (the links that need attention)
const BD_SCRAPER_USD = 0.0015; // a record of a ready-made scraper (Bright Data's list price, 1.50 USD a thousand)
// The weekdays read, from every weekday down to none: the first set the money pays for.
const BD_TIERS: number[][] = [[1, 2, 3, 4, 5], [1, 3, 5], [1, 5], [1], []];
const BD_LIMIT_NOTE = "the month's Bright Data limit is reached";
interface BdDay { usd: number | null; pass: boolean }
interface BdBudget {
  month: string; limit: number;
  spent: number; unlocker: number; scrapers: number; scraperRecords: number;
  at: string | null; scrapersAt: string | null; error: string | null;
  stop: boolean; stopAsked: boolean;
  // The day's plan (an Eastern day), fixed by its first check call from 1 AM.
  day: string | null; pass: boolean | null; weekdays: number[] | null; why: string | null;
  passUsd: number | null; offUsd: number | null;
  attention: { pages: number; rows: number } | null; deferred: number | null;
  days: Record<string, BdDay>;
  // The last copy of the day's read that was kept ("<day>@<hour>", see passReport).
  reported: string | null;
}
// The budget as the call's start read it (null: not read in this instance yet — nothing is held).
let bdBudget: BdBudget | null = null;
const round2 = (v: number) => Math.round(v * 100) / 100;
const utcMonth = (t: Date) => t.toISOString().slice(0, 7);
const weekdayOf = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();
const medianOf = (v: number[]): number | null => {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null;
};
const emptyBudget = (month: string, limit = BD_MONTH_USD): BdBudget => ({
  month, limit, spent: 0, unlocker: 0, scrapers: 0, scraperRecords: 0, at: null, scrapersAt: null, error: null,
  stop: false, stopAsked: false, day: null, pass: null, weekdays: null, why: null, passUsd: null, offUsd: null,
  attention: null, deferred: null, days: {}, reported: null,
});
/** A link Bright Data may not be asked for now (the month's limit): put off to its next read, no miss. */
function bdHeld(row: { retailer: string; asked?: boolean }): Outcome | null {
  if (!bdBudget || !(row.asked ? bdBudget.stopAsked : bdBudget.stop)) return null;
  return { kind: "later", via: "brightdata", note: BD_LIMIT_NOTE, until: nextPassAt(new Date(), row.retailer) };
}

async function bdGet(path: string): Promise<unknown> {
  const r = await fetch(`https://api.brightdata.com${path}`, { headers: { Authorization: `Bearer ${BRIGHTDATA_API_TOKEN}` }, signal: AbortSignal.timeout(12000) });
  if (!r.ok) { await r.body?.cancel().catch(() => {}); throw new Error(`Bright Data ${path.split("?")[0]}: HTTP ${r.status}`); }
  return await r.json();
}
// The zone's cost: { "<account>": { back_m0: { cost }, back_d0: …, custom: { cost } } }.
// Without dates: the month so far (back_m0) and the last days; with `from` =
// `to` = a day: that day (custom) — read 2026-12-03 against its panel.
async function zoneCosts(query = ""): Promise<Record<string, { cost?: number } | undefined>> {
  const j = await bdGet(`/zone/cost?zone=${encodeURIComponent(BRIGHTDATA_ZONE)}${query}`);
  const account = j && typeof j === "object" ? Object.values(j as Record<string, unknown>)[0] : null;
  if (!account || typeof account !== "object") throw new Error("Bright Data's cost answer names no account");
  return account as Record<string, { cost?: number } | undefined>;
}
// The records the ready-made scrapers delivered this month (their jobs' own count).
async function scraperRecords(month: string): Promise<number> {
  let n = 0;
  for (const s of Object.values(SCRAPERS)) {
    for (let skip = 0; skip < 10000; skip += 1000) {
      const list = await bdGet(`/datasets/v3/snapshots?dataset_id=${s.dataset}&status=ready&from_date=${month}-01&limit=1000&skip=${skip}`);
      const jobs = Array.isArray(list) ? list as Array<{ created?: string; dataset_size?: number }> : [];
      for (const job of jobs) if (String(job?.created ?? "").startsWith(month)) n += Number(job?.dataset_size) || 0;
      if (jobs.length < 1000) break;
    }
  }
  return n;
}
async function saveBudget(b: BdBudget) {
  await rest("app_settings?on_conflict=key", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ key: BD_BUDGET_KEY, value: b, updated_at: new Date().toISOString() }),
  });
}
async function logBudget(summary: string, metadata: Record<string, unknown>) {
  try {
    await rest("audit_log", { method: "POST", body: JSON.stringify({ actor_id: null, actor_email: null, actor_name: "PIM (Where to Buy check)", action: "sync", entity_type: "channel", entity_id: "where_to_buy", target: "pim", summary, metadata }) });
  } catch (e) { console.warn("[where-to-buy] audit log failed:", (e as Error).message); }
}

/**
 * The month's budget: read, its cost read again when the figure is old
 * (`fresh`: now), the limit applied — and, for a call of the chains (`plan`),
 * the day's plan when this is its first call from 1 AM. It never throws: with
 * nothing readable the last budget of this instance stands, else nothing is held.
 */
async function bdBudgetNow(opts: { plan?: boolean; fresh?: boolean } = {}): Promise<BdBudget> {
  const now = new Date();
  const month = utcMonth(now);
  let b: BdBudget;
  try {
    const saved = (await rest<Array<{ value: Partial<BdBudget> | null }>>(`app_settings?select=value&key=eq.${BD_BUDGET_KEY}`))[0]?.value;
    b = saved && typeof saved === "object" ? { ...emptyBudget(month), ...saved, days: { ...(saved.days ?? {}) } } : emptyBudget(month);
    if (!(Number(b.limit) > 0)) b.limit = BD_MONTH_USD;
  } catch (e) {
    console.warn(`[where-to-buy] Bright Data's budget was not read: ${(e as Error).message}`);
    return (bdBudget ??= emptyBudget(month));
  }
  let changed = false;
  // A new month (Bright Data's, UTC): nothing spent yet; the next read of the cost says.
  if (b.month !== month) { b = { ...emptyBudget(month, b.limit), day: b.day, pass: b.pass, weekdays: b.weekdays, why: b.why, passUsd: b.passUsd, offUsd: b.offUsd, days: b.days, reported: b.reported }; changed = true; }
  const old = (at: string | null, ms: number) => !at || now.getTime() - Date.parse(at) > ms;
  if (BRIGHTDATA_API_TOKEN && (opts.fresh || old(b.at, BD_COST_FRESH_MS))) {
    try {
      const unlocker = Number((await zoneCosts()).back_m0?.cost);
      if (!Number.isFinite(unlocker) || unlocker < 0) throw new Error("Bright Data's cost answer has no figure for the month");
      let { scraperRecords: records, scrapersAt } = b;
      if (opts.fresh || old(scrapersAt, BD_SCRAPERS_FRESH_MS)) {
        try { records = await scraperRecords(month); scrapersAt = now.toISOString(); } catch (e) { console.warn(`[where-to-buy] the scrapers' records were not read: ${(e as Error).message}`); }
      }
      const scrapers = round2(records * BD_SCRAPER_USD);
      b = { ...b, unlocker: round2(unlocker), scrapers, scraperRecords: records, scrapersAt, spent: round2(unlocker + scrapers), at: now.toISOString(), error: null };
    } catch (e) {
      b = { ...b, error: `${(e as Error).message.slice(0, 140)} — ${now.toISOString()}` };
      console.warn(`[where-to-buy] Bright Data's cost was not read: ${(e as Error).message}`);
    }
    changed = true;
  }
  // The limit: by what is spent — or, with the cost unread for a day, by how near it already stood.
  const blind = Boolean(b.at) && old(b.at, BD_BLIND_MS);
  const near = b.spent >= b.limit - BD_SAFETY_USD - 3 * (b.passUsd ?? BD_PASS_DAY_USD);
  const stop = b.spent >= b.limit - BD_SAFETY_USD || (blind && near);
  const stopAsked = b.spent >= b.limit;
  if (stop !== b.stop || stopAsked !== b.stopAsked) {
    if (stop && !b.stop) {
      await logBudget(`Where to Buy: the month's page-reading limit is reached (${b.spent} of ${b.limit} USD on Bright Data). The automatic reads through it stop until the 1st.`, { month, spent: b.spent, limit: b.limit, unlocker: b.unlocker, scrapers: b.scrapers, blind });
    }
    b = { ...b, stop, stopAsked };
    changed = true;
  }
  if (opts.plan) {
    const planned = await bdPlanDay(now, b).catch((e) => { console.warn(`[where-to-buy] the day's plan failed: ${(e as Error).message}`); return null; });
    if (planned) { b = planned; changed = true; }
  }
  if (changed) await saveBudget(b).catch((e) => console.warn(`[where-to-buy] Bright Data's budget was not saved: ${(e as Error).message}`));
  bdBudget = b;
  return b;
}

/** What a day with a full read and a day without one cost lately (Bright Data's own daily figures), else the first guesses. */
function bdDayCosts(days: Record<string, BdDay>): { passUsd: number; offUsd: number } {
  const known = Object.entries(days).filter(([, d]) => typeof d.usd === "number").sort(([a], [z]) => a.localeCompare(z));
  const of = (pass: boolean) => known.filter(([, d]) => d.pass === pass).map(([, d]) => d.usd as number).slice(-5);
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const [passes, offs] = [of(true), of(false)];
  return {
    passUsd: passes.length >= 2 ? round2(clamp(medianOf(passes)!, 5, 20)) : BD_PASS_DAY_USD,
    offUsd: offs.length >= 2 ? round2(clamp(medianOf(offs)!, 0.5, 6)) : BD_OFF_DAY_USD,
  };
}
/** The weekdays the money left pays a full read for, from `today` to the end of its month, and what each choice would take. */
function bdWeekdaysFor(today: string, left: number, passUsd: number, offUsd: number): { weekdays: number[]; days: number; everyWeekday: number } {
  const rest: string[] = [];
  for (let d = today; d.slice(0, 7) === today.slice(0, 7); d = shiftDay(d, 1)) rest.push(d);
  const costOf = (weekdays: number[]) => rest.reduce((a, d) => a + (weekdays.includes(weekdayOf(d)) ? passUsd : offUsd), 0);
  return { weekdays: BD_TIERS.find((t) => costOf(t) <= left) ?? [], days: rest.length, everyWeekday: round2(costOf(BD_TIERS[0])) };
}

/**
 * The day's plan, once a day from 1 AM Eastern (null: already made, or too
 * early): whether today's full read fits the month, and — on a weekday it does
 * not — its links put off and the ones that need attention made due.
 */
async function bdPlanDay(now: Date, b: BdBudget): Promise<BdBudget | null> {
  const e = eastern(now);
  if (e.hour < PASS_HOUR || b.day === e.day) return null;
  const days = { ...b.days };
  // Yesterday's cost, as Bright Data billed it (its days are UTC's: a read that begins at 1 AM Eastern falls whole in one).
  const yesterday = shiftDay(e.day, -1);
  if (days[yesterday] && days[yesterday].usd === null && BRIGHTDATA_API_TOKEN) {
    try {
      const cost = Number((await zoneCosts(`&from=${yesterday}&to=${yesterday}`)).custom?.cost);
      if (Number.isFinite(cost) && cost >= 0) days[yesterday] = { ...days[yesterday], usd: round2(cost) };
    } catch { /* stays unknown: that day is left out of the medians */ }
  }
  const { passUsd, offUsd } = bdDayCosts(days);
  const left = round2(b.limit - BD_SAFETY_USD - b.spent);
  const fit = bdWeekdaysFor(e.day, left, passUsd, offUsd);
  const weekday = PASS_WEEKDAYS.includes(e.weekday);
  const pass = weekday && !b.stop && fit.weekdays.includes(e.weekday);
  const why = b.stop ? `the month's limit is reached: ${b.spent} of ${b.limit} USD spent`
    : fit.weekdays.length === BD_TIERS[0].length ? null
    : `${left} USD are left for ${fit.days} day${fit.days === 1 ? "" : "s"} and a full read every weekday would take ${fit.everyWeekday}`;
  days[e.day] = { usd: null, pass };
  const planned: BdBudget = {
    ...b, day: e.day, pass, weekdays: fit.weekdays, why, passUsd, offUsd, attention: null, deferred: null,
    days: Object.fromEntries(Object.entries(days).sort(([a], [z]) => a.localeCompare(z)).slice(-14)),
  };
  // A weekday whose full read is dropped: its links wait for the next one, and
  // the ones that need attention are read (not at the limit: nothing is then).
  if (weekday && !pass) {
    planned.deferred = await deferPass(now);
    if (!b.stop) {
      const read = await attentionReread(DAILY_PLAN, { passSkipped: true, silent: true }).catch((err) => { console.warn(`[where-to-buy] the links that need attention were not made due: ${(err as Error).message}`); return null; });
      planned.attention = read ? { pages: read.pages, rows: read.rows } : null;
    }
    await logBudget(
      `Where to Buy: no full read through Bright Data today — ${why}. ${b.stop ? "Nothing is read through it until the 1st." : `Of its stores, the links that need attention are read (${planned.attention?.pages ?? 0} pages) and the others wait for the next read.`} The stores the PIM opens by itself are read as usual.`,
      { day: e.day, spent: b.spent, limit: b.limit, left, passUsd, offUsd, weekdays: fit.weekdays, deferred: planned.deferred, attention: planned.attention },
    );
  }
  console.log(`[where-to-buy] ${e.day}: ${pass ? "full read" : weekday ? "no full read" : "weekend"} — ${b.spent} of ${b.limit} USD spent${why ? ` (${why})` : ""}`);
  return planned;
}

// A weekday without its full read: every link of the stores Bright Data reads
// (BD_PASS_RETAILERS) that is due with an answer of its own — not one never
// verified yet, nor one in the middle of its retries or with a page on its
// way — waits for the next read. The stores that cost Bright Data nothing are
// not touched: the ones the PIM opens by itself are read that day like any
// other, and BB&B and Overstock keep their own days on ScraperAPI's credits.
async function deferPass(now: Date): Promise<number> {
  const due = `url=not.is.null&verdict=in.(ok,broken)&fail_count=eq.0&job_id=is.null&next_check_at=lte.${now.toISOString()}&retailer=${inList(BD_PASS_RETAILERS)}`;
  const rows = await countRows(due);
  if (rows) await rest(`where_to_buy_links?${due}`, { method: "PATCH", body: JSON.stringify({ next_check_at: nextPassAt(now) }) });
  return rows;
}

// ---------------------------------------------------------------- the day's read, store by store
// How whole a day's read is (user, 2026-12-03: "haz que las lecturas se hagan
// perfectas … y completas, asegurándonos de leer todos los MKs"). Until that
// day nothing said it: a store left half read showed only as rows whose miss
// counter had grown, found by whoever went looking. passReport counts, for
// each store, its addresses and how many have their answer since the day's
// read began (1 AM Eastern) — a verdict written, a sign counted or a page
// read —, how many still have a page on its way, how many have only misses,
// and what was said most often for those (where_to_buy_misses). One statement
// in the database does the counting (where_to_buy_read_status). A store is
// `short` when PASS_SHORT_SHARE of its addresses, and at least PASS_SHORT_MIN,
// have no answer.
//   - Mode "pass-report" gives the count as it stands, to whoever may call.
//   - The first chain keeps the day's own copy twice, at PASS_REPORT_HOURS —
//     the morning's state before the team's day, and the day's once the
//     retries are over — in app_settings.where_to_buy_pass_report (ten days),
//     and writes the Activity Log when a store is short: that is where a read
//     that was not whole is found without looking for it. No screen shows it.
const PASS_REPORT_KEY = "where_to_buy_pass_report";
const PASS_REPORT_HOURS = [8, 18]; // Eastern
const PASS_SHORT_SHARE = 0.03;
const PASS_SHORT_MIN = 5;
interface PassStore { addresses: number; read: number; unread: number; onTheirWay: number; missed: number; neverVerified: number; expected: boolean; said?: string }
interface PassReport {
  day: string; at: string; since: string; fullRead: boolean | null;
  addresses: number; read: number; unread: number; whole: boolean; short: string[];
  spent: number | null; limit: number | null;
  stores: Record<string, PassStore>;
}
const storeLabel = (key: string): string =>
  (wtbRetailer(key) as { label?: string } | null)?.label ?? (PAGE_STORES as Array<{ key: string; label?: string }>).find((s) => s.key === key)?.label ?? key;
async function passReport(now = new Date()): Promise<PassReport> {
  const e = eastern(now);
  const since = easternAt(e.day, PASS_HOUR);
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/where_to_buy_read_status`, {
    method: "POST",
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ p_since: since.toISOString() }),
  });
  if (!r.ok) throw new Error(`the day's read could not be counted (${r.status}): ${(await r.text()).slice(0, 160)}`);
  const rows = await r.json() as Array<{ retailer: string; addresses: number; answered: number; waiting: number; missed: number; never_verified: number }>;
  const misses = ((await rest<Array<{ value: Record<string, Record<string, Record<string, number>>> | null }>>(`app_settings?select=value&key=eq.${MISSES_KEY}`).catch(() => []))[0]?.value ?? {})[e.day] ?? {};
  // Today's plan, when the day has one: on a weekday whose full read the month's limit dropped, the stores
  // Bright Data reads are not expected whole (their links wait: deferPass); the others are, as on any day.
  const fullRead = bdBudget?.day === e.day ? bdBudget.pass : null;
  const stores: Record<string, PassStore> = {};
  const short: string[] = [];
  let addresses = 0, read = 0;
  for (const row of [...rows].sort((a, z) => a.retailer.localeCompare(z.retailer))) {
    const expected = passWeekdays(row.retailer).includes(e.weekday) && !(fullRead === false && BD_PASS_RETAILERS.includes(row.retailer));
    const unread = Number(row.addresses) - Number(row.answered);
    const said = Object.entries(misses[row.retailer] ?? {}).sort((a, z) => z[1] - a[1])[0]?.[0];
    stores[row.retailer] = {
      addresses: Number(row.addresses), read: Number(row.answered), unread, onTheirWay: Number(row.waiting), missed: Number(row.missed),
      neverVerified: Number(row.never_verified), expected, ...(unread > 0 && said ? { said } : {}),
    };
    if (!expected) continue;
    addresses += Number(row.addresses);
    read += Number(row.answered);
    if (unread >= Math.max(PASS_SHORT_MIN, Math.ceil(Number(row.addresses) * PASS_SHORT_SHARE))) short.push(row.retailer);
  }
  return {
    day: e.day, at: now.toISOString(), since: since.toISOString(), fullRead,
    addresses, read, unread: addresses - read, whole: addresses === read, short,
    spent: bdBudget?.spent ?? null, limit: bdBudget?.limit ?? null, stores,
  };
}
// The day's own copy, kept at PASS_REPORT_HOURS by the first chain (null: nothing to keep now).
async function keepPassReport(budget: BdBudget): Promise<PassReport | null> {
  const e = eastern(new Date());
  const hour = [...PASS_REPORT_HOURS].reverse().find((h) => e.hour >= h);
  if (hour === undefined || !PASS_WEEKDAYS.includes(e.weekday) || budget.reported === `${e.day}@${hour}`) return null;
  const label = hour === PASS_REPORT_HOURS[0] ? "morning" : "day";
  const saved = (await rest<Array<{ value: Record<string, Record<string, PassReport>> | null }>>(`app_settings?select=value&key=eq.${PASS_REPORT_KEY}`))[0]?.value ?? {};
  const post = (key: string, value: unknown) => rest("app_settings?on_conflict=key", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ key, value, updated_at: new Date().toISOString() }),
  });
  // The budget's own row says which copy was kept, so the other calls of the day need not look
  // (read again first: a call may have saved a newer cost meanwhile).
  const mark = async () => {
    const current = (await rest<Array<{ value: BdBudget | null }>>(`app_settings?select=value&key=eq.${BD_BUDGET_KEY}`))[0]?.value ?? budget;
    await post(BD_BUDGET_KEY, { ...current, reported: `${e.day}@${hour}` });
    if (bdBudget) bdBudget = { ...bdBudget, reported: `${e.day}@${hour}` };
  };
  // Already kept, and only its mark was lost (the second chain saved its own copy of the budget in between).
  if (saved[e.day]?.[label]) { await mark(); return null; }
  const report = await passReport();
  const days = { ...saved, [report.day]: { ...(saved[report.day] ?? {}), [label]: report } };
  await post(PASS_REPORT_KEY, Object.fromEntries(Object.entries(days).sort(([a], [z]) => a.localeCompare(z)).slice(-10)));
  await mark();
  if (report.short.length) {
    const lines = report.short.map((k) => { const s = report.stores[k]; return `${storeLabel(k)} ${s.read} of ${s.addresses}${s.said ? ` (${s.said})` : ""}`; });
    await logBudget(
      `Where to Buy: ${label === "morning" ? "this morning's read is not whole yet" : "today's read ended without every link"} — ${lines.join("; ")}. ${label === "morning" ? "The links without an answer are tried again through the day." : "They are read again at the next read."}`,
      { day: report.day, label, addresses: report.addresses, read: report.read, short: Object.fromEntries(report.short.map((k) => [k, report.stores[k]])) },
    );
  }
  console.log(`[where-to-buy] ${report.day} ${label}: ${report.read} of ${report.addresses} addresses read${report.short.length ? ` — short: ${report.short.join(", ")}` : ""}`);
  return report;
}

// The server's own probe reads these stores' pages without their price
// (Amazon: no buy box for a US address — 2026-10-20): its reading keeps the
// model check but leaves the last price as it was.
const PRICE_BLIND = new Set(["amazon_ca", "amazon_us"]);

// One link: its route's methods in order until one answers. The server's own
// probe keeps its finer rules (redirects to home / login pages). An
// unlocker's "page without the product" is kept for last: the next method may
// still open the product (a store can answer one service a page of its own).
// Vatero's Shopify store converts its prices to the visitor's currency: from
// the server (a US address) it answered USD 90 for a CAD 115 sink, so 161 of
// its 167 readings were in USD and Price Alignment left them out (2026-10-21).
// Asking for Canada (?country=CA) gives the Canadian page. Only the request
// changes: the link kept and published stays as it is.
const ASK_PARAMS: Record<string, Record<string, string>> = { vatero: { country: "CA" } };
function requestUrl(retailer: string, url: string): string {
  const params = ASK_PARAMS[retailer];
  if (!params) return url;
  try {
    const u = new URL(url);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    return u.href;
  } catch { return url; }
}

// A link that got no answer on its last try starts the next one with the
// route's next method, in turn. A call has room for about one unlocker try
// (BATCH_MS against METHOD_MS), so after Bright Data's 30–60 s failure the
// backup was almost never reached and the link went back to Bright Data on
// every retry (2026-10-29: S-408T on Best Buy, S-718WNK on Home Depot CA,
// with ScraperAPI's credits unused).
function triesInOrder(route: Method[], fails: number): Method[] {
  const k = route.length > 1 && fails > 0 ? fails % route.length : 0;
  return k ? [...route.slice(k), ...route.slice(0, k)] : route;
}
// Where Bright Data opens the store, ScraperAPI waits until a link has missed
// twice: as the first backup it took ~5,800 credits a pass (Home Depot,
// Best Buy, Wayfair — 2026-10-30), a third of what a whole pass used. The
// stores only ScraperAPI opens keep it from the first try.
const SCRAPERAPI_FIRST = new Set(["bbb_us", "overstock_us", "ebay"]);
const SCRAPERAPI_AFTER_FAILS = 2;

// `later`: see viaBrightData — a page that does not come in time may be asked
// for, to be collected by a later call (only a link with a row to keep it in).
async function checkRow(row: DueRow, deadline: number, later: LaterMode = "never"): Promise<Outcome> {
  row = { ...row, url: requestUrl(row.retailer, row.url) };
  const misses: string[] = [];
  let last: Outcome = { kind: "none", note: "not tried" };
  let provisional: Outcome | null = null;
  let held: Outcome | null = null; // Bright Data was not asked (the month's limit) and the route went on
  for (const m of triesInOrder(routeFor(row.retailer, row.host ?? ""), row.fail_count ?? 0)) {
    // A store's scraper is no step of a link's own turn: it takes its links
    // as one batch (toScraper, checkScrapers).
    if (m === "scraper") continue;
    if (m === "scraperapi" && !SCRAPERAPI_FIRST.has(row.retailer) && (row.fail_count ?? 0) < SCRAPERAPI_AFTER_FAILS) continue;
    if (Date.now() + METHOD_MS[m] > deadline) {
      // The server's own probe got no page and the call has no time left for
      // a request that waits: the page is asked of the unlocker, to be
      // collected, instead of counting a miss. Walmart's links go one at a
      // time in a single lane, ~8 s each through the unlocker, so of 20 in a
      // call the first five or six were read and the others missed — 20 of
      // Walmart USA's 59 in the first 10 AM read (2026-11-27), each then
      // waiting hours, or for its next pass.
      if (m === "brightdata" && later !== "never" && (misses.length || provisional) && BRIGHTDATA_API_TOKEN && !bdHeld(row)) {
        const asked = await askLater(row);
        if (asked) return asked;
      }
      return provisional ?? (misses.length ? { kind: "none", note: misses.join(" · ") } : { kind: "later" });
    }
    let o: Outcome;
    if (m === "direct") {
      const p = await probe(row.url);
      o = { kind: p.verdict === "pending" ? "none" : p.verdict, via: "direct", status: p.http_status, finalUrl: p.final_url, note: p.note, title: p.title, down: p.down };
      // An open page counts only when it shows the product (user, 2026-10-19):
      // Walmart and Amazon sometimes answer a bot check that looks like a
      // normal page ("Robot or human?", "Verify Your Identity", Amazon's
      // captcha titled "Amazon.ca") — then the next service of the route tries.
      // Only there: a small store's page may not name the brand ("BAMBOO
      // CUTTING BOARD – Cabinet Depot") and is not a bot page.
      if (o.kind === "ok" && p.body !== undefined && BOT_PRONE.has(row.retailer) && !showsProduct(p.title ?? "", p.body, row.sku)) {
        o = { kind: "none", via: "direct", status: p.http_status, note: `the page does not show the product ("${(p.title ?? "").slice(0, 50)}")` };
      }
      if (o.kind === "ok" && p.body !== undefined) {
        o.page = readProductPage(p.body, row.retailer, row.url);
        if (PRICE_BLIND.has(row.retailer)) o.priceBlind = true;
      }
    } else if (m === "brightdata") {
      o = await viaBrightData(row, deadline, later);
      // At the month's limit Bright Data is not asked: a store ScraperAPI
      // opens on its own credits (BB&B) goes on there; any other waits.
      if (o.kind === "later" && o.note === BD_LIMIT_NOTE && SCRAPERAPI_FIRST.has(row.retailer) && routeFor(row.retailer, row.host ?? "").includes("scraperapi")) { held ??= o; continue; }
    } else o = await viaScraperApi(row, deadline);
    if (o.kind === "soft") { provisional ??= o; misses.push(`${METHOD_LABEL[m]}: ${o.note ?? "no product"}`); continue; }
    if (o.kind !== "none") return o;
    misses.push(`${METHOD_LABEL[m]}: ${o.note ?? "no answer"}`);
    last = o;
  }
  return provisional ?? (held && !misses.length ? held : { ...last, note: misses.join(" · ") });
}

// ---------------------------------------------------------------- check
// `asked`, `known`, `record` are set by the call, not read from the table: a
// person (or a caller that names the products) wants the link read now; every
// row of the address is an OK link whose page showed the product (a confirmed
// match); and this turn asks for the product's record too (Rona, ronaByService).
interface DueRow { id: string; sku: string; url: string; host: string | null; retailer: string; verdict: string; note: string | null; fail_count: number; signal_count: number; signal_at: string | null; job_id: string | null; job_at: string | null; sku_check?: string | null; in_stock?: boolean | null; site?: string; asked?: boolean; known?: boolean; record?: boolean }
const DUE_COLUMNS = "id,site,sku,url,host,retailer,verdict,note,fail_count,signal_count,signal_at,job_id,job_at,sku_check,in_stock";
// The title of the page names the SKU: it is that product's page.
const titleNamesSku = (o: Outcome, sku: string) => Boolean(o.title) && skuPattern(sku).test(o.title ?? "");

const at = (ms: number) => new Date(Date.now() + ms).toISOString();

// How many soft signs make a link Broken, and how far apart. Menards needs
// 4 tries 6 h apart: its unlocker also gives up on some LIVE pages (B-108G
// opened in the user's browser on 2026-10-20 after a "gave up"), while a dead
// one fails every time. A sign counts only that far from the previous one
// (`signal_at`: a check run again sooner — a product's links rechecked from
// the PIM — changes nothing), and the count starts over after a week.
const SOFT_RULE: Record<string, { strikes: number; everyHours: number }> = {
  menards: { strikes: 4, everyHours: 6 },
  default: { strikes: 2, everyHours: SIGN_HOURS },
};
const SIGN_FORGOTTEN_MS = 7 * 86400e3;

// One answer, judged for one row: the same page can be the right product for
// one SKU and another product for the next (a listing several SKUs link).
//   - the store says it no longer sells the product (Lowe's "no longer sold")
//     → Broken at once;
//   - a page on ANOTHER PIM product (another family: KB Authority's links of
//     2026-10-20 opened B-122G for B-108G, a faucet combo for a drain) → a soft
//     sign: twice, two days apart, and the link is Broken ("Opens another
//     product") — a store can show a sibling for a while. Another option of
//     the same family stays OK, flagged "variant" for the link to be fixed;
//   - an open page whose store reader finds no product on it (a brand,
//     category or search page the link was sent to: Wayfair's STYLISH brand
//     page for A-908, KB Authority's sink category for S-306TG) → the same
//     soft sign. `unreadable` lists the stores where most pages of this call
//     read as nothing — a store that changed its pages — where it is not
//     counted.
type Judged = Outcome & { check?: { check: string; model: string | null } | null };
function judgedFor(row: DueRow, o: Outcome, catalog: ReturnType<typeof pimCatalog>, unreadable: Set<string>, bestBuy: BestBuySoldOut, beyondAliases: Map<string, Set<string>>): Judged {
  if (o.kind === "broken" && row.retailer === "bestbuy_ca") {
    const off = bestBuy.get(row.sku);
    if (off && new RegExp(`(^|\\D)${off.productId}(\\D|$)`).test(row.url)) {
      return { ...o, kind: "ok", page: undefined, soldOut: `Best Buy takes the page down while our offer has no stock (${off.why})` };
    }
  }
  if (o.kind !== "ok" || o.page === undefined) return o;
  // A price and a stock alone (Rona between two reads of its record): the row keeps the model check it has.
  if (o.priceOnly) return o;
  if (o.page === null) {
    // Not when the page's own title names the SKU (a product page the reader
    // did not understand), nor on a page the server's probe reads in part.
    return SURE_READERS.has(row.retailer) && !unreadable.has(row.retailer) && !o.priceBlind && !titleNamesSku(o, row.sku)
      ? { ...o, kind: "soft", note: "Opens a page without the product (a brand, category or search page)" }
      : o;
  }
  if (o.page.gone) return { ...o, kind: "broken", note: o.page.note ?? "The store no longer sells it", down: true };
  let check = skuCheck(o.page, row.sku, catalog);
  // Overstock writes one model number per listing, so a page on another color
  // names none or the listing's own (B-102C's reads B-102N); its full SKU is
  // that option's, and the PIM keeps it as the BB&B / Overstock alias (10 of
  // 10 pages agreed, 2026-11-09). The alias settles it, whatever the model.
  if (check && check.check !== "match" && o.page.subSku && beyondAliases.get(row.sku)?.has(o.page.subSku)) check = { check: "match", model: row.sku };
  // Amazon cannot sell the item the link asks for right now, and shows another
  // option of the same listing in its place (the reader's `movedFrom`: the
  // page's own data names both). The link is right and the product is not
  // available there: sold out, not "Opens another product" — K-131GR's
  // Amazon.ca link stood Broken with its page back in stock (user,
  // 2026-11-24). Not when the page on show IS the link's product (an older
  // item of it that Amazon sends to the current one).
  if (o.page.movedFrom && check?.check !== "match") {
    return { ...o, soldOut: `Amazon shows another option of this listing${check?.model ? ` (${check.model})` : ""} while it cannot sell this one` };
  }
  if (check?.check === "other") return { ...o, kind: "soft", check, note: `Opens another product: ${check.model}` };
  return { ...o, check };
}

// Our Best Buy offers, from the latest Best Buy snapshot (health-refresh,
// twice a day).
interface BestBuyOffer { sku?: string; bb_product_id?: string | null; active?: boolean; quantity?: number | null }
async function bestBuyOffers(): Promise<BestBuyOffer[]> {
  const snap = await rest<Array<{ results: BestBuyOffer[] | null }>>("channel_health?select=results&channel=eq.bestbuy&order=run_at.desc&limit=1");
  return snap[0]?.results ?? [];
}

// Best Buy takes a product's page down (404) while our offer has no stock —
// inactive, or 0 units (B-102N, S-406T… on 2026-10-26): such a dead page at
// the offer's own product id is sold out, not a broken link (judgedFor). An
// address with another id (an old listing) stays Broken. SKU → offer.
type BestBuySoldOut = Map<string, { productId: string; why: string }>;
async function bestBuySoldOut(): Promise<BestBuySoldOut> {
  const out: BestBuySoldOut = new Map();
  for (const o of await bestBuyOffers()) {
    if (!o?.sku || !/^\d+$/.test(String(o.bb_product_id ?? ""))) continue;
    const why = [o.active === false ? "offer inactive" : null, Number(o.quantity ?? NaN) === 0 ? "0 units" : null].filter(Boolean).join(" · ");
    if (why) out.set(o.sku, { productId: String(o.bb_product_id), why });
  }
  return out;
}

// A page that is gone while we have no stock of the product in the store's
// country is "Out of stock", not Broken (user, 2026-11-26: "esos productos que
// vengan de Odoo con 0, en vez de broken, se coloquen como Out of Stock" — 146
// of the panel's 222 Broken links that day were such pages; Lowe's 17 "no
// longer sold" all of them). A store takes a product's page down while there
// is nothing to sell, so there is nothing to fix: the link stays OK with
// `in_stock` false, off the websites like any sold-out link, and is read again
// on every pass. Three limits, his:
//   - only a page that is DOWN (404 / 410, the store's "not found" page, "no
//     longer sold", a scraper's dead page once its signs are in — the outcome's
//     `down`): a link that opens another product or a page without the product
//     is a wrong link whatever our stock and stays Broken, and so does one sent
//     to another site, a login page or the store's home page (a store that
//     closed or moved: a person looks at those);
//   - our stock is Odoo's Available for Use of the store's own country
//     (product_inventory: Canada = Cambridge, USA = Atlanta); a product Odoo
//     does not track has no stock figure and is judged as before, never as 0;
//   - nothing is remembered: the link is judged again at every read, so the
//     first pass that finds the page still down with stock in the warehouse
//     makes it Broken — a link that was really wrong does not stay hidden.
// The dealers watched for their price only (site "dealers") are on no page and
// have no country in the registry: their links are judged as before.
// On Menards ONE unit of ours counts as none (user, 2026-12-03: "todo producto
// que tenga una unidad en Atlanta disponible, el status automático va a ser
// out of stock … debería marcarme por encima del link roto out of stock" —
// five Menards links stood Broken that day, each of a product with 1 unit in
// Atlanta): `nothingToSell` (pageStores.js) says with how many units of ours a
// store has nothing to sell. The three limits above hold there too: a Menards
// page that opens, or that shows another product, is judged as before.
type OwnStock = Map<string, number>; // "SKU|market" → units available
const stockKey = (sku: string, market: string) => `${sku}|${market}`;
async function ownStock(skus: string[]): Promise<OwnStock> {
  const out: OwnStock = new Map();
  for (const part of chunk([...new Set(skus)], 150)) {
    const rows = await rest<Array<{ sku: string; market: string; available: number | null }>>(`product_inventory?select=sku,market,available&sku=${inList(part)}`, { headers: { Prefer: "count=none" } });
    for (const r of rows) if (r.available !== null && Number.isFinite(Number(r.available))) out.set(stockKey(r.sku, r.market), Number(r.available));
  }
  return out;
}
const COUNTRY_NAME: Record<string, string> = { ca: "Canada", us: "the USA" };
/** Why a link whose page is down is sold out instead of Broken, or null (it is Broken). */
function downWithoutStock(row: DueRow, o: Outcome, stock: OwnStock): string | null {
  if (!o.down) return null;
  const market = wtbRetailer(row.retailer)?.market;
  if (!market || !COUNTRY_NAME[market]) return null;
  const units = stock.get(stockKey(row.sku, market));
  if (units === undefined || !nothingToSell(row.retailer, units)) return null;
  return units > 0
    ? `The page is down while we have only ${units} unit${units === 1 ? "" : "s"} in ${COUNTRY_NAME[market]}`
    : `The page is down while we have no stock in ${COUNTRY_NAME[market]}`;
}
/** A down page judged with our stock: sold out when we have none, else as it was. */
function withOwnStock(row: DueRow, o: Judged, stock: OwnStock): Judged {
  if (o.kind !== "broken") return o;
  const why = downWithoutStock(row, o, stock);
  return why ? { ...o, kind: "ok", page: undefined, soldOut: why } : o;
}

// The stores whose reader cannot be trusted to call a page "not a product
// page" right now: a page that reads as nothing counts as a sign only when
// the same store's reader read most of its pages of the last 3 days (this
// call included) — a store that changed its pages reads as nothing
// everywhere, and its links must not turn Broken for it.
async function unreadableStores(answers: Array<{ row: DueRow; o: Outcome }>): Promise<Set<string>> {
  const tally = new Map<string, { read: number; blank: number }>();
  for (const { row, o } of answers) {
    // A reading that came from the store's item service says nothing about its page reader.
    if (o.kind !== "ok" || o.page === undefined || o.fromService) continue;
    const t = tally.get(row.retailer) ?? { read: 0, blank: 0 };
    if (o.page === null) t.blank += 1; else t.read += 1;
    tally.set(row.retailer, t);
  }
  const out = new Set<string>();
  const since = new Date(Date.now() - 72 * 3600e3).toISOString();
  const count = async (filter: string) => {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/where_to_buy_links?select=id&${filter}`, {
      method: "HEAD", headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Prefer: "count=exact" },
    });
    return Number(r.headers.get("content-range")?.split("/")[1] ?? 0);
  };
  for (const [retailer, t] of tally) {
    if (!t.blank) continue;
    // Rows (both sites carry each address) read lately with data, and blank.
    const [read, blank] = await Promise.all([
      count(`retailer=eq.${retailer}&read_at=gte.${since}&or=(price.not.is.null,page_model.not.is.null)`),
      count(`retailer=eq.${retailer}&read_at=gte.${since}&price=is.null&page_model=is.null`),
    ]);
    // Rona's stored readings come from its item service (ronaByService), so
    // they do not say its PAGE reader works: only the pages this call parsed.
    const good = (retailer === "rona" ? 0 : read / 2) + t.read;
    const bad = blank / 2 + t.blank;
    if (good < 3 || bad >= good) { out.add(retailer); console.warn(`[where-to-buy] ${retailer}: ${t.blank} page(s) read as nothing, the reader read ${good} of ${good + bad} lately — not counted as signs`); }
  }
  return out;
}

// What the page said about its product, as columns (pageProduct.js). An OK
// page whose product data the reader could not find leaves an empty reading;
// a dead page drops the last one.
function readingFor(o: Judged, now: string): Partial<Reading> {
  if (o.soldOut) return { ...NO_READING, in_stock: false, read_at: now };
  if (o.page === undefined) return o.kind === "broken" ? NO_READING : {};
  if (!o.page) return o.priceBlind ? {} : { ...NO_READING, read_at: now };
  // The price and the stock alone: the model, the reviews and the page's note stay as the last full read left them.
  if (o.priceOnly) return { price: o.page.price, was_price: o.page.wasPrice, currency: o.page.currency, in_stock: o.page.inStock, read_at: now };
  const model = {
    page_model: o.check?.model ?? o.page.ids[0] ?? null, page_item_id: o.page.itemId, sku_check: o.check?.check ?? null, page_note: o.page.note,
    page_options: o.page.optionLinks?.length ? o.page.optionLinks : null,
    ...(o.page.reviewCount != null ? { review_count: o.page.reviewCount, rating: o.page.rating ?? null } : {}),
    // Amazon's Buy Box: lost (with its offers when the panel was read), a used unit featured (Buy Used), a new
    // offer featured, or — a copy that cannot tell — as it was.
    ...(o.page.buyBoxLost === true ? { buy_box: { lost: true as const, offers: o.page.buyBox?.offers ?? null } }
      : o.page.buyUsed ? { buy_box: { used: true as const, condition: o.page.buyUsed.condition ?? null, seller: o.page.buyUsed.seller ?? null, ships_from: o.page.buyUsed.ships_from ?? null } }
      : o.page.buyBoxLost === false ? { buy_box: null } : {}),
  };
  if (o.priceBlind) return model; // the last price read stays as it was
  return { ...model, price: o.page.price, was_price: o.page.wasPrice, currency: o.page.currency, in_stock: o.page.inStock, read_at: now };
}

// Stores that say their stock only in the page as it is drawn (HomeDepot.com's
// buybox — user, 2026-11-23). A copy that is not drawn (the backup route's
// server page, a page caught before its buybox) cannot tell: it keeps what
// the last read said, else a sold-out link would go back on the websites for
// a pass and leave again at the next. Rona the same way: its item service's
// answer may come without the stock, and that is no word that it has some.
const STOCK_ON_DRAWN_PAGE = new Set(["homedepot_us", "rona"]);

// What an outcome writes on the row.
function patchFor(row: DueRow, o: Judged, now: string, stock: OwnStock = new Map()): Record<string, unknown> | null {
  const clearJob = { job_id: null, job_at: null };
  const reading = readingFor(o, now);
  if (STOCK_ON_DRAWN_PAGE.has(row.retailer) && o.page && !o.soldOut && reading.in_stock === null) delete reading.in_stock;
  // An answered link is due again at the next pass (the next weekday from
  // 1 AM Eastern) — a sold-out one too, so it comes back on the
  // first pass that finds the product in stock.
  const verdictPatch = (verdict: "ok" | "broken", note: string | null, signals: number) => ({
    verdict, note, http_status: o.status ?? null, final_url: verdict === "broken" ? o.finalUrl ?? null : null,
    checked_at: now, checked_via: o.via === "scraper" ? "brightdata" : o.via ?? null,
    fail_count: 0, signal_count: signals, signal_at: null, ...clearJob,
    next_check_at: nextPassAt(new Date(), row.retailer),
    ...reading,
  });
  switch (o.kind) {
    case "ok": return verdictPatch("ok", o.soldOut ?? null, 0);
    case "broken": return verdictPatch("broken", o.note ?? null, 0);
    case "soft": {
      const rule = o.check ? SOFT_RULE.default : SOFT_RULE[row.retailer] ?? SOFT_RULE.default;
      const last = row.signal_at ? Date.parse(row.signal_at) : null;
      const since = last === null ? Infinity : Date.now() - last;
      // A first sign (or one after a week), a sign far enough from the last
      // one, or a sign too soon that changes nothing.
      const counts = last === null || since > SIGN_FORGOTTEN_MS || since >= rule.everyHours * 3600e3 - 10 * 60e3;
      const signals = last === null || since > SIGN_FORGOTTEN_MS ? 1 : counts ? row.signal_count + 1 : row.signal_count;
      // A dead page we have no stock for: sold out, not Broken (downWithoutStock)
      // — once its signs are in, or at once on a link that is already Broken:
      // the signs keep a live link from being called broken, and that one was
      // (Menards' 53 such links would have waited four more signs, 6 h apart).
      if (signals >= rule.strikes || row.verdict === "broken") {
        const why = downWithoutStock(row, o, stock);
        if (why) return patchFor(row, { ...o, kind: "ok", page: undefined, soldOut: why }, now, stock);
      }
      if (signals >= rule.strikes) return verdictPatch("broken", `${o.note} — on ${rule.strikes} checks ${rule.everyHours} h apart`, signals);
      // Not enough yet: keep the verdict, look again later (on a pass day).
      return {
        signal_count: signals, signal_at: counts ? now : row.signal_at, fail_count: 0, ...clearJob,
        next_check_at: onPass(new Date((counts ? Date.now() : last!) + rule.everyHours * 3600e3), row.retailer), ...reading,
        ...(row.verdict === "pending" ? { note: `${o.note} (${signals} of ${rule.strikes} checks before calling it broken)`, checked_at: now } : {}),
      };
    }
    case "none": {
      const fails = row.fail_count + 1;
      // A link never verified yet is tried again on any day; one with an
      // answer later the same pass day (20 minutes, 40, an hour, two, then
      // every few hours: retryAfterMs), else at the next pass.
      const retry = new Date(Date.now() + retryAfterMs(fails));
      // BB&B: Bright Data's failure uses up the call, and an odd count means
      // the next try starts with ScraperAPI, which opens those pages in ~5 s.
      // It goes in 10 minutes, not hours (user, 2026-11-09: since 5 AM that day
      // BB&B had turned Bright Data away and 32 good addresses sat waiting).
      if (row.retailer === "bbb_us" && fails % 2 === 1) {
        return {
          fail_count: fails, ...clearJob, next_check_at: at(10 * 60e3),
          ...(row.verdict === "pending" ? { note: `Not verified yet — ${o.note ?? "no answer"}`, checked_at: now } : {}),
        };
      }
      // Rona's item service misses about one read in ten and answers when
      // asked again (ronaByService): its first misses go again in 10 minutes.
      // Only a link the service can be asked for (a product address).
      if (row.retailer === "rona" && ronaServiceFor(row.url) && fails <= RONA_QUICK_RETRIES) {
        return {
          fail_count: fails, ...clearJob, next_check_at: at(10 * 60e3),
          ...(row.verdict === "pending" ? { note: `Not verified yet — ${o.note ?? "no answer"}`, checked_at: now } : {}),
        };
      }
      return {
        fail_count: fails, ...clearJob, next_check_at: row.verdict === "pending" ? retry.toISOString() : onPass(retry, row.retailer),
        ...(row.verdict === "pending" ? { note: `Not verified yet — ${o.note ?? "no answer"}`, checked_at: now } : {}),
      };
    }
    // A page asked of the unlocker is looked for a minute later, then every 2
    // minutes; a scraper's job after 10 minutes, then every 20.
    case "submitted": return {
      job_id: o.jobId, job_at: now, next_check_at: at(isLaterJob(o.jobId) ? LATER_FIRST_LOOK_MS : JOB_POLL_MIN * 60e3),
      ...(row.verdict === "pending" ? { note: isLaterJob(o.jobId) ? "Not verified yet — the page was asked for, its answer comes in a few minutes" : `Opening through Bright Data's ${SCRAPERS[row.retailer]?.label ?? ""} scraper (takes a few minutes)` } : {}),
    };
    case "waiting": return { next_check_at: at(o.via === "brightdata" ? LATER_LOOK_MS : 20 * 60e3) };
    // Put off: until the moment the outcome names (the month's limit: the next read), else for five minutes, or to the next call.
    case "later": return { next_check_at: o.until ?? (o.via === "brightdata" ? at(5 * 60e3) : now) };
  }
  return null;
}

// Links due: never checked, or their next check has come. Missing and
// manual rows are never probed.
const dueFilter = () => `url=not.is.null&verdict=not.in.(missing,manual)&or=(next_check_at.is.null,next_check_at.lte.${new Date().toISOString()})`;

// A batch takes two pools so neither starves the other: the links of the
// stores read through an unlocker (one call opens ~40 of them since the
// account's verification, 2026-10-20; links never verified first), and the
// links the server opens itself (fast, free).
const UNLOCKER_RETAILERS = Object.entries(ROUTES).filter(([, r]) => r[0] !== "direct" && r[0] !== "scraper").map(([k]) => k);
// The stores only Bright Data reads — its unlocker, or one of its scrapers —
// whose links wait at the month's limit (bdHeld). Not the ones ScraperAPI
// opens on its own credits: those go on there.
const BD_READ_RETAILERS = [...new Set([...UNLOCKER_RETAILERS, ...Object.keys(SCRAPERS)])].filter((r) => !SCRAPERAPI_FIRST.has(r) && !PASS_WEEKDAYS_FOR[r]);
// The stores whose full read is Bright Data's money: those, and the ones the
// server's own probe is turned away from, whose pages the unlocker ends up
// opening (Walmart). They are the ones that lose a weekday's read when the
// month's limit drops it (deferPass); every other store — the ones the PIM
// opens by itself, and BB&B / Overstock on ScraperAPI's credits — keeps its
// read on such a day.
const BD_PASS_RETAILERS = [...new Set([...BD_READ_RETAILERS, ...[...BOT_PRONE].filter((r) => !SCRAPERAPI_FIRST.has(r) && !PASS_WEEKDAYS_FOR[r])])];
const SCRAPER_POOL = 1000; // rows (both sites) read before the turn filter; each store goes as one scraper job
const UNLOCKER_BATCH = 72;
// The server's own probe: 50 rows a call (2026-10-22). A call has a fixed
// share of compute, and 250 rows of heavy pages (Sinks Direct's Wix pages,
// Walmart through Bright Data) ran every call out of it once those links
// came due together — WORKER_RESOURCE_LIMIT from 10-21 20:41 to 10-22 10:00
// ET; a batch of 30 went through. Smaller calls, more of them (MAX_CHAIN).
const DIRECT_BATCH = 50;
// At most this many rows of one host in a batch (its lanes cannot open more
// in one call): a store with a long backlog — a dealer's 640 new links, BB&B
// and Overstock waiting for ScraperAPI — never fills a batch and holds the
// other stores back. Each pool is read 1,000 rows deep for that (the API's
// page): at 360 rows, 191 pending Aquarina links and two stores' re-checks
// filled the window and Amazon.ca got no turn for 15 minutes (2026-10-20).
const UNLOCKER_PER_HOST = 12;
const DIRECT_PER_HOST = 20;
function capPerHost(rows: DueRow[], perHost: number, total: number): DueRow[] {
  const taken = new Map<string, number>();
  const out: DueRow[] = [];
  for (const r of rows) {
    const h = (r.host ?? "").replace(/^www\./, "");
    const n = taken.get(h) ?? 0;
    if (n >= perHost) continue;
    taken.set(h, n + 1);
    out.push(r);
    if (out.length >= total) break;
  }
  return out;
}

// The other rows of the batch's addresses — the same link on the other
// Stylish site — that are not due go with them, so one answer settles every
// copy. Otherwise the copies drifted apart: the USA row OK and the Canada row
// still "Not checked yet" after its own tries failed (2026-10-29: seven
// Overstock and BB&B links). A scraper's batch already takes every due row
// of its store.
async function siblingsOf(rows: DueRow[]): Promise<DueRow[]> {
  const own = rows.filter((r) => !toScraper(r));
  const ids = new Set(rows.map((r) => r.id));
  const want = new Set(own.map((r) => `${r.retailer}|${r.url}`));
  const out: DueRow[] = [];
  for (const skus of chunk([...new Set(own.map((r) => r.sku))], 100)) {
    const found = await rest<DueRow[]>(`where_to_buy_links?select=${DUE_COLUMNS}&sku=${inList(skus)}&retailer=${inList([...new Set(own.map((r) => r.retailer))])}&url=not.is.null&verdict=not.in.(missing,manual)`, { headers: { Prefer: "count=none" } });
    for (const r of found) if (!ids.has(r.id) && want.has(`${r.retailer}|${r.url}`)) { ids.add(r.id); out.push(r); }
  }
  return out;
}

// What the services said when a link got no answer, by store, for today and
// yesterday (Eastern days): app_settings.where_to_buy_misses =
//   { "<day>": { "<store>": { "<what was said>": addresses } } }
// A miss on a link that stands OK or Broken writes no note on its row — only
// its counter grows — so a cut showed as thousands of rows with a counter and
// nothing that said why: on 2026-12-01 a disabled Bright Data account, and the
// day before a store's block (Rona), each took hours to tell apart. With the
// unlocker's code beside its sentence (brdSaid) one read of this key says it:
// "Bright Data: HTTP 407, empty page" on every store is the account,
// "Page block detected [page_block]" on one store is that store. Kept by a
// read and a write at the end of a call that had misses; two calls ending in
// the same second can lose a count, which a tally for the eye can afford. The
// twelve most frequent answers of a store and day are kept.
const MISSES_KEY = "where_to_buy_misses";
const missReason = (part: string) => part.replace(/\s*\([^)]*\)/g, "").replace(/"[^"]*"/g, "").replace(/\s+/g, " ").trim().slice(0, 110) || "no answer";
async function noteMisses(answers: Array<{ row: DueRow; o: Outcome }>) {
  const add: Record<string, Record<string, number>> = {};
  for (const { row, o } of answers) {
    // A miss, or a link put off with a word of why (Bright Data's brake on a store: no miss, but worth seeing).
    if (o.kind !== "none" && !(o.kind === "later" && o.note)) continue;
    for (const part of String(o.note ?? "no answer").split(" · ")) {
      // Rona's note lists what each route of its item service said ("… — record: …; price: …"): each on its own.
      const routes = part.split(" — ")[1];
      const said = routes && /^(record|price): /.test(routes) ? routes.split("; ").map((x) => `Rona's item service, ${x}`) : [part];
      const store = (add[row.retailer] ??= {});
      for (const one of said) {
        const reason = missReason(one);
        store[reason] = (store[reason] ?? 0) + 1;
      }
    }
  }
  if (!Object.keys(add).length) return;
  try {
    const today = eastern(new Date()).day;
    const saved = (await rest<Array<{ value: Record<string, Record<string, Record<string, number>>> | null }>>(`app_settings?select=value&key=eq.${MISSES_KEY}`))[0]?.value ?? {};
    const day: Record<string, Record<string, number>> = { ...(saved[today] ?? {}) };
    for (const [store, reasons] of Object.entries(add)) {
      const kept: Record<string, number> = { ...(day[store] ?? {}) };
      for (const [reason, n] of Object.entries(reasons)) kept[reason] = (kept[reason] ?? 0) + n;
      day[store] = Object.fromEntries(Object.entries(kept).sort((a, b) => b[1] - a[1]).slice(0, 12));
    }
    const yesterday = shiftDay(today, -1);
    await rest("app_settings?on_conflict=key", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ key: MISSES_KEY, value: { [today]: day, ...(saved[yesterday] ? { [yesterday]: saved[yesterday] } : {}) }, updated_at: new Date().toISOString() }),
    });
  } catch (e) {
    console.warn(`[where-to-buy] the misses were not noted: ${(e as Error).message}`);
  }
}

// The second chain (LANE_B) notes each call it finishes; the first one reads
// that at the start of its own and keeps to its stores only while the note is
// fresh. A read that fails counts as no second chain: every store is read.
async function secondChainSays() {
  try {
    await rest("app_settings?on_conflict=key", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ key: LANE_KEY, value: { at: new Date().toISOString() }, updated_at: new Date().toISOString() }),
    });
  } catch (e) {
    console.warn(`[where-to-buy] the second chain's note was not written: ${(e as Error).message}`);
  }
}
async function secondChainAlive(): Promise<boolean> {
  try {
    const at = (await rest<Array<{ value: { at?: string } | null }>>(`app_settings?select=value&key=eq.${LANE_KEY}`))[0]?.value?.at;
    return Boolean(at) && Date.now() - Date.parse(at!) < LANE_ALIVE_MS;
  } catch { return false; }
}

// `skus` checks those products' links now, due or not (`dueOnly`: only the
// due ones); with `retailer`, only their links to that store. `lane`: the
// chain the call belongs to (LANE_B).
async function check(opts: { limit?: number; skus?: string[]; dueOnly?: boolean; retailer?: string; lane?: Lane } = {}) {
  const started = Date.now();
  const deadline = started + BATCH_MS;
  // Which chain this call belongs to, and whether the two are running (LANE_B):
  // then each keeps to its own stores. A read a person asked for is neither.
  const lane: Lane = !opts.skus?.length && opts.lane === "b" ? "b" : "a";
  const split = opts.skus?.length ? false : lane === "b" || await secondChainAlive();
  if (!opts.skus?.length) twoChains = split;
  const mine = (retailers: string[]) => (split ? retailers.filter((r) => laneOf(r) === lane) : retailers);
  const mineOnly = split ? `&retailer=${lane === "b" ? "" : "not."}${inList([...LANE_B])}` : "";
  // Named products: their links are wanted now (toScraper's `asked`).
  const asked = Boolean(opts.skus?.length);
  // Bright Data's month (bdBudgetNow): what is spent, and — for a call of the
  // chains, the first one of the day from 1 AM — whether today's full read
  // fits the limit. It comes before the pools are read: a weekday whose read
  // is dropped has its links put off first.
  const budget = await bdBudgetNow({ plan: !asked });
  // At the limit the links Bright Data reads wait for their next read, in one
  // statement: one by one they would only be taken and put off, 72 a call.
  if (!asked && budget.stop && mine(BD_READ_RETAILERS).length) {
    await rest(`where_to_buy_links?${dueFilter()}&retailer=${inList(mine(BD_READ_RETAILERS))}&job_id=is.null`, { method: "PATCH", body: JSON.stringify({ next_check_at: nextPassAt() }) })
      .catch((e) => console.warn(`[where-to-buy] the links were not put off at the limit: ${(e as Error).message}`));
  }
  // The day's read, store by store: its copy is kept twice a day (keepPassReport), by the first chain.
  if (!asked && lane === "a") await keepPassReport(budget).catch((e) => console.warn(`[where-to-buy] the day's read was not counted: ${(e as Error).message}`));
  // Due rows beyond a batch (or a host's share of it) wait for the next call.
  let leftDue = false;
  const pool = async (filter: string, order: string, depth: number, perHost: number, total: number) => {
    const due = await rest<DueRow[]>(`where_to_buy_links?select=${DUE_COLUMNS}&${dueFilter()}&${filter}&order=${order}&limit=${depth}`, { headers: { Prefer: "count=none" } });
    const taken = capPerHost(due, perHost, total);
    if (taken.length < due.length) leftDue = true;
    return taken;
  };
  const scraperTurn = (r: DueRow) => toScraper(r, asked);
  // The pages asked of the unlocker earlier, the oldest first: collecting one
  // takes no lane of its store, so they are a pool of their own and the two
  // below take only links with no page on its way.
  const laterDue = asked ? [] : await rest<DueRow[]>(`where_to_buy_links?select=${DUE_COLUMNS}&${dueFilter()}&job_id=like.${encodeURIComponent(LATER_PREFIX)}*${mineOnly}&order=job_at.asc&limit=${LATER_POOL}`, { headers: { Prefer: "count=none" } });
  if (laterDue.length >= LATER_POOL) leftDue = true;
  const pooled = asked
    ? await rest<DueRow[]>(`where_to_buy_links?select=${DUE_COLUMNS}&sku=${inList(opts.skus!)}${opts.retailer ? `&retailer=eq.${encodeURIComponent(opts.retailer)}` : ""}&${opts.dueOnly ? dueFilter() : "url=not.is.null&verdict=not.in.(missing,manual)"}`, { headers: { Prefer: "count=none" } })
    : lane === "b"
      // The second chain: its stores' pages on their way, and their links.
      ? [
        ...laterDue,
        ...await pool(`retailer=${inList(mine(UNLOCKER_RETAILERS))}&job_id=is.null`, "verdict.desc,next_check_at.asc.nullsfirst", 1000, UNLOCKER_PER_HOST, UNLOCKER_BATCH),
      ]
      : [
        ...laterDue,
        ...await pool(`retailer=${inList(mine(UNLOCKER_RETAILERS))}&job_id=is.null`, "verdict.desc,next_check_at.asc.nullsfirst", 1000, UNLOCKER_PER_HOST, UNLOCKER_BATCH),
        ...await pool(`retailer=not.${inList([...UNLOCKER_RETAILERS, ...SCRAPER_RETAILERS])}&job_id=is.null`, "next_check_at.asc.nullsfirst", 1000, DIRECT_PER_HOST, opts.limit ?? DIRECT_BATCH),
        // The scrapers' links: every due link of a store read only there, and
        // of a store that keeps its scraper as the backup (Lowe's) only the
        // ones whose turn it is — the others are the unlocker pool's.
        ...(await rest<DueRow[]>(`where_to_buy_links?select=${DUE_COLUMNS}&${dueFilter()}&retailer=${inList(SCRAPER_RETAILERS)}&order=next_check_at.asc.nullsfirst&limit=${SCRAPER_POOL}`, { headers: { Prefer: "count=none" } })).filter(scraperTurn),
      ];
  // A backup-scraper link whose turn it is can come from both pools: once.
  const pooledIds = new Set<string>();
  const rows = pooled.filter((r) => !pooledIds.has(r.id) && pooledIds.add(r.id));
  if (!asked) rows.push(...await siblingsOf(rows));
  // Claim the batch so an overlapping call (cron chain + UI) skips it; every
  // outcome writes its own next_check_at, and a link this call never reaches
  // is due again when the claim runs out.
  const lease = at(LEASE_MIN * 60e3);
  for (const ids of chunk(rows.map((r) => r.id), 200)) {
    await rest(`where_to_buy_links?id=in.(${ids.join(",")})`, { method: "PATCH", body: JSON.stringify({ next_check_at: lease }) });
  }
  if (rows.some((r) => routeFor(r.retailer, r.host ?? "").includes("scraperapi"))) await refreshScraperCredits();

  // The same address often sits on both Stylish sites (and on several
  // variants): it is opened once and its answer goes to every row.
  const sameUrl = new Map<string, DueRow[]>();
  for (const r of rows) { if (!sameUrl.has(r.url)) sameUrl.set(r.url, []); sameUrl.get(r.url)!.push(r); }
  const leads = [...sameUrl.values()].map((list) => list.find((r) => r.job_id) ?? list[0]);
  // What the turn of each address knows beyond its row: a person asked for it
  // (bdHeld: such a read stops at the month's limit itself), and — Rona — that
  // every row of the address stands OK on a confirmed match, so the price
  // alone is a reading, and whether today its record is asked too (ronaByService).
  const recordDay = asked || eastern(new Date()).weekday === RONA_RECORD_WEEKDAY;
  for (const lead of leads) {
    if (asked) lead.asked = true;
    if (lead.retailer !== "rona") continue;
    lead.known = sameUrl.get(lead.url)!.every((r) => r.verdict === "ok" && r.sku_check === "match");
    lead.record = recordDay;
  }

  // One queue per host. Sites read through an unlocker take 3 lanes (the
  // service spreads them over its own addresses); the server's own probe
  // keeps one paced lane per host.
  // A scraper's links (Menards; Lowe's when it is the backup's turn) go as
  // one batch per store (checkScrapers), the rest by host.
  const byHost = new Map<string, DueRow[]>();
  // The pages asked of the unlocker earlier are collected in lanes of their
  // own: one that is there downloads in a second or two, one still coming
  // answers at once, and neither waits behind a store's minute-long requests.
  const collects: DueRow[] = [];
  for (const r of leads) {
    if (scraperTurn(r)) continue;
    if (isLaterJob(r.job_id)) { collects.push(r); continue; }
    const h = (r.host ?? "").replace(/^www\./, "");
    if (!byHost.has(h)) byHost.set(h, []);
    byHost.get(h)!.push(r);
  }
  // A page that does not come in the minute a request may last is asked for,
  // to be collected by a later call; in a pass, Best Buy's and Home Depot
  // Canada's are asked for straight away (LATER_FIRST). A read a person asked
  // for waits its minute first: most pages come in it.
  const laterMode = (r: DueRow): LaterMode => (asked || !LATER_FIRST.has(r.retailer) ? "after" : "first");
  const answers: Array<{ row: DueRow; o: Outcome }> = [];
  const scraped = checkScrapers(leads.filter(scraperTurn)).then((res) => { answers.push(...res); });
  let nextCollect = 0;
  const collectLane = async () => {
    while (nextCollect < collects.length && Date.now() - started <= START_MS) {
      const row = collects[nextCollect++];
      answers.push({ row, o: await collectLater(row, deadline) });
    }
  };
  await Promise.all([scraped, ...Array.from({ length: LATER_LANES }, collectLane), ...[...byHost.entries()].map(async ([host, list]) => {
    const unlocker = !routeFor(list[0].retailer, host).every((m) => m === "direct");
    // 3 lanes per store through an unlocker (slow stores — Home Depot Canada,
    // Aquarina — take 30–60 s a page; 2 lanes left them at ~100 pages an hour).
    const { pace, lanes } = unlocker ? { pace: 500, lanes: 3 } : laneConfig(host);
    let next = 0;
    const lane = async () => {
      while (next < list.length && Date.now() - started <= START_MS) {
        const row = list[next++];
        const o = await checkRow(row, deadline, laterMode(row));
        answers.push({ row, o });
        await new Promise((ok) => setTimeout(ok, pace));
      }
    };
    await Promise.all(Array.from({ length: lanes }, lane));
  })]);
  // Each row of an address gets the answer judged for its own SKU.
  const catalog = pimCatalog(answers.some(({ o }) => o.page) ? await restAll<{ sku: string; upc: string | null; family_number: number | null }>("products?select=sku,upc:attributes->>upc,family_number") : []);
  const beyondAliases = new Map<string, Set<string>>();
  if (answers.some(({ row, o }) => row.retailer === "overstock_us" && o.page)) {
    for (const a of await restAll<{ sku: string; alias: string }>(`product_aliases?select=sku,alias&marketplace=eq.${encodeURIComponent("BB&B / Overstock")}`)) {
      if (!beyondAliases.has(a.sku)) beyondAliases.set(a.sku, new Set());
      beyondAliases.get(a.sku)!.add(a.alias);
    }
  }
  const unreadable = await unreadableStores(answers);
  const bestBuy: BestBuySoldOut = answers.some(({ row, o }) => row.retailer === "bestbuy_ca" && o.kind === "broken") ? await bestBuySoldOut() : new Map();
  const judged = answers.flatMap(({ row, o }) => sameUrl.get(row.url)!.map((r) => ({ row: r, o: judgedFor(r, o, catalog, unreadable, bestBuy, beyondAliases) })));
  // Our own stock, for the links whose page is down (downWithoutStock).
  const stock = await ownStock(judged.filter(({ o }) => o.down).map(({ row }) => row.sku));
  const results = judged.map(({ row, o }) => ({ row, o: withOwnStock(row, o, stock) }));

  const now = new Date().toISOString();
  const groups = new Map<string, { patch: Record<string, unknown>; ids: string[] }>();
  const republish = new Set<string>();
  for (const { row, o } of results) {
    const patch = patchFor(row, o, now, stock);
    if (!patch) continue;
    // A link that leaves the pages (broken, opening another product, sold
    // out) or comes back to them: its product's pages are written again. (A
    // dealer's link, watched for price only, is on no page.)
    const hiddenBefore = isHiddenLink(row.verdict, row.sku_check, row.in_stock);
    const hiddenAfter = isHiddenLink(
      typeof patch.verdict === "string" ? patch.verdict : row.verdict,
      "sku_check" in patch ? patch.sku_check as string | null : row.sku_check,
      "in_stock" in patch ? patch.in_stock as boolean | null : row.in_stock,
    );
    if (hiddenBefore !== hiddenAfter && SITES.includes(row.site ?? "")) republish.add(row.sku);
    const key = JSON.stringify(patch);
    if (!groups.has(key)) groups.set(key, { patch, ids: [] });
    groups.get(key)!.ids.push(row.id);
  }
  // A reading makes nearly every patch its own (one per address read), so the
  // writes go six at a time: a call reading 300 pages must finish before the
  // runtime's ~150 s cut.
  const writes = [...groups.values()].flatMap((g) => chunk(g.ids, 200).map((ids) => ({ ids, patch: g.patch })));
  for (const part of chunk(writes, 6)) {
    await Promise.all(part.map((w) => rest(`where_to_buy_links?id=in.(${w.ids.join(",")})`, { method: "PATCH", body: JSON.stringify(w.patch) })));
  }
  // Links of the batch this call never started go back to due now.
  const touched = new Set(results.map((r) => r.row.id));
  const untouched = rows.filter((r) => !touched.has(r.id)).map((r) => r.id);
  for (const ids of chunk(untouched, 200)) await rest(`where_to_buy_links?id=in.(${ids.join(",")})`, { method: "PATCH", body: JSON.stringify({ next_check_at: now }) });

  const byKind: Record<string, number> = {};
  const byVia: Record<string, number> = {};
  for (const { o } of answers) {
    byKind[o.kind] = (byKind[o.kind] ?? 0) + 1;
    if (o.via && (o.kind === "ok" || o.kind === "broken")) byVia[o.via] = (byVia[o.via] ?? 0) + 1;
  }
  // What was said for the links that got no answer, for the day's tally.
  await noteMisses(answers);
  // A link that turned broken leaves its pages; one that answers again comes back.
  await enqueuePublish([...republish]);
  // The pages are written by the first chain (and by the publish job): one writer at a time.
  const published = !opts.skus?.length && lane === "a" && Date.now() + 20000 < deadline ? await drainPublishQueue(deadline) : null;
  // The second chain says it finished a call, so the first one leaves it its stores (secondChainAlive).
  if (!opts.skus?.length && lane === "b") await secondChainSays();
  const morePending = !opts.skus?.length && (untouched.length > 0 || leftDue);
  return {
    published,
    checked: results.filter((r) => r.o.kind !== "later").length, addresses: answers.length, morePending, byKind, byVia,
    // Bright Data answers "rate limit" (each one pauses its lanes 20 s).
    brightDataLimited: brightData.limited,
    scraperCredits: scraperApi.credits, ms: Date.now() - started,
    ...(opts.skus?.length ? {
      links: results.filter(({ row }) => opts.skus!.includes(row.sku)).filter(({ row }, i, all) => all.findIndex((x) => x.row.url === row.url && x.row.sku === row.sku) === i).map(({ row, o }) => ({
        sku: row.sku, retailer: row.retailer, url: row.url, kind: o.kind, via: o.via ?? null, note: o.soldOut ?? o.note ?? null,
        // `deliverTo` / `foreignExit`: where the store thought the visitor was (Amazon's reader says it).
        page: o.page ? { model: o.check?.model ?? o.page.ids[0] ?? null, check: o.check?.check ?? null, price: o.page.price, wasPrice: o.page.wasPrice, currency: o.page.currency, inStock: o.page.inStock, note: o.page.note, gone: o.page.gone, source: o.page.source, deliverTo: (o.page as { deliverTo?: string | null }).deliverTo ?? null, foreignExit: (o.page as { foreignExit?: boolean | null }).foreignExit ?? null } : o.page,
      })),
    } : {}),
  };
}

// ---------------------------------------------------------------- promotion days
// The morning a monthly promotion starts or ends for a market, the store pages
// of its members of that market are read again (cron
// where-to-buy-promo-reread-daily, 13:10 UTC = 9:10 Eastern, once the stores
// have switched their prices), so Price Alignment compares them with the new
// expected price that same day instead of leaving them out until their turn
// (user, 2026-10-20: "esto hay que hacerlo sí o sí"). Only the stores Price
// Alignment reads from their pages (PAGE_STORES), only OK or not-yet-verified
// links, and not a page read in the last 6 hours. The checks themselves run in
// the usual batches (every 10 minutes). Flash deals and special events have
// their own runs (dealReread).
interface PromoRow {
  id: number; name: string | null; kind: string | null; status: string | null; period: string; marketplaces: string[] | null;
  starts_on: string | null; ends_on: string | null; ca_starts_on: string | null; ca_ends_on: string | null; us_starts_on: string | null; us_ends_on: string | null;
  promotion_prices: Array<{ sku: string; in_ca: boolean | null; in_us: boolean | null; promo_price_cad: number | null; promo_price_usd: number | null }>;
}
const countRows = async (filter: string) => {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/where_to_buy_links?select=id&${filter}`, {
    method: "HEAD", headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Prefer: "count=exact" },
  });
  return Number(r.headers.get("content-range")?.split("/")[1] ?? 0);
};

async function promoReread(opts: { asOf?: string; dryRun?: boolean } = {}) {
  const today = opts.asOf && /^\d{4}-\d{2}-\d{2}$/.test(opts.asOf) ? opts.asOf : etToday();
  const since = prevPeriod(prevPeriod(periodOfDay(today)));
  const promos = await rest<PromoRow[]>(`promotions?select=name,kind,status,period,marketplaces,${PROMO_DATE_COLUMNS},promotion_prices(sku,in_ca,in_us,promo_price_cad,promo_price_usd)&period=gte.${since}`);
  const due = new Map<string, Set<string>>(); // retailer → SKUs
  const changes: string[] = [];
  for (const p of promos) {
    if ((p.kind ?? "monthly") !== "monthly") continue;
    // A monthly promotion counts once activated (as its expected prices do).
    if (p.status !== "active" && p.status !== "ended") continue;
    for (const market of ["ca", "us"] as Market[]) {
      const w = promoWindow(p, market);
      const starts = w.start === today;
      const ends = shiftDay(w.end, 1) === today;
      if (!starts && !ends) continue;
      // Not a store the promotion is never the expected price of (the small
      // online dealers, always at MAP): its pages have nothing new to show.
      const stores = PAGE_STORES.filter((s: { market: string }) => s.market === market && followsMonthlyPromo(s, p.period));
      const members = (p.promotion_prices ?? []).filter((r) => (market === "us" ? r.in_us : r.in_ca) ?? ((market === "us" ? r.promo_price_usd : r.promo_price_cad) !== null)).map((r) => r.sku);
      if (!stores.length || !members.length) continue;
      changes.push(`${p.name ?? p.period} ${starts ? "starts" : "ended yesterday"} (${market === "ca" ? "Canada" : "USA"}, ${members.length} products, ${stores.map((s: { key: string }) => s.key).join(", ")})`);
      for (const s of stores as Array<{ key: string }>) {
        if (!due.has(s.key)) due.set(s.key, new Set());
        for (const sku of members) due.get(s.key)!.add(sku);
      }
    }
  }
  // A channel that takes the price of a product outside every promotion from
  // its own page on the store (`pagePrices`: Walmart Canada — its connection
  // gives a price only through a promotion): the pages its report is waiting
  // for — read before a promotion or a deal last changed the product's
  // expected price — are read again every morning too, so such a product is
  // compared that day and not at its link's next pass (user, 2026-12-03:
  // "deberían compararse todos"). The report itself names them, so a monthly
  // promotion and a deal that ended are one rule. It is always today's report,
  // whatever `asOf` says; if it cannot be read, the rest still goes.
  const waiting: Record<string, number> = {};
  try {
    for (const [retailer, skus] of await pagesWaiting()) {
      if (!skus.length) continue;
      waiting[retailer] = skus.length;
      changes.push(`${retailer}: ${skus.length} products outside a promotion wait for a new reading of their page`);
      if (!due.has(retailer)) due.set(retailer, new Set());
      for (const sku of skus) due.get(retailer)!.add(sku);
    }
  } catch (e) {
    console.warn("[where-to-buy] promotion day: the pages waiting for a new reading could not be listed:", (e as Error).message);
  }
  const recent = new Date(Date.now() - 6 * 3600e3).toISOString();
  const stores: Record<string, { products: number; rows: number }> = {};
  for (const [retailer, skus] of due) {
    let rows = 0;
    for (const part of chunk([...skus], 100)) {
      const filter = `retailer=eq.${retailer}&sku=${inList(part)}&url=not.is.null&verdict=in.(ok,pending)&or=(read_at.is.null,read_at.lt.${recent})`;
      const n = await countRows(filter);
      rows += n;
      if (n && !opts.dryRun) await rest(`where_to_buy_links?${filter}`, { method: "PATCH", body: JSON.stringify({ next_check_at: new Date().toISOString() }) });
    }
    stores[retailer] = { products: skus.size, rows };
  }
  if (changes.length && !opts.dryRun) console.log(`[where-to-buy] promotion day ${today}: ${changes.join("; ")}`);
  return { day: today, dryRun: Boolean(opts.dryRun), changes, stores, waiting, rows: Object.values(stores).reduce((a, s) => a + s.rows, 0) };
}

// ---------------------------------------------------------------- flash deals and special events
// Their store pages are read at 7 AM and 3 PM Eastern, and only when there is
// something new to see (cron where-to-buy-deal-reread; user, 2026-11-06: "si
// no se agregó ningún flash deal nuevo, no hay que revisar nada", and a deal
// that starts next week is not read yet). A deal reaches a store some time
// after its start date begins, at an hour nobody knows — BB&B and Overstock at
// ~10-11 PM of that day (`dealStartsAtNight`: their first read is the next
// morning). So a product's page is read at the first run with the deal in
// force, again at the next runs while it does not show the deal's price, and
// not after the next morning's run: 3 reads at most, then its ordinary pass.
// A product that joins a running deal gets the same turn from that day
// (DEAL_READS_KEY keeps the day each one was first looked at). The morning
// after a deal's last day its pages are read once, for the regular price. A
// deal runs by its dates (it stays "draft" while the portal runs it); only an
// "ended" one is over early.
const DEAL_READS_KEY = "where_to_buy_deal_reads";
type DealReads = Record<string, Record<string, string>>; // "<deal>:<store>:<start>" → SKU → first looked at
interface DealLink {
  id: string; sku: string; url: string; price: number | null; currency: string | null; read_at: string | null;
  sku_check: string | null; page_model: string | null; in_stock: boolean | null;
}
interface DealStore { key: string; market: string; promoChannel: string | null; levelByKind?: Record<string, string>; dealStartsAtNight?: boolean }

async function dealLinks(retailer: string, skus: string[]): Promise<DealLink[]> {
  const out: DealLink[] = [];
  for (const part of chunk(skus, 100)) {
    out.push(...await rest<DealLink[]>(`where_to_buy_links?select=id,sku,url,price,currency,read_at,sku_check,page_model,in_stock&retailer=eq.${retailer}&sku=${inList(part)}&url=not.is.null&verdict=in.(ok,pending)`));
  }
  return out;
}
// What a deal should show on that store, as Price Alignment expects it: the
// level's MAP where the store pins the kind to a level (BB&B and Overstock
// flash deals at Purple), else the deal's own row.
async function dealPrices(deal: PromoRow, store: DealStore, skus: string[]): Promise<Map<string, number | null>> {
  const usd = store.market === "us";
  const level = store.levelByKind?.[deal.kind ?? ""];
  if (!level) return new Map((deal.promotion_prices ?? []).map((r) => [r.sku, usd ? r.promo_price_usd : r.promo_price_cad]));
  const column = `map_${level}_${usd ? "usd" : "cad"}`;
  const prices = new Map<string, number | null>();
  for (const part of chunk(skus, 100)) {
    for (const p of await rest<Array<Record<string, unknown>>>(`products?select=sku,${column}&sku=${inList(part)}`)) prices.set(String(p.sku), p[column] as number | null);
  }
  return prices;
}
// These reads don't wait for a pass day's share of ScraperAPI's credits: what
// they may spend is added to today's allowance, and the next pass shares what
// is really left.
async function addToScraperAllowance(credits: number) {
  if (!credits) return;
  await refreshScraperCredits(); // fixes today's allowance when this is the day's first call
  const b = scraperApi.budget;
  if (!b) return;
  const allowance = Math.min(b.allowance + credits, Math.max(0, b.start - SCRAPERAPI_RESERVE));
  if (allowance <= b.allowance) return;
  await rest("app_settings?on_conflict=key", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ key: SCRAPERAPI_BUDGET_KEY, value: { ...b, allowance }, updated_at: new Date().toISOString() }),
  });
}

async function dealReread(opts: { asOf?: string; run: "morning" | "afternoon"; dryRun?: boolean }) {
  const today = opts.asOf && /^\d{4}-\d{2}-\d{2}$/.test(opts.asOf) ? opts.asOf : etToday();
  const morning = opts.run === "morning";
  const since = prevPeriod(prevPeriod(periodOfDay(today)));
  const [deals, saved] = await Promise.all([
    rest<PromoRow[]>(`promotions?select=id,name,kind,status,period,marketplaces,${PROMO_DATE_COLUMNS},promotion_prices(sku,in_ca,in_us,promo_price_cad,promo_price_usd)&kind=in.(flash,mk_event,special)&period=gte.${since}`),
    rest<Array<{ value: DealReads }>>(`app_settings?select=value&key=eq.${DEAL_READS_KEY}`),
  ]);
  const before = saved[0]?.value ?? {};
  const after: DealReads = {};
  const readRecently = (l: DealLink) => l.read_at !== null && Date.parse(l.read_at) > Date.now() - 6 * 3600e3;
  const due = new Map<string, DealLink & { retailer: string }>();
  const changes: string[] = [];
  for (const deal of deals) {
    for (const market of ["ca", "us"] as Market[]) {
      const skus = (deal.promotion_prices ?? [])
        .filter((r) => (market === "us" ? r.in_us : r.in_ca) ?? ((market === "us" ? r.promo_price_usd : r.promo_price_cad) !== null))
        .map((r) => r.sku);
      if (!skus.length) continue;
      const w = promoWindow(deal, market);
      const stores = (PAGE_STORES as DealStore[]).filter((s) => s.market === market && s.promoChannel !== null && (deal.marketplaces ?? []).includes(s.promoChannel));
      for (const store of stores) {
        const links: DealLink[] = [];
        if (shiftDay(w.end, 1) === today) {
          if (morning) links.push(...(await dealLinks(store.key, skus)).filter((l) => !readRecently(l)));
        } else {
          const goLive = store.dealStartsAtNight ? shiftDay(w.start, 1) : w.start;
          if (deal.status === "ended" || today < goLive || today > w.end) continue;
          const key = `${deal.id}:${store.key}:${w.start}`;
          const firstLook = Object.fromEntries(skus.map((sku) => [sku, before[key]?.[sku] ?? today]));
          after[key] = firstLook;
          const inTurn = skus.filter((sku) => firstLook[sku] === today || (morning && shiftDay(firstLook[sku], 1) === today));
          if (!inTurn.length) continue;
          const prices = await dealPrices(deal, store, inTurn);
          const currency = market === "us" ? "USD" : "CAD";
          const live = easternAt(goLive, 0).getTime();
          for (const l of await dealLinks(store.key, inTurn)) {
            const readSince = l.read_at !== null && Date.parse(l.read_at) >= live;
            // Read with the deal in force and nothing more to learn: it shows
            // the price, or the page can't be compared with it.
            const done = readSince && (!readingCounts(l) || l.in_stock === false || (l.currency !== null && l.currency !== currency) || !priceOff(l.price, prices.get(l.sku)));
            if (!done && !readRecently(l)) links.push(l);
          }
        }
        if (links.length) changes.push(`${deal.name ?? deal.id} on ${store.key}: ${links.length} links`);
        for (const l of links) due.set(l.id, { ...l, retailer: store.key });
      }
    }
  }
  const rows = [...due.values()];
  const stores: Record<string, { products: number; rows: number }> = {};
  for (const retailer of new Set(rows.map((r) => r.retailer))) {
    const own = rows.filter((r) => r.retailer === retailer);
    stores[retailer] = { products: new Set(own.map((r) => r.sku)).size, rows: own.length };
  }
  let credits = 0;
  for (const retailer of SCRAPERAPI_FIRST) {
    credits += new Set(rows.filter((r) => r.retailer === retailer).map((r) => r.url)).size * (SCRAPERAPI_OPTIONS[retailer]?.credits ?? 10);
  }
  if (!opts.dryRun) {
    for (const part of chunk(rows.map((r) => r.id), 100)) {
      await rest(`where_to_buy_links?id=${inList(part)}`, { method: "PATCH", body: JSON.stringify({ next_check_at: new Date().toISOString() }) });
    }
    await addToScraperAllowance(credits);
    await rest("app_settings?on_conflict=key", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ key: DEAL_READS_KEY, value: after, updated_at: new Date().toISOString() }),
    });
    if (changes.length) console.log(`[where-to-buy] deals ${today} ${opts.run}: ${changes.join("; ")}`);
  }
  return { day: today, run: opts.run, dryRun: Boolean(opts.dryRun), changes, stores, rows: rows.length, scraperCredits: credits };
}

// ---------------------------------------------------------------- price problems, read again
// A store can change a price hours after its page was read (user, 2026-11-16:
// C233 read C$472 on Wayfair.ca at 2:51 AM and showed C$502 that afternoon —
// Price Alignment listed it "Below" until the next pass). Two answers:
//   - mode "problem-reread" (cron where-to-buy-problem-reread, 10 AM Eastern
//     on the pass days): the pages Price Alignment lists as price problems
//     are made due again, so each one is confirmed by a second read the same
//     morning — only those (user: "solo los que tienen errores"). The problems
//     are the Pricing page's own report (_shared/priceAlignmentReport.js),
//     store by store; the checks themselves run in the usual batches. Left
//     out: a page read in the last 3 hours (a promotion's or a deal's own
//     re-read), a problem with nothing to compare (no price in the PIM, no
//     price on the page) and the stores opened with ScraperAPI's counted
//     credits (BB&B, Overstock: their share of the month is paced).
//   - mode "reread" ({ retailer, skus }): a person's "Read again" on Price
//     Alignment — those products' pages of that store are opened now, in the
//     call (REREAD_MAX products; the page asks a few at a time). BB&B and
//     Overstock answer while the day's share of ScraperAPI lasts.
const PROBLEM_REREAD_KEY = "where_to_buy_problem_reread";
const PROBLEM_REREAD_HOUR = 10;      // Eastern
const PROBLEM_FRESH_MS = 3 * 3600e3; // a page read since then is not read again
const REREAD_MAX = 12;
type AlignProblem = { sku: string; live: number | null; expected: number | null; url?: string | null };

// Price Alignment's own report (the Pricing page's code), read with the
// service key; one set of reads for the targets of a call.
type AlignTarget = { kind: string; pagePrices?: string };
function alignmentReports() {
  const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const shared = new Map<string, Promise<unknown>>();
  const sharedLoad = (key: string, loader: () => Promise<unknown>) => {
    if (!shared.has(key)) shared.set(key, loader());
    return shared.get(key)!;
  };
  const { latestReport } = createPriceAlignment({ db, sharedLoad });
  return { latestReport, targets: alignTargets({}) as Record<string, AlignTarget> };
}

// The price problems of every store read from its pages: store → SKUs. A
// channel that takes the price of some products from its pages (`pagePrices`:
// Walmart Canada outside a promotion) gives the problems that came from a
// page — the only ones that carry one.
async function priceProblems(): Promise<Map<string, string[]>> {
  const { latestReport, targets } = alignmentReports();
  const out = new Map<string, string[]>();
  for (const [key, cfg] of Object.entries(targets)) {
    const retailer = cfg.kind === "page" ? key : cfg.pagePrices;
    if (!retailer) continue;
    const report = await latestReport(cfg) as { problems: AlignProblem[] } | null;
    out.set(retailer, (report?.problems ?? []).filter((p) => p.live != null && p.expected != null && p.url).map((p) => p.sku));
  }
  return out;
}

// The pages a `pagePrices` channel's report is waiting for — read before the
// product's expected price last changed, so left out of the comparison until
// they are read again: store → SKUs (promoReread makes their links due).
async function pagesWaiting(): Promise<Map<string, string[]>> {
  const { latestReport, targets } = alignmentReports();
  const out = new Map<string, string[]>();
  for (const cfg of Object.values(targets)) {
    if (!cfg.pagePrices) continue;
    const report = await latestReport(cfg) as { leftOut?: Array<{ sku: string; reason: string }> } | null;
    out.set(cfg.pagePrices, [...new Set((report?.leftOut ?? []).filter((e) => e.reason === "read_before_change").map((e) => e.sku))]);
  }
  return out;
}

async function problemReread(opts: { dryRun?: boolean } = {}) {
  const problems = await priceProblems();
  const now = new Date().toISOString();
  const recent = new Date(Date.now() - PROBLEM_FRESH_MS).toISOString();
  const stores: Record<string, { problems: number; rows: number; pages: number }> = {};
  const leftOut: Record<string, number> = {};
  for (const [retailer, skus] of problems) {
    if (!skus.length) continue;
    if (SCRAPERAPI_FIRST.has(retailer)) { leftOut[retailer] = skus.length; continue; }
    const rows: Array<{ id: string; url: string }> = [];
    for (const part of chunk(skus, 100)) {
      rows.push(...await rest<Array<{ id: string; url: string }>>(
        `where_to_buy_links?select=id,url&retailer=eq.${retailer}&sku=${inList(part)}&url=not.is.null&verdict=in.(ok,pending)&or=(read_at.is.null,read_at.lt.${recent})`,
        { headers: { Prefer: "count=none" } },
      ));
    }
    if (!opts.dryRun) {
      for (const ids of chunk(rows.map((r) => r.id), 100)) {
        await rest(`where_to_buy_links?id=${inList(ids)}`, { method: "PATCH", body: JSON.stringify({ next_check_at: now }) });
      }
    }
    stores[retailer] = { problems: skus.length, rows: rows.length, pages: new Set(rows.map((r) => r.url)).size };
  }
  const total = (k: "problems" | "rows" | "pages") => Object.values(stores).reduce((a, s) => a + s[k], 0);
  const report = { at: now, day: etToday(), problems: total("problems"), rows: total("rows"), pages: total("pages"), stores, leftOut };
  if (!opts.dryRun) {
    await rest("app_settings?on_conflict=key", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ key: PROBLEM_REREAD_KEY, value: report, updated_at: now }),
    });
    console.log(`[where-to-buy] price problems read again: ${report.pages} pages of ${report.problems} problems (${Object.entries(stores).map(([k, s]) => `${k} ${s.pages}`).join(", ")})`);
  }
  return { dryRun: Boolean(opts.dryRun), ...report };
}

// ---------------------------------------------------------------- the daily read
// The links that need attention are read EVERY day (user, 2026-11-26, asked
// what a daily check would cost: "se haría todos los días solo de aquellos
// que salgan Out of Stock y que sí tengamos stock (los que no tenemos stock en
// dicho país, no se haría) y de los que salgan broken o other finish o wrong
// link, de los OK solo se seguiría haciendo como hasta ahora" — "Hazlo"). A
// link that is back in stock at the store returns to the Stylish pages the
// same day instead of two or three days later. About 645 of ~6,300 addresses
// that day, some 470 of them through Bright Data: ~0.70 USD a day.
//   - Broken (verdict broken), Wrong product (sku_check variant / other) and
//     Other finish (sku_check listing): all of them;
//   - Out of stock (an OK link whose page said sold out, or was down while we
//     had no stock — downWithoutStock): only where we HAVE stock of the
//     product in the store's country (product_inventory: Canada = Cambridge,
//     USA = Atlanta). With none there is nothing to sell there, and the link
//     waits for its pass. A product Odoo does not track has no stock figure:
//     it is read, never taken as 0;
//   - an OK link in stock keeps its passes (Monday to Friday since
//     2026-12-03; BB&B and Overstock Monday, Wednesday and Friday).
// Mode "daily-reread" (cron where-to-buy-daily-reread, 1 AM Eastern, when a
// pass would start): those links are made due on every day that is NOT a pass
// day of their store — on a pass day they are due anyway —, and the usual
// check batches open them. Left out: a link already due, and one read in the
// last 6 hours. A link that gets no answer that day waits for its next pass
// or the next daily read (patchFor's retry falls outside a pass day).
// ScraperAPI: what Overstock's and BB&B's links of the set may spend is added
// to the day's allowance, DAILY_SCRAPERAPI_MAX at most (~640 credits a day
// were expected, ~14,000 a month of the plan's 100,000): if BB&B turns Bright
// Data away again, its daily links wait for their pass instead of taking the
// passes' share of the month.
const DAILY_REREAD_KEY = "where_to_buy_daily_reread";
const DAILY_FRESH_MS = 6 * 3600e3; // a link read since then is not read again
const DAILY_SCRAPERAPI_MAX = 800;  // credits a day this read may add to the allowance
type DailyKind = "broken" | "wrong" | "other_finish" | "sold_out";
interface DailyRow { id: string; sku: string; retailer: string; market: string | null; url: string; verdict: string; sku_check: string | null; in_stock: boolean | null; next_check_at: string | null; checked_at: string | null }
// What a link is shown as (the app's linkStatus.js: wrong, then sold out, then other finish).
const dailyKind = (r: DailyRow): DailyKind | null =>
  r.verdict === "broken" ? "broken"
    : r.verdict !== "ok" ? null
    : r.sku_check === "variant" || r.sku_check === "other" ? "wrong"
    : r.in_stock === false && r.sku_check !== "listing" ? "sold_out"
    : r.sku_check === "listing" ? "other_finish"
    : null;

// The Broken and the Out of stock links are also read at 10 AM and at 2 PM,
// every day (user, 2026-11-27: "agregar una relectura a las 10am y a las 2pm,
// solo para aquellos productos que salen como broken … y para los que salen
// OOS"), so a link whose store has the product again, or whose page is back,
// is on the Stylish pages within hours instead of at the next 1 AM read. Mode
// "midday-reread" (cron where-to-buy-midday-reread; the calls at 10 AM and 2
// PM Eastern run): those links are made due and the usual check batches open
// them.
//   - Broken: all of them. Out of stock: the daily read's own rule — only
//     where we have stock of the product in the store's country (with none
//     there is nothing to sell; a product Odoo does not track is read). On
//     2026-11-27: 192 Broken addresses, 196 sold out with stock of ours, and
//     710 sold out with none, which keep to their passes.
//   - Wrong product and Other finish stay with the 1 AM read: he asked for
//     these two.
//   - On pass days too, unlike the 1 AM read: by 10 AM the pass is hours old.
//   - Not the stores ScraperAPI opens first (Overstock, BB&B, eBay): the
//     month's credits are paced for their passes, as in the problems' read.
//   - Not a link read in the last 2 hours (a person's Read again, a deal's read).
const MIDDAY_REREAD_KEY = "where_to_buy_midday_reread";
const MIDDAY_HOURS = [10, 14];      // Eastern
const MIDDAY_FRESH_MS = 2 * 3600e3; // a link read since then is not read again

// Which links a read of the ones that need attention takes.
interface AttentionPlan { key: string; label: string; kinds: DailyKind[]; onPassDays: boolean; freshMs: number; scraperApiStores: boolean }
const DAILY_PLAN: AttentionPlan = { key: DAILY_REREAD_KEY, label: "daily read", kinds: ["broken", "wrong", "other_finish", "sold_out"], onPassDays: false, freshMs: DAILY_FRESH_MS, scraperApiStores: true };
const MIDDAY_PLAN: AttentionPlan = { key: MIDDAY_REREAD_KEY, label: "midday read", kinds: ["broken", "sold_out"], onPassDays: true, freshMs: MIDDAY_FRESH_MS, scraperApiStores: false };
const dailyReread = (opts: { dryRun?: boolean; asOf?: string } = {}) => attentionReread(DAILY_PLAN, opts);
const middayReread = (opts: { dryRun?: boolean } = {}) => attentionReread(MIDDAY_PLAN, opts);

// `passSkipped`: today is a weekday whose full read the month's Bright Data
// limit dropped (bdPlanDay) — the stores that lost it (BD_PASS_RETAILERS,
// whose links deferPass just put off) are read as on a day without one. Every
// other store is left to its own turn: one whose pass day it is keeps its
// full read, and one whose pass day it is not was taken by the 1 AM job's own
// run. `silent`: the day's report is not written (the plan keeps its own
// count).
async function attentionReread(plan: AttentionPlan, opts: { dryRun?: boolean; asOf?: string; passSkipped?: boolean; silent?: boolean } = {}) {
  const started = new Date();
  const now = started.toISOString();
  const recent = new Date(started.getTime() - plan.freshMs).toISOString();
  // `asOf` (a dry run): the set of that day of the week, whatever is due today.
  const weekday = opts.asOf ? new Date(`${opts.asOf}T12:00:00Z`).getUTCDay() : eastern(started).weekday;
  const rows = await restAll<DailyRow>(
    "where_to_buy_links?select=id,sku,retailer,market,url,verdict,sku_check,in_stock,next_check_at,checked_at&url=not.is.null"
    + "&or=(verdict.eq.broken,and(verdict.eq.ok,sku_check.in.(variant,other,listing)),and(verdict.eq.ok,in_stock.is.false))&order=id",
  );
  const kinds = rows.map((r) => ({ r, kind: dailyKind(r) })).filter((x): x is { r: DailyRow; kind: DailyKind } => x.kind !== null && plan.kinds.includes(x.kind));
  const stock = await ownStock(kinds.filter((x) => x.kind === "sold_out").map((x) => x.r.sku));
  const stores: Record<string, { broken: number; wrong: number; other_finish: number; sold_out: number; rows: number; pages: number }> = {};
  const leftOut = { no_stock_of_ours: 0, pass_day: 0, scraperapi_store: 0, already_due: 0, just_read: 0 };
  const due: DailyRow[] = [];
  const pages = new Map<string, Set<string>>();
  for (const { r, kind } of kinds) {
    if (kind === "sold_out") {
      // None of ours to sell there (on Menards one unit is none: nothingToSell).
      const units = r.market ? stock.get(stockKey(r.sku, r.market)) : undefined;
      if (units !== undefined && nothingToSell(r.retailer, units)) { leftOut.no_stock_of_ours += 1; continue; }
    }
    if (!plan.scraperApiStores && SCRAPERAPI_FIRST.has(r.retailer)) { leftOut.scraperapi_store += 1; continue; }
    const passDay = passWeekdays(r.retailer).includes(weekday);
    if (opts.passSkipped ? !(passDay && BD_PASS_RETAILERS.includes(r.retailer)) : !plan.onPassDays && passDay) { leftOut.pass_day += 1; continue; }
    if (!opts.asOf && (!r.next_check_at || r.next_check_at <= now)) { leftOut.already_due += 1; continue; }
    if (!opts.asOf && r.checked_at && r.checked_at > recent) { leftOut.just_read += 1; continue; }
    due.push(r);
    const s = stores[r.retailer] ??= { broken: 0, wrong: 0, other_finish: 0, sold_out: 0, rows: 0, pages: 0 };
    s.rows += 1;
    if (!pages.has(r.retailer)) pages.set(r.retailer, new Set());
    if (!pages.get(r.retailer)!.has(r.url)) { pages.get(r.retailer)!.add(r.url); s.pages += 1; s[kind] += 1; }
  }
  // ScraperAPI's stores: what their pages of the set may spend, within the day's limit.
  let credits = 0;
  for (const retailer of SCRAPERAPI_FIRST) credits += (pages.get(retailer)?.size ?? 0) * (SCRAPERAPI_OPTIONS[retailer]?.credits ?? 10);
  credits = Math.min(credits, DAILY_SCRAPERAPI_MAX);
  if (!opts.dryRun) {
    if (plan.scraperApiStores) await addToScraperAllowance(credits);
    for (const ids of chunk(due.map((r) => r.id), 100)) {
      await rest(`where_to_buy_links?id=${inList(ids)}`, { method: "PATCH", body: JSON.stringify({ next_check_at: now }) });
    }
  }
  const total = (k: "broken" | "wrong" | "other_finish" | "sold_out" | "rows" | "pages") => Object.values(stores).reduce((a, s) => a + s[k], 0);
  const report = {
    at: now, day: opts.asOf ?? eastern(started).day, weekday,
    pages: total("pages"), rows: total("rows"),
    broken: total("broken"), wrong: total("wrong"), other_finish: total("other_finish"), sold_out_we_have: total("sold_out"),
    scraperCredits: credits, stores, leftOut,
  };
  if (!opts.dryRun && !opts.silent) {
    await rest("app_settings?on_conflict=key", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ key: plan.key, value: report, updated_at: now }),
    });
    console.log(`[where-to-buy] ${plan.label}: ${report.pages} pages (${report.broken} broken, ${report.wrong} wrong, ${report.other_finish} other finish, ${report.sold_out_we_have} sold out with stock of ours)`);
  }
  return { dryRun: Boolean(opts.dryRun), ...report };
}

// ---------------------------------------------------------------- suggestions
// The right link, suggested (user, 2026-10-20: "1 hazlo" / "2 hazlo"). For a
// link that opens another option or product, a broken link, or a store a
// product has no link to yet, the audit looks for the product's own page at
// that store in what it already knows (the sources are described in the
// where_to_buy_suggestions migration) and OPENS each candidate before it is
// shown: a suggestion is "ready" only when its page shows the product's own
// SKU or its own store id. Using one is a person's click ("Use" — the
// product's list is saved and published as usual); a dismissed one never
// comes back. Mode "suggest" (cron every 10 minutes): the candidates are
// looked for once an hour, the waiting ones opened on every call.
// other_finish: the link opens the right listing on its default option (sku_check "listing", shown on
// the websites) — the suggestion is the address of the product's own option.
type SuggestReason = "wrong_link" | "broken_link" | "missing" | "other_finish";
type SuggestSource = "other_link" | "page_option" | "store_id";
interface Suggestion {
  id?: string; sku: string; retailer: string; url: string; found_url: string | null; reason: SuggestReason; source: SuggestSource;
  detail: string | null; current_url: string | null; status: string; status_note: string | null; hops: number; attempts: number;
  page_model: string | null; price: number | null; currency: string | null; in_stock: boolean | null;
  checked_at: string | null; next_check_at: string | null; decided_at?: string | null; updated_at?: string;
}
// Sinks Direct links follow the stores themselves, an eBay listing is one
// seller's offer of the day.
const SUGGEST_SKIP = new Set(["sinksdirect_ca", "sinksdirect_us", "ebay"]);
const SUGGEST_FRESH_MS = 14 * 86400e3; // readings used to find candidates
const SUGGEST_BUILD_MS = 55 * 60e3;    // candidates are looked for once an hour
// Per call: the stores the server opens itself (fast, free) and the ones
// opened through an unlocker (up to a minute a page) go in pools of their own,
// so the slow ones never hold the fast ones back.
const SUGGEST_DIRECT = { max: 40, lanes: 2 };
const SUGGEST_UNLOCKER = { max: 18, lanes: 6 };
const SUGGEST_MAX_ATTEMPTS = 6;        // opens without an answer before it fails
const SUGGEST_RETRY_HOURS = 6;         // × the attempts so far: 6 h, 12 h, … (BB&B / Overstock turn many away)
const SUGGEST_RECHECK_DAYS = 7;        // a ready suggestion is opened again after a week
const SUGGEST_FAILED_DAYS = 14;        // a failed candidate is tried again after two weeks
const SUGGEST_KEY = "where_to_buy_suggest";
const SUGGEST_COLUMNS = "id,sku,retailer,url,found_url,reason,source,detail,current_url,status,status_note,hops,attempts,page_model,price,currency,in_stock,checked_at,next_check_at,decided_at";

// The stores' own ids of the products, as the PIM keeps them — a key that
// opens the product page (Best Buy, Home Depot USA, BB&B / Overstock) or
// confirms which product a page shows (Home Depot Canada item #, Amazon.ca
// ASIN, BB&B / Overstock sub-SKU). Best Buy's comes from its offers API (the
// latest snapshot), only for an active offer. Rona's article # and Lowe's
// item # need a slug or a search to open (Rona answers 404 to the bare
// number, Lowe's search a captcha — 2026-10-20): they only confirm.
const ALIAS_STORES: Record<string, string[]> = {
  "BB&B / Overstock": ["bbb_us", "overstock_us"], "Home Depot CA": ["homedepot_ca"], "Home Depot US": ["homedepot_us"], Rona: ["rona"], "Lowe's US": ["lowes_us"],
};
interface StoreIds { bySku: Map<string, Map<string, string>>; owner: Map<string, Map<string, string>> } // retailer → sku → id / id → sku
async function loadStoreIds(): Promise<StoreIds> {
  const ids: StoreIds = { bySku: new Map(), owner: new Map() };
  const put = (retailer: string, sku: string, id: string | null | undefined) => {
    const v = String(id ?? "").trim();
    if (!v) return;
    if (!ids.bySku.has(retailer)) { ids.bySku.set(retailer, new Map()); ids.owner.set(retailer, new Map()); }
    if (!ids.bySku.get(retailer)!.has(sku)) ids.bySku.get(retailer)!.set(sku, v);
    // An id two products share names neither.
    const owner = ids.owner.get(retailer)!;
    owner.set(v, owner.has(v) && owner.get(v) !== sku ? "" : sku);
  };
  for (const a of await restAll<{ sku: string; marketplace: string; alias: string }>(`product_aliases?select=sku,marketplace,alias&marketplace=${encodeURIComponent(inList(Object.keys(ALIAS_STORES)))}`)) {
    for (const retailer of ALIAS_STORES[a.marketplace] ?? []) put(retailer, a.sku, a.alias);
  }
  for (const l of await restAll<{ sku: string; asin: string }>("amazon_links?select=sku,asin&marketplace=eq.ca&asin=not.is.null")) put("amazon_ca", l.sku, l.asin);
  for (const o of await bestBuyOffers()) if (o?.sku && o.bb_product_id && o.active === true) put("bestbuy_ca", o.sku, o.bb_product_id);
  return ids;
}
const idOwner = (ids: StoreIds, retailer: string, id: string | null | undefined) => (id ? ids.owner.get(retailer)?.get(String(id)) || null : null);

// The address a store opens a product at from its id alone (tried on
// 2026-10-20: Best Buy and Home Depot USA by number; BB&B and Overstock need
// /<product id>/product.html with a path before it on Overstock — the
// category and slug can be anything; the option is chosen on the opened page).
function idAddress(retailer: string, id: string): string | null {
  const pid = id.split("-")[0];
  if (retailer === "bestbuy_ca" && /^\d{6,10}$/.test(id)) return `https://www.bestbuy.ca/en-ca/product/${id}`;
  if (retailer === "homedepot_us" && /^\d{6,12}$/.test(id)) return `https://www.homedepot.com/p/${id}`;
  if (retailer === "bbb_us" && /^\d{6,10}$/.test(pid)) return `https://www.bedbathandbeyond.com/${pid}/product.html`;
  if (retailer === "overstock_us" && /^\d{6,10}$/.test(pid)) return `https://www.overstock.com/Home-Garden/x/${pid}/product.html`;
  return null;
}

// Query parameters that choose the product on a store page; every other one
// (tracking: refccid, searchidx, redir, rtype, tid…) is left out of a suggestion.
const KEEP_PARAMS = new Set(["piid", "variant", "option"]);
function cleanSuggestionUrl(u: string | null | undefined): string | null {
  if (!u) return null;
  try {
    const x = new URL(asUri(u));
    if (!/^https?:$/.test(x.protocol)) return null;
    for (const k of [...x.searchParams.keys()]) if (!KEEP_PARAMS.has(k.toLowerCase())) x.searchParams.delete(k);
    x.hash = "";
    return x.href;
  } catch { return null; }
}
// Same page? (www, a trailing slash, tracking parameters and the encoding aside.)
const samePage = (a: string | null | undefined, b: string | null | undefined) => {
  const k = (u: string | null | undefined) => cleanSuggestionUrl(u)?.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/(?=\?|$)/, "").toLowerCase() ?? "";
  return Boolean(a && b) && k(a) === k(b);
};

// Words of a finish / colour name, in English: "Finition : Noir mat" and
// "Finish: Matte Black" give the same words. The option's own label
// ("Finish:", "Actual Color:") is left out.
const FR_WORDS: Record<string, string> = {
  noir: "black", mat: "matte", brosse: "brushed", poli: "polished", or: "gold", dore: "gold", blanc: "white", gris: "gray", grey: "gray",
  argent: "silver", argente: "silver", acier: "steel", inoxydable: "stainless", inox: "stainless", rouge: "red", fonce: "dark", clair: "light",
  cuivre: "copper", bronze: "bronze", graphite: "graphite", nickel: "nickel", chrome: "chrome", chrom: "chrome",
};
const NOT_COLOR = new Set(["with", "and", "et", "avec", "de", "du", "finish", "finition", "color", "colour", "couleur", "the", "a", "in", "en"]);
const colorWords = (s: string | null | undefined) => new Set(String(s ?? "")
  .replace(/(^|·)\s*[^:·]{1,30}:\s*/g, " ")
  .normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
  .split(/[^a-z]+/).map((w) => FR_WORDS[w] ?? w).filter((w) => w.length > 1 && !NOT_COLOR.has(w)));
// The options of a listing that best fit the product's colour and finish
// (Wayfair and Amazon name their options, never by model): the best one, or
// the two best when they tie — each is opened before it is suggested.
function optionsByName(options: OptionLink[], product: { color: string | null; finish: string | null; finish_type: string | null }): OptionLink[] {
  const want = colorWords([product.color, product.finish, product.finish_type].filter(Boolean).join(" "));
  if (!want.size) return [];
  const scored = options.map((o) => {
    const words = colorWords(o.name);
    const hits = [...words].filter((w) => want.has(w)).length;
    return { o, score: words.size ? hits / words.size : 0, hits };
  }).filter((x) => x.hits > 0 && x.score >= 0.5).sort((a, b) => b.score - a.score || b.hits - a.hits);
  if (!scored.length) return [];
  return scored.filter((x) => x.score === scored[0].score && x.hits === scored[0].hits).slice(0, 2).map((x) => x.o);
}

// The PIM product an option of a page is: by its model (the exact spelling
// between a Stylish SKU and its Azuni twin), its store id, or its UPC.
interface SuggestCtx { bySku: Map<string, string[]>; byUpc: Map<string, string>; ids: StoreIds }
const upcDigits = (v: string | null | undefined) => String(v ?? "").replace(/\D/g, "").replace(/^0+/, "");
function optionOwner(o: OptionLink, retailer: string, ctx: SuggestCtx): { sku: string; how: string } | null {
  if (o.model) {
    const skus = ctx.bySku.get(normSku(o.model)) ?? [];
    const exact = skus.find((s) => s.toUpperCase().replace(/\s+/g, "") === o.model!.toUpperCase().replace(/\s+/g, ""));
    if (exact || skus.length === 1) return { sku: exact ?? skus[0], how: `model ${o.model}` };
  }
  const byId = idOwner(ctx.ids, retailer, o.subSku) ?? idOwner(ctx.ids, retailer, o.itemId);
  if (byId) return { sku: byId, how: o.subSku && idOwner(ctx.ids, retailer, o.subSku) ? `sub-SKU ${o.subSku}` : `item ${o.itemId}` };
  const upc = upcDigits(o.gtin);
  if (upc.length >= 8 && ctx.byUpc.get(upc)) return { sku: ctx.byUpc.get(upc)!, how: `UPC ${o.gtin}` };
  return null;
}

interface SugLink {
  sku: string; retailer: string; url: string | null; verdict: string; sku_check: string | null; page_model: string | null;
  page_note: string | null; page_options: OptionLink[] | null; read_at: string | null; price: number | null; currency: string | null; in_stock: boolean | null;
}
interface SugProduct { sku: string; brand: string | null; color: string | null; finish: string | null; finish_type: string | null; upc: string | null; family_number: number | null }

// Look for candidates and write them (new ones wait to be opened; a link
// another product's page already showed is ready at once). `dryRun` only
// returns what it would write.
async function buildSuggestions(dryRun = false) {
  const now = new Date().toISOString();
  const [links, pimRows, products, ids, existing] = await Promise.all([
    restAll<SugLink>("where_to_buy_links?select=sku,retailer,url,verdict,sku_check,page_model,page_note,page_options,read_at,price,currency,in_stock&section=eq.where_to_buy"),
    restAll<{ sku: string; retailer: string; url: string }>("product_where_to_buy?select=sku,retailer,url"),
    restAll<SugProduct>("products?select=sku,brand,color,finish,finish_type:attributes->>finish_type,upc:attributes->>upc,family_number"),
    loadStoreIds(),
    restAll<Suggestion>(`where_to_buy_suggestions?select=${SUGGEST_COLUMNS}`),
  ]);
  const productBySku = new Map(products.map((p) => [p.sku, p]));
  const catalog = pimCatalog(products);
  const ctx: SuggestCtx = { bySku: catalog.bySku, byUpc: catalog.byUpc, ids };
  const pim = new Map(pimRows.map((r) => [`${r.sku}|${r.retailer}`, r.url]));
  const fresh = (l: SugLink) => Boolean(l.read_at) && Date.now() - Date.parse(l.read_at!) < SUGGEST_FRESH_MS;
  // The products on the pages the PIM writes (Stylish and, since 2026-11-04, Azuni).
  const audited = new Set(links.map((l) => l.sku).filter((s) => productBySku.has(s)));

  // What the pages already showed: store → product → an address that shows it
  // (its own link that reads as it, or another product's link that opens it).
  // Not a page that only fell on the listing's default option.
  const shows = new Map<string, Map<string, SugLink>>();
  const note = (r: string, sku: string, l: SugLink) => {
    if (!shows.has(r)) shows.set(r, new Map());
    const prev = shows.get(r)!.get(sku);
    if (!prev || (l.read_at ?? "") > (prev.read_at ?? "")) shows.get(r)!.set(sku, l);
  };
  // Options pages list with their own address: store → product → [{ url, how, from }].
  const listed = new Map<string, Map<string, Array<{ url: string; how: string; from: string }>>>();
  for (const l of links) {
    if (!l.url || !fresh(l) || l.verdict === "broken") continue;
    if (l.sku_check === "match") note(l.retailer, l.sku, l);
    else if ((l.sku_check === "variant" || l.sku_check === "other") && l.page_model && productBySku.has(l.page_model) && !/listing's default one/.test(l.page_note ?? "")) note(l.retailer, l.page_model, l);
    for (const o of l.page_options ?? []) {
      const owner = optionOwner(o, l.retailer, ctx);
      const url = cleanSuggestionUrl(o.url);
      if (!owner || !url) continue;
      if (!listed.has(l.retailer)) listed.set(l.retailer, new Map());
      const list = listed.get(l.retailer)!.get(owner.sku) ?? [];
      if (!list.some((x) => x.url === url)) list.push({ url, how: owner.how, from: l.sku });
      listed.get(l.retailer)!.set(owner.sku, list);
    }
  }
  // The audit's verdict on each product's current link (both sites carry it).
  const current = new Map<string, SugLink>();
  for (const l of links) {
    if (!l.url || pim.get(`${l.sku}|${l.retailer}`) !== l.url) continue;
    const k = `${l.sku}|${l.retailer}`;
    const prev = current.get(k);
    if (!prev || (l.read_at ?? "") > (prev.read_at ?? "")) current.set(k, l);
  }

  const storeName = (k: string) => wtbRetailer(k)?.label ?? k;
  const candidates: Suggestion[] = [];
  const needs = new Set<string>(); // sku|retailer that need a suggestion
  for (const sku of audited) {
    const product = productBySku.get(sku)!;
    for (const store of WTB_RETAILERS as Array<{ key: string }>) {
      const r = store.key;
      if (SUGGEST_SKIP.has(r)) continue;
      const cur = pim.get(`${sku}|${r}`) ?? null;
      const state = cur ? current.get(`${sku}|${r}`) : undefined;
      const reason: SuggestReason | null = !cur ? "missing"
        : state?.verdict === "broken" ? "broken_link"
        : state && (state.sku_check === "variant" || state.sku_check === "other") ? "wrong_link"
        : state?.sku_check === "listing" ? "other_finish" : null;
      if (!reason) continue;
      const found: Suggestion[] = [];
      const add = (url: string | null, source: SuggestSource, detail: string, ready?: SugLink) => {
        const clean = cleanSuggestionUrl(url);
        if (!clean || samePage(clean, cur) || found.some((f) => samePage(f.url, clean))) return;
        // Wayfair addresses need the listing's sku; a cut one cannot open.
        if ((r === "wayfair_ca" || r === "wayfair_us") && !WAYFAIR_SKU_RE.test(clean)) return;
        found.push({
          sku, retailer: r, url: clean, found_url: clean, reason, source, detail, current_url: cur, status: ready ? "ready" : "to_check", status_note: null, hops: 0, attempts: 0,
          page_model: ready?.page_model ?? null, price: ready ? ready.price : null, currency: ready?.currency ?? null, in_stock: ready?.in_stock ?? null,
          checked_at: ready?.read_at ?? null, next_check_at: ready ? new Date(Date.now() + SUGGEST_RECHECK_DAYS * 86400e3).toISOString() : now,
        });
      };
      // 1. An address at this store whose page showed this product.
      const seen = shows.get(r)?.get(sku);
      if (seen?.url) add(seen.url, "other_link", seen.sku === sku ? `${storeName(r)} showed ${sku} on this page` : `${seen.sku}'s ${storeName(r)} link opens ${sku}'s page`, seen);
      // 2. A page that lists it as an option, with its own address.
      for (const x of listed.get(r)?.get(sku) ?? []) add(x.url, "page_option", `The ${storeName(r)} page of ${x.from}'s link lists ${sku} as an option (${x.how})`);
      // 3. The store's own id of the product.
      const id = ids.bySku.get(r)?.get(sku);
      const byId = id ? idAddress(r, id) : null;
      if (byId && !(cur && cur.includes(id!.split("-")[0]))) add(byId, "store_id", r === "bestbuy_ca" ? `Best Buy's offers API: product ${id}` : r === "homedepot_us" ? `Home Depot USA id ${id} (Aliases)` : `BB&B / Overstock id ${id} (Aliases)`);
      // 4. The listing the wrong link opens: its option named like this product's finish.
      if ((reason === "wrong_link" || reason === "other_finish") && state?.page_options?.length) {
        const unowned = state.page_options.filter((o) => !optionOwner(o, r, ctx));
        for (const o of optionsByName(unowned, product)) add(o.url, "page_option", `The page of the link names an option "${o.name}" (${[product.color, product.finish].filter(Boolean).join(" / ")})`);
      }
      if (found.length) { needs.add(`${sku}|${r}`); candidates.push(...found.slice(0, 3)); }
      else if (cur) needs.add(`${sku}|${r}`); // still wrong or broken: a suggestion found before stays
    }
  }

  // Reconcile with what is stored — by the address a suggestion was found at
  // (it may since have moved to its option's or the store's own address).
  const key = (s: { sku: string; retailer: string; url: string; found_url?: string | null }) => `${s.sku}|${s.retailer}|${s.found_url ?? s.url}`;
  const stored = new Map<string, Suggestion>();
  for (const s of existing) { stored.set(key(s), s); stored.set(`${s.sku}|${s.retailer}|${s.url}`, s); }
  const inserts: Suggestion[] = [];
  const patches: Array<{ id: string; patch: Record<string, unknown> }> = [];
  for (const c of candidates) {
    const ex = stored.get(key(c));
    if (!ex) { inserts.push(c); continue; }
    if (ex.status === "dismissed" || ex.status === "applied") continue;
    if (ex.status === "failed") {
      if (ex.checked_at && Date.now() - Date.parse(ex.checked_at) > SUGGEST_FAILED_DAYS * 86400e3) {
        patches.push({ id: ex.id!, patch: { status: "to_check", attempts: 0, hops: 0, status_note: null, next_check_at: now, reason: c.reason, current_url: c.current_url, updated_at: now } });
      }
      continue;
    }
    if (ex.reason !== c.reason || ex.current_url !== c.current_url || ex.detail !== c.detail) {
      patches.push({ id: ex.id!, patch: { reason: c.reason, current_url: c.current_url, detail: c.detail, updated_at: now } });
    }
  }
  // A waiting or ready suggestion whose link is now fine, or is now its
  // address: used (the link is its address) or no longer needed.
  const stale: string[] = [];
  for (const ex of existing) {
    if (ex.status !== "to_check" && ex.status !== "ready") continue;
    const cur = pim.get(`${ex.sku}|${ex.retailer}`);
    if (cur && samePage(cur, ex.url)) patches.push({ id: ex.id!, patch: { status: "applied", decided_at: ex.decided_at ?? now, updated_at: now } });
    else if (!needs.has(`${ex.sku}|${ex.retailer}`)) stale.push(ex.id!);
  }
  if (dryRun) {
    const tally: Record<string, number> = {};
    for (const c of inserts) tally[`${c.retailer} · ${c.reason} · ${c.source}${c.status === "ready" ? " (ready)" : ""}`] = (tally[`${c.retailer} · ${c.reason} · ${c.source}${c.status === "ready" ? " (ready)" : ""}`] ?? 0) + 1;
    return {
      dryRun: true, candidates: candidates.length, wouldAdd: inserts.length, wouldUpdate: patches.length, wouldRemove: stale.length, tally,
      sample: inserts.slice(0, 80).map((c) => `${c.sku} ${c.retailer} ${c.reason} ${c.source}${c.status === "ready" ? " READY" : ""}: ${c.url} — ${c.detail}`),
    };
  }
  for (const part of chunk(inserts, 300)) {
    await rest("where_to_buy_suggestions?on_conflict=sku,retailer,url", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify(part) });
  }
  for (const part of chunk(patches, 6)) await Promise.all(part.map((p) => rest(`where_to_buy_suggestions?id=eq.${p.id}`, { method: "PATCH", body: JSON.stringify(p.patch) })));
  for (const part of chunk(stale, 100)) await rest(`where_to_buy_suggestions?id=in.(${part.join(",")})`, { method: "DELETE" });
  const bySource: Record<string, number> = {};
  for (const c of inserts) bySource[`${c.source}${c.status === "ready" ? " (ready)" : ""}`] = (bySource[`${c.source}${c.status === "ready" ? " (ready)" : ""}`] ?? 0) + 1;
  return { candidates: candidates.length, added: inserts.length, updated: patches.length, removed: stale.length, bySource };
}

// Open the waiting suggestions (and the ready ones due a second look): a page
// that shows the product's own SKU or store id makes it ready; a page that
// lists it as an option sends the suggestion to that option's address once.
async function verifySuggestions(deadline: number) {
  const nowIso = new Date().toISOString();
  const dueFilter = `select=${SUGGEST_COLUMNS}&status=in.(to_check,ready)&next_check_at=lte.${nowIso}&order=status.desc,next_check_at.asc`;
  const slow = inList(UNLOCKER_RETAILERS);
  const [fastDue, slowDue] = await Promise.all([
    rest<Suggestion[]>(`where_to_buy_suggestions?${dueFilter}&retailer=not.${slow}&limit=${SUGGEST_DIRECT.max}`),
    rest<Suggestion[]>(`where_to_buy_suggestions?${dueFilter}&retailer=${slow}&limit=${SUGGEST_UNLOCKER.max}`),
  ]);
  const due = [...fastDue, ...slowDue];
  if (!due.length) return { opened: 0, ready: 0, failed: 0, moved: 0, waiting: 0 };
  // Claimed for 15 minutes (an overlapping call skips them).
  await rest(`where_to_buy_suggestions?id=in.(${due.map((s) => s.id).join(",")})`, { method: "PATCH", body: JSON.stringify({ next_check_at: at(LEASE_MIN * 60e3) }) });
  if (due.some((s) => routeFor(s.retailer, "").includes("scraperapi"))) await refreshScraperCredits();
  const [products, ids] = await Promise.all([
    restAll<{ sku: string; upc: string | null; family_number: number | null }>("products?select=sku,upc:attributes->>upc,family_number"),
    loadStoreIds(),
  ]);
  const catalog = pimCatalog(products);
  const ctx: SuggestCtx = { bySku: catalog.bySku, byUpc: catalog.byUpc, ids };
  const counts = { opened: 0, ready: 0, failed: 0, moved: 0, waiting: 0 };
  const now = () => new Date().toISOString();
  const patch = (s: Suggestion, p: Record<string, unknown>) => rest(`where_to_buy_suggestions?id=eq.${s.id}`, { method: "PATCH", body: JSON.stringify({ ...p, updated_at: now() }) });
  const fail = (s: Suggestion, why: string) => { counts.failed += 1; return patch(s, { status: "failed", status_note: why.slice(0, 300), checked_at: now(), next_check_at: null }); };
  // Give a suggestion another address (its option's, or the store's own
  // address of the product). When that address is a suggestion of its own
  // already, this one is set aside — it stays as failed, so it is not found
  // again every hour.
  const moveTo = async (s: Suggestion, url: string, p: Record<string, unknown>) => {
    const twin = await rest<Array<{ id: string }>>(`where_to_buy_suggestions?select=id&sku=eq.${encodeURIComponent(s.sku)}&retailer=eq.${s.retailer}&url=eq.${encodeURIComponent(url)}&id=neq.${s.id}`);
    if (twin.length) { await fail(s, "Same page as another suggestion"); return false; }
    await patch(s, { ...p, url, found_url: s.found_url ?? s.url });
    return true;
  };
  const lane = async (queue: Suggestion[]) => {
    while (queue.length && Date.now() + 15000 < deadline) {
      const s = queue.shift()!;
      // Menards opens only through its scraper (minutes per batch): the
      // scraper itself read the options it lists (a record per finish), so
      // such a suggestion counts as seen; any other cannot be opened here.
      // (Lowe's is opened like any other store since 2026-11-25.)
      if (SCRAPER_FIRST.has(s.retailer)) {
        if (s.source !== "page_option") { await fail(s, `${SCRAPERS[s.retailer].label} opens only through its scraper batch`); continue; }
        counts.ready += 1;
        await patch(s, { status: "ready", status_note: `Read by Bright Data's ${SCRAPERS[s.retailer].label} scraper`, checked_at: now(), next_check_at: new Date(Date.now() + 365 * 86400e3).toISOString() });
        continue;
      }
      let host = "";
      try { host = new URL(s.url).hostname.toLowerCase(); } catch { await fail(s, "Not a valid web address"); continue; }
      const row: DueRow = { id: s.id!, sku: s.sku, url: s.url, host, retailer: s.retailer, verdict: "pending", note: null, fail_count: 0, signal_count: 0, signal_at: null, job_id: null, job_at: null };
      const o = await checkRow(row, deadline);
      counts.opened += o.kind === "later" ? 0 : 1;
      if (o.kind === "later") { await patch(s, { next_check_at: at(5 * 60e3) }); continue; }
      if (o.kind === "none") {
        const attempts = s.attempts + 1;
        if (attempts >= SUGGEST_MAX_ATTEMPTS) await fail(s, `No service could open the page (${o.note ?? "no answer"})`);
        else { counts.waiting += 1; await patch(s, { attempts, status_note: `Not opened yet — ${o.note ?? "no answer"}`, next_check_at: at(SUGGEST_RETRY_HOURS * attempts * 3600e3) }); }
        continue;
      }
      if (o.kind === "broken") { await fail(s, o.note ?? "The page does not exist"); continue; }
      const page = o.page ?? null;
      if (o.kind !== "ok" || !page) { await fail(s, o.note ?? "The page does not show the product"); continue; }
      if (page.gone) { await fail(s, page.note ?? "The store no longer sells it"); continue; }
      const check = skuCheck(page, s.sku, catalog);
      const ownId = ids.bySku.get(s.retailer)?.get(s.sku);
      const byOwnId = Boolean(ownId) && [page.subSku, page.itemId].some((v) => v && String(v) === ownId);
      if (check?.check === "match" || byOwnId) {
        // An address built from an id becomes the store's own address of the
        // product (its canonical, with the option the page was opened on).
        let url = s.url;
        if (s.source === "store_id" && page.canonical) {
          try {
            const c = new URL(page.canonical);
            const opened = new URL(s.url);
            if (c.hostname.replace(/^www\./, "") === opened.hostname.replace(/^www\./, "")) {
              for (const k of KEEP_PARAMS) if (opened.searchParams.get(k)) c.searchParams.set(k, opened.searchParams.get(k)!);
              url = cleanSuggestionUrl(c.href) ?? s.url;
            }
          } catch { /* keep the opened address */ }
        }
        const reading = {
          status: "ready", status_note: byOwnId && check?.check !== "match" ? `The page shows its ${s.retailer === "bbb_us" || s.retailer === "overstock_us" ? "sub-SKU" : "store id"} ${ownId}` : null,
          page_model: check?.model ?? page.ids[0] ?? null, price: page.price, currency: page.currency, in_stock: page.inStock,
          checked_at: now(), next_check_at: new Date(Date.now() + SUGGEST_RECHECK_DAYS * 86400e3).toISOString(), attempts: 0,
        };
        if (url === s.url) await patch(s, reading);
        else if (!(await moveTo(s, url, reading))) continue;
        counts.ready += 1;
        continue;
      }
      // The page lists the product as one of its options: that option's address, once.
      const option = s.hops < 1 ? page.optionLinks.find((x) => optionOwner(x, s.retailer, ctx)?.sku === s.sku) : undefined;
      const optionUrl = cleanSuggestionUrl(option?.url);
      if (option && optionUrl && !samePage(optionUrl, s.url)) {
        if (await moveTo(s, optionUrl, { hops: s.hops + 1, attempts: 0, status: "to_check", status_note: null, next_check_at: now() })) counts.moved += 1;
        continue;
      }
      await fail(s, check?.check === "unknown" && !check.model ? "The page names no model the PIM can match" : `The page shows ${check?.model ?? page.ids[0] ?? "another product"}, not ${s.sku}`);
    }
  };
  await Promise.all([
    ...Array.from({ length: SUGGEST_DIRECT.lanes }, () => lane(fastDue)),
    ...Array.from({ length: SUGGEST_UNLOCKER.lanes }, () => lane(slowDue)),
  ]);
  // Claimed but not reached this call: due again now.
  const left = [...fastDue, ...slowDue].map((s) => s.id);
  if (left.length) await rest(`where_to_buy_suggestions?id=in.(${left.join(",")})`, { method: "PATCH", body: JSON.stringify({ next_check_at: new Date().toISOString() }) });
  return counts;
}

async function suggest(opts: { build?: boolean; dryRun?: boolean } = {}) {
  const started = Date.now();
  const deadline = started + BATCH_MS;
  if (opts.dryRun) return { built: await buildSuggestions(true), verified: null, ms: Date.now() - started };
  const state = (await rest<Array<{ value: { built_at?: string } }>>(`app_settings?select=value&key=eq.${SUGGEST_KEY}`))[0]?.value ?? {};
  const build = opts.build || !state.built_at || Date.now() - Date.parse(state.built_at) > SUGGEST_BUILD_MS;
  const built = build ? await buildSuggestions() : null;
  if (build) {
    await rest("app_settings?on_conflict=key", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ key: SUGGEST_KEY, value: { built_at: new Date().toISOString(), last: built }, updated_at: new Date().toISOString() }) });
  }
  // Candidates are opened on the check days (Monday to Friday from 1 AM
  // Eastern), as the links themselves — not at the month's Bright Data limit.
  const budget = await bdBudgetNow();
  const verified = inPass(new Date()) && !budget.stop ? await verifySuggestions(deadline) : null;
  return { built, verified, ms: Date.now() - started };
}

// After a product's list is saved: its suggestions whose address is now the
// link were used.
async function settleSuggestions(skus: string[], pim: PimLinks) {
  try {
    const open = await rest<Array<{ id: string; sku: string; retailer: string; url: string }>>(`where_to_buy_suggestions?select=id,sku,retailer,url&sku=${inList(skus)}&status=in.(to_check,ready)`);
    const used = open.filter((s) => (pim.links.get(s.sku) ?? []).some((l) => l.retailer === s.retailer && samePage(l.url, s.url))).map((s) => s.id);
    if (used.length) await rest(`where_to_buy_suggestions?id=in.(${used.join(",")})`, { method: "PATCH", body: JSON.stringify({ status: "applied", decided_at: new Date().toISOString(), updated_at: new Date().toISOString() }) });
  } catch (e) { console.warn("[where-to-buy] suggestions not settled:", (e as Error).message); }
}

async function status() {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/where_to_buy_links?select=id&${dueFilter()}`, {
    method: "HEAD", headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Prefer: "count=exact" },
  });
  const due = Number(r.headers.get("content-range")?.split("/")[1] ?? 0);
  const state = await readScanState();
  return { due, scannedAt: state.scanned_at ?? null, differs: state.differs ?? {}, publishQueue: (await readQueue()).length };
}

// Cron chain: the cron call (every 10 minutes) passes chain: 0; each batch
// that still has due links fires the next one (fire-and-forget) until
// nothing is due or MAX_CHAIN batches ran — a chain cut short (a deploy, a
// runtime limit) is picked up by the next cron call. Overlapping chains skip each other's claimed links.
function chainNext(chain: number, lane: Lane = "a") {
  if (!CRON_SECRET || chain >= MAX_CHAIN) return;
  const p = fetch(`${SUPABASE_URL}/functions/v1/where-to-buy-audit`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-cron-secret": CRON_SECRET },
    body: JSON.stringify({ mode: "check", chain: chain + 1, ...(lane === "b" ? { lane } : {}) }),
  }).then((r) => r.body?.cancel()).catch((e) => console.warn("[where-to-buy] chain failed:", (e as Error).message));
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(p);
}

// ---------------------------------------------------------------- price2spy
// Same page? Compare host (no www) + path (no trailing slash, lower-case);
// when paths differ, the same numeric id (6+ digits), ASIN, or Wix product slug
// on the same host also counts (retailers rewrite the slug part of the URL).
function urlKeyParts(u: string): { host: string; path: string; id: string | null } | null {
  try {
    const x = new URL(u.replace(/ /g, "%20"));
    const host = x.hostname.toLowerCase().replace(/^www\./, "");
    const path = x.pathname.toLowerCase().replace(/\/+$/, "");
    // Wayfair: the product sku at the end of the path (…-tkjs5945.html) or in
    // ?redir=/?piid= identifies the listing whatever category path the link uses.
    const wayfairSku = /(?:^|\.)wayfair\.(?:ca|com)$/.test(host)
      ? (path.match(/-([a-z]{1,4}\d{4,10})(?:\.html|$)/)?.[1] ?? (x.searchParams.get("redir") ?? x.searchParams.get("piid") ?? "").toLowerCase().match(/^[a-z]{1,4}\d{4,10}$/)?.[0] ?? null)
      : null;
    const id = wayfairSku
      ?? path.match(/\/dp\/([a-z0-9]{10})(?:[/?#]|$)/)?.[1]
      ?? path.match(/\/product-page\/([^/?#]+)/)?.[1]
      ?? path.match(/(\d{6,})(?!.*\d{6,})/)?.[1]
      ?? x.searchParams.get("redir")?.toLowerCase()
      ?? null;
    return { host, path, id };
  } catch { return null; }
}

async function applyPrice2Spy(body: { rows: Array<{ sku: string; site: string; url: string; price: number | null; status: string }>; reportDate?: string | null; market?: string | null }) {
  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (!rows.length) throw new Error("No rows in the report");
  const reportDate = body.reportDate && /^\d{4}-\d{2}-\d{2}$/.test(body.reportDate) ? body.reportDate : new Date().toISOString().slice(0, 10);
  const checkedAt = `${reportDate}T12:00:00.000Z`;
  // Index the report by exact key and by host+id
  const exact = new Map<string, typeof rows[number]>();
  const byHostId = new Map<string, typeof rows[number]>();
  for (const r of rows) {
    const k = urlKeyParts(r.url);
    if (!k) continue;
    exact.set(`${k.host}${k.path}`, r);
    if (k.id) byHostId.set(`${k.host}|${k.id}`, r);
  }
  // Candidate PIM links: every link with a URL (both sites)
  const links = await restAll<{ id: string; sku: string; url: string; verdict: string; checked_at: string | null }>(
    `where_to_buy_links?select=id,sku,url,verdict,checked_at&url=not.is.null`,
  );
  const updates = new Map<string, { patch: Record<string, unknown>; ids: string[] }>();
  let matched = 0, skippedFresh = 0;
  const counts: Record<string, number> = { ok: 0, broken: 0 };
  for (const l of links) {
    const k = urlKeyParts(l.url);
    if (!k) continue;
    const hit = exact.get(`${k.host}${k.path}`) ?? (k.id ? byHostId.get(`${k.host}|${k.id}`) : undefined);
    if (!hit) continue;
    matched += 1;
    // Keep an HTTP verdict that is newer than the report.
    if (l.verdict !== "pending" && l.checked_at && l.checked_at > checkedAt) { skippedFresh += 1; continue; }
    let verdict: "ok" | "broken";
    let note: string;
    if (hit.status === "inactive") { verdict = "broken"; note = `Price2Spy ${reportDate}: inactive URL (the page is gone)`; }
    else if (hit.status === "zero") { verdict = "ok"; note = `Price2Spy ${reportDate}: page opens, no price shown`; }
    else if (hit.status === "price") { verdict = "ok"; note = `Price2Spy ${reportDate}: price seen ${hit.price}`; }
    else continue;
    counts[verdict] += 1;
    const next = nextPassAt();
    const patch = { verdict, note, http_status: null, final_url: null, checked_at: checkedAt, checked_via: "price2spy", fail_count: 0, signal_count: 0, job_id: null, job_at: null, next_check_at: next };
    const key = JSON.stringify(patch);
    if (!updates.has(key)) updates.set(key, { patch, ids: [] });
    updates.get(key)!.ids.push(l.id);
  }
  let updated = 0;
  for (const g of updates.values()) {
    for (const ids of chunk(g.ids, 200)) {
      await rest(`where_to_buy_links?id=in.(${ids.join(",")})`, { method: "PATCH", body: JSON.stringify(g.patch) });
      updated += ids.length;
    }
  }
  return { reportDate, market: body.market ?? null, reportRows: rows.length, matched, updated, keptFresher: skippedFresh, ...counts };
}

// ---------------------------------------------------------------- price2spy xlsx (server side)
// Mirror of src/features/dashboard/lib/p2sReport.js for Deno: the matrix
// report is a plain OOXML workbook, so regex over the sheet XML is enough
// (no DOM here). Cell value + style fill + hyperlink target per cell.
import JSZip from "https://esm.sh/jszip@3.10.1";

const P2S_NOT_SITES = new Set(["product name", "map", "promo price", "targeted price", "sku", "internal id", "category", "brand", "supplier", "my own price is..."]);
const xmlAttr = (tag: string, name: string) => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] ?? null;
const unesc = (t: string) => t.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
const colIdx = (letters: string) => { let n = 0; for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };

async function parseP2sWorkbook(bytes: Uint8Array, fileName: string) {
  const zip = await JSZip.loadAsync(bytes);
  const read = async (p: string) => (zip.file(p) ? await zip.file(p)!.async("string") : "");
  // shared strings
  const ss: string[] = [];
  for (const si of (await read("xl/sharedStrings.xml")).matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    ss.push(unesc([...si[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join("")));
  }
  // styles → fill rgb per cellXfs index
  const styles = await read("xl/styles.xml");
  const fills: (string | null)[] = [];
  for (const f of (styles.match(/<fills[^>]*>([\s\S]*?)<\/fills>/)?.[1] ?? "").matchAll(/<fill>([\s\S]*?)<\/fill>/g)) {
    const rgb = f[1].match(/<fgColor[^>]*rgb="([0-9A-Fa-f]+)"/)?.[1];
    fills.push(rgb ? rgb.slice(-6).toUpperCase() : null);
  }
  const fillOfStyle: (string | null)[] = [];
  for (const xf of (styles.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] ?? "").matchAll(/<xf\b[^>]*>/g)) {
    fillOfStyle.push(fills[Number(xmlAttr(xf[0], "fillId") ?? 0)] ?? null);
  }
  // first sheet + its rels
  const wb = await read("xl/workbook.xml");
  const rId = wb.match(/<sheet\b[^>]*\br:id="([^"]+)"/)?.[1];
  const wbRels = await read("xl/_rels/workbook.xml.rels");
  let sheetPath = "xl/worksheets/sheet1.xml";
  if (rId) {
    const t = wbRels.match(new RegExp(`<Relationship\\b[^>]*Id="${rId}"[^>]*Target="([^"]+)"`))?.[1] ?? wbRels.match(new RegExp(`<Relationship\\b[^>]*Target="([^"]+)"[^>]*Id="${rId}"`))?.[1];
    if (t) sheetPath = t.startsWith("/") ? t.slice(1) : `xl/${t}`;
  }
  const sheet = await read(sheetPath);
  const rels = await read(sheetPath.replace(/worksheets\/([^/]+)$/, "worksheets/_rels/$1.rels"));
  const relTarget: Record<string, string> = {};
  for (const r of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = xmlAttr(r[0], "Id"); const target = xmlAttr(r[0], "Target");
    if (id && target) relTarget[id] = unesc(target);
  }
  const linkOfRef: Record<string, string> = {};
  for (const h of sheet.matchAll(/<hyperlink\b[^>]*>/g)) {
    const ref = xmlAttr(h[0], "ref"); const id = xmlAttr(h[0], "r:id");
    if (ref && id && relTarget[id]) linkOfRef[ref] = relTarget[id];
  }
  // grid
  const grid: Array<Array<{ value: string; fill: string | null; link: string | null } | undefined>> = [];
  for (const row of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const arr: Array<{ value: string; fill: string | null; link: string | null } | undefined> = [];
    for (const c of row[1].matchAll(/<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1]; const inner = c[2] ?? "";
      const ref = xmlAttr(attrs, "r") ?? ""; const m = ref.match(/^([A-Z]+)\d+$/);
      if (!m) continue;
      const type = xmlAttr(attrs, "t") ?? "";
      const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? "";
      const value = type === "s" ? (ss[Number(v)] ?? "") : type === "inlineStr" ? unesc(inner.match(/<t[^>]*>([\s\S]*?)<\/t>/)?.[1] ?? "") : v;
      const style = Number(xmlAttr(attrs, "s") ?? -1);
      arr[colIdx(m[1])] = { value, fill: style >= 0 ? fillOfStyle[style] ?? null : null, link: linkOfRef[ref] ?? null };
    }
    grid.push(arr);
  }
  const headerIdx = grid.findIndex((r) => r.some((c) => c && c.value.trim().toLowerCase() === "product name"));
  if (headerIdx === -1) throw new Error(`${fileName}: header "Product name" not found — not a Price2Spy matrix report`);
  const headers = grid[headerIdx].map((c) => (c?.value ?? "").trim());
  const siteCols = headers.map((h, i) => ({ h, i })).filter(({ h, i }) => i > 0 && h && !P2S_NOT_SITES.has(h.toLowerCase()));
  const rows: Array<{ sku: string; site: string; url: string; price: number | null; status: string }> = [];
  for (let r = headerIdx + 1; r < grid.length; r++) {
    const sku = (grid[r]?.[0]?.value ?? "").trim();
    if (!sku) continue;
    for (const { h, i } of siteCols) {
      const cell = grid[r][i];
      if (!cell?.link) continue;
      const price = Number(cell.value);
      const status = cell.fill === "DFDFDF" ? "inactive" : cell.fill === "F7FAAC" || (Number.isFinite(price) && price === 0) ? "zero" : Number.isFinite(price) && price > 0 ? "price" : "unknown";
      rows.push({ sku, site: h, url: cell.link, price: Number.isFinite(price) ? price : null, status });
    }
  }
  const market = /^canada/i.test(fileName) ? "ca" : /^usa/i.test(fileName) ? "us" : null;
  const reportDate = fileName.match(/(\d{4}-\d{2}-\d{2})/)?.[1] ?? null;
  return { market, reportDate, sites: siteCols.map((s) => s.h), rows };
}

async function logImport(summary: string, metadata: Record<string, unknown>) {
  try {
    await rest("audit_log", { method: "POST", body: JSON.stringify({ actor_id: null, actor_email: null, actor_name: "Price2Spy (Gmail)", action: "import", entity_type: "channel", entity_id: "where_to_buy", target: "price2spy", summary, metadata }) });
  } catch (e) { console.warn("[where-to-buy] audit log failed:", (e as Error).message); }
}

// ---------------------------------------------------------------- auth
// How long a read of one page of each store takes, as people's own "Read
// again" on a product's link measured it: { [retailer]: { ms, n } }, each new
// time weighing two fifths (a store's speed changes; one slow read does not
// take the average over). The product's Where to Buy tab counts the time left
// from it.
const READ_TIMES_KEY = "where_to_buy_read_times";
const READ_TIME_MAX_MS = 30 * 60e3;
async function noteReadTime(retailer: string, took: number) {
  const ms = Math.min(READ_TIME_MAX_MS, Math.max(1000, Math.round(took)));
  const times = (await rest<Array<{ value: Record<string, { ms: number; n: number }> }>>(`app_settings?select=value&key=eq.${READ_TIMES_KEY}`))[0]?.value ?? {};
  const usual = Number(times[retailer]?.ms) || 0;
  const kept = { ms: usual > 0 ? Math.round(usual * 0.6 + ms * 0.4) : ms, n: (Number(times[retailer]?.n) || 0) + 1 };
  await rest("app_settings?on_conflict=key", {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ key: READ_TIMES_KEY, value: { ...times, [retailer]: kept }, updated_at: new Date().toISOString() }),
  });
}

// How the caller is authorized: the cron secret, a signed-in user's JWT, or
// the Gmail script's report key (which may only post reports — the gateway
// adds an anon Authorization header, so the JWT check must really pass).
async function authKind(req: Request): Promise<"cron" | "user" | "p2s" | null> {
  if (CRON_SECRET && req.headers.get("x-cron-secret") === CRON_SECRET) return "cron";
  const auth = req.headers.get("authorization") ?? "";
  if (auth.startsWith("Bearer ")) {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: ANON_KEY || SERVICE_KEY, Authorization: auth } });
    if (r.ok) return "user";
  }
  if (P2S_INBOUND_SECRET && req.headers.get("x-p2s-secret") === P2S_INBOUND_SECRET) return "p2s";
  return null;
}
// What opens store pages at a person's word costs money: the cron, or a
// signed-in admin or editor (profiles.role).
async function maySpend(kind: string, req: Request): Promise<boolean> {
  if (kind === "cron") return true;
  if (kind !== "user") return false;
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: ANON_KEY || SERVICE_KEY, Authorization: req.headers.get("authorization") ?? "" } });
  const id = r.ok ? (await r.json())?.id : null;
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) return false;
  const role = (await rest<Array<{ role: string | null }>>(`profiles?select=role&id=eq.${id}`))[0]?.role;
  return role === "admin" || role === "editor";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const kind = await authKind(req);
    if (!kind) return json({ error: "Unauthorized" }, 401);
    if (!WIX_API_KEY) return json({ error: "Missing WIX_API_KEY secret." }, 500);
    const body = await req.json().catch(() => ({}));
    const mode = body.mode ?? "status";
    if (kind === "p2s" && mode !== "p2s-file") return json({ error: "This key may only post Price2Spy reports" }, 403);
    if (mode === "scan") {
      const now = new Date().toISOString();
      const sites = Array.isArray(body.sites) && body.sites.length ? body.sites.filter((s: string) => SITES.includes(s)) : SITES;
      const pim = await loadPimLinks();
      const sinksDirect = await refreshSinksDirect(pim, now);
      const out = [];
      const failed: { site: string; error: string }[] = [];
      for (const s of sites) {
        try {
          out.push(await scanSite(s, now, pim));
        } catch (err) {
          // Its rows stay as they were (the replace is one transaction), and so
          // do its standard portals and differences; the other sites go on.
          console.error(`[where-to-buy] scan of ${s} failed:`, (err as Error).message);
          failed.push({ site: s, error: (err as Error).message });
        }
      }
      // The PIM owns the section: pages whose Sinks Direct link changed, and
      // pages that show something else than the PIM, are written again.
      await enqueuePublish([...new Set([...sinksDirect.changed, ...out.flatMap((o) => [...o.differsFromPim, ...o.newlyLinked])])]);
      const prev = await readScanState();
      await writeScanState({
        scanned_at: now,
        standard: { ...(prev.standard ?? {}), ...Object.fromEntries(out.map((o) => [o.site, o.standardPortals])) },
        differs: { ...(prev.differs ?? {}), ...Object.fromEntries(out.map((o) => [o.site, o.differsFromPim])) },
      });
      return json({ ok: !failed.length, scanned_at: now, sinksDirect: sinksDirect.counts, sites: out.map(({ differsFromPim, ...o }) => ({ ...o, differsFromPim: differsFromPim.length })), failed });
    }
    if (mode === "sync") {
      // body: { skus } — a product's links were saved in the PIM.
      const skus = Array.isArray(body.skus) ? body.skus.map((s: unknown) => String(s).trim()).filter(Boolean).slice(0, 50) : [];
      if (!skus.length) return json({ error: "skus[] is required" }, 400);
      const rebuilt = await syncSkus(skus);
      const published = await publishSkus(skus, Date.now() + 60000);
      await enqueuePublish(published.filter((r) => r.status === "later").map((r) => r.sku));
      // Check the new addresses now, in the background (a broken one then
      // leaves the pages through the queue).
      const p = check({ skus, dueOnly: true }).catch((e) => console.warn("[where-to-buy] sync check failed:", (e as Error).message));
      // deno-lint-ignore no-explicit-any
      const rt = (globalThis as any).EdgeRuntime;
      if (rt?.waitUntil) rt.waitUntil(p);
      return json({ ok: true, rebuilt, published });
    }
    if (mode === "promo-reread") {
      // The cron fires at 13:10 and 14:10 UTC; the one at 9:10 AM Eastern
      // (EDT or EST) runs.
      if (kind === "cron" && !body.asOf && eastern(new Date()).hour !== 9) return json({ ok: true, skipped: "runs at 9:10 AM Eastern" });
      return json({ ok: true, ...(await promoReread({ asOf: body.asOf, dryRun: body.dryRun === true })) });
    }
    if (mode === "deal-reread") {
      // The cron fires at 11, 12, 19 and 20 UTC; the calls at 7 AM and 3 PM
      // Eastern (EDT or EST) run.
      const hour = eastern(new Date()).hour;
      if (kind === "cron" && !body.asOf && hour !== 7 && hour !== 15) return json({ ok: true, skipped: "runs at 7 AM and 3 PM Eastern" });
      const run = body.run === "morning" || body.run === "afternoon" ? body.run : hour < 12 ? "morning" : "afternoon";
      return json({ ok: true, ...(await dealReread({ asOf: body.asOf, run, dryRun: body.dryRun === true })) });
    }
    if (mode === "problem-reread") {
      // The cron fires at 14:00 and 15:00 UTC from Monday to Friday; the call
      // at 10 AM Eastern (EDT or EST) runs. A dry run only counts.
      const dryRun = body.dryRun === true;
      const e = eastern(new Date());
      if (kind === "cron" && !dryRun && body.force !== true && (e.hour !== PROBLEM_REREAD_HOUR || !PASS_WEEKDAYS.includes(e.weekday))) {
        return json({ ok: true, skipped: "runs at 10 AM Eastern from Monday to Friday" });
      }
      if (!dryRun && !(await maySpend(kind, req))) return json({ error: "Only admins and editors can have the store pages read again" }, 403);
      return json({ ok: true, ...(await problemReread({ dryRun })) });
    }
    if (mode === "daily-reread") {
      // The cron fires at 05:00 and 06:00 UTC every day; the call at 1 AM
      // Eastern (EDT or EST) runs. A dry run only counts ({ asOf } for another
      // day's set); { force: true } runs it at another hour.
      const dryRun = body.dryRun === true;
      if (kind === "cron" && !dryRun && body.force !== true && eastern(new Date()).hour !== PASS_HOUR) {
        return json({ ok: true, skipped: "runs at 1 AM Eastern" });
      }
      if (!dryRun && !(await maySpend(kind, req))) return json({ error: "Only admins and editors can have the store pages read again" }, 403);
      return json({ ok: true, ...(await dailyReread({ dryRun, asOf: dryRun && typeof body.asOf === "string" ? body.asOf : undefined })) });
    }
    if (mode === "midday-reread") {
      // The cron fires at 14:00, 15:00, 18:00 and 19:00 UTC every day; the
      // calls at 10 AM and 2 PM Eastern (EDT or EST) run. A dry run only
      // counts; { force: true } runs it at another hour.
      const dryRun = body.dryRun === true;
      if (kind === "cron" && !dryRun && body.force !== true && !MIDDAY_HOURS.includes(eastern(new Date()).hour)) {
        return json({ ok: true, skipped: "runs at 10 AM and 2 PM Eastern" });
      }
      if (!dryRun && !(await maySpend(kind, req))) return json({ error: "Only admins and editors can have the store pages read again" }, 403);
      return json({ ok: true, ...(await middayReread({ dryRun })) });
    }
    if (mode === "reread") {
      // body: { retailer, skus, since? } — "Read again": on Price Alignment (a
      // store read from its pages) and on the product's Where to Buy tab (any
      // store of the list).
      if (!(await maySpend(kind, req))) return json({ error: "Only admins and editors can have a store page read again" }, 403);
      const retailer = String(body.retailer ?? "");
      const known = [...(PAGE_STORES as Array<{ key: string }>), ...(WTB_RETAILERS as Array<{ key: string }>)].some((s) => s.key === retailer);
      if (!known) return json({ error: "retailer: a store of the Where to Buy list or one read from its pages is required" }, 400);
      const skus = Array.isArray(body.skus) ? [...new Set<string>(body.skus.map((s: unknown) => String(s).trim()).filter(Boolean))].slice(0, REREAD_MAX) : [];
      if (!skus.length) return json({ error: "skus[] is required" }, 400);
      // A store Bright Data reads, with the month's limit reached: said in words, not as a read that never answers.
      if (BD_PASS_RETAILERS.includes(retailer) && (await bdBudgetNow()).stopAsked) {
        return json({ error: "The month's limit of page reads is reached. This store's pages are read again next month." }, 429);
      }
      const result = await check({ skus, retailer });
      const links = result.links ?? [];
      // One product's page, read: how long it took from the person's click
      // (Menards answers over several calls) is that store's time.
      if (skus.length === 1 && links.some((l) => l.kind === "ok" || l.kind === "broken" || l.kind === "soft")) {
        const asked = typeof body.since === "string" ? Date.parse(body.since) : NaN;
        const took = Number.isFinite(asked) && asked <= Date.now() && Date.now() - asked < READ_TIME_MAX_MS ? Date.now() - asked : result.ms;
        await noteReadTime(retailer, took).catch((e) => console.warn("[where-to-buy] read time not kept:", (e as Error).message));
      }
      return json({ ok: true, retailer, checked: result.checked, byKind: result.byKind, ms: result.ms, links });
    }
    if (mode === "suggest") return json({ ok: true, ...(await suggest({ build: body.build === true, dryRun: body.dryRun === true })) });
    // ScraperAPI's credits and today's allowance, and Bright Data's month (reads the accounts; spends nothing).
    if (mode === "budget") {
      await refreshScraperCredits();
      const brightData = await bdBudgetNow({ fresh: body.fresh === true });
      return json({ ok: true, credits: scraperApi.credits, floor: scraperApi.floor, usable_today: Math.max(0, scraperApi.credits - scraperApi.floor), budget: scraperApi.budget, brightData });
    }
    // How whole today's read is, store by store (reads only).
    if (mode === "pass-report") {
      await bdBudgetNow();
      return json({ ok: true, ...(await passReport()) });
    }
    // The publish queue on its own (cron every 5 minutes): a check call that
    // spends its whole budget on pages leaves no time to write the Stylish
    // pages (the queue barely moved on 2026-10-20 once the checks ran 20 pages
    // at a time).
    if (mode === "publish") return json({ ok: true, published: await drainPublishQueue(Date.now() + BATCH_MS) });
    if (mode === "p2s") return json({ ok: true, ...(await applyPrice2Spy(body)) });
    if (mode === "p2s-file") {
      // body: { files: [{ name, base64 }] } (or a single { name, base64 })
      const files: Array<{ name: string; base64: string }> = Array.isArray(body.files) ? body.files : body.name && body.base64 ? [{ name: body.name, base64: body.base64 }] : [];
      if (!files.length) return json({ error: "files[] with { name, base64 } is required" }, 400);
      const results = [];
      for (const f of files) {
        try {
          const bytes = Uint8Array.from(atob(String(f.base64).replace(/\s+/g, "")), (c) => c.charCodeAt(0));
          const parsed = await parseP2sWorkbook(bytes, String(f.name ?? ""));
          const r = await applyPrice2Spy({ rows: parsed.rows, reportDate: parsed.reportDate, market: parsed.market });
          await logImport(`Price2Spy report ${f.name}: ${r.matched} links matched, ${r.ok} ok, ${r.broken} broken`, { ...r, file: f.name, via: "gmail" });
          results.push({ file: f.name, ...r });
        } catch (e) {
          results.push({ file: f.name, error: (e as Error).message });
        }
      }
      return json({ ok: true, results });
    }
    if (mode === "check") {
      const skus = Array.isArray(body.skus) ? body.skus.map((s: unknown) => String(s).trim()).filter(Boolean).slice(0, 20) : undefined;
      const lane: Lane = body.lane === "b" ? "b" : "a";
      const result = await check({ limit: body.limit, skus, lane });
      if (typeof body.chain === "number" && result.morePending && result.checked > 0) chainNext(body.chain, lane);
      return json({ ok: true, chain: body.chain ?? null, ...result });
    }
    return json({ ok: true, ...(await status()) });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[where-to-buy-audit] FAILED:", message);
    return json({ error: message }, 500);
  }
});
