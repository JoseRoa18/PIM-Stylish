// "Run fresh analysis" reads again the store pages of the problems — and keeps
// asking until each one has its answer (user, 2026-12-03: "que realmente sí
// vuelva a leer todos los productos, pero solamente los que están en
// problemas"). One pass was not enough: a page the store is slow to hand over
// is asked for and collected a little later, Menards answers through a job,
// and a call can run out of time — after one pass those were left as
// "answering later" and the list did not change until the person pressed
// again. Plain code, no network: the caller gives `askPart`.

/** Products a call asks for (each page takes 10–60 s to open), and calls at a time. */
export const REREAD_PER_CALL = 3;
export const REREAD_CALLS = 4;
/** Between two rounds: a page on its way is ready within a minute or two. */
export const ROUND_PAUSE_MS = 20_000;
/** How long the pages still on their way are waited for, from the end of the first round. */
export const WAIT_MAX_MS = 6 * 60_000;
/** More tries for a page the store gave no answer for. */
export const MORE_TRIES = 2;

// A page that cannot be read today whatever is asked: asking again changes nothing.
const NOT_TODAY = /share for today/i;

/**
 * What one link's answer means:
 *   read       the page was opened and what it shows was kept
 *   broken     the link no longer opens the product
 *   sign       a page opened without the product (the link keeps its status)
 *   waiting    not yet: the page is on its way, or the call had no time for it
 *   unanswered the store gave no answer (`again`: worth another try)
 */
export function answerOf(link) {
  const base = { price: link?.page?.price ?? null, note: link?.note ?? null, again: false };
  switch (link?.kind) {
    case 'ok': return { ...base, state: 'read' };
    case 'broken': return { ...base, state: 'broken' };
    case 'soft': return { ...base, state: 'sign' };
    case 'submitted':
    case 'waiting':
    case 'later': return { ...base, state: 'waiting' };
    default: return { ...base, state: 'unanswered', again: !NOT_TODAY.test(String(link?.note ?? '')) };
  }
}

// The best answer among a product's links to the store (its two pages carry the same address).
const RANK = { read: 4, broken: 3, sign: 2, waiting: 1, unanswered: 0 };
const SETTLED = new Set(['read', 'broken', 'sign']);
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Asks for the pages of `skus`, a few products a call and a few calls at a
 * time, then again for the ones without their answer — every ROUND_PAUSE_MS,
 * for WAIT_MAX_MS at most; a page with no answer at all gets MORE_TRIES more.
 *
 * `askPart(skus)` → the links the check answered for those products
 *   ([{ sku, kind, note, page }]). It throws { refused: Error } when the check
 *   refuses the person (everything stops and that error is thrown); any other
 *   failure is a call without an answer.
 * `onProgress({ done, total, round, pending })` after every call and round.
 * → { asked, bySku: { [sku]: { state, price, note } }, read, broken, sign, waiting, unanswered, rounds }
 */
export async function readInRounds(skus, askPart, { onProgress = null, sleep = defaultSleep, now = Date.now } = {}) {
  const list = [...new Set(skus)];
  const bySku = Object.fromEntries(list.map((sku) => [sku, { state: 'unanswered', price: null, note: null, again: true, tries: 0 }]));
  const done = () => list.filter((sku) => SETTLED.has(bySku[sku].state)).length;
  let pending = list;
  let rounds = 0;
  let waitFrom = null;
  let refused = null;
  while (pending.length && !refused) {
    rounds += 1;
    const round = rounds;
    const parts = [];
    for (let i = 0; i < pending.length; i += REREAD_PER_CALL) parts.push(pending.slice(i, i + REREAD_PER_CALL));
    let next = 0;
    const lane = async () => {
      while (next < parts.length && !refused) {
        const part = parts[next++];
        let links = [];
        try {
          links = (await askPart(part)) ?? [];
        } catch (err) {
          if (err?.refused) { refused = err.refused; return; }
          // No answer to this call (a timeout, the network): its pages count a try.
        }
        const best = {};
        for (const l of links) {
          if (!part.includes(l?.sku)) continue;
          const a = answerOf(l);
          if (!best[l.sku] || RANK[a.state] > RANK[best[l.sku].state]) best[l.sku] = a;
        }
        for (const sku of part) {
          const a = best[sku] ?? { state: 'unanswered', price: null, note: null, again: true };
          bySku[sku] = { ...a, tries: bySku[sku].tries + (a.state === 'unanswered' ? 1 : 0) };
        }
        onProgress?.({ done: done(), total: list.length, round, pending: list.length - done() });
      }
    };
    await Promise.all(Array.from({ length: Math.min(REREAD_CALLS, parts.length) }, lane));
    if (refused) break;
    if (waitFrom === null) waitFrom = now();
    pending = list.filter((sku) => {
      const a = bySku[sku];
      return a.state === 'waiting' || (a.state === 'unanswered' && a.again && a.tries <= MORE_TRIES);
    });
    if (!pending.length || now() - waitFrom >= WAIT_MAX_MS) break;
    onProgress?.({ done: done(), total: list.length, round, pending: pending.length, waiting: true });
    await sleep(ROUND_PAUSE_MS);
  }
  if (refused) throw refused;
  const count = (state) => list.filter((sku) => bySku[sku].state === state).length;
  return {
    asked: list.length,
    bySku: Object.fromEntries(list.map((sku) => [sku, { state: bySku[sku].state, price: bySku[sku].price, note: bySku[sku].note }])),
    read: count('read'), broken: count('broken'), sign: count('sign'), waiting: count('waiting'), unanswered: count('unanswered'),
    rounds,
  };
}
