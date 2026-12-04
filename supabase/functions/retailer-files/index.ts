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
//   - the crons `retailer-files-nightly-ca` and `-us` ({ cron: true, market }),
//     once a night, two minutes apart;
//   - Settings → Retailer files → "Update the files now" — a signed-in admin
//     or editor.
//
// One country a call: both in one run went past the function's resources (the
// first real run, 2026-12-03, wrote Canada's file and was cut on the USA's).
//
// A file is never replaced by a worse one: a run that reads no product, or
// under half of the products the file held, changes nothing and says why.
//
// Auth: x-cron-secret, a service-role bearer, or a signed-in admin / editor.
// Body: { market: "ca" | "us", dryRun?: true } — a dry run builds the
// workbook and writes nothing (no file, no report).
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
  error?: string; // why this run did not replace it
};
type Report = { at: string; by: string; ok: boolean; files: Partial<Record<Market, FileReport>> };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const actor = await callerOf(req);
    if (!actor) return json({ error: "Sign in as an admin or an editor first." }, 401);

    const body = await req.json().catch(() => ({}));
    const dryRun = body.dryRun === true;
    const market = String(body.market ?? "") as Market;
    if (!RETAILER_MARKETS[market]) return json({ error: 'Say which file: "market" is "ca" or "us".' }, 400);

    const previous = (await restGet<Array<{ value: Report | null }>>(`app_settings?select=value&key=eq.${SETTING}`))[0]?.value ?? null;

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
    const files: Partial<Record<Market, FileReport>> = { ...(previous?.files ?? {}) };
    let written = false;

    {
      const m = RETAILER_MARKETS[market];
      const held = previous?.files?.[market];
      const base: FileReport = { file: m.file, link: retailerLink(market) };
      // What stays in the bucket when this run cannot replace it.
      const keep = (error: string): FileReport => ({ ...base, ...(held ?? {}), error });
      try {
        const book = retailerWorkbook({ products, mediaBySku, market, generatedAt: now });
        if (!book.products) throw new Error("The PIM returned no product for this file, so the one before stays.");
        if (held?.products && book.products < held.products / 2 && body.force !== true) {
          throw new Error(`Only ${book.products} products were read where the file holds ${held.products}, so the one before stays.`);
        }
        const bytes = await buildWorkbook(JSZip, book.sheets, { output: "uint8array" }) as Uint8Array;
        const report: FileReport = {
          ...base,
          products: book.products,
          bytes: bytes.length,
          sheets: book.bySheet,
          noPrice: book.leftOut.noPrice,
          at: now.toISOString(),
        };
        if (!dryRun) {
          const { error } = await storage.upload(m.file, bytes, { contentType: XLSX, upsert: true, cacheControl: CACHE_SECONDS });
          if (error) throw new Error(`The file could not be saved: ${error.message}`);
          written = true;
        }
        files[market] = report;
      } catch (err) {
        files[market] = keep((err as Error).message.slice(0, 300));
      }
    }

    const report: Report = {
      at: now.toISOString(),
      by: actor.kind === "user" ? (actor.email ?? "a person") : actor.kind,
      ok: (Object.keys(RETAILER_MARKETS) as Market[]).every((m) => !files[m]?.error),
      files,
    };
    if (dryRun) return json({ ...report, dryRun: true });

    await restWrite("POST", "app_settings?on_conflict=key", { key: SETTING, value: report, updated_at: report.at }, "resolution=merge-duplicates,return=minimal");

    // The nightly run says nothing in the Activity Log; a person's own does.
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
    return json(report);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[retailer-files] FAILED:", message);
    return json({ error: message }, 500);
  }
});
