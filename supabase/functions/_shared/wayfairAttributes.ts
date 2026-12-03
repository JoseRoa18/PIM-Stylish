// Wayfair taxonomy attribute mapping — PIM product → value for a Wayfair
// attribute TITLE. Shared by wayfair-push-attributes (spec updates on live
// items) and wayfair-add-products (Product Addition v2), so a listing is
// created with exactly the values a later audit would push.
//
// Rules are keyed by attribute title (the API exposes titles per class);
// exact titles first, then axis patterns. A rule returning "" means "no PIM
// value; skip".

import { channelCategory, isFaucetCategory, isKitchenFaucetCategory } from "./categories.js";
import { faucetFinish, faucetIncluded, faucetMaterial, faucetType } from "./includedFaucet.js";

export type Product = Record<string, unknown> & { attributes?: Record<string, unknown> };
export const attr = (p: Product) => (p.attributes ?? {}) as Record<string, unknown>;

export const num = (v: unknown): string => {
  if (v == null || v === "") return "";
  const m = String(v).match(/-?\d+(\.\d+)?/);
  return m ? m[0] : "";
};
export const yesNo = (v: unknown): string => {
  if (v == null || v === "") return "";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  const s = String(v).toLowerCase();
  if (s.includes("yes") || s === "true" || s === "1") return "Yes";
  if (s.includes("no") || s === "false" || s === "0") return "No";
  return "";
};
export const dim = (p: Product, group: string, axis: string): string => {
  const g = attr(p)[group] as Record<string, unknown> | undefined;
  return num(g?.[axis]);
};

// PIM finish → Wayfair "Finish" valid values (mirrors the Excel export aliases)
export const FINISH_ALIAS: Record<string, string> = {
  "brushed stainless steel": "Stainless Steel",
  "grey": "Matte Grey",
  "gray": "Matte Grey",
  "black": "Matte Black",
  "white": "Matte White",
  "graphite black": "Gunmetal Black",
  "nano graphite black dura-tek": "Gunmetal Black",
  // Bare "Dura-Tek" (outdoor/utility sinks) is a protective coating on
  // STAINLESS sinks — the visible finish Wayfair's list can express is
  // Stainless Steel.
  "dura-tek": "Stainless Steel",
  // Validated against the templates' Valid Values sheets 2026-08-19.
  "glossy black": "Gloss Black",
  "gunmetal": "Gun Metal",
  "matte black with brushed gold": "Matte Black; Brushed Gold",
  "dark grey": "Matte Grey",
  "dark gray": "Matte Grey",
};
// Raw PIM finish; the alias to Wayfair's canonical option is applied by the
// caller only when the literal value isn't already accepted.
export const finish = (v: unknown): string => (v ? String(v) : "");

// ---- Category / accessory helpers (rules below) ----
export type RuleValue = string | string[];
// The category the channels know the product by: a Kitchen Faucet Combo /
// Cold Water Tap reads kitchen_faucet, a colander or rack filed as an
// Accessory reads colander_drying_rack (categories.js).
const cat = (p: Product) => String(channelCategory(p) ?? "");
export const isSinkCat = (p: Product) => /sink/.test(cat(p));
export const isFaucetCat = (p: Product) => isFaucetCategory(cat(p));
const isKitchenLike = (p: Product) => /kitchen_sink|bar_prep_sink/.test(cat(p));
const isBathSink = (p: Product) => cat(p) === "bathroom_sink";
const isUtilitySink = (p: Product) => /laundry_sink|outdoor_sink/.test(cat(p));
const isAccessory = (p: Product) => cat(p) === "accessory";
// Kitchen Faucet Combo and Cold Water Tap are kitchen faucets too.
const isKitchenFaucet = (p: Product) => isKitchenFaucetCategory(cat(p));
const dna = (v: unknown) => /does\s*no/i.test(String(v ?? "")); // "Does Not Apply" / "Does not Appy" / "Does No Apply"
const yesNoOrDna = (v: unknown): string => (dna(v) ? "Does Not Apply" : yesNo(v));
const oneOf = (v: unknown, options: string[]): string => {
  const x = String(v ?? "").trim().toLowerCase();
  if (!x) return "";
  return options.find((o) => o.toLowerCase() === x) ?? "";
};
const listOf = (v: unknown): string[] =>
  Array.isArray(v) ? v.map((x) => String(x ?? "").trim()).filter(Boolean)
    : String(v ?? "").trim() ? String(v).split(/[;,/]|\band\b/i).map((x) => x.trim()).filter(Boolean) : [];
const accessories = (p: Product): string[] => listOf(attr(p).accessories_included);
const bullets = (p: Product): string => listOf(attr(p).bullet_points).join(" ");
// "ST-03 Strainer (x2)" → 2; "A-04 Colander" → 1
const countIn = (items: string[], re: RegExp): number =>
  items.filter((a) => re.test(a)).reduce((n, a) => n + (Number(a.match(/\(x\s*(\d+)\)/i)?.[1]) || 1), 0);
// Model codes in accessory lines ("ST-05 Strainer (x2)" → ST-05; "ST03 Strainer" → ST-03)
const codesIn = (items: string[], re: RegExp): string[] =>
  [...new Set(items.filter((a) => re.test(a)).map((a) => a.match(/\b([A-Z]{1,2})-?(\d{2,4}[A-Z]{0,3})\b/)?.slice(1).join("-") ?? "").filter(Boolean))];
const partList = (v: unknown): string => {
  const parts = listOf(v).map((x) => x.trim()).filter((x) => x && !/does not app/i.test(x));
  return parts.length ? parts.join(", ") : /does not app/i.test(String(v ?? "")) ? "Does Not Apply" : "";
};
const installText = (p: Product) =>
  `${attr(p).installation_type ?? ""} ${listOf(attr(p).installation_types).join(" ")} ${p.product_type ?? ""}`.toLowerCase();
const isFarmhouse = (p: Product) => /farm|apron/.test(installText(p));
const soundDampened = (p: Product) => /sound|noise|quiet|dampen/i.test(bullets(p)) || /sound|noise|quiet/i.test(String(p.description ?? ""));
const hasWarranty = (p: Product) => Boolean(attr(p).warranty || attr(p).warranty_length);
const holes = (p: Product) => Number(num(attr(p).number_of_installation_holes)) || 0;
const handleCount = (p: Product) => Number(num(attr(p).number_of_handles)) || 0;

// Wayfair's "Overall Shape" list carries BOTH forms of a shape — "Rectangle"
// and "Rectangular", "Circle", "Circular" and "Round" (the Valid Values of its
// Product Addition templates, classes 628 and 588) — so the PIM's own word is a
// valid answer and is the one sent, and a listing that already holds the other
// form says the same thing: it is left as it is. Until 2026-11-26 the rule sent
// the noun whatever the listing held, so the push offered to change a
// "Rectangular" that was right (Vladimir: "why use rectangle when the correct
// term is rectangular, just as it appears on the product itself?").
const SHAPE_FORMS: { re: RegExp; forms: string[] }[] = [
  { re: /rect/, forms: ["Rectangular", "Rectangle"] },
  { re: /squar/, forms: ["Square"] },
  { re: /round|circ/, forms: ["Round", "Circular", "Circle"] },
  { re: /oval/, forms: ["Oval"] },
  { re: /d-?shap/, forms: ["D-Shaped"] },
];
/**
 * Every way Wayfair writes the shape `word` names, the word itself first when
 * it is one of them; [] when it is no shape of a sink. The push and the new
 * listing choose from these against Wayfair's own list.
 */
export const shapeForms = (word: unknown): string[] => {
  const w = String(word ?? "").trim().toLowerCase();
  const hit = w ? SHAPE_FORMS.find((s) => s.re.test(w)) : undefined;
  if (!hit) return [];
  const own = hit.forms.find((f) => f.toLowerCase() === w);
  return own ? [own, ...hit.forms.filter((f) => f !== own)] : [...hit.forms];
};

// Sinks: the PIM's Sink Shape, in Wayfair's spelling (see shapeForms);
// faucets: from the PIM's Overall Shape field, else the spout type.
export const overallShape = (p: Product): string => {
  if (isFaucetCat(p)) {
    const explicit = String(attr(p).overall_shape ?? "").trim();
    if (explicit) return explicit;
    const spout = String(attr(p).spout_type ?? "").toLowerCase();
    if (/gooseneck|high arc/.test(spout)) return "Gooseneck / High Arc";
    if (/rigid|straight|fixed/.test(spout)) return "Straight";
    if (/low arc|curved/.test(spout)) return "Curved";
    return "";
  }
  return shapeForms(attr(p).sink_shape ?? p.shape)[0] ?? "";
};
// Wayfair's "Mounting / Installation" (multi). "Mounting / Installation
// Required" rides along on every item Wayfair holds for us.
export const mountingInstallation = (p: Product): string[] => {
  if (isFaucetCat(p)) {
    const m = `${attr(p).mounting_type ?? ""} ${attr(p).installation_type ?? ""}`.toLowerCase();
    const out: string[] = [];
    if (/wall/.test(m)) out.push("Wall");
    else if (/vessel/.test(m)) out.push("Vessel");
    else if (/single|one hole|1 hole/.test(m) || holes(p) === 1) out.push("Single-Hole");
    else if (/widespread/.test(m) || Number(num(attr(p).faucet_centers)) >= 8) out.push("Widespread");
    else if (/centerset/.test(m) || Number(num(attr(p).faucet_centers)) === 4) out.push("Centerset");
    return out.length ? [...out, "Mounting / Installation Required"] : [];
  }
  const t = installText(p);
  if (!t.trim()) return [];
  const out = new Set<string>();
  if (/dual/.test(t)) { out.add("Drop-In"); out.add("Dual Mount"); out.add("Undermount"); }
  if (/under/.test(t)) out.add("Undermount");
  if (/drop|top ?mount/.test(t)) out.add("Drop-In");
  if (/farm|apron/.test(t)) out.add("Farmhouse / Apron");
  if (/wall/.test(t)) out.add("Wall");
  if (/vessel/.test(t)) out.add("Vessel");
  return out.size ? [...out, "Mounting / Installation Required"] : [];
};
export const drainPlacement = (p: Product): string => {
  const d = String(attr(p).drain_hole_location ?? attr(p).drain_position ?? "").toLowerCase();
  if (!d) return "";
  // Wayfair's list: Front, Back, Centre, Left, Right, Reversible, Centre-Back, Centre-Front.
  if (/revers/.test(d)) return "Reversible";
  if (/(rear|back).*cent|cent.*(rear|back)/.test(d)) return "Centre-Back";
  if (/front.*cent|cent.*front/.test(d)) return "Centre-Front";
  if (/rear|back/.test(d)) return "Back";
  if (/front/.test(d)) return "Front";
  if (/left/.test(d)) return "Left";
  if (/right/.test(d)) return "Right";
  if (/cent/.test(d)) return "Centre";
  return "";
};
export const piecesIncluded = (p: Product): string[] => {
  const out = new Set<string>();
  if (isFaucetCat(p)) {
    const a = attr(p);
    if (yesNo(a.supply_line_included) === "Yes") out.add("Supply Line");
    if (yesNo(a.aerator_included) === "Yes") out.add("Aerator");
    if (yesNo(a.valve_included) === "Yes") out.add("Valve");
    if (yesNo(a.handles_included) === "Yes") out.add("Handle(s)");
    if (yesNo(a.deck_plate_included) === "Yes") out.add("Deck Plate");
    if (/drain/i.test(accessories(p).join(" "))) out.add("Drain Assembly");
    return [...out];
  }
  const acc = accessories(p).join(" | ").toLowerCase();
  // Bathroom Sinks class lists only: Drain Assembly, Faucet, P-Trap, Pedestal, Supply Line.
  if (isBathSink(p)) {
    if (/drain/.test(acc)) out.add("Drain Assembly");
    if (faucetIncluded(p)) out.add("Faucet");
    return [...out];
  }
  if (/cutting board|bamboo board/.test(acc)) out.add("Cutting Board");
  if (/colander/.test(acc) && !isUtilitySink(p)) out.add("Colander");
  if (/strainer/.test(acc) || attr(p).strainer_model) { out.add("Basket Strainer"); out.add("Drain Assembly"); }
  if ((/grid/.test(acc) || attr(p).includes_grids === true) && !isUtilitySink(p)) out.add("Sink Grid");
  if (faucetIncluded(p)) out.add("Faucet");
  if (/soap/.test(acc) && !isUtilitySink(p)) out.add("Soap / Lotion Dispenser");
  if (/template/.test(acc) && !isUtilitySink(p)) out.add("Cut Out Template");
  if (!isUtilitySink(p) && (/hardware|clip/.test(acc) || /under|dual|drop|top ?mount/.test(installText(p)))) out.add("Mounting Hardware");
  return [...out];
};
// A workstation sink SAYS so — in its Product Type, its title or its model
// name — or has the product page's Workstation switch on. An accessory alone
// does not make one: until 2026-11-26 a drying rack, a colander or a cutting
// board in the Includes list was enough, and the push wanted to turn C132 and
// C233 (dual-mount sinks sold with a roll-up drying rack, "Standard Kitchen
// Sink" on Wayfair) into "Kitchen Sink Workstation" (Vladimir: "eso no es
// cierto"). The switch OFF is no answer by itself: nine sinks named
// Workstation have it off. The same reading as Rona's file (ronaDscoExport).
// Only a sink is one: a "Workstation Drying Rack" is an accessory for them.
const isWorkstation = (p: Product) =>
  isSinkCat(p) && (attr(p).has_workstation === true ||
    /workstation/i.test(`${p.product_type ?? ""} ${attr(p).general_title_en ?? ""} ${p.model_name ?? ""}`));
export const productType = (p: Product): string => {
  if (isKitchenLike(p)) {
    if (isWorkstation(p)) return "Kitchen Sink Workstation";
    if (/bar|prep/i.test(`${cat(p)} ${p.product_type ?? ""}`)) return "Prep Sink";
    return "Standard Kitchen Sink";
  }
  if (cat(p) === "bathroom_faucet") return handleCount(p) <= 1 ? "Mono Basin Mixer" : "";
  if (isKitchenFaucetCategory(cat(p))) {
    // A cold water tap is Wayfair's "Cold Water Dispensers", what its K-147
    // listings hold: read as any kitchen faucet it came out "Single Handle
    // Kitchen Faucet", and the push wanted to change them (2026-11-26).
    if (String(p.category ?? "") === "cold_water_tap") return "Cold Water Dispensers";
    const t = `${p.product_type ?? ""} ${attr(p).spout_type ?? ""} ${attr(p).spray_type ?? ""} ${attr(p).general_title_en ?? ""}`;
    if (/pot ?filler/i.test(t)) return "Pot Filler";
    if (/\bbar\b|beverage|prep/i.test(t)) return "Bar Faucet";
    if (/pull.?down/i.test(t)) return "Pull-Down Faucet";
    if (handleCount(p) >= 2) return "Double Handle Kitchen Facuet";
    return "Single Handle Kitchen Faucet";
  }
  return "";
};
// Durability: the PIM tags (already Wayfair wording) or the material's defaults.
const DURABILITY_OK = /^(stain|scratch|heat|rust|tarnish|corrosion|fade|dent|weather|uv) resistant$|^non-staining$|^antimicrobial$/i;
export const durability = (p: Product): string[] => {
  const tags = listOf(attr(p).durability_tags).map((t) => t.replace(/^and\s+/i, "").replace(/\bresistant$/i, "Resistant").trim());
  const ok = tags.filter((t) => DURABILITY_OK.test(t)).map((t) => t.replace(/\b\w/g, (c) => c.toUpperCase()));
  if (ok.length) return [...new Set(ok)];
  const m = String(p.material ?? "").toLowerCase();
  if (/stainless/.test(m)) return ["Rust Resistant", "Stain Resistant", "Heat Resistant"];
  if (/quartz|granite|composite/.test(m)) return ["Scratch Resistant", "Stain Resistant", "Heat Resistant"];
  if (/brass|steel|zinc/.test(m)) return ["Rust Resistant", "Tarnish Resistant", "Corrosion Resistant"];
  return [];
};
// Plating = the coating named by the finish (faucets). Black / gunmetal /
// graphite finishes are coatings, not platings → Does Not Apply.
export const platingMaterial = (p: Product): string => {
  const explicit = String(attr(p).plating_material ?? "").trim();
  if (explicit) return explicit;
  const f = String(p.finish ?? "").toLowerCase();
  if (!f) return "";
  if (/chrome/.test(f)) return "Chrome";
  if (/nickel/.test(f)) return "Nickel";
  if (/stainless/.test(f)) return "Stainless Steel";
  if (/gold|brass/.test(f)) return "Brass";
  if (/bronze/.test(f)) return "Bronze";
  if (/copper/.test(f)) return "Copper";
  if (/black|gunmetal|graphite|white/.test(f)) return "Does Not Apply";
  return "";
};
export const title24 = (p: Product): string => {
  const v = String(attr(p).title_24_compliant ?? "").toLowerCase();
  if (!v || /ask/.test(v)) return "";
  if (/not|non|\bno\b/.test(v)) return "No";
  if (/compliant|yes|true/.test(v)) return "Yes";
  return "";
};
// cUPC-certified faucets are tested to ASME A112.18.1 / CSA B125.1.
export const plumbingFixtures = (p: Product): string => {
  const asme = String(attr(p).asme_csa_certified ?? "");
  if (/112\.18\.1/.test(asme)) return "ASME A112.18.1 / CSA B125.1";
  const cupc = `${attr(p).cupc_certified ?? ""} ${listOf(attr(p).safety_listings).join(" ")}`;
  if (/yes|cupc|upc/i.test(cupc)) return "ASME A112.18.1 / CSA B125.1";
  if (/^no$/i.test(String(attr(p).cupc_certified ?? ""))) return "No";
  return "";
};
const strainerCode = (p: Product): string => {
  const m = String(attr(p).strainer_model ?? "").toUpperCase().match(/^([A-Z]{1,2})-?(\d{2,4}[A-Z]{0,3})$/);
  if (m) return `${m[1]}-${m[2]}`;
  return codesIn(accessories(p), /strainer/i)[0] ?? "";
};
const includedYesNo = (p: Product, re: RegExp, extra = false) =>
  isSinkCat(p) ? (extra || accessories(p).some((a) => re.test(a)) ? "Yes" : "No") : "";
// Wayfair's conditionality: a count only exists when the piece is included;
// otherwise the count must be "Does Not Apply" (a "0" blocks the request).
const includedCount = (p: Product, re: RegExp, extra = 0) => {
  if (!isSinkCat(p)) return "";
  const n = countIn(accessories(p), re) || extra;
  return n > 0 ? String(n) : "Does Not Apply";
};
const includedCodes = (p: Product, re: RegExp, extra = "") =>
  isSinkCat(p) ? (extra || codesIn(accessories(p), re).join(", ") || "Does Not Apply") : "";
// Wayfair's "Compatible <piece> Part Number" is for a piece sold APART that fits
// the sink. When the piece comes WITH the sink — it is in "Pieces Included" —
// Wayfair's own rule wants "Does Not Apply" there ("Since 'Pieces Included' is
// set to 'Sink Grid', this value should be 'Does Not Apply'"), and one refused
// attribute blocks the whole request: every spec push of a kitchen sink sold
// with its grid, its cutting board or its colander was blocked for it, with the
// PIM saying "pushed" (found 2026-12-02; until then the rule sent the included
// piece's own model — G-612, A-906, A-06). Wayfair has no such rule for the
// basket strainer. The push applies the same to the Pieces Included a listing
// already holds (DNA_WHEN_PIECE_INCLUDED).
export const DNA_WHEN_PIECE_INCLUDED: Record<string, string> = {
  "Compatible Sink Grid Part Number": "Sink Grid",
  "Compatible Cutting Board Part Number": "Cutting Board",
  "Compatible Colander Part Number": "Colander",
  // A faucet sold with its deck plate (B-114): the same rule on Wayfair's side.
  "Compatible Deck Plate Part Number": "Deck Plate",
};
const compatibleCodes = (p: Product, title: string, re: RegExp, extra = "") =>
  isSinkCat(p) && piecesIncluded(p).includes(DNA_WHEN_PIECE_INCLUDED[title]) ? "Does Not Apply" : includedCodes(p, re, extra);
const sinkDNA = (p: Product, faucetValue: () => string = () => "") => (isSinkCat(p) ? "Does Not Apply" : faucetValue());
// What Wayfair asks about the faucet a sink comes with and the PIM does not
// keep (its features, a side spray): "Does Not Apply" on a sink sold without
// one. On a sink sold WITH its faucet (includedFaucet.js: S-520C1, S-520C2) the
// PIM says nothing here and Wayfair's own answer stays — until 2026-11-27 the
// push offered to turn S-520C1's faucet answers into "Does Not Apply".
const noFaucetDNA = (p: Product) => (isSinkCat(p) && !faucetIncluded(p) ? "Does Not Apply" : "");

// Our stainless sinks are 18/10 steel: the PIM says "Stainless Steel", Wayfair
// carries "Stainless Steel (18/10)" — the same thing (user rule 2026-09-16).
// Sinks only: the faucet classes list plain "Stainless Steel".
// A granite composite sink (the Pietra line) is "Granite" on Wayfair: the word
// its listings held, the one the Excel new-listing file writes, and the team's
// (user, 2026-12-03: "the material for the Pietra items is granite"). From
// 2026-09-16 this rule answered "Quartz" (the composite is 80% quartz), and the
// first spec pushes Wayfair applied — 2026-12-02 — wrote it over "Granite" on
// 17 listings.
export const wayfairMaterial = (p: Product): string => {
  const m = String(p.material ?? "").trim();
  const sink = /sink/.test(String(p.category ?? ""));
  if (sink && /^stainless steel$/i.test(m)) return "Stainless Steel (18/10)";
  if (sink && /granite/i.test(m)) return "Granite";
  return m;
};

// ---- Exact-title rules ----
export const EXACT_RULES: Record<string, (p: Product) => RuleValue> = {
  "Overall Length from End to End": (p) => dim(p, "external_dimensions_in", "length"),
  "Overall Width from Front to Back": (p) => dim(p, "external_dimensions_in", "width"),
  "Overall Height from Top to Bottom": (p) => dim(p, "external_dimensions_in", "depth"),
  "Basin Length - Side to Side": (p) => dim(p, "internal_dimensions_in", "length"),
  "Basin Width - Front to Back": (p) => dim(p, "internal_dimensions_in", "width"),
  "Basin Depth - Top to Bottom": (p) => dim(p, "internal_dimensions_in", "depth"),
  // Double-bowl sinks: Wayfair carries one depth per bowl (Kitchen Sinks
  // class; added 2026-09-16 so the audit compares them).
  "Left Basin/Tub Depth - Top to Bottom": (p) => num(attr(p).left_bowl_depth_in),
  "Right Basin/Tub Depth - Top to Bottom": (p) => num(attr(p).right_bowl_depth_in),
  "Overall Product Weight": (p) => num(p.weight_lb ?? attr(p).product_weight_lb),
  "Drain Diameter": (p) => num(p.drain_diameter_in ?? attr(p).drain_diameter_in),
  "Stainless Steel Gauge": (p) => num(p.gauge ?? attr(p).gauge),
  "Number of Basins": (p) => num(p.number_of_bowls ?? attr(p).number_of_bowls),
  "Basin Split": (p) => String(p.basin_split ?? attr(p).basin_split ?? ""),
  // The API's "Sink Shape" takes the PIM's own words ("Rectangular"); "Overall
  // Shape" is another attribute, whose list has both forms (see shapeForms).
  // The product page's field first: the old `shape` column is a leftover
  // (S-831WN held "Rectangle" there beside the page's "Rectangular").
  "Sink Shape": (p) => String(attr(p).sink_shape ?? p.shape ?? ""),
  "Material": (p) => wayfairMaterial(p),
  "Finish": (p) => finish(p.finish),
  "Warranty Length": (p) => String(attr(p).warranty_length ?? ""),
  // Wayfair's two answers are "Full" and "Limited" (what its listings hold); the
  // PIM's Warranty field also says "Full Warranty" (17 accessories), which
  // Wayfair refuses as a word of our own — and that blocks the whole request.
  "Full or Limited Warranty": (p) => {
    const w = String(attr(p).warranty ?? "");
    return /full/i.test(w) ? "Full" : /limited/i.test(w) ? "Limited" : "";
  },
  // A divider only exists on multi-basin sinks; single-bowl → Does Not Apply.
  "Short Height Divider": (p) => {
    const bowls = Number(num(p.number_of_bowls ?? attr(p).number_of_bowls));
    if (bowls > 0 && bowls <= 1) return "Does Not Apply";
    return yesNo(attr(p).low_divider);
  },
  // A workstation sink says so in its type, title or name, or has the switch
  // on (isWorkstation): its accessories alone do not say it.
  "Kitchen Sink Workstation": (p) => (isWorkstation(p) ? "Yes" : "No"),

  // ---- Rules added 2026-09-16 (the "has PIM data, no push rule" group) ----
  "Mounting / Installation": (p) => mountingInstallation(p),
  "Mounting / Installation Required": (p) => (isSinkCat(p) || isFaucetCat(p) ? "Yes" : ""),
  "Product Type": (p) => productType(p),
  "Overall Shape": (p) => overallShape(p),
  "Drain Placement": (p) => (isSinkCat(p) ? drainPlacement(p) : ""),
  "Minimum Base Cabinet Width - Side to Side": (p) => num(attr(p).min_external_cabinet_size_in),
  "Pieces Included": (p) => piecesIncluded(p),
  "Durability": (p) => durability(p),
  "Sound Dampening": (p) => (isSinkCat(p) ? (soundDampened(p) ? "Yes" : "No") : ""),
  "General Features": (p) => (isSinkCat(p) && soundDampened(p) ? ["Sound Dampening"] : []),
  "Accessories Included": (p) => (isSinkCat(p) ? (accessories(p).length ? "Yes" : "No") : ""),
  "Basket Strainer Included": (p) => includedYesNo(p, /strainer/i, Boolean(attr(p).strainer_model)),
  "Number of Basket Strainers Included": (p) => includedCount(p, /strainer/i, attr(p).strainer_model ? 1 : 0),
  "Compatible Basket Strainer Part Number": (p) => includedCodes(p, /strainer/i, strainerCode(p)),
  "Sink Grid Included": (p) => includedYesNo(p, /grid/i, attr(p).includes_grids === true),
  // Count only when an accessory line states it; a bare includes_grids flag
  // says nothing about how many (C126L ships 2 with a single bowl).
  "Number of Sink Grids Included": (p) =>
    (isSinkCat(p) && !accessories(p).some((a) => /grid/i.test(a)) && attr(p).includes_grids === true) ? "" : includedCount(p, /grid/i),
  "Compatible Sink Grid Part Number": (p) =>
    compatibleCodes(p, "Compatible Sink Grid Part Number", /grid/i, /^[A-Z]-?\d/i.test(String(attr(p).grids_model_code ?? "")) ? String(attr(p).grids_model_code) : ""),
  "Colander Included": (p) => includedYesNo(p, /colander/i),
  "Number of Colanders Included": (p) => includedCount(p, /colander/i),
  "Compatible Colander Part Number": (p) => compatibleCodes(p, "Compatible Colander Part Number", /colander/i),
  "Cutting Board Included": (p) => includedYesNo(p, /cutting board|bamboo board/i),
  "Number of Cutting Boards Included": (p) => includedCount(p, /cutting board|bamboo board/i),
  "Compatible Cutting Board Part Number": (p) => compatibleCodes(p, "Compatible Cutting Board Part Number", /cutting board|bamboo board/i),
  "Soap / Lotion Dispenser Included": (p) => includedYesNo(p, /soap/i),
  "Number of Soap Dispensers Included": (p) => includedCount(p, /soap/i),
  "Overflow Hole": (p) => (isSinkCat(p) ? (yesNo(attr(p).overflow) || (attr(p).overflow_location ? "Yes" : "No")) : ""),
  "Overflow Included": (p) => (isSinkCat(p) ? (yesNo(attr(p).overflow) || (attr(p).overflow_location ? "Yes" : "No")) : ""),
  "Faucet Holes": (p) => (isSinkCat(p) ? (holes(p) > 0 ? "Yes" : "No") : ""),
  // Hole-less sinks answer Does Not Apply here (Wayfair's "Faucet Holes" = No conditionality).
  "Number of Faucet Holes": (p) => {
    const n = (isSinkCat(p) && num(attr(p).number_of_faucet_holes)) || num(attr(p).number_of_installation_holes);
    return isSinkCat(p) && n !== "" && Number(n) === 0 ? "Does Not Apply" : n;
  },
  // A sink sold with its faucet (user, 2026-11-27): the product page's Faucet
  // Included switch, and Faucet Finish = the finish of that faucet as the PIM
  // has it (free text on Wayfair). A sink without one answers "Does Not Apply";
  // one with a faucet whose finish the PIM lacks says nothing, and Wayfair's
  // stays. The count is said only where the Included Accessories name the faucet.
  "Faucet Included": (p) => (isSinkCat(p) ? (faucetIncluded(p) ? "Yes" : "No") : ""),
  "Number of Faucets Included": (p) => {
    if (!isSinkCat(p)) return "";
    if (!faucetIncluded(p)) return "Does Not Apply";
    const n = countIn(accessories(p).filter((a) => !/faucet holes?/i.test(a)), /faucet/i);
    return n > 0 ? String(n) : "";
  },
  "Faucet Finish": (p) => (isSinkCat(p) ? (faucetIncluded(p) ? faucetFinish(p) : "Does Not Apply") : ""),
  "Faucet Hole Diameter": (p) => sinkDNA(p),
  // Its material and its kind are the PIM's too (user, the same day: "agrega
  // también Faucet Material y Faucet Type"), as the product page has them; the
  // push sends them only in a word Wayfair's own list has. Empty in the PIM =
  // nothing said, so Wayfair's stays.
  "Faucet Material": (p) => (isSinkCat(p) ? (faucetIncluded(p) ? faucetMaterial(p) : "Does Not Apply") : ""),
  "Faucet Type": (p) => (isSinkCat(p) ? (faucetIncluded(p) ? faucetType(p) : "Does Not Apply") : ""),
  "Faucet Features": (p) => noFaucetDNA(p),
  "Side Spray Included": (p) => noFaucetDNA(p),
  // Faucet Centers is a number on faucets (0 = one-hole), Does Not Apply on sinks.
  "Faucet Centers": (p) => sinkDNA(p, () => num(attr(p).faucet_centers) || (holes(p) === 1 ? "0" : "")),
  // A sink has a deck thickness of its own — the thickest countertop it mounts
  // on, the product page's Max Deck Thickness, asked of every kitchen-type
  // sink — so the PIM's number goes, on a sink as on a faucet. Until 2026-11-27
  // a sink answered "Does Not Apply" whatever the PIM held, and the push
  // offered to wipe a number that was right (S-131W: 1.5 in the PIM and on
  // Wayfair). A product the PIM has no number for says nothing here, so
  // Wayfair's own answer stays.
  "Maximum Thickness - Deck": (p) => num(attr(p).max_deck_thickness_in),
  "Maximum Flow Rate": (p) => (isFaucetCat(p) ? num(attr(p).max_flow_rate) : ""),
  "Apron Included": (p) => (isSinkCat(p) ? (isFarmhouse(p) ? "Yes" : "No") : ""),
  "Mounting Hardware Included": (p) => (isSinkCat(p) ? (piecesIncluded(p).includes("Mounting Hardware") ? "Yes" : "No") : ""),
  "Drain Included": (p) => (isSinkCat(p) ? (piecesIncluded(p).includes("Basket Strainer") ? "Yes" : "No") : ""),
  "Drain Assembly Included": (p) => (piecesIncluded(p).includes("Drain Assembly") ? "Yes" : (isSinkCat(p) || isFaucetCat(p) ? "No" : "")),
  "Sink Basket Strainer - Diameter": (p) => (isSinkCat(p) ? num(attr(p).drain_diameter_in) : ""),
  // ONE answer of Wayfair's list — "No Warranty", "Full Warranty", "Limited
  // Warranty" on every class read on 2026-12-02. Until that day the rule sent
  // "Warranty Included" beside it, a word that list no longer has ("Custom
  // entries are not allowed for this field"), and Wayfair blocked every spec
  // push for it: 78 pushes of 71 products from 2026-11-22, none applied. A
  // product the PIM names no warranty for says nothing, so Wayfair's stays.
  "Warranty": (p) => (hasWarranty(p) ? (/full/i.test(String(attr(p).warranty ?? "")) ? "Full Warranty" : "Limited Warranty") : ""),
  "Product Warranty": (p) => (hasWarranty(p) ? "Yes" : ""),
  // Faucets
  "Handle Material": (p) => String(attr(p).handle_material ?? ""),
  "Handle Style": (p) => String(attr(p).handle_style ?? ""),
  "Spout Type": (p) => (isFaucetCat(p) ? String(attr(p).spout_type ?? "") : ""),
  "Swivel": (p) => (isFaucetCat(p) ? yesNo(attr(p).swivel_spout) : ""),
  "Aerator Included": (p) => (isFaucetCat(p) ? yesNo(attr(p).aerator_included) : ""),
  "Valve Included": (p) => (isFaucetCat(p) ? yesNo(attr(p).valve_included) : ""),
  "Supply Line Included": (p) => (isFaucetCat(p) ? yesNo(attr(p).supply_line_included) : ""),
  "Deck Plate Included": (p) => (isFaucetCat(p) ? yesNo(attr(p).deck_plate_included) : ""),
  "Handle(s) Included": (p) => (isFaucetCat(p) ? yesNo(attr(p).handles_included) : ""),
  "Compatible Deck Plate Part Number": (p) =>
    (isFaucetCat(p) ? (piecesIncluded(p).includes("Deck Plate") ? "Does Not Apply" : partList(attr(p).compatible_deck_plate)) : ""),
  "Compatible Drain Assembly Part Number": (p) => (isFaucetCat(p) ? partList(attr(p).compatible_drain_assembly) : ""),
  "Laminar Flow": (p) => (isFaucetCat(p) ? yesNo(attr(p).laminar_flow) : ""),
  "Plating Material": (p) => (isFaucetCat(p) ? platingMaterial(p) : ""),
  "Plumbing Fixtures Compliant": (p) => (isFaucetCat(p) ? plumbingFixtures(p) : ""),
  "Title 24 - California Code of Regulations": (p) => title24(p),

  // ---- Added 2026-09-16 ("dale con toda"): kitchen faucets, bathroom sinks,
  // utility sinks, accessories, and the factual constants of our catalog ----

  // Kitchen faucets (vocabularies from the live items / class 653 questions)
  "Spray Type": (p) => (isKitchenFaucet(p) ? (dna(attr(p).spray_type) ? "Does Not Apply" : oneOf(attr(p).spray_type, ["Pull Down", "Pull Out", "Pot Filler", "Side Spray", "Pre-Rinse"])) : ""),
  "Spray Function Activation": (p) => (isKitchenFaucet(p) ? (dna(attr(p).spray_function_activation) ? "Does Not Apply" : oneOf(attr(p).spray_function_activation, ["Spray Head Button", "Lever", "Toggle", "Diverter"])) : ""),
  "Lock Type": (p) => (isKitchenFaucet(p) ? (dna(attr(p).lock_type) ? "Does Not Apply" : oneOf(attr(p).lock_type, ["Self Retracting", "Magnetic Docking", "Magnetic Holder"])) : ""),
  "Cartridge Type": (p) => (isFaucetCat(p) ? (/ceramic/i.test(String(attr(p).cartridge_type ?? "")) ? "Ceramic Disc Cartridge" : "") : ""),
  "Installation Hole Diameter": (p) => (isFaucetCat(p) ? num(attr(p).install_hole_diameter_in) : ""),
  "Maximum Deck Thickness": (p) => num(attr(p).max_deck_thickness_in),
  "Connection Size": (p) => (isFaucetCat(p) ? num(attr(p).connection_size) : ""),
  "Swivel Spout": (p) => (isFaucetCat(p) ? yesNo(attr(p).swivel_spout) : ""),
  "Spray Included": (p) => (isKitchenFaucet(p) ? yesNo(attr(p).spray_included) : ""),
  "Lead Free": (p) => (isFaucetCat(p) ? yesNo(attr(p).lead_free) : ""),
  "Instant Hot and Cold Water Dispenser": (p) => (isKitchenFaucet(p) ? yesNo(attr(p).hot_cold_dispenser) : ""),
  "Sensor Type": (p) => (isKitchenFaucet(p) ? (/touchless|sensor|motion/i.test(String(attr(p).spray_function_activation ?? "")) ? "Touchless" : "No Sensor") : ""),
  "California Water Regulation Compliant": (p) => (isFaucetCat(p) ? yesNo(attr(p).title_20_compliant) || (/title 20/i.test(String(attr(p).title_20_compliant ?? "")) ? "Yes" : "") : ""),
  "Additional Hardware Required (Not Included)": (p) => (isFaucetCat(p) && yesNo(attr(p).handles_included) === "Yes" ? "All Hardware Included" : ""),
  // Our faucets are manual: no electrics, sensors, tanks, filtration or lights.
  "Electric": (p) => (isFaucetCat(p) ? "No" : ""),
  "Plug-In": (p) => (isFaucetCat(p) || isSinkCat(p) ? "No" : ""),
  "LED Light": (p) => (isFaucetCat(p) ? "No" : ""),
  "Filtration System Included": (p) => (isFaucetCat(p) ? "No" : ""),
  "Hot Water Tank Included": (p) => (isFaucetCat(p) ? "No" : ""),
  "Power Supply Unit Included": (p) => (isFaucetCat(p) ? "No" : ""),
  "Automatic Shutoff": (p) => (isFaucetCat(p) ? "No" : ""),
  "Smart Enabled": (p) => (isFaucetCat(p) ? "No" : ""),

  // Bathroom sinks (class 588)
  "Compatible Faucet Type": (p) => (isBathSink(p) ? oneOf(attr(p).compatible_faucet_type, ["Widespread Faucet", "Single Hole Faucet", "Centerset Faucet", "Vessel Sink Faucet", "Wall Mounted Faucet", "Deck Mounted Faucet", "Minispread"]) || (dna(attr(p).compatible_faucet_type) ? "Does Not Apply" : "") : ""),
  "Dual Mount Installation Type": (p) => (isBathSink(p) ? mountingInstallation(p).filter((v) => ["Console", "Pedestal", "Drop-In", "Undermount", "Vessel", "Wall Mount"].includes(v)) : []),
  "Compatible Pedestal Part Number": (p) => (isBathSink(p) ? partList(attr(p).compatible_pedestal) : ""),

  // Utility sinks (class 875)
  "Location": (p) => (cat(p) === "outdoor_sink" ? "Indoor / Outdoor" : ""),
  "Outdoor Use": (p) => (cat(p) === "outdoor_sink" ? "Yes" : ""),
  "Faucet Mount Type": (p) => (isUtilitySink(p) ? (holes(p) === 0 ? "Does Not Apply" : holes(p) === 1 ? "Single Hole" : "") : ""),
  "Gauge": (p) => (isUtilitySink(p) ? num(attr(p).gauge ?? attr(p).material_gauge) : ""),
  "Basket Strainer Diameter": (p) => (isUtilitySink(p) ? num(attr(p).drain_diameter_in) : ""),
  "Drain Connection Diameter": (p) => (isUtilitySink(p) ? num(attr(p).drain_diameter_in) : ""),
  "Handcrafted": (p) => (isUtilitySink(p) ? (/hand/i.test(String(attr(p).construction_method ?? "")) ? "Yes" : "") : ""),
  // Plain drop-in / undermount utility sinks: none of the cabinet-style extras.
  "Legs Included": (p) => (isUtilitySink(p) ? "No" : ""),
  "Cabinets Included": (p) => (isUtilitySink(p) ? "No" : ""),
  "Backsplash Included": (p) => (isUtilitySink(p) ? "No" : ""),
  "Drain Board Included": (p) => (isUtilitySink(p) ? "No" : ""),
  "Basin Rack Included": (p) => (isUtilitySink(p) ? "No" : ""),
  "Faucet Mounting Kit Included": (p) => (isUtilitySink(p) ? "No" : ""),
  "Portable": (p) => (isUtilitySink(p) ? "No" : ""),
  "Pre-Drilled Holes": (p) => (isUtilitySink(p) ? (holes(p) > 0 ? "Yes" : "No") : ""),
  "Wheels / Casters Included": (p) => (isUtilitySink(p) ? "No" : ""),
  "Shelves Included": (p) => (isUtilitySink(p) ? "No" : ""),
  "Mirror Included": (p) => (isUtilitySink(p) ? "No" : ""),
  "Soap Dish Included": (p) => (isUtilitySink(p) ? "No" : ""),
  "Trim Kit Included": (p) => (isUtilitySink(p) ? "No" : ""),
  "Washboard Included": (p) => (isUtilitySink(p) ? "No" : ""),
  "Pedal Included": (p) => (isUtilitySink(p) ? "No" : ""),
  "Removable Legs": (p) => (isUtilitySink(p) ? "No" : ""),
  "Leg Glides Included": (p) => (isUtilitySink(p) ? "No" : ""),
  "Flange/Escutcheon Included": (p) => (isUtilitySink(p) ? "No" : ""),
  "Pull-Out Faucet Head": (p) => (isUtilitySink(p) ? "No" : ""),

  // Accessories (cutting boards, colanders, racks…)
  "Carving Board Juice Grooves": (p) => (isAccessory(p) ? yesNo(attr(p).juice_grooves) : ""),
  "Reversible": (p) => (isAccessory(p) ? yesNo(attr(p).reversible) : ""),
  "Flexible Cutting Board": (p) => (isAccessory(p) ? yesNo(attr(p).flexible_cutting_board) : ""),
  "Over The Sink": (p) => (isAccessory(p) ? yesNo(attr(p).over_the_sink) : ""),
  "BPA Free": (p) => (isAccessory(p) ? yesNoOrDna(attr(p).bpa_free) : ""),
  "Antimicrobial": (p) => (isAccessory(p) ? yesNo(attr(p).antimicrobial) : ""),
  "Antibacterial": (p) => (isAccessory(p) ? yesNo(attr(p).antimicrobial) : ""),
  "Bladed, Sharp or Pointed Knife Included": (p) => (isAccessory(p) ? yesNo(attr(p).knife_included) : ""),
  "Wood Species": (p) => (isAccessory(p) ? (dna(attr(p).wood_species) ? "Does Not Apply" : "") : ""),
  "Pattern": (p) => (isAccessory(p) ? (dna(attr(p).pattern) ? "No Pattern" : "") : ""),
  "Holiday / Occasion": (p) => (isAccessory(p) ? "No Holiday" : ""),
  "Total Number of Pieces Included": (p) => (isAccessory(p) ? num(attr(p).number_of_pieces) : ""),

  // Compliance / catalog-wide facts read from the PIM where it has them
  "ADA Compliant": (p) => {
    const v = String(attr(p).ada_compliant ?? "");
    return !v ? "" : /^ada compliant$|^yes$/i.test(v) ? "Yes" : "No";
  },
  "Canada Product Restriction": (p) => {
    const v = String(attr(p).canada_product_restriction ?? "");
    return !v ? "" : /^no$/i.test(v) ? "No" : "Yes";
  },
  "Reason for Restriction": (p) => (dna(attr(p).reason_for_restriction) || /^no$/i.test(String(attr(p).canada_product_restriction ?? "")) ? "Does Not Apply" : ""),
  "California Proposition 65 Warning Required": (p) => (yesNo(attr(p).prop65_warning ?? attr(p).prop_65) || "No"),
  "Supplier Intended and Approved Use": (p) => {
    const a = String(attr(p).application ?? "").toLowerCase();
    if (!a) return [];
    const out: string[] = [];
    if (/residential/.test(a)) out.push("Residential Use");
    if (/non residential|commer/.test(a)) out.push("Non Residential Use");
    return out;
  },
  "Commercial Warranty": (p) => (attr(p).commercial_warranty ? "Yes" : ""),
  // The PIM's field holds either a length ("1Year") or a plain Yes: a Yes is no
  // length (Wayfair's list is 30 Days … Lifetime), so it says nothing here.
  "Commercial Warranty Length": (p) => {
    const v = String(attr(p).commercial_warranty ?? "").trim();
    return /^(yes|no)$/i.test(v) ? "" : v;
  },
  "Made to Order": (p) => (isSinkCat(p) || isFaucetCat(p) || isAccessory(p) ? "No" : ""),
  "Personalization or Monogramming": (p) => (isSinkCat(p) || isFaucetCat(p) || isAccessory(p) ? "No" : ""),
  "Hazardous Material / Dangerous Goods": (p) => (isSinkCat(p) || isFaucetCat(p) || isAccessory(p) ? "No" : ""),
  // Nothing in the catalog ships with batteries — "No" for EVERY product (rule 2026-09-21).
  "Battery or Batteries Included": () => "No",
};

// Titles matching EXCLUDE never pattern-match: they describe a DIFFERENT
// measurement than the overall product (apron, basin, base/stand, cut-out…)
// or a field we hold no PIM value for (commercial warranty).
export const EXCLUDE = /apron|basin|interior|cut.?out|base\/stand|stand height|cabinet|drain|hole size|commercial|additional details|min(imum)?|max(imum)?/i;

// Wayfair's axis convention names the axis in the title: "End to End" /
// "Side to Side" = left-right (PIM length), "Front to Back" = PIM width,
// "Top to Bottom" = vertical (PIM height/depth). When a class carries BOTH
// "Overall Length … End to End" and "Overall Width … Side to Side", the width
// title is the SHORT axis → PIM width; when the width title is the only
// horizontal one, side-to-side IS the long axis → PIM length.
export type RuleCtx = { hasPlainLength: boolean };
export const PATTERN_RULES: Array<{ re: RegExp; value: (p: Product, ctx: RuleCtx) => RuleValue }> = [
  { re: /including handles/i, value: (p) => num(attr(p).length_with_handles_in) },
  {
    re: /^overall width .*side to side/i,
    value: (p, ctx) => dim(p, "external_dimensions_in", ctx.hasPlainLength ? "width" : "length"),
  },
  // Bathroom Sink Faucets (655) has no separate overall height: its
  // "Spout/Faucet Height" is the faucet's overall height (B-112C: 6.25).
  // Kitchen Faucets keep the spout height (K-107GR: 6.81).
  { re: /^spout(\/faucet)? height/i, value: (p) => (cat(p) === "bathroom_faucet" ? num(attr(p).faucet_height_in) || num(attr(p).spout_height_in) : num(attr(p).spout_height_in)) },
  { re: /^spout reach/i, value: (p) => num(attr(p).spout_reach_in) },
  { re: /flow rate/i, value: (p) => num(attr(p).max_flow_rate) },
  { re: /number of (faucet )?handles/i, value: (p) => num(attr(p).number_of_handles) },
  { re: /^faucet height/i, value: (p) => num(attr(p).faucet_height_in) || dim(p, "external_dimensions_in", "height") },
  // Sinks without faucet holes answer Does Not Apply (Wayfair's "Faucet Holes"
  // = No conditionality); faucets and sinks with holes send the number.
  { re: /(number of (faucet |installation |mounting )?holes)/i, value: (p) => {
    const n = (isSinkCat(p) && num(attr(p).number_of_faucet_holes)) || num(attr(p).number_of_installation_holes);
    return n;
  } },
  { re: /(countertop|deck) thickness/i, value: (p) => num(attr(p).max_deck_thickness_in) },
  { re: /^overall .*(end to end|side to side)/i, value: (p) => dim(p, "external_dimensions_in", "length") },
  { re: /^overall .*front to back/i, value: (p) => dim(p, "external_dimensions_in", "width") },
  {
    re: /^overall .*top to bottom/i,
    value: (p) => dim(p, "external_dimensions_in", "height") || dim(p, "external_dimensions_in", "depth"),
  },
  { re: /^overall product weight$/i, value: (p) => num(p.weight_lb ?? attr(p).product_weight_lb) },
  { re: /^warranty length$/i, value: (p) => String(attr(p).warranty_length ?? "") },
  { re: /^material$/i, value: (p) => wayfairMaterial(p) },
  { re: /^finish$/i, value: (p) => finish(p.finish) },
  { re: /^country of (origin|manufacture)$/i, value: (p) => String(attr(p).country_of_origin ?? "") },
];

/** The rule for an attribute title, if the PIM maps it. */
export function ruleForTitle(title: string): ((p: Product, ctx: RuleCtx) => RuleValue) | undefined {
  return EXACT_RULES[title] ??
    (EXCLUDE.test(title) ? undefined : PATTERN_RULES.find((r) => r.re.test(title))?.value);
}

/** Context for a class from the titles it carries. */
export function ruleContext(titles: Iterable<string>): RuleCtx {
  return {
    hasPlainLength: [...titles].some((t) =>
      /^overall length\b.*end to end/i.test(t) && !/including handles/i.test(t)
    ),
  };
}
