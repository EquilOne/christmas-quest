-- P-1551: post emoji reactions. Alongside the heart (submission_reactions,
-- untouched), a player may leave at most ONE emoji reaction per post, picked
-- from a fixed party set. Toggling goes through host-op (service_role), anon
-- holds public SELECT only, realtime carries the events so the feed refreshes
-- live, and every reset/wipe path clears the table with its submission.
--
-- The reset-list surgery follows the P-1514 pattern: patch the CURRENT
-- definitions (pg_get_functiondef) instead of copying them, and fail loudly
-- if the anchors drift.

-- ---------------------------------------------------------------------------
-- Table. One reaction per person per post; cascades with its submission. The
-- CHECK mirrors REACTION_EMOJIS in supabase/functions/_shared/reaction-emoji.ts.
-- ---------------------------------------------------------------------------
create table public.submission_emoji_reactions (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.submissions (id) on delete cascade,
  person_id uuid not null references public.people (id),
  emoji text not null check (emoji in ('👍', '❤️', '🎉', '🔥', '👏', '😮')),
  created_at timestamptz not null default now(),
  unique (submission_id, person_id)
);

-- P-1515 filters DELETE events by id; a filtered DELETE never arrives unless
-- the old row is in the WAL payload.
alter table public.submission_emoji_reactions replica identity full;

-- ---------------------------------------------------------------------------
-- Data API surface: public read, writes only through host-op (service_role).
-- New tables MUST carry their own GRANTs (the hosted project has no default
-- privileges) and join supabase_realtime or reaction events silently never
-- arrive.
-- ---------------------------------------------------------------------------
alter table public.submission_emoji_reactions enable row level security;

create policy "public read submission emoji reactions" on public.submission_emoji_reactions
  for select to anon using (true);

grant select on public.submission_emoji_reactions to anon;
grant select, insert, update, delete
  on public.submission_emoji_reactions to service_role;

revoke insert, update, delete, truncate, references, trigger
  on public.submission_emoji_reactions
  from anon, authenticated, public;

do $$
begin
  alter publication supabase_realtime add table public.submission_emoji_reactions;
exception when duplicate_object then null;
end $$;

-- ---------------------------------------------------------------------------
-- Toggle one emoji reaction. Locks the submission row to serialize concurrent
-- toggles: the unique constraint can never leave two rows for one person, and
-- the returned state matches the stored rows. The same emoji again removes it
-- (toggle off), a different allowed emoji replaces it, anything else inserts.
-- Returns the resulting { emoji (null when off), counts } where counts is the
-- per-emoji tally ordered count desc then first-created (the client's pill
-- order, so a tie never reshuffles).
-- ---------------------------------------------------------------------------
create function public.toggle_submission_emoji_reaction(
  p_person uuid,
  p_submission uuid,
  p_emoji text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_emoji text;
  counts jsonb;
begin
  perform 1 from public.people where id = p_person;
  if not found then
    raise exception 'Person not found' using errcode = 'P0002';
  end if;
  perform 1 from public.submissions where id = p_submission for update;
  if not found then
    raise exception 'Submission not found' using errcode = 'P0002';
  end if;
  if p_emoji is null
     or p_emoji <> all (array['👍', '❤️', '🎉', '🔥', '👏', '😮']::text[]) then
    raise exception 'Unknown reaction emoji' using errcode = 'P0001';
  end if;

  select emoji into current_emoji
    from public.submission_emoji_reactions
    where submission_id = p_submission and person_id = p_person;

  if current_emoji is null then
    insert into public.submission_emoji_reactions (submission_id, person_id, emoji)
      values (p_submission, p_person, p_emoji);
    current_emoji := p_emoji;
  elsif current_emoji = p_emoji then
    delete from public.submission_emoji_reactions
      where submission_id = p_submission and person_id = p_person;
    current_emoji := null;
  else
    -- A switch keeps created_at: the row is the same person's reaction slot,
    -- and the tie-break order stays stable for everyone else.
    update public.submission_emoji_reactions set emoji = p_emoji
      where submission_id = p_submission and person_id = p_person;
    current_emoji := p_emoji;
  end if;

  select coalesce(
      jsonb_agg(jsonb_build_object('emoji', tally.emoji, 'count', tally.total)
        order by tally.total desc, tally.first_at),
      '[]'::jsonb)
    into counts
    from (
      select emoji, count(*) as total, min(created_at) as first_at
        from public.submission_emoji_reactions
        where submission_id = p_submission
        group by emoji
    ) as tally;

  return jsonb_build_object('emoji', current_emoji, 'counts', counts);
end;
$$;

revoke all on function public.toggle_submission_emoji_reaction(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.toggle_submission_emoji_reaction(uuid, uuid, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- reset_game: its TRUNCATE list must gain the new table — a TRUNCATE requires
-- every FK-referencing table in the same statement, and relying on the
-- submission cascade alone silently leaves reactions behind. Anchor is the
-- list as left by 20270113000004 (comment reactions).
-- ---------------------------------------------------------------------------
do $$
declare
  def text := pg_get_functiondef('public.reset_game(jsonb, boolean)'::regprocedure);
  anchor constant text := 'truncate public.submission_reactions, public.submission_comments, public.submission_comment_reactions, public.draft_state,';
  patched constant text := 'truncate public.submission_reactions, public.submission_comments, public.submission_comment_reactions, public.submission_emoji_reactions, public.draft_state,';
begin
  def := replace(def, anchor, patched);
  if strpos(def, patched) = 0 then
    raise exception 'P-1551: reset_game anchor drifted — submission_emoji_reactions was NOT added to the truncate list';
  end if;
  execute def;
end $$;

-- host_clock_reset wipes engagement explicitly (kept for BOTH reset paths to
-- clear engagement even if the cascade path changes): gain the new table the
-- same way. The where-true guards are Issue #17's hosted-delete rule.
do $$
declare
  def text := pg_get_functiondef('public.host_clock_reset(boolean, boolean)'::regprocedure);
  anchor constant text := 'delete from public.submission_comment_reactions where true; delete from public.submission_comments where true;';
  patched constant text := 'delete from public.submission_emoji_reactions where true; delete from public.submission_comment_reactions where true; delete from public.submission_comments where true;';
begin
  def := replace(def, anchor, patched);
  if strpos(def, patched) = 0 then
    raise exception 'P-1551: host_clock_reset anchor drifted — submission_emoji_reactions was NOT added to the wipe list';
  end if;
  execute def;
end $$;
