import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertCircle, Check, ChevronLeft, ChevronRight, Plus, RefreshCw } from 'lucide-react';
import { useAuth } from '@/features/auth/AuthContext';
import { cn } from '@/lib/cn';
import { etToday } from '@/features/pricing/lib/promoCalendar';
import { BOARDS, BOARD_BY_KEY, DEPARTMENT_BOARDS, MARKET_LABEL, viewersKey } from '@/features/scorecard/lib/boards';
import { FIRST_WEEK, addDays, addWeeks, spanLabel, weekRange, weekStartOf, weekTag, weeksEnding } from '@/features/scorecard/lib/weeks';
import { FIRST_DAY, daySpan, dayTag, daysEnding, weekEndOf } from '@/features/scorecard/lib/days';
import { isStatusFilter, judgedWeek, rowsWithStatus, summarizeWeek } from '@/features/scorecard/lib/status';
import { computeAutoValues, isServerKey } from '@/features/scorecard/lib/autoMetrics';
import { getRestrictedBoards, listMetrics, listPeople, listValues, refreshServerNumbers, saveAutoValues, saveValue, setMetricTarget } from '@/features/scorecard/api/scorecard';
import ScorecardTable from '@/features/scorecard/components/ScorecardTable';
import WeekImageButton from '@/features/scorecard/components/WeekImageButton';
import { groupsOf } from '@/features/scorecard/lib/sections';
import MetricDialog from '@/features/scorecard/components/MetricDialog';
import TargetDialog from '@/features/scorecard/components/TargetDialog';
import CompanyBoard from '@/features/scorecard/components/CompanyBoard';
import WeekStrip, { NoMatch } from '@/features/scorecard/components/WeekStrip';
import { COMPANY_BOARD, COMPANY_KEY } from '@/features/scorecard/lib/company';
import { getCompanyViewers } from '@/features/scorecard/api/company';

const WEEKS_SHOWN = 13;
// A day-by-day tab shows two weeks, Sunday to Saturday, and moves a week at a time.
const DAYS_SHOWN = 14;
// Opening a tab works its live rows out again unless they were in the last
// 15 minutes (user, 2026-11-10); the crons fill them in between.
const AUTO_FRESH_MS = 15 * 60 * 1000;

// EOS ScoreCard (user, 2026-11-03): the weekly measurables of each
// marketplace, one tab per sheet of the company's scorecard workbook — and,
// since 2026-11-16, of a department (Operations), for the people it is open to.
export default function Scorecard() {
  const { user, isAdmin, canEdit } = useAuth();
  const [params, setParams] = useSearchParams();
  const requested = params.get('board');
  // A department's tab can be for some people only (user, 2026-11-16: "por los
  // momentos hazlo solo visible para mí"): `restricted` says who sees which —
  // null while it is read, false if it could not be, and then no department
  // tab is offered. Nobody else gets the button, its address shows them the
  // first marketplace, and the database refuses them its rows.
  const [restricted, setRestricted] = useState(null);
  useEffect(() => {
    getRestrictedBoards().then(setRestricted).catch(() => setRestricted(false));
  }, []);
  const email = user?.email?.toLowerCase() ?? '';
  // A tab that follows another's viewers (the day-by-day tab of Operations) is listed under that one's key.
  const departmentTabs = restricted ? DEPARTMENT_BOARDS.filter((b) => !(viewersKey(b) in restricted) || restricted[viewersKey(b)].includes(email)) : [];
  // A department's tab asked for before that is known: nothing loads until it is.
  const waiting = restricted === null && DEPARTMENT_BOARDS.some((b) => b.key === requested);
  const boardKey = [...departmentTabs, ...BOARDS].some((b) => b.key === requested) ? requested : BOARDS[0].key;
  const board = BOARD_BY_KEY[boardKey];
  // The Company tab — the whole company in one grid — is for its viewers only
  // (user, 2026-11-11): nobody else gets its button, and its address shows
  // them the first marketplace instead. The database refuses its own numbers
  // to them too.
  const [companyViewers, setCompanyViewers] = useState([]);
  useEffect(() => {
    getCompanyViewers().then(setCompanyViewers).catch(() => {});
  }, []);
  const seesCompany = Boolean(user?.email) && companyViewers.includes(user.email.toLowerCase());
  const companyMode = seesCompany && params.get('board') === COMPANY_KEY;
  // One market at a time (Canada / USA) when the board sells in both.
  const boardMarkets = Object.keys(board.markets);
  const market = boardMarkets.includes(params.get('market')) ? params.get('market') : boardMarkets[0];
  const thisWeek = weekStartOf();
  // The column of the week in progress (its numbers so far): the grid ends on it.
  const runningWeek = addWeeks(thisWeek, 1);
  const [endWeek, setEndWeek] = useState(runningWeek);
  // Never before W44, where the scorecard starts (FIRST_WEEK). Until 13 weeks
  // have passed the grid is W44 and the 12 weeks after it — the coming ones
  // empty, filled week by week — so it keeps the EOS sheet's 13 columns
  // (user, 2026-11-05: one column alone "se ve horrible"); then it slides.
  const weeks = useMemo(() => {
    const last = weeksEnding(endWeek, WEEKS_SHOWN);
    return last[0] < FIRST_WEEK ? weeksEnding(addWeeks(FIRST_WEEK, WEEKS_SHOWN - 1), WEEKS_SHOWN) : last;
  }, [endWeek]);
  // A day-by-day tab ("Operations · Detailed", user 2026-12-03): its columns are
  // days — the week in progress and the one before it, never before the
  // scorecard's first day — and today is the column in progress.
  const daily = Boolean(board.daily) && !companyMode;
  const today = etToday();
  const [endDay, setEndDay] = useState(() => weekEndOf(etToday()));
  const days = useMemo(() => {
    const last = daysEnding(endDay, DAYS_SHOWN);
    return last[0] < FIRST_DAY ? daysEnding(addDays(FIRST_DAY, DAYS_SHOWN - 1), DAYS_SHOWN) : last;
  }, [endDay]);
  // The grid's columns and the one that is "now": weeks and this week, or days and today.
  const cols = daily ? days : weeks;
  const nowCol = daily ? today : thisWeek;
  const [metrics, setMetrics] = useState(null);
  const [values, setValues] = useState(() => new Map());
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [auto, setAuto] = useState(null); // { state: 'running' | 'done' | 'error', text }
  const [people, setPeople] = useState([]);
  const [editing, setEditing] = useState(null); // a measurable, or { isNew: true }
  const [targeting, setTargeting] = useState(null); // the measurable whose target is being changed
  const autoDone = useRef(new Set());
  const boardTabs = useRef(null);
  // The pinned controls: their height (the table's week header pins under
  // them) and whether they are pinned now (a line under them).
  const toolbar = useRef(null);
  const stickSentinel = useRef(null);
  const [toolbarH, setToolbarH] = useState(0);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const el = toolbar.current;
    if (!el) return undefined;
    // Pinned from lg only: on a phone the controls wrap to a third of the screen.
    const wide = window.matchMedia('(min-width: 1024px)');
    const ro = new ResizeObserver(() => setToolbarH(wide.matches ? el.offsetHeight : 0));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const el = stickSentinel.current;
    if (!el) return undefined;
    const io = new IntersectionObserver(([entry]) => setStuck(!entry.isIntersecting), { root: document.getElementById('main-content') });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // On a phone a track of tabs scrolls: keep the chosen one in view — also once
  // this person's own tabs are known, which draws the tracks again.
  useEffect(() => {
    boardTabs.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [boardKey, companyMode, seesCompany, restricted]);

  // The board's measurables and the shown weeks' values. (The Company tab
  // loads its own.)
  useEffect(() => {
    if (companyMode || waiting) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const ms = await listMetrics(boardKey);
        const vals = await listValues(ms.map((m) => m.id), cols[0], cols.at(-1), { daily });
        if (cancelled) return;
        setError(null);
        setMetrics(ms);
        setValues(vals);
      } catch (err) {
        if (!cancelled) setError(err);
      }
    })();
    return () => { cancelled = true; };
  }, [boardKey, cols, daily, companyMode, waiting]);

  useEffect(() => {
    if (!isAdmin) return;
    listPeople().then(setPeople).catch(() => {});
  }, [isAdmin]);

  // The browser-side PIM numbers (Price Alignment, promotions) of this week's
  // column and the week in progress: worked out when an editor opens the
  // board, again after 3 h. The server-side ones (Odoo orders, stock, Activity
  // Log) come from the scorecard-fill crons, or "Refresh PIM numbers".
  // Returns how many were saved.
  const fillAuto = useCallback(async (ms, vals, { force = false, report = true } = {}) => {
    const dueIn = (column) => ms.filter((m) => {
      if (!m.auto_key || isServerKey(m.auto_key)) return false;
      const row = vals.get(`${m.id}|${column}`);
      // The row is the PIM's: a number typed or imported this week is replaced.
      if (!row || row.origin !== 'auto') return true;
      return force || Date.now() - new Date(row.updated_at).getTime() > AUTO_FRESH_MS;
    });
    const plan = [thisWeek, runningWeek].map((column) => ({ column, due: dueIn(column) })).filter((p) => p.due.length);
    if (!plan.length) return 0;
    const count = plan.reduce((n, p) => n + p.due.length, 0);
    if (report) setAuto({ state: 'running', text: `Working out ${count} number${count === 1 ? '' : 's'} from the PIM…` });
    try {
      const saved = [];
      for (const { column, due } of plan) {
        const computed = await computeAutoValues(boardKey, due, column, etToday());
        saved.push(...await saveAutoValues(column, [...computed].map(([metricId, value]) => ({ metricId, value }))));
      }
      setValues((prev) => {
        const next = new Map(prev);
        for (const v of saved) next.set(`${v.metric_id}|${v.week_start}`, v);
        return next;
      });
      if (report) setAuto({ state: 'done', count: saved.length, text: `${saved.length} number${saved.length === 1 ? '' : 's'} of ${weekTag(thisWeek)} and ${weekTag(runningWeek)} filled from the PIM.` });
      return saved.length;
    } catch (err) {
      if (!report) throw err;
      setAuto({ state: 'error', text: `The PIM's numbers could not be worked out: ${err.message}` });
      return 0;
    }
  }, [boardKey, thisWeek, runningWeek]);

  // "Refresh PIM numbers": the server's (Odoo orders…) and the browser's.
  async function refreshAll() {
    setAuto({ state: 'running', text: board.serverFill ? "Reading Odoo's orders and the PIM…" : 'Working out the PIM numbers…' });
    try {
      let vals = values;
      let n = 0;
      if (board.serverFill) {
        const r = await refreshServerNumbers(board.fillBoard ?? boardKey, { daily });
        n += r?.written ?? 0;
        vals = await listValues(metrics.map((m) => m.id), cols[0], cols.at(-1), { daily });
        setValues(vals);
      }
      if (!daily) n += await fillAuto(metrics, vals, { force: true, report: false });
      setAuto({ state: 'done', count: n, text: daily ? `${n} number${n === 1 ? '' : 's'} of the last ${DAYS_SHOWN} days filled from the PIM.` : `${n} number${n === 1 ? '' : 's'} of ${weekTag(thisWeek)} and ${weekTag(runningWeek)} filled from the PIM.` });
    } catch (err) {
      setAuto({ state: 'error', text: `The PIM's numbers could not be worked out: ${err.message}` });
    }
  }

  useEffect(() => {
    if (companyMode || daily || !canEdit || !metrics || !weeks.includes(thisWeek)) return;
    const key = `${boardKey}|${thisWeek}`;
    if (autoDone.current.has(key)) return;
    autoDone.current.add(key);
    fillAuto(metrics, values);
  }, [companyMode, daily, canEdit, metrics, values, weeks, thisWeek, boardKey, fillAuto]);

  // The PIM's numbers can't be edited (user, 2026-11-04) — not even by an
  // admin; RLS refuses them too. Since 2026-11-23 ("si PIM lo llena debe quedar
  // bloqueado") a PIM row has no pencil either, so nobody hands it back to
  // typing from the app, and a number the PIM wrote on a row people type
  // today is locked as well (ScorecardTable).
  const canWrite = (m) => !m.auto_key && (isAdmin || (Boolean(user?.id) && m.owner_id === user.id));

  // A measurable's target is the admins' to set, the PIM's rows included
  // (user, 2026-11-12): from its cell in the grid, or with the pencil.
  const canEditTarget = (m) => isAdmin && m.unit !== 'text';

  async function saveTarget(metric, target) {
    const saved = await setMetricTarget(metric, target);
    setMetrics((prev) => prev?.map((m) => (m.id === saved.id ? saved : m)) ?? prev);
  }

  async function save(metric, week, parsed) {
    setNotice(null);
    try {
      const row = await saveValue(metric, week, parsed, { daily });
      setValues((prev) => {
        const next = new Map(prev);
        if (row) next.set(`${metric.id}|${week}`, row);
        else next.delete(`${metric.id}|${week}`);
        return next;
      });
      if (statusFilter === 'empty') setJustFilled((prev) => ({ scope: fillScope, ids: new Set([...(prev.scope === fillScope ? prev.ids : []), metric.id]) }));
    } catch (err) {
      setNotice({ tone: 'error', text: `${metric.name}, ${daily ? dayTag(week) : weekTag(week)}: ${err.message}` });
    }
  }

  // The refresh button says "N numbers updated" for a moment, then offers the refresh again.
  useEffect(() => {
    if (auto?.state !== 'done') return undefined;
    const t = setTimeout(() => setAuto((a) => (a?.state === 'done' ? null : a)), 5000);
    return () => clearTimeout(t);
  }, [auto]);

  function selectBoard(key) {
    setMetrics(null);
    setAuto(null);
    setParams((p) => { const n = new URLSearchParams(p); n.set('board', key); return n; }, { replace: true });
  }
  function selectMarket(mk) {
    setParams((p) => { const n = new URLSearchParams(p); n.set('market', mk); return n; }, { replace: true });
  }
  // Only the measurables on target, off target or without one in the week the
  // strip reads (user, 2026-11-12). It is in the address (`show=`), so it stays
  // while the marketplaces are walked one by one.
  const statusFilter = isStatusFilter(params.get('show')) ? params.get('show') : null;
  // Under "left to fill" a measurable filled just now stays in the list, to be
  // read back and corrected; it leaves when the filter, the tab or the country changes.
  const fillScope = `${boardKey}|${market}|${statusFilter}`;
  const [justFilled, setJustFilled] = useState({ scope: '', ids: new Set() });
  function setStatusFilter(key) {
    setParams((p) => { const n = new URLSearchParams(p); if (key) n.set('show', key); else n.delete('show'); return n; }, { replace: true });
  }
  // Where the Company tab draws its own strip: the pinned controls' second row.
  const [stripSlot, setStripSlot] = useState(null);

  const shown = useMemo(() => metrics?.filter((m) => !m.market || m.market === market) ?? null, [metrics, market]);
  const autoRows = metrics?.filter((m) => m.auto_key).length ?? 0;
  // "Week image" (user, 2026-12-04): every measurable of the tab and country, under its themes — whatever filter the grid has on.
  const imageGroups = useMemo(() => (shown ? groupsOf(board, shown) : []), [board, shown]);
  const imageWeeks = useMemo(() => weeks.filter((w) => w <= runningWeek), [weeks, runningWeek]);

  // The latest shown week at a glance — how many numbers are in, on and off
  // target — and the rows its filter keeps.
  // (A day-by-day tab has no strip: its rows are read across the days, not judged at one of them.)
  const summary = shown && !daily ? summarizeWeek(shown, values, judgedWeek(weeks, thisWeek), user?.id) : null;
  const visible = !shown ? null : daily ? shown : rowsWithStatus(shown, values, summary.week, statusFilter, justFilled.scope === fillScope ? justFilled.ids : null);

  // The tabs sit in two tracks (user, 2026-12-04, with the last marketplace cut
  // at the page's edge: "se corta la barra donde salen los marketplaces"): the
  // company's own — Company and the departments this person sees — beside the
  // weeks, and the marketplaces under them. In one row the thirteen did not fit
  // the page, and the row scrolled inside itself with nothing saying so. From lg
  // a track that still does not fit wraps instead of being cut; on a phone it
  // scrolls inside itself, the chosen tab in view. Whoever sees only the
  // marketplaces has the one track, with the weeks after it, as before.
  const ownTabs = [...(seesCompany ? [COMPANY_BOARD] : []), ...departmentTabs];
  const isChosen = (b) => (b.key === COMPANY_KEY ? companyMode : !companyMode && !waiting && b.key === boardKey);
  const tabTrack = (label, tabs) => (
    // 22px is half a one-line track: a pill then, a rounded box when it wraps
    <div role="group" aria-label={label} className="flex gap-1 max-w-full overflow-x-auto scrollbar-hide rounded-[22px] bg-surface-container-low p-1 lg:flex-wrap lg:overflow-visible">
      {tabs.map((b) => (
        <button
          key={b.key}
          type="button"
          aria-pressed={isChosen(b)}
          onClick={() => selectBoard(b.key)}
          className={cn('px-4 py-1.5 rounded-full text-body-md whitespace-nowrap transition-colors', isChosen(b) ? 'bg-secondary-container text-on-secondary-container font-semibold' : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high')}
        >
          {b.label}
        </button>
      ))}
    </div>
  );
  // The weeks (or the days) on show, and the way through them.
  const weekNav = daily ? (
    <div className="flex items-center gap-1.5">
      <button type="button" onClick={() => setEndDay((d) => addDays(d, -7))} disabled={days[0] <= FIRST_DAY} aria-label="A week earlier" title="A week earlier" className="inline-flex items-center justify-center w-9 h-9 rounded-full border border-outline-variant text-on-surface hover:bg-surface-container-low transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
        <ChevronLeft className="w-4 h-4" aria-hidden />
      </button>
      <span className="px-2 text-body-sm text-on-surface-variant tabular-nums whitespace-nowrap">{daySpan(days[0], days.at(-1))}</span>
      <button type="button" onClick={() => setEndDay((d) => addDays(d, 7))} disabled={endDay >= weekEndOf(today)} aria-label="A week later" title="A week later" className="inline-flex items-center justify-center w-9 h-9 rounded-full border border-outline-variant text-on-surface hover:bg-surface-container-low transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
        <ChevronRight className="w-4 h-4" aria-hidden />
      </button>
      {endDay !== weekEndOf(today) && (
        <button type="button" onClick={() => setEndDay(weekEndOf(today))} className="ml-1 px-3 py-1.5 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors">This week</button>
      )}
    </div>
    ) : (
    <div className="flex items-center gap-1.5">
      <button type="button" onClick={() => setEndWeek((w) => addWeeks(w, -WEEKS_SHOWN))} disabled={weeks[0] <= FIRST_WEEK} aria-label={`${WEEKS_SHOWN} weeks earlier`} title={`${WEEKS_SHOWN} weeks earlier`} className="inline-flex items-center justify-center w-9 h-9 rounded-full border border-outline-variant text-on-surface hover:bg-surface-container-low transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
        <ChevronLeft className="w-4 h-4" aria-hidden />
      </button>
      <span className="px-2 text-body-sm text-on-surface-variant tabular-nums whitespace-nowrap">
        {weeks.length > 1 ? `${weekTag(weeks[0])} – ${weekTag(weeks.at(-1))}` : weekTag(weeks[0])} · {spanLabel(addWeeks(weeks[0], -1), addWeeks(weeks.at(-1), -1))}
      </span>
      <button type="button" onClick={() => setEndWeek((w) => addWeeks(w, WEEKS_SHOWN))} disabled={endWeek >= runningWeek} aria-label={`${WEEKS_SHOWN} weeks later`} title={`${WEEKS_SHOWN} weeks later`} className="inline-flex items-center justify-center w-9 h-9 rounded-full border border-outline-variant text-on-surface hover:bg-surface-container-low transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
        <ChevronRight className="w-4 h-4" aria-hidden />
      </button>
      {endWeek !== runningWeek && (
        <button type="button" onClick={() => setEndWeek(runningWeek)} className="ml-1 px-3 py-1.5 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors">This week</button>
      )}
    </div>
  );

  return (
    <div style={{ '--sc-toolbar-h': `${toolbarH}px` }}>
      <header className="mb-3 flex items-end justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-display-lg text-on-surface">EOS ScoreCard</h1>
          <p className="text-body-md text-on-surface-variant mt-1">
            {daily
              ? `What each warehouse did, day by day: ${DAYS_SHOWN} days at a time, Canada and USA.`
              : `${board.department && !companyMode ? `The weekly measurables of ${board.label}` : "Each marketplace's weekly measurables"}: owner, target and ${WEEKS_SHOWN} weeks, Sunday to Saturday, from ${weekTag(FIRST_WEEK)}.`}
          </p>
        </div>
        {isAdmin && !companyMode && (
          <button type="button" onClick={() => setEditing({ isNew: true })} className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-primary text-on-primary text-label-md font-semibold hover:opacity-90 transition-opacity">
            <Plus className="w-4 h-4" aria-hidden />
            Add measurable
          </button>
        )}
      </header>

      {/* The controls stay pinned while the table scrolls (user, 2026-11-05:
          "fijar los marketplaces … para poder cambiar rápido"): marketplace,
          market, weeks and the week's summary — from lg (on a phone they wrap
          to a third of the screen). Full width of the page's padding; a line
          under it once it is pinned. Its height goes to --sc-toolbar-h (0
          under lg) so the table's week header pins right under it. */}
      <div ref={stickSentinel} aria-hidden className="h-px -mb-px" />
      <div ref={toolbar} className={cn('lg:sticky lg:top-0 lg:z-30 -mx-4 px-4 sm:-mx-8 sm:px-8 pt-3 pb-3 mb-3 bg-background flex flex-col gap-3 transition-shadow', stuck && 'lg:border-b lg:border-outline-variant lg:shadow-sm')}>
      <div ref={boardTabs} className="flex items-center justify-between gap-3 flex-wrap">
        {ownTabs.length > 0 ? (
          <>
            {tabTrack('Company and departments', ownTabs)}
            {weekNav}
            <div className="w-full flex">{tabTrack('Marketplaces', BOARDS)}</div>
          </>
        ) : (
          <>
            {tabTrack('Marketplaces', BOARDS)}
            {weekNav}
          </>
        )}
      </div>
      {metrics && !companyMode && (
          <div className="flex items-center justify-between gap-3 flex-wrap text-body-sm text-on-surface-variant">
            <div className="flex items-center gap-3 flex-wrap">
              {boardMarkets.length > 1 && (
                <div role="group" aria-label="Market" className="flex rounded-full border border-outline-variant p-0.5">
                  {boardMarkets.map((mk) => (
                    <button
                      key={mk}
                      type="button"
                      aria-pressed={mk === market}
                      onClick={() => selectMarket(mk)}
                      className={cn('px-4 py-1 rounded-full text-body-sm transition-colors', mk === market ? 'bg-on-surface text-surface font-semibold' : 'text-on-surface-variant hover:text-on-surface')}
                    >
                      {MARKET_LABEL[mk]}
                    </button>
                  ))}
                </div>
              )}
              {!daily && <WeekStrip summary={summary} filter={statusFilter} onFilter={setStatusFilter} />}
            </div>
            <div className="flex items-center gap-2">
              {/* Only an error takes room here. "N numbers filled" used to add a line to these pinned
                  controls a few seconds after a tab opened, and the table jumped under whoever was reading it
                  (2026-11-17): the button says it for a moment instead, and a screen reader hears the sentence. */}
              {auto?.state === 'error' && <span role="alert" className="text-error">{auto.text}</span>}
              {auto && auto.state !== 'error' && <span role="status" className="sr-only">{auto.text}</span>}
              {canEdit && autoRows > 0 && cols.includes(nowCol) && (
                <button type="button" onClick={refreshAll} disabled={auto?.state === 'running'} title={auto?.state === 'done' ? auto.text : undefined} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors disabled:opacity-50">
                  {auto?.state === 'done'
                    ? <Check className="w-3.5 h-3.5 text-success" aria-hidden />
                    : <RefreshCw className={cn('w-3.5 h-3.5', auto?.state === 'running' && 'animate-spin')} aria-hidden />}
                  {auto?.state === 'done' ? (auto.count ? `${auto.count} number${auto.count === 1 ? '' : 's'} updated` : 'Up to date') : 'Refresh PIM numbers'}
                </button>
              )}
              {/* One week of the tab as an image to send, in the place of a screen capture (user, 2026-12-04). The last
                  of the row: the refresh button changes its words, and this one must not move with them. */}
              {!daily && imageGroups.length > 0 && imageWeeks.length > 0 && (
                <WeekImageButton
                  title={`${board.label} · ${MARKET_LABEL[market]}`}
                  groups={imageGroups}
                  values={values}
                  weeks={imageWeeks}
                  thisWeek={thisWeek}
                  week={imageWeeks.includes(summary.week) ? summary.week : imageWeeks.at(-1)}
                />
              )}
            </div>
          </div>
      )}
      {companyMode && <div ref={setStripSlot} className="text-body-sm text-on-surface-variant empty:hidden" />}
      </div>

      {companyMode && <CompanyBoard weeks={weeks} thisWeek={thisWeek} isAdmin={isAdmin} stripSlot={stripSlot} filter={statusFilter} onFilter={setStatusFilter} />}

      {!companyMode && error && (
        <div role="alert" className="mb-4 rounded-xl bg-error-container text-on-error-container px-4 py-3 text-body-sm flex items-center gap-2">
          <AlertCircle className="w-4 h-4 flex-shrink-0" aria-hidden />
          {error.message}
        </div>
      )}
      {!companyMode && notice && (
        <div role="alert" className="mb-4 rounded-xl bg-error-container text-on-error-container px-4 py-3 text-body-sm flex items-center gap-2">
          <AlertCircle className="w-4 h-4 flex-shrink-0" aria-hidden />
          {notice.text}
        </div>
      )}

      {companyMode ? null : !metrics && !error ? (
        <div role="status" aria-label="Loading the scorecard" className="animate-pulse rounded-2xl bg-surface-container h-96" />
      ) : metrics && (
        <>
          {visible.length ? (
            <ScorecardTable
              board={board}
              metrics={visible}
              values={values}
              weeks={cols}
              thisWeek={nowCol}
              daily={daily}
              canWrite={canWrite}
              isAdmin={isAdmin}
              onSave={save}
              onEditMetric={setEditing}
              canEditTarget={canEditTarget}
              onEditTarget={setTargeting}
            />
          ) : shown.length ? (
            <NoMatch filter={statusFilter} week={summary.week} where={`of ${board.label}${boardMarkets.length > 1 ? ` · ${MARKET_LABEL[market]}` : ''}`} onShowAll={() => setStatusFilter(null)} />
          ) : (
            <p className="rounded-2xl border border-outline-variant bg-surface-container-low px-6 py-5 text-body-md text-on-surface">No measurables here yet.</p>
          )}
          {daily ? (
            // The day-by-day tab of a department (user, 2026-12-03).
            <p className="mt-3 text-body-sm text-on-surface-variant">
              {restricted && viewersKey(board) in restricted ? 'For now only the people this tab was opened to see it. ' : ''}
              Each column is one day, Sunday to Saturday, two weeks at a time; a line marks where a week starts. Rows marked PIM fill themselves — orders processed from ShipStation's labels, returns completed and assemblies from Odoo; hover a row to see how — and can't be edited by anyone; a dot marks each number the PIM filled. Their days of a week add up to that week's number on the {BOARD_BY_KEY[viewersKey(board)]?.label ?? 'weekly'} tab. Today shows the PIM's numbers so far, in italics; the labels of a day are counted once ShipStation's are copied, so the orders processed today can show the next morning. A weekend without work stays empty.
              {isAdmin ? ' Every other row is typed day by day, by its owner or by an admin, up to today: a number, or a note — what is typed that is not a number is kept as a note, and a long one opens in full when clicked. A text row (Special activity) opens a box to write in when clicked, with bold, bullets and numbered lists. Click the Target of a measurable to set a daily target, and the pencil edits the rest of a measurable that people type.' : ' Every other row is typed day by day by its owner.'}
            </p>
          ) : board.department ? (
            // A department's tab: the PIM's rows come from Odoo, ShipStation's labels, WeCare and the PIM's stock.
            <p className="mt-3 text-body-sm text-on-surface-variant">
              {restricted && board.key in restricted ? 'For now only the people this tab was opened to see it. ' : ''}
              Each column holds the numbers of the week before it ({weekTag(thisWeek)} = {weekRange(addWeeks(thisWeek, -1))}), the week reviewed in that week's meeting. Green with a check meets the target, red with a cross misses it; a measurable without a target is not colored. The counters over the table — left to fill, on target, off target, without a target — show only those measurables when pressed, by the numbers of the week they name; "left to fill" lists the ones a person types that are still empty. A measurable of both countries shows under Canada and under USA. Rows marked PIM fill themselves — from Odoo, ShipStation's labels, WeCare and the PIM's stock; hover a row to see how — and can't be edited by anyone; a dot marks each number the PIM filled, and such a number is locked on any row. The week in progress shows their numbers so far, in italics, and takes no color until it closes; stock and days of inventory are today's, on this week's column. Percentages are typed as percent numbers (95 = 95%), and what is typed that is not a number is kept as a note.
              {isAdmin ? ' Every other number is typed, by its owner or by an admin, once its week has ended; click the Target of a measurable to set or change it, and the pencil edits the rest of a measurable that people type (owner, theme, country).' : ' Every other number is typed by its owner.'}
            </p>
          ) : (
          <p className="mt-3 text-body-sm text-on-surface-variant">
            Each column holds the numbers of the week before it ({weekTag(thisWeek)} = {weekRange(addWeeks(thisWeek, -1))}), the week reviewed in that week's meeting. Green with a check meets the target, red with a cross misses it; a measurable without a target is not colored. The counters over the table — left to fill, on target, off target, without a target — show only those measurables when pressed, by the numbers of the week they name; "left to fill" lists the ones a person types that are still empty. The week in progress shows its numbers so far, in italics, updated every hour, and takes no color until it closes. Percentages are typed as percent numbers (95 = 95%). Rows marked PIM fill themselves every week and can't be edited by anyone; a dot marks each number the PIM filled, and such a number is locked on any row.
            {isAdmin ? ' As an admin you can edit every other number; click the Target of a measurable to set or change it, and the pencil edits the rest of a measurable that people type (owner, theme).' : ' Every other number is typed by its owner.'}
          </p>
          )}
        </>
      )}

      {targeting && (
        <TargetDialog
          metric={targeting}
          context={`${board.label}${targeting.market ? ` · ${MARKET_LABEL[targeting.market]}` : ''}`}
          daily={daily}
          onSave={(target) => saveTarget(targeting, target)}
          onClose={() => setTargeting(null)}
        />
      )}

      {editing && (
        <MetricDialog
          board={board}
          metric={editing.isNew ? null : editing}
          defaultMarket={market}
          people={people}
          onClose={() => setEditing(null)}
          onSaved={(m) => setMetrics((prev) => (prev.some((x) => x.id === m.id) ? prev.map((x) => (x.id === m.id ? m : x)) : [...prev, m]))}
          onRemoved={(m) => setMetrics((prev) => prev.filter((x) => x.id !== m.id))}
        />
      )}
    </div>
  );
}
