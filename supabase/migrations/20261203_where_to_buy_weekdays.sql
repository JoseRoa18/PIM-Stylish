-- The Where to Buy links are read every weekday, inside a monthly limit on
-- Bright Data, and each day's read is counted store by store (user,
-- 2026-12-03: "que se lean más seguido, con un límite mensual de 250$" —
-- "solo Bright" — "Sí, de lunes a viernes" — "haz que las lecturas se hagan
-- perfectas … y completas, asegurándonos de leer todos los MKs").
--
-- The rhythm itself is where-to-buy-audit's (its PASS_WEEKDAYS: Monday to
-- Friday from 1 AM Eastern; BB&B and Overstock Monday, Wednesday and Friday),
-- and so is the limit (app_settings.brightdata_budget). This migration is what
-- the database owes to it:
--
-- 1. The price problems' second read (where-to-buy-problem-reread, 10 AM
--    Eastern) follows the pass days: it ran on Monday, Wednesday and Friday and
--    runs from Monday to Friday. Only the job's schedule changes; its command,
--    which carries the cron's secret, is not read or written here.
--
-- 2. where_to_buy_read_status(p_since): for each store, its addresses and how
--    many have their answer since that moment — a verdict written, a sign
--    counted or a page read —, how many still have a page on its way, how many
--    have only misses, and how many were never verified. The check asks it for
--    the day's read (mode "pass-report", and the copies it keeps at 8 AM and
--    6 PM Eastern in app_settings.where_to_buy_pass_report). The API's own
--    aggregates are off, and counting 11,000 rows in the function would mean
--    reading them all. An address is one row per Stylish site (and per product
--    that shares it): it is counted once.

do $$
declare
  job bigint;
begin
  select jobid into job from cron.job where jobname = 'where-to-buy-problem-reread';
  if job is null then raise exception 'the job where-to-buy-problem-reread does not exist'; end if;
  perform cron.alter_job(job, schedule := '0 14,15 * * 1-5');
end $$;

create or replace function public.where_to_buy_read_status(p_since timestamptz)
returns table (
  retailer text,
  addresses bigint,
  answered bigint,
  waiting bigint,
  missed bigint,
  never_verified bigint
)
language sql
stable
security definer
set search_path = public
as $$
  with address as (
    select l.retailer, l.url,
           greatest(max(l.checked_at), max(l.signal_at), max(l.read_at)) as answered_at,
           max(l.fail_count) as fails,
           bool_or(l.job_id is not null) as on_its_way,
           bool_and(l.verdict = 'pending') as pending
    from public.where_to_buy_links l
    where l.url is not null and l.verdict not in ('missing', 'manual')
    group by l.retailer, l.url
  )
  select a.retailer,
         count(*) as addresses,
         count(*) filter (where a.answered_at >= p_since) as answered,
         count(*) filter (where (a.answered_at is null or a.answered_at < p_since) and a.on_its_way) as waiting,
         count(*) filter (where (a.answered_at is null or a.answered_at < p_since) and not a.on_its_way and a.fails > 0) as missed,
         count(*) filter (where a.pending) as never_verified
  from address a
  group by a.retailer;
$$;

comment on function public.where_to_buy_read_status(timestamptz) is
  'Where to Buy: per store, the addresses and how many have their answer since p_since (the day''s read). Called by where-to-buy-audit with the service role.';

revoke all on function public.where_to_buy_read_status(timestamptz) from public;
revoke all on function public.where_to_buy_read_status(timestamptz) from anon, authenticated;
grant execute on function public.where_to_buy_read_status(timestamptz) to service_role;
