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
select public.reset_game(:'game_config'::jsonb, true);
select id as seeded_return_id from public.tasks where is_return \gset
select p1517_assert(
  (select count(*) from public.tasks where is_return) = 1
  and (select title = 'Home for Christmas'
    and description like '%team selfie at the start location%'
    and not first_team from public.tasks where id = :'seeded_return_id'),
  'the checked-in seed creates exactly one return task with the team-selfie criteria');
select p1517_fails('P17RT', 'exactly one task with is_return: true',
  $f$select public.reset_game('{}'::jsonb, true)$f$);
select p1517_fails('P17RT', 'exactly one task with is_return: true',
  $f$select public.reset_game(test_game_setup(test_game_setup()), true)$f$);
select p1517_fails('22023', 'Game setup must include at least 2 teams',
  $f$select public.reset_game(test_game_setup('{"teams":[{"join_code":"SOLO"}]}'), true)$f$);
select p1517_fails('22023', 'Game setup must include at least 2 teams',
  $f$select public.reset_game(test_game_setup('{"teams":[]}'), true)$f$);
select p1517_assert((select id from public.tasks where is_return) = :'seeded_return_id',
  'invalid seeds do not wipe the existing setup');
select p1517_fails('23505', 'tasks_single_return',
  $f$insert into public.tasks (title, category, difficulty, points, is_return)
     select 'Another return', category, difficulty, points, true from public.tasks where is_return$f$);
select p1517_fails('P17RT', 'cannot be deleted',
  $f$delete from public.tasks where is_return$f$);
select p1517_fails('P17RT', 'role is set by the game seed',
  $f$update public.tasks set is_return = false where is_return$f$);
select p1517_fails('P17RT', 'role is set by the game seed',
  $f$update public.tasks set is_return = true where title = 'Pinecone Pickup'$f$);
select p1517_assert(
  (select soft_limit_minutes = 60 and hard_limit_minutes = 90 and max_penalty = 50
     and frostbyte_interval_minutes = 10
     and start_lat is null and start_lng is null and start_accuracy is null
   from public.game_state where id = 1),
  'reset seeds soft/hard/maxPenalty + a 10-minute Frostbyte cadence and clears the start marker');

update public.game_state
  set soft_limit_minutes = 45, hard_limit_minutes = 75, max_penalty = 60 where id = 1;
select p1517_assert(
  (select soft_limit_minutes = 45 and hard_limit_minutes = 75 and max_penalty = 60
   from public.game_state where id = 1),
  'all three scoring settings persist before the start');

-- P-1586: the Frostbyte cadence is a bounded pre-game host setting.
update public.game_state set frostbyte_interval_minutes = 5 where id = 1;
select p1517_assert(
  (select frostbyte_interval_minutes = 5 from public.game_state where id = 1),
  'the Frostbyte cadence persists before the start');
select p1517_fails('23514', '',
  $f$update public.game_state set frostbyte_interval_minutes = 0 where id = 1$f$);
select p1517_fails('23514', '',
  $f$update public.game_state set frostbyte_interval_minutes = 61 where id = 1$f$);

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
select p1517_fails('P0001', 'locked once the game starts',
  $f$update public.game_state set frostbyte_interval_minutes = 15 where id = 1$f$);
-- A null check constraint still applies to the marker columns.
select p1517_fails('23514', '',
  $f$update public.game_state set start_lat = 91 where id = 1$f$);

-- reset = seed: marker cleared, settings back to the seeded defaults.
select public.reset_game(:'game_config'::jsonb, true);
select p1517_assert(
  (select count(*) from public.tasks where is_return and id <> :'seeded_return_id') = 1,
  'a second reset recreates the return task');
select p1517_assert(
  (select start_lat is null and start_lng is null and start_accuracy is null
     and soft_limit_minutes = 60 and hard_limit_minutes = 90 and max_penalty = 50
     and frostbyte_interval_minutes = 10
   from public.game_state where id = 1),
  'reset clears the marker, restores the seeded settings, and resets the Frostbyte cadence');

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
select public.reset_game(test_game_setup($json$
  {"teams":[{"join_code":"RET1","color":"#111111"},{"join_code":"RET2","color":"#222222"}],
   "categories":["challenges"],
   "tasks":[
     {"title":"Any photo","category":"challenges","difficulty":"easy","points":10,
      "is_return":false,"first_team":true}]}
$json$), true);
select p1517_assert(
  (select is_return and not first_team from public.tasks where title = 'Home for Christmas'),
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
  p1527_upload_status('eee10000-0000-0000-0000-000000000001', 'Home for Christmas', 32.78134, -96.8000)
    = 'approved',
  'a return-task submission inside 150 m is approved');

-- Outside the radius: allowed but flagged for host review (never rejected).
select p1517_assert(
  p1527_upload_status('eee10000-0000-0000-0000-000000000002', 'Home for Christmas', 32.78136, -96.8000)
    = 'flagged',
  'a return-task submission outside 150 m is flagged, not rejected');

-- No GPS at all: flagged (the host decides).
select p1517_assert(
  p1527_upload_status('eee10000-0000-0000-0000-000000000003', 'Home for Christmas', null, null)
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
  p1527_upload_status('eee10000-0000-0000-0000-000000000005', 'Home for Christmas', 32.7800, -96.8000)
    = 'flagged',
  'a return submission with no start marker is flagged');

-- ---------------------------------------------------------------------------
-- Frozen flags: a task with submissions cannot flip first_team.
-- ---------------------------------------------------------------------------
select p1517_fails('P0001', 'cannot be modified',
  $f$select public.replace_tasks(test_game_setup('{"tasks":[
    {"title":"Any photo","category":"challenges","difficulty":"easy","points":10,
     "is_return":false,"first_team":false}
  ]}')->'tasks')$f$);
-- Unchanged flags on the same task pass (verbatim inclusion is allowed).
select public.replace_tasks(test_game_setup('{"tasks":[
  {"title":"Any photo","category":"challenges","difficulty":"easy","points":10,
   "is_return":false,"first_team":true}
]}')->'tasks');

drop function p1527_upload_status(uuid, text, numeric, numeric);

-- ---------------------------------------------------------------------------
-- Bulk replacement can edit first_team but must keep the seeded return task.
-- ---------------------------------------------------------------------------
select public.reset_game($json$
  {"teams":[{"join_code":"BLK1","color":"#111111"},{"join_code":"BLK2","color":"#222222"}],
   "categories":["challenges"],
   "tasks":[
     {"title":"Keep return","category":"challenges","difficulty":"easy","points":10,"is_return":true},
     {"title":"Keep first","category":"challenges","difficulty":"easy","points":10,"first_team":true}]}
$json$::jsonb, true);

-- A legacy-shaped payload (no flag keys at all).
select public.replace_tasks($json$[
  {"title":"Keep return","category":"challenges","difficulty":"easy","points":10},
  {"title":"Keep first","category":"challenges","difficulty":"easy","points":10}
]$json$::jsonb);
select p1517_assert(
  (select is_return and not first_team from public.tasks where title = 'Keep return'),
  'bulk replace without flags keeps is_return');
select p1517_assert(
  (select first_team and not is_return from public.tasks where title = 'Keep first'),
  'bulk replace without flags keeps first_team');

select p1517_fails('P17RT', 'role is set by the game seed',
  $f$select public.replace_tasks($json$[
    {"title":"Keep return","category":"challenges","difficulty":"easy","points":10,"is_return":false},
    {"title":"Keep first","category":"challenges","difficulty":"easy","points":10}
  ]$json$::jsonb)$f$);
select p1517_fails('P17RT', 'cannot be deleted',
  $f$select public.replace_tasks($json$[
    {"title":"Keep first","category":"challenges","difficulty":"easy","points":10}
  ]$json$::jsonb)$f$);
select public.replace_tasks($json$[
  {"title":"Keep return","category":"challenges","difficulty":"easy","points":15,"is_return":true},
  {"title":"Keep first","category":"challenges","difficulty":"easy","points":10,"first_team":false}
]$json$::jsonb);
select p1517_assert(
  (select is_return and points = 15 from public.tasks where title = 'Keep return')
    and not exists (select 1 from public.tasks where first_team),
  'bulk replace can update return points and clear first_team but not change the return role');

-- L8: the roles are mutually exclusive at the database level.
select p1517_fails('23514', 'tasks_return_not_first_mover',
  $f$update public.tasks set first_team = true where is_return$f$);
select p1517_fails('P0001', 'cannot be both the return task and a first-mover task',
  $f$select public.replace_tasks($json$[
    {"title":"Keep return","category":"challenges","difficulty":"easy","points":10,
     "is_return":true,"first_team":true}
  ]$json$::jsonb)$f$);

-- ---------------------------------------------------------------------------
-- H1: restart = WIPE over an ENDED game, behind the P-1526 export guard.
-- ---------------------------------------------------------------------------
select public.reset_game($json$
  {"teams":[{"join_code":"RST1","color":"#111111"},{"join_code":"RST2","color":"#222222"}],
   "categories":["challenges"],
   "tasks":[
     {"title":"Return","category":"challenges","difficulty":"easy","points":10,"is_return":true},
     {"title":"Photo","category":"challenges","difficulty":"easy","points":10}]}
$json$::jsonb, true);
insert into public.people (id, name, name_key, team_id)
  select 'fff00000-0000-0000-0000-000000000001', 'Restart Runner', 'restart runner', id
  from public.teams where join_code = 'RST1';
update public.game_state
  set game_start = now() - interval '30 minutes', ended_at = null,
      start_lat = 32.7800, start_lng = -96.8000, start_accuracy = 8
  where id = 1;

insert into public.submissions (id, task_id, team_id, person_id, person_name, status)
  select 'fff10000-0000-0000-0000-000000000001', t.id, tm.id,
         'fff00000-0000-0000-0000-000000000001', 'Restart Runner', 'approved'
  from public.tasks t, public.teams tm
  where t.title = 'Photo' and tm.join_code = 'RST1';
insert into public.media (submission_id, type, storage_path)
  values ('fff10000-0000-0000-0000-000000000001', 'image', 'evidence/x/photo.jpg');
insert into public.bonuses (id, name, points, rule_type, config)
  values ('fff20000-0000-0000-0000-000000000001', 'Best restart', 10, 'vote', '{}'::jsonb);
insert into public.bonus_awards (bonus_id, team_id, submission_id)
  select 'fff20000-0000-0000-0000-000000000001', id, 'fff10000-0000-0000-0000-000000000001'
  from public.teams where join_code = 'RST1';
insert into public.bonus_votes (bonus_id, submission_id, person_id, voter_name)
  values ('fff20000-0000-0000-0000-000000000001', 'fff10000-0000-0000-0000-000000000001',
          'fff00000-0000-0000-0000-000000000001', 'Restart Runner');
insert into public.vote_decisions (bonus_id, round, votes)
  values ('fff20000-0000-0000-0000-000000000001', 1, 1);
insert into public.narrator_posts (tick, body, game_start)
  select 15, 'old game chatter', game_start from public.game_state where id = 1;
insert into public.evidence_intents (id, task_id, person_id, lat, lng)
  select 'fff30000-0000-0000-0000-000000000001', id,
         'fff00000-0000-0000-0000-000000000001', 32.78, -96.8
  from public.tasks where title = 'Return';

update public.game_state set ended_at = now(), results_finalised_at = now() where id = 1;

-- Ended + unexported: the guard refuses a plain restart (P17IX).
select p1517_fails('P17IX', 'not exported',
  $f$select public.host_game_restart(false, 32.78, -96.8, 8, 45, 75, 25)$f$);
select p1517_assert(
  (select count(*) from public.submissions) = 1,
  'a refused restart wipes nothing');

-- Explicit bypass: one transaction wipes every per-game record and starts
-- the new game with the supplied settings/marker.
select public.host_game_restart(true, 32.7800, -96.8000, 8, 45, 75, 25);
select p1517_assert(
  (select count(*) from public.submissions) = 0
  and (select count(*) from public.media) = 0
  and (select count(*) from public.bonus_votes) = 0
  and (select count(*) from public.bonus_awards) = 0
  and (select count(*) from public.vote_decisions) = 0
  and (select count(*) from public.narrator_posts) = 0
  and (select count(*) from public.evidence_intents) = 0,
  'a forced restart wipes submissions/media/votes/awards/decisions/narrator/intents');
select p1517_assert(
  (select game_start is not null and ended_at is null
     and start_lat = 32.78 and start_lng = -96.8 and start_accuracy = 8
     and soft_limit_minutes = 45 and hard_limit_minutes = 75 and max_penalty = 25
     and results_exported_at is null
   from public.game_state where id = 1),
  'a forced restart starts the new game with the supplied settings and marker');
-- Setup data is untouched (the same team/task rows are still there).
select p1517_assert(
  (select count(*) from public.teams) = 2
  and (select count(*) from public.tasks) = 2
  and (select is_return from public.tasks where title = 'Return'),
  'a restart never touches setup data');

-- A restart of a running game is refused (nothing to restart).
select p1517_fails('P17XR', 'nothing to restart',
  $f$select public.host_game_restart(true, 32.78, -96.8, 8, null, null, null)$f$);

-- Guarded restart succeeds after export + acknowledgement (fingerprint
-- matches), with the same wipe.
update public.game_state set ended_at = now(), results_finalised_at = now() where id = 1;
select public.acknowledge_game_results_export((public.export_game_results() ->> 'fingerprint'));
select public.host_game_restart(false, 32.7801, -96.8001, 9, null, null, null);
select p1517_assert(
  (select ended_at is null and start_lat = 32.7801 and start_accuracy = 9
     and soft_limit_minutes = 45 and max_penalty = 25
   from public.game_state where id = 1),
  'an exported game restarts without force and keeps the current settings');

select public.reset_game(test_game_setup(), true);

-- ---------------------------------------------------------------------------
-- First-team retirement (P-1528): the per-task toggle is the only
-- first-mover mechanism; rule_type 'first_team' is rejected by the CHECK.
-- ---------------------------------------------------------------------------
select p1517_fails('23514', 'bonuses_rule_type_check',
  $f$insert into public.bonuses (name, points, rule_type) values ('First in', 5, 'first_team')$f$);
select p1517_fails('23514', '',
  $f$insert into public.bonuses (name, points, rule_type) values ('Bogus', 5, 'descriptive')$f$);
select p1517_assert(
  (select count(*) from public.bonuses where rule_type in ('sweep_category', 'manual', 'vote')) = 0
  and (select count(*) from public.bonuses where rule_type = 'first_team') = 0,
  'no first_team rows exist and the remaining rule types are accepted pieces');
insert into public.bonuses (name, points, rule_type) values ('Manual ok', 5, 'manual');
select p1517_assert(
  (select count(*) from public.bonuses where name = 'Manual ok' and rule_type = 'manual') = 1,
  'the remaining rule types still insert');
