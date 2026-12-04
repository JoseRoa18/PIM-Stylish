/**
 * The documents section of a Wix store page ("DOCUMENTS TO DOWNLOAD"; the
 * Azuni store's "TECHNICAL DOCUMENTS"), built from the PIM's documents (user,
 * 2026-11-04: as with the WHERE TO BUY links, a document the product does not
 * have does not appear, and a product without any loses the section).
 *
 * One rule for the two writers of that section:
 *   - the product push (src/features/syndication/lib/wixInfoSections.js,
 *     which re-exports buildDocumentsHtml), and
 *   - wix-documents-sync, which rewrites that section alone when a document
 *     is added, replaced or removed in the PIM (user, 2026-11-30: a replaced
 *     spec sheet's old file is deleted, and the store pages kept linking it
 *     until somebody pushed the product again).
 */
import { orderWixSections } from './wixSectionOrder.js';

export function esc(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export const isDocumentsSection = (title) => /DOCUMENT|DOWNLOAD/i.test(String(title ?? ''));

/** The title a store gives the section when a page does not have one yet. */
export const documentsTitle = (site) => (site === 'azuni_ca' ? 'TECHNICAL DOCUMENTS' : 'DOCUMENTS TO DOWNLOAD');

// The faucets' Spare Parts Diagram goes to the Sinks Direct and Stylish
// websites only (user, 2026-10-05).
const SPARE_PARTS_SITES = new Set(['sinksdirect_ca', 'sinksdirect_us', 'stylish_ca', 'stylish_us']);
const US_SITES = new Set(['sinksdirect_us', 'stylish_us']);

// The sink's mounting (attributes.installation_type) picks its own guide and
// DXF first; a product without one takes the general file, then any.
const mountOf = (product) => {
  const t = [product?.attributes?.installation_type ?? []].flat().join(' ');
  if (/dual/i.test(t)) return 'dual';
  if (/under/i.test(t)) return 'under';
  if (/top/i.test(t)) return 'top';
  if (/drop/i.test(t)) return 'drop';
  return null;
};
const INSTALL_KINDS = {
  dual: ['installation_dual_mount', 'installation_undermount', 'installation_drop_in'],
  under: ['installation_undermount'],
  top: ['installation_top_mount', 'installation_drop_in'],
  drop: ['installation_drop_in', 'installation_top_mount'],
};
const DXF_KINDS = {
  dual: ['dxf_undermount', 'dxf_drop_in'],
  under: ['dxf_undermount'],
  top: ['dxf_top_mount', 'dxf_drop_in'],
  drop: ['dxf_drop_in', 'dxf_top_mount'],
};
const ANY_INSTALL = ['installation_manual', 'installation_undermount', 'installation_dual_mount', 'installation_drop_in', 'installation_top_mount'];
const ANY_DXF = ['dxf_file', 'dxf_undermount', 'dxf_drop_in', 'dxf_top_mount'];

/**
 * The one document of each kind a product shows in a country: its link, or
 * null where the PIM has none. `us` picks the language order — the USA takes
 * the English file first, Canada the English + French one, then the other,
 * then a language-neutral file; French-only or Spanish only when nothing else
 * exists. A sink's own mounting picks its guide and DXF first.
 * The stores' documents section (below) and the retailers' product files
 * (retailerSheet.js) read it, so both link the same file.
 */
export function pickDocuments(product, docs, { us = false } = {}) {
  const langs = us ? ['en', 'en_fr', null, 'en_es', 'fr'] : ['en_fr', 'en', null, 'fr', 'en_es'];
  const pick = (kinds) => {
    for (const kind of kinds) {
      for (const lang of langs) {
        const d = docs.find((x) => x.document_type === kind && (x.language ?? null) === lang && /^https?:\/\//i.test(x.storage_path ?? ''));
        if (d) return d.storage_path;
      }
    }
    return null;
  };
  const mount = mountOf(product);
  return {
    installation: pick([...(INSTALL_KINDS[mount] ?? []), ...ANY_INSTALL]),
    cutOut: pick(['cut_out_template']),
    dxf: pick([...(DXF_KINDS[mount] ?? []), ...ANY_DXF]),
    specSheet: pick(['spec_sheet']),
    spareParts: pick(['spare_parts_diagram']),
  };
}

/**
 * The DOCUMENTS section from the PIM's documents (user, 2026-11-04: as with
 * the WHERE TO BUY links, a document the product does not have does not
 * appear). One link per kind, in the stores' own order and words:
 * INSTALLATION GUIDE, PDF CUT-OUT TEMPLATE, DXF FILE, SPEC. SHEET (the Azuni
 * store writes SPEC SHEET), then the faucets' SPARE PARTS DIAGRAM on the
 * Sinks Direct and Stylish websites. The brand warranty is not listed (it
 * never was). Language: the Canada stores take the English + French file
 * first, the USA ones the English one, then the other, then a
 * language-neutral file; French-only or Spanish only when nothing else
 * exists. Returns { html, count } — html null when the product has none.
 */
export function buildDocumentsHtml(product, docs, site = null) {
  const picked = pickDocuments(product, docs, { us: US_SITES.has(site) });
  const links = [
    ['INSTALLATION GUIDE', picked.installation],
    ['PDF CUT-OUT TEMPLATE', picked.cutOut],
    ['DXF FILE', picked.dxf],
    [site === 'azuni_ca' ? 'SPEC SHEET' : 'SPEC. SHEET', picked.specSheet],
    ['SPARE PARTS DIAGRAM', SPARE_PARTS_SITES.has(site) ? picked.spareParts : null],
  ].filter(([, url]) => url);
  if (!links.length) return { html: null, count: 0 };
  return {
    html: `<ul>${links.map(([label, url]) => `<li><a href="${esc(url).replaceAll('"', '&quot;')}" target="_blank">${esc(label)}</a></li>`).join('')}</ul>`,
    count: links.length,
  };
}

const unesc = (text) => String(text ?? '')
  .replace(/&nbsp;/gi, ' ')
  .replace(/&quot;/gi, '"')
  .replace(/&lt;/gi, '<')
  .replace(/&gt;/gi, '>')
  .replace(/&amp;/gi, '&');

/** The links a section's HTML holds, as a person reads them: [{ label, url }]. */
export function documentLinks(html) {
  const out = [];
  for (const m of String(html ?? '').matchAll(/<a\b[^>]*?href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    out.push({
      label: unesc(m[2].replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim(),
      url: unesc(m[1]).trim(),
    });
  }
  return out;
}

/**
 * A page's sections with its documents section made the PIM's, and nothing
 * else touched: the first documents section takes the PIM's links, a second
 * one (or the only one, when the PIM has no document) goes away, a page
 * without one gets it, and the sections come back in the pages' order
 * (orderWixSections). `media` is the product's product_media rows.
 *
 * Returns { sections, changed, before, after }: `changed` is false when the
 * page already holds exactly the PIM's links in one section — nothing to
 * write then, whatever the order of its sections.
 */
export function withDocumentsSection(sections, product, media, site = null) {
  const docs = (media ?? []).filter((m) => m.media_type === 'document' && m.storage_path);
  const built = buildDocumentsHtml(product, docs, site);
  const current = Array.isArray(sections) ? sections : [];
  const held = current.filter((s) => isDocumentsSection(s?.title));
  const before = held.flatMap((s) => documentLinks(s?.description));
  const after = documentLinks(built.html);

  let seen = false;
  const out = current.map((section) => {
    if (!isDocumentsSection(section?.title)) return section;
    if (seen || !built.html) return null;
    seen = true;
    return { ...section, description: built.html };
  }).filter(Boolean);
  if (!seen && built.html) out.push({ title: documentsTitle(site), description: built.html });

  const sameLinks = before.length === after.length
    && before.every((l, i) => l.url === after[i].url && l.label === after[i].label);
  // An empty documents section with nothing to put in it still goes away.
  const tidy = built.html ? held.length === 1 : held.length === 0;
  return { sections: orderWixSections(out), changed: !(sameLinks && tidy), before, after };
}
