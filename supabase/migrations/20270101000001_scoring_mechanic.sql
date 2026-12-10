-- P-1527: scoring mechanic — max penalty, start marker, return + first-mover task flags.
--
-- Settings: soft/hard already exist (soft_limit_minutes/hard_limit_minutes);
-- this adds max_penalty (default 50) under the same pre-game lock. The
-- start marker (start_lat/start_lng/start_accuracy) is the host phone's
-- position captured when the host presses Start Game; it is the return
-- task's GPS anchor and the map star.
--
-- tasks.is_return: this task is THE return-to-start task. Completion
-- requires a media upload (the storage webhook that links evidence only
-- fires for an uploaded file, so "requires media" is structural) and
-- submission GPS within 150 m of the start marker. A team SELFIE is
-- instructed in the client's copy (front-camera hint) — camera direction
-- cannot be verified server-side. GPS outside the radius (or missing GPS /
-- missing marker) does NOT reject the submission: it lands as 'flagged'
-- for host review — the flag-review escape hatch for GPS glitches.
-- Scoring counts APPROVED submissions only, so a flagged return does not
-- stop the penalty clock until the host approves it.
--
-- tasks.first_team: first APPROVED submission on this task earns
-- round(0.2 * points) in live scoring (computed, never stored).

alter table public.game_state
  add column if not exists max_penalty int not null default 50,
  add column if not exists start_lat numeric check (start_lat between -90 and 90),
  add column if not exists start_lng numeric check (start_lng between -180 and 180),
  add column if not exists start_accuracy numeric check (start_accuracy >= 0);

alter table public.game_state
  add constraint game_state_max_penalty_sane check (max_penalty between 0 and 1000);

alter table public.tasks
  add column if not exists is_return boolean not null default false,
  add column if not exists first_team boolean not null default false;

-- The pre-game lock (P-1503) now covers max_penalty too: all three
-- settings lock once the clock starts on the same game_start.
create or replace function public.lock_time_limits_once_started()
returns trigger
language plpgsql
as $$
begin
  if new.game_start is not null
    and new.game_start = old.game_start
    and (new.soft_limit_minutes, new.hard_limit_minutes, new.max_penalty)
      is distinct from (old.soft_limit_minutes, old.hard_limit_minutes, old.max_penalty) then
    raise exception 'Time limits are locked once the game starts';
  end if;
  return new;
end;
$$;

drop trigger if exists lock_time_limits_once_started on public.game_state;
create trigger lock_time_limits_once_started
  before update of game_start, soft_limit_minutes, hard_limit_minutes, max_penalty on public.game_state
  for each row
  execute function public.lock_time_limits_once_started();

-- Haversine distance in metres (null when any coordinate is null).
create or replace function public.haversine_m(
  p_lat1 numeric, p_lng1 numeric, p_lat2 numeric, p_lng2 numeric)
returns double precision
language sql immutable
as $$
  select 6371000::double precision * 2 * asin(sqrt(
    power(sin(radians((p_lat2 - p_lat1)::double precision) / 2), 2)
    + cos(radians(p_lat1::double precision)) * cos(radians(p_lat2::double precision))
      * power(sin(radians((p_lng2 - p_lng1)::double precision) / 2), 2)))
$$;

-- link_uploaded_evidence with the return-task GPS check: the ONLY
-- geo-validation in the app (everything else stays display-only). A
-- return-task submission outside 150 m of the start marker — or with no
-- GPS, or before a marker exists — is inserted as 'flagged' so the host
-- can review it instead of silently rejecting it.
create or replace function public.link_uploaded_evidence()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  intent public.evidence_intents;
  person_id uuid;
  person_team uuid;
  person_name text;
  task_is_return boolean := false;
  sub_status text := 'approved';
  marker_lat numeric;
  marker_lng numeric;
begin
  perform 1 from public.game_state where id = 1 for share;
  delete from public.evidence_intents
    where id = split_part(new.name, '/', 2)::uuid
    returning * into intent;
  if intent.id is null then
    raise exception 'Upload has no reservation — retry';
  end if;
  if intent.created_at < now() - interval '1 hour' then
    raise exception 'Upload expired — retry';
  end if;
  select p.id, p.team_id, p.name
    into person_id, person_team, person_name
    from public.people p
    where p.id = intent.person_id;
  if person_id is null or person_team is null then
    raise exception 'Join a team before submitting — upload again after re-joining';
  end if;
  select t.is_return, gs.start_lat, gs.start_lng
    into task_is_return, marker_lat, marker_lng
    from public.tasks t, public.game_state gs
    where t.id = intent.task_id and gs.id = 1;
  if task_is_return is true then
    if marker_lat is null or marker_lng is null
      or intent.lat is null or intent.lng is null
      or public.haversine_m(intent.lat, intent.lng, marker_lat, marker_lng) > 150 then
      sub_status := 'flagged';
    end if;
  end if;
  insert into public.submissions (id, task_id, team_id, person_id, person_name, lat, lng, status)
    values (intent.id, intent.task_id, person_team, person_id, person_name, intent.lat, intent.lng, sub_status);
  insert into public.media (submission_id, type, storage_path)
    values (intent.id, case new.bucket_id when 'media' then 'video' else 'image' end, new.name);
  return new;
end;
$$;

drop trigger if exists link_uploaded_evidence on storage.objects;
create trigger link_uploaded_evidence
  after insert on storage.objects
  for each row
  when (new.bucket_id in ('images', 'media') and new.name like 'evidence/%')
  execute function public.link_uploaded_evidence();

-- replace_tasks carrying the new flags (the frozen-task compare includes
-- them, so flipping a flag on a submitted task is rejected like any edit).
create or replace function public.replace_tasks(p_tasks jsonb)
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
    and (t.description, t.category, t.difficulty, t.points, t.lat, t.lng, t.is_return, t.first_team)
      is distinct from
        (coalesce(j->>'description', ''), j->>'category', j->>'difficulty',
         (j->>'points')::int, nullif(j->>'lat', '')::numeric, nullif(j->>'lng', '')::numeric,
         coalesce(nullif(j->>'is_return', '')::boolean, false),
         coalesce(nullif(j->>'first_team', '')::boolean, false))
  limit 1;
  if frozen_title is not null then
    raise exception 'Task "%" has submissions and cannot be modified', frozen_title;
  end if;

  select array_agg(title) into existing_titles
  from public.tasks
  where title = any(payload_titles);

  insert into public.tasks (title, description, category, difficulty, points, lat, lng, is_return, first_team)
  select
    t->>'title',
    coalesce(t->>'description', ''),
    t->>'category',
    t->>'difficulty',
    (t->>'points')::int,
    nullif(t->>'lat', '')::numeric,
    nullif(t->>'lng', '')::numeric,
    coalesce(nullif(t->>'is_return', '')::boolean, false),
    coalesce(nullif(t->>'first_team', '')::boolean, false)
  from jsonb_array_elements(p_tasks) t
  on conflict (title) do update
    set description = excluded.description,
        category = excluded.category,
        difficulty = excluded.difficulty,
        points = excluded.points,
        lat = excluded.lat,
        lng = excluded.lng,
        is_return = excluded.is_return,
        first_team = excluded.first_team
    where (public.tasks.description,
           public.tasks.category,
           public.tasks.difficulty,
           public.tasks.points,
           public.tasks.lat,
           public.tasks.lng,
           public.tasks.is_return,
           public.tasks.first_team)
      is distinct from
          (excluded.description,
           excluded.category,
           excluded.difficulty,
           excluded.points,
           excluded.lat,
           excluded.lng,
           excluded.is_return,
           excluded.first_team);

  get diagnostics inserted = row_count;
  updated := inserted
    - (select count(*) from unnest(payload_titles) t
       where not coalesce(existing_titles, '{}'::text[]) @> array[t]);

  delete from public.tasks t
  where not (t.title = any(payload_titles))
    and not exists (select 1 from public.submissions s where s.task_id = t.id);
  get diagnostics removed = row_count;

  return jsonb_build_object('inserted', inserted, 'updated', updated, 'removed', removed);
end;
$$;

revoke all on function public.replace_tasks(jsonb) from public, anon, authenticated;
grant execute on function public.replace_tasks(jsonb) to service_role;

-- reset_game with the new flags: the payload's is_return/first_team land
-- on the seeded tasks, and the clock line clears the start marker and
-- resets max_penalty alongside the limits (seed = reset). Body tracks the
-- current definition (20261230000001_draft_picks) — trivia/draft state is
-- truncated and the teams guard stands aside for this one transaction.
create or replace function public.reset_game(p_setup jsonb, p_force boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  gs public.game_state;
  bad_titles text;
  bonus jsonb;
  task_id uuid;
  cfg jsonb;
begin
  select * into strict gs from public.game_state where id = 1 for update;
  -- FOR UPDATE here is the EXCLUSIVE side of the reset/prepare handshake:
  -- prepares and the upload webhook hold FOR SHARE on this row, so they
  -- either commit before this wipe (their rows go with it) or run after it
  -- (prepare finds no person; the webhook's admission trigger rejects
  -- against the cleared clock) — never straddle it.
  if gs.ended_at is not null and p_force is not true
    and (gs.results_exported_at is null or gs.results_exported_at < gs.ended_at) then
    raise exception 'Results were not exported after the game ended — export first, or call reset with force'
      using errcode = 'P17IX';
  end if;

  -- The full reseed is the sanctioned way to change teams during a live
  -- game: marker-scoped like app.person_rename, transaction-local, so the
  -- P-1519 teams guard steps aside for exactly this transaction.
  perform set_config('app.force_team_change', 'true', true);

  -- FK-safe wipe (same shape as section (a)): an explicit null of the
  -- captains clears the only people back-reference, and the ordered DELETEs
  -- let bug_reports survive (task_id/team_id land on SET NULL).
  truncate public.draft_state, public.vote_decisions, public.bonus_awards, public.bonus_votes,
    public.media, public.submissions, public.evidence_intents,
    public.narrator_posts,
    public.trivia_attempts, public.captain_offers, public.draft_log,
    public.draft_order, public.draft_pool;
  update public.teams set captain_person_id = null;
  delete from public.people;
  delete from public.tasks;
  delete from public.teams;
  delete from public.bonuses;
  delete from public.categories;
  delete from public.trivia_questions;

  if jsonb_typeof(p_setup->'categories') = 'array' then
    insert into public.categories (name, display_order)
    select value #>> '{}', ord
    from jsonb_array_elements(p_setup->'categories') with ordinality as c(value, ord);
  end if;

  if jsonb_typeof(p_setup->'teams') = 'array' then
    insert into public.teams (join_code, color, name)
    select t->>'join_code', coalesce(t->>'color', '#374151'), nullif(t->>'name', '')
    from jsonb_array_elements(p_setup->'teams') as t;
  end if;

  if jsonb_typeof(p_setup->'tasks') = 'array' then
    select string_agg(t->>'title', ', ') into bad_titles
    from jsonb_array_elements(p_setup->'tasks') as t
    where not exists (select 1 from public.categories where name = t->>'category');
    if bad_titles is not null then
      raise exception 'Task references an unknown category'
        using errcode = '23503',
          detail = 'Tasks: ' || bad_titles,
          hint = 'Add the category to the payload''s categories array first.';
    end if;
    insert into public.tasks (title, description, category, difficulty, points, lat, lng, is_return, first_team)
    select t->>'title', coalesce(t->>'description', ''), t->>'category', t->>'difficulty',
      (t->>'points')::int, nullif(t->>'lat', '')::numeric, nullif(t->>'lng', '')::numeric,
      coalesce(nullif(t->>'is_return', '')::boolean, false),
      coalesce(nullif(t->>'first_team', '')::boolean, false)
    from jsonb_array_elements(p_setup->'tasks') as t;
  end if;

  if jsonb_typeof(p_setup->'bonuses') = 'array' then
    for bonus in select * from jsonb_array_elements(p_setup->'bonuses') loop
      cfg := coalesce(bonus->'config', '{}'::jsonb) - 'taskTitle';
      if bonus->>'ruleType' = 'vote' then
        if jsonb_typeof(bonus->'config'->'taskTitle') <> 'string' then
          raise exception 'Vote bonus must reference a task via config.taskTitle'
            using detail = 'Bonus: ' || (bonus->>'name');
        end if;
        select id into task_id from public.tasks where title = bonus->'config'->>'taskTitle';
        if task_id is null then
          raise exception 'Vote bonus references an unknown taskTitle'
            using errcode = '23503',
              detail = 'Bonus: ' || (bonus->>'name')
                  || ' — taskTitle: ' || (bonus->'config'->>'taskTitle');
        end if;
        cfg := jsonb_set(cfg, '{task_id}', to_jsonb(task_id));
      end if;
      insert into public.bonuses (name, description, points, rule_type, config)
      values (bonus->>'name', coalesce(bonus->>'description', ''), (bonus->>'points')::int,
        bonus->>'ruleType', cfg);
    end loop;
  end if;

  update public.game_state set
    game_start = null,
    ended_at = null,
    soft_limit_minutes = 60,
    hard_limit_minutes = 90,
    max_penalty = 50,
    start_lat = null,
    start_lng = null,
    start_accuracy = null,
    results_exported_at = null
  where id = 1;

  return jsonb_build_object(
    'teams', (select count(*) from public.teams),
    'categories', (select count(*) from public.categories),
    'tasks', (select count(*) from public.tasks),
    'bonuses', (select count(*) from public.bonuses));
end;
$$;

-- host_clock_reset clears the start marker with the clock: a fresh game
-- must never validate a return against the previous game's wall.
create or replace function public.host_clock_reset(p_wipe boolean, p_force boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  gs public.game_state;
begin
  select * into strict gs from public.game_state where id = 1 for update;
  if gs.game_start is null then
    raise exception 'No game to reset — the clock is already cleared';
  end if;
  if gs.ended_at is not null and p_force is not true
    and (gs.results_exported_at is null or gs.results_exported_at < gs.ended_at) then
    raise exception 'Results were not exported after the game ended — export first, or reset with force'
      using errcode = 'P17IX';
  end if;
  update public.game_state set game_start = null, ended_at = null,
    start_lat = null, start_lng = null, start_accuracy = null where id = 1;
  delete from public.evidence_intents;
  if p_wipe then
    delete from public.vote_decisions;
    delete from public.bonus_awards;
    delete from public.bonus_votes;
    delete from public.media;
    delete from public.submissions;
    delete from public.narrator_posts;
  end if;
end;
$$;
