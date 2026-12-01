// What the PIM writes into Beyond's product file (Bed Bath & Beyond /
// Overstock) for one product. The rules were taken from the user's export of
// 2026-12-01 — every listing as it stands on Beyond — so a value goes the
// way the listings already have it: the title opens with the brand, a granite
// sink is Granite + Quartz, an option of a product is named by its finish.
// Where the listings disagree among themselves (which side is Height, which
// side of the box is Width) the newest ones decide: 28 of the 29 newest sinks
// give Height as the vertical side, 36 of the 40 newest boxes Width as ours.
//
// Three kinds of answer:
//   fields / attrs        what the PIM knows about the product. They go on a
//                         new listing and replace what an existing one holds.
//   fresh / freshAttrs    the account's own answers (Hide, Ship Mode, lead
//                         time…), the ids and the prices. Only a NEW listing
//                         takes them: on an existing one Beyond's own stay.
//   images, videos, pdfs  the PIM's files, in the USA's choice of language.
//
// An attribute gives CANDIDATES, best first: the file's own list of that
// sheet decides which ones are written (beyondFile.js `onList`), so the same
// rule serves the Kitchen Sinks list and the Dish Racks one. Nothing here is
// written when the PIM has no value: Beyond's stays.

import { isFaucetCategory, isKitchenFaucetCategory, isWallMounted } from '@/features/products/lib/categories';
import { findCountry } from '@/features/products/lib/countries';
import { faucetIncluded } from '@/features/products/lib/includedFaucet';
import { isYes } from '../exports/templateFiller';
import { amazonTitle } from './amazonTitles';

/** The phone Beyond shows for the warranty (the listings' own, in its xxx-xxx-xxxx form). */
export const BEYOND_WARRANTY_PHONE = '855-789-5352';
/** A listing takes at most this many pictures / videos / PDFs. */
export const BEYOND_IMAGES = 20;
export const BEYOND_VIDEOS = 10;
export const BEYOND_PDFS = 10;

const num = (v) => { const n = Number(v); return v != null && v !== '' && Number.isFinite(n) && n > 0 ? n : null; };
const lower = (v) => String(v ?? '').toLowerCase();
const text = (product) => lower(`${product.product_type ?? ''} ${product.model_name ?? ''} ${product.attributes?.general_title_en ?? ''}`);
const stripHtml = (html) => String(html ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const fmt = (n) => String(Math.round(n * 100) / 100);

// ── What kind of product it is, for Beyond ────────────────────────────────────

/**
 * The key a product is filed under when its Beyond category is looked up:
 * its PIM category, and for an accessory what it is.
 */
export function beyondKind(product) {
  if (product.category !== 'accessory') return product.category ?? '';
  const t = text(product);
  if (/soap|lotion/.test(t)) return 'soap_dispenser';
  if (/faucet plate|deck plate/.test(t)) return 'deck_plate';
  if (/cutting board|serving board|accessories kit/.test(t)) return 'cutting_board';
  if (/colander/.test(t)) return 'colander';
  if (/drying rack|dish rack|drying mat|dish organizer|sink basket|roll-up/.test(t)) return 'dish_rack';
  if (/strainer|drain|overflow/.test(t)) return 'drain';
  if (/hose/.test(t)) return 'hose';
  if (/grid/.test(t)) return 'grid';
  return `accessory:${lower(product.model_name)}`;
}

/** Where a kind goes when no product of that kind is in the file yet. */
export const BEYOND_SHEET_FOR = {
  kitchen_sink: ['Kitchen Sinks'],
  outdoor_sink: ['Kitchen Sinks'],
  bar_prep_sink: ['Bar Sinks', 'Kitchen Sinks'],
  laundry_sink: ['Utility Sinks', 'Kitchen Sinks'],
  bathroom_sink: ['Bathroom Sinks'],
  kitchen_faucet: ['Kitchen Faucets'],
  kitchen_faucet_combo: ['Kitchen Faucets'],
  cold_water_tap: ['Kitchen Faucets'],
  pot_filler: ['Kitchen Faucets'],
  bathroom_faucet: ['Bathroom Faucets'],
  soap_dispenser: ['Soap Dispensers'],
  cutting_board: ['Cutting Boards'],
  colander: ['Bowls & Colanders'],
  dish_rack: ['Dish Racks'],
  drain: ['Drains & Strainers'],
  hose: ['Other Plumbing'],
  grid: ['Sink Accessories'],
};

/** How many units a SKU ships: a "-2" SKU or "Set of 2" in its title. */
export function setSize(product) {
  const t = lower(product.attributes?.general_title_en ?? product.general_title ?? '');
  const m = t.match(/set of (\d+)|(\d+)[- ]pack/) ?? String(product.sku ?? '').match(/-(\d)$/) ?? String(product.sku ?? '').match(/^[A-Z]+-\d+[A-Z](\d)$/);
  const n = m ? Number(m[1] ?? m[2]) : 1;
  return n >= 2 && n <= 12 ? n : 1;
}

const isWorkstation = (product) => /workstation|work station/.test(text(product));

// ── Media ─────────────────────────────────────────────────────────────────────

// One set of artwork for the USA (English, else English-Spanish, else
// English-French) plus what has no language; the same order as the pushes.
const USA_SETS = ['en', 'en_es', 'en_fr'];
const ext = (m) => (String(m.file_name || m.storage_path || '').split('?')[0].match(/\.(\w+)$/) ?? [])[1]?.toLowerCase() ?? '';
const ordered = (list) => [...list].sort((a, b) => (b.is_primary ? 1 : 0) - (a.is_primary ? 1 : 0) || (a.display_order ?? 999) - (b.display_order ?? 999));

function usaSet(list) {
  const set = USA_SETS.find((lang) => list.some((m) => m.language === lang));
  return ordered(list.filter((m) => !m.language || m.language === set));
}

/**
 * The pictures Beyond takes: JPG only (its own note on the listings: "image/png
 * is not supported"), never the gray Sinks Direct one.
 * @returns {{ urls: string[], notJpg: number }}
 */
export function beyondImages(media) {
  const all = (media ?? []).filter((m) => m.media_type === 'image' && m.storage_path && m.image_role !== 'sinksdirect_main');
  const set = usaSet(all);
  const jpg = set.filter((m) => /^jpe?g$/.test(ext(m)));
  return { urls: jpg.slice(0, BEYOND_IMAGES).map((m) => m.storage_path), notJpg: set.length - jpg.length };
}

export function beyondVideos(media) {
  const all = (media ?? []).filter((m) => m.media_type === 'video' && m.storage_path && ext(m) === 'mp4');
  return usaSet(all).slice(0, BEYOND_VIDEOS).map((m) => m.storage_path);
}

// One PDF per kind, in Beyond's own order on the listings. The spare parts
// diagram goes to our own websites only.
const PDF_KINDS = [
  { type: 'Installation/Assembly Instructions', keys: (product) => {
    const mount = lower([].concat(product.attributes?.installation_type ?? []).join(' '));
    const own = /dual/.test(mount) ? ['installation_dual_mount', 'installation_undermount', 'installation_drop_in']
      : /under/.test(mount) ? ['installation_undermount']
        : /top|drop/.test(mount) ? ['installation_drop_in', 'installation_top_mount'] : [];
    return [...own, 'installation_manual', 'installation_undermount', 'installation_dual_mount', 'installation_drop_in', 'installation_top_mount'];
  } },
  { type: 'Technical Specifications', keys: () => ['spec_sheet'] },
  { type: 'Warranty Information', keys: () => ['warranty_file'] },
  { type: 'Size Guides', keys: () => ['cut_out_template'] },
];
const DOC_LANGS = ['en', 'en_es', 'en_fr', null];

export function beyondPdfs(product, media) {
  const pdfs = (media ?? []).filter((m) => m.media_type === 'document' && m.storage_path && (m.mime_type === 'application/pdf' || ext(m) === 'pdf') && m.language !== 'fr');
  const out = [];
  for (const kind of PDF_KINDS) {
    let pick = null;
    for (const key of kind.keys(product)) {
      const ofKind = pdfs.filter((m) => m.document_type === key);
      for (const lang of DOC_LANGS) { pick = ofKind.find((m) => (m.language ?? null) === lang); if (pick) break; }
      if (pick) break;
    }
    if (pick) out.push({ url: pick.storage_path, type: kind.type });
  }
  return out.slice(0, BEYOND_PDFS);
}

// ── Pieces of the rules ───────────────────────────────────────────────────────

/**
 * How long a Product Name may be before Beyond calls it "too long for users
 * to quickly identify your product" (its note on the first upload, 2026-12-01,
 * for names of 103 and 109 characters). Beyond gives no number: the 47 newest
 * listings are 83 characters at most, a dozen of them exactly 79.
 */
export const BEYOND_NAME_ADVISED = 80;

const escapeRe = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const brandFirst = (brand, title) => (brand ? `${brand.toUpperCase()} ${title.replace(new RegExp(`^${escapeRe(brand)}\\b\\s*`, 'i'), '')}`.trim() : title);

/**
 * The Product Name: the brand in capitals + the General Title (on a product
 * with several options, without the finish of one). When that is longer than
 * Beyond advises, the PIM's SHORT name takes its place — the one its Amazon
 * rules build from the product's own data (brand, model, size, material,
 * mounting, what it is): "AZUNI Laval 32 inch Stainless Steel Dual Mount
 * Workstation Kitchen Sink".
 */
export function beyondTitle(product, { grouped = false } = {}) {
  const title = String(product.attributes?.general_title_en ?? '').replace(/\s+/g, ' ').trim();
  if (!title) return '';
  const brand = String(product.brand ?? '').trim();
  // A product with several options is not named after the finish of one.
  const finish = grouped ? String(product.finish ?? '').trim() : '';
  const neutral = (text) => {
    if (!finish) return text;
    const without = text.replace(new RegExp(`(,\\s*|(^|\\s))${escapeRe(finish)}(?=\\s|$|,)`, 'i'), '$2').replace(/\s+/g, ' ').replace(/\s+,/g, ',').replace(/,\s*$/, '').trim();
    return without.length > 10 ? without : text;
  };
  const full = brandFirst(brand, neutral(title));
  if (full.length <= BEYOND_NAME_ADVISED) return full;
  let short;
  try { short = brandFirst(brand, neutral(String(amazonTitle(product, { colorVariant: false })?.name ?? '').trim())); } catch { short = ''; }
  return short.length <= BEYOND_NAME_ADVISED && short.length > brand.length + 10 ? short : full;
}

function warrantyLength(a) {
  const len = lower(a.warranty_length);
  if (!len) return '';
  const limited = /limited/.test(lower(a.warranty));
  if (/lifetime/.test(len)) return limited ? 'Limited Lifetime' : 'Lifetime Manufacturer';
  const m = len.match(/(\d+)\s*(year|month|day)/);
  if (!m) return '';
  return `${m[1]} ${m[2]} ${limited ? 'Limited ' : ''}Manufacturer`;
}

const COLOR_WORDS = [
  [/graphite|black/, 'Black'], [/gunmetal|gr[ae]y/, 'Grey'], [/stainless|silver|chrome|nickel/, 'Silver'],
  [/gold/, 'Gold'], [/white/, 'White'], [/brown|bamboo|honey|wood/, 'Brown'], [/red/, 'Red'], [/beige/, 'Beige'],
  [/cream/, 'Cream'], [/blue/, 'Blue'], [/green/, 'Green'], [/yellow/, 'Yellow'], [/clear/, 'Clear'], [/mixed|multi/, 'Multi'],
];
function colors(product) {
  const out = [];
  for (const part of lower(product.color).split(/\s+and\s+|[,/&]/)) {
    const hit = COLOR_WORDS.find(([re]) => re.test(part));
    if (hit && !out.includes(hit[1])) out.push(hit[1]);
  }
  return out;
}

const METALS = [
  [/stainless/, ['Stainless Steel Finish']], [/gold/, ['Gold Finish', 'Goldtone Finish']], [/nickel/, ['Nickel Finish']],
  [/chrome/, ['Chrome Finish']], [/bronze/, ['Bronze Finish']], [/brass/, ['Brass Finish']], [/copper/, ['Copper Finish']],
];
const FINISH_TYPES = { brushed: 'Brushed', matte: 'Matte', glossy: 'Glossy', polished: 'Polished', satin: 'Satin' };
function finishes(product, list) {
  const f = lower(product.finish);
  const type = FINISH_TYPES[lower(product.attributes?.finish_type)] ?? Object.entries(FINISH_TYPES).find(([k]) => f.includes(k))?.[1];
  const metal = METALS.find(([re]) => re.test(f))?.[1] ?? [];
  const own = [...metal, ...(type ? [type] : [])];
  // "Black Finish" / "Grey Finish": the wording of the lists that go by color
  // instead of by kind of finish (Dish Racks has no "Matte"), and only where
  // the list has neither the product's metal nor its kind of finish.
  const has = new Set((list ?? []).map(lower));
  if (has.has('matte') || own.some((x) => has.has(lower(x)))) return own;
  return [...own, ...colors(product).map((c) => `${c} Finish`)];
}

function materials(product, list) {
  const m = lower(product.material);
  if (!m) return [];
  if (/granite/.test(m)) return ['Granite', 'Quartz'];
  if (/wood fiber/.test(m)) return ['Wood', 'Composite'];
  if (/solid brass/.test(m)) return [(list ?? []).includes('Solid Brass') ? 'Solid Brass' : 'Brass'];
  const exact = (list ?? []).filter((x) => lower(x) === m);
  if (exact.length) return exact;
  // "Stainless Steel with Soft Silicone Coating": the list's own words found in it, the longest first.
  return (list ?? []).filter((x) => x.length > 3 && new RegExp(`(^|\\W)${lower(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\W|$)`).test(m)).sort((x, y) => y.length - x.length);
}

const HOLES = { 1: 'Single hole', 2: 'Two holes', 3: 'Three holes', 4: 'Four holes', 5: 'Five holes', 6: 'Six holes' };

function sinkAttrs(product, a, out) {
  const outer = a.external_dimensions_in ?? {};
  const inner = a.internal_dimensions_in ?? {};
  const depth = num(inner.depth) ?? num(outer.depth);
  const length = num(outer.length);
  const mount = lower(`${[].concat(a.installation_type ?? []).join(' ')} ${a.mounting_type ?? ''} ${product.product_type ?? ''}`);

  if (depth) {
    out['Basin Depth'] = [depth < 5 ? 'Less than 5 Inch' : depth <= 11 ? '5 - 11 Inch' : depth <= 17 ? '12 - 17 Inch' : depth <= 24 ? '18 - 24 Inch' : 'More than 24 Inch'];
    out['Bowl Depth'] = [depth <= 7 ? 'Up to 7 inches' : depth <= 8 ? '7.1 to 8 inches' : depth <= 9 ? '8.1 to 9 inches' : '9 inches or More'];
  }
  const bowls = Number(a.number_of_bowls);
  if (bowls >= 1 && bowls <= 3) out['Number of Basin'] = [['Single Basin', 'Double Basin', 'Triple Basin'][bowls - 1]];
  const shape = lower(a.sink_shape);
  if (shape) out.Shape = /rect/.test(shape) ? ['Rectangle'] : /square/.test(shape) ? ['Square'] : /round|circ/.test(shape) ? ['Round', 'Circular'] : /oval/.test(shape) ? ['Oval'] : [];
  const drain = lower(a.drain_hole_location);
  if (drain) out['Sink Drain location'] = /rear/.test(drain) ? ['Top Center'] : /left/.test(drain) ? ['Left Center'] : /side|offset|right/.test(drain) ? ['Right Center'] : /cent/.test(drain) ? ['Center'] : [];
  const gauge = String(a.gauge ?? '').match(/\d+/)?.[0];
  if (gauge) out['Sink Gauge'] = [gauge];
  else if (/granite|porcelain|composite/.test(lower(product.material))) out['Sink Gauge'] = ['N/A'];

  const style = [];
  if (isWorkstation(product)) style.push('Work Station');
  if (product.category === 'laundry_sink') style.push('Utility');
  if (/farmhouse|apron/.test(mount)) style.push('Farmhouse and Apron', 'Farmhouse', 'Apron Front');
  if (/vessel/.test(mount)) style.push('Vessel');
  if (/dual/.test(mount)) style.push('Dual');
  else if (/under/.test(mount)) style.push('Undermount');
  else if (/top|drop/.test(mount)) style.push('Drop-in');
  if (style.length) out['Sink Style'] = style;

  if (length) {
    out['Sink Width'] = [
      length < 20 ? 'Less than 20 Inch' : length <= 31 ? '20 - 31 Inch' : length <= 33 ? '31 - 33 Inch' : 'Over 33 Inch',
      length < 10 ? 'Under 10 Inch' : length < 16 ? '10 - 15 Inch' : length <= 25 ? '16 - 25 Inch' : 'Over 25 Inch',
    ];
    out.Width = [length < 10 ? 'Under 10"' : length <= 15 ? '10 - 15"' : 'Over 15"'];
    const w = num(outer.width); const d = num(outer.depth);
    if (w && d) out['Exact Size'] = [`${fmt(length)}" x ${fmt(w)}" x ${fmt(d)}"`];
  }
  const holes = Number(a.number_of_faucet_holes);
  out['Number of Faucet Installation Hole'] = [Number.isFinite(holes) && HOLES[holes] ? HOLES[holes] : 'N/A'];

}

// "Product Features" is Beyond's own pick of two: the PIM has no such field,
// so it only proposes them for a NEW listing, from what it does know.
function features(product, a, isSink, isFaucet) {
  const t = lower(`${text(product)} ${a.spray_type ?? ''}`);
  const tags = [].concat(a.durability_tags ?? []).map(lower);
  if (isSink) return [
    ...(faucetIncluded(product) ? ['Faucet Included'] : []),
    ...(tags.some((x) => x.includes('scratch')) ? ['Scratch Resistant'] : []),
    ...(tags.some((x) => x.includes('rust')) ? ['Rust Resistant'] : []),
    ...(/sound/i.test(product.description ?? '') ? ['Sound Dampening'] : []),
  ];
  if (isFaucet) return [
    ...(/soap dispenser/.test(t) ? ['Soap Dispenser Included'] : []),
    ...(a.deck_plate_included === true ? ['Deck Plate Included'] : []),
    ...(isYes(a.lead_free) ? ['Lead-Free'] : []),
    ...(a.handles_included === true ? ['Handles Included'] : []),
  ];
  return beyondKind(product) === 'soap_dispenser' ? ['Soap Dispenser'] : [];
}

function faucetAttrs(product, a, out) {
  const t = lower(`${text(product)} ${a.mounting_type ?? ''} ${a.spout_type ?? ''} ${a.spray_type ?? ''}`);
  const wall = isWallMounted(product);
  const soap = /soap dispenser/.test(t);
  const touchless = /touchless|sensor/.test(t) || /touch/.test(lower(a.sensor_activation));
  const oneHole = Number(a.number_of_installation_holes) === 1 || /one hole|single.?hole/.test(t);

  out.Configuration = [...(wall ? ['Wall Mount'] : []), ...(/widespread/.test(t) ? ['Widespread'] : []), ...(/centerset/.test(t) ? ['Centerset'] : []), ...(oneHole && !wall ? ['Single Hole'] : []), 'N/A'];
  out['Faucet Mount Style'] = [wall ? 'Wall Mount' : 'Deck Mount'];
  out['Faucet Set'] = [...(soap ? ['Sink & Soap Dispenser'] : []), 'Sink Faucet', 'N/A'];

  const style = [];
  if (product.category === 'pot_filler' || /pot filler/.test(t)) style.push('Pot Filler');
  if (isKitchenFaucetCategory(product.category) || product.category === 'pot_filler') {
    if (/pull.?down/.test(t)) style.push('Pulldown');
    else if (/pull.?out/.test(t)) style.push('Pull Out');
  } else {
    if (/vessel/.test(t)) style.push('Vessel');
    if (/waterfall/.test(t)) style.push('Waterfall');
    if (/pull.?down|pull.?out/.test(t)) style.push('Hand Sprayer');
  }
  if (touchless) style.push('Touch-Touchless');
  out['Faucet Style'] = style.length ? style : ['N/A'];

  const gpm = num(a.max_flow_rate);
  if (gpm) out['Flow Rate'] = [gpm <= 1 ? 'Up to 1 GPM' : gpm <= 2 ? '1-2 GPM' : gpm <= 3 ? '2-3 GPM' : 'Over 3 GPM'];
  const handle = lower(a.handle_style);
  if (handle) out['Handle Style'] = /lever/.test(handle) ? ['Lever'] : /knob/.test(handle) ? ['Knob'] : /cross/.test(handle) ? ['Cross'] : [];
  const handles = a.number_of_handles == null || a.number_of_handles === '' ? NaN : Number(a.number_of_handles);
  if (Number.isFinite(handles)) out['Number of Faucet Handle'] = [handles === 0 ? 'No Handle' : handles === 1 ? 'Single Handle' : handles === 2 ? 'Double Handle' : handles === 3 ? 'Triple Handle' : 'More than 3 Handles'];
  const holes = Number(a.number_of_installation_holes);
  if (HOLES[holes]) out['Number of Faucet Installation Hole'] = [HOLES[holes]];

  const height = num(a.faucet_height_in);
  if (height) out.Height = [height < 5 ? 'Less than 5 Inches' : height <= 6 ? '5-6 Inches' : height <= 7 ? '6-7 Inches' : height <= 8 ? '7-8 Inches' : height <= 10 ? '9-10 Inches' : 'Over 11 Inches'];
  const spout = num(a.spout_height_in);
  if (spout) out['Spout Height'] = [spout > 15 ? 'Over 15 Inches' : spout < 3 ? '0 to 3 Inches' : `${Math.floor(spout)} to ${Math.floor(spout) + 1} Inches`];
  const reach = num(a.spout_reach_in);
  if (reach && reach >= 0.75 && reach <= 10.25) {
    const half = Math.max(1, Math.round(reach * 2) / 2);
    out['Spout Reach'] = [half === 1 ? '1 Inch' : `${half} Inches`];
  }
}

function accessoryAttrs(product, a, out) {
  const t = text(product);
  const kind = beyondKind(product);
  out.Type = kind === 'cutting_board' ? ['Cutting Board']
    : kind === 'dish_rack' ? [/mat\b/.test(t) ? 'Counter Drying Rack' : 'Over-Sink Drying Rack']
      : kind === 'drain' ? [/strainer/.test(t) ? 'Strainers' : 'Drains'] : [];
  if (kind === 'colander') out['Bowl Type'] = ['Colanders'];
  if (kind === 'cutting_board' && /bamboo|wood/.test(lower(product.material))) out['Care Instruction'] = ['Hand Wash'];
  if (kind === 'soap_dispenser') {
    const ml = num(a.capacity_ml) ?? num((String(a.general_title_en ?? '').match(/(\d+)\s*ml/i) ?? [])[1]);
    if (ml) { const oz = ml / 29.5735; out.Capacity = [oz < 5 ? 'Up to 5 Ounces' : oz >= 12 ? '12 Ounces and Over' : `${Math.round(oz)} Ounces`]; }
  }
}

// ── The rules ─────────────────────────────────────────────────────────────────

/**
 * @param {object} product  the PIM product, whole
 * @param {object[]} media  its product_media rows
 * @param {{ sheet: object, grouped?: boolean }} ctx  the sheet it is written on; `grouped`: its Beyond product has several options
 */
export function beyondValues(product, media, { sheet, grouped = false }) {
  const a = product.attributes ?? {};
  const isSink = /sink/.test(product.category ?? '');
  const isFaucet = isFaucetCategory(product.category);
  const azuni = /azuni/i.test(product.brand ?? '');
  const listOf = (header) => sheet.byHeader.get(header)?.list ?? null;
  const notes = [];

  const fields = {};
  const title = beyondTitle(product, { grouped });
  if (title) fields['Product Name'] = title;
  const html = String(product.description ?? '').trim();
  if (html) fields.Description = html.length > (sheet.byHeader.get('Description')?.maxLength ?? 4000) ? stripHtml(html) : html;
  if (product.brand) { fields.Brand = product.brand; fields['Warranty Company'] = product.brand; }
  fields['Warranty Provider'] = 'Manufacturer';
  fields['Warranty Phone'] = BEYOND_WARRANTY_PHONE;
  const warranty = warrantyLength(a);
  if (warranty) fields['Warranty Length'] = warranty;
  const code = findCountry(a.country_of_origin)?.code;
  const country = code ? (listOf('Country of Origin') ?? []).find((x) => x.startsWith(`${code} - `)) : null;
  if (country) fields['Country of Origin'] = country;
  else if (a.country_of_origin) notes.push(`Country of Origin: "${a.country_of_origin}" is not on Beyond's list`);
  fields['Model/Style#'] = product.sku;
  fields['Manufacturer Part #'] = product.sku;
  fields['Manufacturer Name'] = azuni ? 'Azuni' : 'Stylish USA Inc.';

  // Beyond's Width is our length (side to side), its Depth our width (front
  // to back) and its Height the vertical side — a sink's depth.
  const outer = a.external_dimensions_in ?? {};
  const dims = isFaucet
    ? { height: num(a.faucet_height_in), depth: num(a.spout_reach_in) }
    : { width: num(outer.length), depth: num(outer.width), height: num(outer.depth) ?? num(outer.height) };
  if (dims.width) fields['Assembled Width'] = dims.width;
  if (dims.height) fields['Assembled Height'] = dims.height;
  if (dims.depth) fields['Assembled Depth'] = dims.depth;
  if (dims.width && sheet.byHeader.get('Assembled Length')?.required) fields['Assembled Length'] = dims.width;
  if (dims.width || dims.height || dims.depth) fields['Assembled Dimensions Unit of Measure'] = 'Inches';
  const weight = num(a.product_weight_lb);
  if (weight) { fields['Product Weight'] = weight; fields['Product Weight Unit of Measure'] = 'Pounds'; }
  const box = a.shipping_dimensions_in ?? {};
  if (num(box.length) && num(box.width) && num(box.height)) {
    fields['Shipping Box 1 Width'] = num(box.width);
    fields['Shipping Box 1 Length'] = num(box.length);
    fields['Shipping Box 1 Height'] = num(box.height);
    fields['Shipping Box 1 Dimensions Unit of Measure'] = 'Inches';
  }
  const boxWeight = num(product.shipping_weight_lb);
  if (boxWeight) { fields['Shipping Box 1 Weight'] = boxWeight; fields['Shipping Box 1 Weight Unit of Measure'] = 'Pounds'; }

  const attrs = {};
  const color = colors(product);
  if (color.length) attrs.Color = color;
  else if (product.color && !/not applicable/i.test(product.color)) notes.push(`Color: "${product.color}" has no color of Beyond's list`);
  const finish = finishes(product, listOf('Attribute: Finish Value 1'));
  if (finish.length) attrs.Finish = finish;
  const material = materials(product, listOf('Attribute: Material Value 1'));
  if (material.length) attrs.Material = material;
  else if (product.material) notes.push(`Material: "${product.material}" is not on Beyond's list`);
  if (lower(a.craftsmanship) === 'handmade') attrs.Customization = ['Handmade'];
  if (isSink) sinkAttrs(product, a, attrs);
  else if (isFaucet) faucetAttrs(product, a, attrs);
  else accessoryAttrs(product, a, attrs);

  // Only a new listing: who it is, the account's answers, the prices.
  const fresh = {
    'Supplier SKU': product.sku,
    Hide: 'No',
    Quality: 'New',
    'Show Prop 65 Disclaimer': 'No',
    'Assembly Required?': 'No',
    'Fulfillment Time': '1 Business Day',
    'Ship Mode - Carrier': 'Small Parcel - UPS',
    Expeditable: 'No',
    Replenishable: 'Yes',
    'Reorderable Lead Time (days)': 2,
  };
  if (a.upc) fresh.UPC = String(a.upc).trim();
  const prices = {};
  if (num(product.cost_usd_lowes_sod_bbb)) prices['Supplier Cost'] = num(product.cost_usd_lowes_sod_bbb);
  if (num(product.map_usd)) { prices['Minimum Advertised Price'] = num(product.map_usd); prices['Hard or Soft MAP'] = 'Hard'; }
  if (num(product.msrp_usd)) prices.MSRP = num(product.msrp_usd);
  const freshAttrs = { Assembly: ['Assembled'], Commercial: ['Yes'] };
  if (isFaucet) freshAttrs.Style = ['Modern & Contemporary'];
  // Beyond asks for it on most sheets: its own "N/A" when the PIM knows of none.
  freshAttrs['Product Features'] = [...features(product, a, isSink, isFaucet), 'N/A'];

  const images = beyondImages(media);
  if (images.notJpg) notes.push(`${images.notJpg} image${images.notJpg === 1 ? ' is' : 's are'} not JPG and Beyond takes JPG only`);

  return {
    fields, attrs, fresh, prices, freshAttrs, notes,
    images: images.urls,
    videos: beyondVideos(media),
    pdfs: beyondPdfs(product, media),
    // What an option of a product is called: its finish.
    label: String(product.finish ?? '').trim(),
  };
}
