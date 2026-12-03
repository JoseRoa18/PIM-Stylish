// The tables the in-app assistant may READ, and what each one is. One list
// for the `assistant` edge function (its `query_table` tool refuses any other
// table) and for scripts/sync-assistant-knowledge.mjs (which writes each
// table's columns into the assistant's knowledge).
//
// Every read runs with the session of the person asking, so the database's
// own rules (RLS) still decide what comes back: a table here that the person
// may not read answers with nothing.
//
// `hide`: columns the assistant never selects — raw copies of other systems
// and bulk JSON that would flood an answer. `key`: the columns that tell one
// row from another (the table's primary key) — an Excel file read from the
// table is paged in that order, so no row repeats or is skipped
// (assistantExcel.js). A new table the PIM keeps goes here with a one-line
// note and its key; then run the sync script.

export const ASSISTANT_TABLES = {
  products: {
    key: "sku",
    note: "One row per product, keyed by sku. Most fields live in the `attributes` JSON (attributes->>upc, attributes->>general_title_en, attributes->>hs_code, attributes->>country_of_origin, …); prices and costs are columns: map_cad / map_usd = MAP Blue, map_orange_* / map_purple_* the promotion levels, msrp_*, cost_*. The columns upc, hs_code, country_of_origin, manufacturer and warranty are NOT used — read them from attributes. channel_exclusions = the marketplaces the product is switched off for (keys: bestbuy, walmart_ca, walmart_us, menards, amazon_ca, amazon_us, homedepot_ca, homedepot_us, rona, lowes_us, wayfair_ca, wayfair_us, bbb): nothing is sent there for it. The PIM itself switches a product off for bestbuy and walmart_ca while its map_cad is under 49, and for walmart_us and menards while its map_usd is under 49 (the price floor; price_floor_exclusions lists the ones it switched off that way), and back on when the MAP is 49 or more; the others are switched by the team.",
    hide: ["wix_raw", "additional_info_sections"],
  },
  product_media: {
    key: "id",
    note: "Images, videos and documents per product (media_type image / video / document; document_type; language NULL = universal; is_primary = the main image; image_role).",
  },
  product_aliases: { key: "id", note: "The product's id on each marketplace (Home Depot CA, Rona, Lowe's US, BB&B / Overstock, Best Buy CA…)." },
  amazon_links: { key: "marketplace,seller_sku", note: "Amazon Seller SKU and ASIN per product and marketplace (ca / us)." },
  wix_links: { key: "site,sku", note: "The product's id on each Wix store (site)." },
  product_inventory: {
    key: "market,sku",
    note: "Stock cache from Odoo, refreshed every 5 minutes: one row per market (ca = Cambridge CBG, us = Atlanta ATL) and sku. `available` / `on_hand` = OUR warehouse of that country, the units that can be sold: what every channel ships from, Amazon's seller-fulfilled orders (FBM) included. `eta` = the day the product's next units reach OUR warehouse: the Scheduled Date of the transfer on its way to it from a vendor's warehouse (Irene / Bonnie / Elina), not a purchase order's date — a product assembled in the warehouse takes its main piece's (a sink its bowl's); no date = nothing on its way. warehouses JSON, by Odoo warehouse code: the market's own (CBG / ATL: on_hand, available, free, buildable, in_transit = the units on their way / expected = that day / late = the day is already past in Odoo, and on_order = units of open purchase orders the vendor has not delivered to its own warehouse yet, which have no arrival date) and what AMAZON ITSELF HOLDS for FBA — AMZCAN (Odoo's AMZ-CAN) in the ca row, AMZUSA (AMZ-USA) in the us row: { on_hand, available, fba: true }, never part of the row's `available`. Read or filter it as warehouses->AMZCAN->available (e.g. filters [\"market=eq.ca\", \"warehouses->AMZCAN->available=gt.0\"]; in select, fba:warehouses->AMZCAN->available). The FBA figure is Odoo's count of that warehouse, not Amazon's own live number; a row without the entry has no FBA figure. A product with NO row is 'not tracked' (not in Odoo), never 0.",
  },
  product_sales: {
    key: "market,sku",
    note: "Units sold cache from Odoo, refreshed every hour: one row per market and sku that sold in the last 90 days (units_30, units_90, channels JSON = { marketplace: { u30, u90 } }). Amazon is two marketplaces there: 'Amazon FBA' (shipped by Amazon from the stock it holds) and 'Amazon FBM' (shipped by us from our warehouse). No row = sold nothing. For totals use the sales_overview tool.",
  },
  product_history: { key: "id", note: "Field-by-field change history of products (field, old_value, new_value, actor_email, changed_at)." },
  product_where_to_buy: { key: "sku,retailer", note: "The PIM's own WHERE TO BUY links: one per product and retailer." },
  where_to_buy_links: {
    key: "id",
    note: "Every link of the Stylish / Azuni pages and the dealers' price watch with its last check: verdict (ok / broken / manual / missing…), sku_check (match / listing / variant / other / unknown), price, currency, in_stock, read_at, checked_at. site = stylish_ca / stylish_us / azuni_ca / dealers. A row says what the page behind the SAVED link showed at read_at — not what the store shows now, and not always our listing: the link may open an older listing, another seller's page (Walmart.com for a product we do not list there) or another option; only sku_check = match is a page confirmed as the product. Before listing products as sold out or off price on a store, leave out the ones switched off for it (products.channel_exclusions) and the pages not confirmed.",
    hide: ["page_options"],
  },
  where_to_buy_readings: { key: "retailer,sku", note: "View: the newest reading per store (retailer) and product — what Price Alignment compares. The same limits as where_to_buy_links: the page behind the saved link, as of read_at." },
  where_to_buy_suggestions: { key: "id", note: "Suggested replacement links (status ready / applied / dismissed / failed…)." },
  promotions: {
    key: "id",
    note: "Promotions: kind monthly / flash / mk_event / special (Peak Season); period = the month of a monthly one; marketplaces = the portals of a deal. Dates follow rules — use the promotions_overview tool to know what runs when.",
    hide: ["bb_schedule", "wm_ca_schedule", "wm_us_schedule", "file_tasks"],
  },
  promotion_prices: {
    key: "id",
    note: "A promotion's products: in_ca / in_us = on that market's list; promo_price_cad / promo_price_usd = the promotion price (NULL when not on that market's list); promo_costs JSON.",
    hide: ["set_costs"],
  },
  coupons: { key: "id", note: "Coupons recorded in the PIM (Sinks Direct, Wayfair and Amazon, Canada and USA; a record only: nothing is sent to a marketplace or to a Wix store)." },
  coupon_products: { key: "coupon_id,sku", note: "A coupon's products." },
  stylish_event_discounts: { key: "site,sku", note: "Discounts the PIM has put on the Stylish Wix stores for special events." },
  scorecard_metrics: {
    key: "id",
    note: "EOS ScoreCard rows: board (amazon, wayfair, homedepot_ca, lowes, rona, bbb_overstock, sinksdirect, menards, bestbuy, walmart), market (ca / us), name, unit (percent values are stored as fractions: 0.95 = 95%), goal and goal_op (the row's Target, as the page calls it: the number and >= / > / <= / <), auto_key (set = filled by the PIM), archived.",
  },
  scorecard_values: { key: "metric_id,week_start", note: "ScoreCard values: metric_id, week_start (the week's SUNDAY; the column holds the numbers of the week before it), value, note." },
  audit_log: {
    key: "id",
    note: "The Activity Log: who did what and when (occurred_at, actor_name, actor_email, action, entity_type, entity_id, target, summary; metadata JSON = the details, often the values before). Admins only.",
  },
  kpi_snapshots: {
    key: "snapshot_date,scope,key",
    note: "Daily KPI snapshots behind Analytics (snapshot_date, scope, key, metrics JSON). scope 'pim' / key 'all' = the PIM's completeness (total, complete = products at 100%, avg, missing = how many products miss each field; also every product's score — a large row, take one day); 'pim_category' / <category> = the same totals per category; 'channel' / <marketplace> = its Listing Health (total, linked, avg, distribution by band; since 2026-11-25 complete = listings at 100%, issues = failed checks in all, by_check); 'channel_detail' / <marketplace> = each listing's score and the listings failing each check — large rows: always filter by key and one snapshot_date; 'price' and 'sync' = price alignment per Wix site and Wayfair's spec sync. A marketplace's issues are failed checks, not things missing on its listings: most checks of Wayfair, Best Buy and Walmart read the PIM's own fields, the 'listed' / 'linked' checks also count the products the team switched off for that store (not on Best Buy, Walmart Canada, Walmart USA and Menards since 2026-11-30: a product switched off and not listed there is left out of the row, and switched_off says how many were), and Wayfair's specs check fails on any attribute Wayfair writes its own way.",
  },
  channel_health: {
    key: "id",
    note: "Listing Health snapshots per channel (channel, target, run_at, total, in_sync, with_diffs, errors). Take the latest run_at per channel. with_diffs = listings where something differs between the store and the PIM — a difference, often only the marketplace's own wording (nearly every Wayfair listing has one), not an issue to fix by itself.",
    hide: ["results"],
  },
  marketplace_templates: { key: "id", note: "The marketplace template files kept in Templates (marketplace, purpose, categories, file_name)." },
  odoo_pending: { key: "sku", note: "What is waiting to be sent to Odoo and why (sku, fields, reason)." },
  odoo_created_products: { key: "sku", note: "Products the PIM created in Odoo." },
  bestbuy_new_listings: { key: "sku", note: "Products sent to Best Buy as new listings and their status." },
  profiles: { key: "id", note: "The PIM's users: full_name, email, role (admin / editor / designer / viewer), last_seen_at.", hide: ["avatar_url"] },
  shipstation_labels: { key: "label_id", note: "ShipStation shipping labels (cost, carrier, dates). Admins only." },
};

export const ASSISTANT_TABLE_NAMES = Object.keys(ASSISTANT_TABLES);
