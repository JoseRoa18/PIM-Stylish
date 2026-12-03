// One Price Alignment problem of Best Buy → one line of the price push
// (bestbuy-push-price). Plain data in, plain data out, so it can be checked
// without the app.
import { etToday, promoWindow, shiftDay } from './promoCalendar.js';

// A discount that began on any day up to today: the price function takes a
// window and drops only a discount that began inside it.
const SINCE_EVER = '2000-01-01';

/**
 * A promo fix keeps the offer at its regular MAP and adds the promotion as a
 * scheduled discount for exactly its Canada window (first Thursday → the day
 * before the next first Thursday, or the promotion's own days); a window
 * that has already begun is scheduled from tomorrow, as it always was.
 *
 * A product expected at its REGULAR price gets that price and loses the
 * discount it holds, when that discount has already begun — one running, or
 * one left behind by a promotion the product is no longer in. A discount
 * scheduled for a later day stays (next month's list, loaded early). Sent
 * with the price alone, the price function carried the offer's discount along
 * and the offer kept selling under its MAP: on 2026-12-03, 14 offers with a
 * December discount they should not have had could not be fixed from the page.
 */
export function buildBestBuyUpdate(p, today = etToday()) {
  if (p.source === 'promo' && p.promo_period) {
    const w = p.promo_window ?? promoWindow({ period: p.promo_period }, 'ca');
    return {
      sku: p.sku,
      ...(p.map != null ? { price: p.map } : {}),
      discount_price: p.expected,
      discount_start_date: w.start > today ? w.start : shiftDay(today, 1),
      discount_end_date: w.end,
    };
  }
  return { sku: p.sku, price: p.expected, clear_discount: { start: SINCE_EVER, end: today } };
}
