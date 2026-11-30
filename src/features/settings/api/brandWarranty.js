import { supabase } from '@/lib/supabase';
import { getAppSetting, saveAppSetting } from './appSettings';
import {
  DOCS_BUCKET,
  DOCUMENT_CACHE_SECONDS,
  deleteStorageObjectsIfUnreferenced,
  replaceableObject,
  versionedUrl,
} from '@/features/media/api/media';
import { logActivity } from '@/features/activity/api/activityLog';
import { BRANDS } from '@/features/products/lib/brands';

/**
 * General warranty per brand (user rule 2026-09-29): one warranty document
 * for Stylish and one for Azuni, managed in Settings. Every product of the
 * brand carries it as its warranty_file (one storage object, a row per
 * product — see 20260929_brand_warranty.sql); new products get it on
 * creation by trigger.
 */
export const WARRANTY_BRANDS = BRANDS;
const KEY = 'brand_warranty';

/** { Stylish?: {storage_path, file_name, …}, Azuni?: {…} } */
export async function getBrandWarranties() {
  return (await getAppSetting(KEY, {})) ?? {};
}

/** The general warranty of a product's brand, or null when none is set. */
export function brandWarrantyFor(warranties, brand) {
  if (!brand || !warranties) return null;
  const hit = Object.entries(warranties).find(([b]) => b.toLowerCase() === String(brand).toLowerCase());
  return hit?.[1]?.storage_path ? hit[1] : null;
}

/** How many products the brand has (for the confirmation). */
export async function countBrandProducts(brand) {
  const { count, error } = await supabase.from('products').select('sku', { count: 'exact', head: true }).ilike('brand', brand);
  if (error) throw error;
  return count ?? 0;
}

/** The warranty rows of the brand's products: [{ id, sku, storage_path }]. */
async function warrantyRows(brand) {
  const { data, error } = await supabase
    .from('product_media')
    .select('id, sku, storage_path, products!inner(brand)')
    .eq('document_type', 'warranty_file')
    .ilike('products.brand', brand);
  if (error) throw error;
  return data ?? [];
}

/**
 * Upload a brand's general warranty and put it on every product of the
 * brand, replacing their current warranty file. Old files are deleted once
 * nothing references them. Returns { products } — how many carry it now.
 * `task` (optional taskProgress reporter): one step of five per stage.
 */
export async function setBrandWarranty(brand, file, { task = null } = {}) {
  if (!file) throw new Error('No file selected.');
  if (!/\.pdf$/i.test(file.name)) throw new Error(`${file.name} is not a PDF.`);

  const STEPS = 5;
  const current = await getBrandWarranties();
  // The brand's warranty keeps its link when it is replaced (user,
  // 2026-11-30, as every document: see uploadDocumentFile): the new PDF is
  // written over the brand's own file, and the link takes a new version mark.
  // Only that file — one the brand's products alone link.
  const held = brandWarrantyFor(current, brand);
  const kept = held
    ? await replaceableObject([{ id: 'setting', storage_path: held.storage_path }], file.name, { linkedBy: await warrantyRows(brand) })
    : null;
  const rand = Math.random().toString(36).slice(2, 8);
  const path = kept?.path ?? `_warranty/${brand.toLowerCase()}-warranty-${rand}.pdf`;
  task?.count(0, STEPS, `Uploading ${file.name}…`);
  const { error: upErr } = await supabase.storage.from(DOCS_BUCKET).upload(path, file, {
    cacheControl: DOCUMENT_CACHE_SECONDS,
    upsert: Boolean(kept),
    contentType: 'application/pdf',
  });
  if (upErr) throw new Error(`Upload failed for ${file.name}: ${upErr.message}`);
  const { data: pub } = supabase.storage.from(DOCS_BUCKET).getPublicUrl(path);

  task?.count(1, STEPS, 'Saving the setting…');
  const entry = {
    storage_path: kept ? versionedUrl(kept.base) : pub.publicUrl,
    file_name: file.name,
    file_size_bytes: file.size ?? null,
    mime_type: 'application/pdf',
    uploaded_at: new Date().toISOString(),
  };
  await saveAppSetting(KEY, { ...current, [brand]: entry });

  task?.count(2, STEPS, `Putting it on every ${brand} product…`);
  const { data: old, error } = await supabase.rpc('apply_brand_warranty', { p_brand: brand });
  if (error) throw error;
  task?.count(3, STEPS, 'Removing the old warranty files…');
  await deleteStorageObjectsIfUnreferenced((old ?? []).map((r) => r.old_path));

  task?.count(4, STEPS, `Counting the ${brand} products…`);
  const products = await countBrandProducts(brand);
  task?.count(STEPS, STEPS);
  logActivity({
    action: 'media',
    entityType: 'setting',
    entityId: KEY,
    summary: `General ${brand} warranty set to ${file.name} — on all ${products} ${brand} products`,
    metadata: { brand, file_name: file.name, replaced_files: (old ?? []).length },
  });
  return { products };
}
