// The EOS ScoreCard tabs — one per marketplace sheet of the company's
// "2026 Company ScoreCard.xlsx" (user, 2026-11-03). For each market a tab
// covers, `channels` are the promotion channel keys (promoChannels.js) whose
// promotions and deals it counts, and `align` the Price Alignment targets
// (priceAlignment.js ALIGN_TARGETS) its MAP % reads. Lowe's is the USA
// channel (its sheet said Canada, but its sales are in USD); BB&B and
// Overstock share one sheet and one exclusion switch. `serverFill` boards
// also get the server-side numbers (Odoo orders, stock, Activity Log; never
// ShipStation on a marketplace tab — user, 2026-11-17) — every tab since 2026-11-05 (BOARDS in
// scorecard-fill says how to find each one's orders in Odoo).
export const BOARDS = [
  {
    key: 'amazon',
    label: 'Amazon',
    serverFill: true,
    markets: {
      ca: { channels: ['amazon_ca'], align: ['amazon_ca'] },
      us: { channels: ['amazon_us'], align: ['amazon_us'] },
    },
  },
  {
    key: 'wayfair',
    label: 'Wayfair',
    serverFill: true,
    markets: {
      ca: { channels: ['wayfair_ca'], align: ['wayfair_ca'] },
      us: { channels: ['wayfair_us'], align: ['wayfair_us'] },
    },
  },
  {
    key: 'homedepot_ca', // the key stays: the tab holds both countries since 2026-11-09
    label: 'Home Depot',
    serverFill: true,
    markets: {
      ca: { channels: ['homedepot_ca'], align: ['homedepot_ca'] },
      us: { channels: ['homedepot_us'], align: ['homedepot_us'] },
    },
  },
  { key: 'lowes', label: "Lowe's", serverFill: true, markets: { us: { channels: ['lowes_us'], align: ['lowes_us'] } } },
  { key: 'menards', label: 'Menards', serverFill: true, markets: { us: { channels: ['menards'], align: ['menards'] } } },
  { key: 'bestbuy', label: 'Best Buy', serverFill: true, markets: { ca: { channels: ['bestbuy'], align: ['bestbuy'] } } },
  {
    key: 'walmart',
    label: 'Walmart',
    serverFill: true,
    markets: {
      ca: { channels: ['walmart_ca'], align: ['walmart_ca'] },
      us: { channels: ['walmart_us'], align: ['walmart_us'] },
    },
  },
  { key: 'rona', label: 'Rona', serverFill: true, markets: { ca: { channels: ['rona'], align: ['rona'] } } },
  { key: 'bbb_overstock', label: 'BB&B / Overstock', serverFill: true, markets: { us: { channels: ['bbb', 'overstock'], align: ['bbb_us', 'overstock_us'] } } },
  {
    key: 'sinksdirect',
    label: 'Sinks Direct',
    // Its orders / stock / Activity Log rows are filled by the scorecard-fill
    // edge function (BOARDS there says how to find the store in Odoo).
    serverFill: true,
    markets: {
      ca: { channels: ['wix_sinksdirect_ca'], align: ['sinksdirect_ca'] },
      us: { channels: ['wix_sinksdirect_us'], align: ['sinksdirect_us'] },
    },
  },
];

// The tabs that are a department's own EOS scorecard, not a marketplace's
// (user, 2026-11-16: "Debemos crear ahora el EOS para Operations"). They keep
// their measurables in the same tables (scorecard_metrics.board = the key) and
// draw the same grid, with these differences:
//   · `sections` — their own themes, in order (a marketplace tab uses SECTIONS
//     of sections.js). Every measurable names one.
//   · `shared` — a measurable may belong to both countries (market NULL): it
//     shows under Canada and under USA.
//   · the rows the PIM fills are its own kind (`ops` keys in autoMetrics.js),
//     worked out by scorecard-fill for this board when it is asked for by name
//     (`serverFill`; supabase/functions/_shared/scorecardOperations.ts).
//   · no `channels` / `align`: nothing is read from the PIM's promotions or
//     Price Alignment in the browser.
// Who sees one is app_settings 'scorecard_restricted_boards' (see
// 20261116_scorecard_operations.sql): while its key is there, only the emails
// listed; without it, everyone.
//
// A `daily` tab goes by day instead of by week (user, 2026-12-03: "crear otra
// tab pero que diga Canadá y USA pero detailed, que va por día"): its columns
// are days, its numbers live in scorecard_daily_values, and the rows the PIM
// fills there are their own kind (`daily` keys in autoMetrics.js), worked out
// by scorecard-fill with the board named in `fillBoard`. `viewersOf`: the tab
// is for the people of that board — the database says the same
// (scorecard_hidden_boards, 20261203_scorecard_daily.sql), so opening
// Operations to a person opens both.
export const DEPARTMENT_BOARDS = [
  {
    key: 'operations',
    label: 'Operations',
    department: true,
    shared: true,
    serverFill: true,
    markets: { ca: {}, us: {} },
    sections: [
      // Warehouse is the first theme (user, 2026-11-23: "este debe ir de primero").
      { key: 'warehouse', label: 'Warehouse' },
      { key: 'care', label: 'Customer care' },
      { key: 'returns', label: 'Returns' },
      // Sales (user, 2026-11-23, about Open Box sales: "esto es sales, no
      // inventory purchasing, hay que moverlo").
      { key: 'sales', label: 'Sales' },
      { key: 'inventory', label: 'Inventory & purchasing' },
      // The last theme also takes a row whose theme the tab does not know (sectionOf).
      // "Same-day shipping" since 2026-11-23 (user: "se cambia on time shipping
      // a same day shipping"); its rows carry only their marketplace, since the
      // theme already says what is measured. Only on this tab.
      { key: 'shipping', label: 'Same-day shipping' },
    ],
  },
  {
    key: 'operations_daily',
    label: 'Operations · Detailed',
    department: true,
    daily: true,
    viewersOf: 'operations',
    fillBoard: 'operations',
    serverFill: true,
    markets: { ca: {}, us: {} },
    sections: [{ key: 'day', label: 'Day by day' }],
  },
];
/** The key under which a tab's viewers are listed (its own, or the tab it follows). */
export const viewersKey = (board) => board.viewersOf ?? board.key;

export const BOARD_BY_KEY = Object.fromEntries([...DEPARTMENT_BOARDS, ...BOARDS].map((b) => [b.key, b]));
export const MARKET_LABEL = { ca: 'Canada', us: 'USA' };
