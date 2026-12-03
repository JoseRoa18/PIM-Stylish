// Lines of the Best Buy price push (bestbuy-push-price) that put right what
// should not be there: one Price Alignment problem → one line, and the
// discounts a promotion had scheduled → the lines that take them off. Plain
// data in, plain data out, so it can be checked without the app.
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

/**
 * The lines that take off Best Buy the discounts a promotion scheduled there
 * — sent when the promotion is DELETED. A monthly promotion's list goes to
 * Best Buy as scheduled discounts the day it is loaded, and the promotion
 * keeps what it sent (`bb_schedule`: the days and the products). Deleted
 * without this, those discounts stayed on Best Buy with nothing in the PIM
 * that knew of them: a first December promotion, scheduled on 2026-11-10 and
 * deleted two days later, left 14 offers on a discount from Dec 3 that the
 * promotion made in its place never touched.
 *
 * Each line drops only a discount that began within the days this promotion
 * scheduled (`clear_discount`), so another promotion's discount on the same
 * offer stays. It names no price: the price function carries the offer's own.
 *
 * → { lines, skipped }: `skipped` says why there is nothing to send — a deal
 * (channel-deals takes a deal's prices back by itself), nothing scheduled, or
 * days that are already over (those discounts ended by themselves).
 */
export function scheduledDiscountClears(promotion, today = etToday()) {
  if ((promotion?.kind ?? 'monthly') !== 'monthly') return { lines: [], skipped: 'not a monthly promotion' };
  const sched = promotion?.bb_schedule;
  const skus = [...new Set((sched?.skus ?? []).map((s) => String(s).trim()).filter(Boolean))];
  if (!skus.length || !sched?.start || !sched?.end) return { lines: [], skipped: 'nothing scheduled on Best Buy' };
  if (sched.end < today) return { lines: [], skipped: 'its days on Best Buy are over' };
  return { lines: skus.map((sku) => ({ sku, clear_discount: { start: sched.start, end: sched.end } })), skipped: null };
}
