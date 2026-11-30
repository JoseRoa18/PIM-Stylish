// The documents section of the Wix store pages follows the PIM's documents by
// itself (user, 2026-11-30: "Que el PIM actualice las tiendas" — that morning
// the spec sheets of the S-832 were replaced in the PIM, a replaced file is
// deleted, and eleven store pages kept linking the file that was gone until
// somebody pushed the product again).
//
// When a document is added, replaced, removed or given another language in
// the PIM, the product waits in `wix_documents_queue` (a trigger on
// product_media writes it, whoever made the change). A run takes each waiting
// product, reads its page on every Wix store it is on and, where the page's
// documents section does not hold exactly the PIM's links, writes that section
// — and only that one: the rest of the page is read from Wix and sent back as
// it is (_shared/wixDocuments.js, the product push's own rule).
//
// Who calls it:
//   - the app, right after a document change, for the products it touched
//     ({ skus }) — a signed-in admin or editor;
//   - the cron `wix-documents-sync` every 5 minutes ({ cron: true }), for
//     what is still waiting: a change made outside the app, a tab that was
//     closed, a page Wix or the clock put off, a refusal to try again.
//
// Wix lets about 30 changes through and then asks to wait about a minute: a
// run stops there and the next one goes on.
//
// Auth: x-cron-secret, a service-role bearer, or a signed-in admin / editor.
// Body: { skus?: string[] (≤ 60), cron?: true, dryRun?: true } — a dry run
// reads the pages and writes nothing, to Wix or to the PIM.
// The switch is app_settings 'wix_documents_sync' ({ enabled: false } = off;
// on unless set). The last run that changed or failed something is
// app_settings 'wix_documents_sync_run'.
//
// Shared files to upload with it: _shared/serviceRole.ts, _shared/wixSites.ts,
// _shared/wixDocuments.js, _shared/wixSectionOrder.js. verify_jwt off.

import { isServiceRole } from "../_shared/serviceRole.ts";
import { siteSells, WIX_SITES, type WixSite } from "../_shared/wixSites.ts";
import { withDocumentsSection } from "../_shared/wixDocuments.js";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? "";

const RUN_BUDGET_MS = 100_000;
const WIX_CALL_TIMEOUT_MS = 20_000;
const WORKERS = 3;
const MAX_SKUS = 60; // products a call may name
const QUEUE_BATCH = 40; // waiting products a cron run takes
// A product waits this long after its last document change before the cron
// takes it: a person uploading three files in a row gets one write, and the
// app's own call (made seconds after the change) goes first.
const SETTLE_MS = 90_000;
const RETRY_BASE_MS = 5 * 60_000;
const RETRY_MAX_MS = 12 * 3_600_000;
const SETTING = "wix_documents_sync";
const RUN_KEY = "wix_documents_sync_run";

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const inList = (values: string[]) => `in.(${values.map((v) => `"${v.replace(/"/g, '\\"')}"`).join(",")})`;
function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

const restHeaders = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" };
async function restGet<T>(path: string): Promise<T> {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers: restHeaders });
  if (!r.ok) throw new Error(`Read ${path.split("?")[0]} failed: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return await r.json() as T;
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

type Section = { title: string; description: string };
type Link = { label: string; url: string };
type Status = "published" | "would_change" | "up_to_date" | "not_linked" | "not_found" | "kept" | "later" | "error";
type Page = { sku: string; site: string; label: string; status: Status; before?: Link[]; after?: Link[]; error?: string };
type Queued = { sku: string; queued_at: string; attempts: number | null };
type Product = { sku: string; brand: string | null; attributes: Record<string, unknown> | null; wix_product_id: string | null };
type Doc = { sku: string; media_type: string; document_type: string | null; storage_path: string | null; language: string | null };

const wixHeaders = (site: WixSite) => ({ Authorization: Deno.env.get("WIX_API_KEY")!, "wix-site-id": site.siteId, "Content-Type": "application/json" });
const saysWait = (status: number, text: string) => status === 429 || /retry after|rate limit|too many requests/i.test(text);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const actor = await callerOf(req);
    if (!actor) return json({ error: "Sign in as an admin or an editor first." }, 401);
    if (!Deno.env.get("WIX_API_KEY")) return json({ error: "Missing WIX_API_KEY secret." }, 500);

    const body = await req.json().catch(() => ({}));
    const dryRun = body.dryRun === true;
    const asked: string[] | null = Array.isArray(body.skus)
      ? [...new Set((body.skus as unknown[]).map((s) => String(s ?? "").trim()).filter(Boolean))].slice(0, MAX_SKUS)
      : null;

    const setting = (await restGet<Array<{ value: { enabled?: boolean } | null }>>(`app_settings?select=value&key=eq.${SETTING}`))[0]?.value;
    if (setting?.enabled === false && !dryRun) return json({ skipped: "The stores' document links are not updated by the PIM: the switch is off." });

    // What waits: the products named, or the queue's own (settled, and due).
    const now = Date.now();
    const queued = asked
      ? (asked.length ? await restGet<Queued[]>(`wix_documents_queue?select=sku,queued_at,attempts&sku=${inList(asked)}`) : [])
      : await restGet<Queued[]>(
        `wix_documents_queue?select=sku,queued_at,attempts&queued_at=lt.${new Date(now - SETTLE_MS).toISOString()}` +
          `&or=(next_try_at.is.null,next_try_at.lte.${new Date(now).toISOString()})&order=queued_at.asc&limit=${QUEUE_BATCH}`,
      );
    const queuedBy = new Map(queued.map((q) => [q.sku, q]));
    const skus = asked ?? queued.map((q) => q.sku);
    if (!skus.length) return json({ nothing_to_do: true, pages: [] });

    const products = new Map<string, Product>();
    const docs = new Map<string, Doc[]>();
    const links = new Map<string, string>(); // site|sku → Wix product id
    for (const part of chunk(skus, 30)) {
      const [ps, ds, ls] = await Promise.all([
        restGet<Product[]>(`products?select=sku,brand,attributes,wix_product_id&sku=${inList(part)}`),
        restGet<Doc[]>(`product_media?select=sku,media_type,document_type,storage_path,language&media_type=eq.document&sku=${inList(part)}&order=created_at.asc,id.asc&limit=1000`),
        restGet<{ site: string; sku: string; wix_product_id: string }[]>(`wix_links?select=site,sku,wix_product_id&sku=${inList(part)}&limit=1000`),
      ]);
      for (const p of ps) products.set(p.sku, p);
      for (const d of ds) (docs.get(d.sku) ?? docs.set(d.sku, []).get(d.sku)!).push(d);
      for (const l of ls) if (l.wix_product_id) links.set(`${l.site}|${l.sku}`, l.wix_product_id);
    }

    const pages: Page[] = [];
    const jobs: { sku: string; site: WixSite; id: string }[] = [];
    const gone: string[] = [];
    for (const sku of skus) {
      const product = products.get(sku);
      if (!product) { gone.push(sku); continue; } // deleted since it was queued
      for (const site of Object.values(WIX_SITES)) {
        if (!siteSells(site, product.brand)) continue; // Azuni only on its store, Stylish never there
        const id = links.get(`${site.key}|${sku}`) ?? (site.legacyColumns ? product.wix_product_id : null);
        if (!id) { pages.push({ sku, site: site.key, label: site.label, status: "not_linked" }); continue; }
        jobs.push({ sku, site, id });
      }
    }

    const deadline = now + RUN_BUDGET_MS;
    let wixSaysWait = false;
    let next = 0;
    async function one(job: { sku: string; site: WixSite; id: string }): Promise<Page> {
      const base = { sku: job.sku, site: job.site.key, label: job.site.label };
      if (wixSaysWait || Date.now() + WIX_CALL_TIMEOUT_MS > deadline) return { ...base, status: "later" };
      try {
        const url = `https://www.wixapis.com/stores/v1/products/${job.id}`;
        const g = await fetch(url, { headers: wixHeaders(job.site), signal: AbortSignal.timeout(WIX_CALL_TIMEOUT_MS) });
        if (g.status === 404) return { ...base, status: "not_found" }; // the link points at a product the store no longer has
        if (!g.ok) {
          const text = await g.text();
          if (saysWait(g.status, text)) { wixSaysWait = true; return { ...base, status: "later" }; }
          throw new Error(`Wix read ${g.status}: ${text.slice(0, 120)}`);
        }
        const live = ((await g.json()).product?.additionalInfoSections ?? []) as Array<{ title?: string; description?: string }>;
        const current: Section[] = live.map((s) => ({ title: s.title ?? "", description: s.description ?? "" }));
        const want = withDocumentsSection(current, products.get(job.sku), docs.get(job.sku) ?? [], job.site.key);
        if (!want.changed) return { ...base, status: "up_to_date" };
        const change = { before: want.before as Link[], after: want.after as Link[] };
        // Wix ignores an empty list: a page whose only section is the
        // documents one keeps it when the PIM has no document left.
        if (!want.sections.length) return { ...base, status: "kept", ...change };
        if (dryRun) return { ...base, status: "would_change", ...change };
        if (wixSaysWait) return { ...base, status: "later" };
        const p = await fetch(url, {
          method: "PATCH", headers: wixHeaders(job.site),
          body: JSON.stringify({ product: { additionalInfoSections: (want.sections as Section[]).map((s) => ({ title: s.title, description: s.description })) } }),
          signal: AbortSignal.timeout(WIX_CALL_TIMEOUT_MS),
        });
        if (!p.ok) {
          const text = await p.text();
          if (saysWait(p.status, text)) { wixSaysWait = true; return { ...base, status: "later" }; }
          throw new Error(`Wix write ${p.status}: ${text.slice(0, 120)}`);
        }
        await p.body?.cancel();
        return { ...base, status: "published", ...change };
      } catch (err) {
        return { ...base, status: "error", error: (err as Error).message.slice(0, 200) };
      }
    }
    const worker = async () => {
      while (next < jobs.length) {
        const job = jobs[next++];
        pages.push(await one(job));
        if (!wixSaysWait) await sleep(150);
      }
    };
    await Promise.all(Array.from({ length: Math.min(WORKERS, jobs.length) }, worker));

    // The queue: a product whose pages are all settled leaves it — unless a
    // newer change came in while this run worked (its queued_at moved); one a
    // page of which was put off stays as it is; one that failed is tried
    // again later, each time further apart.
    const count = (status: Status) => pages.filter((p) => p.status === status).length;
    if (!dryRun) {
      for (const sku of gone) await restWrite("DELETE", `wix_documents_queue?sku=eq.${encodeURIComponent(sku)}`);
      for (const sku of skus) {
        if (gone.includes(sku)) continue;
        const mine = pages.filter((p) => p.sku === sku);
        const row = queuedBy.get(sku);
        const failed = mine.find((p) => p.status === "error");
        if (failed) {
          const attempts = (row?.attempts ?? 0) + 1;
          const wait = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (attempts - 1));
          const patch = { attempts, next_try_at: new Date(Date.now() + wait).toISOString(), note: `${failed.label}: ${failed.error}` };
          if (row) await restWrite("PATCH", `wix_documents_queue?sku=eq.${encodeURIComponent(sku)}`, patch);
          else await restWrite("POST", "wix_documents_queue?on_conflict=sku", { sku, ...patch }, "resolution=merge-duplicates,return=minimal");
        } else if (mine.some((p) => p.status === "later")) {
          if (!row) await restWrite("POST", "wix_documents_queue?on_conflict=sku", { sku }, "resolution=ignore-duplicates,return=minimal");
        } else if (row) {
          await restWrite("DELETE", `wix_documents_queue?sku=eq.${encodeURIComponent(sku)}&queued_at=eq.${encodeURIComponent(row.queued_at)}`);
        }
      }
    }

    const report = {
      at: new Date().toISOString(),
      by: actor.kind === "user" ? (actor.email ?? "a person") : actor.kind,
      dryRun,
      products: skus.length,
      published: count("published"),
      would_change: count("would_change"),
      up_to_date: count("up_to_date"),
      later: count("later"),
      failed: count("error"),
      pages,
    };

    const written = pages.filter((p) => p.status === "published");
    if (!dryRun && (written.length || report.failed)) {
      await restWrite("POST", "app_settings?on_conflict=key", { key: RUN_KEY, value: report, updated_at: report.at }, "resolution=merge-duplicates,return=minimal")
        .catch((err) => console.error("[wix-documents-sync] run report failed:", (err as Error).message));
    }
    if (written.length) {
      const names = [...new Set(written.map((p) => p.sku))];
      const stores = [...new Set(written.map((p) => p.label))];
      await restWrite("POST", "audit_log", {
        actor_id: actor.kind === "user" ? actor.id : null,
        actor_email: actor.kind === "user" ? actor.email : null,
        actor_name: actor.kind === "user" ? actor.name : "PIM (document links)",
        action: "push",
        entity_type: "product",
        entity_id: names.length === 1 ? names[0] : `${names.length} products`,
        target: "wix",
        summary: `Updated the document links of ${names.length <= 6 ? names.join(", ") : `${names.length} products`} on ${stores.join(", ")} after a document change in the PIM (${written.length} store page${written.length === 1 ? "" : "s"}; only the documents section)`,
        metadata: { pages: written.map(({ sku, site, before, after }) => ({ sku, site, before, after })), only: ["additionalInfoSections"] },
      }).catch((err) => console.error("[wix-documents-sync] activity log failed:", (err as Error).message));
    }
    return json(report);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[wix-documents-sync] FAILED:", message);
    return json({ error: message }, 500);
  }
});
