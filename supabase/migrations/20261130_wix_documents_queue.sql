-- The store pages' document links follow the PIM's documents by themselves
-- (user, 2026-11-30: "Que el PIM actualice las tiendas"). That morning the
-- spec sheets of the S-832 were replaced in the PIM; a replaced document's old
-- file is deleted from Storage, and the pages of the Wix stores kept linking
-- it — "Object not found" — until somebody pushed the product again. 21 pages
-- of 8 products were in that state.
--
-- 1. The queue. A product whose documents changed waits here until the
--    wix-documents-sync edge function has brought the documents section of its
--    store pages in line with the PIM. One row per SKU; `queued_at` is its LAST
--    document change (the function drops a row only if no newer change came in
--    while it worked). No foreign key to products on purpose: the trigger below
--    also fires while a product and its media are being deleted.
create table if not exists public.wix_documents_queue (
  sku          text primary key,
  queued_at    timestamptz not null default now(),
  attempts     integer not null default 0,
  next_try_at  timestamptz,
  note         text
);

comment on table public.wix_documents_queue is
  'Products whose documents changed in the PIM and whose Wix store pages still have to take the new document links (wix-documents-sync).';

alter table public.wix_documents_queue enable row level security;

drop policy if exists wix_documents_queue_select on public.wix_documents_queue;
create policy wix_documents_queue_select
  on public.wix_documents_queue for select
  to authenticated
  using (true);

-- 2. Whoever changes a document — the product page, an import script, SQL —
--    the product is queued: a document row added or removed, or one whose
--    file, kind, language or product changed. Never the brand's warranty: it
--    is not listed on the stores, and saving one touches every product of the
--    brand. Nothing else of a row (its order, its name) queues anything.
create or replace function public.product_media_queue_wix_documents()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  skus text[] := '{}';
  s text;
  was_listed boolean;
  is_listed boolean;
begin
  -- OLD and NEW are each read only under the operations that have them.
  if tg_op = 'INSERT' then
    if new.media_type = 'document' and new.document_type is distinct from 'warranty_file' then
      skus := array[new.sku];
    end if;
  elsif tg_op = 'DELETE' then
    if old.media_type = 'document' and old.document_type is distinct from 'warranty_file' then
      skus := array[old.sku];
    end if;
  elsif (new.sku, new.storage_path, new.document_type, new.language, new.media_type)
        is distinct from
        (old.sku, old.storage_path, old.document_type, old.language, old.media_type) then
    was_listed := coalesce(old.media_type = 'document' and old.document_type is distinct from 'warranty_file', false);
    is_listed := coalesce(new.media_type = 'document' and new.document_type is distinct from 'warranty_file', false);
    if was_listed then
      skus := skus || old.sku;
    end if;
    if is_listed and not (was_listed and new.sku is not distinct from old.sku) then
      skus := skus || new.sku;
    end if;
  end if;

  foreach s in array skus loop
    -- A product that is being deleted has no page to update.
    if s is not null and exists (select 1 from public.products where sku = s) then
      insert into public.wix_documents_queue (sku)
      values (s)
      on conflict (sku) do update
        set queued_at = now(), attempts = 0, next_try_at = null, note = null;
    end if;
  end loop;
  return null;
end;
$$;

drop trigger if exists product_media_queue_wix_documents on public.product_media;
create trigger product_media_queue_wix_documents
  after insert or update or delete on public.product_media
  for each row execute function public.product_media_queue_wix_documents();

-- 3. What is still waiting is taken every 5 minutes: the same call as the
--    stock pull's job, to wix-documents-sync (the cron secret never leaves the
--    database). The app calls the function itself seconds after a document
--    change; this job is for everything else — a change made outside the app,
--    a closed tab, a page Wix put off, a refusal to try again. A run with
--    nothing waiting is one small read.
--    On the minutes :00, :05… and not :02, :07…, where it was for its first
--    hours: that is the Where to Buy publish's minute, and both read a page's
--    sections and send them back with their own section changed — two writes
--    of one page in the same second would undo one of them.
select cron.unschedule('wix-documents-sync') where exists (select 1 from cron.job where jobname = 'wix-documents-sync');
select cron.schedule(
  'wix-documents-sync', '*/5 * * * *',
  replace(replace(replace(command,
    'functions/v1/inventory-pull', 'functions/v1/wix-documents-sync'),
    $$body := '{}'::jsonb$$, $$body := '{"cron":true}'::jsonb$$),
    'timeout_milliseconds := 30000', 'timeout_milliseconds := 150000'))
from cron.job where jobname = 'inventory-pull-hourly';
