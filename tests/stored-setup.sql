-- Stored-setup full reset (20270110000003): the host panel's single reset
-- control rebuilds the game from the seed snapshot instead of only clearing
-- the clock. Runs via tests/run-sql.sh after the reset suite; p1517_assert /
-- p1517_fails come from tests/identity.sql.
--
-- Pins: the singleton is service-only (no anon read/write), store_setup
-- requires a game to create the row and preserves the untouched half on a
-- partial store, reset_stored_game rebuilds teams/categories/tasks/bonuses
-- from the payload (names/colors/mascots verbatim), clears seats/offers/
-- picks/clock/scores, reopens trivia, keeps the P-1526 export guard (P17IX
-- without force), and fails clearly when no snapshot exists.

\set ON_ERROR_STOP on

-- ---------------------------------------------------------------------------
-- Shape and grants: a service-only singleton behind RLS.
-- ---------------------------------------------------------------------------
select p1517_assert(
  (select relrowsecurity from pg_class where oid = 'public.game_setup'::regclass),
  'game_setup has RLS enabled');
select p1517_assert(
  not has_table_privilege('anon', 'public.game_setup', 'select')
    and not has_table_privilege('anon', 'public.game_setup', 'insert')
    and not has_table_privilege('authenticated', 'public.game_setup', 'select')
    and not has_table_privilege('authenticated', 'public.game_setup', 'update'),
  'game_setup is revoked from anon and authenticated');
select p1517_assert(
  has_function_privilege('service_role', 'public.store_setup(jsonb, jsonb)', 'execute')
    and has_function_privilege('service_role', 'public.reset_stored_game(boolean)', 'execute')
    and not has_function_privilege('anon', 'public.store_setup(jsonb, jsonb)', 'execute')
    and not has_function_privilege('anon', 'public.reset_stored_game(boolean)', 'execute')
    and not has_function_privilege('authenticated', 'public.reset_stored_game(boolean)', 'execute'),
  'store_setup/reset_stored_game are service_role only');

-- ---------------------------------------------------------------------------
-- No snapshot yet: the reset names the fix; a partial store cannot create one.
-- ---------------------------------------------------------------------------
select p1517_fails('P0002', 'No stored setup — run scripts/seed-game.mjs and scripts/seed-trivia.mjs',
  $f$select public.reset_stored_game(false)$f$);
select p1517_fails('P0001', 'game payload is required',
  $f$select public.store_setup(null, '{"questions": []}'::jsonb)$f$);
select p1517_fails('P0001', 'trivia payload must be a JSON object',
  $f$select public.store_setup('{"teams": []}'::jsonb, '[1, 2]'::jsonb)$f$);
select p1517_assert(not exists (select 1 from public.game_setup),
  'a refused store writes no snapshot');

-- ---------------------------------------------------------------------------
-- The snapshot the seed scripts post: game definition + trivia cycle.
-- ---------------------------------------------------------------------------
select public.store_setup($json$
{
  "teams": [
    {"join_code": "AAA1", "color": "#a61b1b", "name": "Reindeer Rush", "mascot_key": "Reindeer"},
    {"join_code": "BBB2", "color": "#1e4e36", "name": "Mistletoe Mob", "mascot_key": "Snowman"}
  ],
  "categories": ["snow", "sightings"],
  "tasks": [
    {"title": "Snow angel", "description": "Make one", "category": "snow",
     "difficulty": "easy", "points": 10, "first_team": true, "votable": true},
    {"title": "Back to base", "description": "Team selfie", "category": "sightings",
     "difficulty": "medium", "points": 30, "is_return": true},
    {"title": "Snowman", "category": "snow", "difficulty": "easy", "points": 10, "votable": true}
  ],
  "bonuses": [
    {"name": "Snow sweep", "points": 0, "ruleType": "sweep_category",
     "config": {"category": "snow"}},
    {"name": "Best angel", "points": 10, "ruleType": "vote",
     "config": {"taskTitle": "Snow angel", "tiebreak": "latest"}}
  ]
}
$json$::jsonb, $json$
{
  "questions": [
    {"ordinal": 1, "prompt": "Stored Q1", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Alpha"},
    {"ordinal": 2, "prompt": "Stored Q2", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Bravo"},
    {"ordinal": 3, "prompt": "Stored Q3", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Charlie"},
    {"ordinal": 4, "prompt": "Stored Q4", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Delta"},
    {"ordinal": 5, "prompt": "Stored Q5", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Alpha"},
    {"ordinal": 6, "prompt": "Stored Q6", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Bravo"},
    {"ordinal": 7, "prompt": "Stored Q7", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Charlie"},
    {"ordinal": 8, "prompt": "Stored Q8", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Delta"},
    {"ordinal": 9, "prompt": "Stored Q9", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Alpha"},
    {"ordinal": 10, "prompt": "Stored Q10", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Bravo"},
    {"ordinal": 11, "prompt": "Stored Q11", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Charlie"},
    {"ordinal": 12, "prompt": "Stored Q12", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Delta"}
  ]
}
$json$::jsonb);

select p1517_assert(
  (select count(*) from public.game_setup) = 1
    and (select game -> 'teams' -> 0 ->> 'name' from public.game_setup where id = 1) = 'Reindeer Rush'
    and (select jsonb_array_length(trivia -> 'questions') from public.game_setup where id = 1) = 12,
  'store_setup creates the singleton with both payloads');

-- A trivia-only store (scripts/seed-trivia.mjs) replaces the questions and
-- keeps the stored game config untouched.
select public.store_setup(null, $json$
{
  "questions": [
    {"ordinal": 1, "prompt": "Edited Q1", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Alpha"},
    {"ordinal": 2, "prompt": "Edited Q2", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Bravo"},
    {"ordinal": 3, "prompt": "Edited Q3", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Charlie"},
    {"ordinal": 4, "prompt": "Edited Q4", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Delta"},
    {"ordinal": 5, "prompt": "Edited Q5", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Alpha"},
    {"ordinal": 6, "prompt": "Edited Q6", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Bravo"},
    {"ordinal": 7, "prompt": "Edited Q7", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Charlie"},
    {"ordinal": 8, "prompt": "Edited Q8", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Delta"},
    {"ordinal": 9, "prompt": "Edited Q9", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Alpha"},
    {"ordinal": 10, "prompt": "Edited Q10", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Bravo"},
    {"ordinal": 11, "prompt": "Edited Q11", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Charlie"},
    {"ordinal": 12, "prompt": "Edited Q12", "options": ["Alpha", "Bravo", "Charlie", "Delta"], "answer": "Delta"}
  ]
}
$json$::jsonb);
select p1517_assert(
  (select trivia -> 'questions' -> 0 ->> 'prompt' from public.game_setup where id = 1) = 'Edited Q1'
    and (select game -> 'teams' -> 1 ->> 'name' from public.game_setup where id = 1) = 'Mistletoe Mob',
  'a trivia-only store replaces the questions and preserves the game');

-- ---------------------------------------------------------------------------
-- A stored reset on a fresh game rebuilds everything from the payload.
-- ---------------------------------------------------------------------------
select public.reset_stored_game(false) as reset \gset

select p1517_assert(
  (select count(*) from public.teams) = 2
    and (select count(*) from public.categories) = 2
    and (select count(*) from public.tasks) = 3
    and (select count(*) from public.bonuses) = 3,
  'reset_stored_game rebuilds teams, categories, tasks, and bonuses');
select p1517_assert(
  (select t.name || '|' || t.color || '|' || t.mascot_key from public.teams t
    where t.join_code = 'AAA1') = 'Reindeer Rush|#a61b1b|Reindeer'
    and (select t.name || '|' || t.color || '|' || t.mascot_key from public.teams t
      where t.join_code = 'BBB2') = 'Mistletoe Mob|#1e4e36|Snowman',
  'team names, colors, and mascots come back exactly as seeded');
select p1517_assert(
  (select first_team and votable from public.tasks where title = 'Snow angel')
    and (select is_return and not votable from public.tasks where title = 'Back to base'),
  'the task flags survive the stored reset');
select p1517_assert(
  (select b.config ->> 'task_id' from public.bonuses b where b.name = 'Best angel')
    = (select t.id::text from public.tasks t where t.title = 'Snow angel'),
  'a stored vote bonus resolves its taskTitle to the rebuilt task');
select p1517_assert(
  (select count(*) from public.bonuses b join public.tasks t on b.config->>'task_id' = t.id::text
   where t.title = 'Snowman' and t.votable and b.rule_type = 'vote' and b.active and b.points = 10) = 1,
  'an enabled seed task without a configured bonus gets one default round');
select p1517_assert(
  (select count(*) from public.trivia_questions where active) = 12
    and (select count(*) from public.trivia_answer_key) = 12
    and (select prompt from public.trivia_questions where ordinal = 1) = 'Edited Q1',
  'trivia reopens with the stored question cycle');
select p1517_assert(
  (select phase = 'idle' and team_count = 2 and current_pick_index = 0
   from public.draft_state order by cycle desc limit 1),
  'onboarding reopens at idle with the rebuilt team count');
select p1517_assert(
  (select game_start is null and ended_at is null and start_lat is null
     and results_exported_at is null and results_fingerprint is null
   from public.game_state where id = 1),
  'the clock, start marker, and export stamps are cleared');
select p1517_assert(
  not exists (select 1 from public.people)
    and not exists (select 1 from public.submissions)
    and not exists (select 1 from public.captain_offers)
    and not exists (select 1 from public.draft_log)
    and not exists (select 1 from public.draft_pool)
    and not exists (select 1 from public.trivia_attempts),
  'seats, scores, offers, and picks are gone');
select p1517_assert(
  (:'reset'::jsonb ->> 'teams')::int = 2
    and (:'reset'::jsonb ->> 'categories')::int = 2
    and (:'reset'::jsonb ->> 'tasks')::int = 3
    and (:'reset'::jsonb ->> 'bonuses')::int = 3
    and (:'reset'::jsonb ->> 'trivia')::int = 12
    and (:'reset'::jsonb ->> 'phase') = 'idle',
  'the reset reports the rebuilt counts, trivia cycle, and phase');

update public.tasks set votable = false where title = 'Snowman';

-- ---------------------------------------------------------------------------
-- A PLAYED game: seats, an open offer, a submission, then the end.
-- ---------------------------------------------------------------------------
select public.join_person('Setter', 'setter');
select public.join_person('Rookie', 'rookie');
update public.people set team_id = (select id from public.teams where join_code = 'AAA1')
  where name_key = 'setter';
update public.teams set captain_person_id = (select id from public.people where name_key = 'setter')
  where join_code = 'AAA1';
update public.draft_state set phase = 'offers';
insert into public.captain_offers (cycle, person_id, team_id, rank, status)
  select 1, p.id, t.id, 1, 'pending'
  from public.people p, public.teams t
  where p.name_key = 'setter' and t.join_code = 'AAA1';
update public.game_state set
  game_start = now() - interval '10 minutes',
  start_lat = 32.78, start_lng = -96.8, start_accuracy = 8
  where id = 1;
insert into public.submissions (id, task_id, team_id, person_id, person_name, status)
  select 'ddd00000-0000-0000-0000-000000000001', t.id, tm.id, p.id, p.name, 'approved'
  from public.tasks t, public.teams tm, public.people p
  where t.title = 'Snow angel' and tm.join_code = 'AAA1' and p.name_key = 'setter';
update public.game_state set ended_at = now(), results_finalised_at = now() where id = 1;

-- Ended + unexported: the P-1526 guard refuses the stored reset too (P17IX),
-- and nothing is wiped.
select p1517_fails('P17IX', 'not exported',
  $f$select public.reset_stored_game(false)$f$);
select p1517_assert(
  (select count(*) from public.people) = 2
    and (select count(*) from public.submissions) = 1
    and (select count(*) from public.captain_offers where status = 'pending') = 1,
  'a refused stored reset wipes nothing');

-- Exported + acknowledged: the same reset runs without force.
select public.acknowledge_game_results_export((public.export_game_results() ->> 'fingerprint'));
select public.reset_stored_game(false);
select p1517_assert(
  not exists (select 1 from public.people)
    and not exists (select 1 from public.submissions)
    and not exists (select 1 from public.captain_offers)
    and (select game_start is null and ended_at is null and results_exported_at is null
       from public.game_state where id = 1)
    and (select phase = 'idle' from public.draft_state order by cycle desc limit 1)
    and (select count(*) from public.teams) = 2
    and (select count(*) from public.trivia_questions where active) = 12
    and (select votable from public.tasks where title = 'Snowman'),
  'an acknowledged archive lets the stored reset rebuild a clean game');
select p1517_assert(
  exists (select 1 from public.game_setup where id = 1),
  'the snapshot survives the reset it performs');

-- Force still bypasses an unexported ended game (the host panel's explicit
-- "Reset anyway").
update public.game_state set game_start = now() - interval '5 minutes' where id = 1;
update public.game_state set ended_at = now(), results_finalised_at = now() where id = 1;
select public.reset_stored_game(true);
select p1517_assert(
  (select ended_at is null and game_start is null from public.game_state where id = 1)
    and (select count(*) from public.teams) = 2,
  'a forced stored reset runs without an export');

-- ---------------------------------------------------------------------------
-- Missing snapshot (delete the singleton) fails clearly, not silently.
-- ---------------------------------------------------------------------------
delete from public.game_setup;
select p1517_fails('P0002', 'No stored setup — run scripts/seed-game.mjs and scripts/seed-trivia.mjs',
  $f$select public.reset_stored_game(true)$f$);
