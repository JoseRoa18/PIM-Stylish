import { supabase } from '@/lib/supabase';
import { getAppSetting } from '@/features/settings/api/appSettings';
import { RETAILER_MARKETS, retailerLink } from '../../../../supabase/functions/_shared/retailerSheet.js';

/**
 * The retailers' product files (user, 2026-12-03): one Excel per country that
 * the edge function `retailer-files` writes again minutes after a product or
 * its media change, and every night, at an address that never changes. What a
 * file holds is the function's own rule
 * (supabase/functions/_shared/retailerSheet.js); this module reads the last
 * run and asks for one now.
 */
export { RETAILER_MARKETS, retailerLink };

/** The last run: { at, by, ok, files: { ca, us } } — null before the first one. */
export const getRetailerFiles = () => getAppSetting('retailer_files', null);

/**
 * Write the files again now, a country a call (admins and editors — the
 * function checks, and notes it in the Activity Log). `onStep(label, done,
 * total)` is told before each country. Returns the last run's report; a file
 * that could not be replaced carries its `error` there and the file before
 * stays.
 */
export async function updateRetailerFiles({ onStep = null } = {}) {
  const markets = Object.keys(RETAILER_MARKETS);
  let report = null;
  for (const [i, market] of markets.entries()) {
    onStep?.(RETAILER_MARKETS[market].label, i, markets.length);
    report = await invoke({ market });
  }
  return report;
}

// invoke hides the function's own message behind a generic non-2xx error; the
// real reason is in the response body.
async function invoke(body) {
  const { data, error } = await supabase.functions.invoke('retailer-files', { body });
  if (error) {
    let detail = error.message;
    try {
      const text = await error.context?.text?.();
      if (text) {
        try { const parsed = JSON.parse(text); detail = parsed.error ?? parsed.message ?? text; } catch { detail = text; }
      }
    } catch { /* keep error.message */ }
    throw new Error(detail);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}
