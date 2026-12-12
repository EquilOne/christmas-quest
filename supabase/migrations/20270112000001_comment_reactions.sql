-- P-1545: comment likes. Comments become likable exactly like submissions:
-- one like per person per comment, toggle through host-op (service_role),
-- anon holds public SELECT only, realtime carries the events so the feed
-- refreshes counts live, and every reset/wipe path clears the table with the
-- comments it hangs off.
--
-- The reset-list surgery follows the P-1514 pattern: patch the CURRENT
-- definitions (pg_get_functiondef) instead of copying them, and fail loudly
-- if the anchors drift.

-- ---------------------------------------------------------------------------
-- Table. One like per person per comment; cascades with its comment.
-- ---------------------------------------------------------------------------
create table public.submission_comment_reactions (
  id uuid primary key default gen_random_uuid(),
  comment_id uuid not null references public.submission_comments (id) on delete cascade,
  person_id uuid not null references public.people (id),
  created_at timestamptz not null default now(),
  unique (comment_id, person_id)
);

-- P-1515 filters DELETE events by id; a filtered DELETE never arrives unless
-- the old row is in the WAL payload.
alter table public.submission_comment_reactions replica identity full;

-- ---------------------------------------------------------------------------
-- Data API surface: public read, writes only through host-op (service_role).
-- New tables MUST carry their own GRANTs (the hosted project has no default
-- privileges) and join supabase_realtime or like events silently never arrive.
-- ---------------------------------------------------------------------------
alter table public.submission_comment_reactions enable row level security;

create policy "public read submission comment reactions" on public.submission_comment_reactions
  for select to anon using (true);

grant select on public.submission_comment_reactions to anon;
grant select, insert, update, delete
  on public.submission_comment_reactions to service_role;

revoke insert, update, delete, truncate, references, trigger
  on public.submission_comment_reactions
  from anon, authenticated, public;

do $$
begin
  alter publication supabase_realtime add table public.submission_comment_reactions;
exception when duplicate_object then null;
end $$;

-- ---------------------------------------------------------------------------
-- Toggle a comment like. Locks the comment row to serialize concurrent
-- toggles: the unique constraint can never leave a duplicate and the
-- returned state matches the stored row. Same contract as
-- toggle_submission_like: FLIPS the stored row and returns the resulting
-- { liked, count } — never idempotent.
-- ---------------------------------------------------------------------------
create function public.toggle_comment_like(p_person uuid, p_comment uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  liked boolean;
  total integer;
begin
  perform 1 from public.people where id = p_person;
  if not found then
    raise exception 'Person not found' using errcode = 'P0002';
  end if;
  perform 1 from public.submission_comments where id = p_comment for update;
  if not found then
    raise exception 'Comment not found' using errcode = 'P0002';
  end if;

  delete from public.submission_comment_reactions
    where comment_id = p_comment and person_id = p_person;
  if found then
    liked := false;
  else
    insert into public.submission_comment_reactions (comment_id, person_id)
      values (p_comment, p_person);
    liked := true;
  end if;

  select count(*) into total
    from public.submission_comment_reactions where comment_id = p_comment;
  return jsonb_build_object('liked', liked, 'count', total);
end;
$$;

revoke all on function public.toggle_comment_like(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.toggle_comment_like(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- reset_game: its TRUNCATE list must gain the new table — a TRUNCATE requires
-- every FK-referencing table in the same statement, and relying on the
-- comment cascade alone silently leaves comment likes behind. Anchors are
-- the definitions as left by 20270102000001 (engagement) — no later migration
-- touched either list.
-- ---------------------------------------------------------------------------
do $$
declare
  def text := pg_get_functiondef('public.reset_game(jsonb, boolean)'::regprocedure);
  anchor constant text := 'truncate public.submission_reactions, public.submission_comments, public.draft_state,';
  patched constant text := 'truncate public.submission_reactions, public.submission_comments, public.submission_comment_reactions, public.draft_state,';
begin
  def := replace(def, anchor, patched);
  if strpos(def, patched) = 0 then
    raise exception 'P-1545: reset_game anchor drifted — submission_comment_reactions was NOT added to the truncate list';
  end if;
  execute def;
end $$;

-- host_clock_reset wipes reactions explicitly (kept for BOTH reset paths to
-- clear engagement even if the cascade path changes): gain the new table the
-- same way. The where-true guards are Issue #17's hosted-delete rule.
do $$
declare
  def text := pg_get_functiondef('public.host_clock_reset(boolean, boolean)'::regprocedure);
  anchor constant text := 'delete from public.submission_comments where true;';
  patched constant text := 'delete from public.submission_comment_reactions where true; delete from public.submission_comments where true;';
begin
  def := replace(def, anchor, patched);
  if strpos(def, patched) = 0 then
    raise exception 'P-1545: host_clock_reset anchor drifted — submission_comment_reactions was NOT added to the wipe list';
  end if;
  execute def;
end $$;
