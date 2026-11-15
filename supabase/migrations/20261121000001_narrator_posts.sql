-- Frostbyte narrator posts (P-1451). One row per clock tick (15/30/45/60/75)
-- plus the game-over wrap-up, stored as tick = 0.
-- tick is unique: first Edge Function invocation to claim a tick wins; the
-- unique index is the idempotency guard against racing clients.
create table public.narrator_posts (
  id uuid primary key default gen_random_uuid (),
  tick int not null unique,
  body text not null,
  created_at timestamptz not null default now ()
);

alter table public.narrator_posts enable row level security;

-- Public read (feed renders narrator posts); no anon writes — the frostbyte
-- Edge Function inserts with the service-role key.
create policy "public read narrator posts" on public.narrator_posts
  for select to anon using (true);

-- Narrator posts stream to the feed via realtime. Re-runnable: duplicate
-- membership raises duplicate_object, swallowed.
do $$
begin
  begin
    alter publication supabase_realtime add table public.narrator_posts;
  exception
    when duplicate_object then null;
  end;
end $$;
