-- Storage buckets. Client-side limits per plan: video duration (<=30s) read
-- pre-upload and rejected with a friendly message; photos auto-compressed via
-- canvas (never rejected for size). Bucket caps here are backstops only.

insert into storage.buckets (id, name, public, file_size_limit)
values
  ('images', 'images', true, 10485760),  -- 10 MB photo backstop
  ('media', 'media', true, 52428800)     -- 50 MB video backstop
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit;

-- Public read for gallery/map/feed display.
drop policy if exists "public read images bucket" on storage.objects;
create policy "public read images bucket" on storage.objects
  for select to anon using (bucket_id = 'images');

drop policy if exists "public read media bucket" on storage.objects;
create policy "public read media bucket" on storage.objects
  for select to anon using (bucket_id = 'media');

-- Player uploads (photos and videos).
drop policy if exists "anon insert images bucket" on storage.objects;
create policy "anon insert images bucket" on storage.objects
  for insert to anon with check (bucket_id = 'images');

drop policy if exists "anon insert media bucket" on storage.objects;
create policy "anon insert media bucket" on storage.objects
  for insert to anon with check (bucket_id = 'media');

-- TODO host-only media deletion (rejecting flagged content removes files) goes
-- via the service-role key; no anon delete/update policy exists on purpose.
