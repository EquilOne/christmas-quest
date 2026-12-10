-- P-1514: feed engagement — reactions (likes) and comments on submissions.
--
-- Identity binds by submissions.id + people.id only (never a name snapshot);
-- both tables cascade with their submission. anon holds public SELECT only:
-- likes/comments are written through host-op (service_role) after the caller's
-- personId is validated, matching the accepted family-party trust model.
--
-- New tables MUST carry their own GRANTs (the hosted project has no default
-- privileges) and join supabase_realtime or feed events silently never arrive
-- (P-1517 cascade audit). Reset/wipe truncation lists are extended below so a
-- seed=reset clears engagement with the submissions it hangs off.

-- ---------------------------------------------------------------------------
-- Tables. One like per person per submission; comments 1–500 characters.
-- ---------------------------------------------------------------------------
create table public.submission_reactions (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.submissions (id) on delete cascade,
  person_id uuid not null references public.people (id),
  created_at timestamptz not null default now(),
  unique (submission_id, person_id)
);

create table public.submission_comments (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.submissions (id) on delete cascade,
  person_id uuid not null references public.people (id),
  body text not null check (char_length(body) between 1 and 500),
  created_at timestamptz not null default now()
);

create index submission_comments_feed_idx
  on public.submission_comments (submission_id, created_at);

-- ---------------------------------------------------------------------------
-- Data API surface: public read, writes only through host-op (service_role).
-- ---------------------------------------------------------------------------
alter table public.submission_reactions enable row level security;
alter table public.submission_comments enable row level security;

create policy "public read submission reactions" on public.submission_reactions
  for select to anon using (true);
create policy "public read submission comments" on public.submission_comments
  for select to anon using (true);

grant select on public.submission_reactions, public.submission_comments to anon;
grant select, insert, update, delete
  on public.submission_reactions, public.submission_comments to service_role;

revoke insert, update, delete, truncate, references, trigger
  on public.submission_reactions, public.submission_comments
  from anon, authenticated, public;

-- ---------------------------------------------------------------------------
-- Realtime: the feed subscribes to both tables.
-- ---------------------------------------------------------------------------
do $$
begin
  alter publication supabase_realtime add table public.submission_reactions;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.submission_comments;
exception when duplicate_object then null;
end $$;

-- ---------------------------------------------------------------------------
-- Engagement actions. Each validates the person and submission explicitly so
-- the caller gets a clean 404 instead of an FK error, and each mutates in one
-- statement so concurrent retries converge.
-- ---------------------------------------------------------------------------

-- Toggle a like. Locking the submission row serializes concurrent toggles for
-- the same submission: two callers toggling at once apply in sequence, so the
-- unique constraint can never leave a duplicate and the returned state matches
-- the stored row.
create function public.toggle_submission_like(p_person uuid, p_submission uuid)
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
  perform 1 from public.submissions where id = p_submission for update;
  if not found then
    raise exception 'Submission not found' using errcode = 'P0002';
  end if;

  delete from public.submission_reactions
    where submission_id = p_submission and person_id = p_person;
  if found then
    liked := false;
  else
    insert into public.submission_reactions (submission_id, person_id)
      values (p_submission, p_person);
    liked := true;
  end if;

  select count(*) into total
    from public.submission_reactions where submission_id = p_submission;
  return jsonb_build_object('liked', liked, 'count', total);
end;
$$;

-- Add a comment authored by the validated person. Body is trimmed by the edge
-- caller; the check constraint is the last line of defense.
create function public.add_submission_comment(p_person uuid, p_submission uuid, p_body text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  row public.submission_comments;
begin
  if p_body is null or char_length(p_body) not between 1 and 500 then
    raise exception 'Comment must be 1–500 characters';
  end if;
  perform 1 from public.people where id = p_person;
  if not found then
    raise exception 'Person not found' using errcode = 'P0002';
  end if;
  perform 1 from public.submissions where id = p_submission;
  if not found then
    raise exception 'Submission not found' using errcode = 'P0002';
  end if;
  insert into public.submission_comments (submission_id, person_id, body)
    values (p_submission, p_person, p_body)
    returning * into row;
  return to_jsonb(row);
end;
$$;

-- Delete one of the caller's own comments. A comment owned by someone else is
-- a 403; a missing comment is a 404.
create function public.delete_submission_comment(p_person uuid, p_comment uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner uuid;
begin
  select person_id into owner
    from public.submission_comments where id = p_comment for update;
  if not found then
    raise exception 'Comment not found' using errcode = 'P0002';
  end if;
  if owner is distinct from p_person then
    raise exception 'You can only delete your own comments' using errcode = 'P17AU';
  end if;
  delete from public.submission_comments where id = p_comment;
  return jsonb_build_object('commentId', p_comment);
end;
$$;

revoke all on function public.toggle_submission_like(uuid, uuid),
  public.add_submission_comment(uuid, uuid, text),
  public.delete_submission_comment(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.toggle_submission_like(uuid, uuid),
  public.add_submission_comment(uuid, uuid, text),
  public.delete_submission_comment(uuid, uuid)
  to service_role;

-- ---------------------------------------------------------------------------
-- reset_game / host_clock_reset: their wipe lists must gain the engagement
-- tables. TRUNCATE requires every FK-referencing table in the same list once
-- submissions is truncated, so simply relying on ON DELETE CASCADE is not
-- enough. Patch the CURRENT definitions with string surgery (pg_get_functiondef)
-- instead of copying them: after the P-1527 lane merges, its reset body carries
-- max_penalty/start-marker resets, and a stale copy here would silently drop
-- them. Anchors below are present in the P-1526 and P-1527 variants.
-- ---------------------------------------------------------------------------
do $$
declare
  def text := pg_get_functiondef('public.reset_game(jsonb, boolean)'::regprocedure);
begin
  def := replace(def, 'truncate public.draft_state,',
    'truncate public.submission_reactions, public.submission_comments, public.draft_state,');
  execute def;
end $$;

do $$
declare
  def text := pg_get_functiondef('public.host_clock_reset(boolean, boolean)'::regprocedure);
begin
  def := replace(def, 'delete from public.vote_decisions;',
    'delete from public.submission_reactions; delete from public.submission_comments; delete from public.vote_decisions;');
  execute def;
end $$;
