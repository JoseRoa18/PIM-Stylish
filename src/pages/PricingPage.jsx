import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Tag,
  Plus,
  ChevronDown,
  Pencil,
  Trash2,
  Send,
  Play,
  Square,
  AlertTriangle,
  Loader2,
  CheckCircle2,
  X,
  Search,
  RefreshCw,
  ExternalLink,
  ArrowUp,
  ArrowDown,
  Download,
} from 'lucide-react';
import FilterDropdown from '@/features/products/components/FilterDropdown';
import ObsoleteBadge from '@/features/products/components/ObsoleteBadge';
import { getStockFor, refreshInventory, describeInventoryPull, describeStock, stockAge, arrivalText, inTransit } from '@/features/pricing/api/inventory';
import { getSalesFor } from '@/features/pricing/api/sales';
// Icon DATA (vanilla lucide) for MorphIcon — it animates the strokes between
// the two shapes instead of swapping elements.
import { MorphIcon } from 'morphicons/react';
import { Copy, Check } from 'lucide';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/features/auth/AuthContext';
import { useConfirm } from '@/components/ui/ConfirmProvider';
import {
  listPromotions,
  getPromotionPrices,
  parseSkuList,
  createPromotionFromFile,
  createPromotionFromLevels,
  updatePromotionMarketplaces,
  checkStylishDiscount,
  stylishPricedSkus,
  setPromotionSkusFromLevel,
  removePromotionSkus,
  addFileToPromotion,
  autoScheduleBestBuyPromo,
  scheduleWalmartPromo,
  syncWalmartCaList,
  refreshPromotion,
  readWalmartPromo,
  WALMART_MARKETS,
  markPromotionActive,
  updatePromotionDates,
  updatePromotionMarketDates,
  renamePromotion,
  deletePromotion,
  applyPromotion,
  endPromotion,
  pushPromotionToWix,
} from '@/features/pricing/api/promotions';
import { downloadPromoTemplate, downloadPromoMarketData, parsePromoFile, MARKET_FIELDS } from '@/features/pricing/lib/promoImport';
import { PROMOTION_KINDS, KIND_NOUN, monthlyOverlap, KIND_LEVEL, LEVEL_FIELDS, levelLabel, promotionLevel, onMarketList, marketListRows, monthlyOfPeriod, monthTakenText } from '@/features/pricing/api/promotions';
import { loadCheckProducts, overlappingDeals } from '@/features/pricing/api/promoChecks';
import { checkMarketList, checkDealList, marketWarnings, dealWarnings, planMarketImport, listOf } from '@/features/pricing/lib/promoChecks';
import PromoCheckNotes from '@/features/pricing/components/PromoCheckNotes';
import SortButton from '@/features/pricing/components/SortButton';
import { nextSort, ariaSort, sortRows } from '@/features/pricing/lib/tableSort';
import Dialog from '@/components/ui/Dialog';
import Checkbox from '@/components/ui/Checkbox';
import FileDropzone from '@/components/ui/FileDropzone';
import { runPriceAlignment, loadLatestAlignment, reloadAlignment, pushExpectedPrice, fixAlignment, rereadStorePages, rereadProblems, ALIGN_TARGETS, ALIGN_TARGET_KEYS } from '@/features/pricing/api/priceAlignment';
import { DEFAULT_WIX_SITE } from '@/features/syndication/lib/wixSites';
import { expirePromoFiles, savedFileExpiry } from '@/features/pricing/api/promoTasks';
import { PROMO_CHANNELS, promoTemplateFor, promoTemplatesFor, channelLevelFor, goesByFile } from '@/features/pricing/lib/promoChannels';
import { promoWindow, marketWindow, etToday } from '@/features/pricing/lib/promoCalendar';
import { pastDaysProblem, pastMonthProblem, firstMonth } from '@/features/pricing/lib/promoDays';
import PromoCalendar from '@/features/pricing/components/PromoCalendar';
import { initialCalendar } from '@/features/pricing/lib/promoCalendarItems';
import { getAppSetting } from '@/features/settings/api/appSettings';
import { useTemplates } from '@/features/templates/hooks/useTemplates';
import DealsOverview from '@/features/pricing/components/DealsOverview';
import CouponsTab from '@/features/pricing/components/CouponsTab';
import StylishDiscountFields, { PromoStylishDiscount } from '@/features/pricing/components/StylishDiscountFields';
import { buildStylishDiscount, draftHasPrices, emptyStylishDraft, stylishMarkets } from '@/features/pricing/lib/stylishDraft';
import { STYLISH_CHANNELS, discountFor, CUSTOMER_OFF } from '@/features/pricing/lib/stylishDiscount';
import { goesToSinksDirect, sendSinksDirectDeals, sinksDirectLive, onSinksDirectSent, SINKS_DIRECT_SITE_OF } from '@/features/pricing/api/sinksDirectDeals';
import { scheduledDiscountClears } from '@/features/pricing/lib/bestBuyFix';
import { DEAL_API_CHANNELS, goesToApiChannels, channelDealsLive } from '@/features/pricing/api/channelDeals';
import { OVERVIEW_SEGMENTS, alignmentSummary } from '@/features/pricing/lib/alignmentSummary';
import { alignTiles, priceSide, PRICE_SIDE_LABEL } from '@/features/pricing/lib/alignmentTiles';
import { buyBoxOffers, offerText, isOwnSeller, usedOfferText } from '@/features/pricing/lib/buyBox';
import { TOLERANCE_FROM, TOLERANCE_HIGH, TOLERANCE_LOW } from '@/features/pricing/lib/priceTolerance';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { startTask } from '@/lib/taskProgress';

// How many discounts a promotion scheduled on Best Buy come off when it is deleted.
const bestBuyDiscounts = (promo) => scheduledDiscountClears(promo).lines.length;

// A flash deal, MK event or peak season event made for a Sinks Direct store
// goes on the store by itself (sinksdirect-deals, every 5 minutes). After a
// change made here it goes NOW (user, 2026-11-11: "si se pone la fecha de hoy,
// se envía de una vez"): the prices of the deals that run today go up, those
// of a deal that is over go back. `task` = the action's own card, whose bar
// goes on from `from` (`done` = what that action did); without one the send
// gets a card of its own. Never awaited: the card stays while the person
// moves on, and a send that fails is taken up by the cron.
function sendDealsNow(name, { task = null, from = 0, done = null } = {}) {
  const card = task ?? startTask(`Sinks Direct — ${name}`, { detail: 'Checking what goes on the stores today…' });
  if (task) card.step('Sinks Direct: checking what goes on the stores today…');
  sendSinksDirectDeals({ task: task ? card.part(from, 1) : card })
    .then((r) => card.finish([done, r.text].filter(Boolean).join(' · ')))
    .catch((err) => card.fail(`${done ? `${done}. ` : ''}Sinks Direct: ${err.message} — the PIM tries again within 5 minutes.`));
}

// The promotion file tools load the first time a file of their kind is
// generated (performance pass 2026-09-29) — they stay out of the page's first
// download. A summary always follows its fill, so the module is there by then.
function lazyLib(loader) {
  let mod = null;
  return {
    load: async () => {
      if (!mod) {
        const loaded = await loader();
        // nothing: the file belonged to an older deploy and the page is
        // reloading to the new one (main.jsx)
        if (!loaded) throw new Error('A new version of the PIM is available — reload the page and try again.');
        mod = loaded;
      }
      return mod;
    },
    get: () => mod,
  };
}
const LIBS = {
  wayfairPromo: lazyLib(() => import('@/features/pricing/lib/wayfairPromoFill')),
  wayfairPriceChange: lazyLib(() => import('@/features/pricing/lib/wayfairPriceChangeFill')),
  menards: lazyLib(() => import('@/features/pricing/lib/menardsPromoFill')),
  bbb: lazyLib(() => import('@/features/pricing/lib/bbbPromoFill')),
  generic: lazyLib(() => import('@/features/pricing/lib/genericPromoFill')),
  amazon: lazyLib(() => import('@/features/pricing/lib/amazonPromoFill')),
  mirakl: lazyLib(() => import('@/features/pricing/lib/miraklPromoFill')),
  rona: lazyLib(() => import('@/features/pricing/lib/ronaPromoFill')),
  homeDepotCa: lazyLib(() => import('@/features/pricing/lib/homeDepotCaPromoFill')),
  walmartCa: lazyLib(() => import('@/features/pricing/lib/walmartCaPromoFill')),
  walmartUs: lazyLib(() => import('@/features/pricing/lib/walmartUsDealFill')),
  lowes: lazyLib(() => import('@/features/pricing/lib/lowesPromoFill')),
};

// Best Buy's discounts scheduled again after a promotion's list changed —
// work that runs on after the action, so it gets a card of its own (a moving
// stripe: one Mirakl import has no share to measure). Nothing to send
// (automation off, no CAD price yet) leaves no card. `then` runs after a
// schedule went out, as before.
function scheduleBestBuyInBackground(promo, then) {
  const task = startTask(`Best Buy discounts — ${promo.name}`, { detail: 'Checking the automation switches…' });
  autoScheduleBestBuyPromo(promo, { task })
    .then((r) => {
      if (r?.skipped) task.cancel();
      else task.finish(`${r.scheduled} discount${r.scheduled === 1 ? '' : 's'} scheduled${r.not_listed ? ` · ${r.not_listed} not listed on Best Buy` : ''}`);
      return then?.();
    })
    .catch((err) => task.fail(err));
}

// Promotional dealer costs live in promo_costs keyed by channel-group slug.
// Each slug belongs to one market view (Canada or USA) — Wayfair Canada is
// billed in USD but it's still a Canadian channel.
const PROMO_COST_META = {
  rona_hd_cad: { label: 'Rona / Home Depot', unit: 'CAD', market: 'ca' },
  sod_cad: { label: 'Small Online Dealers', unit: 'CAD', market: 'ca' },
  wayfair_ca_usd: { label: 'Wayfair Canada', unit: 'USD', market: 'ca' },
  lowes_sod_bbb_usd: { label: 'Lowes / HD USA / SOD / BB&B', unit: 'USD', market: 'us' },
  wayfair_usd: { label: 'Wayfair US', unit: 'USD', market: 'us' },
  menards_usd: { label: 'Menards', unit: 'USD', market: 'us' },
};
const costMeta = (slug) =>
  PROMO_COST_META[slug] ?? { label: slug, unit: slug.endsWith('_usd') ? 'USD' : 'CAD', market: slug.includes('usd') && !slug.includes('_ca_') ? 'us' : 'ca' };
// A cost column's title on its two lines, as narrow as it can be: "Cost ·
// label" cut where the longer line is shortest. A line ends after a slash or
// a space, never inside a name of a slash list ("HD USA" stays together).
function costHeaderLines(label) {
  const parts = label.includes(' / ')
    ? label.split(' / ').map((part, i, all) => (i < all.length - 1 ? `${part} /` : part))
    : label.split(' ');
  const words = ['Cost ·', ...parts];
  let best = null;
  for (let i = 1; i < words.length; i += 1) {
    const lines = [words.slice(0, i).join(' '), words.slice(i).join(' ')];
    const longest = Math.max(lines[0].length, lines[1].length);
    if (!best || longest < best.longest) best = { lines, longest };
  }
  // alone on its line, "Cost" needs no dot after it
  return best.lines.map((line) => (line === 'Cost ·' ? 'Cost' : line));
}
// The full day of an Odoo date, for a tooltip ("Nov 27, 2026").
const fullDay = (ymd) => (/^\d{4}-\d{2}-\d{2}$/.test(ymd ?? '')
  ? new Date(`${ymd}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
  : String(ymd ?? ''));

const fmt = (v) => (v == null ? '—' : `$${Number(v).toFixed(2)}`);
// What stops a promotion file, one after another (each names its row or SKU).
const NO_SKUS = []; // one empty list for every render, so an effect that depends on it does not run again
const joinProblems = (problems, max = 8) => `${problems.slice(0, max).join(' · ')}${problems.length > max ? ` · and ${problems.length - max} more` : ''}`;

// Stock states of the price table's filter (each market reads its own Odoo
// warehouse). A SKU without a row is unknown, not zero.
const STOCK_STATES = ['In stock', 'Out of stock', 'Not tracked'];

// 'YYYY-MM-DD' moved by n days.
function shiftDay(ymd, n) {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// The markets a promotion's card shows. A flash deal / special event only
// the markets of the portals it goes to (BB&B + Overstock → USA only, Rona →
// Canada only, a mix → both); a monthly promotion always both.
function promoMarkets(promo) {
  const portals = promo?.marketplaces ?? [];
  if ((promo?.kind ?? 'monthly') === 'monthly' || !portals.length) return ['ca', 'us'];
  const wanted = new Set(portals.map((k) => PROMO_CHANNELS.find((c) => c.key === k)?.market).filter(Boolean));
  const markets = ['ca', 'us'].filter((m) => wanted.has(m));
  return markets.length ? markets : ['ca', 'us'];
}
// " · custom dates …" for the card header: per market for monthly
// promotions (dates are per country), one pair for flash deals / events.
function customDatesLabel(promo) {
  if ((promo.kind ?? 'monthly') !== 'monthly') return promo.starts_on && promo.ends_on ? ` · custom dates ${promo.starts_on} to ${promo.ends_on}` : '';
  const parts = [['us', 'USA'], ['ca', 'Canada']]
    .map(([m, label]) => ({ label, w: promoWindow(promo, m), cal: marketWindow(promo.period, m) }))
    .filter(({ w, cal }) => w.start !== cal.start || w.end !== cal.end)
    .map(({ label, w }) => `${label} ${w.start} to ${w.end}`);
  return parts.length ? ` · custom dates ${parts.join(', ')}` : '';
}

const marketsLabel = (promo) => {
  const m = promoMarkets(promo);
  return m.length === 2 ? 'every market' : m[0] === 'us' ? 'USA only' : 'Canada only';
};

const STATUS_META = {
  draft: { label: 'Draft', class: 'bg-surface-container text-on-surface-variant' },
  active: { label: 'Active', class: 'bg-primary-container text-on-primary-container' },
  ended: { label: 'Ended', class: 'bg-surface-container-high text-on-surface-variant' },
};

function monthLabel(period) {
  if (!period) return '';
  const [y, m] = String(period).split('-').map(Number);
  return new Date(y, (m ?? 1) - 1, 1).toLocaleDateString('en-CA', { month: 'long', year: 'numeric' });
}

export default function PricingPage() {
  const { canEdit } = useAuth();
  const confirm = useConfirm();
  const location = useLocation();
  const navigate = useNavigate();
  // 'calendar' — every kind by its dates, the tab the page opens on (user, 2026-11-16) —, then
  // 'monthly' | 'flash' | 'mk_event' | 'special', one section per promotion kind, and 'coupons', 'alignment'.
  // The Dashboard's Price Alignment card lands on the alignment tab, on the
  // channel picked there (router state { pricingTab, alignSite }).
  const [tab, setTab] = useState(() => (location.state?.pricingTab === 'alignment' ? 'alignment' : 'calendar'));
  const [alignSite] = useState(() => location.state?.alignSite ?? null);
  const kindTab = tab !== 'alignment' && tab !== 'coupons' && tab !== 'calendar';
  // The calendar's month, view and filters, kept here so they are as they were left when the person comes back to it.
  const [calendar, setCalendar] = useState(initialCalendar);
  const [couponToOpen, setCouponToOpen] = useState(null); // the coupon a click on the calendar opens
  const [promotions, setPromotions] = useState(null);
  const [error, setError] = useState(null);
  const [showNew, setShowNew] = useState(false);
  const [notice, setNotice] = useState(null); // what the new-promotion form reported once it created one
  const [autoOpenId, setAutoOpenId] = useState(null); // the promotion just created, opened on its Marketplaces panel
  // One promotion card open at a time (user request 2026-09-30): opening a
  // card closes the one that was open.
  const [openCardId, setOpenCardId] = useState(null);

  // A file-task reminder (PromoTaskNudge) lands here with the promotion and
  // the file to fill: switch to its tab and open its card on the upload
  // dialog. Handled once per click (nonce), then the router state is dropped
  // so a refresh doesn't reopen it.
  const link = location.state?.promoTask ?? null;
  const [deepLink, setDeepLink] = useState(null);
  if (link && promotions && deepLink?.nonce !== link.nonce) {
    const target = promotions.find((x) => x.id === link.promoId);
    setDeepLink({ id: target?.id ?? null, fill: link.fill, nonce: link.nonce });
    if (target) {
      setTab(target.kind ?? 'monthly');
      setOpenCardId(target.id);
    }
  }
  useEffect(() => {
    if (link && deepLink?.nonce === link.nonce) navigate(location.pathname, { replace: true, state: null });
  }, [link, deepLink, navigate, location.pathname]);

  // A deal picked in the overview opens its card in the list below and
  // scrolls to it.
  function openDeal(id) {
    setOpenCardId(id);
    const smooth = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      document.getElementById(`promo-card-${id}`)?.scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'auto' });
    }));
  }

  // A click on the calendar: the promotion's card on its own tab, or the coupon's on Coupons.
  function openFromCalendar(item) {
    if (item.source === 'coupon') {
      setCouponToOpen(item.id);
      setTab('coupons');
      return;
    }
    setTab(item.kind);
    openDeal(item.id);
  }

  async function reload() {
    try {
      const list = await listPromotions();
      setPromotions(list);
      // Saved promotion files live 60 days (user rule 2026-09-29).
      expirePromoFiles(list).catch(() => {});
    } catch (err) {
      setError(err.message);
    }
  }
  useEffect(() => { reload(); }, []);

  return (
    // The calendar takes the page's whole width (a month needs it); every other tab keeps the narrow column, on the same left edge.
    <div className={`${tab === 'calendar' ? 'max-w-none' : 'max-w-5xl'} space-y-6`}>
      <div>
        <h1 className="text-display-lg text-on-surface">Pricing</h1>
        <p className="text-body-md text-on-surface-variant mt-1">
          {tab === 'calendar' && 'Every promotion, deal, event and coupon by its dates: what starts, what ends and what is running each day, on every marketplace.'}
          {tab === 'monthly' && 'Monthly promotions for all marketplaces: the market calendar drives them and the boundaries run on their own.'}
          {tab === 'flash' && 'Flash deals: short promotions on their own dates, exported by hand from here. One made for Sinks Direct goes on the store by itself on its dates.'}
          {tab === 'mk_event' && 'MK events: promotions on their own dates at the Orange level (Bed Bath & Beyond and Overstock at Purple), exported by hand from here. One made for Sinks Direct goes on the store by itself on its dates.'}
          {tab === 'special' && 'Peak season events: Way Day, Prime Day, Black Friday, Boxing Day. On their own dates at the Purple level, exported by hand from here. One made for Sinks Direct or the Stylish stores goes on the store by itself on its dates.'}
          {tab === 'coupons' && 'Coupons on Sinks Direct, Wayfair and Amazon, by percentage or by money. Several can run at once, each with its products.'}
          {tab === 'alignment' && 'What each marketplace shows against the PIM price, promo aware.'}
        </p>
      </div>

      {/* Page sections: tabs on a rule, like Listing Health's channels (the pill
          track was the page's own gray, so the tabs looked adrift). The rule is
          an inset shadow: this row scrolls sideways on a phone, and a border
          pulled over it with a negative margin would be clipped. */}
      <div className="flex max-w-full overflow-x-auto scrollbar-hide shadow-[inset_0_-1px_0_0_var(--color-outline-variant)]" role="tablist" aria-label="Pricing sections">
        {[['calendar', 'Calendar'], ['monthly', 'Monthly Promotions'], ['flash', 'Flash Deals'], ['mk_event', 'MK Events'], ['special', 'Peak Season Events'], ['coupons', 'Coupons'], ['alignment', 'Price Alignment']].map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`px-4 py-3 text-body-md whitespace-nowrap flex-shrink-0 border-b-2 transition-colors focus-visible:outline-offset-[-2px]! ${
              tab === key ? 'border-primary text-primary font-semibold' : 'border-transparent text-on-surface-variant hover:text-on-surface hover:border-outline-variant'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {error && (
        <div role="alert" className="rounded-xl bg-error-container/60 text-on-error-container px-4 py-3 text-body-sm">
          {error}
        </div>
      )}

      {notice && kindTab && (
        <div role="status" className="rounded-xl bg-surface-container text-on-surface px-4 py-3 text-body-sm flex items-start justify-between gap-3">
          <p className="min-w-0 [overflow-wrap:anywhere]">{notice}</p>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss" className="p-1 -m-1 rounded-full hover:bg-surface-container-high text-on-surface-variant flex-shrink-0">
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {tab === 'alignment' && <PriceAlignmentCard canEdit={canEdit} confirm={confirm} initialSite={alignSite} />}

      {tab === 'calendar' && <PromoCalendar promotions={promotions} state={calendar} onState={setCalendar} onOpen={openFromCalendar} />}

      {tab === 'coupons' && <CouponsTab canEdit={canEdit} confirm={confirm} initialOpenId={couponToOpen} />}

      {kindTab && canEdit && (
        <div>
          <button
            type="button"
            onClick={() => setShowNew((v) => !v)}
            aria-expanded={showNew}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-primary text-on-primary text-label-md font-semibold hover:opacity-90 transition-opacity"
          >
            <Plus className="w-4 h-4" />
            New {KIND_NOUN[tab]}
          </button>
        </div>
      )}

      {kindTab && showNew && (
        <NewPromotionForm
          key={tab}
          kind={tab}
          onClose={() => setShowNew(false)}
          onCreated={(promo, note = null) => {
            setShowNew(false);
            // What the form had to say (SKUs skipped, products without a
            // price) stays on the page: the form itself is gone.
            setNotice(note);
            // A new flash deal or special event opens right away on its
            // Marketplaces panel: the next step is picking where it goes.
            if (promo && promo.kind !== 'monthly') {
              setAutoOpenId(promo.id);
              setOpenCardId(promo.id);
            }
            reload();
            // Fire-and-forget for the MONTHLY promotion only: schedule the
            // month's discounts on Best Buy (honors the /settings switches).
            // Flash deals and special events are scheduled by hand.
            if (promo && promo.kind === 'monthly') scheduleBestBuyInBackground(promo, reload);
          }}
        />
      )}

      {!kindTab ? null : promotions === null ? (
        <div className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-8 text-center text-on-surface-variant text-body-md">
          <Loader2 className="w-5 h-5 animate-spin inline-block mr-2 align-middle" />
          Loading promotions…
        </div>
      ) : promotions.filter((p) => (p.kind ?? 'monthly') === tab).length === 0 && !showNew ? (
        <div className="rounded-2xl border border-outline-variant bg-surface-container-lowest px-6 py-12 text-center">
          <div className="inline-flex w-12 h-12 items-center justify-center rounded-xl bg-surface-container mb-3">
            <Tag className="w-6 h-6 text-on-surface-variant" strokeWidth={1.5} />
          </div>
          <p className="text-title-md text-on-surface font-medium">No {KIND_NOUN[tab]}s yet</p>
          <p className="text-body-md text-on-surface-variant mt-1 max-w-md mx-auto">
            {tab === 'monthly' ? "Create the month's promotion from its SKU list — every price comes from the products' Orange level in Pricing." : `Create a new ${KIND_NOUN[tab]} with its dates, its SKUs and the portal it goes to. Prices come from the ${levelLabel(KIND_LEVEL[tab])} level.`}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {tab !== 'monthly' && (
            <DealsOverview
              kind={tab}
              promotions={promotions.filter((p) => (p.kind ?? 'monthly') === tab)}
              onOpen={openDeal}
            />
          )}
          {/* Monthly promotions come ordered by month; flash deals and special
              events are listed by when they were created in the PIM, newest
              first — not by their dates on the portal. */}
          {promotions
            .filter((p) => (p.kind ?? 'monthly') === tab)
            .sort((a, b) => (tab === 'monthly' ? 0 : String(b.created_at ?? '').localeCompare(String(a.created_at ?? ''))))
            .map((promo) => (
            <PromotionCard
              key={deepLink?.id === promo.id ? `${promo.id}:${deepLink.nonce}` : promo.id}
              promo={promo}
              canEdit={canEdit}
              confirm={confirm}
              onChanged={reload}
              open={openCardId === promo.id}
              onToggle={() => setOpenCardId((cur) => (cur === promo.id ? null : promo.id))}
              defaultOpen={promo.id === autoOpenId}
              initialFill={deepLink?.id === promo.id ? deepLink.fill : null}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ============================== Price alignment ==============================

// The tiles of a site (alignTiles) and the side of a problem (priceSide) are in
// lib/alignmentTiles.js: the Excel of the same list reads them too.

// Price Alignment never says when a price was read or pulled (user,
// 2026-11-16: "no muestres nada de eso de última lectura"): a price a person
// doubts is read again with "Read again", and a store's problems are read a
// second time by themselves the morning they are found.

// What a Price Alignment card says when its report is in.
const alignDone = (r) => (r ? `${r.problems.length} problem${r.problems.length === 1 ? '' : 's'} · ${r.total} products` : 'No report yet');

const STATUS_TEXT = {
  promo_missing: 'still at the regular price',
  misaligned: 'unexpected price',
  no_map: 'no price in the PIM',
  missing: 'product missing on Wix',
};

// ---- Alignment overview (the % chart) ----
// Segments and the % come from alignmentSummary (shared with the Dashboard
// card).
function AlignmentOverview({ overview, site, onSelect }) {
  return (
    <div className="rounded-xl border border-outline-variant bg-surface-container-lowest px-4 py-3">
      <div className="flex items-center justify-between gap-3 flex-wrap mb-2">
        <h2 className="text-label-lg font-medium text-on-surface">Alignment by channel</h2>
        <div className="flex items-center gap-3 flex-wrap">
          {OVERVIEW_SEGMENTS.map((s) => (
            <span key={s.key} className="inline-flex items-center gap-1.5 text-label-md text-on-surface-variant">
              <span className={`w-2 h-2 rounded-full border border-outline-variant/60 ${s.cls}`} />
              {s.label}
            </span>
          ))}
        </div>
      </div>
      {/* The channels the PIM reads through their API (or sells on itself),
          then the stores read from their own product pages by the Where to
          Buy check (user, 2026-10-20). */}
      {[
        { key: 'api', heading: null, keys: ALIGN_TARGET_KEYS.filter((k) => ALIGN_TARGETS[k].kind !== 'page') },
        { key: 'page', heading: 'Read from the store pages', keys: ALIGN_TARGET_KEYS.filter((k) => ALIGN_TARGETS[k].kind === 'page') },
      ].map((group) => (
        <div key={group.key} role="group" aria-label={group.heading ?? 'Our stores and API channels'} className={group.heading ? 'mt-3 pt-3 border-t border-outline-variant/60' : ''}>
          {group.heading && <p className="px-2.5 pb-1 text-label-md text-on-surface-variant">{group.heading}</p>}
          <div className="space-y-1">
            {group.keys.map((key) => {
              const t = ALIGN_TARGETS[key];
              const { counts, parts, total, comparable, pct, left, products } = alignmentSummary(overview?.[key], { page: t.kind === 'page' });
              // A row's ratio is the products COMPARED over every product the
              // channel holds ("130/357 compared"). "63/130" (aligned over
              // compared) read as "only 130 products are listed", and a line
              // of what was not compared under each bar was too much to read
              // (user, 2026-12-03: "es mejor que salga los comparados / el
              // universo total"). Why the others were not compared is in the
              // tooltip and in the chosen channel's own line under its tiles.
              const held = counts && products > 0 ? `${products} product${products === 1 ? '' : 's'}` : null;
              const tooltip = counts
                ? [
                    `${t.label} — ${held ?? 'no products'}`,
                    `${comparable} compared`,
                    ...parts.filter((p) => p.n > 0).map((p) => `${p.label}: ${p.n}`),
                    left.length ? `Not compared: ${left.map((l) => l.text).join(', ')}` : null,
                  ].filter(Boolean).join(' · ')
                : `${t.label} — ${t.kind === 'page' ? 'no prices read yet' : 'no saved report yet'}`;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => onSelect(key)}
                  aria-pressed={site === key}
                  title={tooltip}
                  className={`w-full flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-1.5 px-2.5 py-2 rounded-lg text-left transition-colors ${
                    site === key ? 'bg-primary-container/25' : 'hover:bg-surface-container-low'
                  }`}
                >
                  {/* On a phone the bar takes its own line under the name and the numbers. */}
                  <span className={`flex-1 sm:flex-none sm:w-44 min-w-0 truncate text-label-lg ${site === key ? 'text-on-surface font-semibold' : 'text-on-surface'}`}>
                    {t.short}
                    <span className="block truncate text-label-md text-on-surface-variant font-normal">{t.priceShort}</span>
                  </span>
                  <span className="order-last sm:order-none basis-full sm:basis-auto sm:flex-1 flex h-2.5 rounded-full overflow-hidden bg-surface-container gap-[2px]" aria-hidden>
                    {total > 0
                      ? parts.filter((p) => p.n > 0).map((p) => (
                          <span key={p.key} className={`${p.cls} h-full`} style={{ width: `${(p.n / total) * 100}%` }} />
                        ))
                      : <span className="h-full w-full bg-surface-container" />}
                  </span>
                  <span className="sr-only">{`${pct != null ? `${pct}% aligned. ` : ''}${tooltip}`}</span>
                  <span className="w-28 flex-shrink-0 text-right tabular-nums text-label-lg text-on-surface" aria-hidden>
                    {pct != null ? `${pct}%` : '—'}
                    <span className="block text-label-md text-on-surface-variant font-normal">
                      {counts ? (products > 0 ? `${comparable}/${products} compared` : 'nothing to compare') : !(overview && key in overview) ? 'loading…' : t.kind === 'page' ? 'not read yet' : 'no report'}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

// The problems table's filter: which side of its expected price a problem's
// live price is on (priceSide — user, 2026-11-11: "si está por debajo o por
// arriba, como para filtrar").
const PRICE_SIDES = [
  { key: 'all', label: 'All' },
  { key: 'above', label: PRICE_SIDE_LABEL.above, icon: ArrowUp, title: (store) => `On ${store} above the expected price`, empty: (store) => `No price on ${store} is above its expected price.` },
  { key: 'below', label: PRICE_SIDE_LABEL.below, icon: ArrowDown, title: (store) => `On ${store} below the expected price`, empty: (store) => `No price on ${store} is below its expected price.` },
  { key: 'none', label: PRICE_SIDE_LABEL.none, title: () => 'Nothing to compare: no promo price on the store, or no price in the PIM', empty: (store) => `Every problem on ${store} has both prices.` },
];

function PriceAlignmentCard({ canEdit, confirm, initialSite = null }) {
  const [site, setSite] = useState(initialSite && ALIGN_TARGETS[initialSite] ? initialSite : DEFAULT_WIX_SITE);
  // The side shown in the problems table. Kept when another channel is
  // picked, so "Below" can be walked store by store.
  const [side, setSide] = useState('all');
  const cfg = ALIGN_TARGETS[site];
  const money = (v) => `${cfg.symbol}${Number(v).toFixed(2)}`;
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [fixing, setFixing] = useState(null); // sku | 'all'
  const [rereading, setRereading] = useState(null); // sku | 'all' — store pages being read again
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState(null);
  const [msg, setMsg] = useState(null);
  // Latest report of EVERY channel, for the alignment overview bars.
  const [overview, setOverview] = useState(null);

  useEffect(() => {
    let active = true;
    // The channels' own reports show first; the stores read from their pages
    // (one larger read) join when they arrive.
    const load = (keys) => Promise.all(keys.map((k) => loadLatestAlignment(k).catch(() => null)))
      .then((reports) => {
        if (active) setOverview((prev) => ({ ...(prev ?? {}), ...Object.fromEntries(keys.map((k, i) => [k, reports[i]])) }));
      });
    load(ALIGN_TARGET_KEYS.filter((k) => ALIGN_TARGETS[k].kind !== 'page'))
      .then(() => load(ALIGN_TARGET_KEYS.filter((k) => ALIGN_TARGETS[k].kind === 'page')));
    return () => { active = false; };
  }, []);

  // The last saved report for the site (cron or manual run) shows instantly.
  useEffect(() => {
    let active = true;
    setLoading(true);
    setResult(null);
    setMsg(null);
    loadLatestAlignment(site)
      .then((r) => { if (active) setResult(r); })
      .catch((err) => { if (active) setMsg({ tone: 'error', text: err.message }); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [site]);

  // `run` (optional): the card of a price fix this analysis re-checks — a
  // slice of it, so one fix is one card from the push to the re-check.
  // Returns whether the analysis went through.
  async function analyze(run = null) {
    setRunning(true);
    setMsg(null);
    const own = run ? null : startTask(`Price Alignment — ${cfg.label}`, {
      detail: cfg.kind === 'page' ? 'Reading the store prices…' : `Pulling the live prices from ${cfg.label}…`,
    });
    try {
      const fresh = await runPriceAlignment(site, { task: run ?? own });
      setResult(fresh);
      setOverview((prev) => (prev ? { ...prev, [site]: fresh } : prev));
      own?.finish(alignDone(fresh));
      return true;
    } catch (err) {
      own?.fail(err);
      setMsg({ tone: 'error', text: err.message });
      return false;
    } finally {
      setRunning(false);
    }
  }

  const fixable = cfg.canFix ? (result?.problems.filter((p) => p.expected != null) ?? []) : [];

  // "Read again" (user, 2026-11-16: Wayfair had changed C233's price hours
  // after its page was read, and the list still showed the old one). An editor
  // has one problem read again from its row — or every problem of the channel,
  // with "Run fresh analysis" — and the report is then read again, so a price
  // the store put right leaves the list.
  // "Run fresh analysis" reads again the PROBLEMS and no other product (user,
  // 2026-12-03: "que realmente sí vuelva a leer todos los productos, pero
  // solamente los que están en problemas, no todos los que estén listados"),
  // and keeps asking until each one has its answer: a store read from its
  // pages has the page of each problem opened; Walmart Canada the page of the
  // problems that came from one and its own read of the others. The channels
  // that hand over every price in one answer (our stores, Best Buy, Walmart
  // USA) are pulled, as before.
  // Only the problems with a price in the PIM: a read changes nothing of the
  // others.
  // A channel that takes some prices from its store pages (`pagePrices`:
  // Walmart Canada, for a product outside every promotion) shows the page of
  // such a row too.
  const pageCol = cfg.kind === 'page' || Boolean(cfg.pagePrices);
  const canRereadRow = canEdit && pageCol;
  const canReread = canEdit && pageCol;
  const rereadable = canReread
    ? (result?.problems.filter((p) => p.expected != null && (cfg.kind !== 'page' || (p.url && p.live != null))) ?? [])
    : [];
  async function reread(list) {
    const one = list.length === 1 && list[0].url ? list[0] : null;
    const things = (n) => (cfg.kind === 'page' ? (n === 1 ? 'page' : 'pages') : (n === 1 ? 'product' : 'products'));
    setRereading(one ? one.sku : 'all');
    setMsg(null);
    const task = startTask(one ? `Read ${one.sku} again — ${cfg.label}` : `Price Alignment — ${cfg.label}`, {
      detail: one ? `Opening its page on ${cfg.short}…` : cfg.kind === 'page' ? `Opening the ${list.length} pages with a problem…` : `Reading the ${list.length} ${things(list.length)} with a problem again…`,
    });
    try {
      const r = one
        ? await rereadStorePages(site, [one.sku], { task: task.part(0, 0.9) })
        : await rereadProblems(site, list, { task: task.part(0, 0.9) });
      // Only what was read changed: a channel with a connection of its own is not pulled whole again.
      const fresh = cfg.kind === 'page' ? await runPriceAlignment(site, { task: task.part(0.9, 1) }) : await reloadAlignment(site, { task: task.part(0.9, 1) });
      setResult(fresh);
      setOverview((prev) => (prev ? { ...prev, [site]: fresh } : prev));
      const still = new Set((fresh?.problems ?? []).map((p) => p.sku));
      // Still on its way after the wait: its answer is kept when it comes.
      const slow = cfg.kind === 'page' ? 'press Reload in a few minutes' : 'the answer is read by itself within the half hour';
      let text;
      if (one) {
        const a = r.bySku[one.sku];
        text = a.state === 'read'
          ? (still.has(one.sku)
            ? `${one.sku}: ${cfg.short} still shows ${a.price != null ? money(a.price) : 'that price'}.`
            : `${one.sku}: ${cfg.short} shows ${a.price != null ? `${money(a.price)} now` : 'another price now'} — no longer a problem.`)
          : a.state === 'waiting' ? `${one.sku}: ${cfg.short} is taking longer than usual — ${slow}.`
          : a.state === 'broken' ? `${one.sku}: its ${cfg.short} link no longer opens the product, so it left the comparison.`
          : a.state === 'sign' ? `${one.sku}: the ${cfg.short} page opened without the product — its link keeps its status.`
          : `${one.sku}: ${cfg.short} gave no answer — it is tried again by itself within minutes.`;
      } else {
        const read = list.filter((p) => r.bySku[p.sku]?.state === 'read');
        const cleared = read.filter((p) => !still.has(p.sku)).length;
        text = [
          `${r.read} of ${r.asked} ${things(r.asked)} read again: ${cleared} no longer a problem, ${read.length - cleared} still off.`,
          r.waiting ? `${r.waiting} still on ${r.waiting === 1 ? 'its' : 'their'} way — ${slow}.` : null,
          r.broken ? `${r.broken === 1 ? '1 link no longer opens' : `${r.broken} links no longer open`} the product.` : null,
          r.sign ? `${r.sign} opened a page without the product.` : null,
          r.unanswered ? `${r.unanswered} without an answer — tried again by ${r.unanswered === 1 ? 'itself' : 'themselves'} within minutes.` : null,
        ].filter(Boolean).join(' ');
      }
      setMsg({ tone: 'success', text });
      task.finish(one ? text.replace(`${one.sku}: `, '') : `${r.read} of ${r.asked} read again · ${alignDone(fresh)}`);
    } catch (err) {
      task.fail(err);
      setMsg({ tone: 'error', text: err.message });
    } finally {
      setRereading(null);
    }
  }

  // Export (user, 2026-11-13: "descargar la lista con todos los datos
  // detallados"): the report on screen as an Excel — every problem whatever
  // the filter shows, every product compared, and what was left out, each row
  // with its product, promotion, price levels, stock and sales. The Excel code
  // loads on click; nothing is pulled from the store.
  const canExport = Boolean(result && !result.legacy && (result.problems.length || result.aligned?.length || result.leftOut?.length));
  async function exportList() {
    setExporting(true);
    setMsg(null);
    const task = startTask(`Price Alignment Excel — ${cfg.label}`, { detail: 'Reading the products…' });
    try {
      const { downloadAlignmentExcel } = await import('@/features/pricing/api/alignmentExcel');
      const r = await downloadAlignmentExcel(cfg, result, { task });
      task.finish(`Downloaded · ${r.problems} problem${r.problems === 1 ? '' : 's'} of ${r.compared} products${r.leftOut ? ` · ${r.leftOut} left out` : ''}`);
    } catch (err) {
      task.fail(err);
      setMsg({ tone: 'error', text: err.message });
    } finally {
      setExporting(false);
    }
  }

  // The problems table's filter only chooses the rows shown: "Fix all" still
  // pushes every fixable problem (its count and its confirmation say so).
  const sideCounts = { all: result?.problems.length ?? 0, above: 0, below: 0, none: 0 };
  for (const p of result?.problems ?? []) sideCounts[priceSide(p)] += 1;
  const shownProblems = side === 'all' ? (result?.problems ?? []) : (result?.problems ?? []).filter((p) => priceSide(p) === side);
  const problemCols = 6 + (pageCol ? 1 : 0) + (canEdit && cfg.canFix ? 1 : 0);

  // After a push the channel needs time before the analysis can see it:
  //  - Wix: the query index lags writes by ~15-30s → wait, then re-check.
  //  - Best Buy (Mirakl): offer imports are processed in the background over
  //    a few minutes → re-checking now would show the old prices, so leave
  //    the report as-is and tell the user when to re-run.
  // `task`: the fix's card — the push took its first half; the wait (counted
  // down, second by second) and the re-check fill the rest.
  async function reanalyzeAfterIndexLag(prefix, task) {
    if (cfg.kind === 'bestbuy') {
      setMsg({ tone: 'success', text: `${prefix} Best Buy applies offer updates in the background (a few minutes) — run a fresh analysis later to confirm.` });
      task.finish('Sent — Best Buy applies it within a few minutes');
      return;
    }
    setMsg({ tone: 'success', text: `${prefix} Waiting ~20s for the store index before re-checking…` });
    // One 20 s timer decides when to go on (a chain of 1 s timers is slowed to
    // one a minute in a tab hidden for a while); a second one only counts down.
    const wait = task.part(0.5, 0.7);
    await new Promise((resolve) => {
      const end = Date.now() + 20_000;
      const show = () => {
        const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
        wait.progress((20 - left) / 20, `Waiting for the store to update… ${left} s`);
      };
      show();
      const tick = setInterval(show, 1000);
      setTimeout(() => { clearInterval(tick); resolve(); }, 20_000);
    });
    const ok = await analyze(task.part(0.7, 1));
    setMsg({ tone: 'success', text: `${prefix} Analysis refreshed.` });
    if (ok) task.finish('Pushed and checked again');
    else task.fail('Pushed, but the new analysis failed — run it again.');
  }

  async function fixOne(problem) {
    const isBBPromo = cfg.kind === 'bestbuy' && problem.source === 'promo';
    const ok = await confirm({
      title: `Push ${money(problem.expected)} to ${cfg.label} for ${problem.sku}?`,
      message: isBBPromo
        ? `Keeps the offer's regular price at MAP and schedules the promo discount of ${money(problem.expected)} for the promo month (currently selling at ${money(problem.live)}). Nothing else on the offer is touched.`
        : `Updates ONLY the price on the live store (currently ${money(problem.live)}). Nothing else on the listing is touched.`,
      confirmLabel: 'Push price',
    });
    if (!ok) return;
    setFixing(problem.sku);
    setMsg(null);
    const task = startTask(`Push ${problem.sku} to ${cfg.label}`, { detail: `Pushing ${money(problem.expected)}…` });
    try {
      await pushExpectedPrice(problem.sku, problem.expected, site, problem);
      task.progress(0.5);
      await reanalyzeAfterIndexLag(`${problem.sku} → ${money(problem.expected)} pushed.`, task);
    } catch (err) {
      task.fail(err);
      setMsg({ tone: 'error', text: err.message });
    } finally {
      setFixing(null);
    }
  }

  async function fixAll() {
    const list = fixable.map((p) => `${p.sku}: ${money(p.live)} → ${money(p.expected)}${cfg.kind === 'bestbuy' && p.source === 'promo' ? ' (scheduled promo discount)' : ''}`).join('\n');
    const ok = await confirm({
      title: `Push ${fixable.length} corrected price${fixable.length === 1 ? '' : 's'} to ${cfg.label}?`,
      message: `Only prices are updated — nothing else on the listings.${cfg.kind === 'bestbuy' ? ' Promo members are pushed as a scheduled discount for the promo month (the regular price stays at MAP), so the promo ends on its own.' : ''}\n\n${list}`,
      confirmLabel: `Push ${fixable.length}`,
    });
    if (!ok) return;
    setFixing('all');
    setMsg(null);
    setProgress(null);
    // One card from the push to the re-check: the push is its first half
    // (Wix one product at a time, Best Buy one import — a moving stripe).
    const task = startTask(`Fix prices — ${cfg.label}`, {
      detail: cfg.kind === 'bestbuy' ? `Sending ${fixable.length} price${fixable.length === 1 ? '' : 's'} to Best Buy…` : `Pushing ${fixable.length} price${fixable.length === 1 ? '' : 's'}…`,
    });
    const pushing = task.part(0, 0.5);
    try {
      const r = await fixAlignment(fixable, (p) => {
        setProgress(p);
        if (p.done > 0) pushing.count(p.done, p.total, `${p.done} of ${p.total} pushed`);
      }, site);
      setProgress(null);
      if (r.failures.length) {
        setMsg({ tone: 'error', text: `${r.fixed} pushed · failed: ${r.failures.join('; ')}` });
        task.fail(`${r.fixed} pushed · ${r.failures.length} failed`);
      } else {
        await reanalyzeAfterIndexLag(`${r.fixed} price${r.fixed === 1 ? '' : 's'} pushed.`, task);
      }
    } catch (err) {
      task.fail(err);
      setMsg({ tone: 'error', text: err.message });
    } finally {
      setFixing(null);
      setProgress(null);
    }
  }

  return (
    <div className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-6 space-y-4">
      {/* Alignment overview — one 100%-stacked status bar per channel; the
          rows double as the channel selector. */}
      <AlignmentOverview overview={overview} site={site} onSelect={setSite} />

      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h2 className="text-title-md text-on-surface font-semibold">Price Alignment — {cfg.label}</h2>
          <p className="text-body-sm text-on-surface-variant mt-0.5">
            {`A price within ±${cfg.symbol}${TOLERANCE_HIGH} of an expected price of ${cfg.symbol}${TOLERANCE_FROM} or more, or ±${cfg.symbol}${TOLERANCE_LOW} under ${cfg.symbol}${TOLERANCE_FROM}, counts as aligned.`}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={exportList}
            disabled={!canExport || exporting || running}
            aria-busy={exporting}
            title={`Download this list as an Excel: every product on ${cfg.short} with its price there, the expected price and the promotion behind it, the PIM's prices, our stock and sales`}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors disabled:opacity-40"
          >
            {exporting ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Download className="w-4 h-4" aria-hidden="true" />}
            {exporting ? 'Exporting' : 'Export'}
          </button>
          {/* A store read from its pages: "Reload" shows what the check has
              read since (nothing is opened), and an editor's "Run fresh
              analysis" opens the pages of its problems again. */}
          {canReread && cfg.kind === 'page' ? (
            <>
              <button
                type="button"
                onClick={() => analyze()}
                disabled={running || rereading !== null}
                aria-busy={running}
                title="Show the latest prices the check has read (nothing is opened again)"
                className="inline-flex items-center gap-2 px-4 py-2 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors disabled:opacity-40"
              >
                {running ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="w-4 h-4" aria-hidden="true" />}
                Reload
              </button>
              <button
                type="button"
                onClick={() => (rereadable.length ? reread(rereadable) : analyze())}
                disabled={running || rereading !== null || loading}
                aria-busy={rereading === 'all'}
                title={rereadable.length
                  ? `Open again the ${cfg.short} page of ${rereadable.length === 1 ? 'the problem' : `each of the ${rereadable.length} problems`} below — no other product — and compare what it shows now`
                  : 'No problem to read again: shows the latest prices the check has read'}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-primary text-on-primary text-label-md font-semibold hover:opacity-90 transition-opacity disabled:opacity-40"
              >
                {rereading === 'all' ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Play className="w-4 h-4" aria-hidden="true" />}
                {rereading === 'all' ? 'Reading the pages…' : 'Run fresh analysis'}
              </button>
            </>
          ) : (
            // Every other channel has one button. Walmart Canada with problems:
            // those products are read again, and no other (rereadable). A
            // channel that hands over every price in one answer is pulled.
            <button
              type="button"
              onClick={() => (rereadable.length ? reread(rereadable) : analyze())}
              disabled={running || rereading !== null || (canReread && loading)}
              aria-busy={running || rereading === 'all'}
              title={cfg.kind === 'page' ? 'Show the latest prices the check has read (nothing is opened again)'
                : rereadable.length ? `Read again on ${cfg.short} ${rereadable.length === 1 ? 'the problem' : `the ${rereadable.length} problems`} below — no other product — and compare what ${rereadable.length === 1 ? 'it shows' : 'each shows'} now`
                  : undefined}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-primary text-on-primary text-label-md font-semibold hover:opacity-90 transition-opacity disabled:opacity-40"
            >
              {running || rereading === 'all' ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : cfg.kind === 'page' ? <RefreshCw className="w-4 h-4" aria-hidden="true" /> : <Play className="w-4 h-4" aria-hidden="true" />}
              {rereading === 'all' ? 'Reading the problems…' : running ? 'Analyzing…' : cfg.kind === 'page' ? 'Reload' : 'Run fresh analysis'}
            </button>
          )}
        </div>
      </div>

      {loading && (
        <p className="text-body-sm text-on-surface-variant"><Loader2 className="w-4 h-4 animate-spin inline mr-1.5 align-middle" />Loading last report…</p>
      )}
      {!loading && !result && !msg && (
        <p className="text-body-sm text-on-surface-variant">
          {cfg.kind === 'page'
            ? `No prices read on ${cfg.label} yet — the Where to Buy check reads them as it opens the links (each one within 3 days).`
            : 'No saved report yet — run the first analysis.'}
        </p>
      )}
      {result?.legacy && (
        <p className="text-body-sm rounded-lg px-3 py-2 bg-surface-container text-on-surface-variant">
          The last saved report ({new Date(result.ranAt).toLocaleString()}) predates the
          expected-price upgrade and can't be classified — run a fresh analysis.
        </p>
      )}

      {msg && (
        <p role={msg.tone === 'error' ? 'alert' : 'status'} className={`text-body-sm rounded-lg px-3 py-2 inline-flex items-center gap-2 ${msg.tone === 'error' ? 'bg-error-container/60 text-on-error-container' : 'bg-surface-container text-on-surface-variant'}`}>
          {msg.tone === 'error' ? <AlertTriangle className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
          {msg.text}
        </p>
      )}
      {progress && <p role="progressbar" aria-label="Pushing prices" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done} className="text-body-sm text-on-surface-variant">Pushing… {progress.done}/{progress.total}</p>}

      {result && !result.legacy && (
        <>
          <div className={`grid grid-cols-2 gap-3 ${cfg.promoAware ? 'sm:grid-cols-5' : 'sm:grid-cols-3'}`}>
            {alignTiles(cfg).map((t) => {
              const n = result.counts[t.key] ?? 0;
              const tone = n === 0 && t.tone !== 'ok' ? 'muted' : t.tone;
              const cls = tone === 'ok' ? 'bg-primary-container/40 text-on-surface'
                : tone === 'warn' ? 'bg-tertiary-container/50 text-on-surface'
                : tone === 'error' ? 'bg-error-container/50 text-on-surface'
                : 'bg-surface-container-low text-on-surface-variant';
              return (
                <div key={t.key} className={`rounded-xl px-4 py-3 ${cls}`}>
                  <div className="text-headline-sm font-semibold tabular-nums">{n}</div>
                  <div className="text-label-md text-on-surface-variant">{t.label}</div>
                </div>
              );
            })}
          </div>
          <p className="text-body-sm text-on-surface-variant">
            {cfg.kind === 'page'
              ? [
                  // How many products the store holds for the PIM, then how many of them were compared.
                  `${alignmentSummary(result, { page: true }).products} products with a link to the store`,
                  `${result.total} compared (a price read on the store's pages)`,
                  'expected prices as the PIM has them now',
                  result.notOnStore ? `${result.notOnStore} broken link${result.notOnStore === 1 ? '' : 's'} left out` : null,
                  result.otherProduct ? `${result.otherProduct} link${result.otherProduct === 1 ? '' : 's'} opening another product or finish left out` : null,
                  result.otherCurrency ? `${result.otherCurrency} shown in another currency left out` : null,
                  result.readBeforeChange ? `${result.readBeforeChange} read before the expected price changed (a promotion started or ended), left out until read again` : null,
                  result.soldOut ? `${result.soldOut} sold out without a price` : null,
                  result.soldOutNoStock ? `${result.soldOutNoStock} sold out on the store with none in our warehouse, left out` : null,
                  // Amazon's lost Buy Boxes: compared by the offer behind the button; only one with no new offer read is left out.
                  result.buyBoxCompared ? `${result.buyBoxCompared} of the compared without the Buy Box (the offer behind “See All Buying Options” is the price compared)` : null,
                  result.buyBoxLost ? `${result.buyBoxLost} without the Buy Box and no new offer read, left out` : null,
                  // Amazon's Buy Used: the featured offer is a used unit, and its price is the one compared.
                  result.buyUsed ? `${result.buyUsed} of the compared with a used unit as the featured offer (Buy Used: that unit's price is the one compared)` : null,
                  result.noPrice ? `${result.noPrice} read without a price` : null,
                  // Never when or how the pages are read (user, 2026-11-24: "son reglas internas del sistema").
                ].filter(Boolean).join(' · ')
              : [
                  `${alignmentSummary(result).products} products on the store`,
                  alignmentSummary(result).notCompared ? `${result.total} compared` : null,
                  // Walmart Canada's connection gives a price only through a
                  // promotion: the others are compared at the price their own
                  // page there shows.
                  result.pagePriced ? `${result.pagePriced} of them at the price their page on the store shows (not in a promotion)` : null,
                  'expected prices as the PIM has them now',
                  result.readBeforeChange ? `${result.readBeforeChange} read before the expected price changed (a promotion started or ended), left out until read again` : null,
                  result.soldOutNoStock ? `${result.soldOutNoStock} sold out on the store with none in our warehouse, left out` : null,
                  result.noPriceOnFile ? `${result.noPriceOnFile} with no price to compare, left out` : null,
                  result.notOnStore ? `${result.notOnStore} not on the store, left out` : null,
                ].filter(Boolean).join(' · ')}
          </p>

          {result.total === 0 ? (
            <p className="text-body-md text-on-surface-variant">
              {cfg.kind === 'page'
                ? `No price on ${cfg.label} could be compared yet — see what was left out above.`
                : 'No product to compare yet.'}
            </p>
          ) : result.problems.length === 0 ? (
            <p className="text-body-md text-on-surface inline-flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-primary" />
              Everything aligned — all {result.total} products are at their expected price.
            </p>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-3 flex-wrap min-w-0 max-w-full">
                  <h3 className="text-title-md text-on-surface font-medium">Problems ({result.problems.length})</h3>
                  {/* Above or below the expected price (user, 2026-11-11). "No
                      price" shows only while a problem has nothing to compare. */}
                  <div role="group" aria-label="Show the prices above or below the expected price" className="inline-flex max-w-full overflow-x-auto scrollbar-hide rounded-full bg-surface-container p-1">
                    {PRICE_SIDES.filter((s) => s.key !== 'none' || sideCounts.none > 0 || side === 'none').map((s) => (
                      <button
                        key={s.key}
                        type="button"
                        aria-pressed={side === s.key}
                        disabled={sideCounts[s.key] === 0 && side !== s.key}
                        onClick={() => setSide(s.key)}
                        title={s.title?.(cfg.short)}
                        className={`inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-label-md font-medium whitespace-nowrap transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-40 ${side === s.key ? 'bg-surface text-on-surface shadow-sm' : 'text-on-surface-variant enabled:hover:text-on-surface'}`}
                      >
                        {s.icon && <s.icon className="w-3.5 h-3.5" aria-hidden="true" />}
                        {s.label}
                        {/* The count keeps the segment's own gray, as on a
                            promotion's Canada / USA tabs. */}
                        <span className={`tabular-nums ${side === s.key ? 'text-on-surface-variant' : ''}`}>{sideCounts[s.key]}</span>
                      </button>
                    ))}
                  </div>
                </div>
                {canEdit && fixable.length > 0 && (
                  <button
                    type="button"
                    onClick={fixAll}
                    disabled={fixing !== null}
                    aria-busy={fixing === 'all'}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors disabled:opacity-40"
                  >
                    {fixing === 'all' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                    Fix all — push {fixable.length}
                  </button>
                )}
              </div>
              {/* Inner scroll + sticky header (bg on each th — that's the
                  element that sticks). data-lenis-prevent per the AppShell
                  Lenis gotcha. Focusable like the promotion's table: with a
                  filter that shows no row it holds no link to reach it by. */}
              <div className="relative overflow-auto max-h-[65vh] rounded-xl border border-outline-variant" data-lenis-prevent tabIndex={0}>
                <table className="w-full text-body-sm">
                  <thead>
                    <tr className="text-on-surface-variant text-label-md">
                      <th className="sticky top-0 z-10 bg-surface-container-low border-b border-outline-variant text-left px-4 py-2.5 font-medium">SKU</th>
                      <th className="sticky top-0 z-10 bg-surface-container-low border-b border-outline-variant text-right px-4 py-2.5 font-medium">On {cfg.short}</th>
                      <th className="sticky top-0 z-10 bg-surface-container-low border-b border-outline-variant text-right px-4 py-2.5 font-medium">Expected</th>
                      <th className="sticky top-0 z-10 bg-surface-container-low border-b border-outline-variant text-left px-4 py-2.5 font-medium">Source</th>
                      <th className="sticky top-0 z-10 bg-surface-container-low border-b border-outline-variant text-right px-4 py-2.5 font-medium">Δ</th>
                      <th className="sticky top-0 z-10 bg-surface-container-low border-b border-outline-variant pl-0 pr-4 py-2.5"><span className="sr-only">Above or below the expected price</span></th>
                      {pageCol && <th className="sticky top-0 z-10 bg-surface-container-low border-b border-outline-variant text-left px-4 py-2.5 font-medium">Page</th>}
                      {canEdit && cfg.canFix && <th className="sticky top-0 z-10 bg-surface-container-low border-b border-outline-variant px-4 py-2.5"><span className="sr-only">Actions</span></th>}
                    </tr>
                  </thead>
                  <tbody>
                    {shownProblems.length === 0 && (
                      <tr>
                        <td colSpan={problemCols} className="px-4 py-6 text-center text-on-surface-variant">
                          {PRICE_SIDES.find((s) => s.key === side)?.empty?.(cfg.short)}
                        </td>
                      </tr>
                    )}
                    {shownProblems.map((p) => (
                      <tr key={p.sku} className="border-t border-outline-variant/40 odd:bg-surface-container-low/30">
                        <td className="px-4 py-2">
                          <Link to={`/catalog/${p.sku}`} className="font-mono text-on-surface hover:text-primary hover:underline">{p.sku}</Link>
                        </td>
                        <td className="px-4 py-2 text-right tabular-nums text-on-surface">{p.live != null ? money(p.live) : (p.status === 'promo_missing' ? 'No promo' : '—')}</td>
                        <td className="px-4 py-2 text-right tabular-nums font-semibold text-on-surface">{p.expected != null ? money(p.expected) : '—'}</td>
                        <td className="px-4 py-2">
                          {p.expected != null ? (
                            <span className={`px-2 py-0.5 rounded-full text-label-md font-medium ${p.source === 'promo' ? 'bg-tertiary-container/60 text-on-tertiary-container' : 'bg-surface-container text-on-surface-variant'}`}>
                              {p.source === 'promo'
                                ? (p.promo_kind && p.promo_kind !== 'monthly' ? PROMOTION_KINDS[p.promo_kind] ?? 'Promo' : 'Promo')
                                : (cfg.priceField.startsWith('map') ? 'MAP' : 'MSRP')}
                            </span>
                          ) : (
                            <span className="text-on-surface-variant">{STATUS_TEXT[p.status]}</span>
                          )}
                        </td>
                        <td className="px-4 py-2 text-right tabular-nums text-on-surface-variant">
                          {p.live != null && p.expected != null ? `${p.live > p.expected ? '+' : '−'}${money(Math.abs(p.live - p.expected))}` : '—'}
                        </td>
                        {/* Below the expected price is the one in red: a store
                            selling under MAP. */}
                        <td className="pl-0 pr-4 py-2 whitespace-nowrap">
                          {priceSide(p) === 'above' && (
                            <span className="inline-flex items-center align-middle gap-1 text-label-md font-medium text-on-surface-variant">
                              <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />Above
                            </span>
                          )}
                          {priceSide(p) === 'below' && (
                            <span className="inline-flex items-center align-middle gap-1 text-label-md font-medium text-error">
                              <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />Below
                            </span>
                          )}
                        </td>
                        {pageCol && (
                          <td className="px-4 py-2 whitespace-nowrap">
                            {p.url ? (
                              <a href={p.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary underline underline-offset-2">
                                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                                Open
                                <span className="sr-only"> the {cfg.short} page of {p.sku}</span>
                              </a>
                            ) : '—'}
                            {/* Read again: this page, now (editors). */}
                            {canRereadRow && p.url && p.live != null && p.expected != null && (
                              <button
                                type="button"
                                onClick={() => reread([p])}
                                disabled={rereading !== null || running}
                                aria-busy={rereading === p.sku}
                                aria-label={`Read the ${cfg.short} page of ${p.sku} again`}
                                title="Read this page again now"
                                className="ml-1.5 inline-flex align-middle p-[5px] rounded-full text-on-surface-variant hover:text-on-surface hover:bg-surface-container transition-colors disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                              >
                                {rereading === p.sku ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />}
                              </button>
                            )}
                            {p.unconfirmed && (
                              <span className="ml-2 px-1.5 py-0.5 rounded text-label-md bg-surface-container text-on-surface-variant" title="The page names no model the PIM can match to this SKU">SKU not confirmed</span>
                            )}
                            {p.in_stock === false && (
                              <span className="ml-2 px-1.5 py-0.5 rounded text-label-md bg-surface-container text-on-surface-variant">Sold out</span>
                            )}
                            {p.buy_box?.lost && (
                              <span
                                className="ml-2 px-1.5 py-0.5 rounded text-label-md bg-surface-container text-on-surface-variant whitespace-nowrap"
                                title={`${cfg.short} shows no featured offer: the price is the offer's behind “See All Buying Options”${p.buy_box.seller ? `, sold by ${p.buy_box.seller}` : ''}`}
                              >
                                Buy Box lost
                              </span>
                            )}
                            {p.buy_box?.used && (
                              <span
                                className="ml-2 px-1.5 py-0.5 rounded text-label-md bg-surface-container text-on-surface-variant whitespace-nowrap"
                                title={`${cfg.short} features a used unit: the price is that unit's (${usedOfferText(p.buy_box)})`}
                              >
                                Buy Used
                              </span>
                            )}
                            {p.page_note && (
                              <span className="ml-2 px-1.5 py-0.5 rounded text-label-md bg-tertiary-container/60 text-on-tertiary-container" title={p.page_note}>
                                {/coupon|cart/i.test(p.page_note) ? 'Lower in cart' : /open box|used|refurbished/i.test(p.page_note) ? 'Not new' : 'Note'}
                                <span className="sr-only">: {p.page_note}</span>
                              </span>
                            )}
                          </td>
                        )}
                        {canEdit && cfg.canFix && (
                          <td className="px-4 py-2 text-right">
                            {cfg.canFix && p.expected != null && (
                              <button
                                type="button"
                                onClick={() => fixOne(p)}
                                disabled={fixing !== null}
                                aria-busy={fixing === p.sku}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-label-md font-medium text-primary hover:bg-primary-container/50 transition-colors disabled:opacity-40"
                              >
                                {fixing === p.sku ? <Loader2 className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
                                Push<span className="sr-only"> {p.sku}</span>
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <BuyBoxLostList
            cfg={cfg}
            money={money}
            entries={[
              ...(result.problems ?? []).filter((p) => p.buy_box?.lost).map((p) => ({ sku: p.sku, url: p.url, offers: p.buy_box.offers, expected: p.expected, verdict: priceSide(p) })),
              ...(result.aligned ?? []).filter((p) => p.buy_box?.lost).map((p) => ({ sku: p.sku, url: p.url, offers: p.buy_box.offers, expected: p.expected, verdict: 'ok' })),
              ...(result.leftOut ?? []).filter((e) => e.reason === 'buy_box_lost').map((e) => ({ ...e, verdict: 'left' })),
            ]}
          />

          <BuyUsedList
            cfg={cfg}
            money={money}
            entries={[
              ...(result.problems ?? []).filter((p) => p.buy_box?.used).map((p) => ({ sku: p.sku, url: p.url, live: p.live, used: p.buy_box, expected: p.expected, verdict: priceSide(p) })),
              ...(result.aligned ?? []).filter((p) => p.buy_box?.used).map((p) => ({ sku: p.sku, url: p.url, live: p.live, used: p.buy_box, expected: p.expected, verdict: 'ok' })),
            ]}
          />
        </>
      )}
    </div>
  );
}

// Amazon's lost Buy Boxes (user, 2026-12-03: a page with no featured offer is
// a lost Buy Box, and the offers behind "See All Buying Options" are to be
// seen). Each is compared like any other price — the new offer behind the
// button against what the PIM expects ("se está comparando igual como los
// demás precios, ¿sí?" — "Sí, hazlo") — so it is in the tiles and, when it is
// off, among the problems. This list says which products they are, what each
// offer behind the button costs and who sells it, and how it compares.
const BOX_VERDICT = {
  ok: { label: 'At the expected price', cls: 'text-success', Icon: CheckCircle2 },
  below: { label: 'Below', cls: 'text-error', Icon: ArrowDown },
  above: { label: 'Above', cls: 'text-on-surface-variant', Icon: ArrowUp },
  none: { label: 'No price in the PIM', cls: 'text-on-surface-variant', Icon: null },
  left: { label: 'Not compared', cls: 'text-on-surface-variant', Icon: null },
};
function BuyBoxLostList({ cfg, entries, money }) {
  if (!entries.length) return null;
  const currency = cfg.market === 'us' ? 'USD' : 'CAD';
  const rows = [...entries].sort((a, b) => a.sku.localeCompare(b.sku));
  const th = 'sticky top-0 z-10 bg-surface-container-low border-b border-outline-variant px-4 py-2.5 font-medium';
  return (
    <div className="space-y-2">
      <div>
        <h3 className="text-title-md text-on-surface font-medium">Buy Box lost ({rows.length})</h3>
        <p className="text-body-sm text-on-surface-variant mt-0.5">
          {cfg.short} shows no featured offer for these products: a shopper has to open “See All Buying Options”. The new offer behind the button is compared with the expected price, like any other price.
        </p>
      </div>
      <div className="relative overflow-auto max-h-[50vh] rounded-xl border border-outline-variant" data-lenis-prevent tabIndex={0}>
        <table className="w-full text-body-sm">
          <thead>
            <tr className="text-on-surface-variant text-label-md">
              <th className={`${th} text-left`}>SKU</th>
              <th className={`${th} text-left`}>Offers behind the button</th>
              <th className={`${th} text-right`}>Expected</th>
              <th className={`${th} text-left`}>Compared</th>
              <th className={`${th} text-left`}>Page</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((e) => {
              const offers = buyBoxOffers({ offers: e.offers });
              const verdict = BOX_VERDICT[e.verdict] ?? BOX_VERDICT.left;
              return (
                <tr key={e.sku} className="border-t border-outline-variant/40 odd:bg-surface-container-low/30 align-top">
                  <td className="px-4 py-2">
                    <Link to={`/catalog/${e.sku}`} className="inline-block py-[3px] -my-[3px] font-mono text-on-surface hover:text-primary hover:underline">{e.sku}</Link>
                  </td>
                  <td className="px-4 py-2 text-on-surface">
                    {offers.length
                      ? (
                        <ul className="space-y-0.5">
                          {offers.map((o, i) => (
                            <li key={i} className="tabular-nums">
                              {offerText(o, currency)}
                              {o.seller && !isOwnSeller(o.seller) && <span className="ml-2 px-1.5 py-0.5 rounded text-label-md bg-tertiary-container/60 text-on-tertiary-container">Another seller</span>}
                            </li>
                          ))}
                        </ul>
                      )
                      : <span className="text-on-surface-variant">The offers could not be read yet</span>}
                  </td>
                  <td className="px-4 py-2 text-right tabular-nums font-semibold text-on-surface whitespace-nowrap">{e.expected != null ? money(e.expected) : '—'}</td>
                  <td className="px-4 py-2 whitespace-nowrap">
                    <span className={`inline-flex items-center gap-1 text-label-md font-medium ${verdict.cls}`}>
                      {verdict.Icon && <verdict.Icon className="w-3.5 h-3.5" aria-hidden="true" />}
                      {verdict.label}
                    </span>
                  </td>
                  <td className="px-4 py-2 whitespace-nowrap">
                    {e.url ? (
                      <a href={e.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary underline underline-offset-2">
                        <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                        Open
                        <span className="sr-only"> the {cfg.short} page of {e.sku}</span>
                      </a>
                    ) : '—'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// Amazon's Buy Used (user, 2026-12-03: "hay otra situación, y es el buy used …
// eso es otro estatus como el buy box, pero ese estatus normalmente son
// productos que están por debajo del precio. De igual manera deberían marcarse
// como problemas, pero también debería hacerse el flag de que son buy used").
// The page features a used unit — most often Warehouse Deals' — so the price
// it shows is that unit's. It is compared like any other price, so it is in the
// tiles and, when it is off, among the problems with its mark; this list says
// which products they are, what the unit is and who sells it.
function BuyUsedList({ cfg, entries, money }) {
  if (!entries.length) return null;
  const rows = [...entries].sort((a, b) => a.sku.localeCompare(b.sku));
  const th = 'sticky top-0 z-10 bg-surface-container-low border-b border-outline-variant px-4 py-2.5 font-medium';
  return (
    <div className="space-y-2">
      <div>
        <h3 className="text-title-md text-on-surface font-medium">Buy Used ({rows.length})</h3>
        <p className="text-body-sm text-on-surface-variant mt-0.5">
          {cfg.short} features a used unit for these products — its “Buy Used” box — so the price the page shows is that unit’s. It is compared with the expected price, like any other price.
        </p>
      </div>
      <div className="relative overflow-auto max-h-[50vh] rounded-xl border border-outline-variant" data-lenis-prevent tabIndex={0}>
        <table className="w-full text-body-sm">
          <thead>
            <tr className="text-on-surface-variant text-label-md">
              <th className={`${th} text-left`}>SKU</th>
              <th className={`${th} text-right`}>Used price</th>
              <th className={`${th} text-left`}>The used unit</th>
              <th className={`${th} text-right`}>Expected</th>
              <th className={`${th} text-left`}>Compared</th>
              <th className={`${th} text-left`}>Page</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((e) => {
              const verdict = BOX_VERDICT[e.verdict] ?? BOX_VERDICT.left;
              return (
                <tr key={e.sku} className="border-t border-outline-variant/40 odd:bg-surface-container-low/30 align-top">
                  <td className="px-4 py-2">
                    <Link to={`/catalog/${e.sku}`} className="inline-block py-[3px] -my-[3px] font-mono text-on-surface hover:text-primary hover:underline">{e.sku}</Link>
                  </td>
                  <td className="px-4 py-2 text-right tabular-nums text-on-surface whitespace-nowrap">{e.live != null ? money(e.live) : '—'}</td>
                  <td className="px-4 py-2 text-on-surface">{usedOfferText(e.used)}</td>
                  <td className="px-4 py-2 text-right tabular-nums font-semibold text-on-surface whitespace-nowrap">{e.expected != null ? money(e.expected) : '—'}</td>
                  <td className="px-4 py-2 whitespace-nowrap">
                    <span className={`inline-flex items-center gap-1 text-label-md font-medium ${verdict.cls}`}>
                      {verdict.Icon && <verdict.Icon className="w-3.5 h-3.5" aria-hidden="true" />}
                      {verdict.label}
                    </span>
                  </td>
                  <td className="px-4 py-2 whitespace-nowrap">
                    {e.url ? (
                      <a href={e.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary underline underline-offset-2">
                        <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                        Open
                        <span className="sr-only"> the {cfg.short} page of {e.sku}</span>
                      </a>
                    ) : '—'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ============================== Portals ==============================

// The marketplaces a flash deal / special event goes to: one chip per
// channel, a row per market. Used by the new-promotion form and by the card
// to change them later.
function PortalPicker({ value, onChange, kind }) {
  // A Stylish event goes only to the Stylish stores (user, 2026-11-09): picking
  // one switches every other portal off, and the reverse. The two stores can
  // go together.
  const isStylish = (key) => STYLISH_CHANNELS.includes(key);
  const stylishOn = value.some(isStylish);
  const othersOn = value.some((key) => !isStylish(key));
  const offers = kind === 'special';
  return (
    <div className="space-y-2">
      {['ca', 'us'].map((m) => (
        <div key={m} role="group" aria-label={m === 'ca' ? 'Canada' : 'USA'} className="flex items-center gap-1.5 flex-wrap">
          <span className="w-14 text-label-md text-on-surface-variant">{m === 'ca' ? 'Canada' : 'USA'}</span>
          {PROMO_CHANNELS.filter((ch) => ch.market === m && (!ch.kinds || ch.kinds.includes(kind))).map((ch) => {
            const on = value.includes(ch.key);
            const blocked = !on && (isStylish(ch.key) ? othersOn : stylishOn);
            return (
              <button
                key={ch.key}
                type="button"
                aria-pressed={on}
                disabled={blocked}
                onClick={() => onChange(on ? value.filter((k) => k !== ch.key) : [...value, ch.key])}
                className={`px-3 py-1 rounded-full text-label-md border transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${on ? 'bg-primary text-on-primary border-primary' : 'bg-surface border-outline-variant text-on-surface enabled:hover:bg-surface-container-low'}`}
              >
                {ch.label}
              </button>
            );
          })}
        </div>
      ))}
      {offers && stylishOn && <p className="text-body-sm text-on-surface-variant">An event for the Stylish stores goes only to them, so the other portals are off.</p>}
      {offers && othersOn && <p className="text-body-sm text-on-surface-variant">The Stylish stores go in an event of their own, so they are off while another portal is picked.</p>}
    </div>
  );
}

// On the card: the portals a flash deal / special event goes to, editable
// after creation (to add a marketplace later, for instance).
function PromoPortals({ promo, canEdit, onChanged }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(promo.marketplaces ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const label = (key) => PROMO_CHANNELS.find((ch) => ch.key === key)?.label ?? key;

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await updatePromotionMarketplaces(promo, value);
      setEditing(false);
      onChanged?.();
      // A Sinks Direct store added or taken off: its prices follow now.
      if (goesToSinksDirect(promo) || goesToSinksDirect({ ...promo, marketplaces: value })) sendDealsNow(promo.name);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (editing) {
    return (
      <div className="space-y-2 text-body-sm">
        <span className="text-label-lg text-on-surface-variant">Portals</span>
        <PortalPicker value={value} onChange={setValue} kind={promo.kind} />
        <span className="inline-flex items-center gap-3">
          <button type="button" onClick={save} disabled={busy || !value.length} className="px-3 py-1.5 rounded-full bg-primary text-on-primary text-label-md font-semibold disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button>
          <button type="button" onClick={() => { setValue(promo.marketplaces ?? []); setEditing(false); setError(null); }} disabled={busy} className="text-label-md font-medium text-on-surface-variant hover:underline">Cancel</button>
          {error && <span role="alert" className="text-error">{error}</span>}
        </span>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2 flex-wrap text-body-sm">
      <span className="text-label-lg text-on-surface-variant">Portals</span>
      {(promo.marketplaces ?? []).map((key) => (
        <span key={key} className="px-2 py-0.5 rounded-full bg-surface-container text-on-surface">{label(key)}</span>
      ))}
      {canEdit && <button type="button" onClick={() => setEditing(true)} className="text-label-md font-medium text-primary hover:underline">Change portals</button>}
    </div>
  );
}

// ============================== New promotion ==============================

function NewPromotionForm({ onClose, onCreated, kind = 'monthly' }) {
  const now = new Date();
  const defaultPeriod = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const monthly = kind === 'monthly';
  const [name, setName] = useState('');
  const [month, setMonth] = useState(defaultPeriod);
  // Dates: the market calendar of the month (monthly default) or custom
  // first/last days — always custom for flash deals and special events.
  const [customDates, setCustomDates] = useState(!monthly);
  const [startsOn, setStartsOn] = useState('');
  const [endsOn, setEndsOn] = useState('');
  // 'file' | 'paste'. A monthly promotion opens on its files; a peak season
  // event on the SKU box it always had, with the files one press away.
  const [mode, setMode] = useState(monthly ? 'file' : 'paste');
  const [portals, setPortals] = useState([]); // PROMO_CHANNELS keys — flash deals and special events go to the portals picked here
  const [stylish, setStylish] = useState(emptyStylishDraft); // the Stylish stores' discount, when the event goes to one
  const stylishStores = useMemo(() => stylishMarkets(portals), [portals]);
  // A peak season event takes a price file per country, like the monthly
  // promotion (user, 2026-11-13: "subir template al igual que en Monthly
  // dentro de Peak Season Events y que el sistema respete los precios que se
  // suban"): the file's prices ARE the event's, the Purple level only fills
  // what a row leaves empty. Not an event for the Stylish stores — those take
  // their own discount on the MSRP.
  const takesFiles = monthly || (kind === 'special' && stylishStores.length === 0);
  const fileMode = takesFiles && mode === 'file';
  // One list per country (its file, or a monthly promotion's pasted list)
  // instead of the one SKU box of a deal.
  const perMarket = monthly || fileMode;
  const [text, setText] = useState('');
  // One file per market — memberships differ, so each market has its own
  // template and slot. Either alone is enough to create the promotion.
  const [files, setFiles] = useState({ ca: null, us: null }); // {rows, summary}
  // A monthly promotion's pasted lists, one per market like the files (user,
  // 2026-11-11: a single box gave no way to pick the country and put the
  // same products on both lists).
  const [pasted, setPasted] = useState({ ca: '', us: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  // Every kind takes a plain SKU list: prices come from the product's level
  // for that kind (KIND_LEVEL: Orange for a monthly promotion or a flash
  // deal, Purple for a special event), so nothing else is asked.
  const skuList = useMemo(() => parseSkuList(text), [text]);
  const pasteLists = useMemo(() => ({ ca: parseSkuList(pasted.ca), us: parseSkuList(pasted.us) }), [pasted]);

  // A file is taken only whole (user, 2026-11-11): the other country's file, a
  // price that cannot be read, a SKU on two rows, a promo price above the
  // regular MAP or a promo cost that is not under the promo price refuse it,
  // and the message names the rows to fix. What is only worth a look (a price
  // that lowers nothing, more than 40 % off, rows left out) stays with the
  // file as `check` and shows under it.
  async function handleFile(market, file) {
    setError(null);
    setFiles((f) => ({ ...f, [market]: null }));
    if (!file) return;
    const label = market === 'us' ? 'USA' : 'Canada';
    try {
      const res = await parsePromoFile(file);
      if (!res.matchedColumns.some((c) => MARKET_FIELDS[market].includes(c))) {
        throw new Error(`${file.name} has no ${label} price columns — it looks like the ${market === 'us' ? 'Canada' : 'USA'} file. Use the ${label} template of this box.`);
      }
      const refuse = (problems) => new Error(`The ${label} file was not loaded — fix ${problems.length === 1 ? 'this' : 'these'} and choose it again: ${joinProblems(problems)}`);
      if (res.problems.length) throw refuse(res.problems);
      const products = await loadCheckProducts(res.rows.map((r) => r.sku));
      const check = checkMarketList({
        rows: res.rows.map((r) => ({ sku: r.sku, price: market === 'us' ? r.promo_price_usd : r.promo_price_cad, costs: r.promo_costs })),
        market,
        kind,
        levelFields: LEVEL_FIELDS[KIND_LEVEL[kind]],
        products,
      });
      if (check.errors.length) throw refuse(check.errors);
      const cols = res.matchedColumns.filter((c) => c !== 'sku').length;
      const summary = `${file.name} — ${res.rows.length} SKUs · ${cols} price column${cols === 1 ? '' : 's'}` +
        (res.unknownHeaders.length ? ` · ignored: ${res.unknownHeaders.join(', ')}` : '');
      setFiles((f) => ({ ...f, [market]: { rows: res.rows, summary, check, emptySkus: res.emptySkus } }));
    } catch (err) {
      setError(err.message);
    }
  }

  // Each market's list is the SKUs of its own file (rule 2026-09-30: the USA
  // and the Canada promotions are independent); `markets` carries which file
  // a SKU came from, and each file only contributes its own market's price.
  const mergedFileRows = useMemo(() => {
    const bySku = new Map();
    for (const [market, part] of [['ca', files.ca], ['us', files.us]]) {
      for (const r of part?.rows ?? []) {
        const prev = bySku.get(r.sku);
        bySku.set(r.sku, {
          sku: r.sku,
          markets: [...new Set([...(prev?.markets ?? []), market])],
          promo_price_cad: market === 'ca' ? r.promo_price_cad ?? null : prev?.promo_price_cad ?? null,
          promo_price_usd: market === 'us' ? r.promo_price_usd ?? null : prev?.promo_price_usd ?? null,
          promo_costs: { ...(prev?.promo_costs ?? {}), ...(r.promo_costs ?? {}) },
        });
      }
    }
    return [...bySku.values()];
  }, [files]);
  // Each file's list, and the promo price it gives each product (null = none:
  // the level's).
  const fileLists = useMemo(() => ({ ca: (files.ca?.rows ?? []).map((r) => r.sku), us: (files.us?.rows ?? []).map((r) => r.sku) }), [files]);
  const fileGiven = useMemo(() => ({
    ca: new Map((files.ca?.rows ?? []).map((r) => [r.sku, r.promo_price_cad ?? null])),
    us: new Map((files.us?.rows ?? []).map((r) => [r.sku, r.promo_price_usd ?? null])),
  }), [files]);

  // The pasted lists in the files' shape: each SKU with the markets whose
  // list names it and no price of its own (everything comes from the level).
  const mergedPasteRows = useMemo(() => {
    const bySku = new Map();
    for (const market of ['ca', 'us']) {
      for (const sku of pasteLists[market].skus) {
        bySku.set(sku, { sku, markets: [...(bySku.get(sku)?.markets ?? []), market], promo_price_cad: null, promo_price_usd: null, promo_costs: {} });
      }
    }
    return [...bySku.values()];
  }, [pasteLists]);

  async function handleCreate() {
    setBusy(true);
    setError(null);
    let task = null;
    try {
      if (customDates && (!startsOn || !endsOn)) throw new Error('Pick both the first and the last day, or switch back to the month calendar.');
      if (customDates && endsOn < startsOn) throw new Error('The end date is before the start date.');
      // Never before today (user, 2026-11-20): the days picked, or the month of a monthly promotion on its calendar.
      const past = customDates ? pastDaysProblem(startsOn, endsOn) : monthly ? pastMonthProblem(`${month}-01`) : null;
      if (past) throw new Error(past);
      // Flash deals and special events belong to the month they start in.
      const period = monthly ? `${month}-01` : `${startsOn.slice(0, 7)}-01`;
      const payload = {
        kind,
        name: name.trim() || (monthly ? `${monthLabel(month)} promotion` : `${PROMOTION_KINDS[kind]} ${startsOn}`),
        period,
        starts_on: customDates ? startsOn : null,
        ends_on: customDates ? endsOn : null,
      };
      // A price file gives each market its list (rule 2026-09-30); Canada
      // takes the file's prices over Orange, the USA Orange over the file
      // (monthly rule 2026-10-02, applied by the database). A pasted SKU list
      // takes everything from the level — one list per market too. A peak
      // season event from files: the file's prices first on both markets, and
      // the portals it goes to.
      const fromFile = fileMode;
      const fromPaste = monthly && mode === 'paste';
      let stylishDiscount = null;
      if (stylishStores.length) {
        const built = buildStylishDiscount(stylish, stylishStores);
        if (built.error) throw new Error(built.error);
        stylishDiscount = built.discount;
        await checkStylishDiscount(stylishDiscount);
      }
      task = startTask(`Create ${KIND_NOUN[kind]}`, { detail: fromFile || fromPaste ? 'Checking the SKUs against the PIM…' : `Reading the ${levelLabel(KIND_LEVEL[kind])} prices…` });
      // A deal for Sinks Direct that runs today goes on the store at once: the
      // same card goes on with it (a later one goes up by itself on its day).
      const toStoresNow = !monthly && goesToSinksDirect({ kind, marketplaces: portals }) && startsOn <= etToday();
      const res = fromFile
        ? await createPromotionFromFile({ ...payload, rows: mergedFileRows, marketplaces: monthly ? [] : portals, task: toStoresNow ? task.part(0, 0.3) : task })
        : fromPaste
          ? await createPromotionFromFile({ ...payload, rows: mergedPasteRows, source: 'list', task })
          : await createPromotionFromLevels({ ...payload, skus: [...new Set([...skuList.skus, ...stylishPricedSkus(stylishDiscount)])], marketplaces: monthly ? [] : portals, stylish_discount: stylishDiscount, task: toStoresNow ? task.part(0, 0.3) : task });
      // What the person should know once the form is gone: it goes to the
      // page, since this form closes on success.
      const notes = [];
      if (res.counts) notes.push(`Canada ${res.counts.ca} product${res.counts.ca === 1 ? '' : 's'}, USA ${res.counts.us}`);
      if (res.notInPim.length) notes.push(`Not in the PIM (skipped): ${res.notInPim.join(', ')}`);
      // An event for the Stylish stores takes no level price: it discounts the MSRP.
      if (res.noLevel?.length && !stylishStores.length) notes.push(`No ${levelLabel(KIND_LEVEL[kind])} price in the PIM: ${res.noLevel.join(', ')}`);
      for (const m of ['ca', 'us']) {
        if (priceNow?.none[m].length) notes.push(`No ${levelLabel(KIND_LEVEL[kind])} price in ${m === 'ca' ? 'CAD' : 'USD'}, so no promotion price in ${m === 'ca' ? 'Canada' : 'the USA'}: ${priceNow.none[m].join(', ')}`);
      }
      const created = `Created · ${res.added} SKU${res.added === 1 ? '' : 's'}`;
      if (toStoresNow) sendDealsNow(payload.name, { task, from: 0.3, done: created });
      else task.finish(created);
      onCreated(res.promotion, notes.length > (res.counts ? 1 : 0) ? `Created "${payload.name}" — ${notes.join(' · ')}` : null);
    } catch (err) {
      task?.fail(err);
      setError(err.message);
      setBusy(false);
    }
  }

  const hasList = monthly
    ? (mode === 'file' ? mergedFileRows.length > 0 : mergedPasteRows.length > 0)
    : fileMode
      ? mergedFileRows.length > 0 && portals.length > 0
      : (skuList.skus.length > 0 || draftHasPrices(stylish, stylishStores)) && portals.length > 0;

  // Rule (Jessica, 2026-09-22): a product already in the monthly promotion on
  // those days makes no sense in a flash deal — warn before creating. Only
  // where the deal really adds nothing: its price on a portal picked is not
  // under the monthly promotion's in that country. A peak season event at
  // Purple lowers a product the monthly promotion has at Orange, and the
  // warning used to name it too (user, 2026-11-12: "¿por qué sale ese mensaje?").
  // The Stylish stores take no monthly promotion, so they have nothing to repeat.
  const [overlap, setOverlap] = useState(null);
  useEffect(() => {
    if (monthly || !startsOn || !endsOn) { setOverlap(null); return undefined; }
    // An event from files: each country's own list, at the price its file gives.
    const skus = fileMode ? [...new Set([...fileLists.ca, ...fileLists.us])] : skuList.skus;
    const channels = portals.map((key) => PROMO_CHANNELS.find((ch) => ch.key === key)).filter((ch) => ch && !STYLISH_CHANNELS.includes(ch.key));
    if (!skus.length || !channels.length) { setOverlap(null); return undefined; }
    let active = true;
    Promise.all([monthlyOverlap(startsOn, endsOn, skus), loadCheckProducts(skus)])
      .then(([found, products]) => {
        if (!active) return;
        const same = new Set();
        for (const row of found.rows) {
          if (fileMode && !fileGiven[row.market].has(row.sku)) continue; // not on that country's list
          for (const ch of channels) {
            if (ch.market !== row.market) continue;
            const field = LEVEL_FIELDS[promotionLevel({ kind }, ch)]?.[row.market === 'us' ? 'promo_price_usd' : 'promo_price_cad'];
            const dealPrice = Number((fileMode ? fileGiven[row.market].get(row.sku) : null) ?? products.get(row.sku)?.[field]);
            // No price of the deal's level: said by the list's own check, not here.
            if (dealPrice > 0 && row.price != null && dealPrice >= Number(row.price)) same.add(row.sku);
          }
        }
        setOverlap({ promotion: found.promotion, skus: [...same].sort() });
      })
      .catch(() => {});
    return () => { active = false; };
  }, [monthly, startsOn, endsOn, skuList.skus, portals, kind, fileMode, fileLists, fileGiven]);

  // Stock check (user idea 2026-09-29): products with 0 units in a market the
  // promotion reaches (a monthly promotion both, a flash deal / special event
  // the markets of its portals) are flagged before it is created — a warning,
  // not a block. "Not tracked" (no stock row) is not 0 and is not flagged.
  const stockMarkets = useMemo(() => promoMarkets({ kind, marketplaces: monthly ? [] : portals }), [kind, monthly, portals]);
  // What each market's list will hold: its own file or pasted list (a
  // monthly promotion), or the one SKU list on the portals' markets. Each
  // market is checked on its own list only.
  const marketSkus = useMemo(() => {
    if (!perMarket) return Object.fromEntries(stockMarkets.map((m) => [m, skuList.skus]));
    if (mode === 'file') return fileLists;
    return { ca: pasteLists.ca.skus, us: pasteLists.us.skus };
  }, [perMarket, mode, fileLists, pasteLists, skuList.skus, stockMarkets]);
  const stockSkus = useMemo(() => [...new Set(stockMarkets.flatMap((m) => marketSkus[m] ?? []))], [stockMarkets, marketSkus]);
  const [zeroStock, setZeroStock] = useState(null); // { key, ca: [skus], us: [skus] }
  const stockKey = stockMarkets.map((m) => `${m}:${(marketSkus[m] ?? []).join(',')}`).join('|');
  useEffect(() => {
    if (!stockSkus.length) return undefined;
    let active = true;
    const timer = setTimeout(() => {
      getStockFor(stockSkus).then((stock) => {
        if (!active) return;
        const zero = { key: stockKey };
        for (const m of stockMarkets) zero[m] = (marketSkus[m] ?? []).filter((s) => stock[m]?.[s] && Number(stock[m][s].available) <= 0);
        // when more of each reaches the warehouse ("arrives Dec 31"), where units are on their way
        zero.arrival = Object.fromEntries(stockMarkets.map((m) => [m, Object.fromEntries(zero[m].map((s) => [s, arrivalText(stock[m][s])]))]));
        setZeroStock(zero);
      }).catch(() => {});
    }, 400);
    return () => { active = false; clearTimeout(timer); };
  }, [stockKey, stockSkus, stockMarkets, marketSkus]);
  const zeroNow = zeroStock?.key === stockKey && stockSkus.length ? stockMarkets.filter((m) => zeroStock[m]?.length) : [];

  // Price check of a monthly promotion, before it is created (2026-11-11: a
  // pasted list put 71 products on the USA list, 31 of them with no Orange
  // price in USD, and nothing said so): the SKUs the PIM does not have, and
  // per market the ones that will have no promotion price — none in the
  // file and none on the level. A warning, never a block.
  const levelFields = LEVEL_FIELDS[KIND_LEVEL[kind]];
  const [priceCheck, setPriceCheck] = useState(null); // { key, notInPim: [skus], none: { ca: [skus], us: [skus] } }
  const priceCheckKey = `${mode}|${stockKey}`;
  useEffect(() => {
    if (!perMarket || !stockSkus.length) return undefined;
    let active = true;
    const timer = setTimeout(() => {
      const given = mode === 'file' ? fileGiven : { ca: new Map(), us: new Map() };
      // Chunks of 100 in parallel, so no read can reach the API's 1,000 rows.
      const chunks = [];
      for (let i = 0; i < stockSkus.length; i += 100) chunks.push(stockSkus.slice(i, i + 100));
      Promise.all(chunks.map((part) => supabase
        .from('products')
        .select(`sku, ${levelFields.promo_price_cad}, ${levelFields.promo_price_usd}`)
        .in('sku', part)))
        .then((results) => {
          if (!active) return;
          const found = new Map();
          for (const { data, error } of results) {
            if (error) throw error;
            for (const p of data ?? []) found.set(p.sku, p);
          }
          const none = {};
          for (const m of ['ca', 'us']) {
            const col = m === 'ca' ? levelFields.promo_price_cad : levelFields.promo_price_usd;
            // only where the promotion goes (an event: the countries of its portals)
            none[m] = stockMarkets.includes(m) ? (marketSkus[m] ?? []).filter((s) => found.has(s) && found.get(s)[col] == null && given[m].get(s) == null) : [];
          }
          setPriceCheck({ key: priceCheckKey, notInPim: stockSkus.filter((s) => !found.has(s)), none });
        })
        .catch(() => {});
    }, 400);
    return () => { active = false; clearTimeout(timer); };
  }, [perMarket, mode, fileGiven, priceCheckKey, stockSkus, stockMarkets, marketSkus, levelFields]);
  const priceNow = perMarket && priceCheck?.key === priceCheckKey && stockSkus.length ? priceCheck : null;

  // Obsolete check (user, 2026-10-16): obsolete products in the list are
  // flagged the same way — a warning, never a block. The mark changes no
  // price and no automation; the promotion's table shows it on their rows.
  const [obsolete, setObsolete] = useState(null); // { key, skus: [obsolete SKUs, in list order] }
  const obsoleteKey = stockSkus.join(',');
  useEffect(() => {
    if (!stockSkus.length) return undefined;
    let active = true;
    const timer = setTimeout(() => {
      // Chunks of 100 in parallel, so no read can reach the API's 1,000 rows.
      const chunks = [];
      for (let i = 0; i < stockSkus.length; i += 100) chunks.push(stockSkus.slice(i, i + 100));
      Promise.all(chunks.map((part) => supabase
        .from('products')
        .select('sku')
        .in('sku', part)
        .eq('is_obsolete', true)))
        .then((results) => {
          if (!active) return;
          const found = new Set();
          for (const { data, error } of results) {
            if (error) throw error;
            for (const p of data ?? []) found.add(p.sku);
          }
          setObsolete({ key: obsoleteKey, skus: stockSkus.filter((s) => found.has(s)) });
        })
        .catch(() => {});
    }, 400);
    return () => { active = false; clearTimeout(timer); };
  }, [obsoleteKey, stockSkus]);
  const obsoleteNow = obsolete?.key === obsoleteKey && stockSkus.length ? obsolete.skus : [];

  // One monthly promotion per month (user, 2026-11-11): said as the month is
  // picked, refused again by the create itself and by the database.
  const [monthTaken, setMonthTaken] = useState(null); // { month, promotion }
  useEffect(() => {
    if (!monthly || !/^\d{4}-\d{2}$/.test(month)) return undefined;
    let active = true;
    monthlyOfPeriod(`${month}-01`).then((promotion) => { if (active) setMonthTaken({ month, promotion }); }).catch(() => {});
    return () => { active = false; };
  }, [monthly, month]);
  const takenNow = monthly && monthTaken?.month === month ? monthTaken.promotion : null;
  const canCreate = hasList && !takenNow;

  // A day before today is never chosen (user, 2026-11-20: "si hoy es 20, no
  // podemos escoger 19, ni 10 ni nada, solo del 20 en adelante"). Until that
  // day it was a heads-up ("Those days are already over"); now the pickers
  // start today, the form says it as the day is typed, and Create stays off.
  // A monthly promotion on its calendar picks a month: one that is over in
  // both countries is refused the same way.
  const today = etToday();
  const datesProblem = customDates
    ? pastDaysProblem(startsOn, endsOn, { today })
    : monthly && /^\d{4}-\d{2}$/.test(month) ? pastMonthProblem(`${month}-01`, { today }) : null;

  // What is worth a look in the list itself, before creating (user,
  // 2026-11-11) — warnings, never a block. A flash deal / MK event / peak
  // season event, portal by portal: SKUs the PIM lacks, no price of the
  // deal's level in the portal's currency, switched off for the portal, a
  // level that lowers nothing or goes more than 40 % under the regular MAP,
  // and products already in another deal on the same portal and days. A
  // monthly promotion's pasted lists: the last two (its files carry their own
  // check, made when the file is chosen).
  // A peak season event from files: its portals are still looked at (switched
  // off for one, another deal on those days), each on its own country's list;
  // what is priced wrong or not at all is said by each file's own check.
  const checkSkus = monthly ? (mode === 'paste' ? stockSkus : NO_SKUS) : fileMode ? stockSkus : skuList.skus;
  const listCheckKey = `${kind}|${mode}|${portals.join(',')}|${startsOn}|${endsOn}|${perMarket ? stockKey : skuList.skus.join(',')}`;
  const [listCheck, setListCheck] = useState(null); // { key, deal } | { key, markets: { ca, us } }
  useEffect(() => {
    if (!checkSkus.length) return undefined;
    let active = true;
    const timer = setTimeout(() => {
      Promise.all([loadCheckProducts(checkSkus), monthly ? [] : overlappingDeals({ startsOn, endsOn, portals })])
        .then(([products, others]) => {
          if (!active) return;
          if (monthly) {
            const markets = {};
            for (const m of ['ca', 'us']) {
              markets[m] = checkMarketList({ rows: pasteLists[m].skus.map((sku) => ({ sku, price: null, costs: {} })), market: m, kind, levelFields, products });
            }
            setListCheck({ key: listCheckKey, markets });
          } else {
            setListCheck({
              key: listCheckKey,
              deal: checkDealList({ skus: checkSkus, portals, channels: PROMO_CHANNELS, levelOf: (ch) => promotionLevel({ kind }, ch), levels: LEVEL_FIELDS, products, others, lists: fileMode ? fileLists : null }),
            });
          }
        })
        .catch(() => {});
    }, 400);
    return () => { active = false; clearTimeout(timer); };
  }, [listCheckKey, checkSkus, monthly, kind, portals, startsOn, endsOn, pasteLists, levelFields, fileMode, fileLists]);
  const listNow = listCheck?.key === listCheckKey && checkSkus.length ? listCheck : null;
  // An event from files: a portal picked whose country has no file gets no
  // product, and a file whose country has no portal goes nowhere — said, never
  // a block (the other country's list can be imported on the card later).
  const portalsOf = (m) => portals.map((key) => PROMO_CHANNELS.find((ch) => ch.key === key)).filter((ch) => ch?.market === m);
  const fileGaps = !monthly && fileMode ? ['ca', 'us'].flatMap((m) => {
    const country = m === 'ca' ? 'Canada' : 'USA';
    const mine = portalsOf(m);
    if (mine.length && !fileLists[m].length && mergedFileRows.length) {
      return [{ title: `No ${country} file:`, text: `${listOf(mine.map((ch) => ch.label))} ${mine.length === 1 ? 'gets' : 'get'} no product from this event until the ${country} list is loaded — here, or with Import list on its card` }];
    }
    if (!mine.length && fileLists[m].length && portals.length) {
      return [{ title: `The ${country} file goes to no portal:`, text: `no ${country} portal is picked, so its ${fileLists[m].length} product${fileLists[m].length === 1 ? '' : 's'} stay on the event's ${country} list without a marketplace` }];
    }
    return [];
  }) : [];
  const checkLines = [
    ...fileGaps,
    ...(listNow?.deal ? dealWarnings(listNow.deal, { fromFile: fileMode }) : []),
    ...['ca', 'us'].flatMap((m) => {
      const check = perMarket && mode === 'file' ? files[m]?.check : listNow?.markets?.[m];
      return check ? marketWarnings(check, m) : [];
    }),
    ...['ca', 'us'].flatMap((m) => {
      const empty = perMarket && mode === 'file' ? files[m]?.emptySkus ?? [] : [];
      return empty.length ? [{ title: `${empty.length} row${empty.length === 1 ? '' : 's'} of the ${m === 'ca' ? 'Canada' : 'USA'} file left out:`, text: `${listOf(empty)} — no price or cost on ${empty.length === 1 ? 'its' : 'their'} row` }] : [];
    }),
  ];

  return (
    <div className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-6 space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-title-md text-on-surface font-semibold">New {KIND_NOUN[kind]}</h2>
        <button type="button" onClick={onClose} aria-label="Close" className="p-1.5 rounded-full hover:bg-surface-container text-on-surface-variant">
          <X className="w-4 h-4" />
        </button>
      </div>
      <div className="grid sm:grid-cols-3 gap-4">
        <label className="block">
          <span className="text-label-lg text-on-surface-variant">Name</span>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={monthly ? `${monthLabel(month)} promotion` : `${PROMOTION_KINDS[kind]} ${startsOn || 'dates'}`}
            className="mt-1 w-full px-3 py-2 rounded-lg bg-surface-container-low border border-outline-variant text-body-md text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
        </label>
        {/* min-w-0: the two date inputs side by side are wider than a phone's
            column, and a grid cell does not shrink under its content by itself
            (the whole form pushed <main> sideways at 390 px). */}
        <div className="block min-w-0">
          <span className="text-label-lg text-on-surface-variant">{monthly ? 'Month' : 'Dates'}</span>
          {monthly && (
            <input
              type="month"
              value={month}
              min={firstMonth(today)}
              onChange={(e) => setMonth(e.target.value)}
              aria-label="Month"
              className="mt-1 w-full px-3 py-2 rounded-lg bg-surface-container-low border border-outline-variant text-body-md text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          )}
          {monthly && (
          <label className="mt-2 inline-flex items-center gap-2 text-label-md text-on-surface-variant cursor-pointer" title="By default the promotion follows the market calendar: USA the 1st to month end, Canada first Thursday to the day before the next. Custom dates start on both markets; each country's dates can then be changed on the card.">
            <input type="checkbox" checked={customDates} onChange={(e) => setCustomDates(e.target.checked)} className="accent-primary" />
            Custom dates
          </label>
          )}
          {!monthly && (
            // Flash deals and special events: the two dates sit on the same
            // line as Name and Source, no sub-labels.
            <div className="mt-1 flex items-center gap-2">
              <input type="date" value={startsOn} min={today} onChange={(e) => setStartsOn(e.target.value)} aria-label="First day" title="First day" className="min-w-0 flex-1 px-3 py-2 rounded-lg bg-surface-container-low border border-outline-variant text-body-md text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/40" />
              <span className="text-body-sm text-on-surface-variant">to</span>
              <input type="date" value={endsOn} min={startsOn > today ? startsOn : today} onChange={(e) => setEndsOn(e.target.value)} aria-label="Last day" title="Last day" className="min-w-0 flex-1 px-3 py-2 rounded-lg bg-surface-container-low border border-outline-variant text-body-md text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/40" />
            </div>
          )}
          {monthly && customDates && (
            <div className="mt-2 grid grid-cols-2 gap-2">
              <label className="block">
                <span className="text-label-md text-on-surface-variant">First day</span>
                <input type="date" value={startsOn} min={today} onChange={(e) => setStartsOn(e.target.value)} className="mt-1 w-full px-3 py-2 rounded-lg bg-surface-container-low border border-outline-variant text-body-md text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/40" />
              </label>
              <label className="block">
                <span className="text-label-md text-on-surface-variant">Last day</span>
                <input type="date" value={endsOn} min={startsOn > today ? startsOn : today} onChange={(e) => setEndsOn(e.target.value)} className="mt-1 w-full px-3 py-2 rounded-lg bg-surface-container-low border border-outline-variant text-body-md text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/40" />
              </label>
            </div>
          )}
          {datesProblem && <p role="alert" className="mt-1.5 text-body-sm text-error">{datesProblem}</p>}
        </div>
        {/* Where the products come from: a price file per country or a pasted
            list. A monthly promotion and a peak season event (2026-11-13). */}
        {takesFiles && (
        <div className="block" role="group" aria-label="Source">
          <span className="text-label-lg text-on-surface-variant">Source</span>
          <div className="mt-1 inline-flex w-full rounded-lg bg-surface-container p-1">
            {[['file', 'Upload file'], ['paste', 'Paste list']].map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={mode === key}
                onClick={() => setMode(key)}
                className={`flex-1 px-3 py-1.5 rounded-md text-label-lg font-medium transition-colors ${
                  mode === key ? 'bg-surface text-on-surface shadow-sm' : 'text-on-surface-variant hover:text-on-surface'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        )}
        {!monthly && (
        <div className="block sm:col-span-3">
          <span className="text-label-lg text-on-surface-variant">Portals</span>
          <p className="text-body-sm text-on-surface-variant mt-0.5">Where this {KIND_NOUN[kind]} goes. Pick one or several.</p>
          <div className="mt-2">
            <PortalPicker value={portals} onChange={setPortals} kind={kind} />
          </div>
          {stylishStores.length > 0 && (
            <div className="mt-3">
              <StylishDiscountFields draft={stylish} onChange={setStylish} markets={stylishStores} />
            </div>
          )}
        </div>
        )}
      </div>

      {!perMarket ? (
        <label className="block">
          <span className="text-label-lg text-on-surface-variant">Products — one SKU per line</span>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={8}
            placeholder={'S-822H\nK-131NR\n…'}
            className="mt-1 w-full px-3 py-2 rounded-lg bg-surface-container-low border border-outline-variant font-mono text-body-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
          <span className="block mt-1 text-body-sm text-on-surface-variant">
            {!stylishStores.length
              ? `Prices come from each product's ${levelLabel(KIND_LEVEL[kind])} level (MAP and WC of that marketplace). Once created, generate its file or schedule it from the card.`
              : stylish.mode === 'percent'
                ? 'The Stylish discount above applies to these products.'
                : 'Not needed by price: the products in the price boxes join the event by themselves.'}
          </span>
        </label>
      ) : mode === 'file' ? (
        <div className="grid sm:grid-cols-2 gap-4">
          {/* A peak season event: the file decides. Its promo MAP and promo
              costs are the event's on every marketplace of that country; the
              Purple level only fills what a row leaves empty. */}
          {(monthly
            ? [['ca', 'Canada file', 'Its SKUs and the Wayfair Canada base cost are read; every other price comes from the products\' Orange level'], ['us', 'USA file', 'Its SKUs are read; every price comes from the products\' Orange level']]
            : [['ca', 'Canada file', `Its SKUs at the promo MAP and promo costs the file gives — they are the event's prices in Canada. What a row leaves empty comes from the product's ${levelLabel(KIND_LEVEL[kind])} level`], ['us', 'USA file', `Its SKUs at the promo MAP and promo costs the file gives — they are the event's prices in the USA. What a row leaves empty comes from the product's ${levelLabel(KIND_LEVEL[kind])} level`]]
          ).map(([market, title, hint]) => (
            <div key={market} className="rounded-xl border border-outline-variant p-4 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-label-lg font-semibold text-on-surface">{title}</span>
                <button
                  type="button"
                  onClick={() => downloadPromoTemplate(market)}
                  className="text-label-md font-medium text-primary hover:underline"
                >
                  Download template
                </button>
              </div>
              <p className="text-body-sm text-on-surface-variant">{hint}. Each market has its own product list — upload one or both.</p>
              <label className="inline-flex items-center gap-2 px-4 py-2 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors cursor-pointer has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-primary/40">
                <Plus className="w-3.5 h-3.5" />
                Choose file (.xlsx / .csv)
                <input
                  type="file"
                  accept=".xlsx,.csv"
                  className="sr-only"
                  disabled={busy}
                  onChange={(e) => {
                    // emptied at once, so a file fixed and chosen again under the same name is read again
                    const chosen = e.target.files?.[0];
                    e.target.value = '';
                    handleFile(market, chosen);
                  }}
                />
              </label>
              {files[market]?.summary && (
                <p className="text-body-sm text-on-surface bg-surface-container rounded-lg px-3 py-2">{files[market].summary}</p>
              )}
            </div>
          ))}
        </div>
      ) : (
        // One list per market, like the files: the country is chosen by the
        // box a list is pasted in, and either alone creates the promotion.
        <div className="space-y-2">
          <div className="grid sm:grid-cols-2 gap-4">
            {[['ca', 'Canada list'], ['us', 'USA list']].map(([market, title]) => {
              const list = pasteLists[market];
              const other = market === 'ca' ? 'us' : 'ca';
              return (
                <div key={market} className="rounded-xl border border-outline-variant p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor={`promo-paste-${market}`} className="text-label-lg font-semibold text-on-surface">{title}</label>
                    {pasteLists[other].skus.length > 0 && pasted[market] !== pasted[other] && (
                      <button
                        type="button"
                        onClick={() => setPasted((p) => ({ ...p, [market]: p[other] }))}
                        className="text-label-md font-medium text-primary hover:underline"
                      >
                        Copy the {other === 'ca' ? 'Canada' : 'USA'} list
                      </button>
                    )}
                  </div>
                  <textarea
                    id={`promo-paste-${market}`}
                    value={pasted[market]}
                    onChange={(e) => setPasted((p) => ({ ...p, [market]: e.target.value }))}
                    rows={8}
                    placeholder={'S-822H\nK-131NR\n…'}
                    aria-describedby={`promo-paste-${market}-count`}
                    className="w-full px-3 py-2 rounded-lg bg-surface-container-low border border-outline-variant font-mono text-body-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/40"
                  />
                  <p id={`promo-paste-${market}-count`} className="text-body-sm text-on-surface-variant">
                    {list.skus.length === 0 ? `Empty: the promotion will not run in ${market === 'ca' ? 'Canada' : 'the USA'}.` : `${list.skus.length} SKU${list.skus.length === 1 ? '' : 's'}`}
                    {list.skipped.length > 0 && ` · ${list.skipped.length} line${list.skipped.length === 1 ? '' : 's'} skipped`}
                  </p>
                </div>
              );
            })}
          </div>
          <p className="text-body-sm text-on-surface-variant">One SKU per line. Each market has its own product list — paste one or both. Every price comes from each product's Orange level in Pricing (MAP and WC of each marketplace); a price after the SKU is ignored.</p>
        </div>
      )}

      <div className="flex items-center justify-between gap-3 flex-wrap">
        <p className="text-body-sm text-on-surface-variant">
          {!perMarket
            && `${skuList.skus.length} SKU${skuList.skus.length === 1 ? '' : 's'}${skuList.skipped.length > 0 ? ` · ${skuList.skipped.length} line${skuList.skipped.length === 1 ? '' : 's'} skipped` : ''}`}
        </p>
        <button
          type="button"
          disabled={busy || !canCreate || Boolean(datesProblem)}
          aria-busy={busy}
          onClick={handleCreate}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-primary text-on-primary text-label-md font-semibold hover:opacity-90 transition-opacity disabled:opacity-40"
        >
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
          Create promotion
        </button>
      </div>
      {zeroNow.length > 0 && (
        <div className="flex items-start gap-2.5 text-body-sm text-on-surface bg-error-container/35 rounded-lg px-3 py-2.5">
          <AlertTriangle className="w-4 h-4 mt-0.5 text-error flex-shrink-0" />
          <div className="space-y-0.5 min-w-0">
            {zeroNow.map((m) => (
              <p key={m}>
                <span className="font-medium">{zeroStock[m].length} with 0 stock in {m === 'ca' ? 'Canada' : 'the USA'}:</span>{' '}
                {zeroStock[m].slice(0, 12).map((s) => (zeroStock.arrival?.[m]?.[s] ? `${s} (${zeroStock.arrival[m][s]})` : s)).join(', ')}{zeroStock[m].length > 12 ? ` and ${zeroStock[m].length - 12} more` : ''}
              </p>
            ))}
            <p className="text-on-surface-variant">You can still create it — they show in red on its table.</p>
          </div>
        </div>
      )}
      {priceNow && (priceNow.notInPim.length > 0 || priceNow.none.ca.length > 0 || priceNow.none.us.length > 0) && (
        <div role="status" className="flex items-start gap-2.5 text-body-sm text-on-surface bg-error-container/35 rounded-lg px-3 py-2.5">
          <AlertTriangle className="w-4 h-4 mt-0.5 text-error flex-shrink-0" aria-hidden="true" />
          <div className="space-y-0.5 min-w-0 [overflow-wrap:anywhere]">
            {priceNow.notInPim.length > 0 && (
              <p>
                <span className="font-medium">{priceNow.notInPim.length} not in the PIM (skipped):</span>{' '}
                {priceNow.notInPim.slice(0, 40).join(', ')}{priceNow.notInPim.length > 40 ? ` and ${priceNow.notInPim.length - 40} more` : ''}
              </p>
            )}
            {['ca', 'us'].filter((m) => priceNow.none[m].length > 0).map((m) => (
              <p key={m}>
                <span className="font-medium">{priceNow.none[m].length} with no {levelLabel(KIND_LEVEL[kind])} price in {m === 'ca' ? 'CAD' : 'USD'}:</span>{' '}
                {priceNow.none[m].slice(0, 40).join(', ')}{priceNow.none[m].length > 40 ? ` and ${priceNow.none[m].length - 40} more` : ''}
              </p>
            ))}
            {(priceNow.none.ca.length > 0 || priceNow.none.us.length > 0) && (
              <p className="text-on-surface-variant">You can still create it — they go on that market's list without a promotion price until they get their {levelLabel(KIND_LEVEL[kind])} price in the product's Pricing tab.</p>
            )}
          </div>
        </div>
      )}
      {obsoleteNow.length > 0 && (
        <div role="status" className="flex items-start gap-2.5 text-body-sm text-on-surface bg-error-container/35 rounded-lg px-3 py-2.5">
          <AlertTriangle className="w-4 h-4 mt-0.5 text-error flex-shrink-0" aria-hidden="true" />
          <div className="space-y-0.5 min-w-0">
            <p>
              <span className="font-medium">{obsoleteNow.length} obsolete product{obsoleteNow.length === 1 ? '' : 's'}:</span>{' '}
              {obsoleteNow.slice(0, 12).join(', ')}{obsoleteNow.length > 12 ? ` and ${obsoleteNow.length - 12} more` : ''}
            </p>
            <p className="text-on-surface-variant">You can still create it — they are marked on its table.</p>
          </div>
        </div>
      )}
      <PromoCheckNotes lines={checkLines} note="You can still create it." />
      {takenNow && (
        <p role="alert" className="text-body-sm text-on-error-container bg-error-container/60 rounded-lg px-3 py-2">{monthTakenText(`${month}-01`, takenNow)}</p>
      )}
      {overlap?.skus?.length > 0 && (
        <p className="text-body-sm text-on-surface bg-tertiary-container/40 rounded-lg px-3 py-2">
          {overlap.skus.length} of these products are already in the monthly promotion "{overlap.promotion}" on those days at the same price or lower ({overlap.skus.slice(0, 8).join(', ')}{overlap.skus.length > 8 ? ` and ${overlap.skus.length - 8} more` : ''}). This {KIND_NOUN[kind]} adds nothing for them.
        </p>
      )}
      {error && <p role="alert" className="text-body-sm text-on-error-container bg-error-container/60 rounded-lg px-3 py-2">{error}</p>}
    </div>
  );
}

// ============================== Promotion card ==============================

function PromotionCard({ promo, canEdit, confirm, onChanged, open = false, onToggle, defaultOpen = false, initialFill = null }) {
  // Opening this card may close a taller one above it: keep its header in
  // view once the layout settles.
  const headerRef = useRef(null);
  useEffect(() => {
    if (!open) return;
    const id = requestAnimationFrame(() => headerRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
    return () => cancelAnimationFrame(id);
  }, [open]);
  const [rows, setRows] = useState(null);
  const [mapBySku, setMapBySku] = useState(null);
  // An event for the Stylish stores (it goes only to them): they sell at the
  // MSRP and the event is a discount on it, so its table shows the MSRP and
  // the price the discount leaves on the store — never the MAP level or the
  // costs, which no Stylish store uses (user, 2026-11-11: "ahí solo el MSRP y
  // el promo MSRP").
  const stylishEvent = (promo.marketplaces ?? []).some((k) => STYLISH_CHANNELS.includes(k));
  // Flash deals / special events: the SKU list can be changed after creation.
  const [editingSkus, setEditingSkus] = useState(false);
  // Price-table filters: SKU text, product categories and brands, and the
  // stock state (of the market shown).
  const [skuQuery, setSkuQuery] = useState('');
  const [catFilter, setCatFilter] = useState([]);
  const [brandFilter, setBrandFilter] = useState([]);
  const [stockFilter, setStockFilter] = useState([]);
  // Only the obsolete products (user, 2026-10-16) — the "N obsolete" chip.
  const [obsoleteOnly, setObsoleteOnly] = useState(false);
  // Only the products of the list with no promotion price in the market
  // shown (2026-11-11) — the "N without a promo price" chip.
  const [noPriceOnly, setNoPriceOnly] = useState(false);
  // The table's order (user, 2026-11-12: "al hacerle click al header …
  // mayor a menor o menor a mayor"): { key, dir } — null = the list's own
  // order. A click on a header sorts by it (numbers high to low first, the
  // SKU A to Z, the ETA the soonest first), a second one turns it round, a
  // third gives the list back.
  const [sort, setSort] = useState(null);
  const onSort = (key) => setSort((now) => nextSort(now, key, key === 'sku' || key === 'eta' ? 'asc' : 'desc'));
  // The products ticked in the table (user, 2026-11-26: "check box para
  // seleccionar los productos en las promociones y poder eliminarlos o lo que
  // sea"): the SKUs of the list shown. It is kept while the list is filtered
  // or sorted — tick the out-of-stock ones, clear the filter, tick two more —
  // and emptied when the country's tab changes or the list is loaded again.
  const [selected, setSelected] = useState(() => new Set());
  const clearSelection = () => setSelected(new Set());
  const toggleSelected = (sku) => setSelected((now) => {
    const next = new Set(now);
    if (!next.delete(sku)) next.add(sku);
    return next;
  });
  // Stock per market and SKU from product_inventory (Odoo); null
  // until loaded.
  const [stockByMarket, setStockByMarket] = useState(null);
  // Units sold per market and SKU in the last 90 days (Odoo, product_sales):
  // with the stock, how long each product lasts. null until loaded.
  const [salesByMarket, setSalesByMarket] = useState(null);
  const [skuText, setSkuText] = useState('');
  // While the list of a flash deal / event is edited: the same look at it as
  // the new-deal form's (no price on a portal, switched off, another deal on
  // those days…) — warnings, the list can still be saved.
  const editSkus = useMemo(() => (editingSkus ? parseSkuList(skuText).skus : NO_SKUS), [editingSkus, skuText]);
  const editKey = editSkus.join(',');
  const [skuCheck, setSkuCheck] = useState(null); // { key, deal }
  useEffect(() => {
    if (!editSkus.length) return undefined;
    let active = true;
    const timer = setTimeout(() => {
      Promise.all([
        loadCheckProducts(editSkus),
        overlappingDeals({ startsOn: promo.starts_on, endsOn: promo.ends_on, portals: promo.marketplaces ?? [], exceptId: promo.id }),
      ])
        .then(([products, others]) => {
          if (!active) return;
          setSkuCheck({
            key: editKey,
            deal: checkDealList({ skus: editSkus, portals: promo.marketplaces ?? [], channels: PROMO_CHANNELS, levelOf: (ch) => promotionLevel(promo, ch), levels: LEVEL_FIELDS, products, others }),
          });
        })
        .catch(() => {});
    }, 400);
    return () => { active = false; clearTimeout(timer); };
  }, [editKey, editSkus, promo]);
  const skuCheckLines = skuCheck?.key === editKey && editSkus.length ? dealWarnings(skuCheck.deal) : [];
  const [busy, setBusy] = useState(null); // 'apply' | 'push' | 'end' | 'delete' | 'stock'
  const [msg, setMsg] = useState(null);
  const [progress, setProgress] = useState(null);
  const [importModal, setImportModal] = useState(false);
  const [fillModal, setFillModal] = useState(initialFill); // filler key of FILE_FILLERS, or null (a reminder opens it)

  const meta = STATUS_META[promo.status] ?? STATUS_META.draft;

  useEffect(() => {
    if (!open || rows !== null) return;
    (async () => {
      try {
        const prices = await getPromotionPrices(promo.id);
        setRows(prices);
        const skus = prices.map((r) => r.sku);
        // The products' MAPs and the stock load at the same time, each in
        // parallel chunks of 100 (they used to go one after another).
        // Stock is an add-on to the table: if it cannot be read the prices
        // still show, with the Stock column empty.
        const stockPromise = getStockFor(skus).catch(() => ({ ca: {}, us: {} }));
        const salesPromise = getSalesFor(skus).catch(() => null);
        const chunks = [];
        for (let i = 0; i < skus.length; i += 100) chunks.push(skus.slice(i, i + 100));
        // The obsolete mark is for the rows' Obsolete pill.
        const parts = await Promise.all(chunks.map((part) => supabase
          .from('products')
          .select('sku, map_cad, map_usd, msrp_cad, msrp_usd, category, brand, is_obsolete')
          .in('sku', part)));
        const maps = {};
        for (const { data } of parts) for (const p of data ?? []) maps[p.sku] = p;
        setMapBySku(maps);
        setStockByMarket(await stockPromise);
        setSalesByMarket(await salesPromise);
      } catch (err) {
        setMsg({ tone: 'error', text: err.message });
      }
    })();
  }, [open, rows, promo.id]);

  // The market tab; the table below falls back to the promotion's first
  // market when the portals no longer include the one selected.
  const [marketTab, setMarket] = useState(() => promoMarkets(promo)[0]);

  // A promo price below its own promo COST is a real anomaly (negative
  // margin) — below MAP is just what promotions are, so no alarm for that.
  const belowCost = useMemo(() => {
    if (!rows || stylishEvent) return []; // a Stylish event has no MAP level or cost to compare
    return rows.filter((r) => {
      const costs = r.promo_costs ?? {};
      return Object.entries(costs).some(([slug, cost]) => {
        const m = costMeta(slug);
        const price = m.market === 'ca' && m.unit === 'CAD' ? r.promo_price_cad
          : m.market === 'us' ? r.promo_price_usd : null;
        return price != null && cost != null && price < cost;
      });
    });
  }, [rows, stylishEvent]);

  // Pull both markets' stock from Odoo now (the cron does it every 5 minutes).
  async function refreshStock() {
    setBusy('stock');
    setMsg(null);
    // The pull is one call (a moving stripe), then the table's stock.
    const task = startTask('Refresh stock', { detail: 'Pulling the stock from Odoo…' });
    try {
      const r = await refreshInventory();
      task.progress(0.8, "Reading the promotion's stock…");
      setStockByMarket(await getStockFor((rows ?? []).map((x) => x.sku), { task: task.part(0.8, 1) }));
      const text = `Stock refreshed — ${describeInventoryPull(r).join(' · ')}.`;
      setMsg({ tone: r.ok ? 'success' : 'error', text });
      if (r.ok) task.finish('Stock refreshed');
      else task.fail(text);
    } catch (err) {
      task.fail(err);
      setMsg({ tone: 'error', text: err.message });
    } finally {
      setBusy(null);
    }
  }

  async function saveSkus() {
    setBusy('skus');
    setMsg(null);
    const task = startTask(`Save SKUs — ${promo.name}`, { detail: "Reading the promotion's products…" });
    // On a Sinks Direct deal the stores follow the new list now, on the same card.
    const toStores = goesToSinksDirect(promo);
    try {
      const r = await setPromotionSkusFromLevel(promo, parseSkuList(skuText).skus, undefined, { task: toStores ? task.part(0, 0.4) : task });
      if (toStores) sendDealsNow(promo.name, { task, from: 0.4, done: `${r.added} added, ${r.removed} removed` });
      else task.finish(`${r.added} added, ${r.removed} removed`);
      const notes = [`${r.added} added, ${r.removed} removed.`];
      if (r.notInPim.length) notes.push(`Not in the PIM, skipped: ${r.notInPim.join(', ')}.`);
      if (r.noLevel.length) notes.push(`No ${levelLabel(promotionLevel(promo))} price in the PIM: ${r.noLevel.join(', ')}.`);
      setMsg({ tone: 'success', text: notes.join(' ') });
      setEditingSkus(false);
      clearSelection();
      setRows(null); // reload the list
      onChanged();
    } catch (err) {
      task.fail(err);
      setMsg({ tone: 'error', text: err.message });
    } finally {
      setBusy(null);
    }
  }

  // What follows a change of a country's list — Import list, that country's
  // Edit SKUs, products removed from the table. `info` = { market, leftSkus }.
  function followMarketList(info) {
    // A Sinks Direct deal: the stores follow the new list and prices now.
    if (goesToSinksDirect(promo)) sendDealsNow(promo.name);
    // An updated list re-schedules the Best Buy discounts (the
    // OF24 import overwrites the previous ones and clears the
    // SKUs that left) — of the monthly promotion, and of a deal
    // made for Best Buy. A deal for other portals sends it nothing:
    // until 2026-11-13 Import list on a Walmart-only flash deal
    // would have scheduled its 41 products on Best Buy too (found
    // with every call captured; it had never happened for real).
    if ((promo.kind ?? 'monthly') === 'monthly' || (promo.marketplaces ?? []).includes('bestbuy')) scheduleBestBuyInBackground(promo, onChanged);
    // Walmart Canada already scheduled: the SKUs that left the
    // Canada list lose its promo there (joined ones are sent by
    // hand from the Walmart row). Its own card, like Best Buy's.
    if (info?.market === 'ca' && promo.wm_ca_scheduled_at && info.leftSkus?.length) {
      const task = startTask(`Walmart Canada list — ${promo.name}`, { detail: 'Checking the SKUs that left the Canada list…' });
      syncWalmartCaList(promo, { ...info, task })
        .then((r) => {
          if (r?.skipped) task.cancel();
          else task.finish(r?.removed?.to_delete ? `Promo removed from ${r.removed.to_delete} SKU${r.removed.to_delete === 1 ? '' : 's'}` : 'Nothing to remove');
          return onChanged();
        })
        .catch((err) => {
          task.fail(err);
          setMsg({ tone: 'error', text: `Walmart Canada: ${err.message}` });
        });
    }
  }

  // The products ticked in the table leave the list: `market` 'ca' / 'us' =
  // that country's list only (a promotion with a list per country), null =
  // the promotion whole (a deal with one list). It is what Edit SKUs does when
  // those lines are deleted, so the same things follow it — and the products
  // that stay are not touched.
  async function removeSelected(skus, market) {
    if (!skus.length || busy) return;
    const n = skus.length;
    const what = n === 1 ? skus[0] : `${n} products`;
    const country = market === 'us' ? 'USA' : 'Canada';
    const noun = KIND_NOUN[promo.kind ?? 'monthly'] ?? 'promotion';
    const gone = new Set(skus);
    // Said before the question, not after it: a list keeps at least one
    // product, as when it is edited or imported.
    const list = market ? (rows ?? []).filter((r) => onMarketList(r, market)) : rows ?? [];
    if (list.every((r) => gone.has(r.sku))) {
      setMsg({ tone: 'error', text: market
        ? `That is every product on the ${country} list. Keep at least one.`
        : `That is every product of "${promo.name}". Keep at least one — or delete the ${noun}.` });
      return;
    }
    const then = [];
    if (market) then.push(`The ${market === 'us' ? 'Canada' : 'USA'} list is not touched.`);
    if (goesToSinksDirect(promo)) then.push(`On Sinks Direct ${n === 1 ? 'it goes' : 'they go'} back to ${n === 1 ? 'its' : 'their'} regular price now.`);
    if (market === 'ca' && promo.wm_ca_scheduled_at) then.push(`Walmart Canada takes its promo off ${n === 1 ? 'it' : 'them'}.`);
    if (market === 'ca' && promo.bb_scheduled_at) then.push(`Best Buy's discounts are sent again without ${n === 1 ? 'it' : 'them'}.`);
    const ok = await confirm({
      title: market ? `Remove ${what} from the ${country} list?` : `Remove ${what} from this ${noun}?`,
      message: [
        n > 1 ? `${listOf(skus, 12)}.` : null,
        `${n === 1 ? 'It leaves' : 'They leave'} "${promo.name}"${market ? ` in ${market === 'us' ? 'the USA' : 'Canada'}` : ''}; the other products keep their prices.`,
        ...then,
      ].filter(Boolean).join('\n'),
      confirmLabel: n === 1 ? 'Remove it' : `Remove ${n}`,
      destructive: true,
    });
    if (!ok) return;
    setBusy('remove');
    setMsg(null);
    const task = startTask(`Remove products — ${promo.name}`, { detail: "Reading the promotion's products…" });
    // A deal with one list: the Sinks Direct stores follow it on this same card.
    const toStores = !market && goesToSinksDirect(promo);
    try {
      const r = await removePromotionSkus(promo, skus, { market, task: toStores ? task.part(0, 0.4) : task });
      const done = `${r.left} removed${market ? ` from the ${country} list` : ''}`;
      if (toStores) sendDealsNow(promo.name, { task, from: 0.4, done });
      else task.finish(done);
      setMsg({ tone: 'success', text: `${r.left === 1 ? r.leftSkus[0] : `${r.left} products`} removed${market ? ` from the ${country} list` : ''}${r.left > 1 ? `: ${listOf(r.leftSkus, 12)}` : ''}.` });
      clearSelection();
      setRows(null); // reload the list
      onChanged();
      if (market) followMarketList(r);
    } catch (err) {
      task.fail(err);
      setMsg({ tone: 'error', text: err.message });
    } finally {
      setBusy(null);
    }
  }

  // `taskTitle`: the slow actions get a progress card (fn receives it and
  // returns `done`, what the card says at the end); a quick one has none.
  async function run(kind, fn, confirmOpts, taskTitle = null) {
    if (confirmOpts) {
      const ok = await confirm(confirmOpts);
      if (!ok) return;
    }
    setBusy(kind);
    setMsg(null);
    setProgress(null);
    const task = taskTitle ? startTask(taskTitle, { detail: "Reading the promotion's products…" }) : null;
    try {
      const res = await fn(task);
      task?.finish(res?.done);
      if (res?.text) setMsg({ tone: 'success', text: res.text });
      onChanged();
    } catch (err) {
      task?.fail(err);
      setMsg({ tone: 'error', text: err.message });
    } finally {
      setBusy(null);
      setProgress(null);
    }
  }

  return (
    <div id={`promo-card-${promo.id}`} className="scroll-mt-20 rounded-2xl border border-outline-variant bg-surface-container-lowest overflow-hidden">
      <button
        ref={headerRef}
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="w-full px-5 py-4 flex items-center justify-between gap-4 text-left"
      >
        <div className="flex items-center gap-4 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-primary-container text-on-primary-container flex items-center justify-center flex-shrink-0">
            <Tag className="w-4 h-4" strokeWidth={2} />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-body-md text-on-surface font-medium">{promo.name}</span>
              <span className={`px-2 py-0.5 rounded-full text-label-md font-semibold ${meta.class}`}>{meta.label}</span>
              {(promo.marketplaces ?? []).map((key) => (
                <span key={key} className="px-2 py-0.5 rounded-full text-label-md font-medium bg-surface-container text-on-surface-variant" title="A marketplace this promotion is for">
                  {PROMO_CHANNELS.find((ch) => ch.key === key)?.label ?? key}
                </span>
              ))}
              {promo.bb_schedule && (
                <span
                  className="px-2 py-0.5 rounded-full text-label-md font-medium bg-surface-container text-on-surface-variant"
                  title={`Best Buy scheduled discounts: ${promo.bb_schedule.scheduled} SKUs for ${promo.bb_schedule.start ?? promo.bb_schedule.period} → ${promo.bb_schedule.end}${promo.bb_schedule.not_listed ? ` · ${promo.bb_schedule.not_listed} not listed on Best Buy` : ''}`}
                >
                  Best Buy · {promo.bb_schedule.scheduled} scheduled
                </span>
              )}
            </div>
            <p className="text-body-sm text-on-surface-variant mt-0.5">
              {monthLabel(promo.period)} · {promo.sku_count} SKU{promo.sku_count === 1 ? '' : 's'}
              {customDatesLabel(promo)}
              {promo.created_by_name ? ` · by ${promo.created_by_name}` : ''}
            </p>
          </div>
        </div>
        <ChevronDown className={`w-4 h-4 text-on-surface-variant transition-transform flex-shrink-0 ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="px-5 pb-5 space-y-4">
          <div className="mx-0 border-t border-outline-variant/60" />

          <PromoName promo={promo} canEdit={canEdit} onChanged={onChanged} />
          <PromoDates promo={promo} canEdit={canEdit && promo.status !== 'ended'} onChanged={onChanged} />
          {(promo.kind ?? 'monthly') !== 'monthly' && (
            <PromoPortals key={(promo.marketplaces ?? []).join(',')} promo={promo} canEdit={canEdit && promo.status !== 'ended'} onChanged={onChanged} />
          )}
          <PromoStylishDiscount key={`stylish-${JSON.stringify(promo.stylish_discount)}`} promo={promo} canEdit={canEdit && promo.status !== 'ended'} onChanged={onChanged} />

          {canEdit && (
            <div className="flex items-center gap-2 flex-wrap">
              {promo.status === 'draft' && (
                <>
                  {/* Monthly promotions only: a deal made for Sinks Direct goes
                      on the store by itself (sinksdirect-deals). These two
                      buttons work in CAD on Sinks Direct Canada — on a USA
                      deal they put Canada's sale prices on the Canada store. */}
                  {(promo.kind ?? 'monthly') === 'monthly' && (
                  <ActionButton
                    icon={Play}
                    label="Apply to store pricing"
                    busy={busy === 'apply'}
                    onClick={() => run('apply', async (task) => {
                      const r = await applyPromotion(promo, { task });
                      return { text: `${r.applied} products set on sale in the PIM. Now push to Wix to publish.`, done: `Applied to ${r.applied} products` };
                    }, {
                      title: `Apply "${promo.name}"?`,
                      message: 'Sets the CAD promo price as the sale price on every SKU in the list (in the PIM only — pushing to Wix is the next step).',
                      confirmLabel: 'Apply',
                    }, `Apply to store pricing — ${promo.name}`)}
                  />
                  )}
                  <ActionButton
                    icon={CheckCircle2}
                    label="Mark as active"
                    busy={busy === 'activate'}
                    onClick={() => run('activate', async () => {
                      await markPromotionActive(promo);
                      return { text: 'Marked as active — store pricing untouched.' };
                    }, {
                      title: `Mark "${promo.name}" as active?`,
                      message: 'For promotions already live on the marketplaces: only changes the status here — no product pricing is touched.',
                      confirmLabel: 'Mark active',
                    })}
                  />
                </>
              )}
              {(promo.kind ?? 'monthly') === 'monthly' && (promo.status === 'active' || promo.status === 'ended') && (
                <ActionButton
                  icon={Send}
                  label="Push to Wix"
                  busy={busy === 'push'}
                  onClick={() => run('push', async (task) => {
                    const r = await pushPromotionToWix(promo, (p) => {
                      setProgress(p);
                      task.count(p.done, p.total, `${p.done} of ${p.total} pushed`);
                    });
                    return {
                      text: `Pushed ${r.pushed}/${r.total} to Wix${r.notLinked ? ` · ${r.notLinked} not linked` : ''}${r.failures.length ? ` · ${r.failures.length} failed` : ''}`,
                      done: `Pushed ${r.pushed} of ${r.total}${r.failures.length ? ` · ${r.failures.length} failed` : ''}`,
                    };
                  }, {
                    title: `Push to Wix?`,
                    message: `Pushes the current pricing of every linked SKU in this promotion to the live store.`,
                    confirmLabel: 'Push',
                  }, `Push to Wix — ${promo.name}`)}
                />
              )}
              {promo.status === 'active' && (
                <ActionButton
                  icon={Square}
                  label="End promotion"
                  busy={busy === 'end'}
                  onClick={() => run('end', async (task) => {
                    const r = await endPromotion(promo, { task });
                    // A deal only ends; what it put on a Sinks Direct store goes back now.
                    if (r.deal) {
                      if (goesToSinksDirect(promo)) sendDealsNow(promo.name);
                      return { text: goesToSinksDirect(promo) ? 'Ended. Its products on Sinks Direct go back to their regular prices now.' : 'Ended.', done: 'Ended' };
                    }
                    return { text: `${r.cleared} products back to regular price in the PIM. Push to Wix to publish.`, done: `${r.cleared} products back to regular price` };
                  }, {
                    title: `End "${promo.name}"?`,
                    message: (promo.kind ?? 'monthly') === 'monthly'
                      ? 'Clears the sale price on every SKU in the list (in the PIM). Push to Wix afterwards to update the store.'
                      : `Marks it as over from today.${goesToSinksDirect(promo) ? ' Its products on Sinks Direct go back to their regular prices by themselves.' : ''}`,
                    confirmLabel: 'End promotion',
                    destructive: true,
                  }, `End promotion — ${promo.name}`)}
                />
              )}
              {promo.status !== 'ended' && (
                <ActionButton
                  icon={Plus}
                  label="Import list"
                  busy={busy === 'import'}
                  onClick={() => setImportModal(true)}
                />
              )}
              {promo.status !== 'active' && (
                <ActionButton
                  icon={Trash2}
                  label="Delete"
                  busy={busy === 'delete'}
                  onClick={() => run('delete', async () => {
                    // A monthly promotion's discounts on Best Buy come off first;
                    // if Best Buy cannot be reached the promotion stays.
                    const { bestBuy } = await deletePromotion(promo.id);
                    // What a deal put on a Sinks Direct store goes back now.
                    if (goesToSinksDirect(promo)) sendDealsNow(promo.name);
                    const n = bestBuy?.cleared ?? 0;
                    return {
                      text: 'Promotion deleted.' +
                        (n ? ` The ${n} discount${n === 1 ? '' : 's'} it had scheduled on Best Buy ${n === 1 ? 'was' : 'were'} taken off.` : '') +
                        (bestBuy?.skipped === 'automation off' ? ` Best Buy's sends are off in Settings: the ${bestBuy.left} discount${bestBuy.left === 1 ? '' : 's'} it had scheduled there stay.` : ''),
                    };
                  }, {
                    title: `Delete "${promo.name}"?`,
                    message: goesToSinksDirect(promo)
                      ? 'Removes the promotion and its price list. Its products on Sinks Direct go back to their regular prices.'
                      : bestBuyDiscounts(promo)
                        ? `Removes the promotion and its price list. The ${bestBuyDiscounts(promo)} discount${bestBuyDiscounts(promo) === 1 ? '' : 's'} it scheduled on Best Buy ${bestBuyDiscounts(promo) === 1 ? 'is' : 'are'} taken off.`
                        : 'Removes the promotion and its price list. Product pricing is not touched.',
                    confirmLabel: 'Delete',
                    destructive: true,
                  })}
                />
              )}
            </div>
          )}

          {fillModal && (
            <FillMarketplaceFileDialog
              promo={promo}
              initial={fillModal}
              onClose={() => setFillModal(null)}
              onDone={(m) => { setFillModal(null); setMsg(m); onChanged?.(); }}
            />
          )}

          <PromoChannelsPanel
            promo={promo}
            canEdit={canEdit}
            onFillFile={(key) => setFillModal(key)}
            onMsg={setMsg}
            onChanged={onChanged}
            defaultOpen={defaultOpen}
          />

          {importModal && (
            <ImportPromoDialog
              promo={promo}
              rows={rows}
              edit={typeof importModal === 'object' ? importModal : null}
              onClose={() => setImportModal(false)}
              onImported={(text, info) => {
                setImportModal(false);
                setMsg({ tone: 'success', text });
                clearSelection();
                setRows(null);
                setMapBySku(null);
                onChanged();
                followMarketList(info);
              }}
            />
          )}

          {progress && (
            <p role="progressbar" aria-label="Pushing prices" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done} className="text-body-sm text-on-surface-variant">
              Pushing… {progress.done}/{progress.total}
            </p>
          )}
          {msg && (
            <p role={msg.tone === 'error' ? 'alert' : 'status'} className={`text-body-sm rounded-lg px-3 py-2 inline-flex items-center gap-2 ${msg.tone === 'error' ? 'bg-error-container/60 text-on-error-container' : 'bg-surface-container text-on-surface-variant'}`}>
              {msg.tone === 'error' ? <AlertTriangle className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
              {msg.text}
            </p>
          )}

          {belowCost.length > 0 && (
            <p className="text-body-sm rounded-lg px-3 py-2 bg-error-container/40 text-on-error-container inline-flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 flex-shrink-0" />
              {belowCost.length} promo price{belowCost.length === 1 ? ' is' : 's are'} below its promo cost: {belowCost.slice(0, 6).map((r) => r.sku).join(', ')}{belowCost.length > 6 ? '…' : ''}
            </p>
          )}

          {rows === null ? (
            <p className="text-body-sm text-on-surface-variant"><Loader2 className="w-4 h-4 animate-spin inline mr-1.5 align-middle" />Loading prices…</p>
          ) : (() => {
            const markets = promoMarkets(promo);
            const market = markets.includes(marketTab) ? marketTab : markets[0];
            const costKeys = stylishEvent ? [] : [...new Set(rows.flatMap((r) => Object.keys(r.promo_costs ?? {})))]
              .filter((k) => costMeta(k).market === market)
              .sort();
            const priceKey = market === 'ca' ? 'promo_price_cad' : 'promo_price_usd';
            const mapKey = market === 'ca' ? 'map_cad' : 'map_usd';
            // A Stylish event: what the store takes for each product — the
            // very discount stylish-event-discounts sends (`storePrice` = the
            // price the store shows), or why it gets none.
            const msrpKey = market === 'ca' ? 'msrp_cad' : 'msrp_usd';
            const stylishOf = (r) => {
              const p = mapBySku?.[r.sku];
              if (!mapBySku) return { skip: null }; // still loading
              if (!p) return { skip: 'not in the PIM' };
              if (String(p.brand ?? '').toLowerCase().includes('azuni')) return { skip: 'Azuni is not sold on the Stylish stores' };
              return discountFor(promo.stylish_discount, p[msrpKey], market, r.sku);
            };
            // Each market shows its own list (rule 2026-09-30).
            const marketRows = rows.filter((r) => onMarketList(r, market));
            const q = skuQuery.trim().toUpperCase();
            const catOf = (r) => mapBySku?.[r.sku]?.category ?? null;
            const brandOf = (r) => mapBySku?.[r.sku]?.brand ?? null;
            const categories = [...new Set(marketRows.map(catOf).filter(Boolean))].sort();
            const brands = [...new Set(marketRows.map(brandOf).filter(Boolean))].sort();
            // Stock of the market shown: each tab reads its own Odoo warehouse
            // (Canada = CBG, Cambridge; USA = ATL, Flowery Branch).
            const stockRows = stockByMarket?.[market] ?? {};
            const stockOf = (r) => stockRows[r.sku] ?? null;
            const salesOf = (r) => salesByMarket?.[market]?.[r.sku] ?? null;
            const stockStateOf = (r) => {
              const s = stockOf(r);
              return !s ? 'Not tracked' : s.available > 0 ? 'In stock' : 'Out of stock';
            };
            const stockSyncedAt = Object.values(stockRows).reduce((latest, s) => (s.synced_at > (latest ?? '') ? s.synced_at : latest), null);
            const outCount = marketRows.filter((r) => stockStateOf(r) === 'Out of stock').length;
            const isObsolete = (r) => Boolean(mapBySku?.[r.sku]?.is_obsolete);
            const obsoleteCount = marketRows.filter(isObsolete).length;
            // On the list with no promotion price in this market: the product
            // has no price on the promotion's level in this currency (and the
            // file gave none). No channel of the market can take it.
            // A Stylish event: the products its discount cannot reach (no MSRP,
            // no price given in price mode, an Azuni product).
            const noPrice = (r) => (stylishEvent ? Boolean(stylishOf(r).skip) : r[priceKey] == null);
            const noPriceCount = marketRows.filter(noPrice).length;
            const visibleRows = marketRows.filter((r) =>
              (!q || r.sku.toUpperCase().includes(q)) &&
              (!catFilter.length || catFilter.includes(catOf(r))) &&
              (!brandFilter.length || brandFilter.includes(brandOf(r))) &&
              (!stockFilter.length || stockFilter.includes(stockStateOf(r))) &&
              (!obsoleteOnly || isObsolete(r)) &&
              (!noPriceOnly || noPrice(r)),
            );
            const filtering = Boolean(q) || catFilter.length > 0 || brandFilter.length > 0 || stockFilter.length > 0 || obsoleteOnly || noPriceOnly;
            const clearFilters = () => { setSkuQuery(''); setCatFilter([]); setBrandFilter([]); setStockFilter([]); setObsoleteOnly(false); setNoPriceOnly(false); };
            // The rows in the order asked for by a header: what each column
            // shows is what it sorts by, and a row with nothing in that column
            // (no price, stock not tracked) goes last either way.
            const sortValues = {
              sku: (r) => r.sku,
              promo: (r) => {
                if (!stylishEvent) return r[priceKey];
                const d = stylishOf(r);
                return d.skip === undefined ? d.storePrice : null;
              },
              regular: (r) => mapBySku?.[r.sku]?.[stylishEvent ? msrpKey : mapKey],
              stock: (r) => stockOf(r)?.available,
              // Odoo's date as it is stored (YYYY-MM-DD): it sorts as a word
              eta: (r) => inTransit(stockOf(r))?.date,
              sold: (r) => (salesByMarket ? salesOf(r)?.units_90 ?? 0 : null),
            };
            const costSort = sort?.key.startsWith('cost:') ? sort.key.slice(5) : null;
            // (a cost column of the other country's tab sorts nothing here)
            const sortBy = !sort ? null : costSort ? (costKeys.includes(costSort) ? (r) => r.promo_costs?.[costSort] : null) : sortValues[sort.key];
            const shownRows = sortBy ? sortRows(visibleRows, sortBy, sort.dir, { text: sort.key === 'sku' || sort.key === 'eta' }) : visibleRows;
            // The tab labels count each market's list, the very rows its
            // table shows (until 2026-11-11 they counted the rows with a
            // price, so a list of 71 read "USA 40" over a table of 71).
            const countFor = (m) => rows.filter((r) => onMarketList(r, m)).length;
            const marketCounts = { ca: countFor('ca'), us: countFor('us') };
            // A list per country: a monthly promotion, and an event whose
            // countries hold different products (made from a file per country,
            // 2026-11-13). "Edit SKUs" then edits the list of the tab shown, so
            // the other country's list and the file's prices are not touched.
            const listPerMarket = (promo.kind ?? 'monthly') === 'monthly' || rows.some((r) => onMarketList(r, 'ca') !== onMarketList(r, 'us'));
            // The products ticked: of this country's list, whatever the
            // filters show now (the bar says how many they hide). The header's
            // box ticks or unticks the rows shown.
            const pickedRows = marketRows.filter((r) => selected.has(r.sku));
            const pickedShown = shownRows.filter((r) => selected.has(r.sku)).length;
            const allShownPicked = shownRows.length > 0 && pickedShown === shownRows.length;
            const toggleShown = () => setSelected((now) => {
              const next = new Set(now);
              for (const r of shownRows) { if (allShownPicked) next.delete(r.sku); else next.add(r.sku); }
              return next;
            });
            const canRemove = canEdit && promo.status !== 'ended';
            const selectionBar = (sticky) => pickedRows.length > 0 && (
              <SelectionBar
                sticky={sticky}
                skus={pickedRows.map((r) => r.sku)}
                hidden={pickedRows.length - pickedShown}
                removeLabel={listPerMarket ? `Remove from the ${market === 'us' ? 'USA' : 'Canada'} list` : 'Remove'}
                onRemove={canRemove ? () => removeSelected(pickedRows.map((r) => r.sku), listPerMarket ? market : null) : null}
                removing={busy === 'remove'}
                onClear={clearSelection}
              />
            );
            return (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div className="inline-flex rounded-full bg-surface-container p-1">
                    {[['ca', 'Canada'], ['us', 'USA']].filter(([key]) => markets.includes(key)).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={market === key}
                        onClick={() => { if (key !== market) clearSelection(); setMarket(key); }}
                        className={`px-4 py-1.5 rounded-full text-label-lg font-medium transition-colors ${
                          market === key ? 'bg-surface text-on-surface shadow-sm' : 'text-on-surface-variant hover:text-on-surface'
                        }`}
                      >
                        {label}
                        {/* The other tab's count keeps the tab's own gray: dimmed
                            further it fell under the contrast minimum (axe). */}
                        <span className={`ml-1.5 tabular-nums ${market === key ? 'text-on-surface-variant' : ''}`}>
                          {marketCounts[key]}
                        </span>
                      </button>
                    ))}
                  </div>
                  {/* Marketplace portals (BB&B/Overstock…) ask for the promo's
                      part numbers to hand back their promo file — one click
                      instead of picking SKUs out of the table by hand. */}
                  <div className="flex items-center gap-2 flex-wrap">
                  {marketRows.length > 0 && (
                    <CopySkusButton skus={marketRows.map((r) => r.sku)} />
                  )}
                  {/* Add or remove products on every kind (user, 2026-11-12: "tanto
                      en monthly como en todos"). A deal's list is edited here; a
                      monthly promotion has a list per country, so the one of the
                      tab shown opens in the import dialog with its SKUs written
                      out — the same review of what joins and leaves before saving. */}
                  {canEdit && promo.status !== 'ended' && !editingSkus && (
                    <button
                      type="button"
                      title={listPerMarket ? `Add or remove products of the ${market === 'us' ? 'USA' : 'Canada'} list` : 'Add or remove products'}
                      onClick={() => {
                        if (listPerMarket) setImportModal({ market, skus: marketRows.map((r) => r.sku) });
                        else { setSkuText(rows.map((r) => r.sku).join('\n')); setEditingSkus(true); }
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors"
                    >
                      <Pencil className="w-3.5 h-3.5" aria-hidden="true" /> Edit SKUs
                    </button>
                  )}
                  </div>
                </div>

                {marketRows.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative flex-1 min-w-[14rem]">
                      <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-on-surface-variant pointer-events-none" strokeWidth={2} />
                      <input
                        type="text"
                        value={skuQuery}
                        onChange={(e) => setSkuQuery(e.target.value)}
                        placeholder="Filter by SKU"
                        aria-label="Filter the promotion's products by SKU"
                        className="w-full pl-10 pr-10 py-2 rounded-full bg-surface-container-lowest text-body-md text-on-surface placeholder:text-on-surface-variant border border-outline-variant focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-shadow"
                      />
                      {skuQuery && (
                        <button type="button" onClick={() => setSkuQuery('')} className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded-full hover:bg-surface-container text-on-surface-variant transition-colors" title="Clear search" aria-label="Clear search">
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                    <FilterDropdown label="Category" options={categories} selected={catFilter} onChange={setCatFilter} />
                    <FilterDropdown label="Brand" options={brands} selected={brandFilter} onChange={setBrandFilter} />
                    <FilterDropdown label="Stock" options={STOCK_STATES} selected={stockFilter} onChange={setStockFilter} />
                    {outCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setStockFilter(stockFilter.length === 1 && stockFilter[0] === 'Out of stock' ? [] : ['Out of stock'])}
                        aria-pressed={stockFilter.length === 1 && stockFilter[0] === 'Out of stock'}
                        title={`Show only the products with 0 units in ${market === 'ca' ? 'Canada' : 'the USA'}`}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-label-md font-medium whitespace-nowrap transition-colors ${
                          stockFilter.length === 1 && stockFilter[0] === 'Out of stock'
                            ? 'bg-error text-on-error'
                            : 'bg-error-container/50 text-on-error-container hover:bg-error-container'
                        }`}
                      >
                        <AlertTriangle className="w-3.5 h-3.5" />
                        {outCount} out of stock
                      </button>
                    )}
                    {/* On the list without a promotion price: no channel of
                        this market can take them until the product gets its
                        price on the promotion's level. Stays while pressed. */}
                    {(noPriceCount > 0 || noPriceOnly) && (
                      <button
                        type="button"
                        onClick={() => setNoPriceOnly(!noPriceOnly)}
                        aria-pressed={noPriceOnly}
                        title={stylishEvent
                          ? `Show only the products of the ${market === 'ca' ? 'Canada' : 'USA'} list the event's discount cannot reach: no MSRP in ${market === 'ca' ? 'CAD' : 'USD'}, no price given, or an Azuni product`
                          : `Show only the products of the ${market === 'ca' ? 'Canada' : 'USA'} list with no promotion price: they have no ${levelLabel(promotionLevel(promo))} price in ${market === 'ca' ? 'CAD' : 'USD'} (the product's Pricing tab)`}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-label-md font-medium whitespace-nowrap transition-colors ${
                          noPriceOnly
                            ? 'bg-error text-on-error'
                            : 'bg-error-container/50 text-on-error-container hover:bg-error-container'
                        }`}
                      >
                        <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                        {noPriceCount} without a {stylishEvent ? 'discount' : 'promo price'}
                      </button>
                    )}
                    {/* Obsolete products (user, 2026-10-16) in the badge's
                        neutral colors — the mark is a heads-up, not an error.
                        It stays while pressed, so the filter can always be
                        turned off from where it was turned on. */}
                    {(obsoleteCount > 0 || obsoleteOnly) && (
                      <button
                        type="button"
                        onClick={() => setObsoleteOnly(!obsoleteOnly)}
                        aria-pressed={obsoleteOnly}
                        title={`Show only the obsolete products of the ${market === 'ca' ? 'Canada' : 'USA'} list`}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-label-md font-medium whitespace-nowrap transition-colors ${
                          obsoleteOnly
                            ? 'bg-inverse-surface text-on-inverse-surface'
                            : 'bg-inverse-surface/10 text-on-surface hover:bg-inverse-surface/20'
                        }`}
                      >
                        <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                        {obsoleteCount} obsolete
                      </button>
                    )}
                    <span className="text-body-sm text-on-surface-variant tabular-nums whitespace-nowrap">
                      {filtering ? `${visibleRows.length} of ${marketRows.length}` : `${marketRows.length} products`}
                      {filtering && (
                        <button type="button" onClick={clearFilters} className="ml-2 text-primary hover:underline">Clear</button>
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={refreshStock}
                      disabled={busy === 'stock'}
                      aria-busy={busy === 'stock'}
                      title="Pull both markets' stock from Odoo now (it also refreshes every 5 minutes)"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-outline-variant text-label-md font-medium text-on-surface-variant hover:bg-surface-container-low transition-colors disabled:opacity-50 whitespace-nowrap"
                    >
                      {busy === 'stock' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                      {stockSyncedAt ? `Stock ${stockAge(stockSyncedAt)}` : 'Stock not synced yet'}
                    </button>
                  </div>
                )}

                {editingSkus && (
                  <div className="rounded-xl border border-outline-variant p-4 space-y-2">
                    <span className="text-label-lg text-on-surface-variant">Products — one SKU per line</span>
                    <textarea
                      value={skuText}
                      onChange={(e) => setSkuText(e.target.value)}
                      rows={8}
                      aria-label="Products, one SKU per line"
                      className="w-full px-3 py-2 rounded-lg bg-surface-container-low border border-outline-variant font-mono text-body-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/40"
                    />
                    <div className="flex items-center gap-3 flex-wrap">
                      <button type="button" onClick={saveSkus} disabled={busy === 'skus'} className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-primary text-on-primary text-label-md font-semibold disabled:opacity-50">
                        {busy === 'skus' ? <Loader2 className="w-4 h-4 animate-spin" /> : null} Save SKUs
                      </button>
                      <button type="button" onClick={() => setEditingSkus(false)} disabled={busy === 'skus'} className="text-label-md font-medium text-on-surface-variant hover:underline">Cancel</button>
                      <span className="text-body-sm text-on-surface-variant">{parseSkuList(skuText).skus.length} SKUs · added ones take {stylishEvent ? "the event's Stylish discount" : `their ${levelLabel(promotionLevel(promo))} prices`}, removed ones leave the {KIND_NOUN[promo.kind] ?? 'promotion'}.</span>
                    </div>
                    <PromoCheckNotes lines={skuCheckLines} note="You can still save it." />
                  </div>
                )}

                {marketRows.length > 0 && visibleRows.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-outline-variant px-6 py-8 text-center">
                    <p className="text-body-md text-on-surface font-medium">No product in the {market === 'ca' ? 'Canada' : 'USA'} list matches these filters</p>
                    <button type="button" onClick={clearFilters} className="mt-1 text-body-sm text-primary hover:underline">Clear filters</button>
                    {/* products ticked before the filters hid every row */}
                    {pickedRows.length > 0 && <div className="mt-4 text-left">{selectionBar(false)}</div>}
                  </div>
                ) : marketRows.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-outline-variant px-6 py-8 text-center">
                    <p className="text-body-md text-on-surface font-medium">No products on the {market === 'ca' ? 'Canada' : 'USA'} list yet</p>
                    {canEdit && promo.status !== 'ended' && (
                      <p className="text-body-sm text-on-surface-variant mt-1">
                        Use Import list above to add this market: upload its file or paste its SKUs.
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="relative overflow-auto max-h-[65vh] rounded-xl border border-outline-variant" data-lenis-prevent tabIndex={0}>
                    {/* The list scrolls INSIDE the card (data-lenis-prevent —
                        see the AppShell Lenis gotcha) so the header can stay
                        sticky; the background lives on each th because that's
                        the element that actually sticks. */}
                    <table className="w-full text-body-sm">
                      <thead>
                        <tr className="text-on-surface-variant text-label-md">
                          {/* Ticks or unticks the rows shown (a dash while only
                              some are); as narrow as its box, so the columns
                              keep their room. */}
                          <th
                            className="sticky top-0 z-10 bg-surface-container-low border-b border-outline-variant pl-3 pr-1 py-2.5 w-px align-bottom"
                            title={allShownPicked ? 'Unselect the products shown' : filtering ? 'Select the products shown' : 'Select every product'}
                          >
                            <Checkbox
                              checked={allShownPicked}
                              indeterminate={pickedShown > 0}
                              onChange={toggleShown}
                              aria-label={allShownPicked ? `Unselect the ${shownRows.length} products shown` : `Select the ${shownRows.length} products shown`}
                              className="align-middle"
                            />
                          </th>
                          <SortTh sortKey="sku" sort={sort} onSort={onSort} align="left">SKU</SortTh>
                          {/* The titles sit on two lines (user, 2026-11-30: the
                              columns were as wide as their titles — "si es
                              necesario que sea más grueso el header … no hay
                              problema"), so a column is as wide as its numbers. */}
                          <SortTh sortKey="promo" sort={sort} onSort={onSort} title={stylishEvent ? "The price the store shows during the event: the MSRP with the event's discount" : undefined}>Promo<br />{stylishEvent ? 'MSRP' : 'MAP'}</SortTh>
                          <SortTh sortKey="regular" sort={sort} onSort={onSort}>Regular<br />{stylishEvent ? 'MSRP' : 'MAP'}</SortTh>
                          <SortTh sortKey="stock" sort={sort} onSort={onSort} title={market === 'ca' ? 'Units available for use in Canada (Odoo, warehouse CBG)' : 'Units available for use in the USA (Odoo, warehouse ATL)'}>Stock</SortTh>
                          <SortTh sortKey="eta" sort={sort} onSort={onSort} title={`When the product's next units reach our warehouse in ${market === 'ca' ? 'Canada' : 'the USA'}: the Scheduled Date of the transfer on its way to ${market === 'ca' ? 'CBG' : 'ATL'} in Odoo`}>ETA</SortTh>
                          <SortTh sortKey="sold" sort={sort} onSort={onSort} title={`Units sold in ${market === 'ca' ? 'Canada' : 'the USA'} in the last 90 days, every marketplace (Odoo)`}>Sold<br />90 d</SortTh>
                          {costKeys.map((k) => {
                            const m = costMeta(k);
                            const [first, second] = costHeaderLines(m.unit !== (market === 'ca' ? 'CAD' : 'USD') ? `${m.label} (${m.unit})` : m.label);
                            return (
                              <SortTh key={k} sortKey={`cost:${k}`} sort={sort} onSort={onSort}>
                                {first}<br />{second}
                              </SortTh>
                            );
                          })}
                        </tr>
                      </thead>
                      <tbody>
                        {shownRows.map((r) => {
                          const p = mapBySku?.[r.sku];
                          const out = stockStateOf(r) === 'Out of stock';
                          const picked = selected.has(r.sku);
                          return (
                            <tr
                              key={r.id}
                              // A ticked row is gray, not the catalog's primary
                              // tint: here that pale red could not be told from
                              // an out-of-stock row's. Its stock cell still says
                              // it is out.
                              className={`border-t border-outline-variant/40 ${picked ? 'bg-surface-container-high' : out ? 'bg-error-container/30' : 'odd:bg-surface-container-low/30'}`}
                              title={out ? `0 units in ${market === 'ca' ? 'Canada' : 'the USA'}${arrivalText(stockOf(r)) ? ` · ${arrivalText(stockOf(r))}` : ''}` : undefined}
                            >
                              <td className="pl-3 pr-1 py-2 w-px">
                                {/* align-middle: on its baseline the box sat 1 px
                                    higher once it held its check, and the rows
                                    under it moved up as it was ticked */}
                                <Checkbox checked={picked} onChange={() => toggleSelected(r.sku)} aria-label={`Select ${r.sku}`} className="align-middle" />
                              </td>
                              <td className="px-1.5 last:pr-3 py-2 font-mono text-on-surface whitespace-nowrap">
                                {r.sku}
                                {/* The pill in the page's own font (the cell is
                                    mono); -my-1 keeps the row its usual height. */}
                                {p?.is_obsolete && (
                                  <span className="ml-2 inline-flex align-middle -my-1 font-sans"><ObsoleteBadge product={p} /></span>
                                )}
                              </td>
                              {stylishEvent ? (() => {
                                // The store's price with the event's discount; an
                                // approved customer then pays it less the coupon.
                                const d = stylishOf(r);
                                const pays = d.skip === undefined ? Math.round(d.storePrice * (100 - CUSTOMER_OFF)) / 100 : null;
                                return (
                                  <td
                                    className="px-1.5 last:pr-3 py-2 text-right font-semibold text-on-surface tabular-nums"
                                    title={d.skip ? `No discount: ${d.skip}` : pays != null ? `An approved customer pays ${fmt(pays)} with the ${CUSTOMER_OFF}% coupon` : undefined}
                                  >
                                    {d.skip === undefined ? fmt(d.storePrice) : '—'}
                                  </td>
                                );
                              })() : (
                                <td className="px-1.5 last:pr-3 py-2 text-right font-semibold text-on-surface tabular-nums">{fmt(r[priceKey])}</td>
                              )}
                              <td className="px-1.5 last:pr-3 py-2 text-right text-on-surface-variant tabular-nums">{fmt(p?.[stylishEvent ? msrpKey : mapKey])}</td>
                              {(() => {
                                const s = stockOf(r);
                                return (
                                  <td
                                    className={`px-1.5 last:pr-3 py-2 text-right tabular-nums ${!s ? 'text-on-surface-variant/60' : s.available > 0 ? 'text-on-surface' : 'text-error font-semibold'}`}
                                    title={describeStock(s, market)}
                                  >
                                    {s ? s.available : '—'}
                                  </td>
                                );
                              })()}
                              {(() => {
                                // When more reaches the warehouse: the day the
                                // next transfer on its way is scheduled for in
                                // Odoo (user, 2026-12-03 — not the purchase
                                // order's date). A day already past in Odoo
                                // keeps its date and says it is late (a mark
                                // and words, not a colour alone).
                                const o = inTransit(stockOf(r));
                                if (!o) {
                                  return (
                                    <td className="px-1.5 last:pr-3 py-2 text-right text-on-surface-variant/60" title={stockOf(r) ? 'Nothing on its way to the warehouse in Odoo' : undefined}>—</td>
                                  );
                                }
                                const units = o.qty != null ? `${o.qty} in transit · ` : '';
                                return (
                                  <td
                                    className="px-1.5 last:pr-3 py-2 text-right text-on-surface-variant tabular-nums whitespace-nowrap"
                                    title={o.late ? `${units}was due ${fullDay(o.date)} — late in Odoo` : `${units}expected ${fullDay(o.date)}`}
                                  >
                                    {o.late && <AlertTriangle className="inline w-3 h-3 mr-1 align-[-1px]" aria-hidden="true" />}
                                    {o.day}
                                    {o.late && <span className="sr-only"> (late in Odoo)</span>}
                                  </td>
                                );
                              })()}
                              {(() => {
                                // no reading yet: an empty cell, not a 0
                                if (!salesByMarket) return <td className="px-1.5 last:pr-3 py-2" />;
                                const sold = salesOf(r);
                                return (
                                  <td className="px-1.5 last:pr-3 py-2 text-right text-on-surface-variant tabular-nums" title={sold ? `${sold.units_30} in the last 30 days` : 'No sales in the last 90 days'}>{sold ? sold.units_90 : 0}</td>
                                );
                              })()}
                              {costKeys.map((k) => (
                                <td key={k} className="px-1.5 last:pr-3 py-2 text-right text-on-surface-variant tabular-nums">
                                  {fmt(r.promo_costs?.[k])}
                                </td>
                              ))}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    {selectionBar(true)}
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
}

// The bar of the products ticked in a promotion's table (user, 2026-11-26):
// how many, and what can be done with them — copy their SKUs (every role) and
// take them off the list (editors, while the promotion is not over; `onRemove`
// null = not offered). `sticky`: pinned to the foot of the table's own scroll
// box, so it comes up over the rows instead of pushing them down — no row
// moves from under the pointer while boxes are being ticked — and it stays in
// view while the list scrolls, sideways too. `hidden` = ticked products the
// filters do not show now: they are counted, and removed, with the rest.
function SelectionBar({ sticky, skus, hidden, removeLabel, onRemove, removing, onClear }) {
  return (
    <div
      role="group"
      aria-label="Selected products"
      className={`flex items-center gap-x-3 gap-y-2 flex-wrap px-3 py-2 bg-surface-container-high ${sticky ? 'sticky bottom-0 left-0 z-20 border-t border-outline-variant' : 'rounded-xl border border-outline-variant'}`}
    >
      {/* the count takes the room left, so the buttons sit on the right — and
          on a phone they wrap one by one under it, not as a block */}
      <p role="status" className="flex-1 min-w-max text-label-md text-on-surface">
        <span className="font-semibold tabular-nums">{skus.length} selected</span>
        {hidden > 0 && <span className="text-on-surface-variant"> · {hidden} not shown by the filters</span>}
      </p>
      <CopySkusButton skus={skus} title="Copy the selected SKUs, one per line" />
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          disabled={removing}
          aria-busy={removing}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-outline-variant text-label-md text-error hover:bg-error-container hover:text-on-error-container hover:border-error-container transition-colors disabled:opacity-60"
        >
          {removing ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />}
          {removeLabel}
        </button>
      )}
      <button type="button" onClick={onClear} disabled={removing} className="px-1 py-1.5 text-label-md font-medium text-on-surface-variant hover:underline disabled:opacity-60">Clear</button>
    </div>
  );
}

// A column header of a promotion's table that sorts it (the catalog's own
// sortable header: the same button and arrows). `sort` = { key, dir } | null.
function SortTh({ sortKey, sort, onSort, align = 'right', title, children }) {
  const right = align === 'right';
  return (
    <th
      aria-sort={ariaSort(sort, sortKey)}
      title={title}
      className={`sticky top-0 z-10 bg-surface-container-low border-b border-outline-variant px-1.5 last:pr-3 py-2.5 font-medium whitespace-nowrap align-bottom leading-tight ${right ? 'text-right' : 'text-left'}`}
    >
      <SortButton active={sort?.key === sortKey} dir={sort?.dir} right={right} onClick={() => onSort(sortKey)}>{children}</SortButton>
    </th>
  );
}

// One-click copy of a market's promo member SKUs (newline-separated — what
// marketplace portals expect when pasting part numbers into a list box).
function CopySkusButton({ skus, title = "Copy this market's promo SKUs, one per line" }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(skus.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard can be blocked outside secure contexts; fall back to a
      // prompt the user can copy from manually.
      window.prompt('Copy the SKUs below:', skus.join(' '));
    }
  }
  return (
    <button
      type="button"
      onClick={copy}
      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors"
      title={title}
    >
      <MorphIcon
        icon={copied ? Check : Copy}
        size={14}
        reducedMotion="user"
        className={copied ? 'text-success' : ''}
      />
      {copied ? `Copied ${skus.length} SKUs` : `Copy SKUs (${skus.length})`}
    </button>
  );
}

// ============================== Fill marketplace file ==============================

// Every marketplace whose promo submission is a FILE downloaded from its own
// portal and filled by the PIM. One entry per marketplace: the filler does
// the matching, the summary turns its report into the card message.
const FILE_FILLERS = {
  wayfair: {
    group: 'wayfair_ca',
    step: 'promo_file',
    label: 'Wayfair Canada',
    monogram: 'WF',
    monogramCls: 'bg-brand-wayfair/15 text-brand-wayfair',
    hint: "Fills the cost after discount with the WC Wayfair Canada of the promotion's level and keeps only its products.",
    accept: '.xlsx,.xlsm',
    fill: async (file, promo, { task } = {}) => (await LIBS.wayfairPromo.load()).fillWayfairPromoFile(file, promo, 'CAN', { task }),
    summarize: (r) => LIBS.wayfairPromo.get().summarizeWayfairFill(null, r),
  },
  wayfair_us: {
    group: 'wayfair_us',
    step: 'promo_file',
    label: 'Wayfair USA',
    monogram: 'WF',
    monogramCls: 'bg-brand-wayfair/15 text-brand-wayfair',
    hint: "Fills the cost after discount with the WC Wayfair of the promotion's level and keeps only its products.",
    accept: '.xlsx,.xlsm',
    fill: async (file, promo, { task } = {}) => (await LIBS.wayfairPromo.load()).fillWayfairPromoFile(file, promo, 'USA', { task }),
    summarize: (r) => LIBS.wayfairPromo.get().summarizeWayfairFill(null, r),
  },
  // Price change, the pricing file downloaded from Partner Home: the day the
  // promotion starts the MAP goes down to its level (Promo MAP), the day it
  // ends it goes back to Blue.
  wayfair_price_start: {
    group: 'wayfair_ca',
    step: 'price_start',
    label: 'Wayfair Canada · Promo MAP',
    monogram: 'WF',
    monogramCls: 'bg-brand-wayfair/15 text-brand-wayfair',
    hint: "Lowers the MAP of the promotion's products to its level. Upload it the day the promotion starts.",
    accept: '.xlsx,.xlsm',
    fill: async (file, promo, { task } = {}) => (await LIBS.wayfairPriceChange.load()).fillWayfairPriceChangeFile(file, promo, 'CAN', 'promo', { task }),
    summarize: (r) => LIBS.wayfairPriceChange.get().summarizeWayfairPriceChange(r),
  },
  wayfair_us_price_start: {
    group: 'wayfair_us',
    step: 'price_start',
    label: 'Wayfair USA · Promo MAP',
    monogram: 'WF',
    monogramCls: 'bg-brand-wayfair/15 text-brand-wayfair',
    hint: "Lowers the MAP of the promotion's products to its level. Upload it the day the promotion starts.",
    accept: '.xlsx,.xlsm',
    fill: async (file, promo, { task } = {}) => (await LIBS.wayfairPriceChange.load()).fillWayfairPriceChangeFile(file, promo, 'USA', 'promo', { task }),
    summarize: (r) => LIBS.wayfairPriceChange.get().summarizeWayfairPriceChange(r),
  },
  wayfair_price_change: {
    group: 'wayfair_ca',
    step: 'price_change',
    label: 'Wayfair Canada · Back to Blue',
    monogram: 'WF',
    monogramCls: 'bg-brand-wayfair/15 text-brand-wayfair',
    hint: "Puts the promotion's products back at their Blue MAP and cost.",
    accept: '.xlsx,.xlsm',
    fill: async (file, promo, { task } = {}) => (await LIBS.wayfairPriceChange.load()).fillWayfairPriceChangeFile(file, promo, 'CAN', 'blue', { task }),
    saved: { task: 'wayfair_ca:price_start', fill: async (promo, { task } = {}) => (await LIBS.wayfairPriceChange.load()).fillWayfairPriceChangeFromSaved(promo, 'CAN', { task }), note: "Made from the Promo MAP day's file. If Partner Home rejects it, upload a fresh one." },
    summarize: (r) => LIBS.wayfairPriceChange.get().summarizeWayfairPriceChange(r),
  },
  wayfair_us_price_change: {
    group: 'wayfair_us',
    step: 'price_change',
    label: 'Wayfair USA · Back to Blue',
    monogram: 'WF',
    monogramCls: 'bg-brand-wayfair/15 text-brand-wayfair',
    hint: "Puts the promotion's products back at their Blue MAP and cost.",
    accept: '.xlsx,.xlsm',
    fill: async (file, promo, { task } = {}) => (await LIBS.wayfairPriceChange.load()).fillWayfairPriceChangeFile(file, promo, 'USA', 'blue', { task }),
    saved: { task: 'wayfair_us:price_start', fill: async (promo, { task } = {}) => (await LIBS.wayfairPriceChange.load()).fillWayfairPriceChangeFromSaved(promo, 'USA', { task }), note: "Made from the Promo MAP day's file. If Partner Home rejects it, upload a fresh one." },
    summarize: (r) => LIBS.wayfairPriceChange.get().summarizeWayfairPriceChange(r),
  },
  // Menards: their file comes in, F/G/H go out. `analyze` runs first so the
  // products without a level price can be kept blank or taken out.
  menards: {
    group: 'menards',
    step: 'promo_file',
    label: 'Menards',
    monogram: 'ME',
    monogramCls: 'bg-surface-container-high text-on-surface-variant',
    hint: "Fills F, G and H with the prices of the promotion's level.",
    accept: '.xlsx,.xlsm',
    analyze: async (file, promo, opts) => (await LIBS.menards.load()).analyzeMenardsPromoFile(file, promo, opts),
    fill: async (file, promo, opts) => (await LIBS.menards.load()).fillMenardsPromoFile(file, promo, opts),
    summarize: (r) => LIBS.menards.get().summarizeMenardsFill(r),
  },
  menards_price_change: {
    group: 'menards',
    step: 'price_change',
    label: 'Menards · Back to Blue',
    monogram: 'ME',
    monogramCls: 'bg-surface-container-high text-on-surface-variant',
    hint: "Puts the promotion's products back at Blue and leaves out the rest.",
    accept: '.xlsx,.xlsm',
    fill: async (file, promo, { task } = {}) => (await LIBS.menards.load()).fillMenardsBackToBlue(file, promo, { task }),
    saved: { task: 'menards:promo_file', fill: async (promo, { task } = {}) => (await LIBS.menards.load()).fillMenardsBackToBlueFromSaved(promo, { task }) },
    summarize: (r) => LIBS.menards.get().summarizeMenardsBackToBlue(r),
  },
};

// The dialog asks two things: the marketplace, then which of its files (the
// step of the promotion it belongs to). Colours as in the reminder: the
// level each step moves the prices to.
const FILE_GROUPS = [
  { key: 'wayfair_ca', label: 'Wayfair Canada', monogram: 'WF', cls: 'bg-brand-wayfair/15 text-brand-wayfair' },
  { key: 'wayfair_us', label: 'Wayfair USA', monogram: 'WF', cls: 'bg-brand-wayfair/15 text-brand-wayfair' },
  { key: 'menards', label: 'Menards', monogram: 'ME', cls: 'bg-surface-container-high text-on-surface-variant' },
];
const FILE_STEPS = {
  promo_file: { order: 0, label: 'Promotions file', when: 'Before the promotion starts', dot: 'bg-primary' },
  price_start: { order: 1, label: 'Promo MAP', when: 'The day it starts', dot: 'bg-[#f0b27a]' },
  price_change: { order: 2, label: 'Back to Blue', when: 'The day it ends', dot: 'bg-[#4a8ee6]' },
};
// The progress card's title of a filler: "Wayfair USA promo file",
// "Promo MAP — Wayfair Canada", "Back to Blue — Menards".
function fileTaskTitle(def) {
  const market = FILE_GROUPS.find((g) => g.key === def.group)?.label ?? def.label;
  if (def.step === 'price_start') return `Promo MAP — ${market}`;
  if (def.step === 'price_change') return `Back to Blue — ${market}`;
  return `${market} promo file`;
}

// ============================ Marketplace channels ============================

// One line per channel: name, a status chip, and the one action that applies.
// The long explanation of how each channel gets the promo lives on hover.
// The days the promotion runs on each market. Monthly promotions have them
// PER COUNTRY (user rule 2026-09-30 — October: Canada Oct 1–21, USA Oct 1–31);
// flash deals and special events keep one pair, the portal's dates.
// A promotion's name can be changed on its card, whatever its kind or status
// (user, 2026-11-11: "tanto monthly como todas las demás"). It is a label:
// files, sends and automations go by the promotion's id, dates and lists.
function PromoName({ promo, canEdit, onChanged }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(promo.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const clean = name.replace(/\s+/g, ' ').trim();
  const stop = () => { setEditing(false); setError(null); };

  async function save() {
    if (!clean || busy) return;
    setBusy(true);
    setError(null);
    try {
      await renamePromotion(promo, name);
      setEditing(false);
      onChanged?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-3 flex-wrap text-body-sm">
      <span className="text-on-surface-variant">Name</span>
      {!editing ? (
        <>
          <span className="text-on-surface min-w-0 [overflow-wrap:anywhere]">{promo.name}</span>
          {canEdit && (
            <button type="button" onClick={() => { setName(promo.name); setError(null); setEditing(true); }} className="text-label-md font-medium text-primary hover:underline">
              Rename
            </button>
          )}
        </>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); save(); }} className="flex items-center gap-2 flex-wrap min-w-0 flex-1">
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); stop(); } }}
            aria-label="Promotion name"
            autoFocus
            className="min-w-0 flex-1 sm:max-w-md px-2.5 py-1.5 rounded-lg bg-surface-container-low border border-outline-variant text-body-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
          <button type="submit" disabled={busy || !clean || clean === promo.name} className="px-3 py-1.5 rounded-full bg-primary text-on-primary text-label-md font-semibold disabled:opacity-50">Save</button>
          <button type="button" onClick={stop} disabled={busy} className="text-label-md font-medium text-on-surface-variant hover:underline">Cancel</button>
        </form>
      )}
      {error && <span role="alert" className="text-error">{error}</span>}
    </div>
  );
}

function PromoDates(props) {
  return (props.promo.kind ?? 'monthly') === 'monthly' ? <PromoMarketDates {...props} /> : <PromoWideDates {...props} />;
}

// USA and Canada shown and edited apart. Saving writes both markets' days;
// a market shows as custom only where its days differ from its calendar.
function PromoMarketDates({ promo, canEdit, onChanged }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(null); // { us: { start, end }, ca: { start, end } }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const win = { us: promoWindow(promo, 'us'), ca: promoWindow(promo, 'ca') };
  const cal = { us: marketWindow(promo.period, 'us'), ca: marketWindow(promo.period, 'ca') };
  const differs = (m) => win[m].start !== cal[m].start || win[m].end !== cal[m].end;
  const anyCustom = differs('us') || differs('ca');
  const fmt = (ymd) => new Date(`${ymd}T12:00:00`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' });
  const MARKETS = [['us', 'USA'], ['ca', 'Canada']];
  const today = etToday(); // the pickers start today; a day the market already had can stay (user, 2026-11-20)

  function startEditing() {
    setDraft({ us: { start: win.us.start, end: win.us.end }, ca: { start: win.ca.start, end: win.ca.end } });
    setError(null);
    setEditing(true);
  }
  const setDay = (m, k, v) => setDraft((d) => ({ ...d, [m]: { ...d[m], [k]: v } }));

  async function save(toCalendar = false) {
    setBusy(true);
    setError(null);
    try {
      const dates = {};
      for (const [m] of MARKETS) dates[m] = toCalendar ? null : { starts_on: draft[m].start, ends_on: draft[m].end };
      await updatePromotionMarketDates(promo, dates);
      setEditing(false);
      onChanged?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  // Each country in its own block so the two ranges can't be read as one
  // (user request 2026-09-30): a chip per market when shown, a row per market
  // when edited, with the market's calendar as a reference.
  const input = 'px-2.5 py-1.5 rounded-lg bg-surface border border-outline-variant text-body-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/40';
  return (
    <div className="flex items-center gap-3 flex-wrap text-body-sm">
      <span className="text-on-surface-variant">Runs</span>
      {!editing && MARKETS.map(([m, label]) => (
        <span key={m} className="inline-flex items-center gap-2 rounded-full bg-surface-container px-3 py-1">
          <span className="text-label-md font-semibold text-on-surface">{label}</span>
          <span className="text-on-surface">{fmt(win[m].start)} to {fmt(win[m].end)}</span>
          <span className={differs(m) ? 'text-label-md font-medium text-primary' : 'text-label-md text-on-surface-variant'}>
            {differs(m) ? 'custom' : 'calendar'}
          </span>
        </span>
      ))}
      {canEdit && !editing && (
        <button type="button" onClick={startEditing} className="text-label-md font-medium text-primary hover:underline">
          {anyCustom ? 'Change dates' : 'Set custom dates'}
        </button>
      )}
      {editing && draft && (
        <div className="basis-full flex flex-col gap-2">
          {MARKETS.map(([m, label]) => (
            <div key={m} className="flex items-center gap-3 flex-wrap rounded-xl bg-surface-container-low px-3 py-2">
              <span className="w-16 text-label-lg font-semibold text-on-surface">{label}</span>
              <input type="date" value={draft[m].start} min={today} onChange={(e) => setDay(m, 'start', e.target.value)} className={input} aria-label={`${label} first day`} />
              <span className="text-on-surface-variant">to</span>
              <input type="date" value={draft[m].end} min={draft[m].start > today ? draft[m].start : today} onChange={(e) => setDay(m, 'end', e.target.value)} className={input} aria-label={`${label} last day`} />
              <span className="text-label-md text-on-surface-variant">Calendar: {fmt(cal[m].start)} to {fmt(cal[m].end)}</span>
            </div>
          ))}
          <div className="flex items-center gap-3">
            <button type="button" onClick={() => save(false)} disabled={busy || MARKETS.some(([m]) => !draft[m].start || !draft[m].end)} className="px-3 py-1.5 rounded-full bg-primary text-on-primary text-label-md font-semibold disabled:opacity-50">Save</button>
            {anyCustom && <button type="button" onClick={() => save(true)} disabled={busy} className="text-label-md font-medium text-on-surface-variant hover:underline">Back to calendar</button>}
            <button type="button" onClick={() => { setEditing(false); setError(null); }} disabled={busy} className="text-label-md font-medium text-on-surface-variant hover:underline">Cancel</button>
          </div>
        </div>
      )}
      {error && <span role="alert" className="text-error">{error}</span>}
    </div>
  );
}

// Flash deals / special events: one pair of dates for every market.
function PromoWideDates({ promo, canEdit, onChanged }) {
  const [editing, setEditing] = useState(false);
  const [startsOn, setStartsOn] = useState(promo.starts_on ?? '');
  const [endsOn, setEndsOn] = useState(promo.ends_on ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const custom = Boolean(promo.starts_on && promo.ends_on);
  const us = promoWindow(promo, 'us');
  const ca = promoWindow(promo, 'ca');
  const today = etToday(); // the pickers start today; a day the deal already had can stay (user, 2026-11-20)
  const fmt = (ymd) => new Date(`${ymd}T12:00:00`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' });

  async function save(clear = false) {
    setBusy(true);
    setError(null);
    try {
      await updatePromotionDates(promo, clear ? { starts_on: null, ends_on: null } : { starts_on: startsOn, ends_on: endsOn });
      setEditing(false);
      onChanged?.();
      // New dates on a Sinks Direct deal: the stores follow them now (a deal
      // that now runs today goes up, one moved away comes off).
      if (goesToSinksDirect(promo)) sendDealsNow(promo.name);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const input = 'px-2.5 py-1.5 rounded-lg bg-surface-container-low border border-outline-variant text-body-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/40';
  return (
    <div className="flex items-center gap-3 flex-wrap text-body-sm">
      <span className="text-on-surface-variant">Runs</span>
      {custom ? (
        <span className="text-on-surface">{fmt(us.start)} to {fmt(us.end)} <span className="text-on-surface-variant">· {(promo.kind ?? 'monthly') === 'monthly' ? 'custom dates, every market' : marketsLabel(promo)}</span></span>
      ) : (
        <span className="text-on-surface">USA {fmt(us.start)} to {fmt(us.end)} <span className="text-on-surface-variant">·</span> Canada {fmt(ca.start)} to {fmt(ca.end)} <span className="text-on-surface-variant">· market calendar</span></span>
      )}
      {canEdit && !editing && (
        <button type="button" onClick={() => setEditing(true)} className="text-label-md font-medium text-primary hover:underline">
          {custom ? 'Change dates' : 'Set custom dates'}
        </button>
      )}
      {editing && (
        <span className="inline-flex items-center gap-2 flex-wrap">
          <input type="date" value={startsOn} min={today} onChange={(e) => setStartsOn(e.target.value)} className={input} aria-label="First day" />
          <span className="text-on-surface-variant">to</span>
          <input type="date" value={endsOn} min={startsOn > today ? startsOn : today} onChange={(e) => setEndsOn(e.target.value)} className={input} aria-label="Last day" />
          <button type="button" onClick={() => save(false)} disabled={busy || !startsOn || !endsOn} className="px-3 py-1.5 rounded-full bg-primary text-on-primary text-label-md font-semibold disabled:opacity-50">Save</button>
          {custom && (promo.kind ?? 'monthly') === 'monthly' && <button type="button" onClick={() => save(true)} disabled={busy} className="text-label-md font-medium text-on-surface-variant hover:underline">Back to calendar</button>}
          <button type="button" onClick={() => { setEditing(false); setError(null); }} disabled={busy} className="text-label-md font-medium text-on-surface-variant hover:underline">Cancel</button>
        </span>
      )}
      {error && <span role="alert" className="text-error">{error}</span>}
    </div>
  );
}

function PromoChannelsPanel({ promo, canEdit, onFillFile, onMsg, onChanged, defaultOpen = false }) {
  const { templates } = useTemplates();
  const [history, setHistory] = useState({}); // audit target → last export time
  // The automation switches (Settings): Walmart rows say when promo-apply
  // sends them by itself — the day before the market's window opens.
  const [automation, setAutomation] = useState(null);
  useEffect(() => {
    let active = true;
    getAppSetting('promo_automation', {}).then((s) => { if (active) setAutomation(s ?? {}); }).catch(() => {});
    return () => { active = false; };
  }, []);
  const [busy, setBusy] = useState(null);
  const [market, setMarket] = useState('all');
  const [open, setOpen] = useState(defaultOpen);

  // How many discounts of this event each Stylish store carries now.
  const [stylishLive, setStylishLive] = useState({});
  const goesToStylish = (promo.marketplaces ?? []).some((k) => STYLISH_CHANNELS.includes(k));
  useEffect(() => {
    if (!goesToStylish) return undefined;
    let active = true;
    supabase.from('stylish_event_discounts').select('site').eq('promotion_id', promo.id).eq('confirmed', true).then(({ data }) => {
      if (!active) return;
      const live = {};
      for (const r of data ?? []) live[`wix_${r.site}`] = (live[`wix_${r.site}`] ?? 0) + 1;
      setStylishLive(live);
    });
    return () => { active = false; };
  }, [promo.id, goesToStylish]);

  // What a deal made for Sinks Direct has on each of its stores now (the edge
  // function sinksdirect-deals); read again after every send from this page.
  const [dealLive, setDealLive] = useState(null);
  const toSinksDirect = goesToSinksDirect(promo);
  useEffect(() => {
    if (!toSinksDirect) return undefined;
    let active = true;
    const read = () => sinksDirectLive(promo.id).then((live) => { if (active) setDealLive(live); }).catch(() => {});
    read();
    const off = onSinksDirectSent(read);
    return () => { active = false; off(); };
  }, [promo.id, toSinksDirect]);

  // What a deal made for Best Buy or a Walmart has there now (the edge function
  // channel-deals, every 10 minutes): read when the card opens.
  const [apiLive, setApiLive] = useState(null);
  const toApiChannels = goesToApiChannels(promo);
  useEffect(() => {
    if (!toApiChannels) return undefined;
    let active = true;
    channelDealsLive(promo.id).then((live) => { if (active) setApiLive(live); }).catch(() => {});
    return () => { active = false; };
  }, [promo.id, toApiChannels]);

  useEffect(() => {
    let active = true;
    supabase
      .from('audit_log')
      .select('target, occurred_at')
      .eq('entity_type', 'promotion')
      .eq('entity_id', String(promo.id))
      .eq('action', 'export')
      .order('occurred_at', { ascending: false })
      .then(({ data }) => {
        if (!active) return;
        const h = {};
        for (const r of data ?? []) if (!h[r.target]) h[r.target] = r.occurred_at;
        setHistory(h);
      });
    return () => { active = false; };
  }, [promo.id]);

  const day = (iso) => (iso ? new Date(iso).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' }) : null);
  const dayOf = (ymd) => new Date(`${ymd}T12:00:00`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' });

  // Walmart (either market) by hand: pick the SKUs, preview the payload, then
  // send. The promo-apply cron does the whole promotion the day before each
  // window opens; this is for tests, subsets and re-sends.
  const [wmDialog, setWmDialog] = useState(null); // 'ca' | 'us' — the market being sent
  function schedule(ch) {
    setWmDialog(ch.market);
  }

  async function generate(channel, template) {
    setBusy(channel.key);
    // The card: the promotion re-read, the file tools loaded, then the
    // filler's own stages (template, products, fill, the file).
    const task = startTask(`${channel.label} promo file`, { detail: 'Reading the promotion…' });
    try {
      // Files are made from the promotion as it is now, not the page's copy.
      const current = await refreshPromotion(promo);
      task.progress(0.03, 'Loading the file tools…');
      const opts = { task: task.part(0.05, 1) };
      let text;
      if (goesByFile(channel, current) && channel.fileFill === 'walmart_us_deal') {
        // Walmart USA's MK events: the file a person uploads in Seller Center.
        const m = await LIBS.walmartUs.load();
        text = m.summarizeWalmartUsDealFill(channel, await m.fillWalmartUsDealTemplate(template, current, channel, opts));
      } else if (channel.fill === 'amazon') {
        const m = await LIBS.amazon.load();
        text = m.summarizeAmazonFill(channel, await m.fillAmazonPromoTemplate(template, current, channel, opts));
      } else if (channel.fill === 'mirakl') {
        const m = await LIBS.mirakl.load();
        text = m.summarizeMiraklFill(channel, await m.fillMiraklPromoTemplate(template, current, channel, opts));
      } else if (channel.fill === 'rona') {
        const m = await LIBS.rona.load();
        text = m.summarizeRonaFill(channel, await m.fillRonaPromoTemplate(template, current, channel, opts));
      } else if (channel.fill === 'homedepot_ca') {
        // Home Depot Canada hands out one file per product family: every
        // promotions template of the marketplace is filled in one go.
        const m = await LIBS.homeDepotCa.load();
        text = m.summarizeHomeDepotCaFill(channel, await m.fillHomeDepotCaPromoTemplates(channel.templates?.length ? channel.templates : [template], current, channel, opts));
      } else if (channel.fill === 'walmart_ca') {
        const m = await LIBS.walmartCa.load();
        text = m.summarizeWalmartCaFill(channel, await m.fillWalmartCaPromoTemplate(template, current, channel, opts));
      } else if (channel.fill === 'lowes') {
        const m = await LIBS.lowes.load();
        text = m.summarizeLowesFill(channel, await m.fillLowesPromoTemplate(template, current, channel, opts));
      } else if (channel.fill === 'bbb') {
        const m = await LIBS.bbb.load();
        text = m.summarizeBBBFill(channel, await m.fillBBBPromoTemplate(template, current, channel, opts));
      } else {
        const m = await LIBS.generic.load();
        text = m.summarizePromoFill(channel, await m.fillPromoTemplate(template, current, channel, opts));
      }
      task.finish('File downloaded');
      setHistory((h) => ({ ...h, [channel.key]: new Date().toISOString() }));
      onMsg({ tone: 'success', text });
    } catch (err) {
      task.fail(err);
      onMsg({ tone: 'error', text: err.message });
    } finally {
      setBusy(null);
    }
  }

  const allRows = PROMO_CHANNELS
    .filter((ch) => !ch.kinds || ch.kinds.includes(promo.kind ?? 'monthly'))
    .map((ch) => {
      const template = promoTemplateFor(ch, templates, promo.kind ?? 'monthly');
      const templatesAll = promoTemplatesFor(ch, templates, promo.kind ?? 'monthly');
      let status;
      let tone;
      let detail = ch.how ?? '';
      // Walmart: the manual send button — 'schedule' (flash deals, special
      // events, automation off), 'retry' (the automatic send failed or items
      // were rejected), or null while the automation handles it.
      let sendAction = null;
      // A channel that pins this kind to another level than the usual one
      // (Beyond: flash deals at Purple, everywhere else Orange) says so.
      const pinnedLevel = channelLevelFor(ch, promo);
      if (pinnedLevel) detail = `${detail} ${pinnedLevel.charAt(0).toUpperCase() + pinnedLevel.slice(1)} level prices, read from the products when the file is generated.`.trim();
      // A deal this channel takes by a file a person uploads (Walmart USA's MK
      // events, user 2026-11-17): nothing is sent or scheduled for it — its
      // row only says whether the file was generated, and offers Generate.
      const byFile = goesByFile(ch, promo);
      if (byFile) detail = ch.fileHow ?? detail;
      if (ch.kind === 'api' && !byFile) {
        if (ch.discounts) {
          // A Stylish store: what stylish-event-discounts has put on it.
          const w = promoWindow(promo, ch.market);
          const today = etToday();
          const live = stylishLive[ch.key] ?? 0;
          tone = 'muted';
          if (!promo.stylish_discount) status = 'No discount set';
          else if (promo.status === 'ended' || today > w.end) status = live ? `Taking off ${live}` : 'Back at MSRP';
          else if (today < w.start) status = `Starts ${dayOf(w.start)}`;
          else if (live) { status = `${live} live`; tone = 'ok'; }
          else status = 'Going on…';
        } else if (toSinksDirect && SINKS_DIRECT_SITE_OF[ch.key]) {
          // A deal on a Sinks Direct store: what sinksdirect-deals has put on it.
          const w = promoWindow(promo, ch.market);
          const today = etToday();
          const on = dealLive?.[ch.key] ?? { live: 0, failed: 0, pending: 0 };
          detail = ch.dealHow;
          tone = 'muted';
          if (promo.status === 'ended' || today > w.end) status = on.live ? `Taking back ${on.live}` : 'Back at regular prices';
          else if (today < w.start) status = `Starts ${dayOf(w.start)}`;
          else if (on.live) { status = `${on.live} on the store${on.failed ? ` · ${on.failed} not sent` : ''}`; tone = 'ok'; }
          else status = dealLive ? 'Going on…' : 'Checking…';
          if (on.live) detail += ` ${on.live} product${on.live === 1 ? '' : 's'} carry its price there now.`;
          if (on.failed) detail += ` ${on.failed} could not go: Wix no longer has ${on.failed === 1 ? 'that product' : 'those products'} or refused the change (the Activity Log names them).`;
        } else if (toApiChannels && DEAL_API_CHANNELS.includes(ch.key) && automation && automation.enabled !== false && automation[ch.key] !== false) {
          // A deal on Best Buy or a Walmart: what channel-deals has put there.
          const w = promoWindow(promo, ch.market);
          const today = etToday();
          const on = apiLive?.[ch.key] ?? { live: 0, failed: 0, pending: 0 };
          const place = ch.key === 'bestbuy' ? 'Best Buy' : 'Walmart';
          detail = ch.dealHow ?? detail;
          tone = 'muted';
          if (promo.status === 'ended' || today > w.end) status = on.live + on.pending ? `Taking back ${on.live + on.pending}` : 'Back at regular prices';
          else if (today < w.start) status = `Starts ${dayOf(w.start)}`;
          else if (on.live) { status = `${on.live} on ${place}${on.pending ? ` · ${on.pending} on ${on.pending === 1 ? 'its' : 'their'} way` : ''}${on.failed ? ` · ${on.failed} not sent` : ''}`; tone = 'ok'; }
          else if (on.pending) status = `${on.pending} on ${on.pending === 1 ? 'its' : 'their'} way`;
          else if (on.failed) { status = `${on.failed} not sent`; tone = 'warn'; }
          else status = apiLive ? 'Going on…' : 'Checking…';
          if (on.live) detail += ` ${on.live} product${on.live === 1 ? '' : 's'} carry its price there now.`;
          if (on.failed) detail += ` ${on.failed} could not go: ${place} refused the change (the Activity Log says why); the PIM tries again by itself.`;
        } else if (ch.key === 'bestbuy') {
          const sch = promo.bb_schedule;
          status = sch ? `${sch.scheduled} scheduled` : 'Not scheduled';
          tone = sch ? 'ok' : 'muted';
          if (sch) {
            // The window Best Buy really got vs the promotion's dates now (they
            // can change after the send — custom dates set later).
            const w = promoWindow(promo, 'ca');
            const sentStart = sch.start ?? sch.period;
            detail += ` Sent ${day(promo.bb_scheduled_at)} for ${dayOf(sentStart)} to ${dayOf(sch.end)}.`;
            if (promo.status !== 'ended' && (sentStart !== w.start || sch.end !== w.end)) {
              const resend = shiftDay(w.start, -1);
              const auto = (promo.kind ?? 'monthly') === 'monthly' && automation && automation.enabled !== false && automation.bestbuy !== false && resend >= etToday();
              status = auto ? `Re-sends ${dayOf(resend)}` : 'Old dates';
              tone = auto ? 'muted' : 'warn';
              detail += ` The promotion now runs ${dayOf(w.start)} to ${dayOf(w.end)}${auto ? `: the PIM re-sends it with these dates on ${dayOf(resend)}, the day before the Canada window.` : ', but Best Buy still has the dates above.'}`;
            }
          }
        } else if (ch.schedule) {
          // Walmart Canada / USA: the per-feed report the push left behind.
          const sch = promo[`wm_${ch.market}_schedule`];
          const sent = sch ? Math.max(0, (sch.attempted ?? 0) - (sch.itemsFailed ?? 0)) : 0;
          status = sch ? `${sent} scheduled` : 'Not scheduled';
          tone = sch ? (sch.itemsFailed ? 'warn' : 'ok') : 'muted';
          if (sch) detail += ` Sent ${day(promo[ch.stamp])}, feed ${sch.feed_id ?? '?'}${sch.itemsFailed ? `, ${sch.itemsFailed} rejected` : ''}${sch.not_listed ? `, ${sch.not_listed} not listed there` : ''}.`;
          const monthlyAuto = (promo.kind ?? 'monthly') === 'monthly' && automation && automation.enabled !== false && automation[ch.schedule] !== false;
          if (promo.status === 'ended') sendAction = null;
          else if (!monthlyAuto) sendAction = automation ? 'schedule' : null; // flash deals, special events, automation off
          else if (sch) sendAction = sch.itemsFailed ? 'retry' : null;
          else {
            // Not sent yet: promo-apply sends it the day before the market's
            // window opens; the row shows the day it goes live, like Sinks Direct.
            const startDay = promoWindow(promo, ch.market).start;
            const sendDay = shiftDay(startDay, -1);
            const today = etToday();
            if (sendDay >= today) {
              status = `Starts ${dayOf(startDay)}`;
              detail += ` Goes live on Walmart ${dayOf(startDay)} (the ${ch.market === 'ca' ? 'Canada' : 'USA'} window). The PIM sends it by itself on ${dayOf(sendDay)}, the day before, with the Pricing levels of that day.`;
            } else {
              status = 'Not scheduled';
              tone = 'warn';
              detail += ' The automatic send has not gone out — send it by hand.';
              sendAction = 'retry';
            }
          }
        } else if (promo[ch.stamp]) {
          status = `Live since ${day(promo[ch.stamp])}`;
          tone = 'ok';
        } else if (promo.status === 'ended') {
          status = 'Ended';
          tone = 'muted';
        } else {
          status = `Starts ${dayOf(promoWindow(promo, ch.market).start)}`;
          tone = 'muted';
        }
      } else if (ch.priceChange) {
        // Wayfair / Menards: what went back to the portal, from
        // promotions.file_tasks (readable by everyone, unlike the audit log).
        const done = promo.file_tasks ?? {};
        const pf = done[`${ch.key}:promo_file`];
        const ps = done[`${ch.key}:price_start`];
        const pc = done[`${ch.key}:price_change`];
        const generated = pf?.at ?? history[ch.auditTarget ?? ch.key] ?? null;
        const how = (t) => `${t.manual ? 'marked done' : 'filled'}${t.name ? ` by ${t.name}` : ''} ${day(t.at)}`;
        const w = promoWindow(promo, ch.market);
        status = pc ? `Back at Blue ${day(pc.at)}` : ps ? `Promo MAP ${day(ps.at)}` : generated ? `Generated ${day(generated)}` : 'Not generated';
        tone = pc || ps || generated ? 'ok' : 'muted';
        if (pf) detail += ` Promotions file ${how(pf)}.`;
        if (ch.priceStart) detail += ps ? ` Promo MAP ${how(ps)}.` : ` Promo MAP due ${dayOf(w.start)}.`;
        detail += pc ? ` Back to Blue ${how(pc)}.` : ` Back to Blue due ${dayOf(w.end)}.`;
      } else if (history[ch.auditTarget ?? ch.key]) {
        status = `Generated ${day(history[ch.auditTarget ?? ch.key])}`;
        tone = 'ok';
      } else if (byFile && !template) {
        status = 'No template';
        tone = 'warn';
        detail = `Upload ${ch.label}'s MK events file in Templates, marked MK events. ${ch.fileHow ?? ''}`.trim();
      } else if (byFile) {
        status = 'Not generated';
        tone = 'muted';
        detail = `${detail} From ${template.file_name}.`;
      } else if (ch.kind === 'template' && !template) {
        status = 'No template';
        tone = 'warn';
        detail = 'Upload the marketplace\'s promotions template in Templates, marked Promotions.';
      } else {
        status = 'Not generated';
        tone = 'muted';
        if (template) detail = `Generated from ${template.file_name}.`;
      }
      return { ...ch, template, templates: templatesAll, status, tone, detail, sendAction, byFile };
    });
  // A promotion made for chosen marketplaces shows those only.
  const targeted = Boolean(promo.marketplaces?.length);
  const rows = targeted ? allRows.filter((ch) => promo.marketplaces.includes(ch.key)) : allRows.filter((ch) => market === 'all' || ch.market === market);
  const count = (tone) => (targeted ? rows : allRows).filter((r) => r.tone === tone).length;
  const summary = [`${count('ok')} ready`, `${count('muted')} pending`, count('warn') ? `${count('warn')} without template` : null].filter(Boolean).join(' · ');

  const chip = { ok: 'bg-success-container text-on-success-container', warn: 'bg-error-container/60 text-on-error-container', muted: 'bg-surface-container-high text-on-surface-variant' };
  const actionCls = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors disabled:opacity-50';

  return (
    <section className="rounded-xl border border-outline-variant overflow-hidden">
      <header className="pr-4 flex items-center gap-3 bg-surface-container-low">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex-1 min-w-0 px-4 py-2.5 flex items-center gap-2 text-left"
        >
          <ChevronDown className={`w-4 h-4 text-on-surface-variant flex-shrink-0 transition-transform ${open ? '' : '-rotate-90'}`} />
          <span className="text-label-lg text-on-surface font-semibold">Marketplaces</span>
          <span className="text-body-sm text-on-surface-variant truncate">{summary}</span>
        </button>
        {open && !targeted && (
        <div className="inline-flex rounded-full bg-surface-container p-0.5 flex-shrink-0">
          {[['all', 'All'], ['ca', 'Canada'], ['us', 'USA']].map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={market === key}
              onClick={() => setMarket(key)}
              className={`px-3 py-1 rounded-full text-label-md transition-colors ${market === key ? 'bg-surface text-on-surface shadow-sm' : 'text-on-surface-variant hover:text-on-surface'}`}
            >
              {label}
            </button>
          ))}
        </div>
        )}
      </header>
      {open && (
      <ul className="divide-y divide-outline-variant/60">
        {rows.map((ch) => (
          <li key={ch.key} className="flex items-center gap-3 px-4 py-2" title={ch.detail}>
            <span className="w-7 h-7 rounded-lg bg-surface-container-high text-on-surface-variant flex items-center justify-center text-label-sm font-bold flex-shrink-0">{ch.monogram}</span>
            <span className="text-body-md text-on-surface min-w-0 truncate">{ch.label}</span>
            <span className={`ml-auto px-2 py-0.5 rounded-full text-label-sm whitespace-nowrap ${chip[ch.tone]}`}>{ch.status}</span>
            {ch.detail && <span className="sr-only">{ch.detail}</span>}
            <span className="min-w-32 flex flex-wrap items-center justify-end gap-1.5 flex-shrink-0">
              {canEdit && ch.kind === 'api' && ch.schedule && ch.sendAction && (
                <button type="button" onClick={() => schedule(ch)} disabled={busy === ch.key} aria-busy={busy === ch.key} className={actionCls}>
                  {busy === ch.key ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                  {ch.sendAction === 'retry' ? (promo[ch.stamp] ? 'Re-send' : 'Send') : promo[ch.stamp] ? 'Re-send' : 'Schedule'}
                </button>
              )}
              {canEdit && ch.kind === 'portal_file' && (
                <button type="button" onClick={() => onFillFile(ch.filler)} className={actionCls}>Fill file<span className="sr-only"> {ch.label}</span></button>
              )}
              {canEdit && ch.priceStart && (
                <button type="button" onClick={() => onFillFile(ch.priceStart)} className={actionCls}>Promo MAP<span className="sr-only"> {ch.label}</span></button>
              )}
              {canEdit && ch.priceChange && (
                <button type="button" onClick={() => onFillFile(ch.priceChange)} className={actionCls}>Back to Blue<span className="sr-only"> {ch.label}</span></button>
              )}
              {canEdit && ch.template && (
                <button type="button" onClick={() => generate(ch, ch.template)} disabled={busy === ch.key} aria-busy={busy === ch.key} className={actionCls}>
                  {busy === ch.key ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                  Generate<span className="sr-only"> {ch.label}</span>
                </button>
              )}
              {canEdit && (ch.kind === 'template' || ch.byFile) && !ch.template && (
                <Link to="/templates" className="text-label-md text-primary font-medium hover:underline">Upload template</Link>
              )}
            </span>
          </li>
        ))}
      </ul>
      )}
      {wmDialog && (
        <WalmartSendDialog
          promo={promo}
          market={wmDialog}
          onClose={() => setWmDialog(null)}
          onSent={(text) => { onMsg({ tone: 'success', text }); onChanged?.(); }}
        />
      )}
    </section>
  );
}

// ========================= Walmart send dialog ============================

// One dialog for both Walmart markets (`market` 'ca' | 'us'). Preview first
// (the function builds the feed and posts nothing), then send the previewed
// lines. A subset of SKUs does not stamp the promotion as scheduled — that
// is what a one-product test is for.
function WalmartSendDialog({ promo, market, onClose, onSent }) {
  const [text, setText] = useState('');
  const [preview, setPreview] = useState(null); // dry-run report for the current SKU text
  const [result, setResult] = useState(null);   // real send outcome
  const [live, setLive] = useState({});         // walmart sku → live promo read
  const [busy, setBusy] = useState(null);       // 'preview' | 'send' | 'read'
  const [error, setError] = useState(null);

  const label = WALMART_MARKETS[market] ?? 'Walmart';
  const currency = market === 'ca' ? 'CAD' : 'USD';
  const { skus } = parseSkuList(text);
  const subset = skus.length ? skus : null;
  const lines = preview?.lines ?? []; // { sku, price, msrp, promo, start, end } — the same for both feeds
  const day = (iso) => (iso ? String(iso).replace('T', ' ').replace(/Z$/, ' UTC') : '');

  async function runPreview() {
    setBusy('preview'); setError(null); setResult(null); setLive({});
    const task = startTask(`Preview — ${label}`, { detail: 'Building the feed (nothing is sent)…' });
    try {
      const p = await scheduleWalmartPromo(promo, market, { skus: subset, dryRun: true });
      setPreview(p);
      task.finish(`${p?.lines?.length ?? 0} line${p?.lines?.length === 1 ? '' : 's'} ready`);
    } catch (err) {
      task.fail(err);
      setError(err.message);
    } finally {
      setBusy(null);
    }
  }

  async function send() {
    setBusy('send'); setError(null);
    const task = startTask(`Send promo prices — ${label}`, { detail: `Sending ${lines.length} promo price${lines.length === 1 ? '' : 's'} to Walmart…` });
    try {
      const r = await scheduleWalmartPromo(promo, market, { skus: subset });
      setResult(r);
      const sent = Math.max(0, (r.attempted ?? 0) - (r.itemsFailed ?? 0));
      task.finish(`${sent} scheduled${r.itemsFailed ? ` · ${r.itemsFailed} rejected` : ''}`);
      onSent(`${label}: ${sent} promo price${sent === 1 ? '' : 's'} scheduled for ${r.window?.start?.slice(0, 10)} to ${r.window?.end?.slice(0, 10)} (feed ${r.feedId ?? '?'}, ${r.feedStatus ?? 'status pending'})` + (r.itemsFailed ? ` · ${r.itemsFailed} rejected` : ''));
    } catch (err) {
      task.fail(err);
      setError(err.message);
    } finally {
      setBusy(null);
    }
  }

  async function readLive(wsku) {
    setBusy('read'); setError(null);
    try {
      setLive((m) => ({ ...m, [wsku]: null }));
      const r = await readWalmartPromo(wsku, market);
      setLive((m) => ({ ...m, [wsku]: r }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  }

  const skipped = preview ? [
    preview.not_listed ? `${preview.not_listed} not listed on ${label}` : null,
    preview.no_map?.length ? `no MAP ${currency}: ${preview.no_map.slice(0, 8).join(', ')}` : null,
    preview.at_or_above_map?.length ? `promo price at or above MAP: ${preview.at_or_above_map.slice(0, 8).join(', ')}` : null,
    preview.excluded ? `${preview.excluded} excluded from ${label}` : null,
  ].filter(Boolean) : [];

  return (
    <Dialog
      onClose={onClose}
      title={`Send promo prices to ${label}`}
      subtitle="Preview builds the feed without sending. Send posts the previewed lines; Walmart turns the promo on and off by itself."
      maxWidth="max-w-2xl"
      footer={(
        <>
          <button type="button" onClick={onClose} className="px-4 py-2 rounded-full text-label-md text-on-surface-variant hover:bg-surface-container-low">Close</button>
          <button type="button" onClick={runPreview} disabled={busy != null} aria-busy={busy === 'preview'} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low disabled:opacity-50">
            {busy === 'preview' ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
            Preview
          </button>
          <button type="button" onClick={send} disabled={busy != null || !preview || !lines.length || result} aria-busy={busy === 'send'} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-primary text-on-primary text-label-md font-semibold hover:bg-primary/90 disabled:opacity-50">
            {busy === 'send' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            {lines.length ? `Send ${lines.length} to Walmart` : 'Send to Walmart'}
          </button>
        </>
      )}
    >
      <div className="space-y-4">
        <label className="block">
          <span className="text-label-md text-on-surface-variant">SKUs to send, one per line — leave empty for every product of the promotion</span>
          <textarea
            value={text}
            onChange={(e) => { setText(e.target.value); setPreview(null); setResult(null); setLive({}); }}
            rows={3}
            placeholder="B-101N"
            className="mt-1 w-full rounded-xl border border-outline-variant bg-surface px-3 py-2 text-body-md font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
        </label>

        {preview && (
          <div className="space-y-2">
            <p className="text-body-sm text-on-surface">
              {lines.length} line{lines.length === 1 ? '' : 's'} ready · window {preview.window?.start?.slice(0, 10)} to {preview.window?.end?.slice(0, 10)} (ET)
              {preview.listed_known === false ? ' · no Walmart listing snapshot yet, every member goes' : ''}
            </p>
            {lines.length > 0 && (
              <div className="overflow-x-auto rounded-xl border border-outline-variant">
                <table className="w-full text-body-sm">
                  <thead className="bg-surface-container-low text-label-md text-on-surface-variant">
                    <tr>
                      <th className="text-left px-3 py-1.5">Walmart SKU</th>
                      <th className="text-right px-3 py-1.5">Regular</th>
                      <th className="text-right px-3 py-1.5">MSRP</th>
                      <th className="text-right px-3 py-1.5">Promo</th>
                      <th className="text-left px-3 py-1.5">Start</th>
                      <th className="text-left px-3 py-1.5">End</th>
                      <th className="px-3 py-1.5"><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.slice(0, 50).map((l) => (
                      <tr key={l.sku} className="border-t border-outline-variant/60">
                        <td className="px-3 py-1.5 font-mono">{l.sku}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{l.price}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{l.msrp ?? ''}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums font-medium">{l.promo}</td>
                        <td className="px-3 py-1.5 whitespace-nowrap">{day(l.start)}</td>
                        <td className="px-3 py-1.5 whitespace-nowrap">{day(l.end)}</td>
                        <td className="px-3 py-1.5 text-right">
                          <button type="button" onClick={() => readLive(l.sku)} disabled={busy != null} className="text-label-md text-primary hover:underline disabled:opacity-50" title="Read what Walmart holds for this SKU right now">
                            {live[l.sku] === null ? 'Reading…' : 'Read live'}<span className="sr-only"> {l.sku}</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {lines.length > 50 && <p className="px-3 py-1.5 text-label-md text-on-surface-variant">and {lines.length - 50} more</p>}
              </div>
            )}
            {skipped.length > 0 && (
              <p className="text-body-sm text-on-surface-variant">Skipped: {skipped.join(' · ')}</p>
            )}
          </div>
        )}

        {Object.entries(live).filter(([, v]) => v).map(([wsku, v]) => (
          <div key={wsku} className="rounded-xl border border-outline-variant bg-surface-container-lowest px-3 py-2">
            <p className="text-label-md text-on-surface-variant">Walmart holds for {wsku} (HTTP {v.status ?? '?'})</p>
            <pre className="mt-1 max-h-48 overflow-auto text-[11px] leading-snug text-on-surface whitespace-pre-wrap">{JSON.stringify(v.data ?? v, null, 1)}</pre>
          </div>
        ))}

        {result && (
          <div className="rounded-xl border border-outline-variant bg-surface-container-lowest px-3 py-2 text-body-sm">
            <p className="text-on-surface">Feed {result.feedId ?? '?'} · {result.feedStatus ?? 'status pending'} · received {result.itemsReceived ?? '?'}, succeeded {result.itemsSucceeded ?? '?'}, failed {result.itemsFailed ?? 0}{result.itemsProcessing ? `, processing ${result.itemsProcessing}` : ''}</p>
            {result.failed?.length > 0 && (
              <ul className="mt-1 space-y-0.5 text-on-surface-variant">
                {result.failed.map((f, i) => (
                  <li key={i} className="font-mono text-[11px]">{f.sku ?? '?'}: {(f.ingestionErrors?.ingestionError ?? []).map((e) => e.description ?? e.code).join('; ') || f.ingestionStatus}</li>
                ))}
              </ul>
            )}
            <p className="mt-1 text-on-surface-variant">Walmart applies the promo at the start date-time. Read live on a sent SKU to confirm it took.</p>
          </div>
        )}

        {error && (
          <p role="alert" className="text-body-sm rounded-lg px-3 py-2 bg-error-container/60 text-on-error-container">{error}</p>
        )}
      </div>
    </Dialog>
  );
}

function FillMarketplaceFileDialog({ promo, initial = null, onClose, onDone }) {
  const [marketplace, setMarketplace] = useState(initial);
  const [group, setGroup] = useState(initial ? FILE_FILLERS[initial]?.group ?? null : null);
  const groupDef = FILE_GROUPS.find((g) => g.key === group) ?? null;
  const steps = Object.entries(FILE_FILLERS)
    .filter(([, f]) => f.group === group)
    .sort(([, a], [, b]) => FILE_STEPS[a.step].order - FILE_STEPS[b.step].order);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  // A filler with `analyze` pauses here when promotion products are missing
  // from the file: { file, plan } until the person confirms.
  const [pending, setPending] = useState(null);
  const def = marketplace ? FILE_FILLERS[marketplace] : null;
  // Back to Blue: the file saved when the promotion started, if still kept.
  const savedEntry = def?.saved ? promo.file_tasks?.[def.saved.task] ?? null : null;
  const savedFile = savedEntry?.file ? savedEntry : null;
  const shortDay = (v) => new Date(v).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' });

  async function generateFromSaved() {
    setBusy(true);
    setError(null);
    const task = startTask(fileTaskTitle(def), { detail: 'Reading the promotion…' });
    try {
      const current = await refreshPromotion(promo);
      task.progress(0.03);
      const r = await def.saved.fill(current, { task: task.part(0.03, 1) });
      task.finish('File downloaded');
      onDone({ tone: 'success', text: def.summarize(r) });
    } catch (err) {
      task.fail(err);
      setError(err.message);
      setBusy(false);
    }
  }

  // `run`: the card of an upload that was analyzed first (Menards) carries
  // on into the fill — { task, from } — so one upload is one card.
  async function finish(file, opts, run = null) {
    setBusy(true);
    setError(null);
    const task = run?.task ?? startTask(fileTaskTitle(def), { detail: 'Reading the promotion…' });
    const from = run?.from ?? 0;
    try {
      const current = await refreshPromotion(promo);
      task.progress(from + 0.03);
      const r = await def.fill(file, current, { ...opts, task: task.part(from + 0.03, 1) });
      task.finish('File downloaded');
      onDone({ tone: 'success', text: def.summarize(r) });
    } catch (err) {
      task.fail(err);
      setError(err.message);
      setBusy(false);
      setPending(null);
    }
  }

  async function handleUpload(file) {
    if (!file || !def) return;
    if (!def.analyze) return finish(file);
    setBusy(true);
    setError(null);
    const task = startTask(fileTaskTitle(def), { detail: 'Reading the promotion…' });
    try {
      const plan = await def.analyze(file, await refreshPromotion(promo), { task: task.part(0.03, 0.5) });
      if (plan.notInFile?.length) {
        // The dialog asks before writing: the check is done, the fill is
        // another action (and another card).
        task.finish(`File checked — ${plan.notInFile.length} product${plan.notInFile.length === 1 ? '' : 's'} of the promotion not in it`);
        setPending({ file, plan });
        setBusy(false);
        return;
      }
      await finish(file, { plan }, { task, from: 0.5 });
    } catch (err) {
      task.fail(err);
      setError(err.message);
      setBusy(false);
    }
  }

  if (pending) {
    const { file, plan } = pending;
    return (
      <Dialog
        onClose={onClose}
        title={`${plan.notInFile.length} products of the promotion are not in the file`}
        subtitle={`${plan.fills.size} rows of ${file.name} get the ${plan.tierLabel} prices${plan.notInPromo?.length ? `, ${plan.notInPromo.length} rows of other products get the Blue prices` : ''}.`}
        maxWidth="max-w-lg"
      >
        <div className="space-y-4">
          <p className="text-body-sm rounded-lg px-3 py-2 bg-tertiary-container/40 text-on-surface">
            <span className="font-medium">Missing from the file:</span> {plan.notInFile.slice(0, 20).join(', ')}{plan.notInFile.length > 20 ? ` and ${plan.notInFile.length - 20} more` : ''}. Ask Menards to add them, or continue without them.
          </p>
          {error && <p role="alert" className="text-body-sm rounded-lg px-3 py-2 bg-error-container/60 text-on-error-container">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setPending(null)} disabled={busy} className="px-4 py-2 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors">Cancel</button>
            <button type="button" onClick={() => finish(file, { plan })} disabled={busy} className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-primary text-on-primary text-label-md font-semibold hover:opacity-90 transition-opacity disabled:opacity-50">
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : null} Continue without them
            </button>
          </div>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      onClose={onClose}
      title="Fill marketplace file"
      subtitle="Upload the file downloaded from the marketplace's portal — the PIM fills the promo columns and hands it back."
      maxWidth="max-w-lg"
    >
      <div className="space-y-5">
        {/* 1 · the marketplace */}
        <div>
          <p className="text-label-md font-medium text-on-surface-variant mb-2">Marketplace</p>
          <div className="grid grid-cols-3 gap-2">
            {FILE_GROUPS.map((g) => (
              <button
                key={g.key}
                type="button"
                onClick={() => { if (g.key !== group) { setGroup(g.key); setMarketplace(null); } setError(null); }}
                aria-pressed={group === g.key}
                disabled={busy}
                className={`flex flex-col items-center gap-2 px-2 py-3 rounded-xl border transition-colors ${
                  group === g.key
                    ? 'border-primary bg-primary-container/25'
                    : 'border-outline-variant bg-surface hover:bg-surface-container-low'
                }`}
              >
                <span className={`w-9 h-9 rounded-lg flex items-center justify-center text-label-lg font-bold ${g.cls}`}>{g.monogram}</span>
                <span className="text-label-lg font-medium text-on-surface text-center leading-tight">{g.label}</span>
              </button>
            ))}
          </div>
        </div>

        {/* 2 · which of its files: the step of the promotion */}
        {group && (
          <div>
            <p className="text-label-md font-medium text-on-surface-variant mb-2">File</p>
            <div className="space-y-1.5">
              {steps.map(([key, f]) => {
                const s = FILE_STEPS[f.step];
                const on = marketplace === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => { setMarketplace(key); setError(null); }}
                    aria-pressed={on}
                    disabled={busy}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl border text-left transition-colors ${
                      on ? 'border-primary bg-primary-container/25' : 'border-outline-variant bg-surface hover:bg-surface-container-low'
                    }`}
                  >
                    <span className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${s.dot}`} />
                    <span className="flex-1 text-label-lg font-medium text-on-surface">{s.label}</span>
                    <span className="text-body-sm text-on-surface-variant whitespace-nowrap">{s.when}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {def && (
          <div className="space-y-3">
            <p className="text-body-sm text-on-surface-variant leading-relaxed">{def.hint}</p>
            {savedFile && (
              <div className="flex items-center gap-3 rounded-xl border border-primary/30 bg-primary-container/15 px-3.5 py-3">
                <CheckCircle2 className="w-5 h-5 text-primary flex-shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="text-label-lg font-semibold text-on-surface">File saved {shortDay(savedFile.saved_at)}</p>
                  <p className="text-body-sm text-on-surface-variant">
                    {savedFile.skus?.length ?? 0} products · kept until {shortDay(savedFileExpiry(savedFile))}
                  </p>
                  {def.saved.note && <p className="text-body-sm text-on-surface-variant mt-1">{def.saved.note}</p>}
                </div>
                <button
                  type="button"
                  onClick={generateFromSaved}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-primary text-on-primary text-label-md font-semibold hover:opacity-90 transition-opacity disabled:opacity-50 flex-shrink-0"
                >
                  {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                  Generate
                </button>
              </div>
            )}
            {savedEntry && !savedFile && savedEntry.file_expired_at && (
              <p className="text-body-sm rounded-lg px-3 py-2 bg-surface-container text-on-surface-variant">
                The saved file was deleted after 60 days — upload it again. Back to Blue still carries only the {savedEntry.skus?.length ?? 0} products that went out.
              </p>
            )}
            <FileDropzone
              onFile={handleUpload}
              accept={def.accept}
              disabled={busy}
              className="flex flex-col items-center justify-center gap-1 px-4 py-6 rounded-xl border-2 border-dashed border-outline-variant text-center hover:bg-surface-container-low transition-colors"
            >
              <span className="inline-flex items-center gap-2 text-body-md font-medium text-on-surface">
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                {busy ? 'Filling…' : `${savedFile ? 'Or drop a new' : 'Drop the'} ${groupDef?.label ?? ''} file here`}
              </span>
              {!busy && <span className="text-body-sm text-on-surface-variant">{FILE_STEPS[def.step]?.label} · or click to browse</span>}
            </FileDropzone>
          </div>
        )}

        {error && (
          <p role="alert" className="text-body-sm rounded-lg px-3 py-2 bg-error-container/60 text-on-error-container">{error}</p>
        )}
      </div>
    </Dialog>
  );
}

// ============================== Import dialog ==============================

// Guided import: pick the market first; if that market already has data in
// the promotion, the download is the CURRENT data (update path); otherwise
// it's the blank template (new upload path). Then upload the filled file —
// or paste the market's SKUs (2026-11-11): either way it IS that market's
// list, and the other market is not touched.
// `edit` ({ market, skus }): opened from a market's "Edit SKUs" — that market's
// list written out to add or remove lines, with no market to pick and no file.
function ImportPromoDialog({ promo, rows, edit = null, onClose, onImported }) {
  const [market, setMarket] = useState(edit?.market ?? null); // null | 'ca' | 'us'
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [text, setText] = useState(() => (edit ? edit.skus.join('\n') : ''));
  const pastedList = useMemo(() => parseSkuList(text), [text]);

  const marketCount = (m) => (rows ?? []).filter((r) => onMarketList(r, m)).length;
  const counts = { ca: marketCount('ca'), us: marketCount('us') };
  const loaded = market ? counts[market] > 0 : false;
  const marketLabel = market === 'us' ? 'USA' : 'Canada';

  // Nothing is written until the person has seen what the import does (user,
  // 2026-11-11): a market's list is REPLACED, so a wrong file of 5 SKUs used
  // to take every other product off it at once — and off Walmart Canada and
  // Best Buy with it. `pending` is the import waiting for that look:
  // { source, fileName, rows, plan, check, emptySkus }.
  const [pending, setPending] = useState(null);

  // What stops a file is said and nothing is kept (the other country's file,
  // a price that cannot be read, a SKU on two rows, a promo price above the
  // regular MAP, a promo cost that is not under the promo price); the rest is
  // shown with the plan.
  async function review(incoming, meta) {
    const existing = rows ?? await getPromotionPrices(promo.id);
    const products = await loadCheckProducts(incoming.map((r) => r.sku));
    const check = checkMarketList({
      rows: incoming.map((r) => ({ sku: r.sku, price: market === 'us' ? r.promo_price_usd : r.promo_price_cad, costs: r.promo_costs })),
      market,
      kind: promo.kind ?? 'monthly',
      levelFields: LEVEL_FIELDS[promotionLevel(promo)],
      products,
    });
    if (check.errors.length) throw new Error(`Nothing was changed — fix ${check.errors.length === 1 ? 'this' : 'these'} and upload the file again: ${joinProblems(check.errors)}`);
    const valid = incoming.filter((r) => products.has(r.sku));
    if (!valid.length) throw new Error(`None of the SKUs in the ${meta.source === 'list' ? 'list' : 'file'} exist in the PIM — the ${marketLabel} list was left as it is.`);
    setPending({ ...meta, rows: incoming, check, plan: planMarketImport({ existing, incoming: valid, market, onList: onMarketList }) });
  }

  async function handleUpload(file) {
    if (!file) return;
    setBusy(true);
    setError(null);
    setPending(null);
    try {
      const parsed = await parsePromoFile(file);
      const marketCols = parsed.matchedColumns.filter((c) => MARKET_FIELDS[market].includes(c));
      if (!marketCols.length) {
        const other = market === 'us' ? 'Canada' : 'USA';
        throw new Error(`This file has no ${marketLabel} price columns — it looks like a ${other} file. Download the ${marketLabel} template from this dialog.`);
      }
      if (parsed.problems.length) throw new Error(`Nothing was changed — fix ${parsed.problems.length === 1 ? 'this' : 'these'} and upload the file again: ${joinProblems(parsed.problems)}`);
      await review(parsed.rows, { source: 'file', fileName: file.name, emptySkus: parsed.emptySkus });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  // The pasted SKUs become this market's list: a product already on it keeps
  // the price its file gave it, a new one takes its level's prices, and the
  // SKUs not pasted leave the list.
  async function handlePaste() {
    if (!pastedList.skus.length) return;
    setBusy(true);
    setError(null);
    setPending(null);
    try {
      const existing = rows ?? await getPromotionPrices(promo.id);
      await review(marketListRows(existing, pastedList.skus, market), { source: 'list', fileName: null, emptySkus: [], edited: Boolean(edit) });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  // The import itself, once the person has seen the plan: the file IS this
  // market's list (Canada at the file's prices over Orange, the USA at Orange
  // — monthly rule 2026-10-02); the SKUs not in it leave the list. The other
  // market is not touched.
  async function confirmImport() {
    if (!pending) return;
    setBusy(true);
    setError(null);
    const fromList = pending.source === 'list';
    const task = startTask(fromList ? `${marketLabel} list — ${promo.name}` : `Import ${marketLabel} promotion file`, { detail: 'Checking the SKUs against the PIM…' });
    try {
      const r = await addFileToPromotion(promo, pending.rows, market, { task, source: pending.source });
      task.finish(`${r.added} SKUs on the ${marketLabel} list${r.left ? ` · ${r.left} left it` : ''}`);
      onImported(
        `${marketLabel}: ${r.added} SKUs on the list from ${fromList ? 'the pasted list' : pending.fileName}` +
        (r.left ? ` · ${r.left} not in ${fromList ? 'it' : 'the file'} left the ${marketLabel} list` : '') +
        (r.notInPim.length ? ` · not in PIM: ${r.notInPim.join(', ')}` : ''),
        { market, ...r },
      );
    } catch (err) {
      task.fail(err);
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Dialog
      onClose={onClose}
      title={edit ? `Edit the ${marketLabel} list` : "Import a market's list"}
      subtitle={promo.name}
      maxWidth="max-w-lg"
    >
      <div className="space-y-4">
        <div hidden={Boolean(edit)}>
          <p className="text-label-lg text-on-surface-variant mb-2">Which market?</p>
          <div className="grid grid-cols-2 gap-3">
            {[['ca', 'Canada'], ['us', 'USA']].map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={market === key}
                onClick={() => { setMarket(key); setError(null); setPending(null); }}
                className={`rounded-xl border px-4 py-3 text-left transition-colors ${
                  market === key
                    ? 'border-primary bg-primary-container/40'
                    : 'border-outline-variant bg-surface hover:bg-surface-container-low'
                }`}
              >
                <div className="text-body-md font-semibold text-on-surface">{label}</div>
                <div className="text-body-sm text-on-surface-variant mt-0.5">
                  {counts[key] > 0 ? `${counts[key]} SKUs loaded` : 'Not loaded yet'}
                </div>
              </button>
            ))}
          </div>
        </div>

        {market && pending && (
          <ImportPlan pending={pending} promo={promo} market={market} marketLabel={marketLabel} busy={busy} onConfirm={confirmImport} onBack={() => { setPending(null); setError(null); }} />
        )}

        {market && !pending && (
          <div className="rounded-xl bg-surface-container-low/60 p-4 space-y-3">
            {edit ? null : loaded ? (
              <p className="text-body-sm text-on-surface-variant">
                <span className="font-semibold text-on-surface">{marketLabel} is already loaded</span> ({counts[market]} SKUs).
                A new file replaces the {marketLabel} list: its SKUs at {market === 'us' && (promo.kind ?? 'monthly') === 'monthly' ? 'their Orange prices (the USA takes Orange over the file)' : 'its prices'}, and the SKUs not in it leave the list.
              </p>
            ) : (
              <p className="text-body-sm text-on-surface-variant">
                <span className="font-semibold text-on-surface">{marketLabel} isn't loaded yet.</span>{' '}
                Download the blank template, fill it, and upload it here.
              </p>
            )}
            <div className="flex items-center gap-3 flex-wrap" hidden={Boolean(edit)}>
              <button
                type="button"
                onClick={() => (loaded ? downloadPromoMarketData(promo, rows ?? [], market) : downloadPromoTemplate(market))}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container transition-colors"
              >
                {loaded ? 'Download current data' : 'Download blank template'}
              </button>
              <FileDropzone
                onFile={handleUpload}
                accept=".xlsx,.csv"
                disabled={busy}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-primary text-on-primary text-label-md font-semibold hover:opacity-90 transition-opacity"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                {loaded ? 'Upload updated file' : 'Upload filled file'}
              </FileDropzone>
            </div>

            <div className={edit ? 'space-y-2' : 'border-t border-outline-variant/60 pt-3 space-y-2'}>
              <label htmlFor="promo-import-paste" className="block text-label-lg text-on-surface-variant">
                {edit ? `The ${marketLabel} list — one SKU per line. Add or delete lines.` : `Or paste the ${marketLabel} list — one SKU per line`}
              </label>
              <textarea
                id="promo-import-paste"
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={edit ? 12 : 6}
                placeholder={'S-822H\nK-131NR\n…'}
                disabled={busy}
                aria-describedby="promo-import-paste-help"
                className="w-full px-3 py-2 rounded-lg bg-surface border border-outline-variant font-mono text-body-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
              <p id="promo-import-paste-help" className="text-body-sm text-on-surface-variant">
                {edit ? `A line you delete leaves the ${marketLabel} list.` : loaded ? `It replaces the ${marketLabel} list: the SKUs not pasted leave it.` : `It becomes the ${marketLabel} list.`}{' '}
                A new product takes its {levelLabel(promotionLevel(promo))} prices{loaded ? '; one already on the list keeps its price' : ''}.
                {edit && ' You see what joins and what leaves before anything is saved.'}
              </p>
              <div className="flex items-center gap-3 flex-wrap">
                <button
                  type="button"
                  onClick={handlePaste}
                  disabled={busy || pastedList.skus.length === 0}
                  aria-busy={busy}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-primary text-on-primary text-label-md font-semibold hover:opacity-90 transition-opacity disabled:opacity-40"
                >
                  {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : edit ? null : <Plus className="w-4 h-4" />}
                  {edit ? 'Review the changes' : `Save the ${marketLabel} list`}
                </button>
                <span className="text-body-sm text-on-surface-variant">
                  {pastedList.skus.length} SKU{pastedList.skus.length === 1 ? '' : 's'}
                  {pastedList.skipped.length > 0 && ` · ${pastedList.skipped.length} line${pastedList.skipped.length === 1 ? '' : 's'} skipped`}
                </span>
              </div>
            </div>
          </div>
        )}

        {error && (
          <p role="alert" className="text-body-sm rounded-lg px-3 py-2 bg-error-container/60 text-on-error-container">{error}</p>
        )}
      </div>
    </Dialog>
  );
}

// What an import into a promotion would do, shown before anything is written:
// the market's list is replaced, so the person sees how many products join,
// stay and LEAVE it, and confirms. Warnings of the list (lib/promoChecks.js)
// sit under the plan; what stops a file never gets this far.
function ImportPlan({ pending, promo, market, marketLabel, busy, onConfirm, onBack }) {
  const { plan, check, source, fileName, emptySkus, edited } = pending;
  const from = edited ? 'With these changes' : source === 'list' ? 'The pasted list' : fileName;
  const lines = [
    ...marketWarnings(check, market, { level: promotionLevel(promo), withBasics: true }),
    ...(emptySkus?.length ? [{ title: `${emptySkus.length} row${emptySkus.length === 1 ? '' : 's'} of the file left out:`, text: `${listOf(emptySkus)} — no price or cost on ${emptySkus.length === 1 ? 'its' : 'their'} row` }] : []),
  ];
  // What the products that leave lose on the channels already sent.
  const sent = [];
  if (market === 'ca' && plan.left.length) {
    if (promo.wm_ca_scheduled_at) sent.push('Walmart Canada takes its promo off them');
    if (promo.bb_scheduled_at) sent.push("Best Buy's discounts are sent again without them");
  }
  const money = (v) => (v == null ? 'none' : v);
  return (
    <div className="rounded-xl bg-surface-container-low/60 p-4 space-y-3">
      <p className="text-body-md text-on-surface">
        <span className="font-semibold">{from}</span> — the {marketLabel} list would have {plan.total} product{plan.total === 1 ? '' : 's'}:
      </p>
      <ul className="text-body-sm text-on-surface space-y-1 [overflow-wrap:anywhere]">
        <li><span className="font-semibold">{plan.joined.length} join it</span>{plan.joined.length > 0 && <span className="text-on-surface-variant">: {listOf(plan.joined)}</span>}</li>
        <li>
          <span className="font-semibold">{plan.stay} stay</span>
          {plan.repriced.length > 0 && <span className="text-on-surface-variant"> · {plan.repriced.length} with another price in the file: {listOf(plan.repriced.map((r) => `${r.sku} ${money(r.from)} → ${money(r.to)}`), 6)}</span>}
        </li>
        <li className={plan.left.length ? 'text-error' : undefined}>
          <span className="font-semibold">{plan.left.length} leave it</span>{plan.left.length > 0 && <span>: {listOf(plan.left)}</span>}
        </li>
      </ul>
      {plan.left.length > 0 && (
        <p className="text-body-sm text-on-surface-variant">
          The {marketLabel} list is replaced: {plan.left.length === 1 ? 'that product is' : `those ${plan.left.length} products are`} no longer in the promotion in {market === 'us' ? 'the USA' : 'Canada'}{sent.length ? ` — ${sent.join(', and ')}` : ''}.
        </p>
      )}
      <PromoCheckNotes lines={lines} />
      <div className="flex items-center gap-3 flex-wrap">
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy}
          aria-busy={busy}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-primary text-on-primary text-label-md font-semibold hover:opacity-90 transition-opacity disabled:opacity-40"
        >
          {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="w-4 h-4" aria-hidden="true" />}
          {plan.left.length || plan.stay ? `Replace the ${marketLabel} list` : `Save the ${marketLabel} list`}
        </button>
        <button type="button" onClick={onBack} disabled={busy} className="text-label-lg font-medium text-on-surface-variant hover:underline">Back</button>
      </div>
    </div>
  );
}

function ActionButton({ icon: Icon, label, busy, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      aria-busy={busy}
      className="inline-flex items-center gap-2 px-4 py-2 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors disabled:opacity-40"
    >
      {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Icon className="w-3.5 h-3.5" strokeWidth={2} />}
      {label}
    </button>
  );
}
