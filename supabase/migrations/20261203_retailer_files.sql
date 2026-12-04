-- The retailers' product files (user, 2026-12-03: an Excel "que se le da a los
-- retailers small para que listen nuestros productos", kept in step with the
-- PIM by itself — "link fijo que se actualiza solo").
--
-- One workbook per country (Stylish_Product_Data_Canada.xlsx, …_USA.xlsx),
-- written every night by the edge function `retailer-files` over the file of
-- the same name, so a file's address never changes:
--   https://pim-stylish.vercel.app/retailers/<file>
-- which vercel.json sends to this bucket's public address.
--
-- 1. The bucket. Public to read — a file holds only MAP and MSRP, never a
--    cost, so its link can be handed to any retailer — and written by the
--    function alone (the service role): no policy lets a person write, list
--    or delete here.
insert into storage.buckets (id, name, public, file_size_limit)
values ('retailer-files', 'retailer-files', true, 20971520)
on conflict (id) do nothing;

-- 2. Once a night, a country a call (both in one run went past the function's
--    resources): Canada at 06:40 UTC and the USA at 06:42 (1:40 AM in Cambridge
--    in winter, 2:40 AM in summer). The same call as the stores' document
--    links' job, to retailer-files, with the country in its body (the cron
--    secret never leaves the database).
select cron.unschedule(jobname) from cron.job where jobname in ('retailer-files-nightly-ca', 'retailer-files-nightly-us');
select cron.schedule(
  'retailer-files-nightly-' || m.market, m.schedule,
  replace(replace(command,
    'functions/v1/wix-documents-sync', 'functions/v1/retailer-files'),
    $$body := '{"cron":true}'::jsonb$$, format($$body := '{"cron":true,"market":"%s"}'::jsonb$$, m.market)))
from cron.job, (values ('ca', '40 6 * * *'), ('us', '42 6 * * *')) as m(market, schedule)
where jobname = 'wix-documents-sync';
