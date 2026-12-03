// Stylish PIM → Wayfair: push spec attributes (the "Specifications" cells)
// for ANY Wayfair class via updateMarketSpecificCatalogItems.
//
// How it works:
//   1. Reads the product from the PIM (columns + attributes JSONB).
//   2. Reads the item's current attributes from Wayfair (supplierCatalogItems),
//      which yields the class, the attributeId for every attribute title, and
//      the currently chosen values.
//   3. Walks the item's OWN attribute titles and resolves each against the
//      rules below (exact titles first, then patterns) — so every class
//      (kitchen sinks, bathroom sinks, faucets, cutting boards, strainers…)
//      maps exactly the attributes it carries, and attributeIds come from the
//      live item — no hardcoded IDs, Wayfair renumbering can't break us.
//      Only what Wayfair ASKS for that class is compared and sent: an attribute
//      the listing carries that is no question of its class (`notAsked`) is
//      left as Wayfair has it.
//   4. Returns a diff (current vs new). Unless dryRun, runs the mutation
//      (validateOnly=true by default — Wayfair validates without changing).
//
// Wayfair TAKES a request (it answers with a request id) and judges it
// afterwards, in about two seconds — and ONE refused attribute blocks the
// whole request. The request id says nothing about the outcome: read it with
// wayfair-push-content { statusRequestId }. `titles` (attribute id → title of
// what was sent) lets a reader name the attribute a problem is about.
//
// Request body: {
//   sku: string,
//   validateOnly?: boolean=true,  // passed to the Wayfair mutation
//   dryRun?: boolean=false,       // true = only compute the diff, no mutation
//   lists?: string[],             // also return Wayfair's own answers for these attribute titles
// }
//
// Required secrets: WAYFAIR_CLIENT_ID, WAYFAIR_CLIENT_SECRET,
//                   WAYFAIR_SUPPLIER_ID, WAYFAIR_ENV
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { isExcluded, excludedMessage } from "../_shared/exclusions.ts";
import { faucetIncluded } from "../_shared/includedFaucet.js";
import {
  DNA_WHEN_PIECE_INCLUDED,
  FINISH_ALIAS,
  type Product,
  type RuleCtx,
  ruleContext,
  ruleForTitle,
  shapeForms,
} from "../_shared/wayfairAttributes.ts";

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// Spec attributes are language-neutral; CA (the supplier's home market) is the
// default. US remains selectable for the wayfair.com listing.
const MARKETS: Record<string, { locale: string; country: string; brand: string }> = {
  CA: { locale: "en-CA", country: "CANADA", brand: "WAYFAIR" },
  US: { locale: "en-US", country: "UNITED_STATES", brand: "WAYFAIR" },
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// Cached per client id for the life of the warm instance. Wayfair rate-limits
// the TOKEN endpoint hard — a 317-SKU audit fetching a fresh token per call
// is what tripped "Retry after 52s", not the catalog queries themselves.
const tokenCache = new Map<string, { token: string; expiresAt: number }>();

async function getToken(clientId: string, clientSecret: string): Promise<string> {
  const hit = tokenCache.get(clientId);
  if (hit && Date.now() < hit.expiresAt) return hit.token;

  const res = await fetch("https://sso.auth.wayfair.com/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: clientSecret,
      audience: "https://api.wayfair.io",
    }),
  });
  const data = await res.json();
  if (!data.access_token) throw new Error(`Wayfair auth failed: ${JSON.stringify(data).slice(0, 200)}`);
  tokenCache.set(clientId, {
    token: data.access_token,
    // Refresh a minute early; Wayfair tokens report expires_in in seconds.
    expiresAt: Date.now() + ((data.expires_in ?? 3600) - 60) * 1000,
  });
  return data.access_token;
}

// The PIM -> attribute-title rules live in _shared/wayfairAttributes.ts (shared
// with wayfair-add-products so new listings and spec pushes never disagree).

// Attributes whose PIM value is a word a person picks or types on the product
// page (the faucet a sink comes with): sent only when Wayfair's list has it.
const OWN_LIST = new Set(["Faucet Material", "Faucet Type"]);
// What the PIM says about the faucet a sink is sold with, beyond its finish:
// no question of the Kitchen Sinks class, sent all the same for such a sink.
const FAUCET_OF_THE_SINK = new Set(["Faucet Included", "Faucet Material", "Faucet Type"]);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const body = await req.json();
    const { sku, validateOnly = true, dryRun = false, supplier = "CAN" } = body;
    if (!sku) return json({ error: "sku is required" }, 400);
    const market = body.market ?? (supplier === "USA" ? "US" : "CA");
    const MARKET = MARKETS[market];
    if (!MARKET) return json({ error: `unknown market "${market}" (use CA or US)` }, 400);

    const CLIENT_ID = supplier === "USA" ? Deno.env.get("WAYFAIR_USA_CLIENT_ID") : Deno.env.get("WAYFAIR_CLIENT_ID");
    const CLIENT_SECRET = supplier === "USA" ? Deno.env.get("WAYFAIR_USA_CLIENT_SECRET") : Deno.env.get("WAYFAIR_CLIENT_SECRET");
    const SUPPLIER_ID = supplier === "USA" ? Deno.env.get("WAYFAIR_USA_SUPPLIER_ID") : Deno.env.get("WAYFAIR_SUPPLIER_ID");
    const ENV = Deno.env.get("WAYFAIR_ENV") ?? "sandbox";
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!CLIENT_ID || !CLIENT_SECRET || !SUPPLIER_ID) {
      return json({ error: `Missing WAYFAIR_* secrets for supplier ${supplier}` }, 500);
    }

    // 1. PIM product
    const supabase = createClient(SUPABASE_URL!, SUPABASE_SERVICE_ROLE_KEY!);
    const { data: product, error: pErr } = await supabase
      .from("products")
      .select("*")
      .eq("sku", sku)
      .maybeSingle();
    if (pErr) return json({ error: `PIM read failed: ${pErr.message}` }, 500);
    if (!product) return json({ error: `Product ${sku} not found in PIM` }, 404);
    const exclusionKey = supplier === "USA" ? "wayfair_us" : "wayfair_ca";
    if (isExcluded(product, exclusionKey)) return json({ error: excludedMessage(sku, exclusionKey) }, 409);

    const endpoint = ENV === "production"
      ? "https://api.wayfair.io/v1/product-catalog-api/graphql"
      : "https://api.wayfair.io/sandbox/v1/product-catalog-api/graphql";
    const token = await getToken(CLIENT_ID, CLIENT_SECRET);
    const call = async (query: string, variables: unknown) => {
      const r = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "X-SELECTED-SUPPLIER-ID": String(SUPPLIER_ID),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ query, variables }),
      });
      return r.json();
    };

    // 2. Current Wayfair attributes for this item
    const catQ = `query($input: SupplierCatalogItemsInput!) {
      supplierCatalogItems(input: $input) {
        ... on SupplierCatalogItems {
          catalogItems {
            supplierPartNumber
            class { classId className }
            attributes {
              attribute { attributeId title }
              chosenAttributeValues { value }
            }
          }
        }
      }
    }`;
    const cat = await call(catQ, {
      input: { filter: { supplierPartNumbers: [sku] }, paginationOptions: { page: 1, pageSize: 30 } },
    });
    if (cat.errors) return json({ error: cat.errors[0]?.message, details: cat.errors }, 502);
    const item = cat.data?.supplierCatalogItems?.catalogItems?.[0];
    if (!item) return json({ error: `${sku} not found in Wayfair catalog` }, 404);

    // title → { attributeId, current[] }
    const byTitle = new Map<string, { attributeId: string; current: string[] }>();
    for (const a of item.attributes ?? []) {
      if (!a.attribute?.title) continue;
      byTitle.set(a.attribute.title, {
        attributeId: a.attribute.attributeId,
        // AttributeValue.value is itself a list → flatten to plain strings
        current: (a.chosenAttributeValues ?? []).flatMap((v: { value: string | string[] }) =>
          Array.isArray(v.value) ? v.value : [v.value]
        ),
      });
    }

    // 2b. Attributes the item has BLANK on Wayfair are not returned above, so
    // they could never be filled (B-112B: Spout Type, Handle Material…).
    // Read the class's questions (Product Addition vocabulary) and add every
    // question with a PIM rule that the item does not expose yet, with its
    // allowed answers so we never send a value outside Wayfair's list.
    // The CAN supplier answers questions only under the US market context.
    const allowed = new Map<string, string[]>(); // title → possibleAnswers
    // Wayfair's list of every question of the class, blank on the item or not:
    // read where the PIM's word and Wayfair's may be two forms of one answer.
    const answers = new Map<string, string[]>();
    // The questions whose list is CLOSED: Wayfair takes no word of our own there
    // ("Custom entries are not allowed for this field").
    const closed = new Map<string, string[]>();
    // What Wayfair asks for this kind of product TODAY: the attributes among the
    // questions of its class (required, recommended or optional), by id and by
    // title. A listing also carries attributes that are no question of its class
    // — on a kitchen sink "Number of Colanders Included", "Number of Soap
    // Dispensers Included", "Maximum Thickness - Deck", every "<piece> Included"
    // — and those are Wayfair's to keep as they are: the push sent them like the
    // rest until 2026-12-03, and offered changes on fields Wayfair does not ask
    // for (Vladimir: "Wayfair does not require any of the fields I've
    // highlighted").
    const askedIds = new Set<string>();
    const askedTitles = new Set<string>();
    let questionsRead = false;
    const classNotes: string[] = [];
    if (item.class?.classId) {
      const qr = await call(
        `query questions($request: GetProductAdditionQuestionsRequest!) {
          productAddition { questions(request: $request) {
            id displayName answerType isCustomEligible possibleAnswers { value }
            childQuestions { id displayName answerType isCustomEligible possibleAnswers { value } }
          } }
        }`,
        { request: { classId: Number(item.class.classId), marketContext: { locale: "en-US", country: "UNITED_STATES", brand: "WAYFAIR" } } },
      );
      if (qr.errors) classNotes.push(`class questions unavailable: ${qr.errors[0]?.message ?? "error"}`);
      type Q = { id: string; displayName: string; answerType: string | null; isCustomEligible?: boolean | null; possibleAnswers?: { value: string }[]; childQuestions?: Q[] };
      const flat: Q[] = [];
      for (const q of (qr.data?.productAddition?.questions ?? []) as Q[]) { flat.push(q); for (const c of q.childQuestions ?? []) flat.push(c); }
      // Safety: question ids must be the same numbering as the item's attributeIds.
      const numeric = (q: Q) => /^\d+$/.test(String(q.id)); // core::/media:: ids are not catalog attributes
      for (const q of flat) {
        if (!numeric(q) || !q.answerType) continue;
        askedIds.add(String(q.id));
        askedTitles.add(q.displayName);
      }
      questionsRead = !qr.errors && askedIds.size > 0;
      const mismatch = flat.find((q) => numeric(q) && byTitle.has(q.displayName) && byTitle.get(q.displayName)!.attributeId !== String(q.id));
      if (mismatch) classNotes.push(`question ids differ from item attribute ids ("${mismatch.displayName}") — blanks not filled`);
      else {
        let added = 0;
        for (const q of flat) {
          if (numeric(q) && q.possibleAnswers?.length) {
            answers.set(q.displayName, q.possibleAnswers.map((a) => a.value));
            if (q.isCustomEligible === false) closed.set(q.displayName, q.possibleAnswers.map((a) => a.value));
          }
          if (!q.answerType || !numeric(q) || byTitle.has(q.displayName)) continue;
          if (!ruleForTitle(q.displayName)) continue;
          byTitle.set(q.displayName, { attributeId: String(q.id), current: [] });
          if (q.possibleAnswers?.length) allowed.set(q.displayName, q.possibleAnswers.map((a) => a.value));
          added += 1;
        }
        if (added) classNotes.push(`${added} attribute(s) blank on Wayfair added from the class vocabulary`);
      }
    }
    // Without the class's questions nothing says what Wayfair asks for: nothing
    // is compared or sent on a guess. (No listing answered so in a read of all
    // 352 that day.)
    if (!questionsRead) {
      return json({
        error: `Wayfair did not return the questions of its "${item.class?.className ?? "?"}" class, so the PIM cannot tell which attributes it asks for. Try again in a moment.`,
        notes: classNotes,
      }, 502);
    }
    // The faucet a sink is sold with: the team asked for these to reach Wayfair
    // by name (user, 2026-11-27), so they go where the PIM says a faucet comes
    // with the sink, asked by the class or not.
    const namedByTheTeam = (title: string) => FAUCET_OF_THE_SINK.has(title) && faucetIncluded(product as Product);
    const asks = (title: string, attributeId: string) => askedIds.has(String(attributeId)) || askedTitles.has(title) || namedByTheTeam(title);

    // 3. Compute updates + diff — walk the item's own attribute titles so any
    // class maps exactly what it carries (exact rules first, then patterns).
    const updates: { attributeId: string; value: string[] }[] = [];
    const diff: Record<string, { current: string[] | null; new: string; changed: boolean }> = {};
    const skipped: Record<string, string> = {};
    // Wayfair attributes of the item with NO PIM rule (reported, never touched).
    const unmapped: Record<string, string[]> = {};
    // Attributes the PIM has a rule for and Wayfair does not ask for on this
    // class (reported with what the listing holds, never compared or sent).
    const notAsked: Record<string, string[]> = {};
    // Case-insensitive; Wayfair spells Centre/Center per locale on the same item.
    const canon = (v: string) => v.trim().toLowerCase().replace(/\bcentre\b/g, "center");
    // The same word in Wayfair's two spellings: its lists are read in US English,
    // its Canadian listings hold "Grey", "Moulded", "Colour".
    const plain = (v: string) => canon(v).replace(/grey/g, "gray").replace(/mould/g, "mold").replace(/colour/g, "color").replace(/aluminium/g, "aluminum").replace(/fibre/g, "fiber");
    const isDna = (v: string) => /^(does not apply|unavailable)$/i.test(v.trim());
    // Numbers compare within 0.01 (Wayfair stores two decimals: 6.81 vs 6.8125).
    const eq = (a: string, b: string) => {
      if (canon(a) === canon(b)) return true;
      const x = Number(a), y = Number(b);
      return a.trim() !== "" && b.trim() !== "" && Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) < 0.01;
    };
    const sameSet = (a: string[], b: string[]) => {
      const A = [...new Set(a.map(canon))].sort();
      const B = [...new Set(b.map(canon))].sort();
      return A.length === B.length && A.every((x, i) => x === B[i]);
    };
    // A CLOSED list, on any attribute: a word it lacks is refused, and one
    // refused attribute blocks the whole request — the "Warranty Included" that
    // Wayfair's Warranty list stopped having blocked every spec push from
    // 2026-11-22 (78 pushes, none applied, each logged as pushed). Such a word is
    // said and never sent; the rest of the push goes. A word the listing already
    // holds stands, and so does "Does Not Apply". Judged on the value as it
    // would travel, after the finish and shape wordings.
    const offList = (title: string, values: string[], current: string[]): string | null => {
      const shut = closed.get(title);
      if (!shut) return null;
      const bad = values.filter((v) => !isDna(v) && !shut.some((o) => plain(o) === plain(v)) && !current.some((c) => plain(c) === plain(v)));
      return bad.length ? `"${bad.join(", ")}" is not in Wayfair's list (${shut.slice(0, 8).join(", ")}${shut.length > 8 ? "…" : ""})` : null;
    };
    const ctx: RuleCtx = ruleContext(byTitle.keys());
    for (const [title, wf] of byTitle) {
      const rule = ruleForTitle(title);
      if (!rule) { unmapped[title] = wf.current; continue; } // no PIM mapping
      if (!asks(title, wf.attributeId)) { notAsked[title] = wf.current; continue; } // not a question of the class
      let raw: string | string[] = "";
      try { raw = rule(product as Product, ctx); } catch { raw = ""; }
      let values = (Array.isArray(raw) ? raw : [raw]).map((v) => String(v ?? "").trim()).filter(Boolean);
      if (!values.length) { skipped[title] = "no PIM value"; continue; }
      // A shape, which Wayfair's lists write two ways ("Rectangle" /
      // "Rectangular"): the word the listing holds stands when it names the
      // PIM's shape — nothing to change —, else the PIM's own word where the
      // list has it, else the form the list has.
      if ((title === "Overall Shape" || title === "Sink Shape") && values.length === 1) {
        const forms = shapeForms(values[0]);
        const held = wf.current.length === 1 ? wf.current[0] : null;
        if (held != null && forms.some((f) => canon(f) === canon(held))) values = [held];
        else if (forms.length) {
          const options = answers.get(title);
          const pick = options ? forms.map((f) => options.find((o) => canon(o) === canon(f))).find((o) => o != null) : null;
          if (pick) values = [pick];
        }
      }
      // Blank-on-Wayfair attributes: only values from Wayfair's own list. So
      // does what the PIM says about the faucet a sink comes with (its
      // material, its kind), blank on Wayfair or not: the product page takes
      // any word there, and one Wayfair's list lacks is said, never sent.
      const ownWord = OWN_LIST.has(title) && values.length === 1 && canon(values[0]) !== canon("Does Not Apply") &&
        !(wf.current.length === 1 && canon(wf.current[0]) === canon(values[0]));
      const list = allowed.get(title) ?? (ownWord && answers.get(title)?.length ? answers.get(title) : undefined);
      if (list) {
        const snapped = values.map((v) => list.find((o) => canon(o) === canon(v)) ?? null);
        const bad = values.filter((_, i) => snapped[i] == null);
        if (bad.length) { skipped[title] = `"${bad.join(", ")}" is not in Wayfair's list (${list.slice(0, 8).join(", ")}${list.length > 8 ? "…" : ""})`; continue; }
        values = snapped as string[];
      }
      // Multi-value attributes (Mounting / Installation, Pieces Included,
      // Durability…): compare as sets, send the whole set.
      if (values.length > 1) {
        const refused = offList(title, values, wf.current);
        if (refused) { skipped[title] = refused; continue; }
        const changed = !sameSet(wf.current, values);
        diff[title] = { current: wf.current.length ? wf.current : null, new: values.join(" | "), changed };
        updates.push({ attributeId: wf.attributeId, value: values });
        continue;
      }
      let value = values[0];
      // Finish: keep the literal PIM value when Wayfair already holds it
      // (case-insensitive); otherwise snap to Wayfair's canonical option.
      if (title === "Finish" && !(wf.current.length === 1 && eq(wf.current[0], value))) {
        value = FINISH_ALIAS[value.toLowerCase().trim()] ?? value;
        // Bathroom Sinks + non-metal finish: the template's list is
        // metal-only, but live items show plain colors accepted ("White" on
        // P-206) — the class vocabulary can't be confirmed (sandbox's
        // attributesByFilter is down). Don't guess against a closed list:
        // leave Wayfair's Finish untouched for these.
        if (
          /bathroom sink/i.test(item.class?.className ?? "") &&
          !/stainless|chrome|nickel|brass|bronze|gold|copper|gun ?metal|silver|does not apply/i.test(value)
        ) {
          skipped[title] = "non-metal finish on Bathroom Sinks — class vocabulary unconfirmed, left as-is";
          continue;
        }
      }
      // The faucet a sink comes with (user, 2026-11-27). Wayfair's Faucet Finish
      // is free text, and its listings write a finish the way its Finish list
      // does ("Stainless Steel" for the PIM's "Brushed Stainless Steel"): the
      // word the listing holds stands when it is the PIM's finish in Wayfair's
      // wording — nothing to change —, else the PIM's own word goes.
      if (title === "Faucet Finish" && wf.current.length === 1) {
        const wayfairWord = FINISH_ALIAS[value.toLowerCase().trim()];
        if (wayfairWord && eq(wf.current[0], wayfairWord)) value = wf.current[0];
      }
      // Never downgrade a more specific Wayfair value with our generic one
      // (e.g. Material "Stainless Steel (18/0)" vs PIM "Stainless Steel").
      if (
        wf.current.length === 1 &&
        wf.current[0].toLowerCase().startsWith(value.toLowerCase()) &&
        wf.current[0].length > value.length
      ) {
        skipped[title] = `Wayfair value is more specific ("${wf.current[0]}")`;
        continue;
      }
      const refused = offList(title, [value], wf.current);
      if (refused) { skipped[title] = refused; continue; }
      const changed = !(wf.current.length === 1 && eq(wf.current[0], value));
      diff[title] = { current: wf.current.length ? wf.current : null, new: value, changed };
      updates.push({ attributeId: wf.attributeId, value: [value] });
    }
    // Wayfair's rule on the pieces a sink comes with (DNA_WHEN_PIECE_INCLUDED):
    // judged against the Pieces Included the listing will hold — the one sent,
    // else the one it has. The shared rule already answers so from the PIM's own
    // list; this covers a listing whose Pieces Included the push leaves as it is.
    const piecesAttr = byTitle.get("Pieces Included");
    const pieces = (updates.find((u) => u.attributeId === piecesAttr?.attributeId)?.value ?? piecesAttr?.current ?? []).map(canon);
    for (const [title, piece] of Object.entries(DNA_WHEN_PIECE_INCLUDED)) {
      const wf = byTitle.get(title);
      const sent = wf ? updates.find((u) => u.attributeId === wf.attributeId) : undefined;
      if (!wf || !sent || !pieces.includes(canon(piece)) || (sent.value.length === 1 && isDna(sent.value[0]))) continue;
      sent.value = ["Does Not Apply"];
      diff[title] = { current: wf.current.length ? wf.current : null, new: "Does Not Apply", changed: !(wf.current.length === 1 && eq(wf.current[0], "Does Not Apply")) };
    }
    if (updates.length === 0) {
      return json({
        error: `nothing to push — no mapped PIM values for class ${item.class?.classId} (${item.class?.className ?? "?"})`,
      }, 400);
    }

    // `lists: [titles]` (reads only): Wayfair's own answers for those
    // attributes of the item's class, to check a rule or a dropdown against.
    const lists = Array.isArray(body.lists)
      ? Object.fromEntries(body.lists.map((t: unknown) => [String(t), answers.get(String(t)) ?? null]))
      : undefined;
    const result: Record<string, unknown> = {
      ok: true,
      env: ENV,
      sku,
      supplier,
      market,
      class: item.class,
      updates: updates.length,
      changedCount: Object.values(diff).filter((d) => d.changed).length,
      diff,
      skipped,
      unmapped,
      notAsked,
      notes: classNotes,
      // attribute id → title of everything sent: a problem Wayfair reports names its attribute by id.
      titles: Object.fromEntries(updates.map((u) => [u.attributeId, [...byTitle].find(([, v]) => v.attributeId === u.attributeId)?.[0] ?? ""])),
      ...(lists ? { lists } : {}),
    };

    // 4. Mutation (unless dryRun)
    if (!dryRun) {
      const input = {
        supplierId: SUPPLIER_ID,
        validateOnly,
        marketContext: MARKET,
        catalogItemsToUpdate: [
          {
            supplierPartNumber: sku,
            attributes: {
              taxonomyCategoryId: item.class.classId,
              updates,
              enableAutofill: false,
              ignoreWarnings: false,
            },
          },
        ],
      };
      const gql = await call(
        `mutation($input: UpdateMarketSpecificCatalogItemsInput!) {
          updateCatalogEntitiesMutations {
            updateMarketSpecificCatalogItems(input: $input) { requestId }
          }
        }`,
        { input },
      );
      result.mutation = gql.errors
        ? { error: gql.errors[0]?.message, details: gql.errors }
        : {
          requestId: gql.data?.updateCatalogEntitiesMutations?.updateMarketSpecificCatalogItems?.requestId,
          validateOnly,
        };
    } else {
      result.mutation = { skipped: "dryRun" };
    }

    return json(result);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
