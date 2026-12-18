-- P-1526 results-export suite (run by tests/run-sql.sh after the identity suite).

\set ON_ERROR_STOP on

delete from public.rate_limit;
select public.reset_game(test_game_setup(), true);

-- Empty game.
select public.export_game_results() as doc \gset
select p1517_assert((select count(*) from jsonb_object_keys(:'doc'::jsonb)) = 21,
  'empty game: the document has exactly the 21 sections');
select p1517_assert(:'doc'::jsonb ?& array['schema_version', 'exported_at', 'fingerprint', 'game', 'teams', 'people',
  'categories', 'tasks', 'bonuses', 'submissions', 'bonus_awards', 'bonus_votes', 'vote_decisions',
  'narrator_posts', 'draft_state', 'draft_order', 'draft_log', 'draft_pool', 'captain_offers',
  'trivia_questions', 'trivia_attempts'], 'empty game: every section is present');
select p1517_assert(:'doc'::jsonb ->> 'schema_version' = '1', 'empty game: schema_version is 1');
select p1517_assert((:'doc'::jsonb ->> 'fingerprint') ~ '^[0-9a-f]{32}$', 'empty game: fingerprint is an md5');
select p1517_assert((select count(*) from jsonb_each(:'doc'::jsonb) e where jsonb_typeof(e.value) = 'array') = 17
  and not exists (select 1 from jsonb_each(:'doc'::jsonb) e
    where e.key not in ('teams', 'categories', 'tasks')
      and case when jsonb_typeof(e.value) = 'array' then jsonb_array_length(e.value) end > 0)
  and jsonb_array_length(:'doc'::jsonb -> 'teams') = 2
  and jsonb_array_length(:'doc'::jsonb -> 'categories') = 1
  and jsonb_array_length(:'doc'::jsonb -> 'tasks') = 1
  and (:'doc'::jsonb -> 'tasks' -> 0 -> 'is_return') = 'true'::jsonb,
  'unplayed game: lists are empty except for the seeded teams, return task, and its category');
select p1517_assert((:'doc'::jsonb -> 'game' ->> 'game_start') is null
  and (:'doc'::jsonb -> 'game' ->> 'ended_at') is null
  and (:'doc'::jsonb -> 'game' ->> 'soft_limit_minutes') = '60'
  and (:'doc'::jsonb -> 'game' ->> 'hard_limit_minutes') = '90',
  'empty game: clock is null with default limits');
select p1517_assert((:'doc'::jsonb ->> 'exported_at')::timestamptz <= clock_timestamp(),
  'empty game: exported_at is the export time');
select p1517_assert((select results_exported_at is null and results_fingerprint is null from public.game_state where id = 1),
  'export does not stamp the game');
select p1517_fails('P17XC', 'export again',
  $f$select public.acknowledge_game_results_export(repeat('0', 32))$f$);
select p1517_assert((select results_exported_at is null and results_fingerprint is null from public.game_state where id = 1),
  'a refused acknowledgement stamps nothing');
select (:'doc'::jsonb ->> 'fingerprint') as fp \gset
select public.acknowledge_game_results_export(:'fp');
select p1517_assert((select results_exported_at is not null and results_fingerprint = :'fp' from public.game_state where id = 1),
  'an acknowledged export stamps the game with its fingerprint');

-- Played game: teams, people, categories, tasks, bonuses.
select public.reset_game(test_game_setup('{
  "teams": [{"join_code": "RED1", "color": "#c0392b", "name": "Reds"},
            {"join_code": "BLU1", "color": "#2471a3", "name": "Blues"}],
  "categories": ["fetch", "sightings"],
  "tasks": [{"title": "Snowball", "category": "fetch", "difficulty": "easy", "points": 10,
             "description": "Find the snowball", "lat": 44.5, "lng": -88.5},
            {"title": "Mistletoe", "category": "fetch", "difficulty": "medium", "points": 25},
            {"title": "Reindeer", "category": "sightings", "difficulty": "hard", "points": 50, "votable": true}],
  "bonuses": [{"name": "Fetch sweep", "points": 0, "ruleType": "sweep_category", "config": {"category": "fetch"}},
              {"name": "Best sighting", "points": 20, "ruleType": "vote",
               "config": {"taskTitle": "Reindeer", "tiebreak": "latest"}},
              {"name": "Good catch", "points": 15, "ruleType": "manual", "config": {}}]
}'), false);

-- Trivia seeds, before seating (reset_trivia clears seats).
select public.reset_trivia('{"questions": [
  {"ordinal": 1, "prompt": "Which reindeer leads the sleigh?", "options": ["Comet", "Dasher", "Vixen", "Prancer"], "answer": "Dasher"},
  {"ordinal": 2, "prompt": "Q2", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Bravo"},
  {"ordinal": 3, "prompt": "Q3", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Charlie"},
  {"ordinal": 4, "prompt": "Q4", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Delta"},
  {"ordinal": 5, "prompt": "Q5", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Alpha"},
  {"ordinal": 6, "prompt": "Q6", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Bravo"},
  {"ordinal": 7, "prompt": "Q7", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Charlie"},
  {"ordinal": 8, "prompt": "Q8", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Delta"},
  {"ordinal": 9, "prompt": "Q9", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Alpha"},
  {"ordinal": 10, "prompt": "Q10", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Bravo"},
  {"ordinal": 11, "prompt": "Q11", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Charlie"},
  {"ordinal": 12, "prompt": "Q12", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Delta"}]}'::jsonb);

select public.join_person('Ada', 'ada');
select public.join_person('Bea', 'bea');
select public.join_person('Cy', 'cy');
select public.join_person('Dee', 'dee');
select public.join_person('Eli', 'eli');
update public.people set team_id = (select id from public.teams where join_code = 'RED1')
  where name_key in ('ada', 'bea');
update public.people set team_id = (select id from public.teams where join_code = 'BLU1')
  where name_key in ('cy', 'dee');
update public.people set small_team = true where name_key = 'eli';
update public.teams set captain_person_id = (select id from public.people where name_key = 'ada')
  where join_code = 'RED1';
update public.teams set captain_person_id = (select id from public.people where name_key = 'cy')
  where join_code = 'BLU1';

update public.game_state set game_start = now() - interval '1 minute' where id = 1;

-- Submissions (offsets applied below).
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

-- Narrator, trivia, and draft rows (one claim placeholder must stay out).
insert into public.narrator_posts (tick, body, game_start) values
  (15, 'Snowball race is on', (select game_start from public.game_state where id = 1)),
  (30, '', (select game_start from public.game_state where id = 1));
insert into public.trivia_attempts (cycle, person_id, answers, score, elapsed_ms, rank, submitted_at) values
  (1, (select id from public.people where name_key = 'ada'),
   '{"q1": "Dasher"}'::jsonb, 1, 4200, 1, now());
insert into public.draft_state (cycle, phase, team_count) values (1, 'complete', 2)
  on conflict (cycle) do update set phase = excluded.phase, team_count = excluded.team_count;
insert into public.draft_order (cycle, team_id, ordinal) values
  (1, (select id from public.teams where join_code = 'RED1'), 1),
  (1, (select id from public.teams where join_code = 'BLU1'), 2);
insert into public.draft_pool (cycle, person_id, small_team) values
  (1, (select id from public.people where name_key = 'dee'), false),
  (1, (select id from public.people where name_key = 'eli'), true);
insert into public.draft_log (cycle, seq, team_id, person_id, action, actor) values
  (1, 1, (select id from public.teams where join_code = 'BLU1'), (select id from public.people where name_key = 'dee'), 'pick', 'host');
insert into public.captain_offers (cycle, person_id, rank, status, team_id) values
  (1, (select id from public.people where name_key = 'ada'), 1, 'accepted',
   (select id from public.teams where join_code = 'RED1'));

set role service_role;
select public.refresh_game_notifications();
reset role;
select p1517_assert(
  (select ended_at = game_start + interval '90 minutes' from public.game_state where id = 1),
  'the archive and scoring fixture ends automatically at the hard limit');

-- Ended and unacknowledged: both reset paths refuse.
select p1517_fails('P17IX', 'export first, or call reset with force',
  $f$select public.reset_game('{}'::jsonb)$f$);
select p1517_fails('P17IX', 'export first, or reset with force',
  $f$select public.host_clock_reset(false, false)$f$);
select p1517_assert((select count(*) from public.submissions) = 9
  and (select count(*) from public.bonus_awards) = 4,
  'refused resets leave the fixture intact');

-- Document.
select public.export_game_results() as doc \gset

select p1517_assert((select count(*) from jsonb_object_keys(:'doc'::jsonb)) = 21
  and :'doc'::jsonb ?& array['schema_version', 'exported_at', 'fingerprint', 'game', 'teams', 'people',
    'categories', 'tasks', 'bonuses', 'submissions', 'bonus_awards', 'bonus_votes', 'vote_decisions',
    'narrator_posts', 'draft_state', 'draft_order', 'draft_log', 'draft_pool', 'captain_offers',
    'trivia_questions', 'trivia_attempts'],
  'played game: every section is present and no others');
select p1517_assert((select results_exported_at is null from public.game_state where id = 1),
  'played game: the export does not stamp');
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
select p1517_assert((select jsonb_agg(t ->> 'color' order by t ->> 'color')
  from jsonb_array_elements(:'doc'::jsonb -> 'teams') t) = '["#2471a3", "#c0392b"]'::jsonb,
  'teams.color is exported verbatim');
select p1517_assert(jsonb_array_length(:'doc'::jsonb -> 'people') = 5
  and (select count(*) from jsonb_array_elements(:'doc'::jsonb -> 'people') p where p ->> 'team_id' is null) = 1,
  'people lists the whole pool, unassigned players included');
select p1517_assert((select jsonb_agg((p ->> 'small_team')::boolean order by p ->> 'name')
  from jsonb_array_elements(:'doc'::jsonb -> 'people') p) = '[false, false, false, false, true]'::jsonb,
  'people.small_team is exported per person');
select p1517_assert((select jsonb_agg(c ->> 'name' || ':' || (c ->> 'display_order') order by (c ->> 'display_order')::int)
  from jsonb_array_elements(:'doc'::jsonb -> 'categories') c) = '["fetch:1", "sightings:2", "challenges:3"]'::jsonb,
  'categories.display_order is exported');
select p1517_assert((select t ->> 'description' || '|' || (t ->> 'lat') || '|' || (t ->> 'lng')
  from jsonb_array_elements(:'doc'::jsonb -> 'tasks') t where t ->> 'title' = 'Snowball') = 'Find the snowball|44.5|-88.5',
  'tasks.description, lat, and lng are exported');
select p1517_assert((select (t ->> 'description') = '' and t -> 'lat' = 'null'::jsonb and t -> 'lng' = 'null'::jsonb
  from jsonb_array_elements(:'doc'::jsonb -> 'tasks') t where t ->> 'title' = 'Mistletoe'),
  'a task without coordinates exports null lat and lng');
select p1517_assert((select b -> 'config' from jsonb_array_elements(:'doc'::jsonb -> 'bonuses') b where b ->> 'name' = 'Fetch sweep')
    = '{"category": "fetch"}'::jsonb
  and (select b -> 'config' ->> 'task_id' from jsonb_array_elements(:'doc'::jsonb -> 'bonuses') b where b ->> 'name' = 'Best sighting')
    = (select id::text from public.tasks where title = 'Reindeer')
  and (select b -> 'config' ->> 'tiebreak' from jsonb_array_elements(:'doc'::jsonb -> 'bonuses') b where b ->> 'name' = 'Best sighting') = 'latest'
  and (select b -> 'config' from jsonb_array_elements(:'doc'::jsonb -> 'bonuses') b where b ->> 'name' = 'Good catch') = '{}'::jsonb,
  'bonuses.config is exported verbatim, with the vote task resolved');
select p1517_assert(jsonb_array_length(:'doc'::jsonb -> 'tasks') = 4
  and jsonb_array_length(:'doc'::jsonb -> 'bonuses') = 3
  and jsonb_array_length(:'doc'::jsonb -> 'categories') = 3
  and (select count(*) from jsonb_array_elements(:'doc'::jsonb -> 'tasks') t
    where t @> '{"title":"Return to start","is_return":true}'::jsonb) = 1,
  'categories, tasks, and bonuses are complete');
select p1517_assert(jsonb_array_length(:'doc'::jsonb -> 'submissions') = 9
  and (select count(*) from jsonb_array_elements(:'doc'::jsonb -> 'submissions') s
    where s ? 'person_id' and s ? 'person_name' and s ? 'status' and s ? 'created_at'
      and s ? 'task_title' and s ? 'team_name' and s ? 'lat' and s ? 'lng') = 9,
  'every submission carries identity snapshots, status, time, and coordinates');
select p1517_assert(not exists (select 1 from jsonb_array_elements(:'doc'::jsonb -> 'submissions') s where not s ? 'revision'),
  'submissions carry their stored row revision');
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
select p1517_assert((select count(*) from jsonb_array_elements(:'doc'::jsonb -> 'submissions') s,
    jsonb_array_elements(s -> 'media') m
  where (m ->> 'created_at')::timestamptz = (select mm.created_at from public.media mm where mm.id = (m ->> 'id')::uuid)) = 2,
  'media.created_at is exported verbatim');
select p1517_assert(jsonb_array_length(:'doc'::jsonb -> 'bonus_awards') = 4
  and (select count(*) from jsonb_array_elements(:'doc'::jsonb -> 'bonus_awards') a
    where a ->> 'superseded_at' is not null) = 1
  and (select count(*) from jsonb_array_elements(:'doc'::jsonb -> 'bonus_awards') a
    where a ->> 'bonus_name' is not null and a ->> 'team_name' is not null) = 4,
  'bonus awards keep their supersession history with names');
select p1517_assert(jsonb_array_length(:'doc'::jsonb -> 'bonus_votes') = 4
  and (select count(*) from jsonb_array_elements(:'doc'::jsonb -> 'bonus_votes') v
    where v ->> 'person_id' is not null and v ->> 'voter_name' is not null) = 4
  and (select count(*) from jsonb_array_elements(:'doc'::jsonb -> 'bonus_votes') v
    where (v ->> 'created_at')::timestamptz = (select bv.created_at from public.bonus_votes bv where bv.id = (v ->> 'id')::uuid)) = 4,
  'every ballot is attributed by person id, with its name snapshot and time');
select p1517_assert(jsonb_array_length(:'doc'::jsonb -> 'vote_decisions') = 2
  and (select sum((d ->> 'votes')::int) from jsonb_array_elements(:'doc'::jsonb -> 'vote_decisions') d) = 4,
  'each vote round is recorded with its tally');
select p1517_assert(
  (select d ->> 'award_id' from jsonb_array_elements(:'doc'::jsonb -> 'vote_decisions') d where (d ->> 'round')::int = 1)
    = (select id::text from public.bonus_awards where is_vote and superseded_at is not null)
  and (select d ->> 'award_id' from jsonb_array_elements(:'doc'::jsonb -> 'vote_decisions') d where (d ->> 'round')::int = 2)
    = (select id::text from public.bonus_awards where is_vote and superseded_at is null),
  'vote_decisions.award_id points at the round winner award');
select p1517_assert(jsonb_array_length(:'doc'::jsonb -> 'narrator_posts') = 1
  and (:'doc'::jsonb -> 'narrator_posts' -> 0 ->> 'body') = 'Snowball race is on',
  'narrator posts are archived, claim placeholders are not');
select p1517_assert(jsonb_array_length(:'doc'::jsonb -> 'trivia_questions') = 12
  and (select array_agg(k order by k) from jsonb_object_keys(:'doc'::jsonb -> 'trivia_questions' -> 0) k)
    = array['active', 'created_at', 'cycle', 'id', 'options', 'ordinal', 'prompt'],
  'trivia questions are archived with prompts and options only');
select p1517_assert(position('correct_option' in :'doc') = 0 and not (:'doc'::jsonb ? 'trivia_answer_key'),
  'the trivia answer key never reaches the archive');
select p1517_assert(jsonb_array_length(:'doc'::jsonb -> 'trivia_attempts') = 1
  and (:'doc'::jsonb -> 'trivia_attempts' -> 0 ->> 'score')::int = 1,
  'trivia attempts carry their scores');
select p1517_assert(jsonb_array_length(:'doc'::jsonb -> 'draft_state') = 1
  and jsonb_array_length(:'doc'::jsonb -> 'draft_order') = 2
  and jsonb_array_length(:'doc'::jsonb -> 'draft_pool') = 2
  and jsonb_array_length(:'doc'::jsonb -> 'draft_log') = 1
  and jsonb_array_length(:'doc'::jsonb -> 'captain_offers') = 1,
  'draft and captain tables are archived');

-- Acknowledgement.
select (:'doc'::jsonb ->> 'fingerprint') as fp \gset
select p1517_fails('P17XC', 'export again',
  $f$select public.acknowledge_game_results_export(repeat('0', 32))$f$);
select p1517_assert((select results_exported_at is null from public.game_state where id = 1),
  'a refused acknowledgement leaves the game unstamped');
select public.acknowledge_game_results_export(:'fp');
select p1517_assert((select results_fingerprint = :'fp' and results_exported_at is not null from public.game_state where id = 1),
  'the acknowledged fingerprint is stored with the stamp');

-- Acknowledged: both reset paths proceed unforced (rolled back).
begin;
select public.reset_game(test_game_setup());
select p1517_assert((select count(*) from public.submissions) = 0
  and (select results_exported_at from public.game_state where id = 1) is null,
  'an acknowledged export resets without force');
rollback;
begin;
select public.host_clock_reset(false, false);
select p1517_assert((select game_start is null and ended_at is null from public.game_state where id = 1)
  and (select count(*) from public.submissions) = 9,
  'an acknowledged export clock-resets without force and keeps its results');
rollback;

-- Each change after the acknowledgement refuses an unforced reset.
do $$
declare
  stmt text;
  mutations text[] := array[
    $m$update public.submissions set status = 'approved' where id = '50000000-0000-0000-0000-000000000009'$m$,
    $m$update public.bonuses set points = points + 1 where name = 'Good catch'$m$,
    $m$insert into public.tasks (title, category, difficulty, points) values ('Late task', 'fetch', 'easy', 5)$m$,
    $m$update public.teams set name = 'Reds renamed' where join_code = 'RED1'$m$,
    $m$update public.people set small_team = true where name_key = 'dee'$m$,
    $m$insert into public.people (name, name_key) values ('Late Guest', 'late guest')$m$,
    $m$update public.categories set display_order = 3 where name = 'sightings'$m$,
    $m$update public.bonus_votes set voter_name = 'Renamed' where person_id = (select id from public.people where name_key = 'cy')$m$,
    $m$update public.bonus_awards set awarded_at = awarded_at + interval '1 second' where is_vote and superseded_at is null$m$,
    $m$update public.media set storage_path = storage_path || '?' where type = 'image'$m$,
    $m$insert into public.narrator_posts (tick, body, game_start) values (60, 'Late wrap-up', (select game_start from public.game_state where id = 1))$m$,
    $m$update public.narrator_posts set body = body || '!' where tick = 15$m$,
    $m$update public.captain_offers set status = 'passed' where status = 'accepted'$m$,
    $m$update public.trivia_attempts set rank = 2 where rank = 1$m$,
    $m$insert into public.draft_log (cycle, seq, team_id, person_id, action, actor) values (1, 2, (select id from public.teams where join_code = 'RED1'), (select id from public.people where name_key = 'dee'), 'pick', 'host')$m$,
    $m$update public.draft_state set team_count = 3 where cycle = 1$m$,
    $m$update public.game_state set ended_at = ended_at + interval '1 second' where id = 1$m$
  ];
begin
  foreach stmt in array mutations loop
    begin
      execute stmt;
      perform public.reset_game(test_game_setup(), false);
      raise exception 'ASSERT FAILED: reset allowed after: %', stmt;
    exception when sqlstate 'P17IX' then
      if sqlerrm not like '%export again%' then
        raise exception 'ASSERT FAILED: wrong guard after: %: %', stmt, sqlerrm;
      end if;
    end;
  end loop;
end $$;

-- Identical-content rewrites keep the acknowledgement valid.
do $$
declare
  stmt text;
begin
  foreach stmt in array array[
    $m$update public.teams set name = name$m$,
    $m$update public.bonuses set points = points$m$,
    $m$update public.narrator_posts set body = body where body <> ''$m$,
    $m$update public.bonus_votes set voter_name = voter_name$m$
  ] loop
    begin
      execute stmt;
      perform public.reset_game(test_game_setup(), false);
      raise exception using errcode = 'P0001', message = 'NOOP_ALLOWED';
    exception
      when sqlstate 'P0001' then
        if sqlerrm <> 'NOOP_ALLOWED' then
          raise;
        end if;
      when sqlstate 'P17IX' then
        raise exception 'ASSERT FAILED: a no-op write refused the reset: %', stmt;
    end;
  end loop;
end $$;

-- Re-export after a change.
begin;
update public.submissions set status = 'approved' where id = '50000000-0000-0000-0000-000000000009';
select p1517_fails('P17IX', 'export again', $f$select public.host_clock_reset(false, false)$f$);
select public.acknowledge_game_results_export(public.export_game_results()->>'fingerprint');
select public.reset_game(test_game_setup());
select p1517_assert((select count(*) from public.submissions) = 0,
  'a re-exported game resets without force');
rollback;

select p1517_assert((select count(*) from public.submissions) = 9
  and (select game_start is not null and ended_at is not null from public.game_state where id = 1),
  'rollbacks keep the played fixture for the scoring check');

select p1517_assert(not has_function_privilege('anon', 'public.export_game_results()', 'execute')
  and not has_function_privilege('authenticated', 'public.export_game_results()', 'execute')
  and has_function_privilege('service_role', 'public.export_game_results()', 'execute')
  and not has_function_privilege('anon', 'public.acknowledge_game_results_export(text)', 'execute')
  and not has_function_privilege('authenticated', 'public.acknowledge_game_results_export(text)', 'execute')
  and has_function_privilege('service_role', 'public.acknowledge_game_results_export(text)', 'execute')
  and not has_function_privilege('anon', 'public.results_archive()', 'execute')
  and not has_function_privilege('service_role', 'public.results_archive()', 'execute'),
  'only service_role can export or acknowledge; the archive function is not exposed');
select p1517_assert((select prosecdef from pg_proc where proname = 'export_game_results')
  and (select prosecdef from pg_proc where proname = 'acknowledge_game_results_export'),
  'export and acknowledgement are security definer');

select 'results-export.sql: ALL ASSERTIONS PASSED' as result;
