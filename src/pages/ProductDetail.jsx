import { useState, useEffect, useMemo, useRef, lazy, Suspense } from 'react';
import { useParams, Link, useSearchParams, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Camera,
  CheckCircle2,
  ClipboardList,
  Ruler,
  DollarSign,
  ImageIcon,
  Store,
  Pencil,
  Save,
  X,
  Loader2,
  Link2,
  Plus,
  Trash2,
  FileText,
  History,
  Sparkles,
  Copy as CopyIcon,
  Info,
  Download,
  Fingerprint,
  ExternalLink,
  Ban,
  ShoppingBag,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { startTask } from '@/lib/taskProgress';
import { FIELD_HELP } from '@/features/products/lib/fieldHelp';
import { ThinkingOrb } from 'thinking-orbs';
import { useProduct } from '@/features/products/hooks/useProduct';
import { useProductMedia } from '@/features/media/hooks/useProductMedia';
import { updateProduct, getProduct, deleteProducts } from '@/features/products/api/products';
import { generateKeywords } from '@/features/products/api/keywords';
import { useConfirm } from '@/components/ui/ConfirmProvider';
import { useVariants } from '@/features/products/hooks/useVariants';
import { VARIANT_DISTINGUISHING, NEVER_PROPAGATE, prettifyKey, readField } from '@/features/products/lib/variantFields';
import { upcProblem } from '@/features/import/lib/upcCheck';
import { PRICE_KEYS, priceProblems, priceNotes, changedPriceKeys } from '@/features/products/lib/priceRules';
import Dialog from '@/components/ui/Dialog';
import { getThumbnailUrl, thumbFallback } from '@/features/media/api/media';
import { formatCAD, formatCategory, formatDate, formatTimeAgo } from '@/lib/format';
import StatusBadge from '@/features/products/components/StatusBadge';
import ObsoleteBadge from '@/features/products/components/ObsoleteBadge';
import StockBadge from '@/features/products/components/StockBadge';
import { getStockFor } from '@/features/pricing/api/inventory';
import { sendToOdoo, changedOdooFields, odooFieldsOf } from '@/features/odoo/api/odooPush';
import ProductSalesCard from '@/features/pricing/components/ProductSalesCard';
import { WIX_SITES, DEFAULT_WIX_SITE, wixSiteSells, wixSitesFor } from '@/features/syndication/lib/wixSites';
import { isExcluded, wixExclusionKey, marketplaceLabel, templateMarketplaceKey } from '@/features/syndication/lib/marketplaces';
import { latestSnapshotItem } from '@/features/syndication/lib/channels';
import RichTextEditor from '@/components/ui/LazyRichTextEditor';
import { preloadRichTextEditor } from '@/components/ui/preloadRichTextEditor';
import Skeleton from '@/components/ui/Skeleton';
import VariantsSection from '@/features/products/components/VariantsSection';
import { useTemplates } from '@/features/templates/hooks/useTemplates';
import { templateMatchesProduct, purposesIn, templatePurpose, templatePurposeLabel } from '@/features/templates/api/templates';
import { logListingExport } from '@/features/syndication/lib/listingExportLog';
import ExportPurposeDialog from '@/features/templates/components/ExportPurposeDialog';
import LowesMerchantDialog from '@/features/templates/components/LowesMerchantDialog';
import RonaListingDialog from '@/features/templates/components/RonaListingDialog';
import { ronaListingChoices, ronaTemplateKind } from '@/features/syndication/lib/ronaTemplates';
import { useAuth } from '@/features/auth/AuthContext';
import { useLengthUnit, toDisplayLength, withUnit, toFractionLength, weightUnitFor, toDisplayWeight } from '@/features/products/lib/units';
import UnitToggle from '@/components/ui/UnitToggle';

// Loaded on first use (performance pass 2026-09-29): the Media, Marketplaces
// and Aliases tabs, the marketplace cards and the dialogs stay out of the
// page's first download; the exporters and the Wix push load on click, and
// the description editor when someone edits (LazyRichTextEditor).
const MediaSection = lazy(() => import('@/features/media/components/MediaSection'));
const DocumentsSection = lazy(() => import('@/features/media/components/DocumentsSection'));
const WixSyndicationCard = lazy(() => import('@/features/syndication/components/WixSyndicationCard'));
const WayfairProductCard = lazy(() => import('@/features/syndication/components/WayfairProductCard'));
const WayfairAdditionCard = lazy(() => import('@/features/syndication/components/WayfairAdditionCard'));
const WalmartProductCard = lazy(() => import('@/features/syndication/components/WalmartProductCard'));
const BestBuyProductCard = lazy(() => import('@/features/syndication/components/BestBuyProductCard'));
const WalmartAdditionCard = lazy(() => import('@/features/syndication/components/WalmartAdditionCard'));
const ChannelPushBar = lazy(() => import('@/features/syndication/components/ChannelPushBar'));
const ChannelExclusionsCard = lazy(() => import('@/features/syndication/components/ChannelExclusionsCard'));
const AliasesTab = lazy(() => import('@/features/products/components/AliasesTab'));
const WhereToBuyTab = lazy(() => import('@/features/products/components/WhereToBuyTab'));
const ProductHistoryDialog = lazy(() => import('@/features/products/components/ProductHistoryDialog'));
const CreateProductDialog = lazy(() => import('@/features/products/components/CreateProductDialog'));

// Data-driven dropdown suggestions (the distinct values the catalog already
// uses), shared across product visits for a few minutes — the page used to
// scan the whole catalog on every visit for dropdowns only Edit mode shows.
const SUGGESTIONS_TTL_MS = 5 * 60 * 1000;
// Open-vocabulary fields (SUGGEST_COLUMNS / SUGGEST_ATTRS / SUGGEST_FROM in
// suggestFields.js, shared with the PIM's Excel): their dropdown lists what the
// catalog already uses (the fixed lists live in fieldOptions.js).
const SKU_TYPES = [STRAINER_TYPE, DECK_PLATE_TYPE, DRAIN_TYPE];
let suggestionsCache = null; // { at, promise }
function loadSuggestions() {
  if (!suggestionsCache || Date.now() - suggestionsCache.at > SUGGESTIONS_TTL_MS) {
    const attrs = [...SUGGEST_ATTRS, ...Object.keys(SUGGEST_FROM), ...Object.keys(SUGGEST_BORROWED)];
    const promise = supabase
      .from('products')
      .select(['sku', 'brand', 'category', 'workflow_status', ...SUGGEST_COLUMNS,
        ...attrs.map((k) => `${k}:attributes->>${k}`)].join(', '))
      .then(({ data, error }) => {
        if (error || !data) throw error ?? new Error('no data');
        const collect = (key, keep = () => true) =>
          [...new Set(data.filter(keep).map((r) => r[key]).filter((v) => v && String(v).trim()))].sort();
        const out = {};
        for (const k of [...SUGGEST_COLUMNS, ...SUGGEST_ATTRS]) out[k] = collect(k);
        for (const [k, keep] of Object.entries(SUGGEST_FROM)) out[k] = collect(k, keep);
        // A field that lists another field's values too (a sink's Faucet
        // Finish: the finishes the catalog's faucets have).
        for (const [k, { from, keep }] of Object.entries(SUGGEST_BORROWED)) out[k] = [...new Set([...collect(from, keep), ...collect(k)])].sort();
        // The SKUs other products point at (strainers, deck plates, drains).
        out.skusByType = Object.fromEntries(SKU_TYPES.map((t) => [t,
          data.filter((r) => r.product_type === t && r.workflow_status !== 'archived')
            .map((r) => ({ sku: r.sku, brand: r.brand }))
            .sort((a, b) => a.sku.localeCompare(b.sku))]));
        return out;
      });
    suggestionsCache = { at: Date.now(), promise };
    promise.catch(() => { suggestionsCache = null; });
  }
  return suggestionsCache.promise;
}
function forgetSuggestions() {
  suggestionsCache = null;
}

// What a tab shows while its code arrives (a fraction of a second).
function TabFallback() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-40 w-full rounded-2xl" />
      <Skeleton className="h-64 w-full rounded-2xl" />
    </div>
  );
}

// ===================== Constants =====================

const TABS = [
  { key: 'overview', label: 'Overview', icon: ClipboardList },
  { key: 'specs', label: 'Specifications', icon: Ruler },
  { key: 'content', label: 'Content', icon: FileText },
  { key: 'pricing', label: 'Pricing', icon: DollarSign },
  { key: 'media', label: 'Media', icon: ImageIcon },
  { key: 'marketplaces', label: 'Marketplaces', icon: Store },
  { key: 'aliases', label: 'Aliases', icon: Fingerprint },
  { key: 'where_to_buy', label: 'Where to Buy', icon: ShoppingBag },
];

const WORKFLOW_OPTIONS = [
  { value: 'new', label: 'New' },
  { value: 'in_review', label: 'In Review' },
  { value: 'ready_to_sell', label: 'Ready to Sell' },
  { value: 'archived', label: 'Archived' },
];

import { CATEGORY_OPTIONS, isFaucetCategory, hasCraftsmanship, hasCutOut } from '@/features/products/lib/categories';
import { BRAND_OPTIONS } from '@/features/products/lib/brands';
import { hasDeckMeasures } from '@/features/products/lib/categories';
import { COUNTRY_NAMES } from '@/features/products/lib/countries';
import {
  YES_NO_OPTIONS, YES_NO_DNA_OPTIONS, COMPLIANCE_OPTIONS, MANUFACTURER_OPTIONS, COLOR_OPTIONS, FINISH_TYPE_OPTIONS,
  WARRANTY_OPTIONS, WARRANTY_LENGTH_OPTIONS, CRAFTSMANSHIP_OPTIONS, SINK_SHAPE_OPTIONS,
  INSTALLATION_TYPE_OPTIONS, GAUGE_OPTIONS, BOWL_CONFIGURATION_OPTIONS, BASIN_SPLIT_OPTIONS,
  DRAIN_LOCATION_OPTIONS, FAUCET_SHAPE_OPTIONS, SPOUT_TYPE_OPTIONS, SPRAY_TYPE_OPTIONS,
  SPRAY_ACTIVATION_OPTIONS, SENSOR_ACTIVATION_OPTIONS, HANDLE_STYLE_OPTIONS, MAX_FLOW_RATE_OPTIONS,
  BOWL_COUNT_OPTIONS, HANDLE_COUNT_OPTIONS, HOLE_COUNT_OPTIONS, PIECE_COUNT_OPTIONS, SPOUT_ROTATION_OPTIONS, SINK_RADIUS_OPTIONS,
  STRAINER_TYPE, DECK_PLATE_TYPE, DRAIN_TYPE, skusOfType,
} from '@/features/products/lib/fieldOptions';
import { SUGGEST_COLUMNS, SUGGEST_ATTRS, SUGGEST_FROM, SUGGEST_BORROWED } from '@/features/products/lib/suggestFields';
import { faucetIncluded, INCLUDED_FAUCET_TYPES } from '@/features/products/lib/includedFaucet';

const MAX_BULLETS = 12;

// Color is a column (EditableField takes { value, label } options).
const COLOR_SELECT = COLOR_OPTIONS.map((c) => ({ value: c, label: c }));

// Helper to read a value from product.attributes JSONB
function attr(product, key) {
  return product.attributes?.[key] ?? null;
}

// List attributes are edited as "A; B" text and stored as arrays.
const LIST_ATTRS = new Set([
  'accessories_included', 'durability_tags', 'keywords_en', 'keywords_fr',
]);

// Attribute keys that must be coerced to numbers on save.
const NUMBER_ATTRS = new Set([
  'number_of_bowls', 'sink_radius_mm', 'drain_diameter_in', 'product_weight_lb', 'left_bowl_depth_in', 'right_bowl_depth_in',
  'min_external_cabinet_size_in', 'min_internal_cabinet_size_in', 'max_deck_thickness_in',
  'number_of_pieces', 'number_of_installation_holes', 'number_of_handles',
  'faucet_height_in', 'spout_reach_in', 'spout_height_in',
  'install_hole_diameter_mm', 'install_hole_diameter_in', 'number_of_faucet_holes',
  'spout_rotation_degrees',
  'master_carton_quantity', 'master_carton_weight_lb',
]);


function joinList(v) {
  if (Array.isArray(v)) return v.join('; ');
  return v ?? '';
}

// A value that means "no value". Used so a field going from absent (null) to an
// empty default (false / '' / []) is NOT treated as an edit — otherwise editing
// a faucet would flag sink-only booleans (low_divider, has_grooves…) as changes.
const isEmptyish = (v) =>
  v === null || v === undefined || v === '' || v === false || (Array.isArray(v) && v.length === 0);
const bothEmpty = (a, b) => isEmptyish(a) && isEmptyish(b);
// Faucet Finish, Faucet Material and Faucet Type describe the faucet a sink
// comes with: with Faucet Included off they are not shown, and a save keeps none.
const INCLUDED_FAUCET_DETAILS = ['_faucet_finish', '_faucet_material', '_faucet_type'];
const settleIncludedFaucet = (form) => (form._faucet_included || !INCLUDED_FAUCET_DETAILS.some((k) => form[k])
  ? form
  : { ...form, ...Object.fromEntries(INCLUDED_FAUCET_DETAILS.map((k) => [k, ''])) });

// ===================== Form helpers =====================

function buildEditForm(product) {
  const a = product.attributes ?? {};
  const form = {
    // Direct columns
    model_name: product.model_name ?? '',
    family_number: product.family_number ?? '',
    brand: product.brand ?? '',
    category: product.category ?? '',
    series: product.series ?? '',
    product_type: product.product_type ?? '',
    workflow_status: product.workflow_status ?? '',
    // The obsolete mark (user, 2026-10-16): only obsolete or not.
    is_obsolete: product.is_obsolete ?? false,
    material: product.material ?? '',
    finish: product.finish ?? '',
    color: product.color ?? '',
    factory_code: product.factory_code ?? '',
    msrp_cad: product.msrp_cad ?? '',
    map_cad: product.map_cad ?? '',
    cost_cad_rona_hd: product.cost_cad_rona_hd ?? '',
    cost_cad_wayfair_sod: product.cost_cad_wayfair_sod ?? '',
    msrp_usd: product.msrp_usd ?? '',
    map_usd: product.map_usd ?? '',
    map_orange_cad: product.map_orange_cad ?? '',
    map_orange_usd: product.map_orange_usd ?? '',
    map_purple_cad: product.map_purple_cad ?? '',
    map_purple_usd: product.map_purple_usd ?? '',
    cost_cad_rona_hd_orange: product.cost_cad_rona_hd_orange ?? '',
    cost_cad_rona_hd_purple: product.cost_cad_rona_hd_purple ?? '',
    cost_cad_wayfair_sod_orange: product.cost_cad_wayfair_sod_orange ?? '',
    cost_cad_wayfair_sod_purple: product.cost_cad_wayfair_sod_purple ?? '',
    cost_usd_lowes_sod_bbb_orange: product.cost_usd_lowes_sod_bbb_orange ?? '',
    cost_usd_lowes_sod_bbb_purple: product.cost_usd_lowes_sod_bbb_purple ?? '',
    cost_usd_wayfair_orange: product.cost_usd_wayfair_orange ?? '',
    cost_usd_wayfair_purple: product.cost_usd_wayfair_purple ?? '',
    cost_usd_menards_orange: product.cost_usd_menards_orange ?? '',
    cost_usd_menards_purple: product.cost_usd_menards_purple ?? '',
    map_usd_wayfair_ca: product.map_usd_wayfair_ca ?? '',
    map_usd_wayfair_ca_orange: product.map_usd_wayfair_ca_orange ?? '',
    map_usd_wayfair_ca_purple: product.map_usd_wayfair_ca_purple ?? '',
    cost_usd_wayfair_ca: product.cost_usd_wayfair_ca ?? '',
    cost_usd_wayfair_ca_orange: product.cost_usd_wayfair_ca_orange ?? '',
    cost_usd_wayfair_ca_purple: product.cost_usd_wayfair_ca_purple ?? '',
    map_usd_costco: product.map_usd_costco ?? '',
    map_usd_costco_orange: product.map_usd_costco_orange ?? '',
    map_usd_costco_purple: product.map_usd_costco_purple ?? '',
    cost_usd_costco: product.cost_usd_costco ?? '',
    cost_usd_costco_orange: product.cost_usd_costco_orange ?? '',
    cost_usd_costco_purple: product.cost_usd_costco_purple ?? '',
    cost_usd_lowes_sod_bbb: product.cost_usd_lowes_sod_bbb ?? '',
    cost_usd_wayfair: product.cost_usd_wayfair ?? '',
    cost_usd_menards: product.cost_usd_menards ?? '',
    shipping_weight_lb: product.shipping_weight_lb ?? '',
    description: product.description ?? '',
    // QuickBooks description and Ribbon are no longer edited here (user,
    // 2026-10-05); their stored values stay (import name fallback, Wix ribbon).
    notes: product.notes ?? '',
    standards_compliance: product.standards_compliance ?? '',

    // From attributes JSONB
    _upc: a.upc ?? '',
    _warranty: a.warranty ?? '',
    _warranty_length: a.warranty_length ?? '',
    _manufacturer: a.manufacturer ?? '',
    _country_of_origin: a.country_of_origin ?? '',
    _hs_code: a.hs_code ?? '',
    _hs_code_ca: a.hs_code_ca ?? '',
    _installation_type: joinList(a.installation_type),
    _sink_shape: a.sink_shape ?? '',
    _gauge: a.gauge ?? '',
    _number_of_bowls: a.number_of_bowls ?? '',
    _bowl_configuration: a.bowl_configuration ?? '',
    _basin_split: a.basin_split ?? '',
    _low_divider: a.low_divider ?? false,
    _strainer_model: a.strainer_model ?? '',
    _sink_radius_mm: a.sink_radius_mm ?? '',
    _drain_diameter_in: a.drain_diameter_in ?? '',
    _drain_hole_location: a.drain_hole_location ?? '',
    _has_grooves: a.has_grooves ?? false,
    _includes_grids: a.includes_grids ?? false,
    // A sink sold with its faucet (user, 2026-11-27). The switch opens on what
    // the PIM tells the marketplaces today: on too for a sink where it was
    // never touched and whose Included Accessories name a faucet.
    _faucet_included: faucetIncluded(product),
    _faucet_finish: a.faucet_finish ?? '',
    _faucet_material: a.faucet_material ?? '',
    _faucet_type: a.faucet_type ?? '',
    _craftsmanship: a.craftsmanship ?? '',
    _product_weight_lb: a.product_weight_lb ?? '',
    _external_dimensions_in: a.external_dimensions_in ?? { length: '', width: '', depth: '' },
    _internal_dimensions_in: a.internal_dimensions_in ?? { length: '', width: '', depth: '' },
    _cut_out_dimensions_in: a.cut_out_dimensions_in ?? { length: '', width: '', depth: '' },
    _shipping_dimensions_in: a.shipping_dimensions_in ?? { length: '', width: '', height: '' },
    _master_carton_dimensions_in: a.master_carton_dimensions_in ?? { length: '', width: '', height: '' },
    _min_external_cabinet_size_in: a.min_external_cabinet_size_in ?? '',
    _min_internal_cabinet_size_in: a.min_internal_cabinet_size_in ?? '',
    _max_deck_thickness_in: a.max_deck_thickness_in ?? '',
    _bullet_points: a.bullet_points ?? [],
    _accessories_included: joinList(a.accessories_included),
    _durability_tags: joinList(a.durability_tags),
    _keywords_en: joinList(a.keywords_en),
    _keywords_fr: joinList(a.keywords_fr),
    _number_of_pieces: a.number_of_pieces ?? '',
    _scc_compliant: a.scc_compliant ?? '',
    _safety_listings: a.safety_listings ?? '',
    _upc_certified: a.upc_certified ?? '',
    _vermont_act_193_compliant: a.vermont_act_193_compliant ?? '',
    _general_title_en: a.general_title_en ?? '',
    _general_title_fr: a.general_title_fr ?? '',
    _description_fr: a.description_fr ?? '',
    _bullet_points_fr: a.bullet_points_fr ?? [],
  };

  // Seed every remaining SCALAR attribute so its current value shows on edit
  // (e.g. number_of_handles, spout_type, certifications). Arrays and objects
  // are skipped — they're handled explicitly above (bullets, dimensions,
  // LIST_ATTRS) and would corrupt on save if treated as plain text.
  for (const [k, v] of Object.entries(a)) {
    const fk = '_' + k;
    if (fk in form) continue;
    if (v !== null && typeof v === 'object') continue;
    form[fk] = v ?? '';
  }

  return form;
}

// Wayfair Canada's own levels, in USD (its supplier account is priced in US dollars).
const WAYFAIR_CA_KEYS = ['map_usd_wayfair_ca', 'map_usd_wayfair_ca_orange', 'map_usd_wayfair_ca_purple', 'cost_usd_wayfair_ca', 'cost_usd_wayfair_ca_orange', 'cost_usd_wayfair_ca_purple'];
// Costco Canada's own levels, in USD like Wayfair Canada's: its MAP and cost go apart from Canada's (user, 2026-11-23).
const COSTCO_CA_KEYS = ['map_usd_costco', 'map_usd_costco_orange', 'map_usd_costco_purple', 'cost_usd_costco', 'cost_usd_costco_orange', 'cost_usd_costco_purple'];

const NUMBER_COLUMNS = new Set([
  'family_number', 'msrp_cad', 'map_cad', 'cost_cad_rona_hd', 'cost_cad_wayfair_sod',
  'msrp_usd', 'map_usd', 'cost_usd_lowes_sod_bbb', 'cost_usd_wayfair', 'cost_usd_menards',
  'map_orange_cad', 'map_orange_usd', 'map_purple_cad', 'map_purple_usd',
  'cost_cad_rona_hd_orange', 'cost_cad_rona_hd_purple', 'cost_cad_wayfair_sod_orange', 'cost_cad_wayfair_sod_purple', 'cost_usd_lowes_sod_bbb_orange', 'cost_usd_lowes_sod_bbb_purple', 'cost_usd_wayfair_orange', 'cost_usd_wayfair_purple', 'cost_usd_menards_orange', 'cost_usd_menards_purple',
  ...WAYFAIR_CA_KEYS,
  ...COSTCO_CA_KEYS,
  'shipping_weight_lb',
]);

function cleanDims(dims) {
  if (!dims || typeof dims !== 'object') return null;
  const out = {};
  let hasValue = false;
  for (const [k, v] of Object.entries(dims)) {
    if (v === '' || v == null) { out[k] = null; continue; }
    const n = Number(v);
    out[k] = isNaN(n) ? null : n;
    if (out[k] !== null) hasValue = true;
  }
  return hasValue ? out : null;
}

function buildPatch(form, product) {
  const columnPatch = {};
  const newAttrs = { ...(product.attributes ?? {}) };
  let attrsChanged = false;

  for (const [key, value] of Object.entries(settleIncludedFaucet(form))) {
    if (key.startsWith('_')) {
      // Attribute field — write into attributes JSONB
      const attrKey = key.slice(1); // remove leading _
      const original = (product.attributes ?? {})[attrKey] ?? null;

      let normalized = value;
      if (typeof value === 'string' && value.trim() === '') normalized = null;
      if (NUMBER_ATTRS.has(attrKey)) {
        if (normalized !== null && normalized !== '') {
          normalized = Number(normalized);
          if (isNaN(normalized)) normalized = null;
        }
      }

      // Handle dimension objects
      if (attrKey.endsWith('_dimensions_in')) {
        normalized = cleanDims(value);
      }

      // Handle bullet point arrays (EN + FR)
      if (attrKey === 'bullet_points' || attrKey === 'bullet_points_fr') {
        normalized = (value || []).filter((b) => typeof b === 'string' && b.trim() !== '');
        if (normalized.length === 0) normalized = [];
      }

      // List attributes: "A; B" text → ["A", "B"]
      if (LIST_ATTRS.has(attrKey)) {
        const items = typeof value === 'string'
          ? value.split(/[;,]/).map((s) => s.trim()).filter(Boolean)
          : Array.isArray(value) ? value : [];
        normalized = items.length > 0 ? items : null;
      }

      if (JSON.stringify(normalized) !== JSON.stringify(original) && !bothEmpty(normalized, original)) {
        if (normalized === null) delete newAttrs[attrKey];
        else newAttrs[attrKey] = normalized;
        attrsChanged = true;
      }
      continue;
    }

    // Direct column
    let normalized = value;
    if (typeof value === 'string' && value.trim() === '') normalized = null;
    if (NUMBER_COLUMNS.has(key) && normalized !== null) {
      normalized = Number(normalized);
      if (isNaN(normalized)) normalized = null;
    }
    const original = product[key] ?? null;
    if (normalized !== original && !bothEmpty(normalized, original)) {
      columnPatch[key] = normalized;
    }
  }

  if (attrsChanged) columnPatch.attributes = newAttrs;
  return columnPatch;
}

// Granular list of what changed (for propagating to variant siblings). Mirrors
// buildPatch's normalization but keeps each field separate with a label.
function computeChanges(form, product) {
  const changes = [];
  for (const [key, value] of Object.entries(settleIncludedFaucet(form))) {
    if (key.startsWith('_')) {
      const attrKey = key.slice(1);
      const original = (product.attributes ?? {})[attrKey] ?? null;
      let normalized = value;
      if (typeof value === 'string' && value.trim() === '') normalized = null;
      if (NUMBER_ATTRS.has(attrKey) && normalized !== null && normalized !== '') {
        normalized = Number(normalized);
        if (isNaN(normalized)) normalized = null;
      }
      if (attrKey.endsWith('_dimensions_in')) normalized = cleanDims(value);
      if (attrKey === 'bullet_points' || attrKey === 'bullet_points_fr') {
        normalized = (value || []).filter((b) => typeof b === 'string' && b.trim() !== '');
      }
      if (LIST_ATTRS.has(attrKey)) {
        const items = typeof value === 'string'
          ? value.split(/[;,]/).map((s) => s.trim()).filter(Boolean)
          : Array.isArray(value) ? value : [];
        normalized = items.length ? items : null;
      }
      if (JSON.stringify(normalized) !== JSON.stringify(original) && !bothEmpty(normalized, original)) {
        changes.push({ scope: 'attr', key: attrKey, value: normalized, label: prettifyKey(attrKey) });
      }
      continue;
    }
    let normalized = value;
    if (typeof value === 'string' && value.trim() === '') normalized = null;
    if (NUMBER_COLUMNS.has(key) && normalized !== null) {
      normalized = Number(normalized);
      if (isNaN(normalized)) normalized = null;
    }
    const original = product[key] ?? null;
    if (normalized !== original && !bothEmpty(normalized, original)) {
      changes.push({ scope: 'column', key, value: normalized, label: prettifyKey(key) });
    }
  }
  return changes;
}

// Human-readable value for the propagation dialog.
function formatChangeValue(v) {
  if (v === null || v === '') return '(cleared)';
  if (Array.isArray(v)) return v.join('; ') || '(empty)';
  if (typeof v === 'object') return Object.entries(v).filter(([, x]) => x != null && x !== '').map(([k, x]) => `${k}: ${x}`).join(', ') || '(empty)';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return String(v);
}

// ===================== Main component =====================

export default function ProductDetail() {
  const { sku } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  // Unknown ?tab= values (hand-edited URLs) fall back to Overview instead of
  // rendering an empty content area.
  const tabParam = searchParams.get('tab');
  const activeTab = TABS.some((t) => t.key === tabParam) ? tabParam : 'overview';

  const { canEdit } = useAuth();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const { product, loading, error, notFound, mergeProduct, refetch } = useProduct(sku);
  const { primary, media } = useProductMedia(sku);
  // Family siblings for the quick-switch list under the floating tab rail.
  const { variants: familyVariants } = useVariants(sku, product?.family_number ?? null);

  const [isEditing, setIsEditing] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [showClone, setShowClone] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [form, setForm] = useState({});

  // Stock per market (the cache of Odoo's stock): undefined while looking it
  // up; inside, null where that warehouse doesn't track this SKU.
  const [stock, setStock] = useState(undefined);
  useEffect(() => {
    let active = true;
    getStockFor([sku])
      .then((map) => { if (active) setStock({ ca: map.ca[sku] ?? null, us: map.us[sku] ?? null }); })
      .catch(() => { if (active) setStock({ ca: null, us: null }); });
    return () => { active = false; };
  }, [sku]);

  // Data-driven dropdown suggestions: the distinct values the catalog already
  // uses for enumerable fields. New values stay possible via "Other…".
  const [suggestions, setSuggestions] = useState({});
  useEffect(() => {
    let active = true;
    loadSuggestions().then((s) => { if (active) setSuggestions(s); }).catch(() => {});
    return () => { active = false; };
  }, []);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [propagation, setPropagation] = useState(null);

  function setTab(key) {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (key === 'overview') next.delete('tab');
      else next.set('tab', key);
      return next;
    }, { replace: true });
  }

  function setField(key, value) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function startEditing() {
    setForm(buildEditForm(product));
    setSaveError(null);
    setIsEditing(true);
  }

  function cancelEditing() {
    setIsEditing(false);
    setForm({});
    setSaveError(null);
  }

  async function handleSave() {
    setSaving(true);
    setSaveError(null);
    try {
      const patch = buildPatch(form, product);
      if (Object.keys(patch).length === 0) {
        setIsEditing(false);
        return;
      }
      // A UPC being set or changed must be well formed (12 digits, right
      // check digit): the database refuses it anyway — this says so without
      // the round trip, in the same words.
      const upcTyped = String(form._upc ?? '').trim();
      if (upcTyped && upcTyped !== String(attr(product, 'upc') ?? '').trim()) {
        const problem = upcProblem(upcTyped);
        if (problem) {
          setSaveError(`UPC ${upcTyped} is not valid: ${problem}.`);
          return;
        }
      }
      // The prices this save changes must make sense (more than 0, Orange and
      // Purple never above Blue, a cost under the MAP of its level): the
      // database refuses them anyway — the same rule in the same words.
      const priceKeys = Object.keys(patch).filter((k) => PRICE_KEYS.includes(k));
      if (priceKeys.length) {
        const problems = priceProblems({ ...product, ...patch }, priceKeys);
        if (problems.length) {
          setSaveError(problems.join(' '));
          return;
        }
      }
      // Unique-per-product fields (UPC, factory code) never reach the
      // propagation offer — copying them to siblings would corrupt data.
      const changes = computeChanges(form, product).filter((c) => !NEVER_PROPAGATE.has(c.key));
      const hadFamily = product.family_number != null;
      const updated = await updateProduct(product.sku, patch);
      // What Odoo takes from the PIM (UPC, shipping box and weight) goes
      // there right away (user, 2026-11-11), beside the save: its own card
      // says what Odoo took, the save never waits.
      const odooFields = updated ? changedOdooFields(product, updated) : [];
      if (odooFields.length) sendToOdoo([product.sku], { fields: odooFields });
      forgetSuggestions(); // a value saved now shows in the dropdowns right away
      mergeProduct(updated);
      setIsEditing(false);
      setForm({});
      // Offer to copy the same changes to the other variants in this family.
      if (hadFamily && changes.length) setPropagation({ changes });
    } catch (err) {
      setSaveError(err.message ?? 'Failed to save changes');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    const ok = await confirm({
      title: `Delete ${product.sku}?`,
      message: `"${product.model_name || product.sku}" will be permanently deleted from the PIM, including all its images, videos and documents. Marketplace listings are not touched. This cannot be undone.`,
      confirmLabel: 'Delete product',
      destructive: true,
    });
    if (!ok) return;
    setDeleting(true);
    try {
      await deleteProducts([product.sku]);
      navigate(`/catalog${sessionStorage.getItem('catalog:lastSearch') ?? ''}`, { replace: true });
    } catch (err) {
      setSaveError(err.message ?? 'Delete failed');
      setDeleting(false);
    }
  }

  if (loading) return <LoadingSkeleton />;
  if (notFound) return <NotFoundState sku={sku} />;
  if (error) return <ErrorState error={error} />;

  const subtitleParts = [
    product.brand,
    product.category && formatCategory(product.category),
    product.series && `${product.series} Series`,
  ].filter(Boolean);

  const editCtx = { isEditing, form, setField, suggestions };

  return (
    <div className="relative max-w-6xl mx-auto">
      {/* Restore the catalog view the user left (filters/sort/page) — a
          bare /catalog would wipe it. Falls back to bare in a fresh tab. */}
      <Link
        to={`/catalog${sessionStorage.getItem('catalog:lastSearch') ?? ''}`}
        className="inline-flex items-center gap-1 min-h-6 sm:min-h-0 text-body-sm text-on-surface-variant hover:text-primary mb-4 transition-colors"
      >
        <ArrowLeft className="w-4 h-4" />
        Back to Catalog
      </Link>

      {/* Hero */}
      <div className="flex flex-col sm:flex-row gap-6 mb-6 items-start">
        <ProductHeroImage primary={primary} name={product.model_name || `SKU ${product.sku}`} obsolete={product.is_obsolete} />
        <div className="flex-1 min-w-0 w-full">
          <div className="flex items-center gap-2 mb-2 flex-wrap">
            <span className="inline-flex items-center px-2.5 py-1 rounded-md bg-surface-container text-body-sm font-mono text-on-surface-variant">
              {product.sku}
            </span>
            {isEditing ? (
              <select
                value={form.workflow_status}
                onChange={(e) => setField('workflow_status', e.target.value)}
                aria-label="Workflow status"
                className="px-2.5 py-1 rounded-md bg-surface-container border border-outline-variant text-body-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/30"
              >
                {WORKFLOW_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            ) : (
              <StatusBadge status={product.workflow_status} />
            )}
            {/* the saved mark, while editing too */}
            <ObsoleteBadge product={product} />
            <WixLinkBadge product={product} />
          </div>
          {/* The stock has a line of its own (user, 2026-11-24): in one row with
              the chips above, a long SKU sent both countries down and a short one
              only the USA. The line keeps a chip's height while the stock loads,
              so the name under it does not move. */}
          <div className="flex items-center gap-2 mb-3 flex-wrap min-h-[1.8125rem]">
            <StockBadge market="ca" stock={stock?.ca} loading={stock === undefined} />
            <StockBadge market="us" stock={stock?.us} loading={stock === undefined} />
          </div>
          {isEditing ? (
            <input
              type="text"
              value={form.model_name}
              onChange={(e) => setField('model_name', e.target.value)}
              placeholder="Product name"
              aria-label="Product name"
              className="w-full text-display-md text-on-surface leading-tight mb-2 bg-transparent border-b-2 border-outline-variant focus:border-primary focus:outline-none transition-colors"
            />
          ) : (
            <h1 className="text-display-md text-on-surface leading-tight mb-2 line-clamp-2">
              {product.model_name || `SKU ${product.sku}`}
            </h1>
          )}
          {!isEditing && subtitleParts.length > 0 && (
            <p className="text-body-lg text-on-surface-variant">{subtitleParts.join(' · ')}</p>
          )}
        </div>
        <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap flex-shrink-0">
          {!isEditing && (
            <button type="button" onClick={() => setShowHistory(true)}
              title="Field change history"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors">
              <History className="w-4 h-4" /> History
            </button>
          )}
          {!isEditing && canEdit && (
            <button type="button" onClick={() => setShowClone(true)}
              title="Create a new product as a copy of this one"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors">
              <CopyIcon className="w-4 h-4" /> Clone
            </button>
          )}
          {isEditing ? (
            <>
              <button type="button" onClick={cancelEditing} disabled={saving}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors">
                <X className="w-4 h-4" /> Cancel
              </button>
              <button type="button" onClick={handleSave} disabled={saving}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-primary text-on-primary text-label-md font-semibold hover:opacity-90 transition-opacity disabled:opacity-60">
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                {saving ? 'Saving…' : 'Save'}
              </button>
            </>
          ) : canEdit ? (
            <>
              <button type="button" onClick={handleDelete} disabled={deleting}
                title="Permanently delete this product"
                className="inline-flex items-center gap-2 px-4 py-2 rounded-full border border-outline-variant text-label-md text-error hover:bg-error-container hover:text-on-error-container hover:border-error-container transition-colors disabled:opacity-60">
                {deleting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                Delete
              </button>
              <button type="button" onClick={startEditing} onPointerEnter={preloadRichTextEditor} onFocus={preloadRichTextEditor}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors">
                <Pencil className="w-4 h-4" /> Edit
              </button>
            </>
          ) : null}
        </div>
      </div>

      {saveError && (
        <div role="alert" className="mb-4 px-4 py-3 rounded-xl bg-error-container text-on-error-container text-body-sm animate-banner-in">{saveError}</div>
      )}

      <Suspense fallback={null}>
        {showClone && (
          <CreateProductDialog cloneSource={product} onClose={() => setShowClone(false)} />
        )}
        {showHistory && (
          <ProductHistoryDialog sku={sku} onClose={() => setShowHistory(false)} onReverted={refetch} />
        )}
      </Suspense>

      <TabBar tabs={TABS} active={activeTab} onChange={setTab} variants={familyVariants} />

      <div className="mt-6" role="tabpanel" aria-label={TABS.find((t) => t.key === activeTab)?.label}>
        <Suspense fallback={<TabFallback />}>
        {activeTab === 'overview' && (
          <div className="space-y-6">
            {/* What Odoo sold and has of it, per market (user, 2026-11-11). */}
            <ProductSalesCard sku={product.sku} stock={stock} />
            <OverviewTab
              product={product}
              edit={editCtx}
              onProductChanged={refetch}
              onUnify={(driftFields) =>
                setPropagation({
                  changes: driftFields,
                  title: 'Unify shared attributes?',
                  subtitle: `Family ${product.family_number} · copy this product's values to the variants that differ`,
                })
              }
            />
          </div>
        )}
        {activeTab === 'specs' && <SpecsTab product={product} edit={editCtx} />}
        {activeTab === 'content' && <ContentTab product={product} edit={editCtx} onGenerated={refetch} />}
        {activeTab === 'pricing' && (
          <PricingTab product={product} edit={editCtx} onAddPricing={canEdit ? startEditing : undefined} />
        )}
        {activeTab === 'media' && (
          <MediaTab
            sku={product.sku}
            category={product.category}
            familyNumber={product.family_number}
            installationType={product.attributes?.installation_type}
            brand={product.brand}
            cutOut={hasCutOut(product)}
          />
        )}
        {activeTab === 'marketplaces' && <MarketplacesTab product={product} media={media} onUpdate={mergeProduct} />}
        {activeTab === 'aliases' && <AliasesTab product={product} />}
        {activeTab === 'where_to_buy' && <WhereToBuyTab product={product} />}
        </Suspense>
      </div>

      {propagation && (
        <PropagateVariantsDialog
          product={product}
          changes={propagation.changes}
          title={propagation.title}
          subtitle={propagation.subtitle}
          onClose={(didApply) => { setPropagation(null); if (didApply) refetch(); }}
        />
      )}
    </div>
  );
}

// ===================== Propagate changes to variant siblings =====================

function PropagateVariantsDialog({ product, changes, onClose, title, subtitle }) {
  const { variants, loading } = useVariants(product.sku, product.family_number);
  const [selKeys, setSelKeys] = useState(() => new Set(changes.filter((c) => !VARIANT_DISTINGUISHING.has(c.key)).map((c) => c.key)));
  const [selSkus, setSelSkus] = useState(null); // null until variants load → then all
  const [full, setFull] = useState({}); // sku → full product row (for current values)
  const [applying, setApplying] = useState(false);
  const [result, setResult] = useState(null);

  // Fetch full sibling rows so we can show each one's CURRENT value per field.
  useEffect(() => {
    if (!variants.length) return;
    let active = true;
    Promise.all(variants.map((v) => getProduct(v.sku))).then((list) => {
      if (!active) return;
      const m = {};
      for (const p of list) if (p) m[p.sku] = p;
      setFull(m);
    });
    return () => { active = false; };
  }, [variants]);

  const chosenSkus = selSkus ?? new Set(variants.map((v) => v.sku));
  const toggleKey = (k) => setSelKeys((p) => { const n = new Set(p); n.has(k) ? n.delete(k) : n.add(k); return n; });
  const toggleSku = (s) => setSelSkus(() => { const base = new Set(chosenSkus); base.has(s) ? base.delete(s) : base.add(s); return base; });

  const fullLoaded = Object.keys(full).length > 0;
  const eq = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  // Which chosen siblings currently differ from the new value for a given field.
  const differingFor = (c) =>
    variants.filter((v) => chosenSkus.has(v.sku) && full[v.sku] && !eq(readField(full[v.sku], c), c.value));

  async function handleApply() {
    setApplying(true);
    setResult(null);
    const targets = variants.filter((v) => chosenSkus.has(v.sku));
    const task = startTask('Apply to variants', { detail: `${targets.length} variant${targets.length === 1 ? '' : 's'} of ${product.sku}…` });
    try {
      const fields = changes.filter((c) => selKeys.has(c.key));
      let ok = 0;
      for (const [i, v] of targets.entries()) {
        task.progress(i / targets.length, `Variant ${i + 1} of ${targets.length}: ${v.sku}`);
        const row = full[v.sku] ?? (await getProduct(v.sku));
        if (!row) continue;
        const patch = {};
        const attrs = { ...(row.attributes ?? {}) };
        let attrsChanged = false;
        for (const f of fields) {
          if (f.scope === 'column') patch[f.key] = f.value;
          else { if (f.value === null) delete attrs[f.key]; else attrs[f.key] = f.value; attrsChanged = true; }
        }
        if (attrsChanged) patch.attributes = attrs;
        if (Object.keys(patch).length) { await updateProduct(v.sku, patch); ok++; }
      }
      task.finish(`Applied to ${ok} of ${targets.length} variant${targets.length === 1 ? '' : 's'}`);
      // What Odoo takes of the fields copied (box, weights, HS code, country…)
      // goes there for every variant, as it does for the product itself.
      const odooFields = odooFieldsOf(fields.filter((f) => f.scope === 'column').map((f) => f.key), fields.filter((f) => f.scope !== 'column').map((f) => f.key));
      if (ok && odooFields.length) sendToOdoo(targets.map((v) => v.sku), { fields: odooFields });
      setResult({ ok, total: targets.length });
    } catch (err) {
      task.fail(err);
      setResult({ error: err.message ?? 'Failed to apply' });
    } finally {
      setApplying(false);
    }
  }

  const canApply = !applying && selKeys.size > 0 && chosenSkus.size > 0 && variants.length > 0;
  // Reload the page data only AFTER closing, so refetch() never unmounts this
  // dialog mid-apply (which would reset it to a broken state).
  const close = () => onClose(result?.ok > 0);

  return (
    <Dialog
      onClose={close}
      title={title ?? 'Apply changes to variants?'}
      subtitle={subtitle ?? `Family ${product.family_number} · copy the fields you just edited to the other variants`}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" onClick={close} className="px-4 py-1.5 rounded-full text-body-md text-on-surface hover:bg-surface-container-low transition-colors">
            {result?.ok != null ? 'Close' : 'Skip'}
          </button>
          {result?.ok == null && (
            <button
              type="button"
              onClick={handleApply}
              disabled={!canApply}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-primary text-on-primary text-label-md font-semibold hover:opacity-90 transition-opacity disabled:opacity-50"
            >
              {applying ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
              Apply to {chosenSkus.size} variant{chosenSkus.size === 1 ? '' : 's'}
            </button>
          )}
        </div>
      }
    >
      {loading ? (
        <p className="text-body-sm text-on-surface-variant py-4 text-center">Loading variants…</p>
      ) : variants.length === 0 ? (
        <p className="text-body-sm text-on-surface-variant py-2">This product has no other variants in its family.</p>
      ) : result?.ok != null ? (
        <p role="status" className="text-body-md text-on-surface py-2">
          ✓ Applied to {result.ok} of {result.total} variant{result.total === 1 ? '' : 's'}.
        </p>
      ) : (
        <div className="space-y-5">
          <div>
            <h3 className="text-label-md text-on-surface-variant mb-2">Fields to copy</h3>
            <p className="text-body-sm text-on-surface-variant mb-2">Finish, color and pricing are unchecked by default since they usually differ per variant.</p>
            <div className="space-y-1.5">
              {changes.map((c) => {
                const diff = fullLoaded ? differingFor(c) : null;
                return (
                  <label key={c.key} className="flex items-start gap-2.5 px-3 py-2 rounded-lg border border-outline-variant bg-surface-container-lowest cursor-pointer">
                    <input type="checkbox" checked={selKeys.has(c.key)} onChange={() => toggleKey(c.key)} className="mt-1 accent-primary" />
                    <span className="min-w-0 flex-1">
                      <span className="text-body-md text-on-surface">{c.label}</span>
                      <span className="block text-body-sm text-on-surface-variant truncate" title={formatChangeValue(c.value)}>→ {formatChangeValue(c.value)}</span>
                      {diff && (
                        diff.length === 0 ? (
                          <span className="block text-label-sm text-success">✓ all selected variants already match</span>
                        ) : (
                          <span className="block text-label-sm text-on-surface-variant">
                            Will change: {diff.map((v) => `${v.sku} (${formatChangeValue(readField(full[v.sku], c))})`).join(' · ')}
                          </span>
                        )
                      )}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
          <div>
            <h3 className="text-label-md text-on-surface-variant mb-2">Apply to these variants</h3>
            <div className="flex flex-wrap gap-2">
              {variants.map((v) => {
                const on = chosenSkus.has(v.sku);
                return (
                  <button key={v.sku} type="button" onClick={() => toggleSku(v.sku)} aria-pressed={on}
                    className={`px-3 py-1.5 rounded-full border text-label-md transition-colors ${on ? 'bg-primary text-on-primary border-primary' : 'border-outline-variant text-on-surface hover:bg-surface-container-low'}`}>
                    {v.model_name ? `${v.model_name} · ` : ''}{v.sku}
                  </button>
                );
              })}
            </div>
          </div>
          {result?.error && <p role="alert" className="text-body-sm text-error">{result.error}</p>}
        </div>
      )}
    </Dialog>
  );
}

// ===================== Tab bar =====================

// Tabs stay reachable at any scroll depth, adapting to the room available:
// on wide screens, once the strip scrolls out of view a vertical rail docks
// in the empty gutter between the app sidebar and the content column; on
// narrower screens the strip itself just pins flat under the 64px topbar.
// Rail geometry: content column is max-w-6xl (1152px) centered in the area
// right of the 256px sidebar, so its left edge sits at calc(50vw - 448px).
function TabBar({ tabs, active, onChange, variants = [] }) {
  const sentinelRef = useRef(null);
  const stripRef = useRef(null);
  const [scrolledPast, setScrolledPast] = useState(false);
  // Edge fades hint that the strip scrolls sideways when tabs don't all fit.
  const [edges, setEdges] = useState({ atStart: true, atEnd: true });
  const sortedVariants = [...variants].sort((a, b) => a.sku.localeCompare(b.sku));

  const updateEdges = () => {
    const el = stripRef.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    setEdges({ atStart: el.scrollLeft <= 1, atEnd: el.scrollLeft >= max - 1 });
  };

  useEffect(() => {
    updateEdges();
    const el = stripRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(updateEdges);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild); // nav grows when variants load
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    const obs = new IntersectionObserver(
      ([entry]) => setScrolledPast(!entry.isIntersecting),
      { rootMargin: '-64px 0px 0px 0px' }, // account for the sticky topbar
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  return (
    <>
      <div ref={sentinelRef} aria-hidden className="h-px -mt-px" />
      {/* Horizontal strip: pins flat under the topbar on narrow screens; on
          rail-wide screens it scrolls away naturally (the rail takes over).
          The scroll container is <main>, which already starts below the
          topbar — so the pin offset is 0, not the topbar height. */}
      <div className={`sticky top-0 z-20 bg-surface min-[1880px]:static min-[1880px]:bg-transparent -mx-4 sm:-mx-6 border-b border-outline-variant relative ${
        scrolledPast ? 'shadow-md shadow-black/5 min-[1880px]:shadow-none' : ''
      }`}>
        <div ref={stripRef} onScroll={updateEdges} className="relative overflow-x-auto scrollbar-hide px-4 sm:px-6">
        <nav className="flex min-w-max gap-1 items-center" aria-label="Product sections">
          {/* display: contents — the tablist groups only the tabs (the
              variant links below are not tabs) without touching the layout. */}
          <div role="tablist" aria-label="Product sections" className="contents">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = active === tab.key;
            return (
              <button key={tab.key} type="button" role="tab" aria-selected={isActive}
                onClick={() => onChange(tab.key)}
                className={`inline-flex items-center gap-2 px-3 lg:px-4 py-3 text-body-md whitespace-nowrap border-b-2 -mb-px transition-colors ${
                  isActive
                    ? 'border-primary text-primary font-semibold'
                    : 'border-transparent text-on-surface-variant hover:text-on-surface hover:border-outline-variant'
                }`}>
                <Icon className="w-4 h-4" />
                {tab.label}
              </button>
            );
          })}
          </div>

          {/* On screens without room for the side rail, family variants live
              at the end of the strip as compact pills. */}
          {sortedVariants.length > 0 && (
            <div className="ml-auto flex items-center gap-1.5 pl-4 min-[1880px]:hidden">
              <span className="h-5 w-px bg-outline-variant" aria-hidden />
              {sortedVariants.map((v) => (
                <Link
                  key={v.sku}
                  to={`/catalog/${encodeURIComponent(v.sku)}${active !== 'overview' ? `?tab=${active}` : ''}`}
                  className="flex items-center gap-1.5 pl-1 pr-2.5 py-1 rounded-full border border-outline-variant text-label-md text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low transition-colors whitespace-nowrap"
                  title={`${v.sku}${v.finish ? ` · ${v.finish}` : ''}`}
                >
                  {v.primary_image ? (
                    <img
                      src={getThumbnailUrl(v.primary_image.storage_path, 64)}
                      onError={thumbFallback(v.primary_image.storage_path)}
                      alt=""
                      className="w-5 h-5 rounded-full object-cover flex-shrink-0"
                      loading="lazy"
                    />
                  ) : (
                    <span className="w-5 h-5 rounded-full bg-surface-container flex items-center justify-center flex-shrink-0">
                      <ImageIcon className="w-3 h-3 text-on-surface-variant" />
                    </span>
                  )}
                  <span className="font-mono">{v.sku}</span>
                </Link>
              ))}
            </div>
          )}
        </nav>
        </div>

        {/* Edge fades + chevrons — the strip hides its scrollbar, so these are
            the only affordance that more tabs/variants hide beyond the fold. */}
        {!edges.atStart && (
          <>
            <div aria-hidden className="pointer-events-none absolute inset-y-0 left-0 w-12 bg-gradient-to-r from-surface to-transparent min-[1880px]:hidden" />
            <button
              type="button"
              aria-label="Scroll tabs left"
              onClick={() => stripRef.current?.scrollBy({ left: -240, behavior: 'smooth' })}
              className="absolute left-1 top-1/2 -translate-y-1/2 p-1 rounded-full border border-outline-variant bg-surface shadow-sm text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low transition-colors min-[1880px]:hidden"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
          </>
        )}
        {!edges.atEnd && (
          <>
            <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-12 bg-gradient-to-l from-surface to-transparent min-[1880px]:hidden" />
            <button
              type="button"
              aria-label="Scroll tabs right"
              onClick={() => stripRef.current?.scrollBy({ left: 240, behavior: 'smooth' })}
              className="absolute right-1 top-1/2 -translate-y-1/2 p-1 rounded-full border border-outline-variant bg-surface shadow-sm text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low transition-colors min-[1880px]:hidden"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </>
        )}
      </div>

      {/* Vertical rail — docks in the left gutter once the strip is out of view. */}
      {scrolledPast && (
        // Anchored to the page column, not the window: it sits 24 px left of
        // the cards (their own spacing) on every tab, scrollbar or not — it
        // used to be placed from the window width, so the gap changed from
        // tab to tab (2026-10-02). 1880 px is the narrowest window where the
        // rail and its gap still clear the sidebar.
        <div className="hidden min-[1880px]:block absolute right-full inset-y-0 mr-6">
        <nav
          aria-label="Product sections"
          className="sticky top-8 z-20 w-44 flex flex-col gap-0.5 rounded-2xl border border-outline-variant bg-surface/90 backdrop-blur-md shadow-lg p-1.5 animate-fade-in"
        >
          <div role="tablist" aria-label="Product sections" aria-orientation="vertical" className="contents">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = active === tab.key;
            return (
              <button key={tab.key} type="button" role="tab" aria-selected={isActive}
                onClick={() => onChange(tab.key)}
                className={`flex items-center gap-2.5 px-3 py-2 rounded-xl text-body-md text-left transition-colors ${
                  isActive
                    ? 'bg-primary-container text-on-primary-container font-semibold'
                    : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low'
                }`}>
                <Icon className="w-4 h-4 flex-shrink-0" />
                {tab.label}
              </button>
            );
          })}
          </div>

          {/* Family variants — quick switch, keeping the current tab open. */}
          {sortedVariants.length > 0 && (
            <>
              <div className="my-1 border-t border-outline-variant" />
              <span className="px-3 pt-0.5 pb-1 text-label-sm uppercase tracking-wider text-on-surface-variant">
                Variants
              </span>
              <div className="max-h-60 overflow-y-auto flex flex-col gap-0.5" data-lenis-prevent>
                {sortedVariants.map((v) => (
                  <Link
                    key={v.sku}
                    to={`/catalog/${encodeURIComponent(v.sku)}${active !== 'overview' ? `?tab=${active}` : ''}`}
                    className="flex items-center gap-2.5 px-3 py-1.5 rounded-xl hover:bg-surface-container-low transition-colors"
                    title={`${v.sku}${v.finish ? ` · ${v.finish}` : ''}`}
                  >
                    {v.primary_image ? (
                      <img
                        src={getThumbnailUrl(v.primary_image.storage_path, 64)}
                        onError={thumbFallback(v.primary_image.storage_path)}
                        alt=""
                        className="w-6 h-6 rounded object-cover flex-shrink-0"
                        loading="lazy"
                      />
                    ) : (
                      <span className="w-6 h-6 rounded bg-surface-container flex items-center justify-center flex-shrink-0">
                        <ImageIcon className="w-3 h-3 text-on-surface-variant" />
                      </span>
                    )}
                    <span className="min-w-0">
                      <span className="block text-body-sm font-mono text-on-surface leading-tight truncate">{v.sku}</span>
                      {v.finish && (
                        <span className="block text-label-sm text-on-surface-variant leading-tight truncate">{v.finish}</span>
                      )}
                    </span>
                  </Link>
                ))}
              </div>
            </>
          )}
        </nav>
        </div>
      )}
    </>
  );
}

// ===================== Overview Tab =====================

function OverviewTab({ product, edit, onProductChanged, onUnify }) {
  // An Azuni product is made by Azuni (the products_azuni_manufacturer trigger
  // writes it whatever is sent).
  const brand = edit.isEditing ? edit.form.brand : product.brand;
  const manufacturers = brand === 'Azuni' ? ['Azuni'] : MANUFACTURER_OPTIONS;
  return (
    <div className="space-y-6">
      <Section title="Identification">
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-4">
          <Field label="SKU" value={product.sku} mono />
          <AttrField label="UPC" attrKey="upc" product={product} edit={edit} mono note={upcFieldNote} />
          <EditableField label="Brand" fieldKey="brand" type="select" options={BRAND_OPTIONS} product={product} edit={edit} />
          <AttrField label="Manufacturer" attrKey="manufacturer" type="select" options={manufacturers} product={product} edit={edit} />
          <EditableField label="Category" fieldKey="category" type="select" options={CATEGORY_OPTIONS} product={product} edit={edit} />
          <EditableField label="Series" fieldKey="series" suggest product={product} edit={edit} />
          <EditableField label="Family Number" fieldKey="family_number" type="number" product={product} edit={edit} />
          <EditableField label="Product Type" fieldKey="product_type" suggest product={product} edit={edit} />
          <ObsoleteField product={product} edit={edit} />
        </div>
      </Section>

      <VariantsSection product={product} onProductChanged={onProductChanged} onUnify={onUnify} />

      <Section title="Trade & Compliance">
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-4">
          <AttrField label="Country of Origin" attrKey="country_of_origin" type="select" options={COUNTRY_NAMES} product={product} edit={edit} />
          <AttrField label="HS Code (USA)" attrKey="hs_code" product={product} edit={edit} mono />
          <AttrField label="HS Code (Canada)" attrKey="hs_code_ca" product={product} edit={edit} mono />
          <AttrField label="Warranty" attrKey="warranty" type="select" options={WARRANTY_OPTIONS} product={product} edit={edit} />
          <AttrField label="Warranty Length" attrKey="warranty_length" type="select" options={WARRANTY_LENGTH_OPTIONS} product={product} edit={edit} />
          <AttrField label="Warranty URL (USA)" attrKey="warranty_url_us" type="url" suggest help="Warranty page sent to US marketplaces (Walmart warrantyURL). Same address for every product." product={product} edit={edit} />
          <AttrField label="Warranty URL (Canada)" attrKey="warranty_url_ca" type="url" suggest help="Warranty page sent to Canadian marketplaces. Same address for every product." product={product} edit={edit} />
          <div className="col-span-2 sm:col-span-3">
            <AttrField label="Warranty Text (USA)" attrKey="warranty_text_us" type="textarea" help="Full warranty terms sent to US marketplaces that ask for written warranty text (Walmart has_written_warranty = Yes - Warranty Text)." product={product} edit={edit} />
          </div>
          <div className="col-span-2 sm:col-span-3">
            <AttrField label="Warranty Text (Canada)" attrKey="warranty_text_ca" type="textarea" help="Same terms for Canadian marketplaces, pointing at the Canadian warranty page." product={product} edit={edit} />
          </div>
          <EditableField label="Standards" fieldKey="standards_compliance" suggest product={product} edit={edit} />
          <AttrField label="Safety Listing(s)" attrKey="safety_listings" suggest product={product} edit={edit} />
          <AttrField label="SCC Compliant" attrKey="scc_compliant" type="select" options={YES_NO_OPTIONS} product={product} edit={edit} />
          <AttrField label="UPC Certified" attrKey="upc_certified" type="select" options={YES_NO_OPTIONS} product={product} edit={edit} />
          <AttrField label="Vermont Act 193 Compliant" attrKey="vermont_act_193_compliant" type="select" options={YES_NO_OPTIONS} product={product} edit={edit} />
        </div>
      </Section>

    </div>
  );
}

// The obsolete mark (user, 2026-10-16): only obsolete or not, a mark of its
// own beside the status, which it never changes. When it was set and by whom
// is in the product's History and the Activity Log.
function ObsoleteField({ product, edit }) {
  if (edit.isEditing) return <EditableField label="Obsolete" fieldKey="is_obsolete" type="boolean" product={product} edit={edit} />;
  // A plain Yes / No: the switches' green "Yes" would read as good news.
  return <Field label={<>Obsolete<HelpTip text={FIELD_HELP.is_obsolete} /></>} value={product.is_obsolete ? 'Yes' : 'No'} />;
}

// A sink sold with its faucet (user, 2026-11-27: "un campo que diga Faucet
// included y si se le coloca sí, sale otro campo que diga faucet finish", then
// "agrega también Faucet Material y Faucet Type"): cells of the section's grid
// — the switch and, only while it is on, what THAT faucet is: its finish and
// its material (the ones the catalog's faucets have), which are not the sink's
// own, and its kind. The switch reads what the PIM tells the marketplaces
// (faucetIncluded): on too for a sink where it was never touched and whose
// Included Accessories name a faucet.
function IncludedFaucetFields({ product, edit, category }) {
  const included = edit.isEditing ? Boolean(edit.form._faucet_included) : faucetIncluded({ ...product, category });
  const shown = edit.isEditing ? product : { ...product, attributes: { ...product.attributes, faucet_included: included } };
  return (
    <>
      <AttrField label="Faucet Included" attrKey="faucet_included" type="boolean" product={shown} edit={edit} />
      {included && <AttrField label="Faucet Finish" attrKey="faucet_finish" suggest product={product} edit={edit} />}
      {included && <AttrField label="Faucet Material" attrKey="faucet_material" suggest product={product} edit={edit} />}
      {included && <AttrField label="Faucet Type" attrKey="faucet_type" suggest={INCLUDED_FAUCET_TYPES} product={product} edit={edit} />}
    </>
  );
}

// ===================== Specifications Tab =====================

function SpecsTab({ product, edit }) {
  const cat = edit.isEditing ? edit.form.category : product.category;
  const isSink = cat?.includes('sink');
  // Category-aware: faucet products show faucet sections, sinks show sink ones.
  // Falls back to a data signal (spout_type) so mis-categorized faucets still work.
  const isFaucet = isFaucetCategory(cat) || attr(product, 'spout_type') != null;
  // Bathroom sinks show pedestal / faucet-hole / overflow fields instead of the
  // kitchen bowl configuration. Fall back to data signals for mis-categorized rows.
  const isBathSink = cat === 'bathroom_sink'
    || attr(product, 'number_of_faucet_holes') != null
    || attr(product, 'pedestal_included') != null
    || attr(product, 'overflow') != null;
  const isKitchenSink = isSink && !isBathSink;
  // Faucet Included / Faucet Finish (a sink sold with its faucet) sit once:
  // beside Includes Grids where Bowl Configuration shows, else in Bathroom Sink.
  const faucetInBowls = isSink && Boolean(isKitchenSink || attr(product, 'number_of_bowls'));
  const isBathFaucet = cat === 'bathroom_faucet'
    || attr(product, 'laminar_flow') != null
    || attr(product, 'valve_included') != null
    || attr(product, 'compatible_drain_assembly') != null;
  const isKitchenFaucet = isFaucet && !isBathFaucet;
  // A wall-mounted faucet (the K-145 pot fillers) stands on no deck: it is not
  // shown Faucet Height, Spout Height nor Max Deck Thickness (user,
  // 2026-11-27). Read from the mounting as it is being edited, so the three
  // fields come back the moment the mounting stops saying "wall".
  const deckMeasures = hasDeckMeasures({
    ...product,
    category: cat,
    attributes: edit.isEditing
      ? { ...product.attributes, mounting_type: edit.form._mounting_type ?? attr(product, 'mounting_type') }
      : product.attributes,
  });
  const isAccessory = cat === 'accessory';
  const brand = edit.isEditing ? edit.form.brand : product.brand;
  const [unit, setUnit] = useLengthUnit();
  // Lives in the header of every section that holds lengths — one shared
  // choice, but always on screen next to the numbers it rewrites.
  const unitToggle = <UnitToggle value={unit} onChange={setUnit} disabled={edit.isEditing} />;

  return (
    <div className="space-y-6">
      <Section title="Physical Properties">
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-4">
          <EditableField label="Material" fieldKey="material" suggest product={product} edit={edit} />
          <EditableField label="Finish" fieldKey="finish" suggest product={product} edit={edit} />
          <EditableField label="Color" fieldKey="color" type="select" options={COLOR_SELECT} product={product} edit={edit} />
          <AttrField label="Finish Type" attrKey="finish_type" type="select" options={FINISH_TYPE_OPTIONS} product={product} edit={edit} />
          {/* Only a sink has a craftsmanship (user, 2026-11-22): a faucet or an
              accessory is not shown the field, nor asked for it. */}
          {hasCraftsmanship(cat) && <AttrField label="Craftsmanship" attrKey="craftsmanship" type="select" options={CRAFTSMANSHIP_OPTIONS} product={product} edit={edit} />}
          {!isFaucet && <AttrField label="Sink Shape" attrKey="sink_shape" type="select" options={SINK_SHAPE_OPTIONS} product={product} edit={edit} />}
          {isSink && <AttrField label="Installation Type" attrKey="installation_type" type="select" options={INSTALLATION_TYPE_OPTIONS} product={product} edit={edit} />}
          {!isFaucet && !isSink && <AttrField label="Installation Type" attrKey="installation_type" suggest product={product} edit={edit} />}
          {isKitchenSink && <AttrField label="Gauge" attrKey="gauge" type="select" options={GAUGE_OPTIONS} product={product} edit={edit} />}
          {isFaucet && <AttrField label="Application" attrKey="application" suggest product={product} edit={edit} />}
          {isFaucet && <AttrField label="Lead Free" attrKey="lead_free" type="boolean" product={product} edit={edit} />}
          {/* Same field the accessory sheets call "Product Care" — the sink
              template just names it differently. */}
          {isKitchenSink && <AttrField label="Care Instructions" attrKey="product_care" product={product} edit={edit} />}
        </div>
        {isKitchenSink && (
          <div className="mt-4">
            <AttrListField label="Durability" attrKey="durability_tags" product={product} edit={edit} hint="Separate items with ;" />
          </div>
        )}
      </Section>

      {(isKitchenSink || attr(product, 'number_of_bowls')) && (
        <Section title="Bowl Configuration" action={unitToggle}>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-4">
            <AttrField label="Number of Bowls" attrKey="number_of_bowls" type="select" options={BOWL_COUNT_OPTIONS} product={product} edit={edit} />
            <AttrField label="Bowl Configuration" attrKey="bowl_configuration" type="select" options={BOWL_CONFIGURATION_OPTIONS} product={product} edit={edit} />
            <AttrField label="Basin Split" attrKey="basin_split" type="select" options={BASIN_SPLIT_OPTIONS} product={product} edit={edit} />
            <AttrField label="Low Divider" attrKey="low_divider" type="boolean" product={product} edit={edit} />
            <AttrField label="Strainer Model" attrKey="strainer_model" type="select" options={skusOfType(edit.suggestions, STRAINER_TYPE, brand)} product={product} edit={edit} />
            <AttrField label="Sink Radius (mm)" attrKey="sink_radius_mm" type="select" options={SINK_RADIUS_OPTIONS} product={product} edit={edit} />
            <AttrField label="Drain Diameter" attrKey="drain_diameter_in" type="number" unit={unit} product={product} edit={edit} />
            <AttrField label="Drain Location" attrKey="drain_hole_location" type="select" options={DRAIN_LOCATION_OPTIONS} product={product} edit={edit} />
            <AttrField label="Has Grooves" attrKey="has_grooves" type="boolean" product={product} edit={edit} />
            <AttrField label="Includes Grids" attrKey="includes_grids" type="boolean" product={product} edit={edit} />
            {faucetInBowls && <IncludedFaucetFields product={product} edit={edit} category={cat} />}
          </div>
        </Section>
      )}

      {isKitchenSink && (
        <Section title="Certifications & Compliance" defaultOpen={false}>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-4">
            <AttrField label="cUPC Certified" attrKey="cupc_certified" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
            <AttrField label="ADA Compliant" attrKey="ada_compliant" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
            <AttrField label="ASME A112.19.1/CSA B45.2" attrKey="asme_a112_19_1_compliant" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
            <AttrField label="ASME A112.19.2/CSA B45.1" attrKey="asme_a112_19_2_compliant" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
            <AttrField label="ASME A112.19.3" attrKey="asme_a112_19_3_compliant" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
            <AttrField label="ASME A112.19.4" attrKey="asme_a112_19_4_compliant" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
            <AttrField label="ANSI Z124.6-97" attrKey="ansi_z124_6_97_compliant" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
            <AttrField label="WW-P-541 Certified" attrKey="ww_p_541_certified" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
            <AttrField label="CSA B45.5/IAPMO Z124" attrKey="csa_b45_5_iapmo_z124_compliant" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
            <AttrField label="NSF Certified" attrKey="nsf_certified" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
            <AttrField label="UL 1951 Listed" attrKey="ul_1951_listed" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
            <AttrField label="ISTA 1A" attrKey="ista_1a_certified" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
            <AttrField label="ISTA 3A/6A" attrKey="ista_3a_6a_certified" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
            <AttrField label="GREENGUARD Certifications" attrKey="greenguard_certifications" suggest={['Not Certified']} product={product} edit={edit} />
            <AttrField label="GREENGUARD Certified" attrKey="greenguard_certified" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
            <AttrField label="GREENGUARD Gold" attrKey="greenguard_gold_certified" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
            <AttrField label="Cradle to Cradle Certifications" attrKey="cradle_to_cradle_certifications" suggest={['Not Certified']} product={product} edit={edit} />
            <AttrField label="Cradle to Cradle Certified" attrKey="cradle_to_cradle_certified" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
            <AttrField label="C2C Material Health" attrKey="cradle_to_cradle_material_health" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
            <AttrField label="ISO 14021 Recycled" attrKey="iso_14021_certified" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
            <AttrField label="EPA WaterSense" attrKey="epa_watersense_certified" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
            <AttrField label="Type III EPD" attrKey="epd_type_iii" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
            <AttrField label="UPLR Compliant" attrKey="uplr_compliant" type="select" options={COMPLIANCE_OPTIONS} help="Uniform Packaging and Labeling Regulation." product={product} edit={edit} />
            <AttrField label="DOE Compliant" attrKey="doe_compliant" type="select" options={COMPLIANCE_OPTIONS} help="Meets the U.S. Department of Energy water-conservation standards." product={product} edit={edit} />
            <AttrField label="Energy Efficiency" attrKey="energy_efficiency_compliant" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
            <AttrField label="California AB-100" attrKey="ab_100_compliant" type="select" options={COMPLIANCE_OPTIONS} help="California low-lead law for plumbing fixtures." product={product} edit={edit} />
            <AttrField label="Canada Restriction" attrKey="canada_product_restriction" type="select" options={YES_NO_OPTIONS} product={product} edit={edit} />
            <AttrField label="Reason for Restriction" attrKey="reason_for_restriction" suggest={['Does Not Apply']} product={product} edit={edit} />
          </div>
        </Section>
      )}

      {isBathSink && (
        <>
          <Section title="Bathroom Sink">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-4">
              <AttrField label="Compatible Faucet Type" attrKey="compatible_faucet_type" suggest product={product} edit={edit} />
              <AttrField label="Number of Faucet Holes" attrKey="number_of_faucet_holes" type="select" options={HOLE_COUNT_OPTIONS} product={product} edit={edit} />
              <AttrField label="Faucet Hole Center Spacing" attrKey="faucet_hole_center_spacing" suggest product={product} edit={edit} />
              <AttrField label="Overflow" attrKey="overflow" type="select" options={YES_NO_OPTIONS} product={product} edit={edit} />
              <AttrField label="Drain Location" attrKey="drain_hole_location" type="select" options={DRAIN_LOCATION_OPTIONS} product={product} edit={edit} />
              <AttrField label="Drain Diameter" attrKey="drain_diameter_in" type="number" unit={unit} product={product} edit={edit} />
              <AttrField label="Pedestal Included" attrKey="pedestal_included" type="boolean" product={product} edit={edit} />
              <AttrField label="Compatible Pedestal #" attrKey="compatible_pedestal" suggest product={product} edit={edit} />
              <AttrField label="Console Included" attrKey="console_included" type="boolean" product={product} edit={edit} />
              {isSink && !faucetInBowls && <IncludedFaucetFields product={product} edit={edit} category={cat} />}
            </div>
          </Section>

          <Section title="Certifications & Compliance" defaultOpen={false}>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-4">
              <AttrField label="ASME A112.19.1/CSA B45.2" attrKey="asme_a112_19_1_compliant" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
              <AttrField label="ASME A112.19.2/CSA B45.1" attrKey="asme_a112_19_2_compliant" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
              <AttrField label="ASME A112.19.3" attrKey="asme_a112_19_3_compliant" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
              <AttrField label="ASSE 1001" attrKey="asse_1001_certified" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
              <AttrField label="NSF/ANSI 61" attrKey="nsf_ansi_61_certified" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
              <AttrField label="NSF Certified" attrKey="nsf_certified" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
              <AttrField label="CSA B45.5/IAPMO Z124" attrKey="csa_b45_5_iapmo_z124_compliant" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
              <AttrField label="UL 1951 Listed" attrKey="ul_1951_listed" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
              <AttrField label="cUPC Certified" attrKey="cupc_certified" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
              <AttrField label="UPLR Compliant" attrKey="uplr_compliant" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
              <AttrField label="California AB-100" attrKey="ab_100_compliant" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
              <AttrField label="Canada Restriction" attrKey="canada_product_restriction" type="select" options={YES_NO_OPTIONS} product={product} edit={edit} />
              <AttrField label="Reason for Restriction" attrKey="reason_for_restriction" suggest={['Does Not Apply']} product={product} edit={edit} />
            </div>
          </Section>
        </>
      )}

      {isAccessory && (
        <>
          <Section title="Accessory Details">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-4">
              <AttrField label="Wood Species" attrKey="wood_species" suggest product={product} edit={edit} />
              <AttrField label="Pattern" attrKey="pattern" suggest product={product} edit={edit} />
              <AttrField label="Overall Shape" attrKey="overall_shape" suggest product={product} edit={edit} />
              <AttrField label="Product Care" attrKey="product_care" product={product} edit={edit} />
              <AttrField label="Antimicrobial" attrKey="antimicrobial" type="select" options={YES_NO_OPTIONS} product={product} edit={edit} />
              <AttrField label="Juice Grooves" attrKey="juice_grooves" type="boolean" product={product} edit={edit} />
              <AttrField label="BPA Free" attrKey="bpa_free" type="boolean" product={product} edit={edit} />
              <AttrField label="Flexible" attrKey="flexible_cutting_board" type="boolean" product={product} edit={edit} />
              <AttrField label="Reversible" attrKey="reversible" type="boolean" product={product} edit={edit} />
              <AttrField label="Over The Sink" attrKey="over_the_sink" type="boolean" product={product} edit={edit} />
              <AttrField label="Knife Included" attrKey="knife_included" type="boolean" product={product} edit={edit} />
              <AttrField label="Handle(s) Included" attrKey="handles_included" type="boolean" product={product} edit={edit} />
            </div>
          </Section>

          <Section title="Certifications & Compliance" defaultOpen={false}>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-4">
              <AttrField label="USDA Compliant" attrKey="usda_compliant" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
              <AttrField label="TAA Compliant" attrKey="taa_compliant" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
              <AttrField label="NSF Certified" attrKey="nsf_certified" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
              <AttrField label="ISO 14021 Recycled" attrKey="iso_14021_certified" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
              <AttrField label="PEFC Certified" attrKey="pefc_certified" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
              <AttrField label="ISTA Certified" attrKey="ista_certified" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
              <AttrField label="SFI Certifications" attrKey="sfi_certifications" suggest={['Not Certified']} product={product} edit={edit} />
              <AttrField label="FSC Certifications" attrKey="fsc_certifications" suggest={['Not Certified']} product={product} edit={edit} />
              <AttrField label="Safety Reg. #" attrKey="safety_listing_registration_number" suggest product={product} edit={edit} mono />
              <AttrField label="Commercial Warranty" attrKey="commercial_warranty" suggest={YES_NO_OPTIONS} product={product} edit={edit} />
              <AttrField label="Canada Restriction" attrKey="canada_product_restriction" type="select" options={YES_NO_OPTIONS} product={product} edit={edit} />
              <AttrField label="Reason for Restriction" attrKey="reason_for_restriction" suggest={['Does Not Apply']} product={product} edit={edit} />
            </div>
          </Section>
        </>
      )}

      {isFaucet && (
        <>
          <Section title="Faucet Configuration">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-4">
              <AttrField label="Spout Type" attrKey="spout_type" type="select" options={SPOUT_TYPE_OPTIONS} help="Wayfair's Spout Type list. Required for kitchen faucets, recommended for bathroom faucets." product={product} edit={edit} />
              <AttrField label="Overall Shape" attrKey="overall_shape" type="select" options={FAUCET_SHAPE_OPTIONS} help="Wayfair's Overall Shape list for faucets. Falls back to Spout Type when empty." product={product} edit={edit} />
              <AttrField label="Swivel Spout" attrKey="swivel_spout" type="select" options={YES_NO_OPTIONS} product={product} edit={edit} />
              <AttrField label="Spout Rotation (Degrees)" attrKey="spout_rotation_degrees" type="select" options={SPOUT_ROTATION_OPTIONS} help="How far the spout swivels, in degrees (e.g. 360)." product={product} edit={edit} />
              <AttrField label="Max Flow Rate (GPM)" attrKey="max_flow_rate" type="select" options={MAX_FLOW_RATE_OPTIONS} help="Maximum water flow in gallons per minute, typically measured at 60 psi." product={product} edit={edit} />
              <AttrField label="Installation Holes" attrKey="number_of_installation_holes" type="select" options={HOLE_COUNT_OPTIONS} product={product} edit={edit} />
              <AttrField label="Mounting / Installation Type" attrKey="mounting_type" suggest product={product} edit={edit} />
              <AttrField label="Connection Size" attrKey="connection_size" suggest help='Water supply connection diameter in inches — enter the decimal (0.375 = 3/8").' product={product} edit={edit} />
              <FractionField label="Connection Size" attrKey="connection_size" product={product} edit={edit} />
              <AttrField label="Lock Type" attrKey="lock_type" suggest product={product} edit={edit} />
              <AttrField label="Hot & Cold Dispenser" attrKey="hot_cold_dispenser" type="boolean" product={product} edit={edit} />
              <AttrField label="Sensor Activation" attrKey="sensor_activation" type="select" options={SENSOR_ACTIVATION_OPTIONS} product={product} edit={edit} />
            </div>
          </Section>

          {isBathFaucet && (
            <Section title="Bathroom Faucet">
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-4">
                <AttrField label="Laminar Flow" attrKey="laminar_flow" type="select" options={YES_NO_OPTIONS} product={product} edit={edit} />
                <AttrField label="Valve Included" attrKey="valve_included" type="boolean" product={product} edit={edit} />
                <AttrField label="Drain Overflow" attrKey="drain_overflow" type="select" options={YES_NO_DNA_OPTIONS} product={product} edit={edit} />
                <AttrField label="Compatible Drain Assembly #" attrKey="compatible_drain_assembly" skuList={skusOfType(edit.suggestions, DRAIN_TYPE, brand)} product={product} edit={edit} />
                <AttrField label="Handle Material" attrKey="handle_material" suggest product={product} edit={edit} />
                <AttrField label="Faucet Centers" attrKey="faucet_centers" suggest product={product} edit={edit} />
              </div>
            </Section>
          )}

          <Section title="Handles, Spray & Cartridge" defaultOpen={false}>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-4">
              <AttrField label="Number of Handles" attrKey="number_of_handles" type="select" options={HANDLE_COUNT_OPTIONS} product={product} edit={edit} />
              <AttrField label="Handle(s) Included" attrKey="handles_included" type="boolean" product={product} edit={edit} />
              <AttrField label="Handle Style" attrKey="handle_style" type="select" options={HANDLE_STYLE_OPTIONS} product={product} edit={edit} />
              <AttrField label="Cold Start Handle" attrKey="cold_start_handle" type="boolean" product={product} edit={edit} />
              <AttrField label="Spray Included" attrKey="spray_included" type="boolean" product={product} edit={edit} />
              <AttrField label="Spray Type" attrKey="spray_type" type="select" options={SPRAY_TYPE_OPTIONS} product={product} edit={edit} />
              <AttrField label="Spray Activation" attrKey="spray_function_activation" type="select" options={SPRAY_ACTIVATION_OPTIONS} product={product} edit={edit} />
              <AttrField label="Spray Head Functions" attrKey="spray_head_functions" suggest product={product} edit={edit} />
              <AttrField label="Pull-Down Hose Model" attrKey="pull_down_hose_model" suggest product={product} edit={edit} />
              <AttrField label="Cartridge Type" attrKey="cartridge_type" suggest product={product} edit={edit} />
              <AttrField label="Cartridge Size" attrKey="cartridge_size" suggest product={product} edit={edit} />
            </div>
          </Section>

          <Section title="Included Components" defaultOpen={false}>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-4">
              <AttrField label="Deck Plate Included" attrKey="deck_plate_included" type="boolean" product={product} edit={edit} />
              <AttrField label="Compatible Deck Plate #" attrKey="compatible_deck_plate" skuList={skusOfType(edit.suggestions, DECK_PLATE_TYPE, brand)} product={product} edit={edit} />
              <AttrField label="Supply Line Included" attrKey="supply_line_included" type="boolean" product={product} edit={edit} />
              <AttrField label="Aerator Included" attrKey="aerator_included" type="boolean" product={product} edit={edit} />
              <AttrField label="Hose Included" attrKey="hose_included" type="boolean" product={product} edit={edit} />
            </div>
          </Section>

          <Section title="Faucet Dimensions" defaultOpen={false} action={unitToggle}>
            {deckMeasures ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-4">
              <AttrField label="Faucet Height" attrKey="faucet_height_in" type="number" unit={unit} product={product} edit={edit} />
              <AttrField label="Spout Reach" attrKey="spout_reach_in" type="number" unit={unit} product={product} edit={edit} />
              <AttrField label="Spout Height" attrKey="spout_height_in" type="number" unit={unit} product={product} edit={edit} />
              {/* Sit directly under their decimals in the 3-column grid. */}
              {isKitchenFaucet && <FractionField label="Faucet Height" attrKey="faucet_height_in" product={product} edit={edit} />}
              {isKitchenFaucet && <FractionField label="Spout Reach" attrKey="spout_reach_in" product={product} edit={edit} />}
              {isKitchenFaucet && <FractionField label="Spout Height" attrKey="spout_height_in" product={product} edit={edit} />}
              <AttrField label="Install Hole Ø (mm)" attrKey="install_hole_diameter_mm" type="number" product={product} edit={edit} />
              <AttrField label="Install Hole Ø" attrKey="install_hole_diameter_in" type="number" unit={unit} product={product} edit={edit} />
              <AttrField label="Max Deck Thickness" attrKey="max_deck_thickness_in" type="number" unit={unit} product={product} edit={edit} />
            </div>
            ) : (
            /* Wall-mounted: its reach and the hole it is fixed through. The two
               holes fill the first row, so the fraction sits under its decimal. */
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-4">
              <AttrField label="Spout Reach" attrKey="spout_reach_in" type="number" unit={unit} product={product} edit={edit} />
              <AttrField label="Install Hole Ø (mm)" attrKey="install_hole_diameter_mm" type="number" product={product} edit={edit} />
              <AttrField label="Install Hole Ø" attrKey="install_hole_diameter_in" type="number" unit={unit} product={product} edit={edit} />
              {isKitchenFaucet && <FractionField label="Spout Reach" attrKey="spout_reach_in" product={product} edit={edit} />}
            </div>
            )}
          </Section>

          <Section title="Certifications & Compliance" defaultOpen={false}>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-4">
              <AttrField label="ADA Compliant" attrKey="ada_compliant" type="select" options={COMPLIANCE_OPTIONS} help="Meets Americans with Disabilities Act accessibility requirements (one-hand operation, limited force)." product={product} edit={edit} />
              <AttrField label="cUPC Certified" attrKey="cupc_certified" type="select" options={COMPLIANCE_OPTIONS} help="Certified by IAPMO to the Uniform Plumbing Code for the US and Canada." product={product} edit={edit} />
              <AttrField label="ASSE 1001" attrKey="asse_1001_certified" type="select" options={COMPLIANCE_OPTIONS} help="Backflow-prevention (anti-siphon) performance standard." product={product} edit={edit} />
              <AttrField label="UL 1951 Listed" attrKey="ul_1951_listed" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
              <AttrField label="ASME/CSA B125.1" attrKey="asme_csa_certified" type="select" options={COMPLIANCE_OPTIONS} help="North American standard for plumbing supply fittings." product={product} edit={edit} />
              <AttrField label="ISTA 1A" attrKey="ista_1a_certified" type="select" options={COMPLIANCE_OPTIONS} help="Packaging transit-test certification (non-simulation)." product={product} edit={edit} />
              <AttrField label="ISTA 3A/6A" attrKey="ista_3a_6a_certified" type="select" options={COMPLIANCE_OPTIONS} help="Packaging transit-test certification for parcel delivery." product={product} edit={edit} />
              <AttrField label="CALGreen" attrKey="calgreen_compliant" type="select" options={COMPLIANCE_OPTIONS} help="California Green Building Standards Code (water-efficient fixtures)." product={product} edit={edit} />
              <AttrField label="Title 20" attrKey="title_20_compliant" type="select" options={COMPLIANCE_OPTIONS} help="California appliance efficiency regulation — maximum flow limits." product={product} edit={edit} />
              <AttrField label="Title 24" attrKey="title_24_compliant" type="select" options={COMPLIANCE_OPTIONS} help="California building energy/water efficiency standard." product={product} edit={edit} />
              <AttrField label="UPLR Compliant" attrKey="uplr_compliant" type="select" options={COMPLIANCE_OPTIONS} help="Uniform Packaging and Labeling Regulation." product={product} edit={edit} />
              <AttrField label="DOE Compliant" attrKey="doe_compliant" type="select" options={COMPLIANCE_OPTIONS} help="Meets the U.S. Department of Energy water-conservation standards for faucets." product={product} edit={edit} />
              <AttrField label="Energy Efficiency" attrKey="energy_efficiency_compliant" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />
              <AttrField label="California AB-100" attrKey="ab_100_compliant" type="select" options={COMPLIANCE_OPTIONS} help="California low-lead law for plumbing fixtures." product={product} edit={edit} />
              <AttrField label="Canada Restriction" attrKey="canada_product_restriction" type="select" options={YES_NO_OPTIONS} product={product} edit={edit} />
              {isBathFaucet && <AttrField label="ASME A112.19.1/CSA B45.2" attrKey="asme_a112_19_1_compliant" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />}
              {isBathFaucet && <AttrField label="ASME A112.19.2/CSA B45.1" attrKey="asme_a112_19_2_compliant" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />}
              {isBathFaucet && <AttrField label="ASME A112.19.3" attrKey="asme_a112_19_3_compliant" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />}
              {isBathFaucet && <AttrField label="SDWA Compliant" attrKey="sdwa_compliant" type="select" options={COMPLIANCE_OPTIONS} product={product} edit={edit} />}
              {isBathFaucet && <AttrField label="Reason for Restriction" attrKey="reason_for_restriction" suggest={['Does Not Apply']} product={product} edit={edit} />}
            </div>
          </Section>
        </>
      )}

      <Section title="Dimensions & Weight" action={unitToggle}>
        <div className="space-y-5">
          {!isFaucet && (
            <AttrDimensionsField label="External Dimensions" unit={unit} attrKey="external_dimensions_in"
              keys={['length', 'width', 'depth']} labels={['Length', 'Width', 'Depth']} product={product} edit={edit} />
          )}
          {!isFaucet && (
            <AttrDimensionsField label="Internal Dimensions" unit={unit} attrKey="internal_dimensions_in"
              keys={['length', 'width', 'depth']} labels={['Length', 'Width', 'Depth']} product={product} edit={edit} />
          )}
          {/* Double-bowl sinks: one depth per bowl (Wayfair's Left / Right Basin Depth). */}
          {!isFaucet && Number(attr(product, 'number_of_bowls')) >= 2 && (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-4">
              <AttrField label="Left Bowl Depth" attrKey="left_bowl_depth_in" type="number" unit={unit} product={product} edit={edit} />
              <AttrField label="Right Bowl Depth" attrKey="right_bowl_depth_in" type="number" unit={unit} product={product} edit={edit} />
            </div>
          )}
          <AttrField label="Product Weight" attrKey="product_weight_lb" type="number" weight={unit} product={product} edit={edit} />
          {!isFaucet && (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-4">
              <AttrField label="Min External Cabinet" attrKey="min_external_cabinet_size_in" type="number" unit={unit} product={product} edit={edit} />
              <AttrField label="Min Internal Cabinet" attrKey="min_internal_cabinet_size_in" type="number" unit={unit} product={product} edit={edit} />
              <AttrField label="Max Deck Thickness" attrKey="max_deck_thickness_in" type="number" unit={unit} product={product} edit={edit} />
            </div>
          )}
          {/* A vessel sink stands on the counter and has no cut-out (user,
              2026-11-27): it is not shown the field, nor asked for it. */}
          {!isFaucet && hasCutOut({ ...product, category: cat }) && (
            <AttrDimensionsField label="Cut-out Dimensions" unit={unit} attrKey="cut_out_dimensions_in"
              keys={['length', 'width', 'depth']} labels={['Length', 'Width', 'Depth']} product={product} edit={edit} />
          )}
        </div>
      </Section>

      <Section title="Shipping" action={unitToggle}>
        <div className="space-y-5">
          <EditableField label="Shipping Weight" fieldKey="shipping_weight_lb" type="number" weight={unit} product={product} edit={edit} />
          <AttrDimensionsField label="Shipping Dimensions" unit={unit} attrKey="shipping_dimensions_in"
            keys={['length', 'width', 'height']} labels={['Length', 'Width', 'Height']} product={product} edit={edit} />
          {/* Master carton (user, 2026-10-15): it only applies when the product ships on a pallet. */}
          <div className="space-y-4 pt-1">
            <h3 className="text-label-md text-on-surface-variant">Master Carton — pallet shipments only</h3>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-4">
              <AttrField label="Units per Master Carton" attrKey="master_carton_quantity" type="number" product={product} edit={edit} />
              <AttrField label="Master Carton Weight" attrKey="master_carton_weight_lb" type="number" weight={unit} product={product} edit={edit} />
            </div>
            <AttrDimensionsField label="Master Carton Dimensions" unit={unit} attrKey="master_carton_dimensions_in"
              keys={['length', 'width', 'height']} labels={['Length', 'Width', 'Height']} product={product} edit={edit} />
          </div>
        </div>
      </Section>

      {!isFaucet && (
        <Section title="Accessories" defaultOpen={false}>
          <AttrListField label="Included Accessories" attrKey="accessories_included" product={product} edit={edit} hint="Separate items with ;" linkSkus />
          <div className="mt-4 grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-4">
            <AttrField label="Number of Pieces Included" attrKey="number_of_pieces" type="select" options={PIECE_COUNT_OPTIONS} product={product} edit={edit} />
            <AttrField label="Grids Model Code" attrKey="grids_model_code" suggest product={product} edit={edit} />
          </div>
        </Section>
      )}
    </div>
  );
}

// ===================== Content Tab =====================

/**
 * "Generate" on the Search Keywords section — calls the generate-keywords
 * edge function (Gemini, server-side key) for this one product and refetches.
 * Regenerating over existing keywords asks first; while the form is in edit
 * mode the button is disabled so a refetch can't clash with unsaved changes.
 */
function GenerateKeywordsButton({ product, edit, onGenerated }) {
  const { canEdit } = useAuth();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  if (!canEdit) return null;

  const existing = attr(product, 'keywords_en');
  const hasKeywords = Array.isArray(existing) && existing.length > 0;

  async function run() {
    setError(null);
    if (hasKeywords) {
      const ok = await confirm({
        title: 'Regenerate search keywords?',
        message: 'This replaces the current EN and FR keyword lists for this product with freshly generated ones. Manual edits to the lists are lost.',
        confirmLabel: 'Regenerate',
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      const { failed } = await generateKeywords([product.sku], { force: true });
      if (failed.length) throw new Error(failed[0].error ?? 'Generation failed');
      onGenerated?.();
    } catch (err) {
      setError(err.message ?? 'Generation failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex items-center gap-2">
      {error && <span role="alert" className="text-label-sm text-error max-w-56 truncate" title={error}>{error}</span>}
      <button
        type="button"
        onClick={run}
        disabled={busy || edit.isEditing}
        title={edit.isEditing ? 'Finish editing first' : hasKeywords ? 'Regenerate EN + FR keywords with AI' : 'Generate EN + FR keywords with AI'}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-label-md font-medium text-primary hover:bg-primary-container/40 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
        {hasKeywords ? 'Regenerate' : 'Generate'}
      </button>
    </span>
  );
}

function ContentTab({ product, edit, onGenerated }) {
  return (
    <div className="space-y-6">
      <Section title="English Content">
        <div className="space-y-4">
          <AttrField label="General Title (EN)" attrKey="general_title_en" product={product} edit={edit} />
          <EditableField label="Product Description" fieldKey="description" type="richtext" product={product} edit={edit} />
          <AttrField label="Short Description / Marketing Copy" attrKey="marketing_copy" type="textarea" product={product} edit={edit} />
          <AttrField label="Product URL" attrKey="product_url" product={product} edit={edit} mono />
        </div>
      </Section>

      <Section title="Bullet Points / Features (EN)">
        <BulletPointsEditor product={product} edit={edit} />
      </Section>

      {/* Search terms, not a restatement of the title — what a shopper types.
          Generated on demand (EN + FR at once), refined by hand here. */}
      <Section title="Search Keywords (EN)" defaultOpen={false}
        action={<GenerateKeywordsButton product={product} edit={edit} onGenerated={onGenerated} />}>
        <AttrListField label="Keywords (EN)" attrKey="keywords_en" product={product} edit={edit}
          hint="Separate terms with ; — how a shopper searches, not the product title" />
      </Section>

      <Section title="French Content" defaultOpen={false}>
        <div className="space-y-4">
          <AttrField label="General Title (FR)" attrKey="general_title_fr" product={product} edit={edit} />
          <AttrField label="Description (FR)" attrKey="description_fr" type="textarea" product={product} edit={edit} />
        </div>
      </Section>

      <Section title="Bullet Points / Features (FR)" defaultOpen={false}>
        <BulletPointsEditor product={product} edit={edit} attrKey="bullet_points_fr" />
      </Section>

      <Section title="Search Keywords (FR)" defaultOpen={false}>
        <AttrListField label="Keywords (FR)" attrKey="keywords_fr" product={product} edit={edit}
          hint="Separate terms with ; — French search terms, not a translation of the English list" />
      </Section>
    </div>
  );
}

// ===================== Pricing Tab =====================

function PricingTab({ product, edit, onAddPricing }) {
  // PRICE_KEYS: every price column (the MSRPs, the MAPs and costs of the three levels).
  const noPricing = !edit.isEditing && PRICE_KEYS.every((k) => product[k] == null);
  // While editing: what would stop the save (the rule of priceRules.js, on
  // the prices being changed) and what is worth a second look.
  const typed = edit.isEditing ? { ...product, ...Object.fromEntries(PRICE_KEYS.filter((k) => k in edit.form).map((k) => [k, edit.form[k]])) } : null;
  const problems = typed ? priceProblems(typed, changedPriceKeys(product, typed)) : [];
  const notes = typed ? priceNotes(typed) : [];
  return (
    <div className="space-y-6">
      {problems.length > 0 && (
        <div role="alert" className="px-4 py-3 rounded-xl bg-error-container text-on-error-container text-body-sm">
          <p className="font-medium">These prices cannot be saved:</p>
          <ul className="mt-1 list-disc pl-5 space-y-0.5">
            {problems.map((p) => <li key={p}>{p}</li>)}
          </ul>
        </div>
      )}
      {notes.length > 0 && (
        <div role="status" className="px-4 py-3 rounded-xl bg-surface-container text-on-surface-variant text-body-sm">
          <p className="font-medium text-on-surface">Worth a look (they do not stop the save):</p>
          <ul className="mt-1 list-disc pl-5 space-y-0.5">
            {notes.map((n) => <li key={n}>{n}</li>)}
          </ul>
        </div>
      )}
      {noPricing ? (
        <Section title="Pricing">
          <div className="flex flex-wrap items-center gap-3 py-1">
            <p className="text-body-sm text-on-surface-variant">No pricing set yet.</p>
            {onAddPricing && (
              <button
                type="button"
                onClick={onAddPricing}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-primary text-on-primary text-label-md font-semibold hover:opacity-90 transition-opacity"
              >
                <Plus className="w-3.5 h-3.5" />
                Add pricing
              </button>
            )}
          </div>
        </Section>
      ) : (
        <>
          <Section title="Canada Pricing (CAD)">
            <PriceTierTable
              product={product}
              edit={edit}
              msrpKey="msrp_cad"
              columns={[
                { label: 'MAP', help: 'All marketplaces. Blue is the base MAP; Orange the monthly-promotion level; Purple the flash deal / peak season level.', keys: ['map_cad', 'map_orange_cad', 'map_purple_cad'] },
                { label: 'WC · Rona / Home Depot', keys: ['cost_cad_rona_hd', 'cost_cad_rona_hd_orange', 'cost_cad_rona_hd_purple'] },
                // Small Online Dealers only (user, 2026-10-06): Wayfair Canada is billed
                // in USD from its own levels (the Wayfair Canada section below).
                { label: 'WC · Small Online Dealers', keys: ['cost_cad_wayfair_sod', 'cost_cad_wayfair_sod_orange', 'cost_cad_wayfair_sod_purple'] },
              ]}
            />
          </Section>
          <Section title="USA Pricing (USD)">
            <PriceTierTable
              product={product}
              edit={edit}
              msrpKey="msrp_usd"
              columns={[
                { label: 'MAP', help: 'Blue is the base MAP; Orange the monthly-promotion level; Purple the flash deal / peak season level.', keys: ['map_usd', 'map_orange_usd', 'map_purple_usd'] },
                { label: "WC · Lowe's / HD USA / Small Online / BB&B", keys: ['cost_usd_lowes_sod_bbb', 'cost_usd_lowes_sod_bbb_orange', 'cost_usd_lowes_sod_bbb_purple'] },
                { label: 'WC · Wayfair', keys: ['cost_usd_wayfair', 'cost_usd_wayfair_orange', 'cost_usd_wayfair_purple'] },
                { label: 'WC · Menards', keys: ['cost_usd_menards', 'cost_usd_menards_orange', 'cost_usd_menards_purple'] },
              ]}
            />
          </Section>
          <Section title="Wayfair Canada (USD)">
            <PriceTierTable
              product={product}
              edit={edit}
              columns={[
                { label: 'MAP · Wayfair Canada', help: 'Wayfair Canada in US dollars. Its wholesale cost is billed in USD; Wayfair shows its MAP in CAD (the Canada MAP above) and uses this USD MAP only on the few products where it keeps one.', keys: ['map_usd_wayfair_ca', 'map_usd_wayfair_ca_orange', 'map_usd_wayfair_ca_purple'] },
                { label: 'WC · Wayfair Canada', keys: ['cost_usd_wayfair_ca', 'cost_usd_wayfair_ca_orange', 'cost_usd_wayfair_ca_purple'] },
              ]}
            />
          </Section>
          {/* Costco Canada's prices go apart (user, 2026-11-23): its own MAP and
              its own wholesale cost, in US dollars — never the Canada table's. */}
          <Section title="Costco Canada (USD)">
            <PriceTierTable
              product={product}
              edit={edit}
              columns={[
                { label: 'MAP · Costco Canada', help: "Costco Canada's own MAP, in US dollars. It goes apart from the Canada MAP above, which is for every other marketplace.", keys: ['map_usd_costco', 'map_usd_costco_orange', 'map_usd_costco_purple'] },
                { label: 'WC · Costco Canada', help: "Costco Canada's own wholesale cost, in US dollars.", keys: ['cost_usd_costco', 'cost_usd_costco_orange', 'cost_usd_costco_purple'] },
              ]}
            />
          </Section>
        </>
      )}
    </div>
  );
}

// ===================== Media & Marketplaces =====================

function MediaTab({ sku, category, familyNumber, installationType, brand, cutOut = true }) {
  return (
    <div className="space-y-6">
      <MediaSection sku={sku} familyNumber={familyNumber} category={category} />
      <DocumentsSection sku={sku} category={category} familyNumber={familyNumber} installationType={installationType} brand={brand} cutOut={cutOut} />
    </div>
  );
}

function MarketplacesTab({ product, media, onUpdate }) {
  const { canEdit } = useAuth();
  // One marketplace at a time: the tiles are the menu, the panel below shows
  // only the chosen marketplace's options. Wix sites are separate stores
  // (own catalog, own price rule); keying the card by site remounts it.
  const [selected, setSelected] = useState(null);
  const wixSite = selected && WIX_SITES[selected] ? selected : null;
  // Walmart Canada / USA: this product's row in each latest snapshot
  // (undefined = loading, null = absent).
  const [wmCa, setWmCa] = useState(undefined);
  const [wmUs, setWmUs] = useState(undefined);
  const [bbOffer, setBbOffer] = useState(undefined);
  const [bbExtra, setBbExtra] = useState(null); // what the Best Buy card read: its push bar goes by it
  useEffect(() => {
    let active = true;
    // Just this SKU's item from each latest snapshot (the database picks it
    // out — no longer the whole per-SKU list on every tab switch).
    latestSnapshotItem('bestbuy', product.sku).then((item) => {
      if (active) setBbOffer(item ?? null);
    });
    latestSnapshotItem('walmart_ca', product.sku).then((item) => {
      if (active) setWmCa(item ?? null);
    });
    latestSnapshotItem('walmart_us', product.sku).then((item) => {
      if (active) setWmUs(item ?? null);
    });
    return () => { active = false; };
  }, [product.sku]);
  const [autoLink, setAutoLink] = useState(null); // null | 'busy' | summary | Error
  // Bumped after a "Push <store>" so the store's card below reads it again.
  const [pushTick, setPushTick] = useState(0);

  // One query answers "where is this product?" for every Wix site at once —
  // the strip below doubles as the overview and the site selector.
  const [wixLinks, setWixLinks] = useState(null);
  useEffect(() => {
    let active = true;
    supabase
      .from('wix_links')
      .select('site, wix_product_id, synced_at')
      .eq('sku', product.sku)
      .then(({ data }) => {
        if (active) setWixLinks(new Map((data ?? []).map((r) => [r.site, r])));
      });
    return () => { active = false; };
  }, [product.sku, pushTick]);

  // A store's "Push" ran: its card and the tiles read the store again.
  function afterPush() {
    setPushTick((n) => n + 1);
    onUpdate?.();
  }

  async function runAutoLink() {
    setAutoLink('busy');
    const task = startTask('Auto-link channels', { detail: product.sku });
    try {
      const { autoLinkChannels } = await import('@/features/syndication/api/autoLink');
      const s = await autoLinkChannels(product.sku, { task: task.part(0, 0.95) });
      setAutoLink(s);
      onUpdate?.();
      const { data } = await supabase
        .from('wix_links')
        .select('site, wix_product_id, synced_at')
        .eq('sku', product.sku);
      setWixLinks(new Map((data ?? []).map((r) => [r.site, r])));
      task.finish(s?.errors?.length ? `Done · ${s.errors.length} channel error${s.errors.length === 1 ? '' : 's'}` : 'Links refreshed');
    } catch (err) {
      task.fail(err);
      setAutoLink(err);
    }
  }

  function wixStatus(key) {
    if (!wixLinks) {
      // Legacy column answers for SinksDirect CA before the fetch lands.
      return key === DEFAULT_WIX_SITE ? Boolean(product.wix_product_id) : null;
    }
    return wixLinks.has(key) || (key === DEFAULT_WIX_SITE && Boolean(product.wix_product_id));
  }

  const pick = (key) => setSelected(selected === key ? null : key);
  return (
    <div className="space-y-6">
      {/* Marketplace menu — one tile per store or channel. */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
        {wixSitesFor(product).map((key) => (
          <ChannelTile
            key={key}
            label={WIX_SITES[key].label}
            avatar="W"
            avatarClass="bg-brand-wix/15 text-brand-wix"
            active={selected === key}
            linked={isExcluded(product, wixExclusionKey(key)) ? undefined : wixStatus(key)}
            linkedText={isExcluded(product, wixExclusionKey(key)) ? 'Excluded' : 'Listed'}
            notLinkedText="Not listed"
            onClick={() => pick(key)}
          />
        ))}
        <ChannelTile
          label="Wayfair Canada"
          avatar="WF"
          avatarClass="bg-brand-wayfair/15 text-brand-wayfair"
          active={selected === 'wayfair_ca'}
          linked={isExcluded(product, 'wayfair_ca') ? undefined : Boolean(product.wayfair_item_group_id)}
          linkedText={isExcluded(product, 'wayfair_ca') ? 'Excluded' : 'Connected'}
          notLinkedText="Not listed"
          onClick={() => pick('wayfair_ca')}
        />
        <ChannelTile
          label="Wayfair USA"
          avatar="WF"
          avatarClass="bg-brand-wayfair/15 text-brand-wayfair"
          active={selected === 'wayfair_us'}
          linked={isExcluded(product, 'wayfair_us') ? undefined : Boolean(product.wayfair_usa_item_group_id)}
          linkedText={isExcluded(product, 'wayfair_us') ? 'Excluded' : 'Connected'}
          notLinkedText="Not listed"
          onClick={() => pick('wayfair_us')}
        />
        <ChannelTile
          label="Best Buy Canada"
          avatar="BB"
          avatarClass="bg-brand-bestbuy/10 text-brand-bestbuy"
          active={selected === 'bestbuy'}
          linked={isExcluded(product, 'bestbuy') ? undefined : bbOffer === undefined ? null : Boolean(bbOffer)}
          linkedText={isExcluded(product, 'bestbuy') ? 'Excluded' : 'Listed'}
          notLinkedText="Not listed"
          onClick={() => pick('bestbuy')}
        />
        <ChannelTile
          label="Walmart Canada"
          avatar="WM"
          avatarClass="bg-brand-walmart/10 text-brand-walmart-ink"
          active={selected === 'walmart_ca'}
          linked={isExcluded(product, 'walmart_ca') ? undefined : wmCa === undefined ? null : Boolean(wmCa)}
          linkedText={isExcluded(product, 'walmart_ca') ? 'Excluded' : 'In feed'}
          notLinkedText="Not in feed"
          onClick={() => pick('walmart_ca')}
        />
        <ChannelTile
          label="Walmart USA"
          avatar="WM"
          avatarClass="bg-brand-walmart/10 text-brand-walmart-ink"
          active={selected === 'walmart_us'}
          linked={isExcluded(product, 'walmart_us') ? undefined : wmUs === undefined ? null : Boolean(wmUs)}
          linkedText={isExcluded(product, 'walmart_us') ? 'Excluded' : 'Listed'}
          notLinkedText="Not listed"
          onClick={() => pick('walmart_us')}
        />
        <ChannelTile
          label="Templates"
          avatar={<FileText className="w-4 h-4" />}
          avatarClass="bg-surface-container-highest text-on-surface-variant"
          active={selected === 'templates'}
          linked={undefined}
          linkedText="Marketplace files"
          onClick={() => pick('templates')}
        />
      </div>

      {/* Cross-channel actions. The create/import flows run auto-link on their own;
          the button re-runs it when the product has since appeared on a channel. */}
      <div className="flex items-center gap-3 flex-wrap -mt-2">
        <button
          type="button"
          onClick={runAutoLink}
          disabled={autoLink === 'busy'}
          className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors disabled:opacity-40"
        >
          {autoLink === 'busy' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Link2 className="w-3.5 h-3.5" />}
          Auto-link channels
        </button>
        {/* "Push SinksDirect" / "Push Stylish" moved into each store's card
            as "Push <store>" (user, 2026-11-04). */}
        {autoLink && autoLink !== 'busy' && (
          autoLink instanceof Error ? (
            <span role="alert" className="text-body-sm text-error">{autoLink.message}</span>
          ) : (
            <span role="status" className="text-body-sm text-on-surface-variant">
              Wix links: {Object.values(autoLink.wix ?? {}).reduce((a, b) => a + b, 0)}/{wixSitesFor(product).length} sites
              {' '}· Wayfair CA: {autoLink.wayfair ? 'linked' : 'not found'}
              {' '}· Wayfair USA: {autoLink.wayfair_usa ? 'linked' : 'not found'}
              {autoLink.bestbuy ? ' · on Best Buy' : ''}
              {autoLink.walmart_us ? ' · on Walmart US' : ''}
            </span>
          )
        )}
      </div>

      {/* The chosen marketplace's options — nothing else. */}
      {selected == null && (
        <p className="text-body-sm text-on-surface-variant">Pick a marketplace above to see its listing, pushes and files.</p>
      )}
      {selected && selected !== 'templates' && isExcluded(product, WIX_SITES[selected] ? wixExclusionKey(selected) : selected) && (
        <ExcludedNotice product={product} label={WIX_SITES[selected]?.label ?? marketplaceLabel(selected)} />
      )}
      {/* "Push <store>": everything the PIM has, accepted as it recommends it. */}
      {canEdit && selected && selected !== 'templates'
        && !isExcluded(product, WIX_SITES[selected] ? wixExclusionKey(selected) : selected)
        && (!wixSite || wixSiteSells(wixSite, product)) && (
        <ChannelPushBar
          key={selected}
          channel={selected}
          product={product}
          linked={
            wixSite ? wixStatus(wixSite)
              : selected === 'wayfair_ca' ? Boolean(product.wayfair_item_group_id)
                : selected === 'wayfair_us' ? Boolean(product.wayfair_usa_item_group_id)
                  : selected === 'walmart_us' ? (wmUs === undefined ? null : Boolean(wmUs))
                    : selected === 'bestbuy' ? (bbOffer === undefined ? null : Boolean(bbOffer))
                    : null
          }
          extra={selected === 'bestbuy' ? bbExtra : undefined}
          onPushed={afterPush}
        />
      )}
      {wixSite && !isExcluded(product, wixExclusionKey(wixSite)) && (
        wixSiteSells(wixSite, product) ? (
          <WixSyndicationCard key={`${wixSite}-${pushTick}`} site={wixSite} product={product} media={media} onUpdate={onUpdate} />
        ) : (
          <p className="text-body-sm text-on-surface-variant">{product.brand} products are not sold on {WIX_SITES[wixSite].label}.</p>
        )
      )}
      {selected === 'wayfair_ca' && !isExcluded(product, 'wayfair_ca') && (
        <>
          <WayfairProductCard key={`wf-ca-${pushTick}`} product={product} onUpdate={onUpdate} />
          {/* New listings go to Wayfair CANADA only — Wayfair mirrors them to USA
              (user rule, 2026-09-15). */}
          <WayfairAdditionCard product={product} supplier="CAN" />
        </>
      )}
      {selected === 'wayfair_us' && !isExcluded(product, 'wayfair_us') && <WayfairProductCard product={product} onUpdate={onUpdate} supplier="USA" />}
      {selected === 'bestbuy' && !isExcluded(product, 'bestbuy') && <BestBuyProductCard key={pushTick} sku={product.sku} onPlan={setBbExtra} />}
      {selected === 'walmart_ca' && !isExcluded(product, 'walmart_ca') && <WalmartProductCard market="ca" product={product} row={wmCa ?? null} loading={wmCa === undefined} />}
      {selected === 'walmart_us' && !isExcluded(product, 'walmart_us') && (
        <>
          <WalmartProductCard market="us" product={product} row={wmUs ?? null} loading={wmUs === undefined} />
          <WalmartAdditionCard product={product} />
        </>
      )}
      {selected === 'templates' && <ExportTemplatesCard product={product} media={media} />}
      {/* Exclusions stay at the bottom whatever marketplace is open (user
          request 2026-09-24: they used to vanish once a tile was picked). */}
      <ChannelExclusionsCard product={product} onUpdate={onUpdate} />
    </div>
  );
}

// Compact channel tile: brand avatar, name, link-status dot. `active` marks
// the Wix site whose card is currently shown below.
// What an excluded marketplace shows instead of its tools.
function ExcludedNotice({ product, label }) {
  return (
    <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest px-8 py-5 flex items-start gap-3">
      <Ban className="w-4 h-4 mt-0.5 text-error flex-shrink-0" />
      <p className="text-body-sm text-on-surface">{product.sku} is excluded from {label}. Nothing is pushed, listed, exported or promoted there. Switch it back on in Excluded marketplaces below.</p>
    </section>
  );
}

function ChannelTile({ label, avatar, avatarClass, active = false, linked, linkedText = 'Linked', notLinkedText = 'Not linked', onClick }) {
  const status = linked === undefined
    ? { dot: null, text: linkedText }
    : linked === null
      ? { dot: 'bg-on-surface-variant/30 animate-pulse', text: 'Checking…' }
      : linked
        ? { dot: 'bg-tertiary', text: linkedText }
        : { dot: 'bg-on-surface-variant/40', text: notLinkedText };
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl border text-left transition-colors ${
        active
          ? 'border-primary bg-primary-container/25'
          : 'border-outline-variant bg-surface hover:bg-surface-container-low'
      }`}
    >
      <span aria-hidden="true" className={`w-8 h-8 rounded-lg flex items-center justify-center text-label-lg font-bold flex-shrink-0 ${avatarClass}`}>
        {avatar}
      </span>
      <span className="min-w-0">
        <span className="block text-label-lg font-medium text-on-surface truncate">{label}</span>
        <span className="flex items-center gap-1.5 text-label-md text-on-surface-variant">
          {status.dot && <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${status.dot}`} />}
          {status.text}
        </span>
      </span>
    </button>
  );
}

function ExportTemplatesCard({ product, media }) {
  const { templates, loading } = useTemplates();
  const [exporting, setExporting] = useState(null);
  const [error, setError] = useState(null);
  const [asking, setAsking] = useState(null); // { marketplace, purposes }
  const [askingMerchant, setAskingMerchant] = useState(null); // { marketplace, files, purpose }
  const [askingRona, setAskingRona] = useState(null); // { marketplace, files, purpose, choices } — Rona's two new listing files

  // One action per marketplace. A marketplace can carry files for several
  // purposes (new listing, update, prices, promotions): with one purpose the
  // button says which; with more, clicking asks before anything downloads.
  const entries = useMemo(() => {
    const byMarket = new Map();
    for (const t of templates) {
      if (!templateMatchesProduct(t, product)) continue;
      // Marketplace exclusion (rule 2026-09-22): no file for a switched-off marketplace.
      const key = templateMarketplaceKey(t.marketplace);
      if (key && isExcluded(product, key)) continue;
      if (!byMarket.has(t.marketplace)) byMarket.set(t.marketplace, []);
      byMarket.get(t.marketplace).push(t);
    }
    return [...byMarket.entries()].map(([marketplace, files]) => {
      const purposes = purposesIn(files);
      const single = purposes.length === 1 ? purposes[0] : null;
      const set = filesFor(marketplace, files, single?.value ?? 'new_listing');
      return {
        key: marketplace,
        marketplace,
        files,
        purposes,
        detail: single
          ? `${single.label} · ${setDetail(marketplace, set)}`
          : purposes.map((p) => p.label).join(' · '),
      };
    }).filter((e) => e.files.length);
  }, [templates, product]);

  // The files of one purpose, with the per-marketplace set rules (Menards
  // and Lowe's ship multi-file sets that download as one ZIP).
  function filesFor(marketplace, files, purpose) {
    const own = files.filter((t) => templatePurpose(t) === purpose);
    if (/menards/i.test(marketplace)) return own.filter((t) => !/recipient|reference\.xls/i.test(t.file_name));
    return own;
  }
  function setDetail(marketplace, set) {
    if (!set.length) return 'no file';
    if (/menards|lowe/i.test(marketplace) && set.length > 1) return `set of ${set.length} files · one ZIP`;
    return set[0].file_name;
  }

  function startExport(entry) {
    if (entry.purposes.length > 1) {
      setAsking({ marketplace: entry.marketplace, purposes: entry.purposes, files: entry.files });
      return;
    }
    runExport(entry.marketplace, entry.files, entry.purposes[0]?.value ?? 'new_listing');
  }

  async function runExport(marketplace, files, purpose, merchantEmail = '', ronaKind = null) {
    setAsking(null);
    // The Lowe's merchant changes often: a new listing asks who it is, every time.
    if (/lowe/i.test(marketplace) && purpose === 'new_listing' && !merchantEmail) {
      setAskingMerchant({ marketplace, files, purpose });
      return;
    }
    // Rona's new listing is two files (user, 2026-11-19): which one, before anything downloads.
    if (/rona/i.test(marketplace) && purpose === 'new_listing' && !ronaKind) {
      const choices = ronaListingChoices(filesFor(marketplace, files, purpose));
      if (choices.length > 1) {
        setAskingRona({ marketplace, files, purpose, choices });
        return;
      }
    }
    setExporting(marketplace);
    setError(null);
    const task = startTask(`${marketplace} export`, { detail: product.sku });
    let done = 'Downloaded';
    try {
      const set = filesFor(marketplace, files, purpose).filter((t) => !ronaKind || ronaTemplateKind(t) === ronaKind);
      if (!set.length) throw new Error(`No ${templatePurposeLabel(purpose)} file for ${marketplace} fits this product.`);
      const tag = purpose === 'new_listing' ? '' : `_${templatePurposeLabel(purpose).replace(/[^\w]+/g, '')}`;
      const base = `${(product.model_name || product.sku).replace(/[^\w-]+/g, '_')}${tag}`;
      // The exporters load on click — they stay out of the page's first download.
      if (/menards/i.test(marketplace)) {
        const { generateMenardsFromTemplates } = await import('@/features/syndication/exports/menardsExport');
        const res = await generateMenardsFromTemplates(set, [product], { task });
        if (res.images) done = `Downloaded + ${res.images} image${res.images === 1 ? '' : 's'}`;
        if (res.missingData.length) setError(`Downloaded. To look at: ${res.missingData.join(' · ')}`);
      } else if (/wayfair/i.test(marketplace)) {
        // Wayfair exports the whole variant family, so name the file by collection.
        const { generateWayfairFromTemplate } = await import('@/features/syndication/exports/wayfairExport');
        const res = await generateWayfairFromTemplate(set[0].storage_path, [product], `Wayfair_${base}`, { task });
        if (res.warnings?.length) {
          setError(
            `Downloaded ${res.count} variant(s). ${res.warnings.length} share a finish — set a 2nd Variant Grouping in Excel before uploading (details in console).`
          );
        }
      } else if (/amazon/i.test(marketplace)) {
        const { generateAmazonFromTemplate } = await import('@/features/syndication/exports/amazonExport');
        await generateAmazonFromTemplate(set[0].storage_path, [product], `Amazon_${base}`, { task });
      } else if (/walmart/i.test(marketplace)) {
        const { generateWalmartFromTemplate } = await import('@/features/syndication/exports/walmartExport');
        await generateWalmartFromTemplate(set[0].storage_path, [product], `Walmart_${base}`, { task });
      } else if (/rona/i.test(marketplace)) {
        const { generateRonaFromTemplate } = await import('@/features/syndication/exports/ronaExport');
        const res = await generateRonaFromTemplate(set[0].storage_path, [product], `Rona_${base}`, { task });
        if (res.missingData.length) setError(`Downloaded. Missing in the file: ${res.missingData.join(' · ')}`);
      } else if (/home ?depot.*(\bca\b|canada)/i.test(marketplace)) {
        const { generateHomeDepotCaFromTemplate } = await import('@/features/syndication/exports/homeDepotCaExport');
        const res = await generateHomeDepotCaFromTemplate(set[0].storage_path, [product], `HomeDepotCA_${base}`, { task });
        if (res.media?.files) done = `Downloaded + ${res.media.files} media file${res.media.files === 1 ? '' : 's'}${res.media.failed?.length ? ` · ${res.media.failed.length} could not be fetched` : ''}`;
      } else if (/home ?depot/i.test(marketplace)) {
        const { generateHomeDepotFromTemplate } = await import('@/features/syndication/exports/homeDepotExport');
        await generateHomeDepotFromTemplate(set[0].storage_path, [product], `HomeDepot_${base}`, { task });
      } else if (/lowe/i.test(marketplace)) {
        const { generateLowesSet, describeLowesExport } = await import('@/features/syndication/exports/lowesExport');
        const res = await generateLowesSet(set, [product], `Lowes_${base}`, { task, merchantEmail });
        if (res.media.files) done = `Downloaded + ${res.media.files} product file${res.media.files === 1 ? '' : 's'}`;
        if (res.offList.length || res.forecast?.odooError || res.media.failed.length) setError(describeLowesExport(res));
      } else if (/bb&b|bbb|overstock/i.test(marketplace)) {
        // "Update listing" fills Beyond's Product Export, "New listing" its First Cost file — which also
        // reads the export, so the exporter takes every file of the marketplace.
        const { generateBeyondExport } = await import('@/features/syndication/exports/bbbExport');
        const res = await generateBeyondExport(files, [{ product, media }], { purpose, task });
        done = res.report.updated.length ? 'Downloaded · its listing updated' : res.report.options.length ? 'Downloaded · a new option of its listing' : 'Downloaded · a new listing';
        // After its first sentence the message is what a person should look at.
        const toLookAt = res.message.replace(/^[^.]*\.\s*/, '');
        if (toLookAt) setError(`Downloaded. ${toLookAt}`);
      } else {
        throw new Error(
          `${marketplace} templates are uploaded but the export mapping isn't built yet — Wayfair, Amazon, BB&B and Menards are supported so far.`
        );
      }
      // The download is a listing the PIM sent out (the EOS ScoreCard counts them); BB&B's exporter notes its own.
      if (!/bb&b|bbb|overstock/i.test(marketplace)) logListingExport(marketplace, purpose, [product.sku]);
      task.finish(done);
    } catch (err) {
      task.fail(err);
      setError(err.message);
    } finally {
      setExporting(null);
    }
  }

  if (loading || entries.length === 0) return null;

  return (
    <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest overflow-hidden">
      <header className="px-8 py-5 border-b border-outline-variant flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-secondary-container/60 text-on-secondary-container flex items-center justify-center flex-shrink-0">
            <FileText className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-title-lg text-on-surface leading-tight">Export Templates</h3>
            <p className="text-body-sm text-on-surface-variant mt-0.5">
              Pre-filled files for manual upload. A marketplace with several kinds of file asks which one first.
            </p>
          </div>
        </div>
        <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-surface-container-high text-on-surface-variant text-label-sm">
          {entries.length} marketplace{entries.length === 1 ? '' : 's'}
        </span>
      </header>
      <div className="px-8 py-6">
        <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-2">
          {entries.map((entry) => (
            <button
              key={entry.key}
              type="button"
              onClick={() => startExport(entry)}
              disabled={exporting === entry.key}
              className="group flex items-center gap-3 px-3.5 py-3 rounded-xl border border-outline-variant bg-surface hover:border-primary/40 hover:bg-surface-container-low transition-colors text-left disabled:opacity-60"
            >
              <span aria-hidden="true" className="w-9 h-9 rounded-lg bg-surface-container-high text-on-surface-variant flex items-center justify-center text-label-lg font-bold flex-shrink-0">
                {marketplaceInitials(entry.marketplace)}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-body-md text-on-surface font-medium truncate">{entry.marketplace}</span>
                <span className="block text-body-sm text-on-surface-variant truncate" title={entry.detail}>
                  {entry.detail}
                </span>
              </span>
              <span className="flex-shrink-0 text-on-surface-variant group-hover:text-primary transition-colors">
                {exporting === entry.key
                  ? <ThinkingOrb state="composing" size={20} className="w-4 h-4" />
                  : <Download className="w-4 h-4" />}
              </span>
            </button>
          ))}
        </div>
        {error && (
          <p role="alert" className="text-body-sm text-error mt-3 animate-banner-in">{error}</p>
        )}
      </div>
      {asking && (
        <ExportPurposeDialog
          marketplace={asking.marketplace}
          purposes={asking.purposes}
          onPick={(purpose) => runExport(asking.marketplace, asking.files, purpose)}
          onClose={() => setAsking(null)}
        />
      )}
      {askingMerchant && (
        <LowesMerchantDialog
          onConfirm={(email) => {
            const { marketplace, files, purpose } = askingMerchant;
            setAskingMerchant(null);
            runExport(marketplace, files, purpose, email);
          }}
          onClose={() => setAskingMerchant(null)}
        />
      )}
      {askingRona && (
        <RonaListingDialog
          choices={askingRona.choices}
          onPick={(kind) => {
            const { marketplace, files, purpose } = askingRona;
            setAskingRona(null);
            runExport(marketplace, files, purpose, '', kind);
          }}
          onClose={() => setAskingRona(null)}
        />
      )}
    </section>
  );
}

// "Home Depot CA" → HD, "Amazon US" → AM, "BB&B / Overstock" → BO. Market
// suffixes don't make it into the monogram — the name next to it carries them.
function marketplaceInitials(name) {
  const words = name
    .split(/[\s/]+/)
    .filter((w) => w && !/^(ca|us|usa|canada)$/i.test(w));
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return (words[0] ?? name).slice(0, 2).toUpperCase();
}

// ===================== AttrField — reads/writes from attributes JSONB =====================

/**
 * `unit` marks the attribute as a length stored in inches: the label gets the
 * unit suffix and the read-only value is converted for display. Editing always
 * falls back to inches — the stored unit — so a save can never drift.
 */
/**
 * A length the retailer sheets want written as a fraction (8.875 → 8 7/8").
 * Always derived from the stored decimal and never editable, so the two can't
 * contradict each other. While editing it follows the input live, so the
 * fraction shown is the one the value being typed will produce.
 *
 * Marked with an inch mark because the unit toggle only rewrites the decimals —
 * a fraction of inches means nothing in centimetres.
 */
function FractionField({ label, attrKey, product, edit }) {
  const raw = edit.isEditing ? edit.form['_' + attrKey] : attr(product, attrKey);
  const fraction = toFractionLength(raw);
  return <Field label={`${label} (Fractions)`} value={fraction ? `${fraction}"` : null} />;
}

// `options` = a fixed list (a <select>); `suggest` = true for the catalog's own
// values plus "Other…", or a list that leads them; `skuList` = the SKUs that
// can be picked, several at once ("A-802B; A-803B").
// What the UPC field says under itself while it is typed: how many digits
// are in so far, or what is wrong with it (the rule the save applies).
function upcFieldNote(value, stored) {
  const v = String(value ?? '').trim();
  if (!v || v === String(stored ?? '').trim()) return null;
  if (/^\d+$/.test(v) && v.length < 12) return { tone: 'hint', text: `${v.length} of 12 digits` };
  const problem = upcProblem(v);
  return problem ? { tone: 'error', text: `Not a valid UPC: ${problem}.` } : null;
}

// `note` (a plain text field only): (typed value, stored value) → null or
// { tone: 'hint' | 'error', text }, shown under the input as it is typed.
function AttrField({ label, attrKey, type = 'text', product, edit, mono, options, unit, weight, suggest, skuList, help, note }) {
  const { isEditing, form, setField } = edit;
  const formKey = '_' + attrKey;
  const shownUnit = unit ? (isEditing ? 'in' : unit) : null;
  if (shownUnit) label = withUnit(label, shownUnit);
  // `weight` = the page's unit switch: pounds while editing (what is stored), kilos under "cm"
  const shownWeight = weight ? (isEditing ? 'lb' : weightUnitFor(weight)) : null;
  if (shownWeight) label = withUnit(label, shownWeight);
  // The controls' accessible name — the plain text, before HelpTip wraps it.
  const name = typeof label === 'string' ? label : undefined;
  const helpText = help ?? FIELD_HELP[attrKey];
  if (helpText) label = <>{label}<HelpTip text={helpText} /></>;

  if (!isEditing) {
    const val = attr(product, attrKey);
    // a count of 0 (installation holes) reads "0", not "—"
    if (type === 'select') return <Field label={label} value={val != null && val !== '' ? String(val) : null} />;
    if (shownUnit) return <Field label={label} value={toDisplayLength(val, shownUnit)} mono={mono} />;
    if (shownWeight) return <Field label={label} value={toDisplayWeight(val, shownWeight)} mono={mono} />;
    if (type === 'boolean') {
      return (
        <div className="flex flex-col gap-1">
          <span className="text-label-md text-on-surface-variant">{label}</span>
          <span className={`text-body-md font-medium ${val ? 'text-success' : 'text-on-surface-variant'}`}>{val ? 'Yes' : 'No'}</span>
        </div>
      );
    }
    if (type === 'number') return <Field label={label} value={val != null ? String(val) : null} mono={mono} />;
    if (type === 'url') {
      if (!val) return <Field label={label} value={null} />;
      const pretty = String(val).replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
      return (
        <div className="flex flex-col gap-1">
          <span className="text-label-md text-on-surface-variant">{label}</span>
          <a href={val} target="_blank" rel="noopener noreferrer" title={val} className="inline-flex items-center gap-1.5 text-body-md text-primary hover:underline w-fit">
            {pretty}
            <span className="sr-only"> (opens in new tab)</span>
            <ExternalLink className="w-3.5 h-3.5 flex-shrink-0" />
          </a>
        </div>
      );
    }
    if (type === 'textarea') {
      if (!val) return <Field label={label} value={null} />;
      return (
        <div className="flex flex-col gap-1">
          <span className="text-label-md text-on-surface-variant">{label}</span>
          <p className="text-body-sm leading-relaxed text-on-surface-variant whitespace-pre-wrap rounded-lg bg-surface-container-low px-4 py-3 max-w-3xl">{val}</p>
        </div>
      );
    }
    return <Field label={label} value={val} mono={mono} />;
  }

  const value = form[formKey];
  const inputBase = 'w-full px-3 py-2 rounded-lg border border-outline-variant bg-surface text-body-md text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-colors';

  if (suggest) {
    const lead = Array.isArray(suggest) ? suggest : [];
    return (
      <div className="flex flex-col gap-1">
        <span className="text-label-md text-on-surface-variant">{label}</span>
        <SuggestInput
          value={value ?? ''}
          onChange={(v) => setField(formKey, v)}
          suggestions={[...new Set([...lead, ...(edit.suggestions?.[attrKey] ?? [])])]}
          inputBase={inputBase}
          ariaLabel={name}
        />
      </div>
    );
  }

  if (skuList) {
    return (
      <div className="flex flex-col gap-1">
        <span className="text-label-md text-on-surface-variant">{label}</span>
        <SkuListInput value={value ?? ''} onChange={(v) => setField(formKey, v)} options={skuList} inputBase={inputBase} ariaLabel={name} />
      </div>
    );
  }

  if (type === 'select' && options) {
    return (
      <div className="flex flex-col gap-1">
        <span className="text-label-md text-on-surface-variant">{label}</span>
        <select value={value == null ? '' : String(value)} onChange={(e) => setField(formKey, e.target.value)} aria-label={name} className={inputBase}>
          <option value="">—</option>
          {/* a stored number (2) is its option ("2"), not an off-list value */}
          {(value != null && value !== '' && !options.includes(String(value)) ? [String(value), ...options] : options).map((o) => (<option key={o} value={o}>{o}</option>))}
        </select>
      </div>
    );
  }

  if (type === 'textarea') {
    return (
      <div className="flex flex-col gap-1">
        <span className="text-label-md text-on-surface-variant">{label}</span>
        <textarea
          value={value ?? ''}
          onChange={(e) => setField(formKey, e.target.value)}
          rows={6}
          aria-label={name}
          className={inputBase + ' resize-y'}
          placeholder={`Enter ${(typeof label === 'string' ? label.toLowerCase() : 'value')}…`}
        />
      </div>
    );
  }

  if (type === 'boolean') {
    return (
      <div className="flex items-center justify-between">
        <span className="text-body-md text-on-surface">{label}</span>
        <button type="button" role="switch" aria-checked={!!value} aria-label={name} onClick={() => setField(formKey, !value)}
          className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${value ? 'bg-primary' : 'bg-outline-variant'}`}>
          <span className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${value ? 'translate-x-6' : 'translate-x-1'}`} />
        </button>
      </div>
    );
  }

  if (type === 'number') {
    return (
      <div className="flex flex-col gap-1">
        <span className="text-label-md text-on-surface-variant">{label}</span>
        <input type="number" step="any" value={value ?? ''} onChange={(e) => setField(formKey, e.target.value)} placeholder="0" aria-label={name} className={inputBase} />
      </div>
    );
  }

  const noted = note ? note(value, attr(product, attrKey)) : null;
  const noteId = `attr-note-${attrKey}`;
  return (
    <div className="flex flex-col gap-1">
      <span className="text-label-md text-on-surface-variant">{label}</span>
      <input type="text" value={value ?? ''} onChange={(e) => setField(formKey, e.target.value)} aria-label={name}
        aria-invalid={noted?.tone === 'error' ? true : undefined} aria-describedby={noted ? noteId : undefined}
        placeholder={`Enter ${(typeof label === 'string' ? label.toLowerCase() : 'value')}…`} className={`${inputBase} ${mono ? 'font-mono' : ''}`} />
      {/* Always in the page so a screen reader hears it change; out of the
          layout (sr-only) while there is nothing to say. */}
      {note && (
        <span id={noteId} role="status" className={!noted ? 'sr-only' : `text-body-sm ${noted.tone === 'error' ? 'text-error' : 'text-on-surface-variant'}`}>
          {noted?.text ?? ''}
        </span>
      )}
    </div>
  );
}

// ===================== AttrDimensionsField =====================

function AttrDimensionsField({ label, attrKey, keys, labels, product, edit, unit = 'in' }) {
  const { isEditing, form, setField } = edit;
  const formKey = '_' + attrKey;
  const dims = isEditing ? (form[formKey] ?? {}) : (attr(product, attrKey) ?? {});
  // Inches while editing — the unit the values are actually stored in.
  const shownUnit = isEditing ? 'in' : unit;

  if (!isEditing) {
    const parts = keys
      .map((k, i) => {
        const shown = toDisplayLength(dims[k], shownUnit);
        return shown != null ? `${labels[i]} ${shown}` : null;
      })
      .filter(Boolean);
    return <Field label={withUnit(label, shownUnit)} value={parts.length > 0 ? parts.join(' × ') : null} />;
  }

  function updateDim(key, value) {
    setField(formKey, { ...dims, [key]: value });
  }

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-label-md text-on-surface-variant">{withUnit(label, shownUnit)}</span>
      <div className="flex items-center gap-2">
        {keys.map((k, i) => (
          <div key={k} className="flex-1">
            <input type="number" step="any" value={dims[k] ?? ''} onChange={(e) => updateDim(k, e.target.value)}
              placeholder={labels[i]} aria-label={`${withUnit(label, shownUnit)} — ${labels[i]}`}
              className="w-full px-3 py-2 rounded-lg border border-outline-variant bg-surface text-body-md text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-colors" />
            <span className="text-label-md text-on-surface-variant mt-0.5 block text-center">{labels[i]}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ===================== AttrListField — for arrays of strings in attributes =====================

// Free-text items such as "A-902DG Drying Rack" or "Pop-up Drain (D-701H)"
// carry a SKU: when that SKU is a product in the PIM the chip links to it.
// Exact SKU match only — "A906" and "A-906" are different brands, never the same product.
const SKU_TOKEN_RE = /\b[A-Z]{1,3}-?\d{2,4}[A-Z]{0,3}\b/gi;
function useLinkedSkus(items) {
  const candidates = useMemo(() => {
    const set = new Set();
    for (const item of items) for (const m of String(item).match(SKU_TOKEN_RE) ?? []) set.add(m.toUpperCase());
    return [...set];
  }, [items]);
  const key = candidates.join('|');
  const [known, setKnown] = useState({});
  useEffect(() => {
    if (!candidates.length) { setKnown({}); return; }
    let alive = true;
    supabase.from('products').select('sku, model_name').in('sku', candidates).then(({ data }) => {
      if (alive) setKnown(Object.fromEntries((data ?? []).map((p) => [p.sku.toUpperCase(), p])));
    });
    return () => { alive = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return (item) => {
    for (const m of String(item).match(SKU_TOKEN_RE) ?? []) {
      const p = known[m.toUpperCase()];
      if (p) return p;
    }
    return null;
  };
}

function LinkedChips({ items }) {
  const linked = useLinkedSkus(items);
  return (
    <div className="flex flex-wrap gap-2">
      {items.map((item, i) => {
        const p = linked(item);
        if (!p) return <span key={i} className="px-3 py-1 rounded-full bg-surface-container text-body-sm text-on-surface">{String(item)}</span>;
        return (
          <Link
            key={i}
            to={`/catalog/${encodeURIComponent(p.sku)}`}
            title={`Open ${p.sku}${p.model_name ? ` · ${p.model_name}` : ''}`}
            className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-primary-container/40 text-body-sm text-primary hover:bg-primary-container transition-colors"
          >
            {String(item)}
            <ChevronRight className="w-3.5 h-3.5 flex-shrink-0" />
          </Link>
        );
      })}
    </div>
  );
}

function AttrListField({ label, attrKey, product, edit, hint, linkSkus = false }) {
  const { isEditing, form, setField } = edit;

  if (!isEditing) {
    const raw = attr(product, attrKey);
    const items = Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
    if (items.length === 0) return <Field label={label} value={null} />;
    return (
      <div className="flex flex-col gap-1">
        <span className="text-label-md text-on-surface-variant">{label}</span>
        {linkSkus ? <LinkedChips items={items} /> : (
          <div className="flex flex-wrap gap-2">
            {items.map((item, i) => (
              <span key={i} className="px-3 py-1 rounded-full bg-surface-container text-body-sm text-on-surface">{String(item)}</span>
            ))}
          </div>
        )}
      </div>
    );
  }

  // Edit as "A; B" text — buildPatch splits it back into an array.
  const formKey = '_' + attrKey;
  const value = form[formKey] ?? '';
  return (
    <div className="flex flex-col gap-1">
      <span className="text-label-md text-on-surface-variant">{label}</span>
      <input
        type="text"
        value={typeof value === 'string' ? value : joinList(value)}
        onChange={(e) => setField(formKey, e.target.value)}
        aria-label={typeof label === 'string' ? label : undefined}
        placeholder={`Enter ${(typeof label === 'string' ? label.toLowerCase() : 'value')}…`}
        className="w-full px-3 py-2 rounded-lg border border-outline-variant bg-surface text-body-md text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-colors"
      />
      {hint && <span className="text-label-md text-on-surface-variant mt-0.5">{hint}</span>}
    </div>
  );
}

// ===================== BulletPointsEditor — reads from attributes JSONB =====================

function BulletPointsEditor({ product, edit, attrKey = 'bullet_points' }) {
  const { isEditing, form, setField } = edit;
  const formKey = '_' + attrKey;
  const bullets = isEditing ? (form[formKey] ?? []) : (attr(product, attrKey) ?? []);

  if (!isEditing) {
    if (bullets.length === 0) return <p className="text-body-md text-on-surface-variant">No bullet points yet.</p>;
    return (
      <ol className="space-y-2">
        {bullets.map((b, i) => (
          <li key={i} className="flex items-start gap-3">
            <span className="text-label-md text-on-surface-variant mt-0.5 w-5 text-right flex-shrink-0">{i + 1}.</span>
            <span className="text-body-md text-on-surface">{b}</span>
          </li>
        ))}
      </ol>
    );
  }

  function updateBullet(index, value) {
    const next = [...bullets];
    next[index] = value;
    setField(formKey, next);
  }
  function addBullet() {
    if (bullets.length >= MAX_BULLETS) return;
    setField(formKey, [...bullets, '']);
  }
  function removeBullet(index) {
    setField(formKey, bullets.filter((_, i) => i !== index));
  }

  return (
    <div className="space-y-2">
      {bullets.map((b, i) => (
        <div key={i} className="flex items-center gap-2">
          <span className="text-label-md text-on-surface-variant w-5 text-right flex-shrink-0">{i + 1}.</span>
          <input type="text" value={b} onChange={(e) => updateBullet(i, e.target.value)} placeholder={`Feature ${i + 1}`}
            aria-label={`Bullet point ${i + 1}`}
            className="flex-1 px-3 py-2 rounded-lg border border-outline-variant bg-surface text-body-md text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-colors" />
          <button type="button" onClick={() => removeBullet(i)} aria-label={`Remove bullet point ${i + 1}`}
            className="p-1.5 rounded-full text-on-surface-variant hover:text-error hover:bg-error-container/40 transition-colors" title="Remove">
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      ))}
      {bullets.length < MAX_BULLETS && (
        <button type="button" onClick={addBullet}
          className="inline-flex items-center gap-1.5 text-body-sm text-primary hover:text-primary/80 transition-colors mt-1">
          <Plus className="w-4 h-4" /> Add bullet point
        </button>
      )}
    </div>
  );
}

// ===================== EditableField — for direct columns =====================

// Derived pricing (rule 2026-09-01): B&M (Brick & Mortar) Cost = MSRP x 0.30
// per market.
// Computed on the fly — never stored, so it can't go stale.
// One market's pricing as a table: MSRP and the derived B&M cost on top,
// then a row per price level (Blue base / Orange monthly promotion / Purple
// flash deal or special event) across MAP and each channel cost. Cells edit
// in place when the page is in edit mode.
const PRICE_TIERS = [
  { key: 'blue', label: 'Blue', hint: 'Base', dot: 'bg-[#4a8ee6]' },
  { key: 'orange', label: 'Orange', hint: 'Monthly promotion', dot: 'bg-[#f0b27a]' },
  { key: 'purple', label: 'Purple', hint: 'Flash deal / peak season', dot: 'bg-[#7e3fbd]' },
];
function PriceTierTable({ product, edit, msrpKey, columns }) {
  const { isEditing, form, setField } = edit;
  const cell = (key, name) => {
    if (!isEditing) {
      const v = product[key];
      return <span className={v == null || v === '' ? 'text-on-surface-variant' : 'text-on-surface'}>{v == null || v === '' ? '—' : formatCAD(v)}</span>;
    }
    return (
      <input
        type="number"
        step="0.01"
        value={form[key] ?? ''}
        onChange={(e) => setField(key, e.target.value)}
        placeholder="—"
        aria-label={name}
        className="w-24 px-2 py-1 rounded-md border border-outline-variant bg-surface text-body-sm text-on-surface text-right tabular-nums focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
      />
    );
  };
  return (
    <div className="space-y-4">
      {msrpKey && (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-4">
          <EditableField label="MSRP" fieldKey={msrpKey} type="currency" product={product} edit={edit} />
          <DerivedCost label="B&M Cost" baseKey={msrpKey} factor={0.3} product={product} edit={edit} help="Brick & Mortar: MSRP × 0.30 — calculated, updates with MSRP." />
        </div>
      )}
      <div className="overflow-x-auto" tabIndex={0}>
        <table className="w-full text-body-sm">
          <thead>
            <tr className="text-label-sm text-on-surface-variant">
              <th className="text-left font-medium pb-2 pr-4 w-56">Level<HelpTip text="WC = wholesale cost per channel. Blue is the base level; Orange the monthly promotion; Purple flash deals and peak season events." /></th>
              {columns.map((c) => (
                <th key={c.label} className="text-right font-medium pb-2 pl-4 whitespace-nowrap">
                  {c.label}{c.help ? <HelpTip text={c.help} /> : null}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-outline-variant/60">
            {PRICE_TIERS.map((tier, i) => (
              <tr key={tier.key} className="align-middle">
                <td className="py-2 pr-4">
                  <span className="inline-flex items-center gap-2">
                    <span className={`w-2.5 h-2.5 rounded-full ${tier.dot}`} />
                    <span className="text-on-surface font-medium">{tier.label}</span>
                    <span className="text-on-surface-variant whitespace-nowrap">{tier.hint}</span>
                  </span>
                </td>
                {columns.map((c) => (
                  <td key={c.label} className="py-2 pl-4 text-right tabular-nums">{cell(c.keys[i], `${c.label} — ${tier.label}`)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function DerivedCost({ label, baseKey, factor, product, edit, help }) {
  const base = edit.isEditing ? edit.form[baseKey] : product[baseKey];
  const value = base != null && base !== '' ? Number(base) * factor : null;
  const l = help ? <>{label}<HelpTip text={help} /></> : label;
  return <Field label={l} value={value != null ? formatCAD(value) : null} />;
}

function EditableField({ label, fieldKey, type = 'text', product, edit, mono, options, suggest, help, weight }) {
  const { isEditing, form, setField } = edit;
  // `weight` = the page's unit switch: pounds while editing (what is stored), kilos under "cm"
  const shownWeight = weight ? (isEditing ? 'lb' : weightUnitFor(weight)) : null;
  if (shownWeight) label = withUnit(label, shownWeight);
  // The controls' accessible name — the plain text, before HelpTip wraps it.
  const name = typeof label === 'string' ? label : undefined;
  const helpText = help ?? FIELD_HELP[fieldKey];
  if (helpText) label = <>{label}<HelpTip text={helpText} /></>;

  if (!isEditing) {
    let displayValue = product[fieldKey];
    if (shownWeight) return <Field label={label} value={toDisplayWeight(displayValue, shownWeight)} mono={mono} />;
    if (type === 'currency') return <Field label={label} value={formatCAD(displayValue)} />;
    if (type === 'date') return <Field label={label} value={formatDate(displayValue)} />;
    if (type === 'select' && options) {
      const opt = options.find((o) => o.value === displayValue);
      return <Field label={label} value={opt?.label ?? formatCategory(displayValue)} />;
    }
    if (type === 'boolean') {
      return (
        <div className="flex flex-col gap-1">
          <span className="text-label-md text-on-surface-variant">{label}</span>
          <span className={`text-body-md font-medium ${displayValue ? 'text-success' : 'text-on-surface-variant'}`}>{displayValue ? 'Yes' : 'No'}</span>
        </div>
      );
    }
    if (type === 'richtext') {
      if (!displayValue) return <Field label={label} value={null} />;
      return (
        <div className="flex flex-col gap-1">
          <span className="text-label-md text-on-surface-variant">{label}</span>
          <div className="text-body-md text-on-surface prose-content" dangerouslySetInnerHTML={{ __html: displayValue }} />
        </div>
      );
    }
    if (type === 'textarea') {
      if (!displayValue) return <Field label={label} value={null} />;
      return (
        <div className="flex flex-col gap-1">
          <span className="text-label-md text-on-surface-variant">{label}</span>
          <p className="text-body-md text-on-surface whitespace-pre-wrap">{displayValue}</p>
        </div>
      );
    }
    return <Field label={label} value={displayValue} mono={mono} />;
  }

  const value = form[fieldKey];
  const inputBase = 'w-full px-3 py-2 rounded-lg border border-outline-variant bg-surface text-body-md text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-colors';

  if (suggest) {
    return (
      <div className="flex flex-col gap-1">
        <span className="text-label-md text-on-surface-variant">{label}</span>
        <SuggestInput
          value={value ?? ''}
          onChange={(v) => setField(fieldKey, v)}
          suggestions={edit.suggestions?.[fieldKey] ?? []}
          inputBase={inputBase}
          ariaLabel={name}
        />
      </div>
    );
  }

  if (type === 'richtext') {
    return (
      <div className="flex flex-col gap-1">
        <span className="text-label-md text-on-surface-variant">{label}</span>
        <RichTextEditor value={value} onChange={(html) => setField(fieldKey, html)} placeholder={`Enter ${(typeof label === 'string' ? label.toLowerCase() : 'value')}…`} minRows={4} ariaLabel={name} />
      </div>
    );
  }
  if (type === 'textarea') {
    return (
      <div className="flex flex-col gap-1">
        <span className="text-label-md text-on-surface-variant">{label}</span>
        <textarea value={value} onChange={(e) => setField(fieldKey, e.target.value)} rows={3} aria-label={name} className={inputBase + ' resize-y'} placeholder={`Enter ${(typeof label === 'string' ? label.toLowerCase() : 'value')}…`} />
      </div>
    );
  }
  if (type === 'boolean') {
    return (
      <div className="flex items-center justify-between">
        <span className="text-body-md text-on-surface">{label}</span>
        <button type="button" role="switch" aria-checked={!!value} aria-label={name} onClick={() => setField(fieldKey, !value)}
          className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${value ? 'bg-primary' : 'bg-outline-variant'}`}>
          <span className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${value ? 'translate-x-6' : 'translate-x-1'}`} />
        </button>
      </div>
    );
  }
  if (type === 'select' && options) {
    return (
      <div className="flex flex-col gap-1">
        <span className="text-label-md text-on-surface-variant">{label}</span>
        <select value={value} onChange={(e) => setField(fieldKey, e.target.value)} aria-label={name} className={inputBase}>
          <option value="">—</option>
          {value && !options.some((o) => o.value === value) && <option value={value}>{value}</option>}
          {options.map((o) => (<option key={o.value} value={o.value}>{o.label}</option>))}
        </select>
      </div>
    );
  }
  if (type === 'date') {
    return (
      <div className="flex flex-col gap-1">
        <span className="text-label-md text-on-surface-variant">{label}</span>
        <input type="date" value={value ? value.slice(0, 10) : ''} onChange={(e) => setField(fieldKey, e.target.value || null)} aria-label={name} className={inputBase} />
      </div>
    );
  }
  if (type === 'number' || type === 'currency') {
    return (
      <div className="flex flex-col gap-1">
        <span className="text-label-md text-on-surface-variant">{label}</span>
        <input type="number" step={type === 'currency' ? '0.01' : 'any'} value={value} onChange={(e) => setField(fieldKey, e.target.value)} placeholder="0" aria-label={name} className={inputBase} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <span className="text-label-md text-on-surface-variant">{label}</span>
      <input type="text" value={value} onChange={(e) => setField(fieldKey, e.target.value)} aria-label={name}
        placeholder={`Enter ${(typeof label === 'string' ? label.toLowerCase() : 'value')}…`} className={`${inputBase} ${mono ? 'font-mono' : ''}`} />
    </div>
  );
}


// ===================== Read-only field =====================

// Small ⓘ next to a field label explaining what the field is about.
function HelpTip({ text }) {
  return (
    <span
      className="inline-flex align-text-bottom ml-1 text-on-surface-variant/60 hover:text-on-surface cursor-help"
      title={text}
      role="img"
      aria-label={text}
    >
      <Info className="w-3.5 h-3.5" />
    </span>
  );
}

// Dropdown fed by the values the catalog already uses, with an "Other…"
// escape hatch that switches to free text so new values stay possible.
function SuggestInput({ value, onChange, suggestions, inputBase, ariaLabel }) {
  const isKnown = !value || suggestions.includes(value);
  const [custom, setCustom] = useState(false);
  if (custom || (!isKnown && suggestions.length === 0)) {
    return (
      <div className="flex items-center gap-2">
        <input
          type="text"
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value)}
          autoFocus
          aria-label={ariaLabel}
          className={inputBase}
        />
        <button
          type="button"
          onClick={() => setCustom(false)}
          title="Back to the list"
          className="p-2 rounded-lg border border-outline-variant text-on-surface-variant hover:bg-surface-container-low flex-shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  }
  return (
    <select
      value={isKnown ? (value ?? '') : value}
      onChange={(e) => {
        if (e.target.value === '__other__') setCustom(true);
        else onChange(e.target.value);
      }}
      aria-label={ariaLabel}
      className={inputBase}
    >
      <option value="">—</option>
      {suggestions.map((s) => (<option key={s} value={s}>{s}</option>))}
      {!isKnown && <option value={value}>{value}</option>}
      <option value="__other__">Other…</option>
    </select>
  );
}

// Several SKUs of one product type as chips plus a dropdown of the catalog's
// SKUs, so a part number is picked, never typed. Saved as "A; B" text (the
// exporters split on any separator); a value nobody edits is left as it is.
const DOES_NOT_APPLY = 'Does Not Apply';
function SkuListInput({ value, onChange, options, inputBase, ariaLabel }) {
  const selectRef = useRef(null);
  const items = String(value ?? '').split(/[;,:]/).map((s) => s.trim()).filter(Boolean);
  const save = (next) => onChange([...new Set(next)].join('; '));
  const remove = (item) => {
    save(items.filter((i) => i !== item));
    selectRef.current?.focus(); // the chip's button is gone
  };
  return (
    <div className="flex flex-col gap-2">
      {items.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {items.map((item, i) => (
            <span key={`${item}-${i}`} className="inline-flex items-center gap-1 pl-3 pr-1 py-1 rounded-full bg-surface-container text-body-sm text-on-surface">
              {item}
              <button type="button" onClick={() => remove(item)} aria-label={`Remove ${item}`}
                className="p-0.5 rounded-full text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface">
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>
      )}
      <select
        ref={selectRef}
        value=""
        onChange={(e) => {
          const v = e.target.value;
          if (!v) return;
          save(v === DOES_NOT_APPLY ? [v] : [...items.filter((i) => i !== DOES_NOT_APPLY), v]);
        }}
        aria-label={ariaLabel ? `Add to ${ariaLabel}` : undefined}
        className={inputBase}
      >
        <option value="">Add…</option>
        {options.filter((o) => !items.includes(o)).map((o) => (<option key={o} value={o}>{o}</option>))}
        {!items.includes(DOES_NOT_APPLY) && <option value={DOES_NOT_APPLY}>{DOES_NOT_APPLY}</option>}
      </select>
    </div>
  );
}

function Field({ label, value, mono = false }) {
  const display = value && value !== '—' ? value : <span className="text-on-surface-variant">—</span>;
  return (
    <div className="flex flex-col gap-1">
      <span className="text-label-md text-on-surface-variant">{label}</span>
      <span className={`text-body-md text-on-surface ${mono ? 'font-mono' : ''}`}>{display}</span>
    </div>
  );
}

// ===================== Section =====================

// `action` renders a control in the header (e.g. the in/cm toggle) — it sits
// outside the collapse button so it can hold interactive elements of its own.
function Section({ title, children, defaultOpen = true, action }) {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const toggle = () => setIsOpen(!isOpen);
  return (
    <section className="rounded-xl border border-outline-variant bg-surface-container-lowest overflow-hidden">
      <div className="w-full flex items-center hover:bg-surface-container-low transition-colors">
        <button type="button" onClick={toggle} aria-expanded={isOpen}
          className="flex-1 min-w-0 px-6 py-4 text-left">
          <h2 className="text-title-lg text-on-surface">{title}</h2>
        </button>
        {action ? <div className="shrink-0 pl-3">{action}</div> : null}
        {/* Same toggle as the title button — kept out of the tab order and the
            accessibility tree so it isn't announced twice. */}
        <button type="button" onClick={toggle} tabIndex={-1} aria-hidden="true"
          className="shrink-0 px-6 py-4">
          <ChevronDown className={`w-5 h-5 text-on-surface-variant transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`} />
        </button>
      </div>
      <div className={`grid transition-all duration-200 ease-in-out ${isOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`} inert={!isOpen}>
        <div className="overflow-hidden">
          <div className="px-6 pb-6 pt-1 space-y-3">{children}</div>
        </div>
      </div>
    </section>
  );
}

function WixLinkBadge({ product }) {
  if (!product.wix_product_id) {
    return <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-surface-container text-body-sm text-on-surface-variant">Not linked to Wix</span>;
  }
  return (
    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-tertiary-container text-body-sm text-on-tertiary-container whitespace-nowrap"
      title={`Wix product id: ${product.wix_product_id}`}>
      <CheckCircle2 className="w-3.5 h-3.5 text-tertiary" />
      Wix · synced {product.wix_synced_at ? formatTimeAgo(product.wix_synced_at) : 'never'}
    </span>
  );
}

// A corner ribbon across the photo of an obsolete product (user, 2026-10-16:
// "como una franja encima de la foto", like a PAID stamp). Decorative: the
// header's Obsolete pill already says it to screen readers.
function ObsoleteRibbon() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute top-0 right-0 w-32 h-32 overflow-hidden">
      <span className="absolute top-7 -right-11 w-48 rotate-45 bg-inverse-surface text-on-inverse-surface text-center text-label-md font-bold uppercase tracking-[0.2em] py-1.5 shadow-md">
        Obsolete
      </span>
    </div>
  );
}

function ProductHeroImage({ primary, name, obsolete = false }) {
  if (primary) {
    return (
      <div className="relative w-full sm:w-60 max-w-[240px] aspect-square rounded-xl overflow-hidden bg-surface-container flex-shrink-0 mx-auto sm:mx-0 border border-outline-variant">
        <img src={getThumbnailUrl(primary.storage_path, 480)} onError={thumbFallback(primary.storage_path)} alt={primary.alt_text || name || ''} className="w-full h-full object-cover" />
        {obsolete && <ObsoleteRibbon />}
      </div>
    );
  }
  return (
    <div className="relative w-full sm:w-60 max-w-[240px] aspect-square rounded-xl overflow-hidden bg-surface-container-low border-2 border-dashed border-outline-variant flex items-center justify-center flex-shrink-0 mx-auto sm:mx-0">
      <div className="text-center text-on-surface-variant px-4">
        <Camera className="w-10 h-10 mx-auto mb-2 opacity-40" strokeWidth={1.5} />
        <span className="text-body-sm block">No image yet</span>
      </div>
      {obsolete && <ObsoleteRibbon />}
    </div>
  );
}

function LoadingSkeleton() {
  return (
    <div className="max-w-6xl mx-auto">
      <Skeleton className="h-6 w-32 mb-4" />
      <div className="flex gap-6 mb-6">
        <Skeleton className="w-60 h-60 rounded-xl" />
        <div className="flex-1"><Skeleton className="h-6 w-32 mb-3" /><Skeleton className="h-12 w-96 mb-2" /><Skeleton className="h-6 w-64" /></div>
      </div>
      <Skeleton className="h-10 w-full rounded-lg mb-6" />
      <div className="space-y-4"><Skeleton className="h-32 w-full rounded-xl" /><Skeleton className="h-32 w-full rounded-xl" /></div>
    </div>
  );
}

function NotFoundState({ sku }) {
  return (
    <div className="max-w-6xl mx-auto text-center py-24">
      <h1 className="text-display-lg text-on-surface mb-2">Product not found</h1>
      <p className="text-body-md text-on-surface-variant mb-6">The SKU "{sku}" doesn't exist in the catalog.</p>
      <Link to="/catalog" className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-primary text-on-primary text-label-md font-semibold">
        <ArrowLeft className="w-4 h-4" /> Back to Catalog
      </Link>
    </div>
  );
}

function ErrorState({ error }) {
  return (
    <div className="max-w-6xl mx-auto text-center py-24">
      <h1 className="text-display-lg text-on-surface mb-2">Failed to load product</h1>
      <p className="text-body-md text-error mb-6">{error.message}</p>
      <Link to="/catalog" className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-primary text-on-primary text-label-md font-semibold">
        <ArrowLeft className="w-4 h-4" /> Back to Catalog
      </Link>
    </div>
  );
}
