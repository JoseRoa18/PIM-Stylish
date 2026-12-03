import { useEffect, useLayoutEffect, useRef, useState, Fragment } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Pencil, Loader2, MessageSquareText } from 'lucide-react';
import { cn } from '@/lib/cn';
import Dialog from '@/components/ui/Dialog';
import { formatValue, meetsTarget, parseInput, targetLabel, toInput } from '../lib/format';
import { sectionOf, sectionsFor } from '../lib/sections';
import { autoDescription } from '../lib/autoMetrics';
import { addWeeks, weekDays, weekRange, weekSoFar, weekStartLabel, weekTag } from '../lib/weeks';
import { dayLong, dayName, dayShort, dayTag, isSunday, isWeekend } from '../lib/days';
import { isRichNote } from '../lib/richNote';
import RichNote from './RichNote';
import NoteEditorDialog from './NoteEditorDialog';

// One market of a board as the EOS grid (user's layout choice, 2026-11-04):
// rows grouped by theme, one line each — the owner's initials, the
// measurable, its target — then the 13 weeks. A week's number is green when
// it meets the target and red when it misses it, over a faint fill of the
// same color on its cell and with no check or cross (user, 2026-11-22: "verde
// y roja la celda, algo tenue pero que se note" — the team found the marks
// worse than none; the full container fills of before 2026-11-12 were "muy
// chillones e invasivos"). The cell's tooltip and its screen-reader text say
// on / off target in words. Its owner or an admin edits it in place. The 13 weeks fit
// the page from 1440 px; narrower, the table scrolls inside itself and
// opens on the latest week.
//
// The Target cell is a button for whoever may change it (`canEditTarget(row)`;
// user, 2026-11-12): it opens the target's dialog (`onEditTarget(row, group)`).
//
// What the PIM fills is locked for everyone (user, 2026-11-23: "si PIM lo
// llena debe quedar bloqueado"): a row with an auto_key has no pencil, and a
// number the PIM wrote (origin 'auto') is no button on any row — also on one
// people type today. The database refuses both (20261123_scorecard_pim_locked.sql).
// A PIM row's Target stays the admins' to set.
//
// The Company tab draws the same grid with its own groups (`groups`: [{ key,
// label, rows }]) and no owners (`plain`); a row there may be `strong` (a
// total), carry a `hint` for its tooltip and a `targetHint` for its target's
// (where a target nobody sets comes from).
//
// A day-by-day tab draws the same grid with days for columns (`daily`; user,
// 2026-12-03: "crear otra tab … detailed, que va por día"): `weeks` holds the
// days and `thisWeek` today — the column in progress, whose numbers from the
// PIM are "so far". People type up to today; a week starts at the line before
// its Sunday, and Saturdays and Sundays are a shade darker. A text row there
// (Special activity) is written in a box that opens on a click, with bold,
// bullets and numbers (user, 2026-12-03; NoteEditorDialog, lib/richNote.js).
export default function ScorecardTable({ board, metrics, values, weeks, thisWeek, canWrite, isAdmin, onSave, onEditMetric, canEditTarget = null, onEditTarget = null, groups: ownGroups = null, plain = false, daily = false }) {
  // The tab's themes: a department's own, else the marketplaces' (sections.js).
  const sections = sectionsFor(board);
  const groups = ownGroups ?? sections.map((s) => ({ ...s, rows: metrics.filter((m) => sectionOf(m, sections) === s.key) })).filter((g) => g.rows.length);
  // The column of the week in progress: the numbers so far (user, 2026-11-06).
  const runningWeek = daily ? thisWeek : addWeeks(thisWeek, 1);
  const scroller = useRef(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    // Open on the week in progress, this week's column just before it (the coming ones, empty, sit after).
    const cur = el.querySelector('thead th[data-running]') ?? el.querySelector('thead th[data-current]');
    el.scrollLeft = cur ? Math.max(0, cur.offsetLeft + cur.offsetWidth - el.clientWidth) : el.scrollWidth;
  }, [weeks, board.key]);
  // The week header stays pinned while the page scrolls, under the page's
  // pinned controls (--sc-toolbar-h; user, 2026-11-05). When the 13 weeks fit,
  // the box only clips (no scroll box of its own) and the header itself is
  // sticky. When they do not (under ~1,650 px wide), the box scrolls sideways
  // — which stops a sticky header — so a copy of the header (aria-hidden,
  // the real one stays for screen readers) is pinned over it instead, with
  // the real columns' widths and the box's sideways scroll.
  const head = useRef(null);
  const copy = useRef(null);
  const [fits, setFits] = useState(false);
  const [layout, setLayout] = useState(null); // { widths, height, width } of the real header
  useLayoutEffect(() => {
    const el = scroller.current;
    const table = el?.querySelector('table');
    if (!el || !table) return undefined;
    const ro = new ResizeObserver(() => {
      setFits(table.offsetWidth <= el.clientWidth + 1);
      const ths = [...head.current.querySelectorAll('th')];
      setLayout({ widths: ths.map((th) => th.getBoundingClientRect().width), height: head.current.getBoundingClientRect().height, width: table.getBoundingClientRect().width });
    });
    ro.observe(el);
    ro.observe(table);
    return () => ro.disconnect();
  }, [weeks, board.key]);
  useLayoutEffect(() => {
    if (copy.current && scroller.current) copy.current.scrollLeft = scroller.current.scrollLeft;
  }, [layout, fits]);
  // Hovering a week's header shows the days its numbers cover (user,
  // 2026-11-06), at once — a native title waits a second. Drawn in <body>,
  // fixed under the header: the header boxes clip anything below them.
  const [tip, setTip] = useState(null); // { week, x, y }
  const showTip = (week, el) => {
    if (!week) { setTip(null); return; }
    const r = el.getBoundingClientRect();
    setTip({ week, x: Math.min(Math.max(r.left + r.width / 2, 150), window.innerWidth - 150), y: r.bottom + 6 });
  };
  // Any scroll (the page, the table sideways) moves the header from under it.
  useEffect(() => {
    if (!tip) return undefined;
    const hide = () => setTip(null);
    document.addEventListener('scroll', hide, true);
    return () => document.removeEventListener('scroll', hide, true);
  }, [tip]);
  const cols = 2 + weeks.length;
  const pinned = !fits && layout;
  // Wider from xl: at 17rem the owner, the PIM chip and the pencil left the name ~18 characters, and a meeting
  // read "Loss Due to Out of …" and two rows both called "Refunds Lost $ (Accumulat…" (2026-11-17). The room
  // comes from the weeks that are still empty (3.5rem each, not 4), so the 13 weeks fit at 1920 as before.
  // A plain grid (the company view: no owner, no pencil) keeps 17rem — its names fit. So does a day-by-day one:
  // its names are short, and with 3rem a day its 14 days fit a 1440 window without scrolling sideways.
  const nameCol = plain || daily ? 'w-[17rem] min-w-[17rem] max-w-[17rem]' : 'w-[17rem] min-w-[17rem] max-w-[17rem] xl:w-[21rem] xl:min-w-[21rem] xl:max-w-[21rem]';

  return (
    <div>
      {pinned && (
        <div ref={copy} aria-hidden className="sticky top-[var(--sc-toolbar-h,0px)] z-20 overflow-hidden rounded-t-2xl border-x border-t border-outline-variant" style={{ marginBottom: -(layout.height + 1) }}>
          <table className="border-separate border-spacing-0 text-body-sm" style={{ width: layout.width, tableLayout: 'fixed' }}>
            <colgroup>{layout.widths.map((w, i) => <col key={i} style={{ width: w }} />)}</colgroup>
            <thead><HeaderRow weeks={weeks} thisWeek={thisWeek} running={runningWeek} daily={daily} mode="copy" height={layout.height} nameCol={nameCol} onTip={showTip} /></thead>
          </table>
        </div>
      )}
      {/* `relative`: the cells' sr-only texts are placed inside this box instead of widening the page.
          While it scrolls sideways it takes the keyboard's focus: a viewer's grid, or a filtered one, can hold no button. */}
      <div
        ref={scroller}
        tabIndex={fits ? undefined : 0}
        onScroll={(e) => { if (copy.current) copy.current.scrollLeft = e.currentTarget.scrollLeft; }}
        className={cn('relative rounded-2xl border border-outline-variant bg-surface-container-lowest', fits ? 'overflow-clip' : 'overflow-x-auto')}
      >
      <table className="min-w-full border-separate border-spacing-0 text-body-sm">
        <caption className="sr-only">{daily ? `${board.label}, day by day, ${dayLong(weeks[0])} to ${dayLong(weeks.at(-1))}` : `${board.label} scorecard, weeks ${weekTag(weeks[0])} to ${weekTag(weeks.at(-1))}`}</caption>
        <thead ref={head}>
          <HeaderRow weeks={weeks} thisWeek={thisWeek} running={runningWeek} daily={daily} mode={fits ? 'sticky' : 'static'} nameCol={nameCol} onTip={showTip} />
        </thead>
        {groups.map((g) => (
          <tbody key={g.key}>
            <tr>
              <th scope="colgroup" colSpan={cols} className="bg-surface-container text-left pt-3 pb-1.5 text-label-md uppercase tracking-wider text-on-surface-variant border-b border-outline-variant">
                {/* the label, not the full-width cell, stays pinned while the weeks scroll */}
                <span className="sticky left-0 inline-block px-4">{g.label}</span>
              </th>
            </tr>
            {g.rows.map((m) => (
              <tr key={m.id} className="group">
                <th scope="row" className={`sticky left-0 z-10 bg-surface-container-lowest group-hover:bg-surface-container-low text-left font-normal pl-3 pr-2 py-1.5 border-b border-outline-variant ${nameCol}`}>
                  <div className="flex items-center gap-2 min-w-0">
                    {!plain && <OwnerBadge label={m.owner_label} />}
                    <span className={cn('min-w-0 flex-1 truncate text-body-md text-on-surface', m.strong && 'font-semibold')} title={[m.name, m.hint, m.owner_label && `Owner: ${m.owner_label}`, m.auto_key ? `Filled by the PIM${autoDescription(m) ? `: ${autoDescription(m)}` : ''}` : m.source && `Source: ${m.source}`].filter(Boolean).join('\n')}>
                      {m.name}
                    </span>
                    {m.auto_key && (
                      <span className="flex-shrink-0 px-1.5 rounded text-label-sm bg-secondary-container text-on-secondary-container" title="Filled by the PIM">
                        PIM<span className="sr-only">: filled by the PIM</span>
                      </span>
                    )}
                    {!m.auto_key && m.source && <span className="sr-only">Source: {m.source}</span>}
                    {isAdmin && !m.auto_key && (
                      <button type="button" onClick={() => onEditMetric(m)} aria-label={`Edit ${m.name}`} title="Edit measurable" className="relative flex-shrink-0 p-[5px] rounded-full text-on-surface-variant/70 hover:text-on-surface hover:bg-surface-container-high transition-colors after:absolute after:-inset-1.5">
                        <Pencil className="w-3.5 h-3.5" aria-hidden />
                      </button>
                    )}
                  </div>
                </th>
                <td className="border-b border-outline-variant text-right text-on-surface-variant whitespace-nowrap tabular-nums">
                  {canEditTarget?.(m) ? (
                    <button
                      type="button"
                      onClick={() => onEditTarget(m, g)}
                      aria-label={`Target of ${m.name}: ${targetLabel(m) || 'none'}. Change`}
                      title={targetLabel(m) ? 'Change the target' : 'Set the target'}
                      className="w-full min-h-[2.25rem] px-3 py-1.5 text-right hover:bg-on-surface/5 hover:text-on-surface focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary rounded-sm"
                    >
                      {targetLabel(m) || <span aria-hidden>—</span>}
                    </button>
                  ) : (
                    <div className="px-3 py-1.5" title={m.targetHint}>{targetLabel(m) || <><span aria-hidden>—</span><span className="sr-only">No target</span></>}</div>
                  )}
                </td>
                {weeks.map((w) => (
                  <ValueCell
                    key={w}
                    metric={m}
                    week={w}
                    row={values.get(`${m.id}|${w}`)}
                    current={w === thisWeek}
                    running={w === runningWeek}
                    editable={canWrite(m) && w <= thisWeek && values.get(`${m.id}|${w}`)?.origin !== 'auto'}
                    daily={daily}
                    onSave={onSave}
                  />
                ))}
              </tr>
            ))}
          </tbody>
        ))}
      </table>
      </div>
      {tip && createPortal(
        <div aria-hidden className="fixed z-50 -translate-x-1/2 pointer-events-none rounded-lg bg-inverse-surface text-on-inverse-surface px-3 py-2 shadow-lg whitespace-nowrap text-center" style={{ left: tip.x, top: tip.y }}>
          {daily ? (
            <>
              <div className="text-label-md font-semibold">{dayLong(tip.week)}</div>
              {tip.week >= thisWeek && <div className="text-label-sm opacity-80">{tip.week === thisWeek ? 'Today — the PIM\'s numbers so far' : 'Upcoming'}</div>}
            </>
          ) : (
            <>
              <div className="text-label-md font-semibold">{weekTag(tip.week)} · numbers of</div>
              <div className="text-body-sm">{weekDays(addWeeks(tip.week, -1))}</div>
              {tip.week > thisWeek && <div className="text-label-sm opacity-80">{tip.week === runningWeek ? 'In progress — numbers so far, updated every hour' : 'Upcoming'}</div>}
            </>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}

/**
 * The header row. `mode`: 'sticky' = the real header pins itself (the table
 * fits); 'static' = the real header under its pinned copy; 'copy' = that copy.
 * The measurable's column stays pinned at the left in every mode.
 */
function HeaderRow({ weeks, thisWeek, running, daily = false, mode, height, nameCol, onTip }) {
  const top = mode === 'sticky' ? 'sticky top-[var(--sc-toolbar-h,0px)]' : '';
  return (
    <tr style={height ? { height } : undefined}>
      <th scope="col" className={cn(top, 'sticky left-0', mode === 'sticky' ? 'z-[25]' : 'z-10', 'bg-surface-container-low text-left px-4 py-2.5 text-label-md text-on-surface-variant border-b border-outline-variant', nameCol)}>Measurable</th>
      <th scope="col" className={cn(top, mode === 'sticky' && 'z-20', 'bg-surface-container-low text-right px-3 py-2.5 text-label-md text-on-surface-variant border-b border-outline-variant whitespace-nowrap')}>Target</th>
      {/* A column holds the numbers of the week before it (W44 = Oct 25 – 31), so its dates are that week's. */}
      {weeks.map((w) => (
        <th key={w} scope="col" data-current={w === thisWeek ? '' : undefined} data-running={w === running ? '' : undefined} onMouseEnter={(e) => onTip?.(w, e.currentTarget)} onMouseLeave={() => onTip?.(null)} className={cn(top, mode === 'sticky' && 'z-20', 'px-2 py-2 text-right border-b border-outline-variant whitespace-nowrap', daily ? 'min-w-[3rem]' : 'min-w-[3.5rem]', daily && isSunday(w) && 'border-l', w === thisWeek ? 'bg-primary-container text-on-primary-container' : daily && isWeekend(w) ? 'bg-surface-container text-on-surface-variant' : 'bg-surface-container-low text-on-surface-variant')}>
          {daily ? (
            <>
              <span className="block text-label-md">{dayName(w)}</span>
              <span className="block text-label-sm font-normal">
                <span aria-hidden>{dayShort(w)}</span>
                {mode !== 'copy' && <span className="sr-only">, {dayLong(w)}{w === thisWeek ? ', today' : w > thisWeek ? ', upcoming' : ''}</span>}
              </span>
            </>
          ) : (
            <>
              <span className="block text-label-md">{weekTag(w)}</span>
              <span className="block text-label-sm font-normal">
                <span aria-hidden>{weekStartLabel(addWeeks(w, -1))}</span>
                {mode !== 'copy' && <span className="sr-only">, numbers of {weekDays(addWeeks(w, -1))}{w === thisWeek ? ', this week' : w > thisWeek ? ', upcoming' : ''}</span>}
              </span>
            </>
          )}
        </th>
      ))}
    </tr>
  );
}

function initials(label) {
  const parts = label.trim().split(/\s+/);
  return (parts.length > 1 ? parts[0][0] + parts.at(-1)[0] : parts[0].slice(0, 2)).toUpperCase();
}

/** The owner as initials; the full name is the tooltip and what a screen reader hears. */
function OwnerBadge({ label }) {
  if (!label) {
    return (
      <span title="No owner" className="flex-shrink-0 w-6 h-6 rounded-full border border-dashed border-outline text-on-surface-variant text-label-sm flex items-center justify-center">
        <span aria-hidden>–</span>
        <span className="sr-only">No owner.</span>
      </span>
    );
  }
  return (
    <span title={label} className="flex-shrink-0 w-6 h-6 rounded-full bg-secondary-container text-on-secondary-container text-label-sm font-semibold flex items-center justify-center">
      <span aria-hidden>{initials(label)}</span>
      <span className="sr-only">Owner {label}.</span>
    </span>
  );
}

function ValueCell({ metric, week, row, current, running, editable, daily = false, onSave }) {
  const [draft, setDraft] = useState(null); // text while editing
  const [saving, setSaving] = useState(false);
  const [reading, setReading] = useState(false); // a long note open in full
  const [writing, setWriting] = useState(false); // the box a text row of a day-by-day tab is written in
  // A text row of a day-by-day tab is written in that box, with formatting; anywhere else a cell is typed in place.
  const boxed = daily && metric.unit === 'text';
  const shown = formatValue(metric.unit, row);
  // A week in progress is never judged against the target: sales at mid-week would always miss it.
  const ok = running ? null : meetsTarget(metric, row?.value);
  // On / off target is the number's own color over a faint fill of its cell; any other cell keeps only the tint of the week under review.
  const column = ok === true ? 'bg-success-tint' : ok === false ? 'bg-error-tint' : current ? 'bg-primary-container/25' : daily && isWeekend(week) ? 'bg-surface-container-low' : '';
  // A day-by-day tab: a week starts at the line before its Sunday.
  const edge = daily && isSunday(week) ? 'border-l' : '';
  // "So far": the PIM's number of the column in progress. On a day-by-day tab people type today's own numbers too — those are final.
  const soFarNow = running && (!daily || row?.origin === 'auto');
  const ink = ok === true ? 'text-success' : ok === false ? 'text-error' : '';
  const isText = metric.unit === 'text' || (row?.value == null && row?.note);
  const longNote = isText && (shown.length > 7 || shown.includes('\n'));
  const label = daily ? `${metric.name}, ${dayTag(week)}` : `${metric.name}, ${weekTag(week)} (numbers of ${weekRange(addWeeks(week, -1))})`;

  async function commit() {
    const text = draft;
    setDraft(null);
    if (text == null || text.trim() === toInput(metric.unit, row).trim()) return;
    setSaving(true);
    try {
      await onSave(metric, week, parseInput(metric.unit, text));
    } finally {
      setSaving(false);
    }
  }

  const content = (
    <>
      {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin ml-auto" aria-label="Saving" /> : (
        <span className={cn('flex items-center justify-end gap-1', isText && 'justify-start')}>
          {/* a number the PIM filled carries a dot; the row says PIM */}
          {row?.origin === 'auto' && <span className="w-1.5 h-1.5 rounded-full bg-secondary flex-shrink-0" aria-hidden />}
          {/* a long note shows as an icon so the 13 weeks keep fitting; its text is the tooltip and the sr-only line */}
          {longNote ? (
            <>
              <MessageSquareText className="w-4 h-4 flex-shrink-0 text-on-surface-variant" aria-hidden />
              <span className="sr-only">{shown}</span>
            </>
          ) : (
            <span className={cn('whitespace-nowrap', isText ? 'text-left' : 'tabular-nums', soFarNow && 'italic text-on-surface-variant')}>{shown}</span>
          )}
        </span>
      )}
      {ok != null && <span className="sr-only">{ok ? ' — meets the target' : ' — misses the target'}</span>}
      {row?.origin === 'auto' && <span className="sr-only"> — filled by the PIM</span>}
      {soFarNow && row && <span className="sr-only">{daily ? ' — so far today' : ' — so far this week'}</span>}
    </>
  );
  const updated = row ? new Date(row.updated_at).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '';
  const soFar = soFarNow && row ? (daily ? `So far today · updated ${updated}` : `So far: ${weekSoFar(addWeeks(week, -1))} · updated ${updated}`) : null;
  const title = [soFar, ok === true ? 'On target' : ok === false ? 'Off target' : null, row?.note && row?.value != null ? row.note : isText ? shown : null, row?.origin === 'auto' ? 'Filled by the PIM' : null].filter(Boolean).join(' · ') || undefined;

  // What the box saves: its HTML as the day's note, or nothing when it was left empty.
  async function saveNote(html) {
    setSaving(true);
    try {
      await onSave(metric, week, html ? { value: null, note: html } : null);
    } finally {
      setSaving(false);
    }
  }

  if (draft != null) {
    return (
      // The input takes the cell's own box (no minimum width, the button's
      // height): typing a number never widens the column or moves the row
      // (user, 2026-11-05). size={1}: an input's default 20-character width
      // would otherwise count in the table's column sizing.
      <td className={cn('border-b border-outline-variant p-0', column, edge)}>
        <input
          autoFocus
          size={1}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); }
            if (e.key === 'Escape') { e.preventDefault(); setDraft(null); }
          }}
          aria-label={`${label}${metric.unit === 'percent' ? ', in percent' : ''}`}
          className={cn('block w-full min-w-0 h-[2.25rem] px-2 rounded-sm border border-primary bg-surface text-body-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary/30', isText ? 'text-left' : 'text-right tabular-nums')}
        />
      </td>
    );
  }
  return (
    <td className={cn('border-b border-outline-variant', column, ink, edge)} title={title}>
      {boxed && editable ? (
        // The cell opens the box it is written in — to write a note, or to change the one it holds.
        <button
          type="button"
          onClick={() => setWriting(true)}
          aria-label={`${label}: ${shown ? 'edit the note' : 'empty. Write a note'}`}
          className="w-full min-h-[2.25rem] px-2 py-1.5 text-left hover:bg-on-surface/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary rounded-sm"
        >
          {content}
        </button>
      ) : longNote ? (
        // A long note (the AI's "Actions taken" note, a typed comment) opens in
        // full to read or copy (user, 2026-11-05); Edit is in the dialog when the cell is editable.
        <button
          type="button"
          onClick={() => setReading(true)}
          aria-label={`${label}: read the note`}
          className="w-full min-h-[2.25rem] px-2 py-1.5 text-left hover:bg-on-surface/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary rounded-sm"
        >
          {content}
        </button>
      ) : editable ? (
        <button
          type="button"
          onClick={() => setDraft(toInput(metric.unit, row))}
          aria-label={`${label}: ${shown || 'empty'}. Edit`}
          className="w-full min-h-[2.25rem] px-2 py-1.5 text-right hover:bg-on-surface/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary rounded-sm"
        >
          {content}
        </button>
      ) : (
        <div className="px-2 py-1.5 text-right min-h-[2.25rem] flex items-center justify-end">{content}</div>
      )}
      {reading && (
        <NoteDialog
          title={metric.name}
          subtitle={`${daily ? dayLong(week) : `${weekTag(week)} · numbers of ${weekRange(addWeeks(week, -1))}`}${row?.origin === 'auto' ? ' · written by the PIM' : ''}`}
          text={shown}
          html={isRichNote(row?.note) ? row.note : null}
          onClose={() => setReading(false)}
          onEdit={editable ? () => { setReading(false); setDraft(toInput(metric.unit, row)); } : null}
        />
      )}
      {writing && (
        <NoteEditorDialog
          title={metric.name}
          subtitle={dayLong(week)}
          note={row?.note ?? ''}
          onSave={saveNote}
          onClose={() => setWriting(false)}
        />
      )}
    </td>
  );
}

/**
 * A note the PIM writes in blocks (a blank line between them): one card per
 * block, its first line as the heading, "Label: value" lines aligned and "• "
 * lines as a list. Any other note (a typed one) stays plain text.
 */
function NoteBody({ text }) {
  const blocks = text.split(/\n\s*\n/).map((b) => b.split('\n'));
  if (blocks.length < 2) return <p className="whitespace-pre-wrap select-text text-body-md text-on-surface leading-relaxed">{text}</p>;
  return (
    <div className="space-y-3 select-text">
      {blocks.map((lines, i) => {
        if (lines.length === 1) return <p key={i} className="text-body-md text-on-surface-variant">{lines[0]}</p>;
        const [title, drop] = lines[0].split(' — ');
        const fields = lines.slice(1).map((l) => l.match(/^([A-Z][A-Za-z ]+):\s*(.*)$/)).filter((m) => m && !m[0].startsWith('•') && m[2]);
        const bullets = lines.slice(1).filter((l) => l.startsWith('• ')).map((l) => l.slice(2));
        const listLabel = lines.slice(1).find((l) => /^[A-Z][A-Za-z ]+:$/.test(l))?.slice(0, -1);
        return (
          <section key={i} className="rounded-xl border border-outline-variant bg-surface-container-low p-3">
            <h3 className="flex items-baseline justify-between gap-3 text-label-lg font-semibold text-on-surface">
              <span>{title}</span>
              {drop && <span className="text-error whitespace-nowrap">{drop}</span>}
            </h3>
            {fields.length > 0 && (
              <dl className="mt-2 grid grid-cols-[5.5rem_1fr] gap-x-3 gap-y-1 text-body-sm">
                {fields.map((m) => (
                  <Fragment key={m[1]}>
                    <dt className="text-on-surface-variant">{m[1]}</dt>
                    <dd className="text-on-surface">{m[2]}</dd>
                  </Fragment>
                ))}
              </dl>
            )}
            {bullets.length > 0 && (
              <div className="mt-2 text-body-sm">
                {listLabel && <p className="text-on-surface-variant">{listLabel}</p>}
                <ul className="mt-0.5 list-disc pl-4 space-y-0.5 text-on-surface">
                  {bullets.map((b) => <li key={b}>{b}</li>)}
                </ul>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

/**
 * A note in full: easy to read and to copy. In a portal (inside the <td> the
 * cell's tooltip showed over the text) into <main>, not <body>: there the
 * dialog's header became a second banner landmark.
 */
function NoteDialog({ title, subtitle, text, html = null, onClose, onEdit }) {
  const [copied, setCopied] = useState(null); // 'ok' | 'error'
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied('ok');
    } catch {
      setCopied('error');
    }
  }
  return createPortal(
    <Dialog
      onClose={onClose}
      title={title}
      subtitle={subtitle}
      maxWidth="max-w-xl"
      footer={(
        <>
          {copied && (
            <span role="status" className={cn('mr-auto text-body-sm', copied === 'ok' ? 'text-on-surface-variant' : 'text-error')}>
              {copied === 'ok' ? 'Copied to the clipboard.' : 'The browser did not let the page copy — select the text and copy it.'}
            </span>
          )}
          {onEdit && (
            <button type="button" onClick={onEdit} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors">
              <Pencil className="w-3.5 h-3.5" aria-hidden />
              Edit
            </button>
          )}
          <button type="button" onClick={copy} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-primary text-on-primary text-label-md font-semibold hover:opacity-90 transition-opacity">
            {copied === 'ok' ? <Check className="w-3.5 h-3.5" aria-hidden /> : <Copy className="w-3.5 h-3.5" aria-hidden />}
            Copy
          </button>
        </>
      )}
    >
      {/* a note written with formatting is drawn with it; Copy still copies its words */}
      {html ? <RichNote html={html} /> : <NoteBody text={text} />}
    </Dialog>,
    document.getElementById('main-content') ?? document.body,
  );
}
