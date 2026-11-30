-- The price floor of four marketplaces (user, 2026-11-30: "si el producto
-- cuesta -49 dólares, entonces será excluido" of Best Buy and Walmart Canada,
-- and in the USA of Walmart and Menards). Asked in a dialog, he chose: the MAP
-- of each country; kept by the PIM itself (switched off under 49, back on at 49
-- or more); and the products already listed there are excluded too.
--
-- A product whose regular MAP (Blue) is under 49 in the marketplace's own
-- currency is switched off for it:
--   map_cad < 49  →  bestbuy, walmart_ca
--   map_usd < 49  →  walmart_us, menards
-- Switched off = the key is in products.channel_exclusions (the product's
-- Excluded marketplaces), which every push, file, listing and promotion
-- already reads — so nothing else has to learn the rule.
--
-- The trigger keeps it whoever writes the price or the list (the product
-- page, an import, a script, SQL):
--   · under 49: the keys are in the list, and a person cannot take them out;
--   · 49 or more, or no price: the keys THE RULE had added come out again.
--     A key a person had switched off stays — products.price_floor_exclusions
--     holds the ones the rule added, so the two are never mixed up.
-- The same rule for the screens is supabase/functions/_shared/priceFloor.js.
-- Change it here, never only there.

alter table public.products
  add column if not exists price_floor_exclusions text[] not null default '{}';
comment on column public.products.price_floor_exclusions is
  'The channel_exclusions keys the price floor switched off (MAP under 49): written only by products_price_floor_exclusions()';

create or replace function public.products_price_floor_exclusions()
returns trigger language plpgsql as $$
declare
  price_floor constant numeric := 49;
  excl text[] := coalesce(new.channel_exclusions, '{}');
  auto text[] := coalesce(new.price_floor_exclusions, '{}');
  g record;
  k text;
begin
  for g in
    select * from (values
      (array['bestbuy', 'walmart_ca'], new.map_cad),
      (array['walmart_us', 'menards'], new.map_usd)
    ) as t(keys, price)
  loop
    foreach k in array g.keys loop
      if g.price > 0 and g.price < price_floor then
        -- under the floor: switched off; noted as the rule's when the rule adds it
        if not (k = any (excl)) then
          excl := excl || k;
          if not (k = any (auto)) then auto := auto || k; end if;
        end if;
      elsif k = any (auto) then
        -- at the floor or above (or no price): what the rule added comes out
        excl := array_remove(excl, k);
        auto := array_remove(auto, k);
      end if;
    end loop;
  end loop;
  if excl is distinct from new.channel_exclusions then new.channel_exclusions := excl; end if;
  if auto is distinct from new.price_floor_exclusions then new.price_floor_exclusions := auto; end if;
  return new;
end $$;

drop trigger if exists products_price_floor_exclusions on public.products;
create trigger products_price_floor_exclusions
  before insert or update of map_cad, map_usd, channel_exclusions, price_floor_exclusions on public.products
  for each row execute function public.products_price_floor_exclusions();

-- The rule's own bookkeeping is no change of the product: its History keeps
-- the change of the list itself (channel_exclusions), with who saved the price.
create or replace function public.log_product_changes()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  o jsonb := to_jsonb(old);
  n jsonb := to_jsonb(new);
  k text;
begin
  for k in select jsonb_object_keys(n) loop
    -- Skip churn columns: timestamps touched by sync flows, the raw Wix
    -- payload blob (huge and derivable from the channel itself) and the price
    -- floor's bookkeeping.
    if k in ('updated_at', 'wix_raw', 'wix_synced_at', 'wayfair_synced_at', 'price_floor_exclusions') then
      continue;
    end if;
    if o->k is distinct from n->k then
      insert into public.product_history (sku, field, old_value, new_value, actor_id, actor_email)
      values (new.sku, k, o->k, n->k, auth.uid(), auth.jwt() ->> 'email');
    end if;
  end loop;
  return new;
end;
$function$;

-- The products that are under the floor today: one statement, with one
-- Activity Log entry that keeps which marketplaces the rule switched off on
-- each. Only the rows that lack a key are touched; run again, it does nothing.
with todo as (
  select sku from public.products
   where (map_cad > 0 and map_cad < 49 and not (channel_exclusions @> array['bestbuy', 'walmart_ca']))
      or (map_usd > 0 and map_usd < 49 and not (channel_exclusions @> array['walmart_us', 'menards']))
), touched as (
  update public.products p
     set channel_exclusions = p.channel_exclusions
    from todo t
   where p.sku = t.sku
  returning p.sku, p.price_floor_exclusions as added
)
insert into public.audit_log (action, entity_type, target, actor_name, summary, metadata)
select 'update', 'product', 'pim', 'PIM (price floor)',
       format('Price floor: %s products with a MAP under 49 switched off for Best Buy Canada and Walmart Canada (MAP CAD) or Walmart USA and Menards (MAP USD)', count(*)),
       jsonb_build_object('rule', 'price_floor', 'floor', 49, 'switched_off', jsonb_object_agg(sku, to_jsonb(added)))
  from touched
 where cardinality(added) > 0
having count(*) > 0;
