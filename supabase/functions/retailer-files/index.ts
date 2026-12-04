// The retailers' product files (user, 2026-12-03: an Excel "que se le da a los
// retailers small para que listen nuestros productos", kept in step with the
// PIM by itself — "link fijo que se actualiza solo").
//
// A run reads the PIM's products and their media, writes ONE country's
// workbook (Canada in CAD, the USA in USD) and puts it over the file of the
// same name in the public bucket `retailer-files`. The address of a file never
// changes, so the link handed to a retailer always downloads the PIM as it was
// the last time this ran:
//   https://pim-stylish.vercel.app/retailers/<file>   (vercel.json sends it to the bucket)
//
// What a file holds is _shared/retailerSheet.js (only MAP and MSRP, never a
// cost; the Ready to Sell products with a MAP in that currency); its look is
// the PIM Excel's own writer, _shared/sectionedXlsx.js.
//
// Who calls it, once per country:
//   - the crons `retailer-files-live-ca` and `-us` ({ cron: true, market,
//     ifChanged: true }), every 5 minutes: a file follows the PIM (user,
//     2026-12-04: "cada vez que se aplica un cambio en PIM, que de una vez esa
//     información se actualice allí también"). See "Following the PIM" below;
//   - the crons `retailer-files-nightly-ca` and `-us` ({ cron: true, market }),
//     once a night, two minutes apart: the file is written whatever changed;
//   - Settings → Retailer files → "Update the files now" — a signed-in admin
//     or editor.
//
// Following the PIM. The database counts every change to a product or to its
// media (app_settings 'retailer_files_changed' = { n, at }, kept by triggers:
// migration 20261204_retailer_files_live.sql). A call with `ifChanged`:
//   - ends after one small read when the file already covers that count;
//   - waits for the next call while the last change is under 45 seconds old
//     (an import, several uploads in a row: one write once they settle);
//   - else reads the PIM and builds the sheets — and writes the file only when
//     what the sheets hold differs from the file in the bucket (`hash`). A
//     change that shows in no file (a product that is not Ready to Sell, a
//     field no sheet has) rewrites nothing.
// Either way the file notes the count it covers (`change`), read BEFORE the
// products: a change that lands while a file is built is taken by the next call.
//
// One country a call: both in one run went past the function's resources (the
// first real run, 2026-12-03, wrote Canada's file and was cut on the USA's).
//
// A file is never replaced by a worse one: a run that reads no product, or
// under half of the products the file held, changes nothing and says why.
//
// Auth: x-cron-secret, a service-role bearer, or a signed-in admin / editor.
// Body: { market: "ca" | "us", ifChanged?: true, dryRun?: true, force?: true }
// — a dry run builds the workbook and writes nothing (no file, no report);
// `force` replaces a file even by one with under half its products.
// The last run is app_settings 'retailer_files'.
//
// Shared files to upload with it: _shared/serviceRole.ts,
// _shared/sectionedXlsx.js, _shared/retailerSheet.js, _shared/categories.js,
// _shared/wixDocuments.js, _shared/wixSectionOrder.js. verify_jwt off.

import JSZip from "https://esm.sh/jszip@3.10.1";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { isServiceRole } from "../_shared/serviceRole.ts";
import { buildWorkbook } from "../_shared/sectionedXlsx.js";
import {
  RETAILER_BUCKET,
  RETAILER_MARKETS,
  RETAILER_MEDIA_COLUMNS,
  RETAILER_PRODUCT_COLUMNS,
  retailerLink,
  retailerWorkbook,
} from "../_shared/retailerSheet.js";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? "";

const SETTING = "retailer_files";
// The count of changes to products and their media, kept by the database.
const CHANGED = "retailer_files_changed";
// A change this recent may be one of a series: the file waits for the next call.
const SETTLE_MS = 45_000;
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
// How long a browser may keep its copy of a file before asking again.
const CACHE_SECONDS = "300";
const PAGE = 1000; // the API hands over at most 1,000 rows a request

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const restHeaders = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" };
async function restGet<T>(path: string): Promise<T> {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers: restHeaders });
  if (!r.ok) throw new Error(`Read ${path.split("?")[0]} failed: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return await r.json() as T;
}
/** Every row of a read, a page at a time (the order must tell every row apart). */
async function restAll<T>(path: string): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers: { ...restHeaders, Range: `${from}-${from + PAGE - 1}` } });
    if (!r.ok) throw new Error(`Read ${path.split("?")[0]} failed: ${r.status} ${(await r.text()).slice(0, 200)}`);
    const page = await r.json() as T[];
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}
async function restWrite(method: string, path: string, body?: unknown, prefer = "return=minimal"): Promise<void> {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { method, headers: { ...restHeaders, Prefer: prefer }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!r.ok) throw new Error(`Write ${path.split("?")[0]} failed: ${r.status} ${(await r.text()).slice(0, 200)}`);
}

type Actor = { kind: "cron" | "service" | "user"; id?: string; email?: string | null; name?: string | null };

/** Who is calling: the cron, the service role, or a signed-in admin / editor. */
async function callerOf(req: Request): Promise<Actor | null> {
  const cronSecret = Deno.env.get("CRON_SECRET");
  if (cronSecret && req.headers.get("x-cron-secret") === cronSecret) return { kind: "cron" };
  const auth = req.headers.get("authorization") ?? "";
  const bearer = auth.replace(/^Bearer\s+/i, "").trim();
  if (!bearer) return null;
  if (await isServiceRole(SUPABASE_URL, bearer, SERVICE_KEY)) return { kind: "service" };
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: ANON_KEY || SERVICE_KEY, Authorization: `Bearer ${bearer}` } });
  const id = r.ok ? (await r.json())?.id : null;
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const profile = (await restGet<Array<{ role: string | null; email: string | null; full_name: string | null }>>(`profiles?select=role,email,full_name&id=eq.${id}`))[0];
  if (profile?.role !== "admin" && profile?.role !== "editor") return null;
  return { kind: "user", id, email: profile.email, name: profile.full_name };
}

type Market = "ca" | "us";
type FileReport = {
  file: string;
  link: string;
  products?: number;
  bytes?: number;
  sheets?: Array<{ name: string; products: number; columns: number }>;
  noPrice?: string[];
  at?: string; // when the file now in the bucket was written
  hash?: string; // what its sheets hold, to tell a change that shows in the file from one that does not
  change?: number; // the count of changes to the PIM this file covers
  error?: string; // why this run did not replace it
};
type Report = { at: string; by: string; ok: boolean; files: Partial<Record<Market, FileReport>> };
type Change = { n?: number; at?: string } | null;

/** The last run and the database's count of changes, in one read. */
async function readState(): Promise<{ previous: Report | null; change: Change }> {
  const rows = await restGet<Array<{ key: string; value: unknown }>>(`app_settings?select=key,value&key=in.(${SETTING},${CHANGED})`);
  const of = (key: string) => rows.find((r) => r.key === key)?.value ?? null;
  return { previous: of(SETTING) as Report | null, change: of(CHANGED) as Change };
}

/** What a file's product sheets hold, as one short text: the same rows give the same text. */
async function contentHash(pages: unknown): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(pages)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const actor = await callerOf(req);
    if (!actor) return json({ error: "Sign in as an admin or an editor first." }, 401);

    const body = await req.json().catch(() => ({}));
    const dryRun = body.dryRun === true;
    const market = String(body.market ?? "") as Market;
    if (!RETAILER_MARKETS[market]) return json({ error: 'Say which file: "market" is "ca" or "us".' }, 400);

    const ifChanged = body.ifChanged === true;

    // The count is read before the products: what changes meanwhile is the next call's.
    const { previous, change } = await readState();
    const changeNo = Number(change?.n) || 0;
    const held = previous?.files?.[market];
    if (ifChanged) {
      if (held?.at && Number(held.change ?? -1) >= changeNo) return json({ ok: true, market, outcome: "unchanged", change: changeNo });
      const age = change?.at ? Date.now() - Date.parse(change.at) : Infinity;
      if (age < SETTLE_MS) return json({ ok: true, market, outcome: "waiting", change: changeNo });
    }

    // The products and everything linked to them, read whole.
    const products = await restAll<Record<string, unknown>>(
      `products?select=${RETAILER_PRODUCT_COLUMNS}&workflow_status=eq.ready_to_sell&order=sku.asc`,
    );
    const media = await restAll<{ sku: string }>(
      // a product's media in the order they were added, as the stores read them
      `product_media?select=${RETAILER_MEDIA_COLUMNS}&media_type=in.(image,document,video)&order=sku.asc,created_at.asc,id.asc`,
    );
    const mediaBySku = new Map<string, unknown[]>();
    for (const m of media) (mediaBySku.get(m.sku) ?? mediaBySku.set(m.sku, []).get(m.sku)!).push(m);

    const now = new Date();
    const storage = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } }).storage.from(RETAILER_BUCKET);
    let mine: FileReport;
    let written = false;
    // "written": the file was replaced · "same": its sheets hold what the file
    // in the bucket holds, so it stays · "kept": this run could not replace it.
    let outcome: "written" | "same" | "kept" = "kept";

    {
      const m = RETAILER_MARKETS[market];
      const base: FileReport = { file: m.file, link: retailerLink(market) };
      // What stays in the bucket when this run cannot replace it.
      const keep = (error: string): FileReport => ({ ...base, ...(held ?? {}), error });
      try {
        const book = retailerWorkbook({ products, mediaBySku, market, generatedAt: now });
        if (!book.products) throw new Error("The PIM returned no product for this file, so the one before stays.");
        if (held?.products && book.products < held.products / 2 && body.force !== true) {
          throw new Error(`Only ${book.products} products were read where the file holds ${held.products}, so the one before stays.`);
        }
        // Every sheet but "About this file", which says the day it was written.
        const hash = await contentHash(book.sheets.slice(1));
        if (ifChanged && held?.at && held.hash === hash) {
          // The change shows in no sheet: the file in the bucket is already right.
          const { error: _settled, ...rest } = held;
          mine = { ...rest, change: changeNo };
          outcome = "same";
        } else {
          const bytes = await buildWorkbook(JSZip, book.sheets, { output: "uint8array" }) as Uint8Array;
          const report: FileReport = {
            ...base,
            products: book.products,
            bytes: bytes.length,
            sheets: book.bySheet,
            noPrice: book.leftOut.noPrice,
            at: now.toISOString(),
            hash,
            change: changeNo,
          };
          if (!dryRun) {
            const { error } = await storage.upload(m.file, bytes, { contentType: XLSX, upsert: true, cacheControl: CACHE_SECONDS });
            if (error) throw new Error(`The file could not be saved: ${error.message}`);
            written = true;
          }
          mine = report;
          outcome = "written";
        }
      } catch (err) {
        mine = keep((err as Error).message.slice(0, 300));
      }
    }

    // The two countries share one report: the other one's entry is read again
    // right before the write, so a run of its own that ended meanwhile is kept.
    const latest = dryRun ? previous : (await readState()).previous;
    const files: Partial<Record<Market, FileReport>> = { ...(latest?.files ?? {}), [market]: mine };
    const ok = (Object.keys(RETAILER_MARKETS) as Market[]).every((m) => !files[m]?.error);
    // A file that stays is no new run: the report keeps who wrote the files last, and when.
    const report: Report = outcome === "same" && latest
      ? { ...latest, ok, files }
      : { at: now.toISOString(), by: actor.kind === "user" ? (actor.email ?? "a person") : actor.kind, ok, files };
    if (dryRun) return json({ ...report, dryRun: true, outcome });

    await restWrite("POST", "app_settings?on_conflict=key", { key: SETTING, value: report, updated_at: now.toISOString() }, "resolution=merge-duplicates,return=minimal");

    // The crons' runs say nothing in the Activity Log; a person's own does.
    if (actor.kind === "user" && written) {
      await restWrite("POST", "audit_log", {
        actor_id: actor.id,
        actor_email: actor.email,
        actor_name: actor.name,
        action: "export",
        entity_type: "setting",
        entity_id: "retailer_files",
        target: "pim",
        summary: `Updated the retailers' product file for ${RETAILER_MARKETS[market].label} (${files[market]?.products} products)`,
        metadata: { market, file: files[market]?.file, products: files[market]?.products, bytes: files[market]?.bytes },
      }).catch((err) => console.error("[retailer-files] activity log failed:", (err as Error).message));
    }
    return json({ ...report, outcome });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[retailer-files] FAILED:", message);
    return json({ error: message }, 500);
  }
});
