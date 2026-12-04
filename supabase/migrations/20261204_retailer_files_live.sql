-- The retailers' product files follow the PIM (user, 2026-12-04: "¿por qué eso
-- no se actualiza en vivo? Es decir, cada vez que se aplica un cambio en PIM,
-- que de una vez esa información se actualice allí también" — "Sí, hazlo así y
-- despliega"). Until this day a file was written once a night, or when somebody
-- pressed "Update the files now" in Settings → Retailer files.
--
-- 1. The database counts every change to a product or to its media:
--    app_settings 'retailer_files_changed' = { "n": <count>, "at": <when> }.
--    The edge function `retailer-files` compares that count with the one each
--    file covers, and builds a file again only when it is behind.
--
--    The count is kept at COMMIT (deferred constraint triggers), once per
--    transaction whatever the number of rows, and raised under the row's own
--    lock — so a reader that sees count N also sees every change that came with
--    it, a long transaction never holds the row while it works, and a
--    transaction that is undone counts nothing. It never fails a save: an error
--    here is a warning.
--
--    Any change counts, whoever makes it (the product page, an import, a
--    script, SQL). Whether it shows in a file is the function's to tell: it
--    compares what the sheets hold and leaves the file alone when they hold the
--    same.
create or replace function public.retailer_files_mark_changed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- one count per transaction: the first row's trigger does it, the others end here
  if current_setting('pim.retailer_files_marked', true) = txid_current()::text then
    return null;
  end if;
  perform set_config('pim.retailer_files_marked', txid_current()::text, true);
  begin
    insert into public.app_settings as s (key, value, updated_at)
    values ('retailer_files_changed', jsonb_build_object('n', 1, 'at', clock_timestamp()), now())
    on conflict (key) do update
      set value = jsonb_build_object('n', coalesce((s.value->>'n')::bigint, 0) + 1, 'at', clock_timestamp()),
          updated_at = now();
  exception when others then
    raise warning 'retailer_files_mark_changed skipped: %', sqlerrm;
  end;
  return null;
end;
$$;

comment on function public.retailer_files_mark_changed() is
  'Counts a change to products / product_media for the retailers'' product files (app_settings retailer_files_changed), once per transaction, at commit.';

drop trigger if exists products_mark_retailer_files on public.products;
create constraint trigger products_mark_retailer_files
  after insert or update or delete on public.products
  deferrable initially deferred
  for each row execute function public.retailer_files_mark_changed();

drop trigger if exists product_media_mark_retailer_files on public.product_media;
create constraint trigger product_media_mark_retailer_files
  after insert or update or delete on public.product_media
  deferrable initially deferred
  for each row execute function public.retailer_files_mark_changed();

-- 2. Every 5 minutes the function is asked, a country a call (they share one
--    report, so the two are three minutes apart): Canada at :01, :06, …, the USA
--    at :04, :09, …. A call with nothing new is one small read. The nightly
--    jobs' own command with `ifChanged` added to its body (the cron secret never
--    leaves the database); the nightly jobs stay as they are.
select cron.unschedule(jobname) from cron.job where jobname in ('retailer-files-live-ca', 'retailer-files-live-us');
select cron.schedule(
  'retailer-files-live-' || m.market, m.schedule,
  replace(j.command,
    format($$"market":"%s"}$$, m.market),
    format($$"market":"%s","ifChanged":true}$$, m.market)))
from cron.job j
join (values ('ca', '1-59/5 * * * *'), ('us', '4-59/5 * * * *')) as m(market, schedule)
  on j.jobname = 'retailer-files-nightly-' || m.market;
