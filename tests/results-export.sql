-- P-1526 results-export suite (run by tests/run-sql.sh after the identity suite).

\set ON_ERROR_STOP on

delete from public.rate_limit;
select public.reset_game('{}'::jsonb, true);

select public.export_game_results() as doc \gset
select p1517_assert((select count(*) from jsonb_object_keys(:'doc'::jsonb)) = 12,
  'empty game: the document has exactly the 12 sections');
select p1517_assert(:'doc'::jsonb ?& array['schema_version', 'exported_at', 'game', 'teams', 'people',
  'categories', 'tasks', 'bonuses', 'submissions', 'bonus_awards', 'bonus_votes', 'vote_decisions'],
  'empty game: every section is present');
select p1517_assert(:'doc'::jsonb ->> 'schema_version' = '1', 'empty game: schema_version is 1');
select p1517_assert((select count(*) from jsonb_each(:'doc'::jsonb) e where jsonb_typeof(e.value) = 'array') = 9
  and not exists (select 1 from jsonb_each(:'doc'::jsonb) e
    where case when jsonb_typeof(e.value) = 'array' then jsonb_array_length(e.value) end > 0),
  'empty game: all nine lists are present and empty');
select p1517_assert((:'doc'::jsonb -> 'game' ->> 'game_start') is null
  and (:'doc'::jsonb -> 'game' ->> 'ended_at') is null
  and (:'doc'::jsonb -> 'game' ->> 'soft_limit_minutes') = '60'
  and (:'doc'::jsonb -> 'game' ->> 'hard_limit_minutes') = '90',
  'empty game: clock is null with default limits');
select p1517_assert((:'doc'::jsonb ->> 'exported_at')::timestamptz = (select results_exported_at from public.game_state where id = 1),
  'empty game: exported_at is the stamp');

-- Played game fixture.
select public.reset_game('{
  "teams": [{"join_code": "RED1", "color": "#c0392b", "name": "Reds"},
            {"join_code": "BLU1", "color": "#2471a3", "name": "Blues"}],
  "categories": ["fetch", "sightings"],
  "tasks": [{"title": "Snowball", "category": "fetch", "difficulty": "easy", "points": 10},
            {"title": "Mistletoe", "category": "fetch", "difficulty": "medium", "points": 25},
            {"title": "Reindeer", "category": "sightings", "difficulty": "hard", "points": 50}],
  "bonuses": [{"name": "Fetch sweep", "points": 0, "ruleType": "sweep_category", "config": {"category": "fetch"}},
              {"name": "First in", "points": 5, "ruleType": "first_team", "config": {"n": 1}},
              {"name": "Best sighting", "points": 20, "ruleType": "vote",
               "config": {"taskTitle": "Reindeer", "tiebreak": "latest"}},
              {"name": "Good catch", "points": 15, "ruleType": "manual", "config": {}}]
}'::jsonb, false);

select public.join_person('Ada', 'ada');
select public.join_person('Bea', 'bea');
select public.join_person('Cy', 'cy');
select public.join_person('Dee', 'dee');
select public.join_person('Eli', 'eli');
update public.people set team_id = (select id from public.teams where join_code = 'RED1')
  where name_key in ('ada', 'bea');
update public.people set team_id = (select id from public.teams where join_code = 'BLU1')
  where name_key in ('cy', 'dee');
update public.teams set captain_person_id = (select id from public.people where name_key = 'ada')
  where join_code = 'RED1';
update public.teams set captain_person_id = (select id from public.people where name_key = 'cy')
  where join_code = 'BLU1';

update public.game_state set game_start = now() - interval '1 minute' where id = 1;

-- Submissions (created_at is forced to now() on insert; offsets applied below).
insert into public.submissions (id, task_id, team_id, person_id, person_name, status, lat, lng)
select v.id::uuid, t.id, p.team_id, p.id, p.name, v.status, v.lat, v.lng
from (values
  ('50000000-0000-0000-0000-000000000001', 'Snowball',  'ada', 'approved', 44.10::numeric, -88.10::numeric),
  ('50000000-0000-0000-0000-000000000002', 'Snowball',  'bea', 'approved', null::numeric, null::numeric),
  ('50000000-0000-0000-0000-000000000003', 'Snowball',  'cy',  'approved', 44.20::numeric, -88.20::numeric),
  ('50000000-0000-0000-0000-000000000004', 'Mistletoe', 'ada', 'approved', null::numeric, null::numeric),
  ('50000000-0000-0000-0000-000000000005', 'Mistletoe', 'dee', 'approved', null::numeric, null::numeric),
  ('50000000-0000-0000-0000-000000000006', 'Reindeer',  'cy',  'approved', null::numeric, null::numeric),
  ('50000000-0000-0000-0000-000000000007', 'Reindeer',  'bea', 'approved', null::numeric, null::numeric),
  ('50000000-0000-0000-0000-000000000008', 'Reindeer',  'dee', 'approved', null::numeric, null::numeric),
  ('50000000-0000-0000-0000-000000000009', 'Mistletoe', 'ada', 'flagged',  null::numeric, null::numeric)
) as v(id, task, who, status, lat, lng)
join public.tasks t on t.title = v.task
join public.people p on p.name_key = v.who;

insert into public.media (submission_id, type, storage_path) values
  ('50000000-0000-0000-0000-000000000001', 'image', 'evidence/50000000-0000-0000-0000-000000000001/snowball.jpg'),
  ('50000000-0000-0000-0000-000000000006', 'video', 'evidence/50000000-0000-0000-0000-000000000006/reindeer.webm');

update public.game_state set game_start = now() - interval '171 minutes' where id = 1;
update public.submissions s
  set created_at = g.game_start + make_interval(mins => v.mins)
from public.game_state g, (values
  ('50000000-0000-0000-0000-000000000001', 20),
  ('50000000-0000-0000-0000-000000000002', 40),
  ('50000000-0000-0000-0000-000000000003', 75),
  ('50000000-0000-0000-0000-000000000004', 65),
  ('50000000-0000-0000-0000-000000000005', 30),
  ('50000000-0000-0000-0000-000000000006', 95),
  ('50000000-0000-0000-0000-000000000007', 50),
  ('50000000-0000-0000-0000-000000000008', 55),
  ('50000000-0000-0000-0000-000000000009', 10)) as v(id, mins)
where g.id = 1 and s.id = v.id::uuid;

select public.record_awards(jsonb_build_array(jsonb_build_object(
  'bonusId', (select id from public.bonuses where name = 'First in'),
  'teamId', (select id from public.teams where join_code = 'RED1'),
  'submissionId', '50000000-0000-0000-0000-000000000001')), true);
select public.record_awards(jsonb_build_array(
  jsonb_build_object('bonusId', (select id from public.bonuses where name = 'Good catch'),
    'teamId', (select id from public.teams where join_code = 'RED1'),
    'submissionId', '50000000-0000-0000-0000-000000000004'),
  jsonb_build_object('bonusId', (select id from public.bonuses where name = 'Good catch'),
    'teamId', (select id from public.teams where join_code = 'BLU1'),
    'submissionId', '50000000-0000-0000-0000-000000000003')), false);

select public.cast_bonus_vote((select id from public.bonuses where name = 'Best sighting'),
  '50000000-0000-0000-0000-000000000007', (select id from public.people where name_key = 'cy'));
select public.cast_bonus_vote((select id from public.bonuses where name = 'Best sighting'),
  '50000000-0000-0000-0000-000000000007', (select id from public.people where name_key = 'dee'));
select public.cast_bonus_vote((select id from public.bonuses where name = 'Best sighting'),
  '50000000-0000-0000-0000-000000000008', (select id from public.people where name_key = 'ada'));
select public.close_vote((select id from public.bonuses where name = 'Best sighting'), 1);
select public.reopen_vote((select id from public.bonuses where name = 'Best sighting'), 1);
select public.cast_bonus_vote((select id from public.bonuses where name = 'Best sighting'),
  '50000000-0000-0000-0000-000000000008', (select id from public.people where name_key = 'bea'));
select public.close_vote((select id from public.bonuses where name = 'Best sighting'), 2);

update public.submissions set status = 'flagged' where id = '50000000-0000-0000-0000-000000000003';
update public.game_state set ended_at = game_start + interval '100 minutes' where id = 1;

-- Ended and unexported: both reset paths refuse.
select p1517_fails('P17IX', 'export first, or call reset with force',
  $f$select public.reset_game('{}'::jsonb)$f$);
select p1517_fails('P17IX', 'export first, or reset with force',
  $f$select public.host_clock_reset(false, false)$f$);
select p1517_assert((select count(*) from public.submissions) = 9
  and (select count(*) from public.bonus_awards) = 5,
  'refused resets leave the fixture intact');

select public.export_game_results() as doc \gset

select p1517_assert((select count(*) from jsonb_object_keys(:'doc'::jsonb)) = 12
  and :'doc'::jsonb ?& array['schema_version', 'exported_at', 'game', 'teams', 'people',
    'categories', 'tasks', 'bonuses', 'submissions', 'bonus_awards', 'bonus_votes', 'vote_decisions'],
  'played game: every section is present and no others');
select p1517_assert((:'doc'::jsonb ->> 'exported_at')::timestamptz = (select results_exported_at from public.game_state where id = 1),
  'played game: exported_at is the stamp');
select p1517_assert((select results_exported_at > ended_at from public.game_state where id = 1),
  'the stamp lands after the game ended');
select p1517_assert((:'doc'::jsonb -> 'game' ->> 'game_start')::timestamptz = (select game_start from public.game_state where id = 1)
  and (:'doc'::jsonb -> 'game' ->> 'ended_at')::timestamptz = (select ended_at from public.game_state where id = 1)
  and (:'doc'::jsonb -> 'game' ->> 'hard_limit_minutes') = '90',
  'played game: clock and limits are exported verbatim');
select p1517_assert(jsonb_array_length(:'doc'::jsonb -> 'teams') = 2
  and (select count(*) from jsonb_array_elements(:'doc'::jsonb -> 'teams') t where t ? 'members' and t ? 'join_code') = 2,
  'played game: every team carries its row and a members list');
select p1517_assert((select jsonb_agg(m ->> 'name' order by m ->> 'name')
  from jsonb_array_elements(:'doc'::jsonb -> 'teams') t, jsonb_array_elements(t -> 'members') m
  where t ->> 'name' = 'Reds') = '["Ada", "Bea"]'::jsonb,
  'team members are the seated people, by id and name');
select p1517_assert(jsonb_array_length(:'doc'::jsonb -> 'people') = 5
  and (select count(*) from jsonb_array_elements(:'doc'::jsonb -> 'people') p where p ->> 'team_id' is null) = 1,
  'people lists the whole pool, unassigned players included');
select p1517_assert(jsonb_array_length(:'doc'::jsonb -> 'categories') = 2
  and jsonb_array_length(:'doc'::jsonb -> 'tasks') = 3
  and jsonb_array_length(:'doc'::jsonb -> 'bonuses') = 4,
  'categories, tasks, and bonuses are complete');
select p1517_assert((select count(*) from jsonb_array_elements(:'doc'::jsonb -> 'tasks') t
  where t ? 'points' and t ? 'category' and t ? 'title') = 3,
  'tasks carry the scoring columns');
select p1517_assert(jsonb_array_length(:'doc'::jsonb -> 'submissions') = 9
  and (select count(*) from jsonb_array_elements(:'doc'::jsonb -> 'submissions') s
    where s ? 'person_id' and s ? 'person_name' and s ? 'status' and s ? 'created_at'
      and s ? 'task_title' and s ? 'team_name' and s ? 'lat' and s ? 'lng') = 9,
  'every submission carries identity snapshots, status, time, and coordinates');
select p1517_assert((select s ->> 'task_title' || '/' || (s ->> 'team_name') from jsonb_array_elements(:'doc'::jsonb -> 'submissions') s
  where s ->> 'id' = '50000000-0000-0000-0000-000000000007') = 'Reindeer/Reds',
  'submission names resolve to the task and team');
select p1517_assert((select m ->> 'storage_path' from jsonb_array_elements(:'doc'::jsonb -> 'submissions') s,
    jsonb_array_elements(s -> 'media') m where s ->> 'id' = '50000000-0000-0000-0000-000000000006') = 'evidence/50000000-0000-0000-0000-000000000006/reindeer.webm'
  and (select m ->> 'type' from jsonb_array_elements(:'doc'::jsonb -> 'submissions') s,
    jsonb_array_elements(s -> 'media') m where s ->> 'id' = '50000000-0000-0000-0000-000000000006') = 'video'
  and (select count(*) from jsonb_array_elements(:'doc'::jsonb -> 'submissions') s
    where jsonb_array_length(s -> 'media') = 0) = 7,
  'media is referenced by storage path and type only');
select p1517_assert((select count(*) from jsonb_array_elements(:'doc'::jsonb -> 'submissions') s
  where s ->> 'status' = 'flagged') = 2,
  'flagged submissions stay in the archive');
select p1517_assert(jsonb_array_length(:'doc'::jsonb -> 'bonus_awards') = 5
  and (select count(*) from jsonb_array_elements(:'doc'::jsonb -> 'bonus_awards') a
    where a ->> 'superseded_at' is not null) = 1
  and (select count(*) from jsonb_array_elements(:'doc'::jsonb -> 'bonus_awards') a
    where a ->> 'bonus_name' is not null and a ->> 'team_name' is not null) = 5,
  'bonus awards keep their supersession history with names');
select p1517_assert(jsonb_array_length(:'doc'::jsonb -> 'bonus_votes') = 4
  and (select count(*) from jsonb_array_elements(:'doc'::jsonb -> 'bonus_votes') v
    where v ->> 'person_id' is not null and v ->> 'voter_name' is not null) = 4,
  'every ballot is attributed by person id with its name snapshot');
select p1517_assert(jsonb_array_length(:'doc'::jsonb -> 'vote_decisions') = 2
  and (select sum((d ->> 'votes')::int) from jsonb_array_elements(:'doc'::jsonb -> 'vote_decisions') d) = 4,
  'each vote round is recorded with its tally');

-- An export stamped before a later end does not satisfy the guard.
begin;
update public.game_state set ended_at = clock_timestamp() where id = 1;
select p1517_fails('P17IX', 'export first, or call reset with force',
  $f$select public.reset_game('{}'::jsonb)$f$);
rollback;

-- Exported game: both reset paths proceed without force (rolled back).
begin;
select public.reset_game('{}'::jsonb);
select p1517_assert((select count(*) from public.submissions) = 0
  and (select results_exported_at from public.game_state where id = 1) is null,
  'an exported game resets without force');
rollback;
begin;
select public.host_clock_reset(false, false);
select p1517_assert((select game_start is null and ended_at is null from public.game_state where id = 1)
  and (select count(*) from public.submissions) = 9,
  'an exported game clock-resets without force and keeps its results');
rollback;

select p1517_assert((select count(*) from public.submissions) = 9
  and (select game_start is not null and ended_at is not null from public.game_state where id = 1),
  'rollbacks keep the played fixture for the scoring check');

select p1517_assert(not has_function_privilege('anon', 'public.export_game_results()', 'execute')
  and not has_function_privilege('authenticated', 'public.export_game_results()', 'execute')
  and has_function_privilege('service_role', 'public.export_game_results()', 'execute'),
  'only service_role can export');
select p1517_assert((select prosecdef from pg_proc where proname = 'export_game_results'),
  'export_game_results is security definer');

select 'results-export.sql: ALL ASSERTIONS PASSED' as result;
