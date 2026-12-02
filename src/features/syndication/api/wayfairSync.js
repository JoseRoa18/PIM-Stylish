import { supabase } from '@/lib/supabase';
import { logActivity } from '@/features/activity/api/activityLog';
import { readOutcome, reasonsLine } from '../lib/wayfairMessages';

/**
 * Invoke a Wayfair edge function and surface the function's real error message.
 * supabase.functions.invoke reports any non-2xx as a generic "Edge Function
 * returned a non-2xx status code"; the actual reason (e.g. "S-01N is class 875")
 * is in the response body, so read it from error.context.
 */
async function invokeWayfair(name, body) {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    let detail = error.message;
    try {
      if (error.context && typeof error.context.text === 'function') {
        const text = await error.context.text();
        try {
          const parsed = JSON.parse(text);
          detail = parsed.error || parsed.message || text;
        } catch {
          detail = text || detail;
        }
      }
    } catch {
      // fall back to error.message
    }
    throw new Error(detail);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

/**
 * The push plan for a listed product: every step in order (images, videos,
 * documents) with its items, plus whether the product is in the supplier's
 * catalog. Reads only — nothing is sent. Title, description, bullets and
 * prices are never part of a Wayfair push.
 */
export async function planWayfairPush(sku, opts = {}) {
  const { supplier = 'CAN', market } = opts;
  return invokeWayfair('wayfair-push-content', { sku, mode: 'plan', supplier, market });
}

/**
 * Push media to a listed Wayfair product, step by step in the plan's order.
 * Each step comes back with Wayfair's requestId (or its refusal).
 *
 * @param {string} sku
 * @param {Object} [opts]
 * @param {{images?: boolean, videos?: boolean, documents?: boolean}} [opts.steps]
 * @param {boolean} [opts.validateOnly=false]
 */
export async function pushWayfairMedia(sku, opts = {}) {
  const { supplier = 'CAN', market, steps, validateOnly = false, onOutcome } = opts;
  const data = await invokeWayfair('wayfair-push-content', { sku, mode: 'push', supplier, market, steps, validateOnly });
  // Each step is a request of its own: what Wayfair did with it is read here,
  // all at once (Wayfair has to fetch the files, so media takes longer than specs).
  await Promise.all((data?.results ?? []).map(async (r) => {
    r.outcome = r.requestId && !r.error ? await wayfairOutcome(r.requestId, { supplier, timeoutMs: 60000 }) : null;
    onOutcome?.(r);
    if (validateOnly) return;
    const o = r.outcome;
    const sandbox = data?.env === 'sandbox' ? ' (sandbox)' : '';
    const summary = r.error ? `Wayfair ${supplier} refused the ${r.step} of ${sku}${sandbox}`
      : o?.state === 'blocked' ? `Wayfair ${supplier} blocked the ${r.step} of ${sku}: none was applied${sandbox}`
        : o?.state === 'partly' ? `Pushed ${r.count} ${r.step} to Wayfair ${supplier}${sandbox} — ${o.applied} applied, the rest refused`
          : o?.state === 'applied' ? `Pushed ${r.count} ${r.step} to Wayfair ${supplier}${sandbox} — applied`
            : `Sent ${r.count} ${r.step} to Wayfair ${supplier}${sandbox} — Wayfair has not answered yet`;
    logActivity({
      action: 'push',
      entityType: 'product',
      entityId: sku,
      target: 'wayfair',
      summary,
      metadata: {
        step: r.step, count: r.count, requestId: r.requestId, env: data?.env ?? null, supplier,
        outcome: r.error ? 'refused' : o?.state ?? 'pending',
        applied: o?.applied ?? null,
        // `error` is what the EOS ScoreCard reads: a push Wayfair did not apply is no listing updated.
        error: r.error ?? (o?.state === 'blocked' ? reasonsLine(o.reasons, 3) || 'Blocked by Wayfair' : null),
        problems: o?.reasons?.length ? o.reasons.slice(0, 12) : undefined,
      },
    });
  }));
  return data;
}

/**
 * "Push Wayfair <market>" on the product page (user, 2026-11-04): everything
 * Wayfair's API takes — the spec attributes, then the images, videos and
 * documents — as the PIM recommends it, without the review step (the person
 * accepted that first). Title, description, bullets and prices never travel.
 * A spec refusal (a class without attribute rules) does not stop the media.
 * Returns { specs: { ok, requestId?, error? }, media: [{ step, count, requestId, error }] }.
 */
export async function pushEverythingToWayfair(sku, { supplier = 'CAN', market, task = null } = {}) {
  task?.progress(0.05, 'Sending the spec attributes…');
  const out = { specs: null, media: [] };
  try {
    const r = await pushWayfairAttributes(sku, { validateOnly: false, supplier, market });
    out.specs = { ok: true, requestId: r?.mutation?.requestId ?? null, outcome: r?.outcome ?? null };
  } catch (e) {
    out.specs = { ok: false, error: e.message, outcome: e.outcome ?? null };
  }
  task?.progress(0.4, 'Sending the images, videos and documents…');
  const r = await pushWayfairMedia(sku, { steps: { images: true, videos: true, documents: true }, supplier, market });
  out.media = r?.results ?? [];
  task?.progress(1);
  return out;
}

/**
 * Push a kitchen sink's spec attributes (dimensions, gauge, basins, material,
 * finish, warranty…) to Wayfair. Returns a diff of current vs new values plus
 * the mutation requestId. Only supports Wayfair class 628 (Kitchen Sinks).
 *
 * @param {string} sku
 * @param {Object} [opts]
 * @param {boolean} [opts.validateOnly=true] validate at Wayfair without changing
 * @param {boolean} [opts.dryRun=false]      only compute the diff, no mutation
 */
export async function pushWayfairAttributes(sku, opts = {}) {
  const { validateOnly = true, dryRun = false, market, supplier = 'CAN' } = opts;
  const data = await invokeWayfair('wayfair-push-attributes', { sku, validateOnly, dryRun, market, supplier });
  // A rejected mutation comes back nested inside a 200 response — surface it
  // as a real failure so the UI never reports a denied push as "ok".
  if (!dryRun && data?.mutation?.error) {
    throw new Error(`Wayfair rejected the update: ${data.mutation.error}`);
  }
  if (dryRun) return data;
  // Wayfair TAKES a request and judges it afterwards, in a couple of seconds,
  // and one refused value blocks the whole request: the request id is no proof
  // of anything. Until 2026-12-02 the push ended here and was logged as pushed —
  // 78 spec pushes in a row had been blocked without a word. What Wayfair did
  // is read before the push is called done, and a blocked one is an error.
  const requestId = data?.mutation?.requestId ?? null;
  const outcome = requestId ? await wayfairOutcome(requestId, { supplier, titles: data.titles }) : readOutcome(null);
  data.outcome = outcome;
  const blocked = outcome.state === 'blocked';
  if (!validateOnly) {
    const sandbox = data?.env === 'sandbox' ? ' (sandbox)' : '';
    logActivity({
      action: 'push',
      entityType: 'product',
      entityId: sku,
      target: 'wayfair',
      summary: blocked ? `Wayfair ${supplier} blocked the spec attributes of ${sku}: nothing was applied${sandbox}`
        : outcome.state === 'applied' ? `Pushed ${sku} spec attributes to Wayfair ${supplier}${sandbox} — applied`
          : `Sent ${sku} spec attributes to Wayfair ${supplier}${sandbox} — Wayfair has not answered yet`,
      metadata: {
        updates: data?.updates, changed: data?.changedCount, requestId, env: data?.env ?? null, supplier,
        outcome: outcome.state,
        // `error` is what the EOS ScoreCard reads: a blocked push is no listing updated.
        error: blocked ? reasonsLine(outcome.reasons, 3) || 'Blocked by Wayfair' : null,
        problems: outcome.reasons.length ? outcome.reasons.slice(0, 12) : undefined,
      },
    });
  }
  if (blocked) {
    const err = new Error(`Wayfair ${validateOnly ? 'would block this update' : 'blocked the update: nothing was applied'}. ${reasonsLine(outcome.reasons, 3)}`.trim());
    err.outcome = outcome;
    err.requestId = requestId;
    throw err;
  }
  return data;
}

/**
 * What Wayfair did with a request, once it has answered: it is asked again
 * every couple of seconds until it says COMPLETED or BLOCKED, for `timeoutMs`
 * at most (specs settle in about two seconds, media in under a minute). A
 * request still in progress then comes back as `pending` — it can be read
 * again later with its request id. `titles` names the attributes of a spec
 * push. Never throws: a status that cannot be read is `pending` with `error`.
 */
export async function wayfairOutcome(requestId, { supplier = 'CAN', titles = {}, timeoutMs = 30000 } = {}) {
  const started = Date.now();
  let last;
  for (let turn = 0; ; turn += 1) {
    await new Promise((ok) => setTimeout(ok, turn === 0 ? 1500 : 2500));
    try {
      last = await checkWayfairRequestStatus(requestId, { supplier });
    } catch (e) {
      last = { error: e.message };
    }
    if (last?.status === 'COMPLETED' || last?.status === 'BLOCKED') break;
    if (Date.now() - started >= timeoutMs) break;
  }
  return { ...readOutcome(last, titles), requestId };
}

/**
 * Ask Wayfair what it did with a prior push: status (PENDING/COMPLETED/…),
 * problems, and the per-property list of successful updates. In sandbox every
 * push is processed as validation-only, so this is how you see it "working".
 * @param {string} requestId  requestId returned by pushToWayfair
 */
/** Second pass after the images landed: force the white main as Wayfair's lead image. */
export async function setWayfairLeadImage(sku, opts = {}) {
  const { supplier = 'CAN', market } = opts;
  const data = await invokeWayfair('wayfair-push-content', { sku, mode: 'lead', supplier, market });
  logActivity({
    action: 'push',
    entityType: 'product',
    entityId: sku,
    target: 'wayfair',
    summary: `Set the lead image on Wayfair ${supplier} for ${sku}${data?.env === 'sandbox' ? ' (sandbox)' : ''}`,
    metadata: { step: 'lead', requestId: data?.requestId ?? null, env: data?.env ?? null, supplier },
  });
  return data;
}

export async function checkWayfairRequestStatus(requestId, opts = {}) {
  const { supplier = 'CAN' } = opts;
  return invokeWayfair('wayfair-push-content', { statusRequestId: requestId, supplier });
}

/**
 * Pull Wayfair listing/item-group IDs for every PIM SKU and (optionally) store
 * them on products.wayfair_item_group_id. Runs in batches of 30 SKUs — the
 * Wayfair catalog query is capped at 30 items per page and a full-catalog crawl
 * exceeds the edge-function time limit.
 *
 * @param {Object} [opts]
 * @param {boolean} [opts.apply=false]     false = dry-run count; true = write IDs
 * @param {boolean} [opts.overwrite=false] also replace IDs that are already set
 * @param {(done: number, total: number) => void} [opts.onProgress]
 * @returns {{ matched: number, applied: number, batches: number, errors: string[] }}
 */
export async function pullWayfairItemGroups(opts = {}) {
  const { apply = false, overwrite = false, onProgress } = opts;

  const { data: rows, error: readErr } = await supabase
    .from('products')
    .select('sku')
    .order('sku');
  if (readErr) throw readErr;
  const skus = rows.map((r) => r.sku);

  let matched = 0;
  let applied = 0;
  const errors = [];
  const batches = Math.ceil(skus.length / 30);
  for (let i = 0; i < skus.length; i += 30) {
    try {
      const data = await invokeWayfair('wayfair-pull-groups', { apply, overwrite, skus: skus.slice(i, i + 30) });
      matched += data.matched ?? 0;
      applied += data.applied ?? 0;
    } catch (err) {
      errors.push(err.message);
    }
    onProgress?.(Math.min(i / 30 + 1, batches), batches);
  }

  if (apply && applied > 0) {
    logActivity({
      action: 'sync',
      entityType: 'catalog',
      entityId: 'wayfair',
      target: 'wayfair',
      summary: `Imported ${applied} Wayfair item-group IDs`,
      metadata: { matched, applied, errors: errors.length },
    });
  }
  return { matched, applied, batches, errors };
}

/** Save the Wayfair item-group id for a product (needed to push content). */
export async function setWayfairItemGroupId(sku, itemGroupId, supplier = 'CAN') {
  const column = supplier === 'USA' ? 'wayfair_usa_item_group_id' : 'wayfair_item_group_id';
  const { error } = await supabase
    .from('products')
    .update({ [column]: itemGroupId?.trim() || null })
    .eq('sku', sku);
  if (error) throw error;
}

/**
 * Create NEW Wayfair listings (Product Addition V2) for products that are not
 * in the supplier's catalog yet. The edge function maps the PIM (identity,
 * copy, bullets, images, cost, shipping, specs) to the class's questions and
 * reports what it couldn't map. `validateOnly` (default true) only validates;
 * false submits the listing request — track it with checkWayfairAdditionStatus.
 *
 * @param {string[]} skus
 * @param {Object} [opts]
 * @param {'USA'|'CAN'} [opts.supplier='USA']
 * @param {boolean} [opts.validateOnly=true]
 * @param {boolean} [opts.sandbox=false]   run against Wayfair's sandbox (never creates)
 * @param {boolean} [opts.force=false]     also submit SKUs already in the catalog
 */
export async function submitWayfairAdditions(skus, opts = {}) {
  const { supplier = 'USA', validateOnly = true, sandbox = false, force = false, classId, preview = false } = opts;
  const data = await invokeWayfair('wayfair-add-products', { skus, supplier, validateOnly, sandbox, force, classId, preview });
  if (!validateOnly && !sandbox) {
    for (const p of data?.products ?? []) {
      logActivity({
        action: 'push',
        entityType: 'product',
        entityId: p.sku,
        target: 'wayfair',
        summary: `Submitted ${p.sku} as a new Wayfair ${supplier} listing`,
        metadata: { requestId: p.requestId ?? data.requestId, classId: p.classId, status: p.status, errors: p.errors?.length ?? 0 },
      });
    }
  }
  return data;
}

/** Status of a Product Addition request (per SKU validation + submission state). */
export async function checkWayfairAdditionStatus(requestId, opts = {}) {
  const { supplier = 'USA', sandbox = false } = opts;
  return invokeWayfair('wayfair-add-products', { status: requestId, supplier, sandbox });
}
