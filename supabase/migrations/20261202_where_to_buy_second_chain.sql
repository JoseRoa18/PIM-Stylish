-- A second chain reads the Where to Buy links (user, 2026-12-02, asked whether
-- the reads could go faster: "Sí, hazlo y despliega" — "las lecturas son en la
-- madrugada, recuerda").
--
-- The check ran as one chain of calls (where-to-buy-check-hourly, every 10
-- minutes, each call firing the next while links are due), with 20 pages at a
-- time for every store together: with every store due — the 1 AM passes, a
-- re-read after an outage — reading everything took about two hours.
--
-- This job starts a second chain, five minutes off the first, with the body
-- lane "b": where-to-buy-audit gives it the stores of its LANE_B (Wayfair
-- Canada and USA, Amazon Canada and USA, Home Depot USA) and leaves the first
-- chain every other store. A store's own pace does not change.
--
-- The first chain goes back to reading every store by itself when the second
-- has not finished a call in 25 minutes (app_settings.where_to_buy_lane_b),
-- so removing this job is the whole way back:
--   select cron.unschedule('where-to-buy-check-b');
--
-- The command carries the cron's secret, so it is never written out here: the
-- first chain's own command is copied with another body.
do $$
declare
  source_command text;
  next_command text;
begin
  select command into source_command from cron.job where jobname = 'where-to-buy-check-hourly';
  if source_command is null then raise exception 'the job where-to-buy-check-hourly does not exist'; end if;
  next_command := regexp_replace(source_command, $r$body\s*:=\s*'[^']*'::jsonb$r$, $b$body := '{"mode":"check","chain":0,"lane":"b"}'::jsonb$b$);
  if next_command !~ '"lane":"b"' or next_command = source_command then
    raise exception 'the job''s command was not as expected: nothing created';
  end if;
  perform cron.schedule('where-to-buy-check-b', '5-59/10 * * * *', next_command);
end $$;
