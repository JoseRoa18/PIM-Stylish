import { addDays } from './weeks';

// The columns of a day-by-day tab ("Operations · Detailed", user 2026-12-03:
// "crear otra tab … detailed, que va por día"). A day is 'YYYY-MM-DD', Eastern,
// like a week's Sunday; all arithmetic is on UTC dates, so no time zone moves it.

const toDate = (day) => new Date(`${day}T00:00:00Z`);

/** The scorecard's first day of numbers (W44 holds Oct 25 – 31): nothing is shown before it. */
export const FIRST_DAY = '2026-10-25';

/** The Saturday that ends the week (Sunday to Saturday) holding `day`. */
export const weekEndOf = (day) => addDays(day, 6 - toDate(day).getUTCDay());

/** The `count` days ending with `lastDay`, oldest first. */
export function daysEnding(lastDay, count = 14) {
  return Array.from({ length: count }, (_, i) => addDays(lastDay, i - count + 1));
}

export const isWeekend = (day) => [0, 6].includes(toDate(day).getUTCDay());
export const isSunday = (day) => toDate(day).getUTCDay() === 0;

const WEEKDAY = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' });
const SHORT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const LONG = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/** "Mon" — the head of a day's column. */
export const dayName = (day) => WEEKDAY.format(toDate(day));
/** "Dec 1" — under it. */
export const dayShort = (day) => SHORT.format(toDate(day));
/** "Tue, Dec 1, 2026" — a day in full. */
export const dayLong = (day) => LONG.format(toDate(day));
/** "Mon, Dec 1" — a day in a sentence. */
export const dayTag = (day) => `${dayName(day)}, ${dayShort(day)}`;
/** "Nov 22 – Dec 5" — the days a run of columns covers. */
export const daySpan = (first, last) => `${dayShort(first)} – ${dayShort(last)}`;
