// Page readers for Lowe's USA and Rona (Where to Buy audit + Price Alignment).
// Plain JavaScript, regex / JSON parsing only: runs unchanged in Node and Deno.
import { meta, money, uniq, jsonLdProducts, jsonLdOffer } from './common.js';
import { ronaRecord } from './reviews.js';

// ── Lowe's USA ── lowes.com/pd/<slug>/<product id>
// The server writes the whole page state as window['__PRELOADED_STATE__'] = {…}. The MAIN product is
// productDetails[productId]:
//   product.modelId      "Model #" as Lowe's shows it. The sink listings with product ids 5015750xxx
//                        (Item #66008xx) carry a trailing "1" in Lowe's own record: S-310G1, S-501XG1,
//                        S-611W1 are S-310G, S-501XG, S-611W (Lowe's was-price = the PIM's MAP USD)
//   product.itemNumber   "Item #" (Lowe's own id; the URL ends with the other one, omniItemId)
//   product.barcode      the UPC (page data only)
//   product.status / isArchived / isOOS   a removed listing keeps its page ("This item is no longer sold
//                                         on Lowes.com") without a price
//   mfePrice.price       the price block the page draws: additionalData.sellingPrice = now,
//                        wasPrice (displayType "WAS") = the struck-through price of a promotion
// Not read: associatedServices (protection plans with their own item #s), LACOfferPromotion /
// financePromotions (the 5% Lowe's card price), the carousels, and productVariantsV3 (the size / finish
// selector names the other options only by Lowe's product id, never by model).
// A dead product answers "404 File Not Found - Lowe's" with no state → null.
function lowesState(html) {
  for (const m of html.matchAll(/__PRELOADED_STATE__['"]?\]?\s*=\s*/g)) {
    const start = m.index + m[0].length;
    const end = html.indexOf('</script>', start);
    try {
      const state = JSON.parse(html.slice(start, end).trim().replace(/;$/, ''));
      if (state?.productDetails) return state;
    } catch { /* not this one */ }
  }
  return null;
}

function readLowes(page, url) {
  const html = String(page ?? '');
  const state = lowesState(html);
  const details = state?.productDetails ?? {};
  const urlId = String(url ?? '').match(/\/(\d{6,})(?:[?#]|$)/)?.[1];
  const d = details[state?.productId] ?? details[urlId] ?? Object.values(details)[0];
  const p = d?.product;
  if (!p?.modelId && !p?.itemNumber) return null;

  // A removed / archived listing: the page shows the product but sells nothing and draws no price.
  const gone = p.status === 'REMOVED' || p.isArchived === true;

  // Price block: what the page draws, then the pricing row behind it.
  const ui = d.mfePrice?.price;
  const add = ui?.additionalData ?? {};
  const rows = ui?.pricingDataList ?? d.location?.price?.pricingDataList ?? [];
  const row = rows.find((r) => r?.usageType === 'SELLING') ?? rows[0] ?? {};
  let price = money(add.sellingPrice ?? row.finalPrice);
  let wasPrice = money(add.wasPrice ?? (row.displayType === 'WAS' ? row.basePrice : null));
  if (wasPrice !== null && price !== null && wasPrice <= price) wasPrice = null;

  // JSON-LD Product (when present) repeats the price and gives the currency.
  const ld = jsonLdOffer(jsonLdProducts(html).find((x) => String(x?.sku ?? '') === String(p.omniItemId ?? '')));
  if (price === null && !gone) price = ld?.price ?? null;
  if (gone) { price = null; wasPrice = null; }

  return {
    ids: uniq([p.modelId, p.sellableModelNumber, p.barcode]),
    options: [],
    price,
    wasPrice,
    currency: ld?.currency ?? 'USD', // lowes.com sells in USD only
    inStock: gone ? false : typeof p.isOOS === 'boolean' ? !p.isOOS : (ld?.inStock ?? null),
    itemId: p.itemNumber ? String(p.itemNumber) : null,
    source: 'preloaded-state',
    // The audit calls such a link Broken: the page is there, but Lowe's no longer sells the product.
    ...(gone ? { gone: true, note: 'Lowe\'s no longer sells it ("This item is no longer sold on Lowes.com")' } : {}),
  };
}

// ── Rona ── rona.ca/en/product/<slug>-<article #> (French: rona.ca/fr/produit/…)
// <script type="application/json" id="js-product-ddo"> is the MAIN product's own record:
//   partNumber              the Rona article # ("Article #332101795"; also the end of the URL)
//   manufacturerPartNumber  "Model #" (our SKU)
//   effectivePrice          what a shopper pays now; regularPrice = the struck-through price of a promotion
//                           ("Save $37 until Oct 21st, 2026"; rebateAmout = the difference)
// The microdata of the same product (itemprop mpn / sku / price / priceCurrency) repeats it, the main price
// snippet (<!-- BEGIN RonaProdDetailPriceSnippet.jsp -->) draws it, and the data layer gives the online
// stock: ddo_productOnlineAvail_obj_<id>["availabilityStatus"] = 'yes' | 'no' (hidden input
// inventoryi-parcel = the units). The sentence "This item is not currently available for immediate
// purchase…" is a hidden infobox on EVERY page, not a status.
// The carousels ("customers also viewed", "similar products") draw their own article #s and price-box
// prices outside that record — never read. The wishlist's "unitPrice" is the REGULAR price: not read.
// A dead product answers HTTP 404 "RONA - Erreur générique" / "Oupelay! Erreur 404" without a record → null.
// Since 2026-11 Rona serves a NEW page to part of its visitors (a Next.js page, no js-product-ddo; the
// first reading that came back empty is of 2026-11-13, and on 11-16 half of Rona's links read as
// nothing). The product's own record there gives its model #, article # and GTIN (ronaRecord in
// reviews.js) — and THE PRICE IS NOT IN THE PAGE: it is drawn after loading, and the only prices in the
// HTML are the carousels' (never read). The page asks Rona's own item service for them — ronaService
// below, which the Where to Buy check asks too (one more request) — so this reading has no price of its
// own: `source: 'next-flight'` with a note, until the service's answer is joined to it
// (pageProduct.js withRonaService).
function readRonaNext(html) {
  const rec = ronaRecord(html);
  if (!rec) return null;
  return {
    ids: uniq([rec.mpn]), gtins: uniq([rec.gtin]), options: [], price: null, wasPrice: null, currency: 'CAD', inStock: null,
    itemId: String(rec.sku), source: 'next-flight', note: "Rona's new page draws its price after loading: the price was not read",
  };
}

// Rona's item service — what its new page asks for the price and the stock of a product (found in the
// page's scripts, 2026-11-16: API_ROUTES root "/v2/api"):
//   GET /v2/api/services/item/availability/productId?id=<article #>&locale=en&storeId=<store>
//   → { isBuyable, isOnlineExclusive, inventory: { isAvailable, quantity, leadTime },
//       price: { finalPrice = paid now, basePrice = the regular price (only while on sale),
//                displayType, promoEndDateString… } }
// It wants a real store: none answers 400 "Missing or invalid params", the site's own 10151 a 500, an
// unknown article a 500. RONA+ Cambridge (83224, five km from our warehouse) is the one asked; our
// products are online-exclusive parcel items and B-101C read the same at Vancouver (83704). Through
// Bright Data's Web Unlocker it answers in ~8 s. Checked that day against what the OLD page had read
// the same morning: A-04 82, A-801C 19 (sold out on both), K130SK147S 367, ST-06 41, B-101C 290 was 308.
export const RONA_STORE = '83224';
export const ronaServiceUrl = (article) => `https://www.rona.ca/v2/api/services/item/availability/productId?id=${encodeURIComponent(String(article))}&locale=en&storeId=${RONA_STORE}`;
/** The service's answer as { price, wasPrice, inStock }, or null when it is not an answer with a price. */
export function ronaService(body) {
  let j;
  try { j = typeof body === 'string' ? JSON.parse(body) : body; } catch { return null; }
  const price = money(j?.price?.finalPrice);
  if (price === null) return null;
  const base = money(j.price.basePrice);
  return {
    price,
    wasPrice: base !== null && base > price ? base : null,
    inStock: typeof j.inventory?.isAvailable === 'boolean' ? j.inventory.isAvailable : null,
  };
}

// The item service's other route — the product's own record (in the same API_ROUTES list of the page's
// scripts; first asked on 2026-12-02, when Rona's product pages had stopped opening through any service):
//   GET /v2/api/services/item/base-info?sku=<article #>&language=en&responseGroup=small
//   → { itemNotFound, product: { modelId = "Model #" (our SKU), itemNumber = the article #, barcode = its
//       GTIN, rating, reviewCount (strings; "0.0" and "0" = nobody reviewed it), isBuyable, isPublished
//       ("Y" / "N"), pdURL = pdUrlEn and pdUrlFr = the path of its page, brand, description = its name … } }
// Through the unlocker it answers like the availability route (8–59 s that day, one request in four
// failing and answering when asked again). Checked on 30 products: the model was our SKU, the barcode
// our UPC, the article and the page's path the link's own on every one; the rating and the count were
// the page's of two days before or a review off (S-642WK 4.98 of 53 against 5.0 of 55).
// isPublished and isBuyable are NOT the stock, and are not read: every product was buyable "Y", sold
// out or not, and published "N" came on 7 products, all of them sold out for a while (A-801B / C / N,
// A-802B, A-908, A-900RD, S-403G) whose PAGE the check had opened two days before, with its price and
// its sold-out notice. The stock is the availability route's (it said sold out for the seven).
// An article that does not exist answers 500 — no body through the unlocker, so it reads as no answer,
// never as gone.
export const ronaInfoUrl = (article) => `https://www.rona.ca/v2/api/services/item/base-info?sku=${encodeURIComponent(String(article))}&language=en&responseGroup=small`;
/** That route's answer as { model, article, gtin, rating, reviewCount, paths }, or null when it does not describe a product. */
export function ronaInfo(body) {
  let j;
  try { j = typeof body === 'string' ? JSON.parse(body) : body; } catch { return null; }
  const p = j?.product;
  if (!p || typeof p !== 'object' || Array.isArray(p) || j.itemNotFound === true) return null;
  const model = typeof p.modelId === 'string' ? p.modelId.trim() : '';
  const article = typeof p.itemNumber === 'string' || typeof p.itemNumber === 'number' ? String(p.itemNumber).trim() : '';
  if (!model || !/^\d{6,10}$/.test(article)) return null;
  return {
    model, article,
    gtin: typeof p.barcode === 'string' || typeof p.barcode === 'number' ? String(p.barcode).trim() : null,
    rating: p.rating ?? null, reviewCount: p.reviewCount ?? null,
    paths: uniq([p.pdURL, p.pdUrlEn, p.pdUrlFr].filter((x) => typeof x === 'string' && x.startsWith('/'))),
  };
}

function readRona(page) {
  const html = String(page ?? '');
  const m = html.match(/<script[^>]*id=["']js-product-ddo["'][^>]*>([\s\S]*?)<\/script>/i);
  let ddo = null;
  try { ddo = m ? JSON.parse(m[1]) : null; } catch { /* broken record: fall back on the microdata */ }
  const model = ddo?.manufacturerPartNumber ?? meta(html, 'mpn') ?? html.match(/\["manufacturerNumber"\]\s*=\s*"([^"]*)"/)?.[1];
  const article = ddo?.partNumber ?? meta(html, 'sku') ?? html.match(/\["articleNumber"\]\s*=\s*"([^"]*)"/)?.[1];
  if (!model && !article) return readRonaNext(html);

  const snippet = html.match(/BEGIN RonaProdDetailPriceSnippet\.jsp([\s\S]*?)END RonaProdDetailPriceSnippet\.jsp/)?.[1] ?? '';
  const price = money(ddo?.effectivePrice ?? meta(html, 'price'));
  const regular = money(ddo?.regularPrice ?? snippet.match(/price-box__regularPrice[^>]*>\s*([^<]+)</)?.[1]);
  const online = html.match(/ddo_productOnlineAvail_obj_\d+\["availabilityStatus"\]\s*=\s*'([^']*)'/)?.[1];
  const units = html.match(/<input id="inventoryi-parcel" type="hidden" value="(\d+)"/)?.[1];

  return {
    ids: uniq([model]),
    options: [],
    price,
    wasPrice: regular !== null && price !== null && regular > price ? regular : null,
    currency: (meta(html, 'priceCurrency') ?? 'CAD').toUpperCase(), // rona.ca sells in CAD only
    inStock: online === 'yes' ? true : online === 'no' ? false : units !== undefined ? Number(units) > 0 : null,
    itemId: article ? String(article) : null,
    source: ddo ? 'product-ddo' : 'microdata',
  };
}

export const readers = {
  lowes_us: readLowes,
  rona: readRona,
};
