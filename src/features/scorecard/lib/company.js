import { BOARDS, MARKET_LABEL } from './boards';

// The Company tab of the EOS ScoreCard (user, 2026-11-11: "un total / top
// view de toda la empresa", seen only by its viewers). It adds up what the
// marketplace tabs already hold — nothing is measured twice:
//   MAP        the average of every marketplace's MAP % ("el average de todos
//              los MK %"), company-wide and per country;
//   Listing    Listing Health's own scores (user, 2026-12-03: "en company
//   Health     también debemos agregarle el listing health"): the average of
//              every store and marketplace it scores — company, Canada, USA —
//              and the PIM's own product data score, each week's last reading
//              of the daily snapshot (kpi_snapshots), never scored again here;
//   Sales      each marketplace's weekly sales, the country's total, its
//              target and the total against it. Canada in CAD, the USA in
//              USD — never added together;
//   Credit     the week's credit memos (user, 2026-12-03: "me dicen que
//   memos      faltan los credit memos"): what each marketplace was credited
//              — its own tab's Returns Value $ —, the customers that are no
//              marketplace, and the country's total, which is every credit
//              note Odoo posted that week (scorecard-fill keeps it in the
//              tab's own table, key credit_memos:<market>);
//   Shipping   the average of every marketplace's on-time shipping % — rows
//              their people type since ShipStation left the ScoreCard (user,
//              2026-11-17), so a tab's row is known by its name (ON_TIME_ROW);
//   Inventory  units available and the share of products with stock per
//              country, from the database's hourly snapshot;
//   Launching  "% of project launching" (user, 2026-12-03: "y el % of project
//              launching de Asana" — "Tareas hechas ÷ tareas"): of every task
//              of the projects in the quarter's launching portfolio in Asana,
//              the share completed when the week ended. scorecard-fill reads
//              Asana and keeps it in the tab's own table (key launch_pct, with
//              launch_done and launch_tasks); the block shows once it has a number.
// A new company row is one more entry in buildCompanyView.
//
// Targets (user, 2026-11-12: "que permita hacer cambios para los goal"). One
// target per number: a marketplace's row carries the target of its own tab's
// row (`metric`: changed here or there, by an admin); a row the tab works out
// itself keeps its target on the tab (`target`: { key, own, born } — `born`
// is the one it has before anyone sets one, "Total vs target" at least 100%).
// A country's total is given no target: it takes its marketplaces' targets
// added up ("debería llenarse automáticamente al sumar el target de todos los
// marketplaces") — the ones that have one; its tooltip names those that do
// not (the user's USA list had none for Menards: "con ese debes hacer lo
// mismo").

export const COMPANY_KEY = 'company';
export const COMPANY_BOARD = { key: COMPANY_KEY, label: 'Company' };
/** The marketplace rows the tab reads by their key (scorecard_metrics.auto_key)… */
export const COMPANY_AUTO_KEYS = ['map_pct', 'sales', 'returns_value'];
/** The country's total of credit memos in the tab's own table (scorecard_company_values.key). */
export const creditTotalKey = (market) => `credit_memos:${market}`;
/** "% of project launching" in the tab's own table: the share, and the two counts it comes from. */
export const LAUNCH_KEYS = { pct: 'launch_pct', done: 'launch_done', tasks: 'launch_tasks' };
/**
 * …and the one it reads by its name: each marketplace tab's "On-Time Shipping %".
 * It was the PIM's (auto_key on_time_ship, from ShipStation's labels) until
 * 2026-11-17; typed rows have no key, and every tab shares one set of names
 * (2026-11-09), so the name is what tells it. A tab whose row is renamed
 * leaves the average. `role` is what loadCompany marks such a row with.
 */
export const ON_TIME_ROW = { role: 'on_time_ship', name: 'On-Time Shipping %', like: 'on-time shipping%' };

const MARKETS = ['ca', 'us'];
const CURRENCY = { ca: 'CAD', us: 'USD' };
const average = (numbers) => (numbers.length ? numbers.reduce((a, b) => a + b, 0) / numbers.length : null);
const daysBefore = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 86400000).toISOString().slice(0, 10);
const latest = (rows) => rows.reduce((at, r) => (r?.updated_at > (at ?? '') ? r.updated_at : at), null);

/**
 * The tab's rows and their weekly numbers, in the shape ScorecardTable takes.
 *
 * @param {object[]} metrics  the marketplace rows with a COMPANY_AUTO_KEYS key, and the on-time rows marked `role` ({ id, board, market, name, unit, auto_key, role?, goal, goal_op })
 * @param {Map}      values   their values, keyed `${metric_id}|${week}` (listValues)
 * @param {object[]} own      scorecard_company_values rows ({ key, week_start, value, origin, updated_at }), every week up to the last shown
 * @param {object[]} targets  scorecard_company_targets rows ({ key, goal, goal_op, updated_at })
 * @param {object}   health   Listing Health's daily snapshot: { rows: [{ snapshot_date, scope 'channel' | 'pim', key, avg, taken_at }], channels: [{ key, name, market }] }
 * @param {string[]} weeks    the shown columns (Sundays)
 * @returns {{ groups: { key, label, rows }[], values: Map }}
 */
export function buildCompanyView({ metrics, values, own, targets = [], health = null, weeks }) {
  const out = new Map();
  // A row the tab works out, with its target: the one set here, else the one it is born with.
  const targetOf = new Map(targets.map((t) => [t.key, t]));
  const withTarget = (row, born = null) => {
    const set = targetOf.get(row.id);
    const from = set ?? born;
    return { ...row, goal: from ? Number(from.goal) : null, goal_op: from?.goal_op ?? null, target: { key: row.id, own: Boolean(set), born } };
  };
  const put = (id, week, value, sources = []) => {
    if (value == null) return;
    out.set(`${id}|${week}`, { value, note: null, origin: 'auto', updated_at: latest(sources) ?? new Date().toISOString() });
  };
  const rowsOf = (key, market = null) => metrics.filter((m) => (m.role ?? m.auto_key) === key && (!market || m.market === market));
  const cellsOf = (list, week) => list.map((m) => values.get(`${m.id}|${week}`)).filter((r) => r?.value != null);
  const boardOrder = new Map(BOARDS.map((b, i) => [b.key, i]));
  const boardLabel = (key) => BOARDS.find((b) => b.key === key)?.label ?? key;

  // ---- an average of every marketplace's %: company, Canada, USA ----
  const averaged = (key, prefix, title, hint) => {
    const scopes = [
      { id: `${prefix}:all`, name: `${title} — company`, list: rowsOf(key), strong: true },
      ...MARKETS.map((mk) => ({ id: `${prefix}:${mk}`, name: `${title} — ${MARKET_LABEL[mk]}`, list: rowsOf(key, mk) })),
    ];
    for (const s of scopes) for (const w of weeks) {
      const cells = cellsOf(s.list, w);
      put(s.id, w, average(cells.map((r) => Number(r.value))), cells);
    }
    return scopes.map((s) => withTarget({ id: s.id, name: s.name, unit: 'percent', auto_key: COMPANY_KEY, strong: s.strong, hint: `${hint} (${s.list.length} marketplace tabs)` }));
  };

  // ---- Listing Health: the scores of its own daily snapshot, averaged ----
  // A column holds the week before it, so it takes the last snapshot of those
  // seven days (the week in progress: the latest so far). A score is 0–100;
  // here it is a percent like the tab's other averages.
  const healthRows = () => {
    const channels = health?.channels ?? [];
    const marketOf = new Map(channels.map((c) => [c.key, c.market]));
    const byDay = new Map();
    for (const r of health?.rows ?? []) {
      if (r.avg == null || !Number.isFinite(Number(r.avg))) continue;
      if (!byDay.has(r.snapshot_date)) byDay.set(r.snapshot_date, []);
      byDay.get(r.snapshot_date).push({ ...r, updated_at: r.taken_at });
    }
    if (!byDay.size) return [];
    const days = [...byDay.keys()].sort().reverse();
    const scopes = [
      { id: 'health:all', name: 'Listing Health — company', strong: true, has: (r) => r.scope === 'channel' && marketOf.has(r.key), hint: `The average of the Listing Health score of every store and marketplace it scores (${channels.length} today)` },
      ...MARKETS.map((mk) => {
        const names = channels.filter((c) => c.market === mk).map((c) => c.name);
        return { id: `health:${mk}`, name: `Listing Health — ${MARKET_LABEL[mk]}`, has: (r) => r.scope === 'channel' && marketOf.get(r.key) === mk, hint: `The average of the Listing Health score of the stores and marketplaces of ${MARKET_LABEL[mk]} (${names.join(', ')})` };
      }),
      { id: 'health:pim', name: 'PIM — product data', has: (r) => r.scope === 'pim', hint: "The PIM's own score: how complete each product's data is, averaged over the catalog (Listing Health → PIM)" },
    ];
    for (const w of weeks) {
      const day = days.find((d) => d < w && d >= daysBefore(w, 7));
      if (!day) continue;
      for (const s of scopes) {
        const cells = byDay.get(day).filter(s.has);
        put(s.id, w, cells.length ? average(cells.map((r) => Number(r.avg))) / 100 : null, cells);
      }
    }
    return scopes.map((s) => withTarget({ id: s.id, name: s.name, unit: 'percent', auto_key: COMPANY_KEY, strong: s.strong, hint: `${s.hint}. Each week: its last reading.` }));
  };

  // ---- sales: each marketplace, the country's total against its target ----
  const salesGroup = (mk) => {
    const list = rowsOf('sales', mk).sort((a, b) => (boardOrder.get(a.board) ?? 99) - (boardOrder.get(b.board) ?? 99));
    // a marketplace's row is its own tab's row: the same numbers, the same target
    const rows = list.map((m) => ({ id: `sales:${mk}:${m.board}`, name: boardLabel(m.board), unit: 'money', goal: m.goal ?? null, goal_op: m.goal == null ? null : m.goal_op ?? null, auto_key: COMPANY_KEY, metric: m, hint: `${boardLabel(m.board)} ${MARKET_LABEL[mk]} — Sales, from its own tab (its target too)` }));
    // the country's target: its marketplaces' targets added up (the ones that have one: a sales floor)
    const withOne = list.filter((m) => m.goal != null && (m.goal_op === '>=' || m.goal_op === '>'));
    const without = list.filter((m) => !withOne.includes(m)).map((m) => boardLabel(m.board));
    const target = withOne.length ? withOne.reduce((a, m) => a + Number(m.goal), 0) : null;
    const targetHint = !withOne.length
      ? "The marketplaces' targets added up — none of them has a target yet"
      : without.length
        ? `The targets of ${withOne.length} of the ${list.length} marketplaces above, added up — no target yet: ${without.join(', ')}`
        : `The targets of the ${list.length} marketplaces above, added up`;
    for (const w of weeks) {
      const cells = [];
      for (const m of list) {
        const cell = values.get(`${m.id}|${w}`);
        if (cell?.value == null) continue;
        cells.push(cell);
        out.set(`sales:${mk}:${m.board}|${w}`, cell);
      }
      const total = cells.length ? cells.reduce((a, r) => a + Number(r.value), 0) : null;
      put(`sales_total:${mk}`, w, total, cells);
      if (total != null && target > 0) put(`sales_vs_target:${mk}`, w, total / target, cells);
    }
    return [
      ...rows,
      { id: `sales_total:${mk}`, name: `Total ${MARKET_LABEL[mk]}`, unit: 'money', goal: target, goal_op: target == null ? null : '>=', auto_key: COMPANY_KEY, strong: true, targetHint, hint: `The marketplaces above, added up (${CURRENCY[mk]}). Target: ${targetHint.charAt(0).toLowerCase()}${targetHint.slice(1)}.` },
      withTarget({ id: `sales_vs_target:${mk}`, name: 'Total vs target', unit: 'percent', auto_key: COMPANY_KEY, hint: "The total ÷ its target (the marketplaces' targets added up)" }, { goal: 1, goal_op: '>=' }),
    ];
  };

  // ---- credit memos: each marketplace's, the customers that are no marketplace, the country's total ----
  const creditGroup = (mk) => {
    const list = rowsOf('returns_value', mk).sort((a, b) => (boardOrder.get(a.board) ?? 99) - (boardOrder.get(b.board) ?? 99));
    // a marketplace's row is its own tab's row: the same numbers, the same target
    const rows = list.map((m) => ({ id: `credit:${mk}:${m.board}`, name: boardLabel(m.board), unit: 'money', goal: m.goal ?? null, goal_op: m.goal == null ? null : m.goal_op ?? null, auto_key: COMPANY_KEY, metric: m, hint: `${boardLabel(m.board)} ${MARKET_LABEL[mk]} — the week's credit memos made out to it, from its own tab (${m.name}; its target too)` }));
    const totals = new Map(own.filter((r) => r.key === creditTotalKey(mk) && r.value != null).map((r) => [r.week_start, r]));
    for (const w of weeks) {
      const cells = [];
      for (const m of list) {
        const cell = values.get(`${m.id}|${w}`);
        if (cell?.value == null) continue;
        cells.push(cell);
        out.set(`credit:${mk}:${m.board}|${w}`, cell);
      }
      // The total is Odoo's own, never the rows above added up: a credit memo can be for a customer that is no marketplace.
      const total = totals.get(w);
      if (!total) continue;
      out.set(`credit_total:${mk}|${w}`, { value: Number(total.value), note: null, origin: 'auto', updated_at: total.updated_at });
      const listed = cells.reduce((a, r) => a + Number(r.value), 0);
      put(`credit_other:${mk}`, w, Math.max(0, Math.round((Number(total.value) - listed) * 100) / 100), [total, ...cells]);
    }
    return [
      ...rows,
      { id: `credit_other:${mk}`, name: 'Other customers', unit: 'money', goal: null, goal_op: null, auto_key: COMPANY_KEY, hint: 'The credit memos made out to customers that are no marketplace (dealers): the total below less the marketplaces above' },
      withTarget({ id: `credit_total:${mk}`, name: `Total ${MARKET_LABEL[mk]}`, unit: 'money', auto_key: COMPANY_KEY, strong: true, hint: `Every credit memo of the week in ${MARKET_LABEL[mk]}: the customer credit notes Odoo posted, before tax (${CURRENCY[mk]})` }),
    ];
  };

  // ---- inventory: the database's hourly snapshot per country ----
  const stockRows = MARKETS.flatMap((mk) => [
    withTarget({ id: `inv_units:${mk}`, name: `${MARKET_LABEL[mk]} — units available`, unit: 'number', auto_key: COMPANY_KEY, hint: `Units available for use in ${MARKET_LABEL[mk]}'s warehouse (Odoo), every product added up` }),
    withTarget({ id: `inv_in_stock:${mk}`, name: `${MARKET_LABEL[mk]} — products in stock`, unit: 'percent', auto_key: COMPANY_KEY, hint: `Share of the products Odoo tracks in ${MARKET_LABEL[mk]} that have stock` }),
  ]);
  for (const r of own) {
    if (!r.key.startsWith('inv_') || r.value == null || !weeks.includes(r.week_start)) continue;
    out.set(`${r.key}|${r.week_start}`, { value: Number(r.value), note: null, origin: 'auto', updated_at: r.updated_at });
  }

  // ---- product launching: the quarter's launching projects in Asana ----
  const launchRows = () => {
    const mine = own.filter((r) => r.value != null && weeks.includes(r.week_start));
    const shares = mine.filter((r) => r.key === LAUNCH_KEYS.pct);
    if (!shares.length) return [];
    for (const r of shares) out.set(`${LAUNCH_KEYS.pct}|${r.week_start}`, { value: Number(r.value), note: null, origin: 'auto', updated_at: r.updated_at });
    // the counts behind the latest share, for the row's tooltip
    const last = shares.map((r) => r.week_start).sort().at(-1);
    const count = (key) => mine.find((r) => r.key === key && r.week_start === last)?.value;
    const [done, tasks] = [count(LAUNCH_KEYS.done), count(LAUNCH_KEYS.tasks)];
    const now = done != null && tasks != null ? ` Latest: ${Number(done).toLocaleString('en-US')} of ${Number(tasks).toLocaleString('en-US')} tasks.` : '';
    return [withTarget({ id: LAUNCH_KEYS.pct, name: '% of project launching', unit: 'percent', auto_key: COMPANY_KEY, strong: true, hint: `Of every task of the projects in the quarter's launching portfolio in Asana, the share completed when the week ended (the week in progress: so far).${now}` })];
  };

  const groups = [
    { key: 'map', label: 'MAP alignment — average of every marketplace', rows: averaged('map_pct', 'map', 'MAP %', 'The average of the MAP % of every marketplace tab') },
    { key: 'health', label: 'Listing Health — average of every store and marketplace', rows: healthRows() },
    ...MARKETS.map((mk) => ({ key: `sales_${mk}`, label: `Sales — ${MARKET_LABEL[mk]} (${CURRENCY[mk]})`, rows: salesGroup(mk) })),
    ...MARKETS.map((mk) => ({ key: `credit_${mk}`, label: `Credit memos — ${MARKET_LABEL[mk]} (${CURRENCY[mk]})`, rows: creditGroup(mk) })),
    { key: 'shipping', label: 'On-time shipping — average of every marketplace', rows: averaged(ON_TIME_ROW.role, 'on_time', 'On-time shipping', 'The average of the on-time shipping % typed on every marketplace tab') },
    { key: 'stock', label: 'Inventory available', rows: stockRows },
    { key: 'launching', label: 'Product launching — Asana', rows: launchRows() },
  ].filter((g) => g.rows.length);
  return { groups, values: out };
}
