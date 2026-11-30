import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertCircle, Check, ChevronDown, Copy, Download, ExternalLink, Minus, Search } from 'lucide-react';
import Pagination from '@/components/ui/Pagination';
import ObsoleteBadge from '@/features/products/components/ObsoleteBadge';
import { BRANDS } from '@/features/products/lib/brands';
import { CATEGORY_OPTIONS } from '@/features/products/lib/categories';
import { startTask } from '@/lib/taskProgress';
import { loadCoverageEvidence } from '@/features/dashboard/api/coverage';
import {
  COVERAGE_COLUMNS,
  COVERAGE_MARKETS,
  COVERAGE_STATUSES,
  STATUS_LABEL,
  buildCoverage,
  cellText,
  coverageColumn,
  coverageScope,
  filterCoverage,
  isCoverageStatus,
  statusCount,
  summarizeCoverage,
} from '@/features/dashboard/lib/coverage';

// Listing Health → Coverage (user, 2026-11-30: "poder ver qué listings están
// disponibles en cada uno de los marketplaces, o por ejemplo poder ver cuáles
// no están listados aún"). One status per product and marketplace — Listed,
// Not listed, Switched off, Not sold — from Listing Health's own run of the
// stores the PIM is connected to, and from the ids and page links it keeps for
// the others (lib/coverage.js). It only reads, so it is every role's.
//
// The tiles count each marketplace and are the shortcut to "not listed on X";
// with no marketplace chosen the list is the matrix (a row per product, a
// column per marketplace), with one chosen it is that marketplace's own list,
// each product with its status, its id there and its page. The view and its
// filters are in the address.

const CATEGORY_LABEL = new Map(CATEGORY_OPTIONS.map((c) => [c.value, c.label]));
const CHIP = {
  listed: 'bg-success-container text-on-success-container',
  not_listed: 'bg-error-container text-on-error-container',
  off: 'bg-surface-container-high text-on-surface-variant',
  not_sold: 'bg-surface-container-high text-on-surface-variant',
  unknown: 'bg-warning-container text-on-warning-container',
};
// A tile's name: the country is its group's heading.
const shortLabel = (c) => (c.key === 'bbb' ? 'BB&B / Overstock' : c.label.replace(/ (Canada|USA)$/, ''));
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const exporter = () => import('@/features/dashboard/api/coverageExcel');

// One status as a shape, so it reads without its colour: a filled check
// (listed; a dot on its corner when there is something to look at), a hollow
// ring (not listed), a dash (switched off), a faint point (not sold).
function Shape({ status, noted = false }) {
  if (status === 'listed') {
    return (
      <span className="relative inline-flex items-center justify-center w-5 h-5 rounded-full bg-success text-on-success">
        <Check className="w-3 h-3" strokeWidth={3} aria-hidden="true" />
        {noted && <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-warning ring-2 ring-surface-container-lowest" />}
      </span>
    );
  }
  if (status === 'not_listed') return <span className="inline-block w-5 h-5 rounded-full border-2 border-error" />;
  if (status === 'off') return <Minus className="w-4 h-4 text-on-surface-variant" strokeWidth={2.5} aria-hidden="true" />;
  if (status === 'unknown') return <span className="text-label-md font-semibold text-on-surface-variant" aria-hidden="true">?</span>;
  return <span className="inline-block w-1 h-1 rounded-full bg-outline" />;
}

function Mark({ cell, column, faded = false }) {
  const words = cellText(cell);
  return (
    <span title={`${column.label} · ${words}`} className={`inline-flex items-center justify-center w-7 h-7 ${faded ? 'opacity-25' : ''}`}>
      <Shape status={cell.status} noted={Boolean(cell.note)} />
      <span className="sr-only">{words}</span>
    </span>
  );
}

function StatusChip({ cell }) {
  return (
    <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-label-md font-semibold whitespace-nowrap ${CHIP[cell.status] ?? CHIP.off}`}>
      {STATUS_LABEL[cell.status] ?? cell.status}
    </span>
  );
}

function PageLink({ url, sku, label }) {
  if (!url) return null;
  return (
    <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 py-[3px] -my-[3px] text-primary font-semibold hover:underline whitespace-nowrap">
      <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
      Open<span className="sr-only"> the {label} page of {sku}</span>
    </a>
  );
}

// A marketplace's tile: its counts, and one press away its products not listed there.
function Tile({ s, active, onPick }) {
  const body = (
    <>
      <span className="block text-label-md text-on-surface-variant truncate" title={s.label}>
        {shortLabel(s)}<span className="sr-only"> {s.market === 'us' ? 'USA' : 'Canada'}:</span>
      </span>
      <span className="mt-1 flex items-baseline gap-1.5">
        <span className="text-title-md font-semibold text-on-surface tabular-nums">{s.listed.toLocaleString()}</span>
        <span className="text-label-md text-on-surface-variant">listed</span>
      </span>
      <span className="mt-1.5 block h-1 rounded-full bg-surface-container-high overflow-hidden" aria-hidden="true">
        <span className="block h-full rounded-full bg-success" style={{ width: `${s.pct ?? 0}%` }} />
      </span>
      <span className={`mt-1.5 block text-label-md tabular-nums ${s.not_listed ? 'text-error font-semibold' : 'text-on-surface-variant'}`}>
        {s.not_listed ? `${s.not_listed.toLocaleString()} not listed` : 'None missing'}
      </span>
      <span className="block text-label-md text-on-surface-variant tabular-nums min-h-[1.25em]">
        {s.off > 0 && <>{s.off.toLocaleString()} off<span className="sr-only"> (switched off)</span></>}
        {s.unknown > 0 && <>{s.off > 0 ? ' · ' : ''}not read yet</>}
      </span>
    </>
  );
  const box = `block w-full text-left rounded-xl border p-2.5 transition-colors ${active ? 'border-primary bg-primary-container/30' : 'border-outline-variant bg-surface-container-lowest'}`;
  if (!s.not_listed) return <div className={box}>{body}</div>;
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onPick}
      title={active ? 'Show every product again' : `List the ${s.not_listed} products not listed on ${s.label}`}
      className={`${box} hover:border-primary/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40`}
    >
      {body}
    </button>
  );
}

const SELECT = 'px-3 py-1.5 rounded-lg border border-outline-variant bg-surface text-body-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary max-w-full';

export default function CoveragePanel({ products, byMarketplace, loading, error }) {
  const [params, setParams] = useSearchParams();
  const [evidence, setEvidence] = useState(null);
  const [evidenceError, setEvidenceError] = useState(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [expanded, setExpanded] = useState(null);
  const [copied, setCopied] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(null);

  // The filters live in the address, so a link or a reload opens the same list.
  const marketplace = coverageColumn(params.get('mk')) ? params.get('mk') : 'all';
  const status = isCoverageStatus(params.get('status')) ? params.get('status') : 'all';
  // The search box keeps what is typed itself: the address follows a moment
  // later, and a box that waited for it would drop letters typed fast.
  const [q, setQ] = useState(() => params.get('q') ?? '');
  const brand = BRANDS.includes(params.get('brand')) ? params.get('brand') : 'all';
  const category = CATEGORY_LABEL.has(params.get('cat')) ? params.get('cat') : 'all';
  const obsolete = params.get('obsolete') === '1';
  const setFilters = (patch) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [key, value] of Object.entries(patch)) {
        if (value == null || value === '' || value === 'all' || value === false) next.delete(key);
        else next.set(key, value === true ? '1' : value);
      }
      return next;
    }, { replace: true });
    setPage(1);
    setExpanded(null);
  };

  useEffect(() => {
    let active = true;
    loadCoverageEvidence()
      .then((e) => { if (active) setEvidence(e); })
      .catch((e) => { if (active) setEvidenceError(e); });
    return () => { active = false; };
  }, []);

  const { rows } = useMemo(
    () => (evidence && !loading ? buildCoverage({ products, byMarketplace, evidence }) : { rows: [] }),
    [products, byMarketplace, evidence, loading],
  );
  const scope = useMemo(() => coverageScope(rows, { brand, category, obsolete }), [rows, brand, category, obsolete]);
  const summary = useMemo(() => summarizeCoverage(scope), [scope]);
  const filtered = useMemo(() => filterCoverage(scope, { q, marketplace, status }), [scope, q, marketplace, status]);
  const obsoleteCount = useMemo(() => coverageScope(rows, { brand, category, obsolete: true }).filter((r) => r.obsolete).length, [rows, brand, category]);
  const categories = useMemo(() => CATEGORY_OPTIONS.filter((c) => rows.some((r) => r.category === c.value)), [rows]);

  const failure = error ?? evidenceError;
  if (failure) {
    return (
      <div role="alert" className="rounded-xl bg-error-container text-on-error-container px-4 py-3 text-body-sm flex items-center gap-2">
        <AlertCircle className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
        {failure.message}
      </div>
    );
  }
  if (loading || !evidence) {
    return (
      <div role="status" aria-label="Loading the coverage" className="animate-pulse space-y-6">
        <div className="h-72 rounded-2xl bg-surface-container" />
        <div className="h-96 rounded-2xl bg-surface-container" />
      </div>
    );
  }

  const column = marketplace === 'all' ? null : coverageColumn(marketplace);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Math.min(page, pages);
  const pageRows = filtered.slice((current - 1) * pageSize, current * pageSize);
  const anyUnknown = summary.some((s) => s.unknown > 0);
  const statuses = COVERAGE_STATUSES.filter((s) => s.key !== 'unknown' || anyUnknown);
  const where = column ? `on ${column.label}` : 'on any marketplace';
  const showing = status === 'all' ? (column ? column.label : null) : `${STATUS_LABEL[status]} ${where}`;
  const nothing = status === 'all' ? 'No products match.' : `No product is ${STATUS_LABEL[status].toLowerCase()} ${where}${q ? ' with that search' : ''}.`;

  const copySkus = async () => {
    try { await navigator.clipboard.writeText(filtered.map((r) => r.sku).join('\n')); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* clipboard blocked */ }
  };

  const runExport = async () => {
    setExporting(true);
    setExportError(null);
    const task = startTask('Marketplace coverage Excel', { detail: 'Reading the marketplace ids and page links…' });
    try {
      const r = await (await exporter()).downloadCoverageExcel({ products, byMarketplace, obsolete, task });
      task.finish(`Downloaded · ${plural(r.products, 'product')}, ${plural(r.notListed, 'listing')} missing`);
    } catch (e) {
      task.fail(e);
      setExportError(e.message);
    } finally { setExporting(false); }
  };

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-4 sm:p-6">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="flex-1 basis-80 min-w-0">
            <h2 className="text-title-lg text-on-surface">Marketplace coverage</h2>
            <p className="text-body-sm text-on-surface-variant mt-1">
              Which products are listed on each marketplace, and which are still missing · {plural(scope.length, 'product')}
              {!obsolete && obsoleteCount > 0 ? ` · ${plural(obsoleteCount, 'obsolete product')} left out` : ''}
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <select value={brand} onChange={(e) => setFilters({ brand: e.target.value })} aria-label="Brand" className={SELECT}>
              <option value="all">All brands</option>
              {BRANDS.map((b) => <option key={b} value={b}>{b}</option>)}
            </select>
            <select value={category} onChange={(e) => setFilters({ cat: e.target.value })} aria-label="Category" className={SELECT}>
              <option value="all">All categories</option>
              {categories.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
            <button
              type="button"
              onClick={runExport}
              disabled={exporting}
              aria-busy={exporting}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors disabled:opacity-50"
            >
              <Download className="w-4 h-4" aria-hidden="true" />
              {exporting ? 'Exporting…' : 'Export'}
            </button>
          </div>
        </div>
        {exportError && <p role="alert" className="mt-3 text-body-sm text-error">{exportError}</p>}

        <div className="@container mt-5 space-y-4">
          {COVERAGE_MARKETS.map((m) => (
            <div key={m.key} role="group" aria-label={`${m.label}: products not listed, by marketplace`}>
              <h3 className="text-label-md font-semibold uppercase tracking-wider text-on-surface-variant mb-2">{m.label}</h3>
              {/* Ten across from a wide card: Canada has ten tiles, and the USA's nine line up under them. */}
              <div className="grid grid-cols-3 @2xl:grid-cols-5 @5xl:grid-cols-10 gap-2">
                {summary.filter((s) => s.market === m.key).map((s) => {
                  const active = marketplace === s.key && status === 'not_listed';
                  return <Tile key={s.key} s={s} active={active} onPick={() => setFilters(active ? { mk: null, status: null } : { mk: s.key, status: 'not_listed' })} />;
                })}
              </div>
            </div>
          ))}
        </div>

        <ul className="mt-4 flex flex-wrap gap-x-5 gap-y-1.5 text-body-sm text-on-surface-variant" aria-label="What each mark means">
          <li className="inline-flex items-center gap-1.5"><Shape status="listed" /> Listed</li>
          <li className="inline-flex items-center gap-1.5"><Shape status="listed" noted /> Listed, with something to look at</li>
          <li className="inline-flex items-center gap-1.5"><Shape status="not_listed" /> Not listed</li>
          <li className="inline-flex items-center gap-1.5"><Shape status="off" /> Switched off for that marketplace</li>
          <li className="inline-flex items-center gap-1.5"><span className="inline-flex w-4 justify-center"><Shape status="not_sold" /></span> Not sold (the store does not carry the brand)</li>
        </ul>
        <p className="mt-2 text-body-sm text-on-surface-variant">
          Press a marketplace to list the products not listed there; press it again for every product. A store the PIM is connected to says it itself
          — on Wayfair, a working link to the product's page counts too; for the others a product counts as listed when the PIM has its id there or
          a working link to its page — and at Costco, when it has a Costco price.
        </p>
      </section>

      <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest overflow-hidden">
        <header className="flex flex-wrap items-center gap-3 px-4 py-3 border-b border-outline-variant">
          <label className="relative">
            <Search className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-on-surface-variant" aria-hidden="true" />
            <input
              value={q}
              onChange={(e) => { setQ(e.target.value); setFilters({ q: e.target.value }); }}
              placeholder="SKU or model"
              aria-label="Search by SKU or model"
              className="pl-8 pr-3 py-1.5 rounded-lg border border-outline-variant bg-surface text-body-sm text-on-surface w-44 focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
            />
          </label>
          <select value={marketplace} onChange={(e) => setFilters({ mk: e.target.value })} aria-label="Marketplace" className={SELECT}>
            <option value="all">All marketplaces</option>
            {COVERAGE_MARKETS.map((m) => (
              <optgroup key={m.key} label={m.label}>
                {COVERAGE_COLUMNS.filter((c) => c.market === m.key).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
              </optgroup>
            ))}
          </select>
          <select value={status} onChange={(e) => setFilters({ status: e.target.value })} aria-label="Status" className={SELECT}>
            <option value="all">Any status</option>
            {statuses.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
          {obsoleteCount > 0 && (
            <label className="inline-flex items-center gap-2 text-body-sm text-on-surface cursor-pointer">
              <input type="checkbox" checked={obsolete} onChange={(e) => setFilters({ obsolete: e.target.checked })} className="accent-primary" />
              Include obsolete
            </label>
          )}
          {showing && (
            <span className="inline-flex items-center gap-2 text-body-sm text-on-surface">
              <span>Showing: <span className="font-semibold">{showing}</span></span>
              <button type="button" onClick={() => setFilters({ mk: null, status: null })} className="px-2 py-0.5 rounded-md text-primary font-semibold hover:bg-surface-container">Clear</button>
            </span>
          )}
          <span role="status" className="text-body-sm text-on-surface-variant ml-auto tabular-nums">
            {filtered.length.toLocaleString()} of {plural(scope.length, 'product')}
          </span>
          {filtered.length > 0 && (
            <button
              type="button"
              onClick={copySkus}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-success" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
              {copied ? 'Copied' : `Copy ${plural(filtered.length, 'SKU')}`}
            </button>
          )}
          {copied && <span role="status" className="sr-only">SKUs copied</span>}
        </header>

        {filtered.length === 0 ? (
          <div className="px-6 py-12 text-center text-body-sm text-on-surface-variant">
            <p>{nothing}</p>
            <button type="button" onClick={() => { setQ(''); setFilters({ mk: null, status: null, q: null }); }} className="mt-2 text-primary font-semibold underline underline-offset-2">Show every product</button>
          </div>
        ) : column ? (
          <MarketplaceList column={column} rows={pageRows} />
        ) : (
          <Matrix rows={pageRows} status={status} expanded={expanded} onExpand={setExpanded} onPick={(key) => setFilters({ mk: key })} />
        )}

        {filtered.length > 0 && (
          <div className="px-4 py-3 border-t border-outline-variant">
            <Pagination
              page={current}
              pageSize={pageSize}
              total={filtered.length}
              onPageChange={(p) => { setPage(p); setExpanded(null); }}
              onPageSizeChange={(n) => { setPageSize(n); setPage(1); setExpanded(null); }}
              label="Coverage pages"
            />
          </div>
        )}
      </section>
    </div>
  );
}

// The name every row starts with: the SKU, a link to the product's Marketplaces tab.
function ProductCell({ row }) {
  return (
    <>
      <Link to={`/catalog/${encodeURIComponent(row.sku)}?tab=marketplaces`} className="inline-block py-[3px] -my-[3px] font-semibold text-on-surface hover:underline whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
        {row.sku}
      </Link>
      {row.obsolete && <span className="ml-1.5 align-middle"><ObsoleteBadge product={{ is_obsolete: true }} compact /></span>}
      {row.model_name && <span className="hidden sm:block text-label-md text-on-surface-variant truncate max-w-[13rem]" title={row.model_name}>{row.model_name}</span>}
    </>
  );
}

// Every marketplace at once: a row per product, a column per marketplace.
function Matrix({ rows, status, expanded, onExpand, onPick }) {
  const filtering = status !== 'all';
  const firstUs = COVERAGE_COLUMNS.find((c) => c.market === 'us')?.key;
  const edge = (c) => (c.key === firstUs ? 'border-l border-outline-variant' : '');
  // What opens under a row keeps to the part of the table in view: on a narrow
  // screen the table scrolls sideways inside this box.
  const boxRef = useRef(null);
  const [boxWidth, setBoxWidth] = useState(null);
  useEffect(() => {
    const box = boxRef.current;
    if (!box || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => setBoxWidth(box.clientWidth));
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={boxRef} className="relative overflow-x-auto" tabIndex={0}>
      <table className="w-full text-body-sm">
        <caption className="sr-only">Each product&apos;s status on each marketplace</caption>
        <thead className="text-label-md text-on-surface-variant">
          <tr className="bg-surface-container-low">
            <th scope="col" rowSpan={2} className="sticky left-0 z-10 bg-surface-container-low text-left px-4 py-2 font-semibold align-bottom">Product</th>
            {COVERAGE_MARKETS.map((m) => (
              <th key={m.key} scope="colgroup" colSpan={COVERAGE_COLUMNS.filter((c) => c.market === m.key).length} className={`px-1 pt-2 pb-0.5 font-semibold text-center uppercase tracking-wider ${m.key === 'us' ? 'border-l border-outline-variant' : ''}`}>
                {m.label}
              </th>
            ))}
            <th scope="col" rowSpan={2} className="px-3 py-2 font-semibold text-right whitespace-nowrap align-bottom">{filtering ? STATUS_LABEL[status] : 'Listed'}</th>
            <th scope="col" rowSpan={2} className="w-8"><span className="sr-only">Details</span></th>
          </tr>
          <tr className="bg-surface-container-low">
            {COVERAGE_COLUMNS.map((c) => (
              <th key={c.key} scope="col" className={`px-0.5 pb-1.5 font-semibold text-center ${edge(c)}`}>
                <button
                  type="button"
                  onClick={() => onPick(c.key)}
                  title={`${c.label} — list its products`}
                  className="inline-flex items-center justify-center min-w-7 h-7 px-1 rounded-md text-on-surface hover:bg-surface-container-high focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                  <span aria-hidden="true">{c.monogram}</span>
                  <span className="sr-only">{c.label}: list its products</span>
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const open = expanded === r.sku;
            return (
              <Fragment key={r.sku}>
                <tr className="border-t border-outline-variant hover:bg-surface-container-low cursor-pointer" onClick={() => onExpand(open ? null : r.sku)}>
                  <th scope="row" className="sticky left-0 z-10 bg-surface-container-lowest text-left font-normal px-4 py-1.5"><ProductCell row={r} /></th>
                  {COVERAGE_COLUMNS.map((c) => (
                    <td key={c.key} className={`px-0.5 py-1 text-center ${edge(c)}`}>
                      <Mark cell={r.cells[c.key]} column={c} faded={filtering && r.cells[c.key].status !== status} />
                    </td>
                  ))}
                  <td className="px-3 py-1.5 text-right tabular-nums whitespace-nowrap text-on-surface">
                    {filtering ? <span className="font-semibold">{statusCount(r, status)}</span> : <>{r.listed}<span className="text-on-surface-variant"> of {r.expected}</span></>}
                  </td>
                  <td className="px-2 py-1.5 text-on-surface-variant">
                    {/* The row opens on click; this button lets the keyboard do it too
                        (its click reaches the row's onClick). */}
                    <button type="button" aria-expanded={open} aria-label={`Marketplaces of ${r.sku}`} className="block p-1 -m-1 cursor-pointer active:scale-none!">
                      <ChevronDown className={`w-4 h-4 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
                    </button>
                  </td>
                </tr>
                {open && (
                  <tr className="border-t border-outline-variant bg-surface-container-low/60">
                    <td colSpan={COVERAGE_COLUMNS.length + 3} className="px-4 py-3">
                      <ProductDetail row={r} status={filtering ? status : null} width={boxWidth ? boxWidth - 32 : null} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// An opened row: every marketplace of the product in words. Each line wraps
// by itself — name and status first, its id, note and page under them where
// there is no room beside.
function ProductDetail({ row, status, width }) {
  return (
    <div className="@container sticky left-4" style={width ? { width, maxWidth: '72rem' } : undefined}>
      <div className="grid gap-x-10 gap-y-3 @3xl:grid-cols-2">
        {COVERAGE_MARKETS.map((m) => (
          <div key={m.key}>
            <p className="text-label-md font-semibold uppercase tracking-wider text-on-surface-variant pb-1">{m.label}</p>
            <ul aria-label={`${row.sku} in ${m.label}`} className="divide-y divide-outline-variant/50 text-body-sm">
              {COVERAGE_COLUMNS.filter((c) => c.market === m.key).map((c) => {
                const cell = row.cells[c.key];
                const words = [cell.idText, cell.note].filter(Boolean).join(' · ');
                return (
                  <li key={c.key} className="py-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                    <span className={`w-[8.5rem] shrink-0 ${status && cell.status !== status ? 'text-on-surface-variant' : 'font-semibold text-on-surface'}`}>{shortLabel(c)}</span>
                    <StatusChip cell={cell} />
                    {words && <span className="text-on-surface-variant min-w-0 basis-44 grow break-words">{words}</span>}
                    <span className="ml-auto"><PageLink url={cell.url} sku={row.sku} label={c.label} /></span>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      <p className="mt-2 text-body-sm text-on-surface-variant">
        A marketplace is switched on or off, and its listing created, on the product&apos;s{' '}
        <Link to={`/catalog/${encodeURIComponent(row.sku)}?tab=marketplaces`} className="text-primary underline underline-offset-2">Marketplaces tab</Link>; its ids are on the Aliases tab.
      </p>
    </div>
  );
}

// One marketplace: each product with its status there, its id and its page.
function MarketplaceList({ column, rows }) {
  return (
    <div className="relative overflow-x-auto" tabIndex={0}>
      <table className="w-full min-w-[40rem] text-body-sm">
        <caption className="sr-only">Products on {column.label}</caption>
        <thead>
          <tr className="bg-surface-container-low text-label-md text-on-surface-variant">
            <th scope="col" className="text-left px-4 py-2 font-semibold">Product</th>
            <th scope="col" className="text-left px-3 py-2 font-semibold hidden md:table-cell">Category</th>
            <th scope="col" className="text-left px-3 py-2 font-semibold">{column.label}</th>
            <th scope="col" className="text-left px-3 py-2 font-semibold">Its id there</th>
            <th scope="col" className="text-left px-3 py-2 font-semibold">Note</th>
            <th scope="col" className="px-3 py-2"><span className="sr-only">Page</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const cell = r.cells[column.key];
            return (
              <tr key={r.sku} className="border-t border-outline-variant hover:bg-surface-container-low align-top">
                <th scope="row" className="text-left font-normal px-4 py-2"><ProductCell row={r} /></th>
                <td className="px-3 py-2 text-on-surface-variant hidden md:table-cell">{CATEGORY_LABEL.get(r.category) ?? r.category ?? ''}</td>
                <td className="px-3 py-2"><StatusChip cell={cell} /></td>
                <td className="px-3 py-2 text-on-surface break-words">{cell.idText ?? ''}</td>
                <td className="px-3 py-2 text-on-surface-variant">{cell.note ?? (cell.status !== 'listed' ? '' : cell.by === 'link' ? 'Known by its page link' : cell.by === 'price' ? 'Known by its price there' : '')}</td>
                <td className="px-3 py-2 text-right"><PageLink url={cell.url} sku={r.sku} label={column.label} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
