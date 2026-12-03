import { supabase } from '@/lib/supabase';
import { logActivity } from '@/features/activity/api/activityLog';
import { BOARDS } from '../lib/boards';
import { COMPANY_AUTO_KEYS, ON_TIME_ROW } from '../lib/company';
import { targetText } from '../lib/format';
import { listValues } from './scorecard';

// EOS ScoreCard · Company tab (20261111_scorecard_company.sql). It reads the
// marketplace tabs' own rows and keeps only what no tab holds — the inventory
// snapshot and each country's total of credit memos (written by the database
// and by scorecard-fill) — in scorecard_company_values, and the targets of the rows it works out itself,
// in scorecard_company_targets (20261112_scorecard_company_targets.sql) —
// which the database lets only the tab's viewers read or write.

/** The emails that see the Company tab (app_settings 'scorecard_company_viewers'), lower case. */
export async function getCompanyViewers() {
  const { data, error } = await supabase.from('app_settings').select('value').eq('key', 'scorecard_company_viewers').maybeSingle();
  if (error) throw error;
  return (data?.value?.emails ?? []).map((e) => String(e).trim().toLowerCase()).filter(Boolean);
}

/**
 * What the tab needs for the shown weeks: the marketplace rows it adds up
 * (with their own targets), their values, its own numbers (the inventory
 * snapshot) and the targets of the rows it works out.
 */
export async function loadCompany(weeks) {
  const columns = 'id, board, market, name, unit, auto_key, goal, goal_op';
  const [keyed, onTime] = await Promise.all([
    supabase.from('scorecard_metrics').select(columns).in('auto_key', COMPANY_AUTO_KEYS).eq('archived', false),
    // Each marketplace tab's own on-time row: typed, so known by its name (ON_TIME_ROW).
    supabase.from('scorecard_metrics').select(columns).ilike('name', ON_TIME_ROW.like).eq('archived', false),
  ]);
  if (keyed.error) throw keyed.error;
  if (onTime.error) throw onTime.error;
  const marketplace = new Set(BOARDS.map((b) => b.key));
  const seen = new Set((keyed.data ?? []).map((m) => m.id));
  const metrics = [
    ...(keyed.data ?? []),
    ...(onTime.data ?? []).filter((m) => marketplace.has(m.board) && !seen.has(m.id)).map((m) => ({ ...m, role: ON_TIME_ROW.role })),
  ];
  const [values, own, targets] = await Promise.all([
    listValues(metrics.map((m) => m.id), weeks[0], weeks.at(-1)),
    listCompanyValues(weeks[0], weeks.at(-1)),
    listCompanyTargets(),
  ]);
  return { metrics, values, own, targets };
}

async function listCompanyTargets() {
  const { data, error } = await supabase.from('scorecard_company_targets').select('key, goal, goal_op, updated_at');
  if (error) throw error;
  return data ?? [];
}

/**
 * Set (or, with null, remove) the target of a row the tab works out itself.
 * `target` / `before` = { goal, goal_op } or null. Returns the row, or null.
 */
export async function saveCompanyTarget(key, label, unit, target, before = null) {
  const log = (now) => logActivity({
    action: now ? 'update' : 'delete',
    entityType: 'scorecard',
    entityId: key,
    summary: `EOS ScoreCard · Company · ${label} target: ${targetText(unit, now)} (it was ${targetText(unit, before)})`,
    metadata: { target: now, before },
  });
  if (!target) {
    const { error } = await supabase.from('scorecard_company_targets').delete().eq('key', key);
    if (error) throw error;
    log(null);
    return null;
  }
  const { data, error } = await supabase
    .from('scorecard_company_targets')
    .upsert({ key, goal: target.goal, goal_op: target.goal_op, updated_at: new Date().toISOString() }, { onConflict: 'key' })
    .select('key, goal, goal_op, updated_at')
    .single();
  if (error) throw error;
  log({ goal: data.goal, goal_op: data.goal_op });
  return data;
}

async function listCompanyValues(firstWeek, lastWeek) {
  const out = [];
  // paged: the API returns at most 1,000 rows per request
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('scorecard_company_values')
      .select('key, week_start, value, origin, updated_at')
      .gte('week_start', firstWeek)
      .lte('week_start', lastWeek)
      .order('week_start')
      .order('key')
      .range(from, from + 999);
    if (error) throw error;
    out.push(...(data ?? []));
    if ((data ?? []).length < 1000) break;
  }
  return out;
}
