-- The day's count of the Where to Buy read expects only the addresses the
-- day's read owes (2026-12-04, the first morning of the weekday reads).
--
-- where_to_buy_read_status counted every address of a store and called
-- "unread" each one without an answer since the read began. A link is due on
-- its own clock, though: one that carries a sign toward Broken is looked at
-- again only once the sign can count (two days after the last), so it is not
-- due at 1 AM and is opened later that day or at the next read. That first
-- morning 18 such addresses (17 of them links already Broken) stood as unread
-- with every address due read — Vatero 206 of 218, enough for the 8 AM copy
-- to call the store short in the Activity Log with nothing wrong.
--
-- An address with no answer since the read began is owed to it only while
-- something is pending for it: it is due (or will be within a quarter of an
-- hour — a link put off a few minutes because a service said to wait), a page
-- of it is on its way, or it has misses. Otherwise it is not of this read, and
-- it is left out of `addresses`. The columns and their meaning are otherwise
-- as they were, so where-to-buy-audit reads it unchanged.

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
           bool_and(l.verdict = 'pending') as pending,
           min(l.next_check_at) as next_at
    from public.where_to_buy_links l
    where l.url is not null and l.verdict not in ('missing', 'manual')
    group by l.retailer, l.url
  ),
  judged as (
    select a.*,
           coalesce(a.answered_at >= p_since, false) as is_answered,
           -- Nothing is pending for it: not of this read.
           (not coalesce(a.answered_at >= p_since, false)
              and not a.on_its_way
              and coalesce(a.fails, 0) = 0
              and coalesce(a.next_at > now() + interval '15 minutes', false)) as not_due
    from address a
  )
  select j.retailer,
         count(*) filter (where not j.not_due) as addresses,
         count(*) filter (where j.is_answered) as answered,
         count(*) filter (where not j.is_answered and j.on_its_way) as waiting,
         count(*) filter (where not j.is_answered and not j.on_its_way and j.fails > 0) as missed,
         count(*) filter (where j.pending and not j.not_due) as never_verified
  from judged j
  group by j.retailer;
$$;

comment on function public.where_to_buy_read_status(timestamptz) is
  'Where to Buy: per store, the addresses the day''s read owes (answered since p_since, or still pending: due, a page on its way, or with misses) and how many have their answer. Called by where-to-buy-audit with the service role.';

revoke all on function public.where_to_buy_read_status(timestamptz) from public;
revoke all on function public.where_to_buy_read_status(timestamptz) from anon, authenticated;
grant execute on function public.where_to_buy_read_status(timestamptz) to service_role;
