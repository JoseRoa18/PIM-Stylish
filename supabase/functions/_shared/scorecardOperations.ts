// The Operations tab of the EOS ScoreCard, filled by the PIM (user, 2026-11-16:
// "necesito que la mayoría de todo eso se pueda traer automático, sea de
// ShipStation, de Odoo o de algún otro sitio" — "Conéctalo pues, dale").
// Called by scorecard-fill for the board "operations", with that function's
// own tools — so a rule it already has (the value of a return, a product's
// cost) is the same code here.
//
// ShipStation's labels are a source of THIS tab again (user, 2026-12-03, the
// Operations meeting's notes: "orders processed debe traerse de ShipStation y la
// de costo por etiqueta, tanto en Canadá como USA", "same day shipping debe
// traerse automáticamente"). They had been taken out of the whole ScoreCard on
// 2026-11-17 ("Desconecta ShipStation de EOS ScoreCard … de cualquier item o
// KPI"); the marketplace tabs' on-time rows stay typed, and so does the cost of
// a return label.
//
// Where each number comes from (everything is read; nothing is written but
// the scorecard's own values):
//   · ShipStation's labels, copied into public.shipstation_labels: the orders
//     processed (the labels made), the cost per label, and — matched to Odoo's
//     deliveries by tracking number — when an order shipped (same-day shipping
//     per marketplace, processed on time, not processed in 24 h);
//   · Odoo: every order of the country (when it came in, Open Box sales, wrong / missing items,
//     returns over sales), the returns bodega received and where the goods
//     went, the customer credit notes (credit memos), the manufacturing orders, the inventory counts, costs, and its
//     replenishment report's days of inventory for three single SKUs;
//   · WeCare, our customer-care app (its own API, GET /api/pim/scorecard, with
//     the key it gave the PIM): tickets closed, resolution time and customer
//     satisfaction of the week — totals only, worked out there with its
//     dashboard's own rules;
//   · the PIM's stock and sales (product_inventory, product_sales): stock
//     available for sale, products under 70 days of inventory, excess and
//     obsolete inventory.
//
// Columns, as on every tab: a column (its Sunday) holds the numbers of the
// week BEFORE it, Eastern days. Three kinds of row:
//   · a week's own number (labels, orders, returns…): every column asked for;
//   · SNAPSHOT — today's state (stock, days of inventory): this week's column
//     only, as the team types it on the day of the meeting;
//   · ONCE — Odoo keeps only a product's LAST count date, so a week's count
//     shrinks as products are counted again: the week in progress is written
//     at every run, and a closed week only while it has no number yet.
//
// A new row: its key in OPS_KEYS (and AUTO_KEYS in autoMetrics.js, with
// `ops: true`), its number below, and the key on the measurable.
//
// The "Operations · Detailed" tab (board "operations_daily", user 2026-12-03:
// "crear otra tab … detailed, que va por día") holds the same warehouse numbers
// day by day — operationsDailyValues at the end of this file, written to
// public.scorecard_daily_values. Its keys are OPS_DAILY_KEYS (`daily: true` in
// autoMetrics.js).

export const OPS_BOARD = "operations";
export const OPS_DAILY_BOARD = "operations_daily";

type Market = "ca" | "us";
type Odoo = (model: string, method: string, args: unknown[], kwargs?: Record<string, unknown>) => Promise<any>;
type Shipped = Map<number, { done: string | null; any: boolean; unknown?: boolean }>;
interface Row { id: string; market: Market | null; name: string; auto_key: string }
// `entered`: when the order was in Odoo for the warehouse to work on — the later of its date and of its creation there.
interface OrderRow { id: number; date: string; entered: string; state: string; pickings: number[]; mp: number | null }
interface LineRow { orderId: number; code: string | null; qty: number; subtotal: number; goods: boolean }
export interface OpsOut { metricId: string; board: string; market: string; name: string; key: string; week: string; value: number | null; note?: string | null }
export interface OpsTools {
  addDays: (day: string, n: number) => string;
  etMidnightUtc: (day: string) => string;
  isoOf: (odooTime: string) => string;
  etMs: (day: string) => number;
  etDayOf: (iso: string) => string;
  weekday: (day: string) => number;
  round2: (n: number) => number;
  ratio: (a: number, b: number) => number | null;
  shippedAt: (odoo: Odoo, admin: any, orders: any[], diag: Record<string, any>) => Promise<Shipped>;
  shipDeadline: (orderIso: string, days?: number) => number;
  shipTally: (ids: Iterable<number>, shipped: Shipped, orderDate: Map<number, string>, now: number, diag: Record<string, any>, deadlineOf?: (orderIso: string) => number) => { onTime: number; late: number };
  receivedReturns: (odoo: Odoo, pickDomain: unknown[], sinceDay: string) => Promise<{ at: string; orderId: number; value: number }[]>;
  costsBySku: (odoo: Odoo, company: number, skus: string[]) => Promise<Map<string, number>>;
  usdPerUnit: (odoo: Odoo, company: number) => Promise<number | null>;
}
// `now`: the moment up to which the labels are known (their last sync, never later than the clock): an order
// without a label is late only once its deadline is before it.
interface Ctx { admin: any; odoo: Odoo; rows: Row[]; loop: string[]; thisColumn: string; runColumn: string; now: number; diag: Record<string, any>; tools: OpsTools }

// Odoo: the companies, each country's warehouse, and the "marketplaces" that
// are not sales (marketplace.master).
const COMPANY: Record<Market, number> = { ca: 2, us: 1 };
const WAREHOUSE: Record<Market, string> = { ca: "CBG", us: "ATL" };
const MARKETS: Market[] = ["ca", "us"];
const MP = { walmart: 3, wayfair: 4, homedepot: 5, rona: 6, lowes: 7, bbb: 8, amazonFbm: 10, bestbuy: 11, amazonFba: 13, overstock: 17, warranty: 18, missing: 19, correct: 20, wrong: 21, reviewCa: 22, reviewUs: 23 };
const NOT_A_SALE = new Set([MP.warranty, MP.missing, MP.correct, MP.wrong, MP.reviewCa, MP.reviewUs]);
const DOI_DAYS = 70;      // "below 70 days of inventory"
const EXCESS_DAYS = 180;  // "inventory excess over 180 days"

// Same-day shipping of one marketplace (user, 2026-12-03: "same day shipping debe traerse automáticamente"): of
// the orders that came into Odoo in the week and shipped with a ShipStation label, the share labelled that same
// Eastern day. "Came in" is the later of the order's date and of its creation in Odoo — the warehouse works from
// Odoo (no label of Oct 25 – Nov 28, 2026 was made before its order was there), and Home Depot Canada's, Rona's
// and Lowe's orders are dated the day before they are imported, at about 6 AM. Amazon = the orders we ship (FBM).
const SAMEDAY: Record<string, number[]> = {
  ops_sameday_homedepot: [MP.homedepot],
  ops_sameday_rona: [MP.rona],
  ops_sameday_amazon: [MP.amazonFbm],
  ops_sameday_wayfair: [MP.wayfair],
  ops_sameday_walmart: [MP.walmart],
  ops_sameday_bestbuy: [MP.bestbuy],
  ops_sameday_lowes: [MP.lowes],
  ops_sameday_bbb: [MP.bbb, MP.overstock],
};
// Days of inventory of one SKU, read from Odoo's replenishment report.
const SINGLE_SKU: Record<string, string> = { ops_doi_st05: "ST-05", ops_doi_a918kit: "A-918KIT", ops_doi_a919kit: "A-919KIT" };
// Products under 70 days of inventory, by group.
const SINK = /sink/;
const FAUCET = /faucet|cold_water_tap|pot_filler/;
const DOI_GROUP: Record<string, (p: { sku: string; category: string }) => boolean> = {
  ops_doi_sinks: (p) => SINK.test(p.category),
  ops_doi_faucets: (p) => FAUCET.test(p.category),
  ops_doi_versa: (p) => p.sku.startsWith("S-6"),
  ops_doi_pietra: (p) => p.sku.startsWith("S-8"),
  ops_doi_porcelain: (p) => p.sku.startsWith("P-"),
  ops_doi_accessories: (p) => !SINK.test(p.category) && !FAUCET.test(p.category),
};
// Customer care, asked from WeCare (both countries together: the rows have no country).
const CARE_KEYS = ["ops_care_tickets_closed", "ops_care_resolution_hours", "ops_care_csat"];
const LABEL_KEYS = ["ops_label_cost", "ops_orders_processed"];
const SHIP_KEYS = [...Object.keys(SAMEDAY), "ops_on_time", "ops_late_24h"];
const ORDER_KEYS = [...SHIP_KEYS, "ops_open_box_sales", "ops_shipment_errors", "ops_returns_over_sales", "ops_oos_assembly_loss"];
const RETURN_KEYS = ["ops_returns_processed", "ops_returns_to_stock", "ops_returns_to_openbox"];
// The week's credit memos (user, 2026-11-23): what they add up to, and how many different SKUs they name.
const CREDIT_KEYS = ["ops_credit_memos_value", "ops_credit_memos_skus"];
const ASSEMBLY_KEYS = ["ops_assembly_sinks", "ops_assembly_versa"];
const COUNT_KEYS = ["ops_cycle_count", "ops_inventory_accuracy"];
const STOCK_KEYS = ["ops_in_stock", ...Object.keys(DOI_GROUP), "ops_inventory_excess", "ops_obsolete_value"];
const SNAPSHOT = new Set([...STOCK_KEYS, ...Object.keys(SINGLE_SKU), "ops_oos_assembly_loss"]);
const ONCE = new Set(COUNT_KEYS);
export const OPS_KEYS = [...CARE_KEYS, ...LABEL_KEYS, ...ORDER_KEYS, ...RETURN_KEYS, ...CREDIT_KEYS, ...ASSEMBLY_KEYS, ...COUNT_KEYS, ...STOCK_KEYS, ...Object.keys(SINGLE_SKU)];

/** Every row of a table read (the API returns at most 1,000 per request). */
async function allRows(build: () => any): Promise<any[]> {
  const out: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999);
    if (error) throw error;
    out.push(...(data ?? []));
    if ((data ?? []).length < 1000) break;
  }
  return out;
}
/** Odoo's "<warehouse>: <operation>" name of a picking type → the country of its warehouse. */
const marketOf = (pickingType: [number, string] | false): Market | null => {
  const name = pickingType ? pickingType[1] : "";
  return /\bCBG\b/.test(name) ? "ca" : /\bATL\b/.test(name) ? "us" : null;
};

/** The numbers of the Operations rows for the columns asked for. */
export async function operationsValues({ admin, odoo, rows, loop, thisColumn, runColumn, now, diag, tools: t }: Ctx): Promise<OpsOut[]> {
  const keys = new Set(rows.map((r) => r.auto_key));
  const has = (list: string[]) => list.some((k) => keys.has(k));
  const marketsOf = (list: string[]): Market[] => MARKETS.filter((m) => rows.some((r) => list.includes(r.auto_key) && (r.market === m || r.market == null)));
  const oldest = loop.at(-1)!;
  const newest = loop[0];
  const dataFrom = (column: string) => t.addDays(column, -7); // a column's data week: the 7 days before its Sunday
  const inDays = (iso: string, fromDay: string, toDay: string) => { const x = Date.parse(iso); return x >= t.etMs(fromDay) && x < t.etMs(toDay); };
  const sinceOdoo = t.etMidnightUtc(t.addDays(oldest, -7));
  // key | market ('' = both countries) | column → number
  const values = new Map<string, number | null>();
  const put = (key: string, market: Market | "", column: string, value: number | null | undefined) => { if (value != null && Number.isFinite(value)) values.set(`${key}|${market}|${column}`, value); };

  // ---- WeCare: the week's customer-care totals -----------------------------------
  // WeCare answers with totals only (its server/pim.js). When it cannot be
  // reached the rows keep what they have: the rest of the tab still fills.
  if (has(CARE_KEYS)) {
    const base = (Deno.env.get("WECARE_API_URL") ?? "").replace(/\/+$/, "");
    const key = Deno.env.get("WECARE_API_KEY");
    if (!base || !key) diag.wecare = "WECARE_API_URL / WECARE_API_KEY are not set";
    else {
      try {
        // each column's data week, as instants: [Sunday 00:00 Eastern, the next Sunday 00:00)
        const ranges = loop.map((column) => t.isoOf(t.etMidnightUtc(dataFrom(column))) + "_" + t.isoOf(t.etMidnightUtc(column)));
        const res = await fetch(base + "/api/pim/scorecard?ranges=" + encodeURIComponent(ranges.join(",")), { headers: { Authorization: "Bearer " + key } });
        const body = await res.json().catch(() => null) as { ok?: boolean; error?: string; ranges?: { ticketsClosed: number; avgResolutionHours: number | null; resolvedSample: number; surveysAnswered: number; satisfactionRate: number | null }[] } | null;
        if (!res.ok || !body?.ok || !Array.isArray(body.ranges) || body.ranges.length !== loop.length) diag.wecare = "WeCare answered " + res.status + (body?.error ? ": " + body.error : "");
        else {
          loop.forEach((column, i) => {
            const w = body.ranges![i];
            put("ops_care_tickets_closed", "", column, w.ticketsClosed);
            put("ops_care_resolution_hours", "", column, w.avgResolutionHours);
            put("ops_care_csat", "", column, w.satisfactionRate);
          });
          diag.wecare = body.ranges.map((w) => w.ticketsClosed + " closed, " + w.surveysAnswered + " survey answers").join(" | ");
        }
      } catch (err) {
        diag.wecare = "WeCare could not be reached: " + (err as Error).message;
      }
    }
  }

  // ---- ShipStation's labels ---------------------------------------------------
  if (has(LABEL_KEYS)) {
    const labels = await allRows(() => admin.from("shipstation_labels").select("account, created_at, cost, is_return")
      .eq("voided", false).gte("created_at", t.isoOf(sinceOdoo)).lt("created_at", t.isoOf(t.etMidnightUtc(newest))).order("created_at").order("label_id")) as { account: string; created_at: string; cost: number | null; is_return: boolean }[];
    diag.labels = labels.length;
    for (const column of loop) {
      for (const market of MARKETS) {
        const sent = labels.filter((l) => l.account === market && !l.is_return && inDays(l.created_at, dataFrom(column), column));
        const paid = sent.filter((l) => Number(l.cost) > 0);
        const total = paid.reduce((s, l) => s + Number(l.cost), 0);
        // Canada: the week's cost ÷ every label, the marketplaces' prepaid ones
        // ($0) included — what ShipStation's dashboard shows and the team typed
        // (24.75 / 25.23 / 27.90 in October, to the cent). USA: almost every
        // label is a marketplace's, so the team reads the average of the labels
        // we paid for.
        if (sent.length) put("ops_label_cost", market, column, market === "ca" ? t.round2(total / sent.length) : paid.length ? t.round2(total / paid.length) : null);
        // Orders processed: the labels made in the week (not the return labels).
        if (sent.length) put("ops_orders_processed", market, column, sent.length);
      }
    }
  }

  // ---- the PIM's stock and sales (today): this week's column --------------------
  const wantsStock = loop.includes(thisColumn) && (has(STOCK_KEYS) || keys.has("ops_oos_assembly_loss"));
  let products: { sku: string; category: string; workflow_status: string; is_obsolete: boolean }[] = [];
  const stock: Record<Market, Map<string, { available: number; onHand: number; inTransit: number }>> = { ca: new Map(), us: new Map() };
  if (wantsStock || has(ORDER_KEYS)) {
    products = (await allRows(() => admin.from("products").select("sku, category, workflow_status, is_obsolete").order("sku"))).map((p: any) => ({ ...p, category: String(p.category ?? "") }));
  }
  const live = products.filter((p) => p.workflow_status !== "archived");
  if (wantsStock) {
    const inv = await allRows(() => admin.from("product_inventory").select("market, sku, available, on_hand, warehouses").order("market").order("sku")) as { market: Market; sku: string; available: number; on_hand: number | null; warehouses: Record<string, { in_transit?: number }> | null }[];
    // `inTransit`: what is on its way to the country's warehouse (inventory-pull: the transfers still to do into CBG /
    // ATL from a vendor's warehouse; an assembled product by its main piece). Until 2026-12-03 it was the open purchase
    // orders' units (`on_order`): the user, told the rows still counted those, "Sí, pásalo también a tránsito".
    for (const r of inv) stock[r.market]?.set(r.sku, { available: Number(r.available) || 0, onHand: Math.max(0, Number(r.on_hand) || 0), inTransit: Number(r.warehouses?.[WAREHOUSE[r.market]]?.in_transit) || 0 });
    const sales = await allRows(() => admin.from("product_sales").select("market, sku, units_90").order("market").order("sku")) as { market: Market; sku: string; units_90: number }[];
    const pace: Record<Market, Map<string, number>> = { ca: new Map(), us: new Map() }; // units a day, last 90 days
    for (const s of sales) pace[s.market]?.set(s.sku, (Number(s.units_90) || 0) / 90);
    for (const market of marketsOf(STOCK_KEYS)) {
      const here = stock[market];
      // The share of the products Odoo tracks in the country that have stock (the Company tab's own number).
      if (here.size) put("ops_in_stock", market, thisColumn, t.ratio([...here.values()].filter((s) => s.available > 0).length, here.size));
      // Selling products whose stock — available for use plus what is in transit to the warehouse — lasts under 70 days at the 90-day pace.
      const selling = live.filter((p) => !p.is_obsolete && here.has(p.sku) && (pace[market].get(p.sku) ?? 0) > 0);
      const days = (sku: string) => (here.get(sku)!.available + here.get(sku)!.inTransit) / pace[market].get(sku)!;
      for (const [key, inGroup] of Object.entries(DOI_GROUP)) if (keys.has(key)) put(key, market, thisColumn, selling.filter((p) => inGroup(p) && days(p.sku) < DOI_DAYS).length);
      if (keys.has("ops_inventory_excess") || keys.has("ops_obsolete_value")) {
        const costs = await t.costsBySku(odoo, COMPANY[market], live.map((p) => p.sku));
        let excess = 0;
        let obsolete = 0;
        for (const p of live) {
          const s = here.get(p.sku);
          const cost = costs.get(p.sku);
          // What is on hand, finished, at Odoo's average cost — not what could still be built from components.
          if (!s || s.onHand <= 0 || cost == null) continue;
          if (p.is_obsolete) obsolete += s.onHand * cost;
          // Sinks and faucets: the units beyond 180 days of sales; one that sold nothing in 90 days counts whole.
          else if (SINK.test(p.category) || FAUCET.test(p.category)) excess += Math.max(0, s.onHand - (pace[market].get(p.sku) ?? 0) * EXCESS_DAYS) * cost;
        }
        put("ops_inventory_excess", market, thisColumn, t.round2(excess));
        put("ops_obsolete_value", market, thisColumn, t.round2(obsolete));
        diag[`costs_${market}`] = costs.size;
      }
    }
  }

  // ---- Odoo's own days of inventory of single SKUs (today) ------------------------
  if (loop.includes(thisColumn) && has(Object.keys(SINGLE_SKU))) {
    const houses = await odoo("stock.warehouse", "search_read", [[["code", "in", Object.values(WAREHOUSE)]]], { fields: ["code", "company_id"] }) as { id: number; code: string; company_id: [number, string] }[];
    for (const market of marketsOf(Object.keys(SINGLE_SKU))) {
      const house = houses.find((w) => w.code === WAREHOUSE[market] && w.company_id?.[0] === COMPANY[market]);
      if (!house) { diag.noWarehouse = WAREHOUSE[market]; continue; }
      // The replenishment report's own numbers, read as on its screen: one warehouse, both companies allowed.
      const read = await odoo("product.product", "search_read", [[["default_code", "in", Object.values(SINGLE_SKU)]]], { fields: ["default_code", "velocity", "doi_on_hand_transit"], context: { warehouse_id: house.id, allowed_company_ids: [COMPANY[market], COMPANY[market === "ca" ? "us" : "ca"]] } }) as { default_code: string; velocity: number; doi_on_hand_transit: number }[];
      for (const [key, sku] of Object.entries(SINGLE_SKU)) {
        const p = read.find((x) => x.default_code === sku);
        if (p && Number(p.velocity) > 0) put(key, market, thisColumn, Math.round(Number(p.doi_on_hand_transit)));
      }
    }
  }

  // ---- every order of the country (Odoo) --------------------------------------------
  if (has(ORDER_KEYS)) {
    const skuSet = new Set(products.map((p) => p.sku));
    const lowerSku = new Map(products.map((p) => [p.sku.toLowerCase(), p.sku]));
    const skuOf = (code: string | null) => (code == null ? null : skuSet.has(code) ? code : lowerSku.get(code.toLowerCase()) ?? null);
    const windowFrom = t.addDays(oldest, -63); // 8 weeks before the oldest data week (average sales), 4 for returns over sales
    const fx = keys.has("ops_returns_over_sales") && rows.some((r) => r.auto_key === "ops_returns_over_sales" && r.market == null) ? await t.usdPerUnit(odoo, COMPANY.ca) : null;
    const back: Partial<Record<Market, { returned: Map<string, number>; sold: Map<string, number> }>> = {}; // per column, the 4-week sums
    for (const market of marketsOf(ORDER_KEYS)) {
      const company = COMPANY[market];
      const when = [["date_order", ">=", t.etMidnightUtc(windowFrom)], ["date_order", "<", t.etMidnightUtc(newest)]];
      const raw = await odoo("sale.order", "search_read", [[["company_id", "=", company], ["state", "in", ["sale", "done", "cancel"]], ...when]], { fields: ["date_order", "create_date", "state", "currency_rate", "picking_ids", "marketplace_name"] }) as { id: number; date_order: string; create_date: string; state: string; currency_rate: number; picking_ids: number[]; marketplace_name: [number, string] | false }[];
      const rate = new Map(raw.map((o) => [o.id, Number(o.currency_rate) || 1]));
      const orders: OrderRow[] = raw.map((o) => {
        const date = t.isoOf(o.date_order);
        const made = o.create_date ? t.isoOf(o.create_date) : date;
        return { id: o.id, date, entered: made > date ? made : date, state: o.state, pickings: o.picking_ids ?? [], mp: o.marketplace_name ? o.marketplace_name[0] : null };
      });
      const rawLines = await odoo("sale.order.line", "search_read", [[["order_id.company_id", "=", company], ["order_id.state", "in", ["sale", "done"]], ...when.map((leaf) => [`order_id.${leaf[0]}`, leaf[1], leaf[2]]), ["display_type", "=", false], ["is_delivery", "=", false]]], { fields: ["order_id", "product_id", "product_uom_qty", "price_subtotal"] }) as { order_id: [number, string]; product_id: [number, string] | false; product_uom_qty: number; price_subtotal: number }[];
      const productIds = [...new Set(rawLines.map((l) => (l.product_id ? l.product_id[0] : 0)).filter(Boolean))];
      const code = new Map<number, string | null>();
      const service = new Set<number>();
      for (let i = 0; i < productIds.length; i += 400) {
        for (const p of await odoo("product.product", "read", [productIds.slice(i, i + 400)], { fields: ["default_code", "type"] }) as { id: number; default_code: string | false; type: string }[]) {
          code.set(p.id, p.default_code || null);
          if (p.type === "service") service.add(p.id);
        }
      }
      // In the company's currency: an order's own can differ (Wayfair Canada pays in USD).
      const lines: LineRow[] = rawLines.map((l) => {
        const pid = l.product_id ? l.product_id[0] : null;
        return { orderId: l.order_id[0], code: pid ? code.get(pid) ?? null : null, qty: Number(l.product_uom_qty) || 0, subtotal: (Number(l.price_subtotal) || 0) / (rate.get(l.order_id[0]) ?? 1), goods: pid != null && !service.has(pid) };
      });
      diag[`orders_${market}`] = orders.length;
      diag[`lines_${market}`] = lines.length;
      const orderOf = new Map(orders.map((o) => [o.id, o]));
      const orderDate = new Map(orders.map((o) => [o.id, o.date]));
      // A sale: a product sold with a price, on a real marketplace (not a warranty claim, a missing or wrong item sent again, a review unit).
      const real = (o: OrderRow) => o.state !== "cancel" && !(o.mp != null && NOT_A_SALE.has(o.mp));
      const sale = (l: LineRow) => l.goods && l.qty > 0 && l.subtotal > 0 && real(orderOf.get(l.orderId)!);
      const sales = lines.filter((l) => orderOf.has(l.orderId) && sale(l));
      const paid = new Set(sales.map((l) => l.orderId));

      // When each order was fully shipped (its ShipStation labels): what we ship ourselves, so not Amazon FBA.
      let shipped: Shipped | null = null;
      const shipKeysHere = SHIP_KEYS.filter((k) => rows.some((r) => r.auto_key === k && r.market === market));
      if (shipKeysHere.length) {
        const since = t.isoOf(sinceOdoo);
        shipped = await t.shippedAt(odoo, admin, orders.filter((o) => (o.date >= since || o.entered >= since) && paid.has(o.id) && o.mp !== MP.amazonFba), diag);
      }
      // "Not processed in 24 h": not fully shipped by the end of the next business day.
      const nextDay = (orderIso: string) => t.shipDeadline(orderIso, 1);
      // Same day: labelled before the Eastern day the order came in was over.
      const sameDay = (o: OrderRow) => Date.parse(shipped!.get(o.id)!.done!) < t.etMs(t.addDays(t.etDayOf(o.entered), 1));

      const returns = keys.has("ops_returns_over_sales") ? await t.receivedReturns(odoo, [["sale_id.company_id", "=", company]], t.addDays(oldest, -35)) : null;
      if (returns) diag[`returns_${market}`] = returns.length;
      back[market] = { returned: new Map(), sold: new Map() };

      for (const column of loop) {
        const from = dataFrom(column);
        const week = orders.filter((o) => inDays(o.date, from, column));
        if (shipped) {
          const ours = week.filter((o) => paid.has(o.id) && o.mp !== MP.amazonFba);
          const tally = (list: OrderRow[], deadlineOf?: (orderIso: string) => number) => t.shipTally(list.map((o) => o.id), shipped!, orderDate, now, diag, deadlineOf);
          // On time: fully shipped by the end of the 2nd business day (the scorecard's own rule).
          if (shipKeysHere.includes("ops_on_time")) { const all = tally(ours); put("ops_on_time", market, column, t.ratio(all.onTime, all.onTime + all.late)); }
          if (shipKeysHere.includes("ops_late_24h")) put("ops_late_24h", market, column, tally(ours, nextDay).late);
          // Same-day shipping, by marketplace: the orders that came in during the week and have shipped. One that
          // is not labelled yet is not counted until it is (Walmart USA's orders are fulfilled by Walmart and never
          // get a label of ours: counted as misses they read 0 % for ever).
          const came = orders.filter((o) => inDays(o.entered, from, column) && paid.has(o.id) && real(o) && shipped!.get(o.id)?.any && !shipped!.get(o.id)!.unknown && shipped!.get(o.id)!.done);
          for (const [key, mps] of Object.entries(SAMEDAY)) {
            if (!shipKeysHere.includes(key)) continue;
            const mine = came.filter((o) => o.mp != null && mps.includes(o.mp));
            put(key, market, column, t.ratio(mine.filter(sameDay).length, mine.length));
            if (column === loop[0]) diag[`${key}_${market}`] = `${mine.filter(sameDay).length}/${mine.length}`;
          }
        }
        const weekIds = new Set(week.map((o) => o.id));
        // Open Box: what the -OB products sold for, before tax.
        put("ops_open_box_sales", market, column, t.round2(sales.filter((l) => weekIds.has(l.orderId) && /-OB/i.test(l.code ?? "")).reduce((s, l) => s + l.subtotal, 0)));
        // Shipment errors: the orders Odoo holds as "Wrong Items" or "Missing Items".
        put("ops_shipment_errors", market, column, week.filter((o) => o.state !== "cancel" && (o.mp === MP.wrong || o.mp === MP.missing)).length);
        if (returns) {
          // Over the 4 weeks ending with the data week (bodega validates returns in batches): the value of the goods back ÷ what was sold.
          const start = t.addDays(column, -28);
          const returned = returns.filter((r) => inDays(r.at, start, column)).reduce((s, r) => s + r.value, 0);
          const sold = sales.filter((l) => inDays(orderDate.get(l.orderId)!, start, column)).reduce((s, l) => s + l.subtotal, 0);
          put("ops_returns_over_sales", market, column, t.ratio(returned, sold));
          back[market]!.returned.set(column, returned);
          back[market]!.sold.set(column, sold);
        }
      }

      // Assembled products at 0 units now: their average weekly sales of the 8 weeks before the data week.
      if (keys.has("ops_oos_assembly_loss") && loop.includes(thisColumn) && rows.some((r) => r.auto_key === "ops_oos_assembly_loss" && r.market === market)) {
        const from = dataFrom(thisColumn);
        const assembled = new Set<string>();
        const skus = live.map((p) => p.sku);
        for (let i = 0; i < skus.length; i += 400) {
          for (const p of await odoo("product.product", "search_read", [[["default_code", "in", skus.slice(i, i + 400)]]], { fields: ["default_code", "bom_count"] }) as { default_code: string; bom_count: number }[]) if (Number(p.bom_count) > 0) assembled.add(p.default_code);
        }
        const bySku = new Map<string, number>();
        for (const l of sales) {
          const sku = skuOf(l.code);
          if (sku && inDays(orderDate.get(l.orderId)!, t.addDays(from, -56), from)) bySku.set(sku, (bySku.get(sku) ?? 0) + l.subtotal);
        }
        let loss = 0;
        const out: string[] = [];
        for (const [sku, s] of stock[market]) if (s.available <= 0 && assembled.has(sku) && bySku.get(sku)) { loss += bySku.get(sku)! / 8; out.push(sku); }
        put("ops_oos_assembly_loss", market, thisColumn, t.round2(loss));
        diag[`oosAssembled_${market}`] = out.join(", ");
      }
    }
    // Both countries together, in USD (Canada's at Odoo's rate of today).
    if (fx != null && back.ca && back.us) {
      for (const column of loop) {
        const returned = (back.ca.returned.get(column) ?? 0) * fx + (back.us.returned.get(column) ?? 0);
        const sold = (back.ca.sold.get(column) ?? 0) * fx + (back.us.sold.get(column) ?? 0);
        put("ops_returns_over_sales", "", column, t.ratio(returned, sold));
      }
    }
  }

  // ---- the returns bodega received, and where the goods went (Odoo) ----------------
  if (has(RETURN_KEYS)) {
    const picks = await odoo("stock.picking", "search_read", [[["return_id", "!=", false], ["picking_type_code", "=", "incoming"], ["state", "=", "done"], ["date_done", ">=", sinceOdoo], ["picking_type_id.warehouse_id.code", "in", Object.values(WAREHOUSE)]]], { fields: ["date_done", "picking_type_id", "move_line_ids"] }) as { id: number; date_done: string; picking_type_id: [number, string]; move_line_ids: number[] }[];
    const lineIds = picks.flatMap((p) => p.move_line_ids ?? []);
    const moved: { picking_id: [number, string]; location_dest_id: [number, string]; quantity: number }[] = [];
    for (let i = 0; i < lineIds.length; i += 400) moved.push(...await odoo("stock.move.line", "read", [lineIds.slice(i, i + 400)], { fields: ["picking_id", "location_dest_id", "quantity"] }));
    const units = new Map<number, { stock: number; openBox: number }>();
    for (const l of moved) {
      const u = units.get(l.picking_id[0]) ?? { stock: 0, openBox: 0 };
      // Odoo's Open Box locations are CAN/OB/… and USA/OB/…; everything else is stock again.
      if (/\/OB(\/|$)|open box/i.test(l.location_dest_id?.[1] ?? "")) u.openBox += Number(l.quantity) || 0; else u.stock += Number(l.quantity) || 0;
      units.set(l.picking_id[0], u);
    }
    diag.returnPickings = picks.length;
    for (const column of loop) {
      for (const market of MARKETS) {
        const week = picks.filter((p) => marketOf(p.picking_type_id) === market && inDays(t.isoOf(p.date_done), dataFrom(column), column));
        put("ops_returns_processed", market, column, week.length);
        const stockUnits = week.reduce((s, p) => s + (units.get(p.id)?.stock ?? 0), 0);
        const openBox = week.reduce((s, p) => s + (units.get(p.id)?.openBox ?? 0), 0);
        put("ops_returns_to_stock", market, column, t.ratio(stockUnits, stockUnits + openBox));
        put("ops_returns_to_openbox", market, column, t.ratio(openBox, stockUnits + openBox));
      }
    }
  }

  // ---- the week's credit memos (Odoo's customer credit notes) -------------------------
  // user, 2026-11-23: "en Canadá en retornos meter mejor el total de las credit memo, eso se saca de
  // Odoo, ahí sacaremos el total en dinero y en SKU o números de parte". The posted customer credit
  // notes of the country's company, by their own date: what they add up to before tax, in the
  // company's currency (a note in another currency — Wayfair Canada's are in USD — at Odoo's rate of
  // its day: amount_untaxed_signed), and how many DIFFERENT SKUs their product lines name (his
  // choice over the units). A line that is no product — a discount, a shipping charge — names none.
  if (has(CREDIT_KEYS)) {
    const notes = await odoo("account.move", "search_read", [[["move_type", "=", "out_refund"], ["state", "=", "posted"], ["invoice_date", ">=", t.addDays(oldest, -7)], ["company_id", "in", Object.values(COMPANY)]]], { fields: ["invoice_date", "company_id", "amount_untaxed_signed"] }) as { id: number; invoice_date: string | false; company_id: [number, string]; amount_untaxed_signed: number }[];
    const noteIds = notes.map((n) => n.id);
    const lines: { move_id: [number, string]; product_id: [number, string] | false }[] = [];
    for (let i = 0; i < noteIds.length; i += 400) lines.push(...await odoo("account.move.line", "search_read", [[["move_id", "in", noteIds.slice(i, i + 400)], ["display_type", "=", "product"], ["product_id", "!=", false]]], { fields: ["move_id", "product_id"] }));
    const productIds = [...new Set(lines.map((l) => (l.product_id ? l.product_id[0] : 0)).filter(Boolean))];
    const skuOf = new Map<number, string>();
    for (let i = 0; i < productIds.length; i += 400) {
      for (const p of await odoo("product.product", "read", [productIds.slice(i, i + 400)], { fields: ["default_code", "type"] }) as { id: number; default_code: string | false; type: string }[]) {
        if (p.default_code && p.type !== "service") skuOf.set(p.id, p.default_code);
      }
    }
    const skusOfNote = new Map<number, Set<string>>();
    for (const l of lines) {
      const sku = l.product_id ? skuOf.get(l.product_id[0]) : undefined;
      if (!sku) continue;
      if (!skusOfNote.has(l.move_id[0])) skusOfNote.set(l.move_id[0], new Set());
      skusOfNote.get(l.move_id[0])!.add(sku);
    }
    diag.creditNotes = notes.length;
    for (const column of loop) {
      for (const market of MARKETS) {
        const week = notes.filter((n) => n.company_id?.[0] === COMPANY[market] && n.invoice_date && n.invoice_date >= dataFrom(column) && n.invoice_date < column);
        put("ops_credit_memos_value", market, column, t.round2(week.reduce((s, n) => s + Math.abs(Number(n.amount_untaxed_signed) || 0), 0)));
        const skus = new Set<string>();
        for (const n of week) for (const sku of skusOfNote.get(n.id) ?? []) skus.add(sku);
        put("ops_credit_memos_skus", market, column, skus.size);
      }
    }
  }

  // ---- what was assembled (Odoo's manufacturing orders) ------------------------------
  if (has(ASSEMBLY_KEYS)) {
    const made = await odoo("mrp.production", "search_read", [[["state", "=", "done"], ["date_finished", ">=", sinceOdoo], ["picking_type_id.warehouse_id.code", "in", Object.values(WAREHOUSE)]]], { fields: ["product_id", "product_qty", "date_finished", "picking_type_id"] }) as { product_id: [number, string]; product_qty: number; date_finished: string; picking_type_id: [number, string] }[];
    const ids = [...new Set(made.map((m) => m.product_id[0]))];
    const info = new Map<number, { code: string; sink: boolean }>();
    for (let i = 0; i < ids.length; i += 400) {
      for (const p of await odoo("product.product", "read", [ids.slice(i, i + 400)], { fields: ["default_code", "categ_id"] }) as { id: number; default_code: string | false; categ_id: [number, string] | false }[]) info.set(p.id, { code: p.default_code || "", sink: /sink/i.test(p.categ_id ? p.categ_id[1] : "") });
    }
    diag.manufacturingOrders = made.length;
    for (const column of loop) {
      for (const market of MARKETS) {
        const week = made.filter((m) => marketOf(m.picking_type_id) === market && inDays(t.isoOf(m.date_finished), dataFrom(column), column));
        const qty = (keep: (x: { code: string; sink: boolean }) => boolean) => week.reduce((s, m) => { const x = info.get(m.product_id[0]); return s + (x && keep(x) ? Number(m.product_qty) || 0 : 0); }, 0);
        put("ops_assembly_sinks", market, column, qty((x) => x.sink));
        put("ops_assembly_versa", market, column, qty((x) => x.code.startsWith("S-6")));
      }
    }
  }

  // ---- inventory counts (Odoo) -----------------------------------------------------
  // The week in progress at every run; a closed week only while it has no number yet (see ONCE above).
  if (has(COUNT_KEYS)) {
    const countRows = rows.filter((r) => ONCE.has(r.auto_key) && r.market && !String(r.id).startsWith("assume"));
    const { data: have, error } = countRows.length ? await admin.from("scorecard_values").select("metric_id").in("metric_id", countRows.map((r) => r.id)).eq("week_start", thisColumn) : { data: [], error: null };
    if (error) throw error;
    const stored = new Set((have ?? []).map((v: any) => v.metric_id));
    for (const market of marketsOf(COUNT_KEYS)) {
      for (const column of loop.filter((c) => c === runColumn || c === thisColumn)) {
        const mine = rows.filter((r) => ONCE.has(r.auto_key) && r.market === market);
        if (column === thisColumn && mine.every((r) => stored.has(r.id))) continue;
        const from = dataFrom(column);
        // The products whose last count falls in the week…
        const counted = await odoo("stock.quant", "read_group", [[["last_count_date", ">=", from], ["last_count_date", "<", column], ["location_id.usage", "=", "internal"], ["warehouse_id.code", "=", WAREHOUSE[market]]], ["product_id"], ["product_id"]], { lazy: false }) as unknown[];
        // …and those whose count moved the stock by more than 5 units.
        const adjusted = await odoo("stock.move", "search_read", [[["is_inventory", "=", true], ["state", "=", "done"], ["date", ">=", t.etMidnightUtc(from)], ["date", "<", t.etMidnightUtc(column)], "|", ["location_id.warehouse_id.code", "=", WAREHOUSE[market]], ["location_dest_id.warehouse_id.code", "=", WAREHOUSE[market]]]], { fields: ["product_id", "quantity"] }) as { product_id: [number, string]; quantity: number }[];
        const off = new Set(adjusted.filter((m) => Math.abs(Number(m.quantity) || 0) > 5).map((m) => m.product_id[0])).size;
        const closedAndStored = (r: Row) => column === thisColumn && stored.has(r.id);
        for (const r of mine) {
          if (closedAndStored(r)) continue;
          if (r.auto_key === "ops_cycle_count") put(r.auto_key, market, column, counted.length);
          else if (counted.length) put(r.auto_key, market, column, t.ratio(Math.max(0, counted.length - off), counted.length));
        }
      }
    }
  }

  const out: OpsOut[] = [];
  for (const column of loop) {
    for (const r of rows) {
      if (SNAPSHOT.has(r.auto_key) && column !== thisColumn) continue;
      const value = values.get(`${r.auto_key}|${r.market ?? ""}|${column}`);
      if (value == null) continue;
      out.push({ metricId: r.id, board: OPS_BOARD, market: r.market ?? "", name: r.name, key: r.auto_key, week: column, value, note: null });
    }
  }
  return out;
}

// ---- The "Operations · Detailed" tab: the warehouse's numbers day by day ----------------
// user, 2026-12-03: "crear otra tab pero que diga Canadá y USA pero detailed, que va por día, se llena
// órdenes procesadas, retornos completos, retornos pendientes ATL, sinks assembled sale de Odoo, y Versa
// assemblies también; special activity permita typear como una nota". The PIM fills four of its rows, each
// the day's share of a weekly row above — so a week's days add up to the weekly number:
//   · orders processed — ShipStation's labels made that Eastern day on the country's account (no return labels);
//   · returns completed — the returns Odoo received that day at the country's warehouse;
//   · sinks assembled, Versa assemblies — the units of Odoo's manufacturing orders done that day there.
// Returns pending and Special activity are typed (Odoo holds no waiting return).
export const OPS_DAILY_KEYS = ["opsd_orders_processed", "opsd_returns_completed", "opsd_assembly_sinks", "opsd_assembly_versa"];
const DAILY_LABELS = ["opsd_orders_processed"];
const DAILY_RETURNS = ["opsd_returns_completed"];
const DAILY_ASSEMBLY = ["opsd_assembly_sinks", "opsd_assembly_versa"];
export interface OpsDailyOut { metricId: string; board: string; market: string; name: string; key: string; day: string; value: number }
// `days`: the Eastern days asked for, oldest first, none after today. `labelsAt`: when ShipStation's labels were
// last copied (ms) — a day after it has no count yet, and its own day only once a label of it is in.
interface DailyCtx { admin: any; odoo: Odoo; rows: Row[]; days: string[]; labelsAt: number; diag: Record<string, any>; tools: OpsTools }

export async function operationsDailyValues({ admin, odoo, rows, days, labelsAt, diag, tools: t }: DailyCtx): Promise<OpsDailyOut[]> {
  if (!rows.length || !days.length) return [];
  const keys = new Set(rows.map((r) => r.auto_key));
  const has = (list: string[]) => list.some((k) => keys.has(k));
  const first = days[0];
  const after = t.addDays(days.at(-1)!, 1);
  const fromOdoo = t.etMidnightUtc(first);
  const inWindow = new Set(days);
  const weekend = (day: string) => t.weekday(day) === 0 || t.weekday(day) === 6;
  // key | market | day → number
  const values = new Map<string, number>();
  const add = (key: string, market: Market, day: string, n: number) => { if (inWindow.has(day)) values.set(`${key}|${market}|${day}`, (values.get(`${key}|${market}|${day}`) ?? 0) + n); };
  const known = new Set<string>(); // key|market|day whose number is known, also when it is 0

  if (has(DAILY_LABELS)) {
    const labels = await allRows(() => admin.from("shipstation_labels").select("account, created_at")
      .eq("voided", false).eq("is_return", false).gte("created_at", t.isoOf(fromOdoo)).lt("created_at", t.isoOf(t.etMidnightUtc(after))).order("created_at").order("label_id")) as { account: string; created_at: string }[];
    diag.dailyLabels = labels.length;
    for (const l of labels) if (l.account === "ca" || l.account === "us") add("opsd_orders_processed", l.account, t.etDayOf(l.created_at), 1);
    const syncDay = t.etDayOf(new Date(labelsAt).toISOString());
    for (const market of MARKETS) for (const day of days) {
      const k = `opsd_orders_processed|${market}|${day}`;
      // The labels are copied once in a while: a day after the last copy is not known, and the day of the copy
      // itself only says what was made before it — a 0 there would read as "no order processed today".
      if (day < syncDay || (day === syncDay && (values.get(k) ?? 0) > 0)) known.add(k);
    }
  }

  if (has(DAILY_RETURNS)) {
    const picks = await odoo("stock.picking", "search_read", [[["return_id", "!=", false], ["picking_type_code", "=", "incoming"], ["state", "=", "done"], ["date_done", ">=", fromOdoo], ["picking_type_id.warehouse_id.code", "in", Object.values(WAREHOUSE)]]], { fields: ["date_done", "picking_type_id"] }) as { date_done: string; picking_type_id: [number, string] }[];
    diag.dailyReturns = picks.length;
    for (const p of picks) { const market = marketOf(p.picking_type_id); if (market) add("opsd_returns_completed", market, t.etDayOf(t.isoOf(p.date_done)), 1); }
    for (const market of MARKETS) for (const day of days) known.add(`opsd_returns_completed|${market}|${day}`);
  }

  if (has(DAILY_ASSEMBLY)) {
    const made = await odoo("mrp.production", "search_read", [[["state", "=", "done"], ["date_finished", ">=", fromOdoo], ["picking_type_id.warehouse_id.code", "in", Object.values(WAREHOUSE)]]], { fields: ["product_id", "product_qty", "date_finished", "picking_type_id"] }) as { product_id: [number, string]; product_qty: number; date_finished: string; picking_type_id: [number, string] }[];
    const ids = [...new Set(made.map((m) => m.product_id[0]))];
    const info = new Map<number, { code: string; sink: boolean }>();
    for (let i = 0; i < ids.length; i += 400) {
      for (const p of await odoo("product.product", "read", [ids.slice(i, i + 400)], { fields: ["default_code", "categ_id"] }) as { id: number; default_code: string | false; categ_id: [number, string] | false }[]) info.set(p.id, { code: p.default_code || "", sink: /sink/i.test(p.categ_id ? p.categ_id[1] : "") });
    }
    diag.dailyManufacturingOrders = made.length;
    for (const m of made) {
      const market = marketOf(m.picking_type_id);
      const x = info.get(m.product_id[0]);
      if (!market || !x) continue;
      const day = t.etDayOf(t.isoOf(m.date_finished));
      const qty = Number(m.product_qty) || 0;
      // The weekly rows' own groups: every sink, and the Versa line (S-6) apart.
      if (x.sink) add("opsd_assembly_sinks", market, day, qty);
      if (x.code.startsWith("S-6")) add("opsd_assembly_versa", market, day, qty);
    }
    for (const key of DAILY_ASSEMBLY) for (const market of MARKETS) for (const day of days) known.add(`${key}|${market}|${day}`);
  }

  const out: OpsDailyOut[] = [];
  for (const r of rows) {
    if (!r.market) continue;
    for (const day of days) {
      const k = `${r.auto_key}|${r.market}|${day}`;
      if (!known.has(k)) continue;
      const value = values.get(k) ?? 0;
      // A weekend without work stays empty: a row of zeros every Saturday and Sunday says nothing.
      if (value === 0 && weekend(day)) continue;
      out.push({ metricId: r.id, board: OPS_DAILY_BOARD, market: r.market, name: r.name, key: r.auto_key, day, value });
    }
  }
  return out;
}

// ---- the Company tab's credit memos ------------------------------------------------------------------------
// user, 2026-12-03: "En el EOS de company me dicen que faltan los credit memos". Each country's TOTAL of a
// week: every posted customer credit note of its company, whoever the customer is, before tax, in the
// company's currency — the same notes and the same reading as "Credit memos ($)" above. The Company tab lists
// what each marketplace was credited (its own tab's Returns Value $) and, under them, this total; what is left
// between the two is the customers that are no marketplace (dealers). It is kept in the tab's own table,
// scorecard_company_values (key "credit_memos:<market>"), since the people who see that tab are not the ones
// who see this one. Worked out with this board's runs, whose jobs already cover every column.
export async function companyCreditMemos({ odoo, loop, tools: t }: { odoo: Odoo; loop: string[]; tools: Pick<OpsTools, "addDays" | "round2"> }): Promise<{ key: string; week: string; value: number }[]> {
  if (!loop.length) return [];
  const oldest = [...loop].sort()[0];
  const notes = await odoo("account.move", "search_read", [[["move_type", "=", "out_refund"], ["state", "=", "posted"], ["invoice_date", ">=", t.addDays(oldest, -7)], ["company_id", "in", Object.values(COMPANY)]]], { fields: ["invoice_date", "company_id", "amount_untaxed_signed"] }) as { invoice_date: string | false; company_id: [number, string]; amount_untaxed_signed: number }[];
  const out: { key: string; week: string; value: number }[] = [];
  for (const column of loop) {
    for (const market of MARKETS) {
      // a column's data week: the 7 days before its Sunday
      const week = notes.filter((n) => n.company_id?.[0] === COMPANY[market] && n.invoice_date && n.invoice_date >= t.addDays(column, -7) && n.invoice_date < column);
      out.push({ key: `credit_memos:${market}`, week: column, value: t.round2(week.reduce((s, n) => s + Math.abs(Number(n.amount_untaxed_signed) || 0), 0)) });
    }
  }
  return out;
}
