// Amazon.ca / Amazon.com product pages (/dp/<ASIN>) for the Where to Buy audit. The MAIN product's data:
//   - "Product details" rows (<th class="… prodDetSectionEntry">Model Number</th><td>S-611W</td>, or detail bullets);
//     "Included Components" names other SKUs (A-02 Colander…) and is never read.
//   - The price block under the title (price to pay, struck-through List Price / Was), the buy box (shown ASIN,
//     currencyCode, seller, coupon) and the twister (options: ASIN + size / color label). Carousels are never read.
import { decode, money, uniq, currencyOfMarket } from './common.js';

// Text of an HTML fragment, without tags, Amazon's &lrm; / &rlm; marks or extra spaces.
const clean = (s) => decode(String(s ?? '').replace(/<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>|&(?:lrm|rlm);/g, ' '))
  .replace(/[\u200e\u200f\u00a0\u202f]/g, ' ').replace(/\s+/g, ' ').trim();

// One block of the page: from <div id="…"> to the next "…_feature_div" block (at most `max` characters).
function block(html, id, max = 15000) {
  const i = html.indexOf(`<div id="${id}"`);
  const end = i < 0 ? -1 : html.slice(i + 12 + id.length, i + max).search(/<div id="[^"]*_feature_div"/);
  return i < 0 ? '' : html.slice(i, end < 0 ? i + max : i + 12 + id.length + end);
}

// The first amount of a text ("$749.00 with 5 percent savings" → 749, "749,00 $" → 749).
const firstAmount = (t) => money(String(t ?? '').match(/\d[\d.,\s]*\d|\d/)?.[0]);

// An Amazon price span: its screen-reader text, else the visible whole + fraction, else its aria-hidden text.
function priceSpan(fragment) {
  const off = clean(fragment.match(/<span class="a-offscreen">([^<]*)</)?.[1]);
  if (/\d/.test(off)) return { amount: firstAmount(off), text: off };
  const whole = fragment.match(/<span class="a-price-whole">([^<]*)/)?.[1]?.replace(/\D/g, '');
  if (whole) {
    const symbol = clean(fragment.match(/<span class="a-price-symbol">([^<]*)/)?.[1]);
    return { amount: money(`${whole}.${fragment.match(/<span class="a-price-fraction">(\d+)/)?.[1] ?? '00'}`), text: `${symbol}${whole}` };
  }
  const hidden = clean(fragment.match(/<span aria-hidden="true">([^<]*\d[^<]*)</)?.[1]);
  return hidden ? { amount: firstAmount(hidden), text: hidden } : null;
}

// The price block: what the shopper pays now and the struck-through price next to it. A range
// ("$120.00 - $150.00", no option chosen) is no price.
function corePrice(html) {
  for (const id of ['corePriceDisplay_desktop_feature_div', 'corePrice_desktop', 'corePrice_feature_div']) {
    const b = block(html, id);
    if (/a-price-range/.test(b)) return null;
    const at = b.search(/class="a-price[^"]*\b(?:priceToPay|apex-pricetopay-value|apexPriceToPay)\b/);
    const label = clean(b.match(/id="apex-pricetopay-accessibility-label"[^>]*>([^<]*)/)?.[1]);
    const pay = (at >= 0 ? priceSpan(b.slice(at, at + 800)) : null) ?? (/\d/.test(label) ? { amount: firstAmount(label), text: label } : null);
    if (!pay?.amount) continue;
    const strike = b.search(/<span class="a-price a-text-price[^"]*"[^>]*data-a-strike="true"/);
    const was = strike >= 0 ? priceSpan(b.slice(strike, strike + 600)) : null;
    return { ...pay, was: was?.amount > pay.amount ? was.amount : null, block: id };
  }
  return null;
}

// "$" is the market's dollar (CAD on amazon.ca, USD on amazon.com); another currency shown is returned as is.
const CODE = /\b(CAD|USD|EUR|GBP|MXN|AUD|JPY|CNY|INR|BRL|SEK|PLN|TRY|AED|SAR|SGD|EGP)\b/;
const currencyOf = (text, cartCode, market) => {
  const s = String(text ?? '').toUpperCase();
  return /CDN\$|CA\$|C\$/.test(s) ? 'CAD' : /US\$/.test(s) ? 'USD'
    : s.match(CODE)?.[1] ?? (/€/.test(s) ? 'EUR' : /£/.test(s) ? 'GBP' : null) ?? cartCode ?? currencyOfMarket(market);
};

// Label / value rows of the "Product details" tables and of the detail bullets ("Label \u200f:\u200e" in bold).
function detailRows(html) {
  const rows = [...html.matchAll(/<th[^>]*\bprodDetSectionEntry\b[^>]*>([\s\S]*?)<\/th>\s*<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => [clean(m[1]), clean(m[2])]);
  for (const m of html.matchAll(/<span class="a-text-bold">([^<]{1,80})<\/span>\s*<span[^>]*>([^<]{1,120})<\/span>/g)) {
    if (/:$/.test(clean(m[1]))) rows.push([clean(m[1]).replace(/\s*:$/, ''), clean(m[2])]);
  }
  return rows;
}
// Model / part number labels in English, French (amazon.ca in French) and Spanish (amazon.com en español).
const ID_LABEL = /^(?:item model number|model number|manufacturer part number|item part number|part number|num[ée]ro (?:du |de )?mod[èe]le(?: de l['’]article)?|r[ée]f[ée]rence (?:du )?fabricant|num[ée]ro de (?:pi[èe]ce|r[ée]f[ée]rence)(?: du fabricant)?|n[úu]mero de (?:modelo|pieza)(?: del (?:producto|fabricante))?)$/i;
// Not a model number: "N/A"…, or a UUID (Amazon.ca's A-801B listing has "Model Number 054a7ded-a4bd-…").
const NO_VALUE = /^(?:n\/?a|none|no|does not apply|not applicable|-|0)$|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/i;
// A twister label that is itself a model number (most labels are sizes or colors: "30\"x19\" Single Bowl").
const MODEL_LIKE = /^[A-Z]{1,3}-?\d{2,4}[A-Z]{0,5}(?:-\d)?$/;

function readAmazon(html, url) {
  html = String(html ?? '');
  if (/validateCaptcha|Enter the characters you see below/i.test(html)) return null; // bot page ("Amazon.ca", "Continue shopping")
  if (!/id="productTitle"/.test(html)) return null; // "Page Not Found" (404 dog page), search, home page
  const host = String(url ?? '').match(/^https?:\/\/([^/?#]+)/i)?.[1] ?? html.match(/<link rel="canonical" href="https?:\/\/([^/"]+)/i)?.[1] ?? '';
  const market = /(?:^|\.)amazon\.ca$/i.test(host) ? 'ca' : /(?:^|\.)amazon\.com$/i.test(host) ? 'us' : null;

  const rows = detailRows(html);
  const ids = uniq(rows.filter(([k, v]) => ID_LABEL.test(k) && !NO_VALUE.test(v) && v.length <= 40).map(([, v]) => v));
  // The ASIN on show: an old ASIN can open another one (twister "landingAsin" ≠ "currentAsin").
  const itemId = html.match(/<input type="hidden" id="ASIN" name="ASIN" value="([A-Z0-9]{10})"/)?.[1]
    ?? rows.find(([k]) => k === 'ASIN')?.[1] ?? html.match(/"currentAsin"\s*:\s*"([A-Z0-9]{10})"/)?.[1]
    ?? html.match(/<link rel="canonical" href="[^"]*\/dp\/([A-Z0-9]{10})/)?.[1] ?? String(url ?? '').match(/\/dp\/([A-Z0-9]{10})/i)?.[1] ?? null;

  // The item the link asked for, when the page is on another one. Amazon moves a shopper who asks for an option
  // it cannot sell now (no offer, no stock) to another option of the same listing: the page's data keeps both
  // — "landingAsin" the one asked for, "currentAsin" the one on show — and takes the one asked for out of the
  // choices. So the page is a sibling's, not a wrong link: K-131GR's Amazon.ca link read K-131G on two passes
  // and was called Broken, then showed K-131GR again, in stock (user, 2026-11-24). Checked that day on three
  // live pages (S-301G → S-300XG, C430L → C432L, S-612WN → S-610W) and on K-131GR's, where both are the same.
  const asked = String(url ?? '').match(/\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})(?![A-Z0-9])/i)?.[1]?.toUpperCase() ?? null;
  const landing = html.match(/"landingAsin"\s*:\s*"([A-Z0-9]{10})"/)?.[1] ?? null;
  const movedFrom = asked && itemId && landing === asked && itemId !== asked ? asked : null;

  // Options: the twister's other ASINs; a label is kept in `options` only when it is a model number.
  let twister = {};
  try { twister = JSON.parse(html.match(/"dimensionValuesDisplayData"\s*:\s*(\{[^{}]*\})/)?.[1] ?? '{}'); } catch { /* none */ }
  const others = Object.entries(twister).filter(([asin]) => asin !== itemId);
  const options = uniq(others.flatMap(([, labels]) => [].concat(labels)).filter((l) => MODEL_LIKE.test(String(l).trim())));

  // Price: the block under the title; the add-to-cart form names its currency.
  const core = corePrice(html);
  const cartCode = html.match(/name="items\[0\.base\]\[customerVisiblePrice\]\[currencyCode\]" value="([A-Z]{3})"/)?.[1] ?? null;
  // Availability: the line under the price, or the "Currently unavailable" buy box. No featured offer → null.
  const avail = clean(block(html, 'availability', 5000)) + ' ' + clean(block(html, 'outOfStockBuyBox_feature_div', 4000));
  const inStock = /currently unavailable|temporarily out of stock|out of stock|in stock soon|actuellement indisponible|rupture de stock|no disponible|agotado/i.test(avail) ? false
    : /in stock|en stock|ships within|usually ships|available to ship|disponible|en existencia/i.test(avail) ? true
    : core && /id="add-to-cart-button"/.test(html) ? true : null;

  // A coupon to clip under the price ("Apply 5% coupon", "Apply $10 coupon"): the shopper pays less at checkout.
  const couponText = clean(block(html, 'promoPriceBlockMessage_feature_div', 30000).match(/couponLabelText"[^>]*>([^<]*)/)?.[1]);
  const coupon = couponText.match(/(\d+(?:[.,]\d+)?)\s*%/)?.[1]?.replace(',', '.').concat('%') ?? (firstAmount(couponText) ? `$${firstAmount(couponText)}` : null);
  const seller = clean(html.match(/offer-display-feature-name="desktop-merchant-info"[\s\S]{0,2500}?offer-display-feature-text-message">([\s\S]*?)<\/span>/)?.[1])
    || clean(html.match(/id=['"]sellerProfileTriggerId['"][^>]*>([^<]*)/)?.[1]) || null;
  // The header's delivery place ("Delivering to Toronto M5A" / "Deliver to | Canada"). A place without the market's
  // ZIP / postal code is an exit in another country: amazon.com then hides the buy box ("See All Buying Options").
  const line1 = clean(html.match(/id="glow-ingress-line1"[^>]*>([^<]*)/)?.[1]);
  const DELIVER = /^(?:delivering to|livraison à|enviar a|entregar en)\s+/i;
  const deliverTo = (DELIVER.test(line1) ? line1.replace(DELIVER, '') : clean(html.match(/id="glow-ingress-line2"[^>]*>([^<]*)/)?.[1])) || null;
  const foreignExit = !deliverTo || !market ? null
    : market === 'us' ? !/\b\d{5}\b|United States|USA/i.test(deliverTo) : !/\b[A-Z]\d[A-Z]\b|Canada/i.test(deliverTo);

  // The Buy Box (user, 2026-12-03: a page without a featured offer is a LOST BUY BOX). Amazon then draws its
  // "unqualified" buy box — the button "See All Buying Options" (id buybox-see-all-buying-choices) where Add to
  // Cart would be — with the offers behind it; a product nobody can sell draws "Currently unavailable" (id
  // outOfStock) and no such button. The words "No featured offers available" are on both pages (the quick-view
  // summary), so they tell nothing apart. A visitor outside the store's country gets that same button for another
  // reason (the offers do not ship there): only a page read from inside the country can say.
  //   true = lost · false = not lost (its featured offer is there, or nobody can sell it) · null = this copy cannot tell
  //
  // BUY USED (user, the same day: "es otro estatus como el buy box"): the offer Amazon features is a USED unit.
  // The page then draws its "used only" buy box (id usedOnlyBuybox: "Buy Used: $50.99", the unit's condition in
  // bold, "Sold by Warehouse Deals", its own Add to Cart with the id add-to-cart-button-ubb) and no Add to Cart
  // of a new offer; the price under the title is that unit's. A buy box that offers both ("Buy new" / "Buy
  // used" rows) features the new one and has no such box. Read by its ids, never by the words. Seen 2026-12-03
  // on P-208's Amazon.ca page (B08RRV65RS: Used: Very Good, Warehouse Deals, fulfilled by Amazon, $50.99).
  //   { condition, seller, shipsFrom } = the featured offer is a used unit · null = it is not, or cannot tell
  // (The box holds blocks of its own — the delivery ones —, so it is cut by length, not at the next block.)
  const usedAt = html.indexOf('<div id="usedOnlyBuybox"');
  const usedBox = usedAt < 0 ? '' : html.slice(usedAt, usedAt + 9000);
  const buyUsed = usedBox && !/id="add-to-cart-button"/.test(html) ? {
    // The unit's condition is the bold line over its "Details" link ("Used: Very Good").
    condition: clean(usedBox.match(/<strong>\s*([^<]{3,60}?)\s*<\/strong>(?=[\s\S]{0,900}?id="usedItemConditionInfoLink")/)?.[1]) || null,
    seller: clean(usedBox.match(/id=['"]sellerProfileTriggerId['"][^>]*>([^<]*)/)?.[1]) || null,
    shipsFrom: /id="SSOFpopoverLink_ubb"/.test(usedBox) ? 'Amazon' : null,
  } : null;
  // A featured offer on the page — a new one with its price and Add to Cart, or that used unit — is no lost
  // Buy Box wherever the visitor is; only "lost" needs a visitor inside the store's country.
  const featured = Boolean(buyUsed) || (Boolean(core) && /id="add-to-cart-button"/.test(html));
  const buyBoxLost = featured ? false
    : foreignExit !== false ? null
    : inStock === false ? false
    : !core && /id="buybox-see-all-buying-choices"/.test(html) ? true : null;

  // Each option is an ASIN of its own: amazon.<market>/dp/<ASIN>, named by its twister labels.
  const site = market === 'ca' ? 'https://www.amazon.ca' : market === 'us' ? 'https://www.amazon.com' : null;
  const optionLinks = site ? others.filter(([asin]) => /^[A-Z0-9]{10}$/.test(asin)).map(([asin, labels]) => {
    const names = [].concat(labels).map((l) => String(l).trim()).filter(Boolean);
    return { model: names.find((l) => MODEL_LIKE.test(l)) ?? null, name: names.join(' / ') || null, itemId: asin, url: `${site}/dp/${asin}` };
  }) : [];
  return {
    ids, options, optionLinks, price: core?.amount ?? null, wasPrice: core?.was ?? null, currency: core ? currencyOf(core.text, cartCode, market) : null,
    inStock, itemId, movedFrom, source: ['details', core && `price:${core.block}`].filter(Boolean).join('+'),
    // Extra fields (not in the PageRead contract): the other options' ASINs, coupon, buy box seller, delivery place.
    optionItemIds: others.map(([asin]) => asin), coupon, seller, deliverTo, foreignExit, buyBoxLost, buyUsed,
  };
}

// ---------------------------------------------------------------- the offers behind "See All Buying Options"
// Amazon's "all offers" panel (the address is buyBox.js amazonOffersUrl): the featured offer, when there is
// one, in <div id="aod-pinned-offer"> — empty on a page that lost its Buy Box — and every other offer in a
// <div id="aod-offer">. Each offer: its price (the price-to-pay span), the delivery charge the panel names
// (data-csa-c-delivery-price: "$15", "FREE" — the first of the block; the second is the faster delivery), who
// ships it (aod-offer-shipsFrom) and who sells it (aod-offer-soldBy: a link for a seller, plain text for
// Amazon), and its condition (aod-offer-heading). Read by ids, never by words: the panel comes in English,
// French or Spanish. Checked 2026-12-03 on twelve saved panels of Amazon.ca and Amazon.com.
//   → [{ price, currency, delivery, seller, ships_from, condition, featured }], or null when the text is not
//     that panel (a bot page, "Page Not Found").
export function readAmazonOffers(html, url) {
  html = String(html ?? '');
  if (/validateCaptcha|Enter the characters you see below/i.test(html)) return null;
  if (!/id="aod-pinned-offer"|id="aod-offer"|id="aod-offer-list"/.test(html)) return null;
  const host = String(url ?? '').match(/^https?:\/\/([^/?#]+)/i)?.[1] ?? '';
  const market = /(?:^|\.)amazon\.ca$/i.test(host) ? 'ca' : /(?:^|\.)amazon\.com$/i.test(host) ? 'us' : null;
  const starts = [...html.matchAll(/<div[^>]*\bid="(aod-pinned-offer|aod-offer)"/g)].map((m) => ({ at: m.index, featured: m[1] === 'aod-pinned-offer' }));
  const part = (b, id, max) => { const i = b.indexOf(`id="${id}"`); return i < 0 ? '' : b.slice(i, i + max); };
  const offers = [];
  starts.forEach((s, i) => {
    const b = html.slice(s.at, starts[i + 1]?.at ?? s.at + 80000);
    const priceAt = b.search(/id="aod-price-\d+"/);
    const pay = priceAt < 0 ? null : (() => {
      const seg = b.slice(priceAt, priceAt + 8000);
      const at = seg.search(/class="a-price[^"]*\b(?:priceToPay|apex-pricetopay-value|apexPriceToPay)\b/);
      return priceSpan(at >= 0 ? seg.slice(at, at + 800) : seg);
    })();
    if (!pay?.amount) return; // the empty featured slot of a lost Buy Box
    const deliveryText = clean(b.match(/data-csa-c-delivery-price="([^"]*)"/)?.[1]);
    const delivery = /\d/.test(deliveryText) ? firstAmount(deliveryText) : /free|gratis|gratuit/i.test(deliveryText) ? 0 : null;
    const sold = part(b, 'aod-offer-soldBy', 2500);
    const seller = clean(sold.match(/<a[^>]*class="a-size-small a-link-normal"[^>]*>([\s\S]*?)<\/a>/)?.[1])
      || clean(sold.match(/<span class="a-size-small a-color-base">([\s\S]*?)<\/span>/)?.[1]) || null;
    const shipsFrom = clean(part(b, 'aod-offer-shipsFrom', 1500).match(/<span class="a-size-small a-color-base">([\s\S]*?)<\/span>/)?.[1]) || null;
    const condition = clean(part(b, 'aod-offer-heading', 600).match(/<span class="a-size-base a-text-bold">([\s\S]*?)<\/span>/)?.[1]) || null;
    offers.push({
      price: pay.amount,
      currency: currencyOf(pay.text, null, market),
      delivery,
      seller: seller ? seller.slice(0, 80) : null,
      ships_from: shipsFrom ? shipsFrom.slice(0, 80) : null,
      condition: condition ? condition.slice(0, 40) : null,
      featured: s.featured,
    });
  });
  return offers.slice(0, 20);
}

export const readers = { amazon_ca: readAmazon, amazon_us: readAmazon };
