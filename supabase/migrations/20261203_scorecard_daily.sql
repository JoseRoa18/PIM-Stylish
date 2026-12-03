-- EOS ScoreCard · a tab that goes by day (user, 2026-12-03, the Operations
-- meeting's notes: "crear otra tab pero que diga Canadá y USA pero detailed,
-- que va por día, se llena órdenes procesadas, retornos completos, retornos
-- pendientes ATL, sinks assembled sale de Odoo, y Versa assemblies también;
-- special activity permita typear como una nota").
--
-- "Operations · Detailed" is a board of its own, 'operations_daily': its
-- measurables sit in scorecard_metrics like every tab's, and their numbers —
-- one per measurable and DAY — in scorecard_daily_values, the twin of
-- scorecard_values (one per week, a Sunday). The same rules hold: a value is
-- read by whoever may read its measurable; a measurable's owner or an admin
-- types it; what the PIM fills (origin 'auto' on a row with an auto_key) is
-- written only by the PIM and locked for everyone (20261123_scorecard_pim_locked.sql).
--
-- Who sees it: the people of the board it details. A board listed in
-- app_settings 'scorecard_restricted_boards' hides its day-by-day board
-- ("<board>_daily") from everyone else too, so opening Operations to a person
-- opens both, and taking the key out of the setting opens both to everyone.

create table if not exists public.scorecard_daily_values (
  metric_id uuid not null references public.scorecard_metrics(id) on delete cascade,
  day date not null,
  value numeric,
  note text,                                 -- what was typed when it is not only a number
  origin text not null default 'manual' check (origin in ('manual', 'auto', 'import')),
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (metric_id, day)
);
create index if not exists scorecard_daily_values_day_idx on public.scorecard_daily_values (day);

grant select, insert, update, delete on public.scorecard_daily_values to authenticated;
grant all on public.scorecard_daily_values to service_role;

create or replace function public.scorecard_touch()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  if tg_table_name in ('scorecard_values', 'scorecard_daily_values') then
    new.updated_by := coalesce(auth.uid(), new.updated_by);
  end if;
  return new;
end;
$$;

drop trigger if exists scorecard_daily_values_touch on public.scorecard_daily_values;
create trigger scorecard_daily_values_touch before insert or update on public.scorecard_daily_values
  for each row execute function public.scorecard_touch();

alter table public.scorecard_daily_values enable row level security;

drop policy if exists scorecard_daily_values_select on public.scorecard_daily_values;
drop policy if exists scorecard_daily_values_insert on public.scorecard_daily_values;
drop policy if exists scorecard_daily_values_update on public.scorecard_daily_values;
drop policy if exists scorecard_daily_values_delete on public.scorecard_daily_values;
-- Read by whoever may read its measurable (the policy on scorecard_metrics applies to this look at it).
create policy scorecard_daily_values_select on public.scorecard_daily_values
  for select to authenticated
  using (exists (select 1 from public.scorecard_metrics m where m.id = scorecard_daily_values.metric_id));
create policy scorecard_daily_values_insert on public.scorecard_daily_values
  for insert to authenticated with check (public.scorecard_can_write(metric_id, origin));
create policy scorecard_daily_values_update on public.scorecard_daily_values
  for update to authenticated
  using (public.scorecard_can_replace(metric_id, origin))
  with check (public.scorecard_can_write(metric_id, origin));
-- A PIM row's values are never cleared by hand, nor is a PIM-written value of a typed row.
create policy scorecard_daily_values_delete on public.scorecard_daily_values
  for delete to authenticated
  using (public.scorecard_can_replace(metric_id, origin) and exists (
    select 1 from public.scorecard_metrics m where m.id = metric_id and m.auto_key is null));

-- The boards the caller may NOT see: each restricted board the caller is not
-- listed for, and its day-by-day board with it.
create or replace function public.scorecard_hidden_boards()
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(b.board), '{}'::text[])
  from public.app_settings s
  cross join lateral jsonb_each(case when jsonb_typeof(s.value) = 'object' then s.value else '{}'::jsonb end) e
  cross join lateral unnest(array[e.key, e.key || '_daily']) as b(board)
  where s.key = 'scorecard_restricted_boards'
    -- a list that is not a list hides the board from everyone
    and not (jsonb_typeof(e.value) = 'array' and e.value ? lower(coalesce(auth.jwt() ->> 'email', '')));
$$;
