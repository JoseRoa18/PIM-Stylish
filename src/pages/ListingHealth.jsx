import { Fragment, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  Search,
  ArrowRight,
  ChevronDown,
  RefreshCw,
} from 'lucide-react';
import { useListingHealth } from '@/features/dashboard/hooks/useListingHealth';
import ListingHealthOverview from '@/features/dashboard/components/ListingHealthOverview';
import ListingHealthActions from '@/features/dashboard/components/ListingHealthActions';
import PimCompletenessPanel from '@/features/dashboard/components/PimCompletenessPanel';
import WhereToBuyPanel from '@/features/dashboard/components/WhereToBuyPanel';
import CoveragePanel from '@/features/dashboard/components/CoveragePanel';
import { WTB_SITES } from '@/features/dashboard/lib/whereToBuy';
import {
  categorizeScore,
  MARKETPLACES,
  SCORED_MARKETPLACE_KEYS,
  HEALTH_GROUPS,
} from '@/features/dashboard/lib/listingHealth';
import { pageFound, linkedStores, readStores } from '../../supabase/functions/_shared/listingHealthPages.js';
import { readWixProduct, refreshWixCatalog } from '@/features/syndication/api/wixSync';
import { refreshBestBuyOffers } from '@/features/syndication/api/bestbuySync';
import { refreshWalmartItems } from '@/features/syndication/api/walmartSync';
import WayfairAuditCard from '@/features/syndication/components/WayfairAuditCard';
import SCORE_BADGE_STYLES from '@/lib/scoreBadgeStyles';
import { startTask } from '@/lib/taskProgress';

// The PIM tab scores the catalog's OWN data completeness, live — it leads
// the strip because every channel score starts from it.
const PIM_TAB = 'pim';
// Every marketplace at once: which products are listed where (user, 2026-11-30).
const COVERAGE_TAB = 'coverage';
// Stylish brand sites only: the WHERE TO BUY link audit (own table, no score).
const WTB_TAB = 'where_to_buy';
// Each brand's links sit under its own store (user, 2026-11-09: Azuni's "no
// puede estar dentro de stylish").
const WTB_AZUNI_TAB = 'where_to_buy_azuni';
const STYLISH_WTB_SITES = WTB_SITES.filter((s) => s.key !== 'azuni_ca');
const AZUNI_WTB_SITES = WTB_SITES.filter((s) => s.key === 'azuni_ca');

// The channel selector (user, 2026-11-30: "todo lo de Wix separado", then the
// marketplaces): our own Wix stores and the marketplaces are two groups, and
// a group shows its channels under their country — every score in view, one
// press away. The Where to Buy audits sit with the Wix stores they read.
const MARKET_LABEL = { ca: 'Canada', us: 'USA' };
const NAV_GROUPS = HEALTH_GROUPS.map((g) => ({
  key: g.key,
  label: g.label,
  rows: [
    ...['ca', 'us'].map((m) => ({ label: MARKET_LABEL[m], items: g.items.filter((i) => i.market === m) })),
    ...(g.key === 'wix' ? [{ label: 'Where to Buy', items: [{ key: WTB_TAB, name: 'Stylish' }, { key: WTB_AZUNI_TAB, name: 'Azuni' }] }] : []),
  ].filter((row) => row.items.length > 0),
}));
const groupOf = (key) => NAV_GROUPS.find((g) => g.rows.some((row) => row.items.some((i) => i.key === key))) ?? null;

const SOURCE_STYLES = {
  wix_cache: { label: 'Wix cache', class: 'bg-tertiary/25 text-on-tertiary-container border border-tertiary/40' },
  pim_fallback: { label: 'PIM (no cache)', class: 'bg-warning-container text-on-warning-container' },
  not_linked: { label: 'Not linked', class: 'bg-surface-container text-on-surface-variant' },
  pim: { label: 'PIM', class: 'bg-surface-container text-on-surface-variant' },
  offer: { label: 'Live offer', class: 'bg-success-container text-on-success-container' },
  site: { label: 'Live site', class: 'bg-success-container text-on-success-container' },
  // A marketplace read from its store pages: the page was read, or the PIM
  // only holds the product's id there.
  page: { label: 'Store page', class: 'bg-success-container text-on-success-container' },
  page_id: { label: 'Id only', class: 'bg-surface-container text-on-surface-variant' },
  not_listed: { label: 'Not listed', class: 'bg-surface-container text-on-surface-variant' },
};

const SEVERITY_META = {
  critical: { label: 'Critical', dot: 'bg-error', text: 'text-error' },
  major: { label: 'Major', dot: 'bg-warning', text: 'text-warning' },
  minor: { label: 'Minor', dot: 'bg-on-surface-variant', text: 'text-on-surface-variant' },
};

// Per-product breakdown of failed checks, grouped by severity — the exact
// "why is this score what it is" behind each row.
function IssueBreakdown({ result, sku, notLinked = false, marketplaceLabel = 'this marketplace', wayfairAudit, bbOffer, wmItem, page }) {
  if (result.issues.length === 0) {
    return (
      <p className="text-body-sm text-on-surface animate-banner-in">
        All {result.passed.length} checks pass. Nothing to fix.
        {linkedStores(page).map((store) => (
          <span key={store.retailer} className="text-on-surface-variant">
            {' · '}
            <a href={store.url} target="_blank" rel="noreferrer" className="text-primary font-semibold hover:underline">
              Open the {store.label} page
            </a>
          </span>
        ))}
      </p>
    );
  }
  const groups = ['critical', 'major', 'minor']
    .map((sev) => ({ sev, items: result.issues.filter((i) => i.severity === sev) }))
    .filter((g) => g.items.length > 0);

  return (
    <div className="animate-banner-in">
      {notLinked && (
        <p className="mb-3 px-3 py-2 rounded-lg bg-surface-container-high text-body-sm text-on-surface">
          {page !== undefined
            ? <>The PIM has no id and no working page link for this product on {marketplaceLabel} — the checks below measure how ready it is to launch there.</>
            : <>Not connected to a {marketplaceLabel} listing yet — the checks below measure how ready this product is to launch there.</>}
        </p>
      )}
      <div className="flex flex-wrap gap-x-8 gap-y-3">
        {groups.map(({ sev, items }) => {
          const meta = SEVERITY_META[sev];
          return (
            <div key={sev} className="min-w-[14rem]">
              <p className={`text-label-md font-semibold uppercase tracking-wider ${meta.text} mb-1.5`}>
                {meta.label} · {items.length}
              </p>
              <ul className="space-y-1">
                {items.map((i) => (
                  <li key={i.key} className="text-body-sm text-on-surface">
                    <span className="flex items-center gap-2">
                      <span className={`w-1.5 h-1.5 rounded-full ${meta.dot} flex-shrink-0`} />
                      {i.label}
                      {i.category !== i.label && (
                        <span className="text-on-surface-variant">· {i.category}</span>
                      )}
                    </span>
                    {(i.key === 'wayfair_specs_synced' || i.key === 'wayfair_usa_specs_synced') && wayfairAudit?.fields?.length > 0 && (
                      <p className="ml-3.5 mt-0.5 text-body-sm text-on-surface-variant max-w-md">
                        Differs at Wayfair in:{' '}
                        <span className="text-on-surface">{wayfairAudit.fields.join(' · ')}</span>
                      </p>
                    )}
                    {i.key === 'bb_price_matches' && bbOffer?.price != null && bbOffer?.map != null && (
                      <p className="ml-3.5 mt-0.5 text-body-sm text-on-surface-variant">
                        Best Buy <span className="text-on-surface">${Number(bbOffer.origin_price ?? bbOffer.price).toFixed(2)}</span>{' '}
                        vs PIM MAP <span className="text-on-surface">${Number(bbOffer.map).toFixed(2)}</span>
                      </p>
                    )}
                    {i.key === 'bb_in_stock' && bbOffer && (
                      <p className="ml-3.5 mt-0.5 text-body-sm text-on-surface-variant">
                        Quantity at Best Buy: <span className="text-on-surface">{bbOffer.quantity ?? 0}</span>
                      </p>
                    )}
                    {i.key.startsWith('pg_') && pageFound(i.key, page) && (
                      <p className="ml-3.5 mt-0.5 text-body-sm text-on-surface-variant max-w-md">{pageFound(i.key, page)}</p>
                    )}
                    {(i.key === 'wm_published' || i.key === 'wm_lifecycle_active') && wmItem && (
                      <p className="ml-3.5 mt-0.5 text-body-sm text-on-surface-variant">
                        Walmart status: <span className="text-on-surface">{wmItem.published || '—'}</span>
                        {wmItem.lifecycle ? <span> · {wmItem.lifecycle}</span> : null}
                        {wmItem.price != null && <span> · ${Number(wmItem.price).toFixed(2)} USD</span>}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
      <p className="mt-3 text-body-sm text-on-surface-variant">
        {result.passed.length} check{result.passed.length === 1 ? '' : 's'} passing ·{' '}
        <Link to={`/catalog/${sku}?tab=marketplaces`} className="text-primary font-semibold hover:underline">
          Open product to fix →
        </Link>
        {linkedStores(page).map((store) => (
          <span key={store.retailer}>
            {' · '}
            <a href={store.url} target="_blank" rel="noreferrer" className="text-primary font-semibold hover:underline">
              Open the {store.label} page
            </a>
          </span>
        ))}
      </p>
    </div>
  );
}

const SORT_OPTIONS = [
  { key: 'score_asc', label: 'Lowest score first' },
  { key: 'score_desc', label: 'Highest score first' },
  { key: 'sku', label: 'SKU (A–Z)' },
  { key: 'name', label: 'Name (A–Z)' },
];

const FILTER_OPTIONS = [
  { key: 'all', label: 'All products' },
  { key: 'critical', label: 'Critical (0–49)' },
  { key: 'needs_work', label: 'Needs Work (50–69)' },
  { key: 'good', label: 'Good (70–89)' },
  { key: 'excellent', label: 'Excellent (90–100)' },
];

export default function ListingHealth() {
  const { products: catalog, byMarketplace, loading, error } = useListingHealth();
  // ?tab=<marketplace key> deep-links straight into a channel's tab (used by
  // the Syndication channel workspaces), and the tab shown stays in the
  // address, so a reload or a shared link opens the same view. Changing tab
  // drops the other parameters: they are the Coverage view's own filters.
  const [params] = useSearchParams();
  const TAB_KEYS = [PIM_TAB, COVERAGE_TAB, WTB_TAB, WTB_AZUNI_TAB, ...SCORED_MARKETPLACE_KEYS];
  const marketplace = TAB_KEYS.includes(params.get('tab')) ? params.get('tab') : PIM_TAB;
  const isPim = marketplace === PIM_TAB;
  const isCoverage = marketplace === COVERAGE_TAB;
  const isWtb = marketplace === WTB_TAB || marketplace === WTB_AZUNI_TAB;
  const isChannel = !isPim && !isWtb && !isCoverage;
  // The group on screen, and the channel last shown in each group: its tab
  // opens there again (noted when the person leaves the group).
  const activeGroup = isChannel || isWtb ? groupOf(marketplace) : null;
  const [lastIn, setLastIn] = useState({});
  const noteWhereWeAre = () => {
    if (activeGroup) setLastIn((prev) => ({ ...prev, [activeGroup.key]: marketplace }));
  };
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('score_asc');
  const [filter, setFilter] = useState('all');
  const [refreshing, setRefreshing] = useState(false);
  const [refreshProgress, setRefreshProgress] = useState({ done: 0, total: 0 });
  const [page, setPage] = useState(1);
  const [expandedSku, setExpandedSku] = useState(null);
  const PAGE_SIZE = 25;

  const mktDef = isChannel ? MARKETPLACES[marketplace] : null;
  const mktData = byMarketplace[marketplace];
  const products = mktData?.products ?? [];
  const stats = mktData?.stats ?? null;
  const cachedCount = mktData?.cachedCount ?? 0;
  const linkedCount = mktData?.linkedCount ?? 0;

  const filtered = useMemo(() => {
    let list = [...products];

    if (search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter(
        (p) =>
          p.sku?.toLowerCase().includes(q) ||
          p.model_name?.toLowerCase().includes(q) ||
          p.brand?.toLowerCase().includes(q),
      );
    }

    if (filter !== 'all') {
      list = list.filter((p) => categorizeScore(p.result.score) === filter);
    }

    list.sort((a, b) => {
      switch (sort) {
        case 'score_asc': return a.result.score - b.result.score;
        case 'score_desc': return b.result.score - a.result.score;
        case 'sku': return (a.sku ?? '').localeCompare(b.sku ?? '');
        case 'name': return (a.model_name ?? '').localeCompare(b.model_name ?? '');
        default: return 0;
      }
    });

    return list;
  }, [products, search, filter, sort]);

  // Any change of what's listed goes back to page 1 and collapses details.
  useEffect(() => {
    setPage(1);
    setExpandedSku(null);
  }, [marketplace, search, filter, sort]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paged = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  // Read-only channel pulls: fetch the channel's live state into a snapshot.
  // Keyed by marketplace key first, then by shared dataSource.
  const CHANNEL_REFRESH = {
    bestbuy: { run: refreshBestBuyOffers, label: 'Best Buy' },
    walmart_us: { run: () => refreshWalmartItems('us'), label: 'Walmart' },
    walmart_ca: { run: () => refreshWalmartItems('ca'), label: 'Walmart CA' },
    // Fleet snapshot (whole store in one pull) — the per-product cache
    // refresh below remains its own, slower button.
    wix_cache: { run: refreshWixCatalog, label: 'Wix' },
    wix_sinksdirect_us: { run: () => refreshWixCatalog('sinksdirect_us'), label: 'the site' },
    wix_stylish_ca: { run: () => refreshWixCatalog('stylish_ca'), label: 'the site' },
    wix_stylish_us: { run: () => refreshWixCatalog('stylish_us'), label: 'the site' },
  };
  const refreshDef = mktDef ? (CHANNEL_REFRESH[mktDef.key] ?? CHANNEL_REFRESH[mktDef.dataSource]) : null;

  async function refreshChannel() {
    if (refreshing) return;
    setRefreshing(true);
    // One edge call that reports nothing: the moving stripe until it answers.
    const task = startTask(`${mktDef.label} refresh`, { detail: `Waiting for ${mktDef.label}…` });
    try {
      await refreshDef.run();
      task.finish('Pulled · reloading the page…');
      window.location.reload();
    } catch (err) {
      task.fail(err);
      alert(`${refreshDef.label} refresh failed: ${err.message}`);
      setRefreshing(false);
    }
  }

  async function refreshAllFromWix() {
    if (refreshing) return;
    const linked = products.filter((p) => p.wix_product_id);
    if (linked.length === 0) return;

    setRefreshing(true);
    setRefreshProgress({ done: 0, total: linked.length });
    const task = startTask('Refresh from Wix', { detail: `Product 0 of ${linked.length}` });

    let done = 0;
    for (let i = 0; i < linked.length; i += 4) {
      const batch = linked.slice(i, i + 4);
      await Promise.allSettled(batch.map((p) => readWixProduct(p.sku)));
      done += batch.length;
      setRefreshProgress({ done, total: linked.length });
      task.count(done, linked.length, `Product ${done} of ${linked.length}`);
    }

    task.finish(`${linked.length} products read · reloading the page…`);
    window.location.reload();
  }

  return (
    <div>
      <header className="mb-4">
        <h1 className="text-display-lg text-on-surface">Listing Health</h1>
        <p className="text-body-md text-on-surface-variant mt-1">
          Track readiness across each marketplace and identify what needs attention.
        </p>
      </header>

      {/* The selector: PIM, Coverage, then the two groups of channels — our Wix
          stores and the marketplaces. A group shows its channels under their
          country, each with its score. Links, so a view opens in another tab
          from the browser's own menu; the tab shown stays in the address. */}
      <nav aria-label="Listing Health views" className="mb-6 space-y-3">
        <div className="border-b border-outline-variant">
          <div className="flex max-w-full overflow-x-auto scrollbar-hide gap-x-1">
            {[
              { key: PIM_TAB, label: 'PIM', to: PIM_TAB, active: isPim, live: true },
              { key: COVERAGE_TAB, label: 'Coverage', to: COVERAGE_TAB, active: isCoverage },
              ...NAV_GROUPS.map((g) => ({ key: g.key, label: g.label, to: lastIn[g.key] ?? g.rows[0].items[0].key, active: activeGroup?.key === g.key, group: true })),
            ].map((t) => (
              <Link
                key={t.key}
                to={{ search: `?tab=${t.to}` }}
                replace
                onClick={noteWhereWeAre}
                aria-current={t.active ? (t.group ? 'true' : 'page') : undefined}
                className={`inline-flex flex-none items-center gap-2 px-4 py-3 text-body-md whitespace-nowrap border-b-2 -mb-px transition-colors ${
                  t.active ? 'border-primary text-primary font-semibold' : 'border-transparent text-on-surface-variant hover:text-on-surface hover:border-outline-variant'
                }`}
              >
                {t.label}
                {t.live && <span className="inline-flex items-center px-1.5 py-0.5 rounded text-label-md font-semibold bg-tertiary/20 text-on-tertiary-container">live</span>}
              </Link>
            ))}
          </div>
        </div>
        {activeGroup && (
          <div className="space-y-2">
            {activeGroup.rows.map((row) => (
              <div key={row.label} className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
                <span aria-hidden="true" className="flex-none sm:w-24 text-label-md text-on-surface-variant">{row.label}</span>
                {/* `relative`: the links hold screen-reader text, and the row scrolls sideways on a phone. */}
                <div className="relative max-w-full overflow-x-auto scrollbar-hide">
                  <div className="inline-flex rounded-full bg-surface-container-high p-1">
                    {row.items.map((i) => {
                      const isActive = i.key === marketplace;
                      const avg = byMarketplace[i.key]?.stats?.avgScore ?? null;
                      return (
                        <Link
                          key={i.key}
                          to={{ search: `?tab=${i.key}` }}
                          replace
                          aria-current={isActive ? 'page' : undefined}
                          className={`inline-flex flex-none items-center gap-2 px-3.5 py-1.5 rounded-full text-label-lg whitespace-nowrap transition-colors forced-colors:border forced-colors:border-transparent ${
                            isActive ? 'bg-surface text-on-surface shadow-sm font-semibold forced-colors:border-[Highlight]' : 'text-on-surface-variant hover:text-on-surface'
                          }`}
                        >
                          <span>
                            {i.name}
                            <span className="sr-only"> · {row.label}</span>
                          </span>
                          {avg != null && (
                            <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-label-md font-semibold ${SCORE_BADGE_STYLES[categorizeScore(avg)]}`}>
                              <span className="sr-only">score </span>
                              {avg}
                            </span>
                          )}
                        </Link>
                      );
                    })}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </nav>

      {isPim && <PimCompletenessPanel />}
      {isCoverage && <CoveragePanel products={catalog} byMarketplace={byMarketplace} loading={loading} error={error} />}
      {isWtb && <WhereToBuyPanel key={marketplace} sites={marketplace === WTB_AZUNI_TAB ? AZUNI_WTB_SITES : STYLISH_WTB_SITES} />}

      {isChannel && loading && (
        <div role="status" aria-label="Loading catalog health" className="animate-pulse space-y-6">
          <div className="h-56 rounded-2xl bg-surface-container" />
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="h-48 rounded-2xl bg-surface-container" />
            <div className="h-48 rounded-2xl bg-surface-container" />
          </div>
          <div className="rounded-2xl border border-outline-variant bg-surface-container-lowest overflow-hidden">
            <div className="h-16 bg-surface-container" />
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="h-14 border-t border-outline-variant flex items-center px-6">
                <div className="h-3 w-48 max-w-[40%] rounded bg-surface-container" />
              </div>
            ))}
          </div>
        </div>
      )}

      {isChannel && error && (
        <div role="alert" className="rounded-xl bg-error-container text-on-error-container px-4 py-3 text-body-sm flex items-center gap-2">
          <AlertCircle className="w-4 h-4 flex-shrink-0" />
          {error.message}
        </div>
      )}

      {isChannel && !loading && !error && !mktData && (
        <div role="status" className="rounded-2xl border border-outline-variant bg-surface-container-lowest px-6 py-10 text-center">
          <p className="text-body-md text-on-surface">{mktDef.label} could not be read right now.</p>
          <p className="text-body-sm text-on-surface-variant mt-1">Reload the page to try again. Nothing was scored on a guess.</p>
        </div>
      )}

      {isChannel && !loading && !error && mktData && (
        <>
          {/* Wayfair-only: the FULL spec-attributes audit lives right here —
              last run, per-SKU diffs and the mass push — so sync issues are
              worked without bouncing to the Syndication page. The cron runs
              it 20 minutes before each health refresh (6:40 & 1:40 VET). */}
          {(mktDef.dataSource === 'wayfair' || mktDef.dataSource === 'wayfair_usa') && (
            <div className="mb-6">
              <WayfairAuditCard key={mktDef.key} defaultTarget={mktDef.dataSource === 'wayfair_usa' ? 'USA_US' : 'CAN_CA'} />
            </div>
          )}

          {/* Marketplace subtitle + actions */}
          <div className="flex items-center justify-between gap-4 flex-wrap mb-4">
            <p className="text-body-sm text-on-surface-variant">
              {/* The blurbs below already say read-only, so the subtitle's own
                  "(read-only)" suffix (defined channel-side) is dropped here. */}
              {mktDef.subtitle.replace(/\s*\(read-only\)\s*$/, '')}
              {mktDef.dataSource === 'wix_cache' && (
                <> · scoring against cached Wix data</>
              )}
              {mktDef.dataSource === 'pim' && (
                <> · scoring against PIM data needed to fill the template</>
              )}
              {(mktDef.dataSource === 'wayfair' || mktDef.dataSource === 'wayfair_usa') && (
                <> · PIM readiness + spec-attribute sync from the latest audit</>
              )}
              {mktDef.dataSource === 'bestbuy' && (
                <> · offers, stock & prices from the latest pull — nothing is ever written to Best Buy</>
              )}
              {mktDef.dataSource === 'walmart_us' && (
                <> · items & publish status from the latest pull — nothing is ever written to Walmart</>
              )}
              {mktDef.dataSource === 'walmart_ca' && (
                <> · Walmart CA exposes no item API — read-only</>
              )}
              {mktDef.dataSource === 'wix_site' && (
                <> · scoring against the store's latest catalog snapshot (refreshed twice a day)</>
              )}
              {mktDef.dataSource === 'page' && (
                <> · what each product's page on the store shows (Listing, Store page) and the PIM's own data for it (PIM data) — the listing's content cannot be read there</>
              )}
            </p>
            {/* Sinks Direct Canada has two reads, so they sit together and carry
                their own names (both used to say "Refresh from Wix"): the
                store's catalog in one pull, and every linked product one by one. */}
            <div className="flex items-center gap-2 flex-wrap">
              {refreshDef && (
                <button
                  type="button"
                  onClick={refreshChannel}
                  disabled={refreshing}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors disabled:opacity-60"
                >
                  <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
                  {refreshing ? 'Pulling…' : `Refresh from ${refreshDef.label}`}
                </button>
              )}
              {mktDef.dataSource === 'wix_cache' && linkedCount > 0 && (
                <button
                  type="button"
                  onClick={refreshAllFromWix}
                  disabled={refreshing}
                  title="Reads every linked product from Wix, one by one (slower)"
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors disabled:opacity-60"
                >
                  <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
                  {refreshing
                    ? `Reading ${refreshProgress.done}/${refreshProgress.total}…`
                    : 'Read each product'}
                </button>
              )}
            </div>
          </div>

          {mktDef.dataSource === 'wix_cache' && linkedCount > 0 && cachedCount < linkedCount && (
            <div className="mb-4 px-4 py-3 rounded-xl bg-warning-container/50 border border-warning-container text-on-warning-container text-body-sm flex items-start gap-2">
              <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
              <div>
                <p className="font-medium">
                  {linkedCount - cachedCount} product{linkedCount - cachedCount === 1 ? '' : 's'} need a live Wix refresh
                </p>
                <p className="opacity-80 mt-0.5">
                  {cachedCount} of {linkedCount} linked products have cached Wix data. Click "Read each product" to update the rest.
                </p>
              </div>
            </div>
          )}

          <ListingHealthOverview
            stats={stats}
            productCount={products.length}
            marketplaceLabel={mktDef.label}
            switchedOff={mktData.switchedOff?.length ?? 0}
            switchedOffTo={{ search: `?tab=${COVERAGE_TAB}&mk=${marketplace}&status=off` }}
          />
          <ListingHealthActions stats={stats} products={products} marketplaceLabel={mktDef.label} />

          <section className="mt-6 rounded-2xl border border-outline-variant bg-surface-container-lowest overflow-hidden">
            <header className="px-6 py-4 border-b border-outline-variant flex items-center justify-between gap-4 flex-wrap">
              <h3 className="text-title-md text-on-surface">All Products</h3>
              <div className="flex items-center gap-2 flex-wrap">
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-on-surface-variant" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search by SKU or name…"
                    aria-label="Search products by SKU or name"
                    className="pl-9 pr-3 py-1.5 rounded-lg border border-outline-variant bg-surface text-body-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary w-64"
                  />
                </div>
                <select
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  aria-label="Filter by score"
                  className="px-3 py-1.5 rounded-lg border border-outline-variant bg-surface text-body-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
                >
                  {FILTER_OPTIONS.map((f) => (
                    <option key={f.key} value={f.key}>{f.label}</option>
                  ))}
                </select>
                <select
                  value={sort}
                  onChange={(e) => setSort(e.target.value)}
                  aria-label="Sort products"
                  className="px-3 py-1.5 rounded-lg border border-outline-variant bg-surface text-body-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
                >
                  {SORT_OPTIONS.map((s) => (
                    <option key={s.key} value={s.key}>{s.label}</option>
                  ))}
                </select>
              </div>
            </header>

            {filtered.length === 0 ? (
              <div className="px-6 py-12 text-center text-body-sm text-on-surface-variant">
                No products match your filters.
              </div>
            ) : (
              // The section clips to its rounded corners, so narrow viewports
              // scroll the table inside its own wrapper instead of losing columns.
              <div className="relative overflow-x-auto">
              <table className="w-full min-w-[640px]">
                <thead>
                  <tr className="bg-surface-container-low/60 border-b border-outline-variant text-label-md text-on-surface-variant">
                    <th scope="col" className="text-left px-6 py-3 font-medium">Product</th>
                    <th scope="col" className="text-left px-6 py-3 font-medium">Brand</th>
                    <th scope="col" className="text-left px-6 py-3 font-medium">Source</th>
                    <th scope="col" className="text-right px-6 py-3 font-medium">Critical Issues</th>
                    <th scope="col" className="text-right px-6 py-3 font-medium">Score</th>
                    <th scope="col" className="px-6 py-3"><span className="sr-only">Open</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant">
                  {paged.map((p) => {
                    const cat = categorizeScore(p.result.score);
                    const critCount = p.result.issues.filter((i) => i.severity === 'critical').length;
                    const sourceKey = mktDef.dataSource !== 'page' ? p.source
                      : p.source === 'not_linked' ? 'not_listed'
                        : readStores(p.page).length > 0 ? 'page' : 'page_id';
                    const source = SOURCE_STYLES[sourceKey] ?? SOURCE_STYLES.pim;
                    // Walmart pulls items (publish status), not Mirakl offers —
                    // same green badge, channel-correct noun.
                    const sourceLabel =
                      p.source === 'offer' && mktDef.dataSource.startsWith('walmart_')
                        ? 'Live item'
                        : source.label;
                    const isOpen = expandedSku === p.sku;
                    return (
                      <Fragment key={p.sku}>
                        <tr
                          onClick={() => setExpandedSku(isOpen ? null : p.sku)}
                          className={`cursor-pointer transition-colors ${isOpen ? 'bg-surface-container-low/60' : 'hover:bg-surface-container-low/40'}`}
                        >
                          <td className="px-6 py-3">
                            <div className="flex items-center gap-2">
                              {/* No handler: the click bubbles to the row; the button
                                  is the keyboard path and carries the state. */}
                              <button type="button" aria-expanded={isOpen} aria-label={`Show issues for ${p.sku}`} className="flex flex-shrink-0 rounded">
                                <ChevronDown className={`w-4 h-4 text-on-surface-variant flex-shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                              </button>
                              <div>
                                <div className="text-body-md text-on-surface font-medium truncate max-w-md" title={p.model_name || undefined}>{p.model_name || p.sku}</div>
                                <div className="text-body-sm text-on-surface-variant font-mono mt-0.5">{p.sku}</div>
                              </div>
                            </div>
                          </td>
                          <td className="px-6 py-3 text-body-md text-on-surface-variant">{p.brand ?? '—'}</td>
                          <td className="px-6 py-3 text-body-sm">
                            <span className={`inline-flex items-center px-2 py-0.5 rounded text-label-md ${source.class}`}>
                              {sourceLabel}
                            </span>
                          </td>
                          <td className="px-6 py-3 text-right">
                            {critCount > 0 ? (
                              <span className="text-error font-medium">{critCount}</span>
                            ) : (
                              <span className="text-on-surface-variant">—</span>
                            )}
                          </td>
                          <td className="px-6 py-3 text-right">
                            <span className={`inline-flex items-center px-2.5 py-1 rounded-md text-label-md font-semibold ${SCORE_BADGE_STYLES[cat]}`}>
                              {p.result.score}
                            </span>
                          </td>
                          <td className="px-6 py-3 text-right">
                            <Link
                              to={`/catalog/${p.sku}?tab=marketplaces`}
                              onClick={(e) => e.stopPropagation()}
                              title="Open product"
                              aria-label={`Open ${p.sku}`}
                              className="inline-flex items-center text-on-surface-variant hover:text-primary transition-colors"
                            >
                              <ArrowRight className="w-4 h-4" />
                            </Link>
                          </td>
                        </tr>
                        {isOpen && (
                          <tr className="bg-surface-container-low/30">
                            <td colSpan={6} className="px-6 pb-4 pt-1">
                              <IssueBreakdown
                                result={p.result}
                                sku={p.sku}
                                notLinked={p.source === 'not_linked'}
                                marketplaceLabel={mktDef.label}
                                wayfairAudit={p.wayfair_audit}
                                bbOffer={p.bb_offer}
                                wmItem={p.wm_item}
                                page={p.page}
                              />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
              </div>
            )}

            {filtered.length > PAGE_SIZE && (
              <div className="px-6 py-3 border-t border-outline-variant flex items-center justify-between gap-3 flex-wrap">
                <span className="text-body-sm text-on-surface-variant tabular-nums">
                  Showing {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filtered.length)} of {filtered.length}
                  {filtered.length !== products.length && <> · filtered from {products.length}</>}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    disabled={safePage === 1}
                    className="px-3 py-1.5 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    Previous
                  </button>
                  <span className="px-2 text-body-sm text-on-surface-variant tabular-nums">
                    {safePage} / {totalPages}
                  </span>
                  <button
                    type="button"
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    disabled={safePage === totalPages}
                    className="px-3 py-1.5 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}

            {filtered.length <= PAGE_SIZE && (
              <footer className="px-6 py-3 border-t border-outline-variant text-label-md text-on-surface-variant">
                Showing {filtered.length} of {products.length} {products.length === 1 ? 'product' : 'products'}
              </footer>
            )}
          </section>
        </>
      )}
    </div>
  );
}
