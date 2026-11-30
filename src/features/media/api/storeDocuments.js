import { supabase } from '@/lib/supabase';
import { startTask } from '@/lib/taskProgress';

// The store pages' document links follow the PIM (user, 2026-11-30: "Que el
// PIM actualice las tiendas"). A Wix store page links a document by its file's
// address, and replacing a document deletes the old file: until that day the
// page kept the dead link until somebody pushed the product again.
//
// The media API calls storeDocumentsChanged(skus) after a document is added,
// replaced or removed. A few seconds after the last such change (a person
// often uploads several files in a row) the `wix-documents-sync` edge function
// is asked to bring the documents section of those products' store pages in
// line with the PIM — that section alone — under one progress card.
//
// It never blocks or fails the upload: the database queues the product on its
// own (a trigger on product_media), and the function's cron takes whatever
// this call did not finish — a closed tab, a page Wix put off, an error.

const WAIT_MS = 5000;

const waiting = new Set();
let timer = null;
let running = false;

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Products whose documents just changed: their store pages take the new links. */
export function storeDocumentsChanged(skus) {
  for (const sku of skus ?? []) if (sku) waiting.add(sku);
  if (!waiting.size) return;
  clearTimeout(timer);
  timer = setTimeout(flush, WAIT_MS);
}

async function flush() {
  // One call at a time: what changed meanwhile goes in the next one.
  if (running) { timer = setTimeout(flush, WAIT_MS); return; }
  const skus = [...waiting];
  waiting.clear();
  if (!skus.length) return;
  running = true;
  const what = skus.length === 1 ? skus[0] : plural(skus.length, 'product');
  const task = startTask('Store pages', { detail: `Updating the document links of ${what} on the stores…` });
  try {
    const { data, error } = await supabase.functions.invoke('wix-documents-sync', { body: { skus } });
    if (error || data?.error) throw new Error(data?.error ?? error.message);
    // Switched off, or on no store: nothing to tell.
    if (data?.skipped || !(data?.pages ?? []).some((p) => p.status !== 'not_linked')) { task.cancel(); return; }
    const { published = 0, later = 0, failed = 0 } = data;
    const rest = later + failed;
    if (published && rest) task.finish(`Document links updated on ${plural(published, 'store page')}; ${rest} more will follow in a few minutes`);
    else if (published) task.finish(`Document links updated on ${plural(published, 'store page')}`);
    else if (rest) task.finish('The stores will take the new document links in a few minutes');
    else task.finish('The stores already show these documents');
  } catch (err) {
    console.warn('wix-documents-sync:', err?.message ?? err);
    // The product is queued in the database: the stores still get it.
    task.finish('The stores will take the new document links in a few minutes');
  } finally {
    running = false;
  }
}
