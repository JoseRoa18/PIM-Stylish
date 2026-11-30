// Derive a Wix product's "Additional info sections" from PIM data.
//
// Wix listings carry three PIM-derivable sections (observed structure on the
// live site — keep the exact HTML shapes so a rebuild of an already-correct
// listing is a no-op diff):
//
//   DIMENSIONS            <ul><li>Faucet Height:&nbsp;14 1/8"</li>…</ul>
//   FEATURES              <p><strong>TITLE:</strong></p><p>body</p><p>&nbsp;</p>…
//   DOCUMENTS TO DOWNLOAD <ul><li><a href="…">INSTALLATION GUIDE</a></li>…</ul>
//
// Rules (per the publish flow):
//   - DIMENSIONS and FEATURES are rebuilt wholesale from PIM measurements /
//     bullet_points (and appended if the listing doesn't have them yet).
//   - DOCUMENTS (DOCUMENTS TO DOWNLOAD, the Azuni store's TECHNICAL
//     DOCUMENTS) is rebuilt wholesale from the PIM's documents, like the
//     WHERE TO BUY links (user, 2026-11-04): a document the product does not
//     have does not appear, and a product without any loses the section.
//   - Every other section (RECOMMENDED ACCESSORIES, VIDEOS, WHERE TO BUY, …)
//     passes through untouched.

import { toFractionLength } from '@/features/products/lib/units';
import { isFaucetCategory, hasDeckMeasures } from '@/features/products/lib/categories';
// The pages' section order (Dimensions, Features, documents, … WHERE TO BUY
// last), shared with the WHERE TO BUY publish of the where-to-buy-audit.
import { orderWixSections } from '../../../../supabase/functions/_shared/wixSectionOrder.js';
// The documents section's own rule, shared with wix-documents-sync (which
// rewrites that section alone when a document changes in the PIM).
import {
  esc,
  buildDocumentsHtml,
  documentsTitle,
  isDocumentsSection as isDocuments,
} from '../../../../supabase/functions/_shared/wixDocuments.js';

export { buildDocumentsHtml };

function inches(value) {
  const f = toFractionLength(value);
  return f == null ? null : `${f}"`;
}

// {length, width, depth} → `22" L x 17 1/2" W x 8 1/4" D`
function dims3(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const l = inches(obj.length);
  const w = inches(obj.width);
  const d = inches(obj.depth);
  if (!l || !w || !d) return null;
  return `${l} L x ${w} W x ${d} D`;
}

function listHtml(rows) {
  if (!rows.length) return null;
  return `<ul>${rows.map(([label, value]) => `<li>${esc(label)}:&nbsp;${esc(value)}</li>`).join('')}</ul>`;
}

export function buildDimensionsHtml(product) {
  const attrs = product?.attributes ?? {};
  const category = String(product?.category ?? '');
  const rows = [];

  if (isFaucetCategory(category)) {
    const push = (label, key) => {
      // A 0 is no measure: the K-145 hold one where a measure was not known
      // or does not apply, and the page would read `Faucet Height: 0"`.
      if (!(Number(attrs[key]) > 0)) return;
      const v = inches(attrs[key]);
      if (v) rows.push([label, v]);
    };
    // A wall-mounted faucet stands on no deck and has no heights from it
    // (user, 2026-11-27): only its reach.
    if (hasDeckMeasures(product)) {
      push('Faucet Height', 'faucet_height_in');
      push('Spout Height', 'spout_height_in');
    }
    push('Spout Reach', 'spout_reach_in');
  } else if (/sink/i.test(category)) {
    const ext = dims3(attrs.external_dimensions_in);
    const int = dims3(attrs.internal_dimensions_in);
    const cab = inches(attrs.min_external_cabinet_size_in);
    if (ext) rows.push(['External Size', ext]);
    if (int) rows.push(['Internal Size', int]);
    if (cab) rows.push(['Min. External Cabinet Size', cab]);
  }

  return listHtml(rows);
}

export function buildFeaturesHtml(product) {
  const bullets = product?.attributes?.bullet_points;
  if (!Array.isArray(bullets) || bullets.length === 0) return null;

  const blocks = bullets
    .map((b) => String(b ?? '').trim())
    .filter(Boolean)
    .map((text) => {
      const i = text.indexOf(':');
      if (i > 0) {
        const title = text.slice(0, i).trim();
        const body = text.slice(i + 1).trim();
        return `<p><strong>${esc(title)}:</strong></p><p>${esc(body)}</p><p>&nbsp;</p>`;
      }
      return `<p>${esc(text)}</p><p>&nbsp;</p>`;
    });
  return blocks.length ? blocks.join('') : null;
}

const isDimensions = (t) => /DIMENSION/i.test(t);
const isFeatures = (t) => /FEATURE/i.test(t);

/**
 * Transform a Wix product's current sections into what the PIM says they
 * should be. `sections` is the listing's current array (may be empty);
 * `media` is the product's product_media rows (documents are read from it).
 *
 * `site` is the Wix site the sections are for.
 *
 * The sections come back in the pages' order (orderWixSections).
 * Returns { sections, changes } where changes summarizes what happened:
 *   { dimensions: bool, features: bool, docs: n links (null = untouched), docsRemoved: bool }
 */
export function deriveWixSectionsFromPim(product, media, sections, site = null) {
  const docs = (media ?? []).filter(
    (m) => m.media_type === 'document' && m.storage_path,
  );
  const dimensionsHtml = buildDimensionsHtml(product);
  const featuresHtml = buildFeaturesHtml(product);
  const documents = buildDocumentsHtml(product, docs, site);

  const changes = { dimensions: false, features: false, docs: null, docsRemoved: false };
  let sawDimensions = false;
  let sawFeatures = false;
  let sawDocuments = false;

  const out = (Array.isArray(sections) ? sections : []).map((section) => {
    const title = String(section?.title ?? '');
    if (isDimensions(title) && dimensionsHtml) {
      sawDimensions = true;
      changes.dimensions = true;
      return { ...section, description: dimensionsHtml };
    }
    if (isFeatures(title) && featuresHtml) {
      sawFeatures = true;
      changes.features = true;
      return { ...section, description: featuresHtml };
    }
    if (isDocuments(title)) {
      // One documents section, the PIM's; a second one or one with nothing
      // the PIM has goes away.
      if (sawDocuments || !documents.html) {
        changes.docsRemoved = true;
        return null;
      }
      sawDocuments = true;
      changes.docs = documents.count;
      return { ...section, description: documents.html };
    }
    return section;
  }).filter(Boolean);

  // Listings that never had these sections get them appended.
  if (!sawDimensions && dimensionsHtml) {
    out.push({ title: 'DIMENSIONS', description: dimensionsHtml });
    changes.dimensions = true;
  }
  if (!sawFeatures && featuresHtml) {
    out.push({ title: 'FEATURES', description: featuresHtml });
    changes.features = true;
  }
  if (!sawDocuments && documents.html) {
    out.push({ title: documentsTitle(site), description: documents.html });
    changes.docs = documents.count;
  }

  // Strictly Dimensions, Features, documents, … WHERE TO BUY last (user, 2026-11-04).
  return { sections: orderWixSections(out), changes };
}
