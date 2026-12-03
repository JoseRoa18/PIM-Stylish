// Amazon's Buy Box, as the PIM keeps it (user, 2026-12-03: "esos productos en
// Amazon sin precio que dice no featured offers available son Buy Box
// perdidos" — and "See all buying options para poder ver los buy box").
//
// An Amazon page of our product that shows no featured offer — "See All
// Buying Options" where Add to Cart would be — is a LOST BUY BOX: the listing
// is live and the offers are behind that button, but none of them is the one
// Amazon features. The Where to Buy check reads that list (one more request
// for such a page) and keeps it on the link: where_to_buy_links.buy_box =
//   { lost: true, offers: [{ price, currency, delivery, seller, ships_from, condition }] }
// `offers` is null when the list could not be read that time; the column is
// null for a page with its featured offer, and for every other store.
//
// BUY USED (user, the same day: "hay otra situación, y es el buy used … eso
// es otro estatus como el buy box … el estatus prácticamente es buy used,
// igual que el estatus de los buy box lost es buy box lost"). The page HAS a
// featured offer, and it is a USED unit — Amazon's "Buy Used" box, most often
// Warehouse Deals' — so the price the page shows is that unit's, normally far
// under ours. The same column says it, in a shape of its own:
//   { used: true, condition, seller, ships_from }
// The price of such a page is the page's own (where_to_buy_links.price) and
// is compared like any other; the mark says why it is what it is.
//
// Plain data in, plain data out: the page reader, the check, the Price
// Alignment report and the screens all read the same shape from here.

/** The address of the offers list behind "See All Buying Options" for an Amazon product page. */
export function amazonOffersUrl(pageUrl, itemId) {
  const host = String(pageUrl ?? '').match(/^https?:\/\/([^/?#]+)/i)?.[1] ?? '';
  const asin = String(itemId ?? '').toUpperCase();
  if (!/(?:^|\.)amazon\.(?:ca|com)$/i.test(host) || !/^[A-Z0-9]{10}$/.test(asin)) return null;
  return `https://${host}/gp/product/ajax/aodAjaxMain/ref=dp_aod_ALL_mbc?asin=${asin}&pc=dp&experienceId=aodAjaxMain`;
}

/** True when a link's reading (a where_to_buy_links row, or the report's entry of it) says the Buy Box is lost. */
export const buyBoxLost = (reading) => reading?.buy_box?.lost === true;

/** True when a link's reading (or the report's entry of it) says the page's featured offer is a USED unit. */
export const buyUsed = (reading) => reading?.buy_box?.used === true;

/** The offers behind a lost Buy Box, cheapest first with its delivery; [] when none was read. */
export function buyBoxOffers(buyBox) {
  const list = Array.isArray(buyBox?.offers) ? buyBox.offers.filter((o) => o && typeof o.price === 'number') : [];
  return [...list].sort((a, b) => (a.price + (a.delivery ?? 0)) - (b.price + (b.delivery ?? 0)));
}

// Our own seller accounts on Amazon (Sinks Direct Canada / Sinks Direct USA).
export const isOwnSeller = (name) => /sinks\s*direct|stylish/i.test(String(name ?? ''));

// An offer's condition in Amazon's English words. The offers list comes in the
// visitor's language now and then (Spanish on Amazon.com: "Nuevo", French on
// Amazon.ca: "Neuf"), and one product's list must not read two ways.
const CONDITIONS = [
  [/^(?:new|nuevo|neuf)$/i, 'New'],
  [/like new|como nuevo|comme neuf/i, 'Used - Like New'],
  [/very good|muy bueno|tr[eè]s bon/i, 'Used - Very Good'],
  [/acceptable|aceptable/i, 'Used - Acceptable'],
  [/\bgood\b|\bbueno\b|\bbon\b/i, 'Used - Good'],
  [/renewed|reacondicionado|reconditionn/i, 'Renewed'],
];
export function offerCondition(text) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  if (/collect|coleccion/i.test(t)) return t; // a collectible keeps Amazon's own words
  return CONDITIONS.find(([re]) => re.test(t))?.[1] ?? t;
}

const amount = (n, currency) => `${currency === 'CAD' ? 'C$' : '$'}${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** One offer in words: "C$11.00 + C$15.00 delivery · sold by Sinks Direct Canada". */
export function offerText(offer, currency) {
  if (!offer) return '';
  const cur = offer.currency ?? currency ?? null;
  const delivery = offer.delivery === 0 ? 'free delivery' : typeof offer.delivery === 'number' ? `+ ${amount(offer.delivery, cur)} delivery` : null;
  const ships = offer.ships_from && offer.ships_from !== offer.seller ? `ships from ${offer.ships_from}` : null;
  const condition = offerCondition(offer.condition);
  return [
    [amount(offer.price, cur), delivery].filter(Boolean).join(' '),
    offer.seller ? `sold by ${offer.seller}` : null,
    ships,
    condition && condition !== 'New' ? condition : null,
  ].filter(Boolean).join(' · ');
}

const isNew = (offer) => (offerCondition(offer?.condition) ?? 'New') === 'New';

/**
 * The offer that stands for a lost Buy Box where one price must be shown: our
 * own new offer (the cheapest), else another seller's new one, else the
 * cheapest of any condition.
 */
export function buyBoxOffer(buyBox) {
  const offers = buyBoxOffers(buyBox);
  return offers.find((o) => isNew(o) && isOwnSeller(o.seller)) ?? offers.find(isNew) ?? offers[0] ?? null;
}

/**
 * The offer Price Alignment judges for a lost Buy Box (user, 2026-12-03: that
 * price is compared "igual como los demás precios"): the same offer, only
 * when it is a NEW one — a used unit's price says nothing about the MAP.
 * null when the list was not read or holds only used offers.
 */
export function buyBoxNewOffer(buyBox) {
  const offer = buyBoxOffer(buyBox);
  return offer && isNew(offer) ? offer : null;
}

/**
 * That offer's price as a row shows a price — "$148.00": the product's own
 * price there, as the page of a featured offer gives it (its delivery charge
 * is in the full list). '' when the offers were not read.
 */
export function buyBoxPriceText(buyBox, currency) {
  const offer = buyBoxOffer(buyBox);
  return offer ? amount(offer.price, offer.currency ?? currency ?? null) : '';
}

/**
 * A Buy Used offer in words: "Used - Very Good · sold by Warehouse Deals ·
 * ships from Amazon". '' when the column says nothing of a used offer.
 */
export function usedOfferText(buyBox) {
  if (buyBox?.used !== true) return '';
  const ships = buyBox.ships_from && buyBox.ships_from !== buyBox.seller ? `ships from ${buyBox.ships_from}` : null;
  return [offerCondition(buyBox.condition) ?? 'Used', buyBox.seller ? `sold by ${buyBox.seller}` : null, ships].filter(Boolean).join(' · ');
}

/** What the Buy Box column of a row says, in one word: 'Lost', 'Used' or ''. */
export const buyBoxWord = (buyBox) => (buyBox?.lost === true ? 'Lost' : buyBox?.used === true ? 'Used' : '');

/** Every offer behind a lost Buy Box as one text (a cell of an Excel sheet, a tooltip). */
export function offersText(buyBox, currency) {
  const offers = buyBoxOffers(buyBox);
  if (!offers.length) return buyBox?.lost ? 'The offers could not be read' : '';
  return offers.map((o) => offerText(o, currency)).join('; ');
}
