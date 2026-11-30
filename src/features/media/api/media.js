import { supabase } from '@/lib/supabase';
import { logActivity } from '@/features/activity/api/activityLog';
import { sendToOdoo } from '@/features/odoo/api/odooPush';
import { storeDocumentsChanged } from './storeDocuments';

function inferMimeType(filename) {
  const ext = filename.toLowerCase().split('.').pop();
  const map = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    gif: 'image/gif',
    mp4: 'video/mp4',
    mov: 'video/quicktime',
    webm: 'video/webm',
    pdf: 'application/pdf',
    dxf: 'application/dxf',
    dwg: 'application/dwg',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  };
  return map[ext] || 'application/octet-stream';
}

/**
 * Media URLs are stored ready-to-embed (Supabase Storage public URLs, or
 * external video links added by URL).
 */
export function getMediaUrl(storagePath) {
  return storagePath || null;
}

/**
 * The same file as a download (user, 2026-10-13: "bajar directamente el
 * archivo"): Supabase Storage answers `?download=<name>` with
 * Content-Disposition: attachment, so the browser saves it under its original
 * name instead of opening it. Other links are returned as they are.
 */
export function getDownloadUrl(storagePath, fileName) {
  const url = getMediaUrl(storagePath);
  if (!url || !/\/storage\/v1\/object\/public\//.test(url)) return url;
  const name = fileName || decodeURIComponent(url.split('?')[0].split('/').pop() ?? '');
  return `${url}${url.includes('?') ? '&' : '?'}download=${encodeURIComponent(name)}`;
}

const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|avif)(\?|$)/i;

/**
 * Build a lightweight thumbnail URL for an image so grid tiles don't each pull
 * the full-resolution photo. A 400px webp thumbnail is ~8 KB.
 *
 * Resizes via the free weserv.nl image proxy.
 * We deliberately do NOT use Supabase's native transform: it's a metered Pro
 * feature (only 100 origin images/month included) and this catalog has ~3,300
 * images, so browsing blew past the quota (797/100). weserv is free/unlimited.
 * `fit=cover` + w=h gives a square, undistorted thumbnail matching the grid.
 *
 * Non-image / non-http paths (videos, etc.) are returned as-is.
 *
 * `default=` (fix 2026-09-29): when weserv cannot fetch or process the
 * original in time — big photos, a slow first fetch — it redirects to the
 * original file instead of failing, so a tile never ends up blank for a photo
 * that is fine (B-112B / B-112G showed the camera placeholder). Where weserv
 * itself is unreachable, thumbFallback() below swaps in the original.
 */
// Warm the browser cache for an image URL without rendering anything. Used
// by the hover/background prefetch — a repeat call for the same URL is free.
const warmedImages = new Set();
export function preloadImage(url) {
  if (!url || warmedImages.has(url)) return;
  warmedImages.add(url);
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
}

// ---- Our own thumbnails (performance pass 2026-09-29) ----------------------
// Every product image in product-images/<path> gets two square WebP copies in
// the public bucket product-thumbs — <path>.w200.webp and <path>.w480.webp —
// made on upload (makeThumbnails below) and by scripts/backfill-thumbnails.mjs
// for older images. They are ~3–15 kB and come straight from our storage, so
// tiles no longer depend on the weserv proxy (which timed out on big photos
// and left gray tiles). When one is missing, thumbFallback() walks on to
// weserv, then to the original file.
export const THUMBS_BUCKET = 'product-thumbs';
const THUMB_SIZES = [200, 480];
const IMAGES_PUBLIC = '/storage/v1/object/public/product-images/';
const thumbSizeFor = (width) => (width <= 200 ? 200 : 480);

/** Our own thumbnail URL for a product-images file, or null for anything else. */
function ownThumbUrl(url, width) {
  const i = url.indexOf(IMAGES_PUBLIC);
  if (i === -1) return null;
  const objectPath = url.slice(i + IMAGES_PUBLIC.length).split(/[?#]/)[0];
  return `${url.slice(0, i)}/storage/v1/object/public/${THUMBS_BUCKET}/${objectPath}.w${thumbSizeFor(width)}.webp`;
}

function weservUrl(url, width) {
  const encoded = encodeURIComponent(url);
  return `https://images.weserv.nl/?url=${encoded}&w=${width}&h=${width}&fit=cover&output=webp&q=80&default=${encoded}`;
}

export function getThumbnailUrl(storagePath, width = 400) {
  const embed = getMediaUrl(storagePath);
  if (!embed) return null;
  if (!/^https?:\/\//i.test(embed) || !IMAGE_EXT_RE.test(embed)) return embed;
  return ownThumbUrl(embed, width) ?? weservUrl(embed, width);
}

/**
 * onError for a thumbnail <img>: walks the fallbacks one at a time — our own
 * thumbnail → the weserv proxy → the original file — and only when the
 * original fails too is the caller told (onFail), e.g. to show a placeholder.
 */
export function thumbFallback(storagePath, onFail) {
  return (e) => {
    const img = e.currentTarget;
    const original = getMediaUrl(storagePath);
    const src = img.currentSrc || img.src || '';
    const stage = img.dataset.thumbStage
      ?? (src.includes(`/${THUMBS_BUCKET}/`) ? 'own' : src.includes('images.weserv.nl') ? 'weserv' : 'original');
    if (stage === 'own' && original) {
      img.dataset.thumbStage = 'weserv';
      img.src = weservUrl(original, Number(/\.w(\d+)\.webp/.exec(src)?.[1] ?? 480));
    } else if (stage === 'weserv' && original) {
      img.dataset.thumbStage = 'original';
      img.src = original;
    } else {
      onFail?.();
    }
  };
}

/**
 * Make an uploaded image's two thumbnails in the browser (same square
 * "cover" crop the backfill script and weserv make) and store them next to
 * nothing else — failures are silent: the fallbacks cover a missing one.
 */
async function makeThumbnails(file, objectPath) {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return;
  const bitmap = await createImageBitmap(file);
  try {
    for (const size of THUMB_SIZES) {
      const scale = Math.max(size / bitmap.width, size / bitmap.height);
      const w = Math.round(bitmap.width * scale);
      const h = Math.round(bitmap.height * scale);
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, Math.round((size - w) / 2), Math.round((size - h) / 2), w, h);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 0.8));
      // A browser that cannot encode WebP hands back a PNG — the bucket only
      // takes WebP, so skip it (the fallbacks show the image anyway).
      if (!blob || blob.type !== 'image/webp') continue;
      await supabase.storage.from(THUMBS_BUCKET).upload(`${objectPath}.w${size}.webp`, blob, {
        cacheControl: '2592000',
        upsert: true,
        contentType: 'image/webp',
      });
    }
  } finally {
    bitmap.close?.();
  }
}

// Public buckets for files uploaded to Supabase Storage.
export const MEDIA_BUCKET = 'product-images';
export const DOCS_BUCKET = 'product-documents';
const PUBLIC_MARKER = '/storage/v1/object/public/';

/**
 * True when a storage_path points at a file we host in Supabase Storage (vs an
 * external URL, e.g. a video added by link). Used to decide whether deleting a
 * row should also delete the underlying file — external files are never touched.
 */
export function isSupabaseStored(storagePath) {
  return typeof storagePath === 'string' && storagePath.includes(PUBLIC_MARKER);
}

/**
 * A stored file's address without its version mark: the file itself. A
 * document that was replaced in place keeps its address and carries `?v=…`
 * after it (see uploadDocumentFile), so two links to one file can differ by
 * that mark alone.
 */
export const storageBase = (url) => String(url ?? '').split(/[?#]/)[0];

/** The same file under a new version mark: a link no cache has seen yet. */
export const versionedUrl = (url) => `${storageBase(url)}?v=${Date.now().toString(36)}`;

/** Parse a Supabase public URL into { bucket, path }, or null if not one. */
function parseStorageObject(url) {
  if (!isSupabaseStored(url)) return null;
  const base = storageBase(url);
  const rest = base.slice(base.indexOf(PUBLIC_MARKER) + PUBLIC_MARKER.length);
  const slash = rest.indexOf('/');
  if (slash === -1) return null;
  return {
    bucket: rest.slice(0, slash),
    path: rest.slice(slash + 1).split('/').map(decodeURIComponent).join('/'),
  };
}

const extOf = (name) => (storageBase(name).match(/\.([a-z0-9]{1,8})$/i)?.[1] ?? '').toLowerCase();

// Documents are served with an hour of cache (it was a month): a link written
// before a replacement — on a marketplace, in an email — shows the new file
// within the hour. The PIM's own links carry the version mark and are new at once.
export const DOCUMENT_CACHE_SECONDS = '3600';

/**
 * Every product_media row that links the file at `base`, whatever its version
 * mark: [{ id, sku, storage_path }]. Throws when the database cannot be read —
 * a caller must never take "could not ask" for "nobody uses it".
 */
async function rowsLinking(base) {
  const [exact, versioned] = await Promise.all([
    supabase.from('product_media').select('id, sku, storage_path').eq('storage_path', base),
    // `_` and `%` in an address match more than themselves here: checked below.
    supabase.from('product_media').select('id, sku, storage_path').like('storage_path', `${base}?%`),
  ]);
  if (exact.error) throw exact.error;
  if (versioned.error) throw versioned.error;
  const seen = new Map();
  for (const r of [...(exact.data ?? []), ...(versioned.data ?? [])]) {
    if (storageBase(r.storage_path) === base) seen.set(r.id, r);
  }
  return [...seen.values()];
}

/**
 * The stored file a replacement may be written over, so its link stays (user,
 * 2026-11-30: "que el link no cambie"): { path, base }, or null when the new
 * file must take an address of its own. `rows` are the slot's current rows.
 *
 * Only when it is safe: a file of ours in `bucket`, of the same kind as the
 * new one (a .pdf link cannot open a .dxf), and linked by nothing but the rows
 * being replaced — 79 of the 1,443 document files were shared more widely that
 * day (several sinks, another family, another slot), and writing over one of
 * those would change the other products' document without a word.
 */
export async function replaceableObject(rows, fileName, { bucket = DOCS_BUCKET, prefer = null, linkedBy = null } = {}) {
  const ext = extOf(fileName);
  // `linkedBy`: the rows that may link the file, when they are not `rows` themselves.
  const mine = new Set((linkedBy ?? rows ?? []).map((r) => r.id));
  const ordered = [...(rows ?? [])].sort((a, b) => Number(b.sku === prefer) - Number(a.sku === prefer));
  for (const row of ordered) {
    const obj = parseStorageObject(row.storage_path);
    if (!obj || obj.bucket !== bucket || extOf(obj.path) !== ext) continue;
    const base = storageBase(row.storage_path);
    let linking;
    try { linking = await rowsLinking(base); } catch { continue; }
    if (linking.every((r) => mine.has(r.id))) return { path: obj.path, base };
  }
  return null;
}

/**
 * Return a poster thumbnail for a video URL when we can derive one (YouTube),
 * else null so the card falls back to an icon. Vimeo needs an API call, skipped.
 */
export function getVideoThumbnail(url) {
  if (!url) return null;
  const yt = url.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{11})/);
  if (yt) return `https://img.youtube.com/vi/${yt[1]}/hqdefault.jpg`;
  return null;
}

/**
 * How to play a video URL inside the app:
 *   { kind: 'youtube' | 'vimeo', src } → embed iframe
 *   { kind: 'file', src }              → native <video> (uploaded/direct files)
 */
export function getVideoEmbed(url) {
  if (!url) return null;
  const yt = url.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{11})/);
  if (yt) return { kind: 'youtube', src: `https://www.youtube-nocookie.com/embed/${yt[1]}?autoplay=1` };
  const vimeo = url.match(/vimeo\.com\/(?:video\/)?(\d+)/);
  if (vimeo) return { kind: 'vimeo', src: `https://player.vimeo.com/video/${vimeo[1]}?autoplay=1` };
  return { kind: 'file', src: url };
}

export async function listMedia(sku) {
  const { data, error } = await supabase
    .from('product_media')
    .select('*')
    .eq('sku', sku)
    .order('display_order', { ascending: true })
    .order('created_at', { ascending: true });

  if (error) throw error;
  return data ?? [];
}

/**
 * listMedia() for several SKUs in a few parallel queries: a Map sku → the
 * same rows in the same order listMedia(sku) returns (empty array when none).
 * `task` (optional taskProgress reporter) counts the queries answered.
 */
export async function listMediaFor(skus, { task = null } = {}) {
  const list = [...new Set(skus)];
  // 15 SKUs a query: a product carries at most ~46 media rows, so a query
  // stays well under the API's 1,000-row cap; a query that still reaches it
  // is redone SKU by SKU so no row is ever cut off.
  const CAP = 1000;
  const chunks = [];
  for (let i = 0; i < list.length; i += 15) chunks.push(list.slice(i, i + 15));
  const bySku = new Map(list.map((s) => [s, []]));
  let answered = 0;
  const answer = () => {
    answered += 1;
    task?.count(answered, chunks.length, `Loading media for ${list.length} products…`);
  };
  await Promise.all(chunks.map(async (part) => {
    const { data, error } = await supabase
      .from('product_media')
      .select('*')
      .in('sku', part)
      .order('display_order', { ascending: true })
      .order('created_at', { ascending: true });
    if (error) throw error;
    if ((data ?? []).length >= CAP) {
      for (const sku of part) bySku.set(sku, await listMedia(sku));
      answer();
      return;
    }
    for (const m of data ?? []) bySku.get(m.sku)?.push(m);
    answer();
  }));
  return bySku;
}

// Build a collision-safe object path: `<sku>/<base>-<rand>.<ext>`. Keeps the
// original name for display while guaranteeing two different files never clobber.
function buildObjectPath(sku, fileName) {
  const dot = fileName.lastIndexOf('.');
  const ext = dot > -1 ? fileName.slice(dot + 1).toLowerCase() : 'bin';
  const base = (dot > -1 ? fileName.slice(0, dot) : fileName)
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60) || 'file';
  const rand = Math.random().toString(36).slice(2, 8);
  return `${sku}/${base}-${rand}.${ext}`;
}

// Storage rejects oversized uploads anyway (project + bucket limits are set
// to 400 MB), but failing early gives a clear message instead of a generic
// 413 after minutes of uploading.
const MAX_VIDEO_BYTES = 400 * 1024 * 1024;

/**
 * Videos and documents are FAMILY-SHARED: adding one to any variant registers
 * it on every product of the same variant family (one file in Storage, one
 * product_media row per SKU, all pointing at the same URL). Images stay
 * per-variant. These helpers resolve the family and keep row bookkeeping.
 *
 * EXCEPTION — sink categories are never family-shared: sink families group
 * different constructions (S-300XG is 16G undermount, S-300TG is 18G dual
 * mount…), so their spec sheets, installation docs and videos genuinely
 * differ per variant.
 */
function isFamilyShared(mediaType) {
  return mediaType === 'video' || mediaType === 'document';
}

/** Sink categories keep docs/videos per-product (see note above). */
const familySharableCategory = (category) => !/sink/.test(category ?? '');

/**
 * All SKUs the media should land on: the product's variant family — or just
 * the product itself when it's a sink (per-variant documents/videos).
 */
async function getFamilySkus(sku) {
  const { data: prod } = await supabase
    .from('products')
    .select('family_number, category')
    .eq('sku', sku)
    .maybeSingle();
  if (prod?.family_number == null || !familySharableCategory(prod?.category)) return [sku];
  const { data: fam } = await supabase
    .from('products')
    .select('sku')
    .eq('family_number', prod.family_number);
  const skus = (fam ?? []).map((p) => p.sku);
  return skus.includes(sku) ? skus : [sku, ...skus];
}

/** Next free display_order for each SKU, resolved in a single query. */
async function nextDisplayOrders(skus) {
  const next = new Map(skus.map((s) => [s, 0]));
  const { data } = await supabase
    .from('product_media')
    .select('sku, display_order')
    .in('sku', skus);
  for (const r of data ?? []) {
    if (r.display_order != null && r.display_order + 1 > next.get(r.sku)) {
      next.set(r.sku, r.display_order + 1);
    }
  }
  return next;
}

/**
 * Delete Storage files ONLY when no product_media row references them anymore.
 * Family-shared files are referenced by several rows pointing at the same URL —
 * deleting the file while a sibling still links it would break that sibling.
 */
export async function deleteStorageObjectsIfUnreferenced(storagePaths) {
  // By the file, not by the link: a row may link the same file under another
  // version mark (`?v=…`), and that is still a reference.
  const bases = [...new Set((storagePaths ?? []).filter(isSupabaseStored).map(storageBase))];
  if (bases.length === 0) return;
  const stillReferenced = new Set();
  for (let i = 0; i < bases.length; i += 20) {
    const batch = bases.slice(i, i + 20);
    const { data, error } = await supabase
      .from('product_media')
      .select('storage_path')
      .in('storage_path', batch);
    // A check that could not be made keeps the files: never delete on a guess.
    if (error) { for (const b of batch) stillReferenced.add(b); continue; }
    for (const r of data ?? []) stillReferenced.add(storageBase(r.storage_path));
  }
  for (const base of bases) {
    if (stillReferenced.has(base)) continue;
    try {
      if ((await rowsLinking(base)).length) stillReferenced.add(base);
    } catch {
      stillReferenced.add(base);
    }
  }
  await deleteStorageObjects(bases.filter((b) => !stillReferenced.has(b)));
}

/**
 * Upload image AND video files straight from the user's computer to Supabase
 * Storage and register them as product media. Videos are never primary.
 *
 * @param {string}   sku
 * @param {File[]}   files     browser File objects (images / videos)
 * @param {string?}  language  'en' | 'en_fr' | 'en_es' | null=Universal
 * @param {function} onProgress optional (doneCount, total) callback
 * @param {{ task?: object }} [options]  `task`: a taskProgress reporter —
 *   the uploads by size to 85% (Storage reports nothing during one file),
 *   then the thumbnails and saving the rows
 */
export async function uploadMediaFiles(sku, files, language = null, onProgress, { task = null } = {}) {
  const list = Array.from(files ?? []).filter(
    (f) => f.type.startsWith('image/') || f.type.startsWith('video/'),
  );
  if (list.length === 0) return [];
  const oversized = list.find((f) => f.type.startsWith('video/') && f.size > MAX_VIDEO_BYTES);
  if (oversized) {
    throw new Error(
      `"${oversized.name}" is ${Math.round(oversized.size / 1024 / 1024)} MB — videos over 400 MB should be hosted externally (add them with "Video URL").`,
    );
  }

  // Videos are family-shared: the file uploads once, but every variant of the
  // family gets its own product_media row pointing at the same URL.
  const hasVideos = list.some((f) => f.type.startsWith('video/'));
  const famSkus = hasVideos ? await getFamilySkus(sku) : [sku];
  const siblings = famSkus.filter((s) => s !== sku);

  const { data: existingPrimary } = await supabase
    .from('product_media')
    .select('id')
    .eq('sku', sku)
    .eq('is_primary', true)
    .maybeSingle();

  // Dual mains: a file named like the gray SinksDirect hero (e.g.
  // "b_112g_main_picture_gray.jpg", "D-701C_new_gray.jpg") is auto-tagged
  // sinksdirect_main when the product doesn't have one yet — untagged heroes
  // leak into every store's gallery (incident 2026-08-31).
  const { data: existingHero } = await supabase
    .from('product_media')
    .select('id')
    .eq('sku', sku)
    .eq('image_role', 'sinksdirect_main')
    .limit(1);
  let heroAssigned = Boolean(existingHero?.length);
  const looksGrayHero = (name) =>
    /gr[ae]y/i.test(name) && (/main/i.test(name) || /new[_-]?gr[ae]y/i.test(name));

  const orders = await nextDisplayOrders(famSkus);
  const takeOrder = (s) => {
    const n = orders.get(s) ?? 0;
    orders.set(s, n + 1);
    return n;
  };
  let primaryAssigned = !!existingPrimary;

  const rows = [];
  const thumbJobs = [];
  let done = 0;
  // The bar moves by the bytes of the files done, so a large video weighs
  // what it takes to upload.
  const weight = (f) => Math.max(f.size || 0, 1);
  const totalBytes = list.reduce((sum, f) => sum + weight(f), 0);
  const uploading = task?.part(0, 0.85);
  let bytesDone = 0;
  for (const file of list) {
    const path = buildObjectPath(sku, file.name);
    // detail only: the bar shows the files already up
    uploading?.step(list.length > 1 ? `Uploading ${file.name} (${done + 1} of ${list.length})…` : `Uploading ${file.name}…`);
    const { error: upErr } = await supabase.storage.from(MEDIA_BUCKET).upload(path, file, {
      cacheControl: '2592000',
      upsert: true,
      contentType: file.type || inferMimeType(file.name),
    });
    if (upErr) throw new Error(`Upload failed for ${file.name}: ${upErr.message}`);

    const { data: pub } = supabase.storage.from(MEDIA_BUCKET).getPublicUrl(path);
    const isVideo = file.type.startsWith('video/');
    // Thumbnails are made while the next file uploads; the rows are saved
    // once they are done, so the gallery shows them from the first render.
    if (!isVideo) thumbJobs.push(makeThumbnails(file, path).catch(() => {}));
    const asHero = !isVideo && !heroAssigned && looksGrayHero(file.name);
    if (asHero) heroAssigned = true;
    // The gray hero is never the white marketplace main.
    const shouldBePrimary = !isVideo && !primaryAssigned && !asHero;
    if (shouldBePrimary) primaryAssigned = true;

    const baseRow = {
      media_type: isVideo ? 'video' : 'image',
      language,
      storage_path: pub.publicUrl,
      file_name: file.name,
      file_size_bytes: file.size ?? null,
      mime_type: file.type || inferMimeType(file.name),
      is_primary: false,
    };
    rows.push({
      ...baseRow,
      sku,
      is_primary: shouldBePrimary,
      ...(asHero ? { image_role: 'sinksdirect_main' } : {}),
      // Mains are language-neutral (rule 2026-09-04): one white main and one
      // gray hero per product, pinned in front of every language set.
      ...(shouldBePrimary || asHero ? { language: null } : {}),
      display_order: takeOrder(sku),
    });
    if (isVideo) {
      for (const sib of siblings) {
        rows.push({ ...baseRow, sku: sib, display_order: takeOrder(sib) });
      }
    }
    done += 1;
    bytesDone += weight(file);
    uploading?.progress(bytesDone / totalBytes);
    onProgress?.(done, list.length);
  }
  if (thumbJobs.length) task?.progress(0.85, 'Making thumbnails…');
  await Promise.all(thumbJobs);

  task?.progress(0.95, 'Saving…');
  const { data, error } = await supabase.from('product_media').insert(rows).select();
  if (error) throw error;
  task?.progress(1);

  const uploaded = rows.filter((r) => r.sku === sku);
  const videoCount = uploaded.filter((r) => r.media_type === 'video').length;
  logActivity({
    action: 'media',
    entityType: 'media',
    entityId: sku,
    target: 'pim',
    summary: `Uploaded ${uploaded.length} media file(s) to ${sku}${videoCount ? ` — ${videoCount} video(s)` : ''}${videoCount && siblings.length ? `, shared with ${siblings.length} family variant(s)` : ''}`,
    metadata: { count: uploaded.length, videos: videoCount, language, sharedWith: videoCount ? siblings : [] },
  });
  // A product's first main image is also its picture in Odoo (user,
  // 2026-11-11) — sent beside the upload, with its own card.
  if (uploaded.some((r) => r.is_primary)) sendToOdoo([sku], { fields: ['image'] });
  return data.filter((r) => r.sku === sku);
}

/**
 * Register a video by URL (YouTube, Vimeo, or any direct link). Stores the URL
 * as the storage_path with media_type='video' — no bytes are hosted, matching
 * the "videos by link" strategy.
 */
export async function addVideoByUrl(sku, url, language = null) {
  const trimmed = (url ?? '').trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error('Please paste a valid URL (must start with http:// or https://).');
  }

  // Family-shared: the link is registered on every variant of the family.
  const famSkus = await getFamilySkus(sku);
  const orders = await nextDisplayOrders(famSkus);

  const yt = getVideoThumbnail(trimmed);
  const fileName = yt
    ? 'YouTube video'
    : /vimeo\.com/i.test(trimmed)
      ? 'Vimeo video'
      : decodeURIComponent(trimmed.split('/').pop()?.split('?')[0] ?? '') || 'Video';

  const { data, error } = await supabase
    .from('product_media')
    .insert(
      famSkus.map((s) => ({
        sku: s,
        media_type: 'video',
        language,
        storage_path: trimmed,
        file_name: fileName,
        mime_type: 'text/uri-list',
        is_primary: false,
        display_order: orders.get(s) ?? 0,
      })),
    )
    .select();

  if (error) throw error;

  logActivity({
    action: 'media',
    entityType: 'media',
    entityId: sku,
    summary: `Added a video link to ${sku}${famSkus.length > 1 ? ` (shared with ${famSkus.length - 1} family variant(s))` : ''}`,
    metadata: { url: trimmed, sharedWith: famSkus.filter((s) => s !== sku) },
  });
  return data.find((r) => r.sku === sku) ?? data[0];
}

/**
 * Set (or clear with null) the custom thumbnail of a video. NULL falls back
 * to the default: the product's second image, else the video's own frame.
 */
export async function setVideoPoster(mediaId, thumbnailPath) {
  const { error } = await supabase
    .from('product_media')
    .update({ thumbnail_path: thumbnailPath || null })
    .eq('id', mediaId);
  if (error) throw error;
}

/** Update the alt text (accessibility / SEO / syndication) of one media item. */
export async function setMediaAltText(mediaId, altText) {
  const value = (altText ?? '').trim() || null;
  const { error } = await supabase
    .from('product_media')
    .update({ alt_text: value })
    .eq('id', mediaId);
  if (error) throw error;
}

/** Apply one language tag to many media rows at once. */
export async function bulkSetMediaLanguage(ids, language) {
  if (!ids?.length) return;
  const { error } = await supabase
    .from('product_media')
    .update({ language })
    .in('id', ids);
  if (error) throw error;
}

/**
 * Remove every document of the family occupying the given (type, language)
 * slot — the unique index on (sku, document_type, language) requires the slot
 * to be free before the replacement rows insert. Files are deleted only when
 * nothing references them anymore. `language === 'en'` also clears legacy
 * rows with no language (they render in the English slot).
 */
async function clearDocumentSlot(famSkus, documentType, language) {
  const existing = await documentSlotRows(famSkus, documentType, language);
  if (!existing.length) return;
  await deleteMediaRows(existing);
  await deleteStorageObjectsIfUnreferenced(existing.map((e) => e.storage_path));
}

/** The rows occupying a (type, language) slot across the family: [{ id, sku, storage_path }]. */
async function documentSlotRows(famSkus, documentType, language) {
  let q = supabase
    .from('product_media')
    .select('id, sku, storage_path')
    .in('sku', famSkus)
    .eq('document_type', documentType);
  if (language === 'en') q = q.or('language.eq.en,language.is.null');
  else if (language) q = q.eq('language', language);
  else q = q.is('language', null);

  const { data, error } = await q;
  if (error) throw error;
  return data ?? [];
}

async function deleteMediaRows(rows) {
  if (!rows.length) return;
  const { error } = await supabase
    .from('product_media')
    .delete()
    .in('id', rows.map((r) => r.id));
  if (error) throw error;
}

/**
 * Upload a document file (PDF, DXF, …) from the user's computer to
 * Supabase Storage and register it. Family-shared: the file uploads once and
 * every variant of the family gets a row; any document already occupying the
 * same (type, language) slot on any variant is replaced. `task` (optional
 * taskProgress reporter): the family and the slot 20%, the upload to 85%,
 * saving the rows the rest.
 *
 * **A replaced document keeps its link** (user, 2026-11-30: "que el link no
 * cambie" — that day a replaced spec sheet's old file was deleted and every
 * page that linked it answered "Object not found"). The new file is written
 * over the slot's own file, so the address every store page, marketplace
 * file or email holds still opens, and the row's link takes a new version
 * mark after it (`…/file.pdf?v=…`): Storage's network keeps serving the OLD
 * content of an address it has cached (seen that day: still the old file 45
 * seconds after the overwrite, the new one at once under a mark it had never
 * been asked for), so the mark is what makes the PIM's own link new at once.
 * A file shared more widely than the slot, or of another kind than the new
 * one, cannot be written over: the new file takes an address of its own and
 * the old one goes once nothing links it (replaceableObject).
 *
 * The file goes up BEFORE the rows change: an upload that fails leaves the
 * slot as it was (it used to be emptied first).
 */
export async function uploadDocumentFile(sku, documentType, file, language = null, { task = null } = {}) {
  if (!file) throw new Error('No file selected.');

  task?.step('Finding the variant family…');
  const famSkus = await getFamilySkus(sku);
  const existing = await documentSlotRows(famSkus, documentType, language);
  const kept = await replaceableObject(existing, file.name, { prefer: sku });

  task?.progress(0.2, `Uploading ${file.name}…`);
  const path = kept?.path ?? buildObjectPath(sku, file.name);
  const { error: upErr } = await supabase.storage.from(DOCS_BUCKET).upload(path, file, {
    cacheControl: DOCUMENT_CACHE_SECONDS,
    upsert: true,
    contentType: file.type || inferMimeType(file.name),
  });
  if (upErr) throw new Error(`Upload failed for ${file.name}: ${upErr.message}`);

  task?.progress(0.85, 'Saving…');
  const { data: pub } = supabase.storage.from(DOCS_BUCKET).getPublicUrl(path);
  const link = kept ? versionedUrl(kept.base) : pub.publicUrl;
  await deleteMediaRows(existing);
  const orders = await nextDisplayOrders(famSkus);

  const { data, error } = await supabase
    .from('product_media')
    .insert(
      famSkus.map((s) => ({
        sku: s,
        media_type: 'document',
        document_type: documentType,
        language,
        storage_path: link,
        file_name: file.name,
        file_size_bytes: file.size ?? null,
        mime_type: file.type || inferMimeType(file.name),
        is_primary: false,
        display_order: orders.get(s) ?? 0,
      })),
    )
    .select();

  if (error) throw error;
  // What the slot held and no longer uses: the file just written over is
  // linked again by the new rows and stays.
  await deleteStorageObjectsIfUnreferenced(existing.map((e) => e.storage_path));

  logActivity({
    action: 'media',
    entityType: 'media',
    entityId: sku,
    target: 'pim',
    summary: `Uploaded ${documentType} document to ${sku}${famSkus.length > 1 ? ` (shared with ${famSkus.length - 1} family variant(s))` : ''}${existing.length ? (kept ? ' — replaced, its link is the same' : ' — replaced, under a new link') : ''}`,
    metadata: { documentType, language, sharedWith: famSkus.filter((s) => s !== sku), replaced: existing.length > 0, sameLink: Boolean(kept) },
  });
  // The store pages link a document by its file: they take the new one.
  storeDocumentsChanged(famSkus);
  return data.find((r) => r.sku === sku) ?? data[0];
}

/**
 * Add a document by pasting a URL directly (any externally hosted file).
 * Family-shared like uploads: registered on every variant, replacing whatever
 * occupied the same (type, language) slot.
 */
export async function addDocumentByUrl(sku, documentType, url, fileName = null, language = null) {
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error('Please paste a valid URL (must start with http:// or https://).');
  }

  const famSkus = await getFamilySkus(sku);
  await clearDocumentSlot(famSkus, documentType, language);
  const orders = await nextDisplayOrders(famSkus);

  const inferredName =
    fileName?.trim() ||
    decodeURIComponent(trimmed.split('/').pop()?.split('?')[0] ?? '') ||
    'document';

  const { data, error } = await supabase
    .from('product_media')
    .insert(
      famSkus.map((s) => ({
        sku: s,
        media_type: 'document',
        document_type: documentType,
        language,
        storage_path: trimmed,
        file_name: inferredName,
        mime_type: inferMimeType(inferredName),
        is_primary: false,
        display_order: orders.get(s) ?? 0,
      })),
    )
    .select();

  if (error) throw error;

  logActivity({
    action: 'media',
    entityType: 'media',
    entityId: sku,
    summary: `Added ${documentType} document to ${sku} (by URL)${famSkus.length > 1 ? ` — shared with ${famSkus.length - 1} family variant(s)` : ''}`,
    metadata: { documentType, language, sharedWith: famSkus.filter((s) => s !== sku) },
  });
  storeDocumentsChanged(famSkus);
  return data.find((r) => r.sku === sku) ?? data[0];
}

/**
 * Update the language tag of a single media item
 * ('en' | 'en_fr' | 'en_es' | null=Universal).
 */
export async function setMediaLanguage(mediaId, language) {
  const { error } = await supabase
    .from('product_media')
    .update({ language })
    .eq('id', mediaId);
  if (error) throw error;
}

/**
 * Toggle an image as the product's SinksDirect main — the gray-background
 * hero shown FIRST on the SinksDirect (Wix) site only. is_primary stays the
 * marketplace main (white background) used by every other channel/export.
 * Passing the current SinksDirect main unsets it.
 */
export async function setSinksDirectMain(sku, mediaId, { unset = false } = {}) {
  const { error: clearError } = await supabase
    .from('product_media')
    .update({ image_role: null })
    .eq('sku', sku)
    .eq('image_role', 'sinksdirect_main');
  if (clearError) throw clearError;

  if (!unset) {
    const { error } = await supabase
      .from('product_media')
      .update({ image_role: 'sinksdirect_main', language: null })
      .eq('id', mediaId);
    if (error) throw error;
  }

  logActivity({
    action: 'media',
    entityType: 'media',
    entityId: sku,
    summary: unset
      ? `Cleared SinksDirect main image for ${sku}`
      : `Set SinksDirect main image for ${sku}`,
    metadata: { mediaId },
  });
}

export async function setPrimaryMedia(sku, mediaId) {
  const { error: clearError } = await supabase
    .from('product_media')
    .update({ is_primary: false })
    .eq('sku', sku)
    .eq('is_primary', true);

  if (clearError) throw clearError;

  // The main is language-neutral: it leads EVERY language set, so it drops
  // whatever language tag it carried.
  const { error } = await supabase
    .from('product_media')
    .update({ is_primary: true, language: null })
    .eq('id', mediaId);

  if (error) throw error;

  logActivity({
    action: 'media',
    entityType: 'media',
    entityId: sku,
    summary: `Set primary image for ${sku}`,
    metadata: { mediaId },
  });
  // The new main image becomes the product's picture in Odoo (user, 2026-11-11).
  sendToOdoo([sku], { fields: ['image'] });
}

/**
 * Remove a media item. Videos and documents are family-shared, so removing
 * one removes it from every variant of the family; images only from their own
 * product. The Storage file is deleted once nothing references it anymore —
 * externally hosted files (e.g. videos linked by URL) are never touched.
 */
export async function removeMedia(media) {
  let removedCount = 1;
  // The products whose store pages listed this document.
  let documentSkus = media.media_type === 'document' && media.sku ? [media.sku] : [];
  if (isFamilyShared(media.media_type) && media.sku && media.storage_path) {
    const famSkus = await getFamilySkus(media.sku);
    if (documentSkus.length) documentSkus = famSkus;
    const { data: removed, error } = await supabase
      .from('product_media')
      .delete()
      .eq('storage_path', media.storage_path)
      .in('sku', famSkus)
      .select('id');
    if (error) throw error;
    removedCount = removed?.length ?? 0;
    // Safety net: if the shared match somehow missed the row itself, fall
    // back to deleting it by id so the user's action always lands.
    if (!removed?.some((r) => r.id === media.id)) {
      await supabase.from('product_media').delete().eq('id', media.id);
    }
  } else {
    const { error } = await supabase
      .from('product_media')
      .delete()
      .eq('id', media.id);
    if (error) throw error;
  }

  await deleteStorageObjectsIfUnreferenced([media.storage_path]);
  storeDocumentsChanged(documentSkus);

  logActivity({
    action: 'media',
    entityType: 'media',
    entityId: media.sku ?? null,
    summary: `Removed media${media.file_name ? ` "${media.file_name}"` : ''}${media.sku ? ` from ${media.sku}` : ''}${removedCount > 1 ? ` and ${removedCount - 1} family variant(s)` : ''}`,
    metadata: { mediaId: media.id, removedRows: removedCount, deletedFile: isSupabaseStored(media.storage_path) },
  });
}

/**
 * Best-effort delete of the underlying Storage files for the given paths.
 * Skips external URLs. Groups by bucket. Never throws — a storage hiccup must
 * not block the row deletion the user already confirmed. Also used by product
 * deletion to clean up everything a product hosted.
 */
export async function deleteStorageObjects(storagePaths) {
  const byBucket = new Map();
  const add = (bucket, path) => {
    if (!byBucket.has(bucket)) byBucket.set(bucket, []);
    byBucket.get(bucket).push(path);
  };
  for (const p of storagePaths ?? []) {
    const obj = parseStorageObject(p);
    if (!obj) continue;
    add(obj.bucket, obj.path);
    // An image's own thumbnails go with it.
    if (obj.bucket === MEDIA_BUCKET && IMAGE_EXT_RE.test(obj.path)) {
      for (const size of THUMB_SIZES) add(THUMBS_BUCKET, `${obj.path}.w${size}.webp`);
    }
  }
  for (const [bucket, paths] of byBucket) {
    try {
      await supabase.storage.from(bucket).remove(paths);
    } catch (err) {
      console.warn(`Storage cleanup failed for ${bucket}:`, err?.message ?? err);
    }
  }
}

/**
 * Delete many media rows at once. Family-shared items (videos, documents)
 * are also removed from every variant of the family. Supabase-hosted files
 * are deleted from Storage once unreferenced; external URLs are not touched.
 * `items` need at least { id, sku, media_type, storage_path }.
 */
export async function removeMediaBatch(items) {
  if (!items || items.length === 0) return;

  const shared = items.filter((m) => isFamilyShared(m.media_type) && m.sku && m.storage_path);
  const ids = items.map((m) => m.id);
  // The products whose store pages listed the documents among them.
  const documentSkus = new Set(items.filter((m) => m.media_type === 'document' && m.sku).map((m) => m.sku));
  const { error } = await supabase
    .from('product_media')
    .delete()
    .in('id', ids);
  if (error) throw error;

  if (shared.length > 0) {
    // All items come from one product page, so one family lookup covers them.
    const famSkus = await getFamilySkus(shared[0].sku);
    const { error: famErr } = await supabase
      .from('product_media')
      .delete()
      .in('storage_path', shared.map((m) => m.storage_path))
      .in('sku', famSkus);
    if (famErr) throw famErr;
    if (shared.some((m) => m.media_type === 'document')) for (const s of famSkus) documentSkus.add(s);
  }

  await deleteStorageObjectsIfUnreferenced(items.map((m) => m.storage_path));
  storeDocumentsChanged([...documentSkus]);

  const deletedFiles = items.filter((m) => isSupabaseStored(m.storage_path)).length;
  logActivity({
    action: 'media',
    entityType: 'media',
    summary: `Removed ${ids.length} media file(s)${shared.length ? ` (${shared.length} shared with the variant family)` : ''}`,
    metadata: { count: ids.length, deletedFiles, sharedRemoved: shared.length },
  });
}

/**
 * Persist a new ordering. `orderedIds` is the desired sequence; row N gets
 * display_order = N. Runs updates in parallel — fine for <100 rows.
 */
export async function reorderMedia(orderedIds) {
  if (!orderedIds || orderedIds.length === 0) return;
  const results = await Promise.all(
    orderedIds.map((id, index) =>
      supabase
        .from('product_media')
        .update({ display_order: index })
        .eq('id', id),
    ),
  );
  const failed = results.find((r) => r.error);
  if (failed?.error) throw failed.error;
}