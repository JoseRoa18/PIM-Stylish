-- The Broken and the Out of stock Where to Buy links are read again at 10 AM
-- and at 2 PM, every day (user, 2026-11-27: "agregar una relectura a las 10am
-- y a las 2pm, solo para aquellos productos que salen como broken … y para los
-- que salen OOS").
--
-- The job asks where-to-buy-audit for its mode "midday-reread" at 14:00,
-- 15:00, 18:00 and 19:00 UTC every day; the function runs the calls that fall
-- at 10 AM and at 2 PM Eastern (EDT or EST) and makes those links due: every
-- Broken one, and the Out of stock ones of products we have stock of in the
-- store's country. The usual check batches (where-to-buy-check-hourly, every
-- 10 minutes) then open them.
--
-- The command carries the cron's secret, so it is never written out here: the
-- daily read's own command is copied with another body.
do $$
declare
  source_command text;
  next_command text;
begin
  select command into source_command from cron.job where jobname = 'where-to-buy-daily-reread';
  if source_command is null then raise exception 'the job where-to-buy-daily-reread does not exist'; end if;
  next_command := regexp_replace(source_command, $r$body\s*:=\s*'[^']*'::jsonb$r$, $b$body := '{"mode":"midday-reread"}'::jsonb$b$);
  if next_command !~ '"mode":"midday-reread"' or next_command ~ 'daily-reread' then
    raise exception 'the job''s command was not as expected: nothing created';
  end if;
  perform cron.schedule('where-to-buy-midday-reread', '0 14,15,18,19 * * *', next_command);
end $$;
