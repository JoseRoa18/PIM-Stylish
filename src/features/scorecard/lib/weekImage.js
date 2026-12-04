import { etToday } from '@/features/pricing/lib/promoCalendar';
import { formatValue, targetLabel } from './format';
import { statusOf, summarizeWeek } from './status';
import { addDays, addWeeks, weekRange, weekSoFar, weekTag } from './weeks';

// One week of a scorecard tab as a picture to send (user, 2026-12-04: "un botón
// que me saque los KPI y al mismo tiempo que solo me muestre el de la semana
// actual" — the status of a marketplace was a screen capture of the whole grid,
// thirteen weeks wide). This module says WHAT the picture holds, as plain data:
// the tab, the week and the days its numbers cover, the week's counters, and
// each measurable with its target and that week's number. lib/weekImageCanvas.js
// draws it.
//
// The same rules as the grid: a number is on / off target by statusOf, a week in
// progress is never judged (its numbers are "so far"), a percentage and money
// read as the cells write them. A text row (the notes) is left out unless asked
// for, and then written in full under its theme.

/** The days a column's numbers cover, with their year: "Nov 22 – 28, 2026" — for the week in progress, its days so far. */
export function weekPeriod(week, running = false, today = etToday()) {
  const first = addWeeks(week, -1); // a column holds the numbers of the week before it
  const end = addDays(first, 6);
  const last = running && today < end ? today : end;
  return `${running ? weekSoFar(first, today) : weekRange(first)}, ${last.slice(0, 4)}`;
}

/**
 * What the picture of `week` holds. `groups` = [{ key, label, rows }] as the
 * grid draws them, `values` = the grid's own map (`<row id>|<week>` → value).
 *   → { title, tag, period, running, summary, groups: [{ label, rows, notes }], noteCount }
 * A row is { name, value, target, status: 'on' | 'off' | null, strong, words };
 * `words` marks a typed comment standing where a number would. `noteCount` is
 * how many notes the week holds, whether they are in the picture or not.
 */
export function weekImageModel({ title, groups, values, week, thisWeek, today = etToday(), notes = false }) {
  const running = week > thisWeek;
  const all = groups.flatMap((g) => g.rows);
  const cell = (m) => values.get(`${m.id}|${week}`);
  const { total, filled, on, off, none } = summarizeWeek(all, values, week);
  const noteOf = (m) => formatValue('text', cell(m));
  const out = [];
  for (const g of groups) {
    const rows = g.rows.filter((m) => m.unit !== 'text').map((m) => {
      const row = cell(m);
      const status = running ? null : statusOf(m, row);
      return {
        name: m.name,
        value: formatValue(m.unit, row),
        target: targetLabel(m),
        status: status === 'on' || status === 'off' ? status : null,
        strong: Boolean(m.strong),
        words: Boolean(row && row.value == null && row.note),
      };
    });
    const texts = notes ? g.rows.filter((m) => m.unit === 'text').map((m) => ({ name: m.name, text: noteOf(m) })).filter((n) => n.text) : [];
    if (rows.length || texts.length) out.push({ label: g.label, rows, notes: texts });
  }
  return {
    title,
    tag: weekTag(week),
    period: weekPeriod(week, running, today),
    running,
    summary: { total, filled, on: running ? 0 : on, off: running ? 0 : off, none: running ? 0 : none },
    groups: out,
    noteCount: all.filter((m) => m.unit === 'text' && noteOf(m)).length,
  };
}

/** The picture in a sentence, for whoever cannot see it. */
export function weekImageAlt(model) {
  const { title, tag, period, running, summary } = model;
  const judged = running ? 'numbers so far' : [`${summary.on} on target`, `${summary.off} off target`, `${summary.none} without a target`].join(', ');
  return `${title}, ${tag}, numbers of ${period}: ${summary.filled} of ${summary.total} measurables filled, ${judged}.`;
}

/** "EOS_ScoreCard_BBB_Overstock_USA_W48_2026.png" */
export function weekImageFileName(model) {
  const slug = model.title.replace(/[&']/g, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return `EOS_ScoreCard_${slug}_${model.tag}_${model.period.slice(-4)}.png`;
}
