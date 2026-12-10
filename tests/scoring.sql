-- P-1527 scoring mechanic SQL suite (runs via tests/run-sql.sh after the
-- identity/trivia/draft suites; p1517_assert / p1517_fails are defined by
-- tests/identity.sql in the same disposable cluster).
--
-- Covers what the TS unit tests cannot: the settings persistence + pre-game
-- lock trigger (including max_penalty), the start marker columns and their
-- reset, the haversine helper the GPS rule depends on, the return-task
-- submission status (approved within 150 m, flagged outside / no-GPS /
-- no-marker, everything else display-only), and the is_return / first_team
-- flags surviving seed = reset and frozen once the task has submissions.

\set ON_ERROR_STOP on

-- ---------------------------------------------------------------------------
-- Settings: seeded defaults, persistence before start, lock after start.
-- ---------------------------------------------------------------------------
select public.reset_game('{}'::jsonb, true);
select p1517_assert(
  (select soft_limit_minutes = 60 and hard_limit_minutes = 90 and max_penalty = 50
     and start_lat is null and start_lng is null and start_accuracy is null
   from public.game_state where id = 1),
  'reset seeds soft/hard/maxPenalty and clears the start marker');

update public.game_state
  set soft_limit_minutes = 45, hard_limit_minutes = 75, max_penalty = 60 where id = 1;
select p1517_assert(
  (select soft_limit_minutes = 45 and hard_limit_minutes = 75 and max_penalty = 60
   from public.game_state where id = 1),
  'all three scoring settings persist before the start');

-- The marker lands atomically with game_start and persists.
update public.game_state
  set game_start = now() - interval '1 minute',
      start_lat = 32.7800, start_lng = -96.8000, start_accuracy = 12
  where id = 1;
select p1517_assert(
  (select start_lat = 32.7800 and start_lng = -96.8000 and start_accuracy = 12
   from public.game_state where id = 1),
  'the start marker persists on game_state');

-- Once started, every setting in the triad is locked (the trigger covers the
-- three columns; max_penalty is the P-1527 addition).
select p1517_fails('P0001', 'locked once the game starts',
  $f$update public.game_state set max_penalty = 10 where id = 1$f$);
select p1517_fails('P0001', 'locked once the game starts',
  $f$update public.game_state set soft_limit_minutes = 50 where id = 1$f$);
select p1517_fails('P0001', 'locked once the game starts',
  $f$update public.game_state set hard_limit_minutes = 80 where id = 1$f$);
-- A null check constraint still applies to the marker columns.
select p1517_fails('23514', '',
  $f$update public.game_state set start_lat = 91 where id = 1$f$);

-- reset = seed: marker cleared, settings back to the seeded defaults.
select public.reset_game('{}'::jsonb, true);
select p1517_assert(
  (select start_lat is null and start_lng is null and start_accuracy is null
     and soft_limit_minutes = 60 and hard_limit_minutes = 90 and max_penalty = 50
   from public.game_state where id = 1),
  'reset clears the marker and restores the seeded settings');

-- ---------------------------------------------------------------------------
-- haversine_m: the 150 m rule's math.
-- ---------------------------------------------------------------------------
select p1517_assert(public.haversine_m(32.78, -96.8, 32.78, -96.8) < 0.001,
  'the same point is zero metres away');
select p1517_assert(public.haversine_m(32.78, -96.8, 32.781, -96.8) between 100 and 122,
  '0.001 degrees of latitude is ~111 m');
-- ~0.00134 degrees of latitude ≈ 149 m: just inside the rule.
select p1517_assert(public.haversine_m(32.78, -96.8, 32.78134, -96.8) < 150,
  'a point just inside 150 m validates');
select p1517_assert(public.haversine_m(32.78, -96.8, 32.78136, -96.8) > 150,
  'a point just outside 150 m does not');
select p1517_assert(public.haversine_m(null, -96.8, 32.78, -96.8) is null,
  'a missing coordinate is null, never a false match');

-- ---------------------------------------------------------------------------
-- Flags seed through reset_game; the return task validates GPS within 150 m.
-- ---------------------------------------------------------------------------
select public.reset_game($json$
  {"teams":[{"join_code":"RET1","color":"#111111"}],
   "categories":["challenges"],
   "tasks":[
     {"title":"Back to base","category":"challenges","difficulty":"easy","points":10,
      "is_return":true,"first_team":false},
     {"title":"Any photo","category":"challenges","difficulty":"easy","points":10,
      "is_return":false,"first_team":true}]}
$json$::jsonb, true);
select p1517_assert(
  (select is_return and not first_team from public.tasks where title = 'Back to base'),
  'reset_game seeds is_return from the payload');
select p1517_assert(
  (select first_team and not is_return from public.tasks where title = 'Any photo'),
  'reset_game seeds first_team from the payload');

insert into public.people (id, name, name_key, team_id)
  select 'eee00000-0000-0000-0000-000000000001', 'Return Runner', 'return runner', id
  from public.teams where join_code = 'RET1';
update public.game_state
  set game_start = now() - interval '5 minutes',
      start_lat = 32.7800, start_lng = -96.8000, start_accuracy = 10
  where id = 1;

-- Helper: reserve + upload one evidence file, return the resulting status.
create or replace function p1527_upload_status(
  p_sub uuid, p_task_title text, p_lat numeric, p_lng numeric)
returns text language plpgsql as $$
declare
  st text;
begin
  perform public.prepare_evidence(
    p_sub,
    (select id from public.tasks where title = p_task_title),
    'eee00000-0000-0000-0000-000000000001', p_lat, p_lng);
  insert into storage.objects (bucket_id, name)
    values ('images', 'evidence/' || p_sub::text || '/photo.jpg');
  select status into st from public.submissions where id = p_sub;
  return st;
end $$;

-- Inside the radius: approved (the return task's normal path).
select p1517_assert(
  p1527_upload_status('eee10000-0000-0000-0000-000000000001', 'Back to base', 32.7805, -96.8000)
    = 'approved',
  'a return-task submission inside 150 m is approved');

-- Outside the radius: allowed but flagged for host review (never rejected).
select p1517_assert(
  p1527_upload_status('eee10000-0000-0000-0000-000000000002', 'Back to base', 32.7850, -96.8000)
    = 'flagged',
  'a return-task submission outside 150 m is flagged, not rejected');

-- No GPS at all: flagged (the host decides).
select p1517_assert(
  p1527_upload_status('eee10000-0000-0000-0000-000000000003', 'Back to base', null, null)
    = 'flagged',
  'a return-task submission with no GPS is flagged');

-- Every other task is display-only: far-away GPS still approves.
select p1517_assert(
  p1527_upload_status('eee10000-0000-0000-0000-000000000004', 'Any photo', 10.0, 10.0)
    = 'approved',
  'non-return tasks never geo-validate');

-- No start marker (clock started without one): the return cannot validate,
-- so it is flagged rather than silently approved.
update public.game_state set start_lat = null, start_lng = null where id = 1;
select p1517_assert(
  p1527_upload_status('eee10000-0000-0000-0000-000000000005', 'Back to base', 32.7800, -96.8000)
    = 'flagged',
  'a return submission with no start marker is flagged');

-- ---------------------------------------------------------------------------
-- Frozen flags: a task with submissions cannot flip is_return/first_team.
-- ---------------------------------------------------------------------------
select p1517_fails('P0001', 'cannot be modified',
  $f$select public.replace_tasks($json$[
    {"title":"Back to base","category":"challenges","difficulty":"easy","points":10,
     "is_return":false,"first_team":false},
    {"title":"Any photo","category":"challenges","difficulty":"easy","points":10,
     "is_return":false,"first_team":true}
  ]$json$::jsonb)$f$);
-- Unchanged flags on the same task pass (verbatim inclusion is allowed).
select public.replace_tasks($json$[
  {"title":"Back to base","category":"challenges","difficulty":"easy","points":10,
   "is_return":true,"first_team":false},
  {"title":"Any photo","category":"challenges","difficulty":"easy","points":10,
   "is_return":false,"first_team":true}
]$json$::jsonb);

drop function p1527_upload_status(uuid, text, numeric, numeric);
select public.reset_game('{}'::jsonb, true);
