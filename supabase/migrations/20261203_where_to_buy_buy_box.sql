-- Amazon's Buy Box on a link (user, 2026-12-03: "esos productos en Amazon sin
-- precio que dice no featured offers available son Buy Box perdidos" — and
-- "See all buying options para poder ver los buy box").
--
-- An Amazon page of our product that shows no featured offer has lost its Buy
-- Box: the listing is live, and its offers are behind "See All Buying
-- Options". The Where to Buy check keeps both on the link's row:
--   buy_box = { "lost": true, "offers": [ { "price", "currency", "delivery",
--               "seller", "ships_from", "condition" } ] }
-- "offers" is null when that list could not be read; the column is null for a
-- page with its featured offer, and for every other store. Written only by
-- where-to-buy-audit (_shared/buyBox.js says the shape).
alter table public.where_to_buy_links add column if not exists buy_box jsonb;
comment on column public.where_to_buy_links.buy_box is
  'Amazon: the page shows no featured offer (a lost Buy Box) — { lost: true, offers: [{ price, currency, delivery, seller, ships_from, condition }] }; null = the page has its featured offer, or another store';

-- The readings the Pricing page compares: the same view, with the new column
-- at the end (a view keeps its columns' order when it is replaced).
create or replace view public.where_to_buy_readings
  with (security_invoker = true) as
select distinct on (retailer, sku)
       retailer, sku, url, verdict, sku_check, page_model, page_note, price, currency, in_stock, read_at, buy_box
  from public.where_to_buy_links
 where url is not null and (read_at is not null or verdict = 'broken')
 order by retailer, sku, read_at desc nulls last;

grant select on public.where_to_buy_readings to authenticated;
