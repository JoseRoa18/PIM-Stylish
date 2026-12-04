/**
 * The retailers' product files (user, 2026-12-03: an Excel "que se le da a los
 * retailers small para que listen nuestros productos", kept in step with the
 * PIM by itself — "link fijo que se actualiza solo").
 *
 * One workbook per country, written by the edge function `retailer-files`
 * minutes after a product or its media change (and every night), and kept at an
 * address that never changes (RETAILER_LINK_BASE/<file>): a retailer downloads
 * the same link whenever it wants and always gets the PIM as it is.
 *
 * What a file holds (the user's choices of that day):
 *   - only MAP and MSRP, in the country's currency — never a cost, so the link
 *     can be handed to any retailer;
 *   - the PIM's own design: a sheet per kind of product in the PIM Excel's
 *     look, each product a row — what it is, its prices, specifications,
 *     measures, shipping box, warranty, texts, and links to its images,
 *     documents and videos.
 *
 * Who is in a country's file: a product that is Ready to Sell and has a MAP in
 * that country's currency (inRetailerFile). The obsolete mark is not read: it
 * changes no listing or file.
 *
 * Pure: the function reads the rows and hands them in. Change what a file
 * holds here; its look is the shared writer's (sectionedXlsx.js).
 */
import { hasCutOut, hasDeckMeasures } from './categories.js';
import { pickDocuments } from './wixDocuments.js';

export const RETAILER_BUCKET = 'retailer-files';
// The address handed to the retailers: the app's own domain, which sends
// /retailers/<file> to the bucket (vercel.json).
export const RETAILER_LINK_BASE = 'https://pim-stylish.vercel.app/retailers';

export const RETAILER_MARKETS = {
  ca: { key: 'ca', label: 'Canada', place: 'Canada', currency: 'CAD', file: 'Stylish_Product_Data_Canada.xlsx', map: 'map_cad', msrp: 'msrp_cad', warrantyUrl: 'warranty_url_ca', french: true, color: '9C2A00' },
  us: { key: 'us', label: 'USA', place: 'the USA', currency: 'USD', file: 'Stylish_Product_Data_USA.xlsx', map: 'map_usd', msrp: 'msrp_usd', warrantyUrl: 'warranty_url_us', french: false, color: '1E5631' },
};
export const retailerLink = (market) => `${RETAILER_LINK_BASE}/${RETAILER_MARKETS[market].file}`;

// What the function reads: only the columns a file shows.
export const RETAILER_PRODUCT_COLUMNS = 'sku,model_name,brand,category,series,product_type,material,finish,color,workflow_status,description,shipping_weight_lb,msrp_cad,map_cad,msrp_usd,map_usd,attributes';
export const RETAILER_MEDIA_COLUMNS = 'id,sku,media_type,storage_path,is_primary,display_order,document_type,language,image_role,created_at';

/** Ready to Sell, with a MAP in the country's currency. */
export function inRetailerFile(product, market) {
  const m = RETAILER_MARKETS[market];
  return product?.workflow_status === 'ready_to_sell' && Number(product?.[m.map]) > 0;
}

// ---------- Values ----------
// A cell says what the product has. "Does Not Apply" and the like are the
// PIM's own answers to a marketplace's question: here the cell stays empty.
const NOTHING = /^(does not apply|not applicable|n\/?a|null)$/i;
const text = (v) => {
  if (v == null) return '';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (Array.isArray(v)) return v.map(text).filter(Boolean).join(', ');
  const s = String(v).trim();
  return NOTHING.test(s) ? '' : s;
};
const num = (v) => {
  if (v == null || v === '') return '';
  const n = Number(v);
  return Number.isFinite(n) ? n : text(v);
};
// A measure: a 0 is not one (a 0 typed where a size does not apply).
const measure = (v) => {
  const n = num(v);
  return typeof n === 'number' && n <= 0 ? '' : n;
};
const a = (p) => p?.attributes ?? {};
const dim = (p, group, axis) => measure(a(p)[group]?.[axis]);

// Descriptions are stored as HTML; the plain column reads as text with its
// line breaks (the PIM export's own reading).
export const plainText = (html) => String(html ?? '')
  .replace(/<br\s*\/?>/gi, '\n')
  .replace(/<\/p>/gi, '\n')
  .replace(/<\/li>/gi, '\n')
  .replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ')
  .replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"')
  .replace(/&#39;|&apos;/g, "'")
  .replace(/\n{2,}/g, '\n')
  .trim();
const isHtml = (s) => /<\/?(p|ul|ol|li|br|strong|em|h\d|div|span)\b/i.test(String(s ?? ''));

const CATEGORY_LABELS = {
  kitchen_sink: 'Kitchen Sink',
  bar_prep_sink: 'Bar / Prep Sink',
  laundry_sink: 'Laundry Sink',
  outdoor_sink: 'Outdoor Sink',
  bathroom_sink: 'Bathroom Sink',
  kitchen_faucet: 'Kitchen Faucet',
  kitchen_faucet_combo: 'Kitchen Faucet Combo',
  cold_water_tap: 'Cold Water Tap',
  pot_filler: 'Pot Filler',
  bathroom_faucet: 'Bathroom Faucet',
  colander_drying_rack: 'Accessory',
  accessory: 'Accessory',
};

// ---------- Sheets: a kind of product each ----------
const KITCHEN_SINKS = ['kitchen_sink', 'bar_prep_sink', 'laundry_sink', 'outdoor_sink'];
const KITCHEN_FAUCETS = ['kitchen_faucet', 'kitchen_faucet_combo', 'cold_water_tap', 'pot_filler'];
const FAMILIES = [
  { key: 'kitchen_sinks', name: 'Kitchen Sinks', kind: 'sink', has: (p) => KITCHEN_SINKS.includes(p.category) },
  { key: 'bathroom_sinks', name: 'Bathroom Sinks', kind: 'sink', has: (p) => p.category === 'bathroom_sink' },
  { key: 'kitchen_faucets', name: 'Kitchen Faucets', kind: 'faucet', has: (p) => KITCHEN_FAUCETS.includes(p.category) },
  { key: 'bathroom_faucets', name: 'Bathroom Faucets', kind: 'faucet', has: (p) => p.category === 'bathroom_faucet' },
  // every other product: boards, colanders, racks, strainers, drains, plates, dispensers, grids…
  { key: 'accessories', name: 'Accessories', kind: 'accessory', has: () => true },
];
const familyOf = (p) => FAMILIES.find((f) => f.has(p));

// A column: its header, what it reads, and how it is shown. `keep` = stays
// even when no product of the sheet has it; any other column nobody fills is
// left out of that sheet.
const col = (header, get, extra = {}) => ({ header, get, ...extra });

const SPECS = {
  sink: [
    col('Installation Type', (p) => text(a(p).installation_type)),
    col('Mounting', (p) => text(a(p).mounting_type)),
    col('Number of Bowls', (p) => num(a(p).number_of_bowls)),
    col('Bowl Configuration', (p) => text(a(p).bowl_configuration)),
    col('Basin Split', (p) => text(a(p).basin_split)),
    col('Sink Shape', (p) => text(a(p).sink_shape)),
    col('Gauge', (p) => num(a(p).gauge)),
    col('Corner Radius (mm)', (p) => measure(a(p).sink_radius_mm)),
    col('Overflow', (p) => text(a(p).overflow)),
    col('Faucet Holes', (p) => num(a(p).number_of_installation_holes)),
    col('Compatible Faucet Type', (p) => text(a(p).compatible_faucet_type)),
    col('Drain Location', (p) => text(a(p).drain_hole_location)),
    col('Drain Diameter (in)', (p) => measure(a(p).drain_diameter_in)),
    col('Bottom Grid Included', (p) => text(a(p).includes_grids)),
    col('Included Accessories', (p) => text(a(p).accessories_included), { width: 40 }),
    col('Minimum Cabinet Size (in)', (p) => measure(a(p).min_external_cabinet_size_in)),
    col('Craftsmanship', (p) => text(a(p).craftsmanship)),
  ],
  faucet: [
    col('Mounting', (p) => text(a(p).mounting_type)),
    col('Spout Type', (p) => text(a(p).spout_type)),
    col('Number of Handles', (p) => num(a(p).number_of_handles)),
    col('Handle Style', (p) => text(a(p).handle_style)),
    col('Spray Type', (p) => text(a(p).spray_type)),
    col('Spray Functions', (p) => text(a(p).spray_head_functions), { width: 34 }),
    col('Swivel Spout', (p) => text(a(p).swivel_spout)),
    col('Spout Rotation (degrees)', (p) => measure(a(p).spout_rotation_degrees)),
    col('Max Flow Rate (GPM)', (p) => measure(a(p).max_flow_rate)),
    col('Cartridge Type', (p) => text(a(p).cartridge_type)),
    col('Connection Size', (p) => text(a(p).connection_size)),
    col('Installation Holes', (p) => num(a(p).number_of_installation_holes)),
    col('Installation Hole Diameter (in)', (p) => measure(a(p).install_hole_diameter_in)),
    col('Max Deck Thickness (in)', (p) => (hasDeckMeasures(p) ? measure(a(p).max_deck_thickness_in) : '')),
    col('Deck Plate Included', (p) => text(a(p).deck_plate_included)),
    col('Supply Lines Included', (p) => text(a(p).supply_line_included)),
    col('Lead Free', (p) => text(a(p).lead_free)),
  ],
  accessory: [
    col('Number of Pieces', (p) => measure(a(p).number_of_pieces)),
    col('Overall Shape', (p) => text(a(p).overall_shape)),
    col('Included Accessories', (p) => text(a(p).accessories_included), { width: 40 }),
  ],
};

const DIMENSIONS = {
  sink: [
    col('Overall Length (in)', (p) => dim(p, 'external_dimensions_in', 'length')),
    col('Overall Width (in)', (p) => dim(p, 'external_dimensions_in', 'width')),
    col('Overall Depth (in)', (p) => dim(p, 'external_dimensions_in', 'depth')),
    col('Bowl Length (in)', (p) => dim(p, 'internal_dimensions_in', 'length')),
    col('Bowl Width (in)', (p) => dim(p, 'internal_dimensions_in', 'width')),
    col('Bowl Depth (in)', (p) => dim(p, 'internal_dimensions_in', 'depth')),
    // a vessel sink stands on the counter: no cut-out
    col('Cut-Out Length (in)', (p) => (hasCutOut(p) ? dim(p, 'cut_out_dimensions_in', 'length') : '')),
    col('Cut-Out Width (in)', (p) => (hasCutOut(p) ? dim(p, 'cut_out_dimensions_in', 'width') : '')),
    col('Product Weight (lb)', (p) => measure(a(p).product_weight_lb)),
  ],
  faucet: [
    // a wall-mounted faucet has no height from the deck
    col('Faucet Height (in)', (p) => (hasDeckMeasures(p) ? measure(a(p).faucet_height_in) : '')),
    col('Spout Height (in)', (p) => (hasDeckMeasures(p) ? measure(a(p).spout_height_in) : '')),
    col('Spout Reach (in)', (p) => measure(a(p).spout_reach_in)),
    col('Product Weight (lb)', (p) => measure(a(p).product_weight_lb)),
  ],
  accessory: [
    col('Length (in)', (p) => dim(p, 'external_dimensions_in', 'length')),
    col('Width (in)', (p) => dim(p, 'external_dimensions_in', 'width')),
    col('Height (in)', (p) => {
      const height = dim(p, 'external_dimensions_in', 'height');
      return height === '' ? dim(p, 'external_dimensions_in', 'depth') : height;
    }),
    col('Diameter (in)', (p) => measure(a(p).diameter_in)),
    col('Product Weight (lb)', (p) => measure(a(p).product_weight_lb)),
  ],
};

// ---------- Media ----------
// One set of artwork per country plus every photo without language, the main
// image first — the stores' own rule (wix-push-media): Canada English + French,
// else English and French, else English + Spanish; the USA English, else
// English + Spanish, else English + French. Never the gray Sinks Direct photo.
const IMAGE_SETS = {
  ca: [['en_fr'], ['en', 'fr'], ['en_es']],
  us: [['en'], ['en_es'], ['en_fr']],
};
const MAX_IMAGES = 20;
const MAX_VIDEOS = 3;
const MAX_FEATURES = 12;
const isLink = (s) => /^https?:\/\//i.test(String(s ?? ''));
const inOrder = (x, y) => Number(Boolean(y.is_primary)) - Number(Boolean(x.is_primary))
  || (x.display_order ?? 0) - (y.display_order ?? 0)
  || String(x.created_at ?? '').localeCompare(String(y.created_at ?? ''))
  || String(x.id ?? '').localeCompare(String(y.id ?? ''));

export function retailerImages(media, market) {
  const images = (media ?? [])
    .filter((m) => m.media_type === 'image' && isLink(m.storage_path) && m.image_role !== 'sinksdirect_main')
    .sort(inOrder);
  const langs = IMAGE_SETS[market].find((set) => images.some((m) => m.language != null && set.includes(m.language)));
  return images
    .filter((m) => m.is_primary || m.language == null || Boolean(langs?.includes(m.language)))
    .slice(0, MAX_IMAGES)
    .map((m) => m.storage_path);
}

// The videos without language and the country's own; a video in the other
// languages only when the product has no other.
export function retailerVideos(media, market) {
  const videos = (media ?? []).filter((m) => m.media_type === 'video' && isLink(m.storage_path)).sort(inOrder);
  const own = market === 'ca' ? ['en_fr', 'en'] : ['en'];
  const first = videos.filter((m) => m.language == null || own.includes(m.language));
  const list = first.length ? first : videos.filter((m) => m.language !== 'fr');
  return [...new Set(list.map((m) => m.storage_path))].slice(0, MAX_VIDEOS);
}

function retailerDocuments(product, media, market) {
  const docs = (media ?? []).filter((m) => m.media_type === 'document' && isLink(m.storage_path));
  const picked = pickDocuments(product, docs, { us: market === 'us' });
  return {
    specSheet: picked.specSheet ?? '',
    installation: picked.installation ?? '',
    cutOut: picked.cutOut ?? '',
    dxf: picked.dxf ?? '',
    warranty: docs.find((m) => m.document_type === 'warranty_file')?.storage_path ?? '',
  };
}

const list = (v) => (Array.isArray(v) ? v.map((x) => String(x ?? '').trim()).filter(Boolean) : []);

// ---------- A sheet ----------
const COLORS = {
  product: '1F3864',
  specs: '00695C',
  dimensions: '0B5394',
  shipping: '6A1B9A',
  warranty: '2E4A1E',
  english: '0D47A1',
  french: '283593',
  images: '4E342E',
  documents: '37474F',
  videos: '5D4037',
};

function familySheet(family, products, mediaBySku, market) {
  const m = RETAILER_MARKETS[market];
  const sorted = [...products].sort((x, y) => String(x.sku).localeCompare(String(y.sku)));
  // each product's media, read once
  const media = new Map(sorted.map((p) => {
    const rows = mediaBySku.get(p.sku) ?? [];
    return [p.sku, {
      images: retailerImages(rows, market),
      videos: retailerVideos(rows, market),
      docs: retailerDocuments(p, rows, market),
    }];
  }));
  const of = (p) => media.get(p.sku);
  const most = (count) => Math.max(0, ...sorted.map(count));
  const features = Math.min(MAX_FEATURES, most((p) => list(a(p).bullet_points).length));
  const featuresFr = m.french ? Math.min(MAX_FEATURES, most((p) => list(a(p).bullet_points_fr).length)) : 0;
  const images = most((p) => of(p).images.length);
  const videos = most((p) => of(p).videos.length);
  const numbered = (count, header, get, extra) => Array.from({ length: count }, (_, i) => col(header(i + 1), (p) => get(p, i), extra));

  const sections = [
    { title: 'Product', color: COLORS.product, columns: [
      col('SKU', (p) => p.sku, { keep: true }),
      col('UPC', (p) => text(a(p).upc), { keep: true }),
      col('Brand', (p) => text(p.brand), { keep: true }),
      col('Model Name', (p) => text(p.model_name), { keep: true }),
      col('Product Title', (p) => text(a(p).general_title_en) || text(p.model_name), { keep: true, width: 56 }),
      col('Category', (p) => CATEGORY_LABELS[p.category] ?? text(p.category), { keep: true }),
      col('Product Type', (p) => text(p.product_type)),
      col('Series', (p) => text(p.series)),
      col('Color', (p) => text(p.color)),
      col('Finish', (p) => text(p.finish)),
      col('Finish Type', (p) => text(a(p).finish_type)),
      col('Material', (p) => text(p.material)),
    ] },
    { title: `Prices — ${m.label} (${m.currency})`, color: m.color, columns: [
      col(`MSRP (${m.currency})`, (p) => measure(p[m.msrp]), { keep: true, format: 'money' }),
      col(`MAP (${m.currency})`, (p) => measure(p[m.map]), { keep: true, format: 'money' }),
    ] },
    { title: 'Specifications', color: COLORS.specs, columns: SPECS[family.kind] },
    { title: 'Dimensions & Weight', color: COLORS.dimensions, columns: DIMENSIONS[family.kind] },
    { title: 'Shipping Box', color: COLORS.shipping, columns: [
      col('Box Length (in)', (p) => dim(p, 'shipping_dimensions_in', 'length')),
      col('Box Width (in)', (p) => dim(p, 'shipping_dimensions_in', 'width')),
      col('Box Height (in)', (p) => dim(p, 'shipping_dimensions_in', 'height')),
      col('Shipping Weight (lb)', (p) => measure(p.shipping_weight_lb)),
    ] },
    { title: 'Warranty & Compliance', color: COLORS.warranty, columns: [
      col('Warranty', (p) => text(a(p).warranty)),
      col('Warranty Length', (p) => text(a(p).warranty_length)),
      col('Warranty Page', (p) => (isLink(a(p)[m.warrantyUrl]) ? a(p)[m.warrantyUrl] : ''), { format: 'link', width: 34 }),
      col('Country of Origin', (p) => text(a(p).country_of_origin)),
      col('cUPC Certified', (p) => text(a(p).cupc_certified)),
    ] },
    { title: 'Content — English', color: COLORS.english, columns: [
      col('Description', (p) => plainText(p.description), { keep: true, width: 60 }),
      col('Description (HTML)', (p) => (isHtml(p.description) ? String(p.description).trim() : ''), { width: 40 }),
      ...numbered(features, (n) => `Feature ${n}`, (p, i) => list(a(p).bullet_points)[i] ?? '', { width: 44 }),
      col('Search Keywords', (p) => list(a(p).keywords_en).join(', '), { width: 44 }),
      col('Care Instructions', (p) => text(a(p).product_care), { width: 44 }),
    ] },
    ...(m.french ? [{ title: 'Content — French', color: COLORS.french, columns: [
      col('Product Title (FR)', (p) => text(a(p).general_title_fr), { width: 56 }),
      col('Description (FR)', (p) => plainText(a(p).description_fr), { width: 60 }),
      ...numbered(featuresFr, (n) => `Feature ${n} (FR)`, (p, i) => list(a(p).bullet_points_fr)[i] ?? '', { width: 44 }),
      col('Search Keywords (FR)', (p) => list(a(p).keywords_fr).join(', '), { width: 44 }),
    ] }] : []),
    { title: 'Images (links)', color: COLORS.images, columns: numbered(images, (n) => (n === 1 ? 'Main Image' : `Image ${n}`), (p, i) => of(p).images[i] ?? '', { format: 'link', width: 30 }) },
    { title: 'Documents (links)', color: COLORS.documents, columns: [
      col('Spec Sheet', (p) => of(p).docs.specSheet, { format: 'link', width: 30 }),
      col('Installation Guide', (p) => of(p).docs.installation, { format: 'link', width: 30 }),
      col('Cut-Out Template', (p) => of(p).docs.cutOut, { format: 'link', width: 30 }),
      col('DXF File', (p) => of(p).docs.dxf, { format: 'link', width: 30 }),
      col('Warranty Document', (p) => of(p).docs.warranty, { format: 'link', width: 30 }),
    ] },
    { title: 'Videos (links)', color: COLORS.videos, columns: numbered(videos, (n) => `Video ${n}`, (p, i) => of(p).videos[i] ?? '', { format: 'link', width: 30 }) },
  ];

  // each column's cells; a column nobody fills is left out, and so is a
  // section left without columns
  const filled = sections.map((s) => ({
    ...s,
    columns: s.columns
      .map((c) => ({ ...c, cells: sorted.map((p) => c.get(p) ?? '') }))
      .filter((c) => c.keep || c.cells.some((v) => v !== '')),
  })).filter((s) => s.columns.length);
  const columns = filled.flatMap((s) => s.columns);
  return {
    name: family.name,
    sections: filled.map((s) => ({ title: s.title, color: s.color, headers: s.columns.map((c) => c.header) })),
    rows: sorted.map((_, r) => columns.map((c) => c.cells[r])),
    formats: columns.map((c) => c.format ?? null),
    widths: columns.map((c) => c.width ?? null),
    count: sorted.length,
  };
}

const dayLabel = (date) => new Date(date).toLocaleDateString('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: 'long', day: 'numeric' });

/**
 * A country's workbook: { sheets, name, products, bySheet, leftOut }.
 * `sheets` is what the shared writer takes — "About this file" first, then a
 * sheet per kind of product that has any. `leftOut.noPrice` are the Ready to
 * Sell products without a MAP in the country's currency.
 * mediaBySku: Map(sku → product_media rows).
 */
export function retailerWorkbook({ products, mediaBySku = new Map(), market, generatedAt = new Date() }) {
  const m = RETAILER_MARKETS[market];
  if (!m) throw new Error(`Unknown market "${market}".`);
  const ready = (products ?? []).filter((p) => p?.workflow_status === 'ready_to_sell');
  const members = ready.filter((p) => inRetailerFile(p, market));
  const groups = new Map(FAMILIES.map((f) => [f.key, []]));
  for (const p of members) groups.get(familyOf(p).key).push(p);
  const pages = FAMILIES.filter((f) => groups.get(f.key).length).map((f) => familySheet(f, groups.get(f.key), mediaBySku, market));
  // "Stylish and Azuni": the company's own brand first
  const brands = [...new Set(members.map((p) => text(p.brand)).filter(Boolean))].sort((x, y) => Number(y === 'Stylish') - Number(x === 'Stylish') || x.localeCompare(y));
  const about = {
    name: 'About this file',
    title: `${brands.join(' and ') || 'Stylish'} product data for retailers — ${m.label}`,
    subtitle: `Prices in ${m.currency} · updated ${dayLabel(generatedAt)}`,
    widths: [26, 112],
    blocks: [
      {
        title: 'About this file',
        headers: ['', 'What to know'],
        formats: ['topic', 'wrap'],
        rows: [
          ['Latest version', `This file is kept up to date with our product data: it is replaced whenever a product changes. The latest one is always at ${retailerLink(market)}`],
          ['Products', `${members.length} products available for sale in ${m.place}, one row each, on a sheet per kind of product.`],
          ['Prices', `MSRP is the suggested retail price and MAP the minimum advertised price, both in ${m.currency}.`],
          ['Measures', 'Lengths are in inches and weights in pounds.'],
          ['Texts', m.french
            ? 'Title, description and features in English and in French. The description comes as plain text and as HTML.'
            : 'Title, description and features in English. The description comes as plain text and as HTML.'],
          ['Images', 'Each cell is a link to the image file, the main image first. They can be downloaded or used as they are.'],
          ['Documents and videos', 'Links to the spec sheet, the installation guide, the cut-out template, the DXF file, the warranty and the videos, where a product has them.'],
        ],
      },
      {
        title: 'Sheets',
        headers: ['Sheet', 'Products'],
        formats: ['text', 'count'],
        rows: pages.map((s) => [s.name, s.count]),
        total: ['Total', members.length],
      },
    ],
  };
  return {
    name: m.file,
    sheets: pages.length ? [about, ...pages] : [],
    products: members.length,
    bySheet: pages.map((s) => ({ name: s.name, products: s.count, columns: s.formats.length })),
    leftOut: { noPrice: ready.filter((p) => !inRetailerFile(p, market)).map((p) => p.sku).sort() },
  };
}
