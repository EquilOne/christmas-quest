-- Remediation for review finding P-1453 (server-side lane).
-- Client-set timestamps, forged votes, arbitrary team moves, sweep award
-- storage, duplicate awards, task-with-submissions mutation, and the pair
-- graph are all pushed into DB-level guarantees; player-only writes move to
-- the host-op Edge Function (cast-vote, claim-player) with the service role.

-- ---------------------------------------------------------------------------
-- Shared rate limiting (M1, M2, C4): durable global limiter, one row per
-- action per tick bucket. Not keyed by IP — X-Forwarded-For is client-supplied
-- and untrustworthy. Anon gets nothing; only the service-role functions read
-- and write it.
-- ---------------------------------------------------------------------------
create table public.rate_limit (
  key text primary key,
  window_start timestamptz not null,
  count int not null default 0
);

alter table public.rate_limit enable row level security;
-- No policies: RLS denies anon/authenticated everything. service_role bypasses.

-- Atomic consume. ON CONFLICT DO UPDATE takes the row lock on conflict, so
-- concurrent invocations serialize per key. Returns true when the call is
-- within the limit (and counts it), false when the bucket is exhausted.
create function public.consume_rate_limit(
  p_key text,
  p_max int,
  p_window_secs int
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  bucket timestamptz :=
    to_timestamp(floor(extract(epoch from now()) / p_window_secs) * p_window_secs);
  c int;
begin
  insert into public.rate_limit (key, window_start, count)
  values (p_key, bucket, 1)
  on conflict (key) do update
    set count = case when rate_limit.window_start = bucket then rate_limit.count + 1 else 1 end,
        window_start = bucket
  returning count into c;
  return c <= p_max;
end;
$$;

-- Read-only check (no consume) — used for the host-code lockout gate.
create function public.rate_limit_exceeded(
  p_key text,
  p_max int,
  p_window_secs int
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  bucket timestamptz :=
    to_timestamp(floor(extract(epoch from now()) / p_window_secs) * p_window_secs);
  c int;
begin
  select count into c from public.rate_limit
  where key = p_key and window_start = bucket;
  return coalesce(c, 0) >= p_max;
end;
$$;

revoke all on function public.consume_rate_limit(text, int, int) from public, anon, authenticated;
revoke all on function public.rate_limit_exceeded(text, int, int) from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, int, int) to service_role;
grant execute on function public.rate_limit_exceeded(text, int, int) to service_role;

-- ---------------------------------------------------------------------------
-- C1/C13: submissions cannot forge created_at, and cannot land outside the
-- admission window. The clock must be running (game_start set, ended_at null)
-- and the submission must beat the configured hard limit. Service role is NOT
-- exempt — the window is a game rule, not a trust boundary.
-- ---------------------------------------------------------------------------
create or replace function public.submission_admission()
returns trigger
language plpgsql
as $$
declare
  gs public.game_state;
begin
  new.created_at := now();

  select * into gs from public.game_state where id = 1;
  if gs.game_start is null then
    raise exception 'The game clock has not started yet';
  end if;
  if gs.ended_at is not null then
    raise exception 'The game has ended — no more submissions';
  end if;
  if new.created_at - gs.game_start >= make_interval(mins => gs.hard_limit_minutes) then
    raise exception 'Submission past the %-minute hard stop', gs.hard_limit_minutes;
  end if;
  return new;
end;
$$;

create trigger submission_admission
  before insert on public.submissions
  for each row
  execute function public.submission_admission();

create or replace function public.force_media_created_at()
returns trigger
language plpgsql
as $$
begin
  new.created_at := now();
  return new;
end;
$$;

create trigger force_media_created_at
  before insert on public.media
  for each row
  execute function public.force_media_created_at();

-- ---------------------------------------------------------------------------
-- C2: no client-side votes. Every anon policy on bonus_votes goes; voting
-- happens through the host-op cast-vote action (service role).
-- ---------------------------------------------------------------------------
drop policy if exists "anon insert bonus votes" on public.bonus_votes;
drop policy if exists "anon update bonus votes" on public.bonus_votes;

-- ---------------------------------------------------------------------------
-- C3: no anon team (re)assignment. Joining a team goes through the host-op
-- claim-player action, which validates the join code and claims atomically.
-- The pairing trigger (below) still fires — it runs under the service role.
-- ---------------------------------------------------------------------------
drop policy if exists "anon update people" on public.people;
revoke update (team_id) on public.people from anon;
revoke update on public.people from anon;

-- ---------------------------------------------------------------------------
-- C8: pair propagation over the full graph. Statement-level trigger with a
-- recursive CTE: every person connected through player_pairs to a changed row
-- converges onto that row's new team (null clears the whole component). Chain
-- states like A–B–C and already-split pairs converge in one statement.
-- ---------------------------------------------------------------------------
create or replace function public.propagate_player_pairing()
returns trigger
language plpgsql
as $$
declare
  conflict uuid;
begin
  -- The propagation UPDATE below re-fires this trigger; skip nested runs.
  if pg_trigger_depth() > 1 then
    return null;
  end if;

  -- Every person connected through player_pairs to a changed row, with that
  -- row's new team as the target. The recursive union walks the full graph
  -- (A–B–C chains included) in one pass.
  create temp table _pair_targets on commit drop as
  with recursive comp as (
    select s.id as pid, s.team_id as target
    from new_rows s
    union
    select case when pp.person_a = c.pid then pp.person_b else pp.person_a end,
           c.target
    from comp c
    join public.player_pairs pp on pp.person_a = c.pid or pp.person_b = c.pid
  )
  select distinct pid, target from comp;

  -- A person reachable from two changed rows with different target teams is
  -- ambiguous — reject instead of picking a winner silently.
  select pid into conflict
  from _pair_targets
  group by pid
  having count(*) > 1
  limit 1;
  if conflict is not null then
    drop table _pair_targets;
    raise exception 'Paired people were moved to conflicting teams in one statement';
  end if;

  update public.people p
  set team_id = t.target
  from _pair_targets t
  where p.id = t.pid
    and p.team_id is distinct from t.target;

  drop table _pair_targets;
  return null;
end;
$$;

drop trigger if exists player_pairing on public.people;

-- Transition tables allow neither multi-event nor column-list triggers, so the
-- update trigger watches the whole row; the function is a no-op when no
-- relevant change occurred.
create trigger player_pairing_insert
  after insert on public.people
  referencing new table as new_rows
  for each statement
  execute function public.propagate_player_pairing();

create trigger player_pairing_update
  after update on public.people
  referencing new table as new_rows
  for each statement
  execute function public.propagate_player_pairing();

-- ---------------------------------------------------------------------------
-- C9: a task with submissions is frozen — no column change, no delete. The
-- host-op actions pre-check for clean errors; this trigger is the guarantee.
-- ---------------------------------------------------------------------------
create or replace function public.protect_tasks_with_submissions()
returns trigger
language plpgsql
as $$
begin
  if exists (select 1 from public.submissions where task_id = old.id) then
    raise exception 'Task "%" has submissions and cannot be modified or deleted',
      old.title;
  end if;
  return coalesce(new, old);
end;
$$;

create trigger protect_tasks_with_submissions
  before update or delete on public.tasks
  for each row
  execute function public.protect_tasks_with_submissions();

-- Unique titles: replace-tasks upserts by title (M25 needs a conflict target).
create unique index if not exists tasks_title_unique on public.tasks (title);

-- ---------------------------------------------------------------------------
-- C19 + M5: sweeps are never stored (display derives the amount from the
-- formula), and (bonus, team) is awarded at most once per submission — the
-- zero-uuid coalesce makes null submission_id occupy one slot in the index.
-- ---------------------------------------------------------------------------
create or replace function public.reject_stored_sweeps()
returns trigger
language plpgsql
as $$
declare
  rt text;
begin
  select rule_type into rt from public.bonuses where id = new.bonus_id;
  if rt = 'sweep_category' then
    raise exception 'Sweep bonuses are computed live and can never be stored as awards';
  end if;
  return new;
end;
$$;

create trigger reject_stored_sweeps
  before insert or update of bonus_id on public.bonus_awards
  for each row
  execute function public.reject_stored_sweeps();

drop index if exists bonus_awards_bonus_team_unique;
create unique index bonus_awards_one_per_team
  on public.bonus_awards (
    bonus_id,
    team_id,
    coalesce(submission_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

-- ---------------------------------------------------------------------------
-- M14: soft limit strictly below hard limit (the old check allowed equality).
-- Existing row is 60/90 — fits.
-- ---------------------------------------------------------------------------
alter table public.game_state
  add constraint game_state_soft_lt_hard check (soft_limit_minutes < hard_limit_minutes);

-- ---------------------------------------------------------------------------
-- M21: narrator claims are keyed per game_start, so a clock restart gets its
-- own ticks without colliding with the previous game's claims.
-- ---------------------------------------------------------------------------
alter table public.narrator_posts
  add column game_start timestamptz;

alter table public.narrator_posts
  drop constraint if exists narrator_posts_tick_key;
drop index if exists narrator_posts_tick_key;
create unique index narrator_posts_tick_per_game
  on public.narrator_posts (
    tick,
    coalesce(game_start, '0001-01-01T00:00:00Z'::timestamptz)
  );

-- ---------------------------------------------------------------------------
-- M6: close-vote — tally + award + deactivate in ONE statement, therefore one
-- transaction. Plurality wins; ties break on submission time (config.tiebreak:
-- 'earliest' or 'latest'), then id. Only votes on approved submissions count.
-- ---------------------------------------------------------------------------
create function public.close_vote(p_bonus uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  b public.bonuses;
  cfg jsonb;
  tiebreak text := 'earliest';
  win record;
  result jsonb;
begin
  select * into b from public.bonuses where id = p_bonus for update;
  if not found then
    raise exception 'Bonus not found' using errcode = 'P0002';
  end if;
  if b.rule_type <> 'vote' then
    raise exception 'close-vote only applies to vote bonuses';
  end if;

  cfg := coalesce(b.config, '{}'::jsonb);
  if cfg ? 'tiebreak' then
    tiebreak := cfg->>'tiebreak';
  end if;
  if tiebreak not in ('earliest', 'latest') then
    raise exception 'Unknown tiebreak: %', tiebreak;
  end if;

  select s.id as submission_id, s.team_id, count(*) as votes
  into win
  from public.bonus_votes v
  join public.submissions s on s.id = v.submission_id
  where v.bonus_id = p_bonus and s.status = 'approved'
  group by s.id, s.team_id, s.created_at
  order by count(*) desc,
    case when tiebreak = 'latest' then -1 else 1 end * extract(epoch from s.created_at),
    s.id
  limit 1;

  if win is null then
    update public.bonuses set active = false where id = p_bonus;
    return jsonb_build_object('awarded', false, 'reason', 'no votes');
  end if;

  insert into public.bonus_awards (bonus_id, team_id, submission_id)
  values (p_bonus, win.team_id, win.submission_id)
  on conflict (bonus_id, team_id, coalesce(submission_id, '00000000-0000-0000-0000-000000000000'::uuid))
  do nothing;

  update public.bonuses set active = false where id = p_bonus;

  result := jsonb_build_object(
    'awarded', true,
    'submissionId', win.submission_id,
    'teamId', win.team_id,
    'votes', win.votes
  );
  return result;
end;
$$;

revoke all on function public.close_vote(uuid) from public, anon, authenticated;
grant execute on function public.close_vote(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- M25: replace-tasks in one SQL function = one transaction. Either the whole
-- payload lands or nothing does. Rejects any change (or deletion) of a task
-- with submissions — identical rows are skipped, not rewritten.
-- ---------------------------------------------------------------------------
create function public.replace_tasks(p_tasks jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  _task_json jsonb;
  inserted int := 0;
  updated int := 0;
  removed int := 0;
  payload_titles text[];
  existing_titles text[];
  frozen_title text;
begin
  if jsonb_typeof(p_tasks) <> 'array' then
    raise exception 'tasks must be an array';
  end if;

  -- Category FK pre-check for a clean error before any write.
  for _task_json in select * from jsonb_array_elements(p_tasks) loop
    if not exists (select 1 from public.categories where name = _task_json->>'category') then
      raise exception 'Unknown category "%"', _task_json->>'category';
    end if;
    payload_titles := payload_titles || (_task_json->>'title');
  end loop;

  if exists (
    select 1 from unnest(payload_titles) t
    group by t having count(*) > 1
  ) then
    raise exception 'Duplicate titles in the payload';
  end if;

  -- C9: a task with submissions is frozen — any field change or deletion
  -- (i.e. absence from the payload) rejects the whole call.
  for frozen_title in
    select t.title from public.tasks t
    where exists (select 1 from public.submissions s where s.task_id = t.id)
      and not (t.title = any(payload_titles))
  loop
    raise exception 'Task "%" has submissions and cannot be deleted', frozen_title;
  end loop;

  select t.title into frozen_title
  from public.tasks t
  join jsonb_array_elements(p_tasks) j on j->>'title' = t.title
  where exists (select 1 from public.submissions s where s.task_id = t.id)
    and (t.description, t.category, t.difficulty, t.points, t.lat, t.lng)
      is distinct from
        (coalesce(j->>'description', ''), j->>'category', j->>'difficulty',
         (j->>'points')::int, nullif(j->>'lat', '')::numeric, nullif(j->>'lng', '')::numeric)
  limit 1;
  if frozen_title is not null then
    raise exception 'Task "%" has submissions and cannot be modified', frozen_title;
  end if;

  select array_agg(title) into existing_titles
  from public.tasks
  where title = any(payload_titles);

  insert into public.tasks (title, description, category, difficulty, points, lat, lng)
  select
    t->>'title',
    coalesce(t->>'description', ''),
    t->>'category',
    t->>'difficulty',
    (t->>'points')::int,
    nullif(t->>'lat', '')::numeric,
    nullif(t->>'lng', '')::numeric
  from jsonb_array_elements(p_tasks) t
  on conflict (title) do update
    set description = excluded.description,
        category = excluded.category,
        difficulty = excluded.difficulty,
        points = excluded.points,
        lat = excluded.lat,
        lng = excluded.lng
    where (public.tasks.description,
           public.tasks.category,
           public.tasks.difficulty,
           public.tasks.points,
           public.tasks.lat,
           public.tasks.lng)
      is distinct from
          (excluded.description,
           excluded.category,
           excluded.difficulty,
           excluded.points,
           excluded.lat,
           excluded.lng);

  get diagnostics inserted = row_count;
  -- row_count covers inserts + real updates; updates = touched − new rows.
  updated := inserted
    - (select count(*) from unnest(payload_titles) t
       where not coalesce(existing_titles, '{}'::text[]) @> array[t]);

  -- Delete tasks absent from the payload that have no submissions. Deleting a
  -- submitted task trips the protection trigger and rolls the call back.
  delete from public.tasks t
  where not (t.title = any(payload_titles))
    and not exists (select 1 from public.submissions s where s.task_id = t.id);
  get diagnostics removed = row_count;

  return jsonb_build_object('inserted', inserted, 'updated', updated, 'removed', removed);
end;
$$;

revoke all on function public.replace_tasks(jsonb) from public, anon, authenticated;
grant execute on function public.replace_tasks(jsonb) to service_role;

