-- Quiz-ballot suite (P-1529, owner spec 2026-12-13 / decision 2026-12-15).
-- Run by tests/run-sql.sh after the feed-engagement suite. Helpers
-- p1517_assert / p1517_fails persist from tests/identity.sql.
--
--   * nothing votes until the game ends and the host opens the ballot;
--   * one ballot per player, every eligible task picked, no own-team pick,
--     one pick per task, and the ballot is FINAL;
--   * closing awards every round at once: plurality with the configured
--     tiebreak, a single-entry task auto-awards, an empty task awards nothing,
--     and a re-close supersedes the previous winner;
--   * the team-count gate is gone: a seated team with no entry anywhere does
--     not block opening, balloting, or awarding;
--   * required coverage honours the tally's game window, and judged mode is
--     untouched;
--   * every reset path (clock reset with and without the wipe, restart, full
--     reset) drops the ballots and closes the switch.
--
-- Vote-task score itself (normal task points, counted once per team) is a
-- client computation and is pinned in tests/scoringMechanic.test.ts.

\set ON_ERROR_STOP on

select public.reset_game(test_game_setup(), true);
select p1517_assert(public.host_clock_stop() is null, 'a game that has not started cannot stop');
select p1517_fails('P17VO', 'Open votes is available after the game ends',
  $q$select public.open_votes()$q$);

-- Setup runs with the clock stopped; the clock starts before the submissions.
insert into public.teams (id, join_code, color) values
  ('b2000000-0000-0000-0000-000000000001', 'QB01', '#a61b1b'),
  ('b2000000-0000-0000-0000-000000000002', 'QB02', '#1e4e36'),
  -- A seated team with NO submissions anywhere: the removed team-count gate
  -- must not wait for it.
  ('b2000000-0000-0000-0000-000000000003', 'QB03', '#9cc5dc');
insert into public.categories (name, display_order) values ('vote', 1);
insert into public.tasks (id, title, category, difficulty, points, votable) values
  ('c2000000-0000-0000-0000-000000000001', 'Best decoration', 'vote', 'easy', 10, true),
  ('c2000000-0000-0000-0000-000000000002', 'Best snowman', 'vote', 'easy', 10, true),
  ('c2000000-0000-0000-0000-000000000003', 'Solo entry', 'vote', 'easy', 10, true),
  ('c2000000-0000-0000-0000-000000000004', 'Quiet task', 'vote', 'easy', 10, true),
  ('c2000000-0000-0000-0000-000000000005', 'Tie task', 'vote', 'easy', 10, true),
  ('c2000000-0000-0000-0000-000000000006', 'Not votable', 'vote', 'easy', 10, false);

-- One non-judged vote bonus per votable task, created by the votable trigger.
select p1517_assert(
  (select count(*) from public.bonuses where rule_type = 'vote') = 5,
  'every votable task got exactly one vote bonus');

update public.bonuses set config = config || '{"tiebreak": "latest"}'::jsonb
  where config->>'task_id' = 'c2000000-0000-0000-0000-000000000005';

insert into public.people (id, name, name_key, team_id) values
  ('a2000000-0000-0000-0000-000000000001', 'Pat One',   'pat one',   'b2000000-0000-0000-0000-000000000001'),
  ('a2000000-0000-0000-0000-000000000002', 'Sam Two',   'sam two',   'b2000000-0000-0000-0000-000000000002'),
  ('a2000000-0000-0000-0000-000000000003', 'Tess Three','tess three','b2000000-0000-0000-0000-000000000003'),
  ('a2000000-0000-0000-0000-000000000004', 'Polly Pool','polly pool', null);

update public.game_state
  set game_start = now() - interval '10 minutes', ended_at = null,
      test_mode = false, votes_open_at = null
  where id = 1;

insert into public.submissions (id, task_id, team_id, person_id, person_name) values
  ('e2000000-0000-0000-0000-000000000001', 'c2000000-0000-0000-0000-000000000001',
   'b2000000-0000-0000-0000-000000000001', 'a2000000-0000-0000-0000-000000000001', 'Pat One'),
  ('e2000000-0000-0000-0000-000000000002', 'c2000000-0000-0000-0000-000000000001',
   'b2000000-0000-0000-0000-000000000002', 'a2000000-0000-0000-0000-000000000002', 'Sam Two'),
  ('e2000000-0000-0000-0000-000000000003', 'c2000000-0000-0000-0000-000000000002',
   'b2000000-0000-0000-0000-000000000002', 'a2000000-0000-0000-0000-000000000002', 'Sam Two'),
  ('e2000000-0000-0000-0000-000000000004', 'c2000000-0000-0000-0000-000000000002',
   'b2000000-0000-0000-0000-000000000001', 'a2000000-0000-0000-0000-000000000001', 'Pat One'),
  ('e2000000-0000-0000-0000-000000000005', 'c2000000-0000-0000-0000-000000000003',
   'b2000000-0000-0000-0000-000000000001', 'a2000000-0000-0000-0000-000000000001', 'Pat One'),
  ('e2000000-0000-0000-0000-000000000006', 'c2000000-0000-0000-0000-000000000005',
   'b2000000-0000-0000-0000-000000000002', 'a2000000-0000-0000-0000-000000000002', 'Sam Two'),
  ('e2000000-0000-0000-0000-000000000007', 'c2000000-0000-0000-0000-000000000005',
   'b2000000-0000-0000-0000-000000000001', 'a2000000-0000-0000-0000-000000000001', 'Pat One');

-- The admission trigger stamps created_at; the order is what the tiebreak
-- reads, so pin it explicitly (minutes after the clock start).
update public.submissions s
  set created_at = g.game_start + make_interval(mins => v.mins)
from public.game_state g, (values
  ('e2000000-0000-0000-0000-000000000001', 1),
  ('e2000000-0000-0000-0000-000000000002', 2),
  ('e2000000-0000-0000-0000-000000000003', 1),
  ('e2000000-0000-0000-0000-000000000004', 3),
  ('e2000000-0000-0000-0000-000000000005', 1),
  ('e2000000-0000-0000-0000-000000000006', 4),
  ('e2000000-0000-0000-0000-000000000007', 5)) as v(id, mins)
where g.id = 1 and s.id = v.id::uuid;

-- ---------------------------------------------------------------------------
-- Grants: the ballot write is service_role only; the predicate is public.
-- ---------------------------------------------------------------------------
select p1517_assert(
  has_function_privilege('anon', 'public.vote_is_open(uuid)', 'execute')
    and has_table_privilege('anon', 'public.vote_ballots', 'select')
    and not has_function_privilege('anon', 'public.submit_ballot(uuid, jsonb)', 'execute')
    and not has_function_privilege('anon', 'public.host_clock_stop()', 'execute')
    and not has_function_privilege('anon', 'public.open_votes()', 'execute')
    and not has_function_privilege('anon', 'public.close_votes()', 'execute')
    and not has_function_privilege('authenticated', 'public.submit_ballot(uuid, jsonb)', 'execute'),
  'the ballot is written only by the service role, and vote_ballots is public-read');

select p1517_assert(
  not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('vote_teams_entered', 'vote_contest_count')),
  'the team-count gate helpers are gone');

-- ---------------------------------------------------------------------------
-- Nothing opens on its own: no votes before the host taps Open votes.
-- ---------------------------------------------------------------------------
select p1517_assert(
  not public.vote_is_open((select id from public.bonuses
    where config->>'task_id' = 'c2000000-0000-0000-0000-000000000001')),
  'a vote bonus is not open before the host opens the ballot');

select p1517_fails('P17VO', 'Voting is not open',
  $q$select public.submit_ballot('a2000000-0000-0000-0000-000000000001',
    '[{"bonusId": "x", "submissionId": "y"}]'::jsonb)$q$);
select p1517_assert(not exists (select 1 from public.vote_ballots),
  'a refused ballot records nothing');

select p1517_fails('P17VO', 'Open votes is available after the game ends',
  $q$select public.open_votes()$q$);
begin;
update public.game_state set votes_open_at = clock_timestamp() where id = 1;
select p1517_assert(
  not public.vote_is_open((select id from public.bonuses
    where config->>'task_id' = 'c2000000-0000-0000-0000-000000000001' and active)),
  'a stale switch cannot open voting during the game');
select p1517_fails('P17VO', 'Voting is not open',
  $q$select public.submit_ballot('a2000000-0000-0000-0000-000000000001',
    '[]'::jsonb)$q$);
rollback;

select p1517_assert(
  bool_and(public.prepare_evidence(id, 'c2000000-0000-0000-0000-000000000001',
    'a2000000-0000-0000-0000-000000000001', null, null) = 'ok'),
  'both uploads can reserve slots while the game is running')
from (values ('e2000000-0000-0000-0000-000000000010'::uuid),
             ('e2000000-0000-0000-0000-000000000011'::uuid)) as slots(id);

select p1517_assert(public.host_clock_stop() is not null, 'the running game can end');
select p1517_assert(public.host_clock_stop() is null, 'the ended game cannot stop again');
select p1517_assert((select votes_open_at is null from public.game_state where id = 1),
  'ending the game does not automatically open voting');
select p1517_fails('P0001', 'The game has ended',
  $q$insert into public.submissions (task_id, team_id, person_id, person_name)
    values ('c2000000-0000-0000-0000-000000000001', 'b2000000-0000-0000-0000-000000000001',
      'a2000000-0000-0000-0000-000000000001', 'Pat One')$q$);
select p1517_fails('P0001', 'The game has ended',
  $q$insert into storage.objects (bucket_id, name)
    values ('images', 'evidence/e2000000-0000-0000-0000-000000000010/photo.jpg')$q$);
select p1517_fails('P0001', 'The game has ended',
  $q$insert into storage.objects (bucket_id, name)
    values ('media', 'evidence/e2000000-0000-0000-0000-000000000011/video')$q$);

-- ---------------------------------------------------------------------------
-- Host: Open votes opens every votable round and is idempotent.
-- ---------------------------------------------------------------------------
create temp table opened as select public.open_votes() as r;
select p1517_assert(
  (select (r->>'opened')::int = 5 from opened)
    and (select r->>'votesOpenAt' is not null from opened)
    and (select votes_open_at is not null from public.game_state where id = 1),
  'open_votes opens every votable task and flips the switch');
select p1517_assert(
  (public.open_votes())->>'opened' = '0',
  'opening twice is idempotent (rounds do not double-bump)');
select p1517_assert(
  public.vote_is_open((select id from public.bonuses
    where config->>'task_id' = 'c2000000-0000-0000-0000-000000000001')),
  'vote_is_open is true once the host opens the ballot after game end');

-- ---------------------------------------------------------------------------
-- Ballot validation. Pat (team 1) has four required sets: Best decoration,
-- Best snowman, Solo entry (team 2's only entry), Tie task (team 2's entry);
-- Quiet task has no entries and is not required.
-- ---------------------------------------------------------------------------
select p1517_fails('P17VB', 'still missing',
  $q$select public.submit_ballot('a2000000-0000-0000-0000-000000000001', jsonb_build_array(
    jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000001'),
      'submissionId', 'e2000000-0000-0000-0000-000000000002')))$q$);
select p1517_assert(not exists (select 1 from public.vote_ballots)
  and not exists (select 1 from public.bonus_votes),
  'an incomplete ballot writes nothing (the finality row rolls back)');

-- Own team's entry is never a pick.
select p1517_fails('P17VB', 'your own team',
  $q$select public.submit_ballot('a2000000-0000-0000-0000-000000000001', jsonb_build_array(
    jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000001'),
      'submissionId', 'e2000000-0000-0000-0000-000000000001')))$q$);

-- A submission from another task is not a candidate for this bonus.
select p1517_fails('P17VB', 'approved submission on the voting task',
  $q$select public.submit_ballot('a2000000-0000-0000-0000-000000000001', jsonb_build_array(
    jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000001'),
      'submissionId', 'e2000000-0000-0000-0000-000000000003')))$q$);

-- One pick per task.
select p1517_fails('P17VB', 'One pick per task',
  $q$select public.submit_ballot('a2000000-0000-0000-0000-000000000001', jsonb_build_array(
    jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000001'),
      'submissionId', 'e2000000-0000-0000-0000-000000000002'),
    jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000001'),
      'submissionId', 'e2000000-0000-0000-0000-000000000002')))$q$);

-- A pool player has no rivals to rank.
select p1517_fails('P17VB', 'seated players',
  $q$select public.submit_ballot('a2000000-0000-0000-0000-000000000004', jsonb_build_array(
    jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000001'),
      'submissionId', 'e2000000-0000-0000-0000-000000000002')))$q$);

-- Unknown bonus.
select p1517_fails('P0002', '',
  $q$select public.submit_ballot('a2000000-0000-0000-0000-000000000001', jsonb_build_array(
    jsonb_build_object('bonusId', '00000000-0000-0000-0000-000000000000',
      'submissionId', 'e2000000-0000-0000-0000-000000000002')))$q$);

-- ---------------------------------------------------------------------------
-- The real ballots. Pat (team 1) and Sam (team 2) fill theirs; both are final.
-- ---------------------------------------------------------------------------
select public.submit_ballot('a2000000-0000-0000-0000-000000000001', jsonb_build_array(
  jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000001'),
    'submissionId', 'e2000000-0000-0000-0000-000000000002'),
  jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000002'),
    'submissionId', 'e2000000-0000-0000-0000-000000000003'),
  jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000005'),
    'submissionId', 'e2000000-0000-0000-0000-000000000006')));

select p1517_assert(
  (select count(*) from public.vote_ballots) = 1
    and (select picks = 3 from public.vote_ballots
         where person_id = 'a2000000-0000-0000-0000-000000000001')
    and (select count(*) from public.bonus_votes
         where person_id = 'a2000000-0000-0000-0000-000000000001') = 3,
  'a complete ballot records one final ballot and one pick per task');

-- Final: no edits, no second ballot.
select p1517_fails('P17VB', 'already in',
  $q$select public.submit_ballot('a2000000-0000-0000-0000-000000000001', jsonb_build_array(
    jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000001'),
      'submissionId', 'e2000000-0000-0000-0000-000000000002'),
    jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000002'),
      'submissionId', 'e2000000-0000-0000-0000-000000000003'),
    jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000005'),
      'submissionId', 'e2000000-0000-0000-0000-000000000007')))$q$);
select p1517_assert(
  (select submission_id from public.bonus_votes
   where person_id = 'a2000000-0000-0000-0000-000000000001'
     and bonus_id = (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000005'))
    = 'e2000000-0000-0000-0000-000000000006',
  'a rejected second ballot leaves the first untouched');

-- Sam (team 2): four required sets — nothing of team 2's is pickable, and the
-- single-entry task still needs a mark.
select public.submit_ballot('a2000000-0000-0000-0000-000000000002', jsonb_build_array(
  jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000001'),
    'submissionId', 'e2000000-0000-0000-0000-000000000001'),
  jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000002'),
    'submissionId', 'e2000000-0000-0000-0000-000000000004'),
  jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000003'),
    'submissionId', 'e2000000-0000-0000-0000-000000000005'),
  jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000005'),
    'submissionId', 'e2000000-0000-0000-0000-000000000007')));

select p1517_assert(
  (select count(*) from public.vote_ballots) = 2
    and (select picks from public.vote_ballots
         where person_id = 'a2000000-0000-0000-0000-000000000002') = 4,
  'the second player gets their own four-set ballot');

-- ---------------------------------------------------------------------------
-- Close: every round awarded in one transaction. Team 3 entered nothing, so
-- the removed team-count gate must not have blocked any of it.
-- ---------------------------------------------------------------------------
create temp table closed as select public.close_votes() as r;
select p1517_assert(
  (select (r->>'closed')::int = 5 from closed)
    and (select (r->>'ballots')::int = 2 from closed),
  'close_votes awards all five votable rounds and reports the ballot count');
select p1517_assert(
  (select votes_open_at is null from public.game_state where id = 1),
  'closing clears the host switch');

-- Plurality, and a tie broken by the configured tiebreak.
select p1517_assert(
  (select submission_id from public.bonus_awards
   where bonus_id = (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000001'))
    = 'e2000000-0000-0000-0000-000000000001',
  'a tied vote breaks to the earliest entry (default tiebreak)');
select p1517_assert(
  (select submission_id from public.bonus_awards
   where bonus_id = (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000002'))
    = 'e2000000-0000-0000-0000-000000000003',
  'the second tie also breaks to the earliest entry');
select p1517_assert(
  (select submission_id from public.bonus_awards
   where bonus_id = (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000005'))
    = 'e2000000-0000-0000-0000-000000000007',
  'tiebreak latest pays the later entry for the same tied ballots');

-- Single entry: auto-awarded even though it was the only thing to pick.
select p1517_assert(
  (select count(*) from public.bonus_awards
   where bonus_id = (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000003')
     and submission_id = 'e2000000-0000-0000-0000-000000000005'
     and team_id = 'b2000000-0000-0000-0000-000000000001') = 1,
  'a single-entry task is auto-awarded on close');
select p1517_assert(
  (select jsonb_array_length(r->'results') = 5 from closed),
  'the close result carries one entry per round');

-- Nothing to award: no entries, no award, no stacked bonus.
select p1517_assert(
  not exists (select 1 from public.bonus_awards
    where bonus_id = (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000004')),
  'a task with no entries awards nothing');

-- Every round is closed to players again.
select p1517_assert(
  not public.vote_is_open((select id from public.bonuses
    where config->>'task_id' = 'c2000000-0000-0000-0000-000000000001')),
  'the ballot is closed to players after close_votes');
select p1517_fails('P17VO', 'Voting is not open',
  $q$select public.submit_ballot('a2000000-0000-0000-0000-000000000003', jsonb_build_array(
    jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000001'),
      'submissionId', 'e2000000-0000-0000-0000-000000000002')))$q$);
select p1517_fails('P17VO', 'Voting is not open',
  $q$select public.close_votes()$q$);

-- ---------------------------------------------------------------------------
-- A second round: Tess (team 3, no entries anywhere) votes, and the re-close
-- supersedes the first award instead of stacking a second one.
-- ---------------------------------------------------------------------------
select public.open_votes();
select p1517_assert(
  (select vote_round = 3 from public.bonuses
   where config->>'task_id' = 'c2000000-0000-0000-0000-000000000001'),
  'reopening starts a new round on every votable task');

select public.submit_ballot('a2000000-0000-0000-0000-000000000003', jsonb_build_array(
  jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000001'),
    'submissionId', 'e2000000-0000-0000-0000-000000000002'),
  jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000002'),
    'submissionId', 'e2000000-0000-0000-0000-000000000003'),
  jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000003'),
    'submissionId', 'e2000000-0000-0000-0000-000000000005'),
  jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000005'),
    'submissionId', 'e2000000-0000-0000-0000-000000000006')));
select p1517_assert(
  (select picks = 4 from public.vote_ballots
   where person_id = 'a2000000-0000-0000-0000-000000000003'),
  'a player from a team with no entries still fills and submits a ballot');

select public.close_votes();
select p1517_assert(
  (select count(*) from public.bonus_awards
   where bonus_id = (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000001')
     and superseded_at is null) = 1
    and (select count(*) from public.bonus_awards
         where bonus_id = (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000001')) = 2,
  'a re-close supersedes the previous award instead of stacking one');
select p1517_assert(
  (select submission_id from public.bonus_awards
   where bonus_id = (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000001')
     and superseded_at is null) = 'e2000000-0000-0000-0000-000000000002',
  'the new round''s plurality wins (both rivals picked the same entry)');
select p1517_assert(
  (select count(*) from public.vote_decisions
   where bonus_id = (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000001')) = 2,
  'each round records its own decision');

-- ---------------------------------------------------------------------------
-- Required coverage honours the tally's window (the client filters candidates
-- the same way): an entry the tally cannot count is never a set the player is
-- forced to pick.
-- ---------------------------------------------------------------------------
insert into public.tasks (id, title, category, difficulty, points, votable) values
  ('c2000000-0000-0000-0000-000000000007', 'Late task', 'vote', 'easy', 10, true);
insert into public.people (id, name, name_key, team_id) values
  ('a2000000-0000-0000-0000-000000000005', 'Late Lou', 'late lou',
   'b2000000-0000-0000-0000-000000000003');
update public.game_state set ended_at = null where id = 1;
insert into public.submissions (id, task_id, team_id, person_id, person_name) values
  ('e2000000-0000-0000-0000-000000000009', 'c2000000-0000-0000-0000-000000000007',
   'b2000000-0000-0000-0000-000000000001', 'a2000000-0000-0000-0000-000000000001',
   'Pat One');
update public.game_state set ended_at = game_start + make_interval(mins => hard_limit_minutes + 1)
  where id = 1;
select public.open_votes();

-- Inside the window the late entry's task IS a required set, so the ballot
-- without it is refused. This is what makes the assertion below meaningful.
select p1517_fails('P17VB', 'Late task',
  $q$select public.submit_ballot('a2000000-0000-0000-0000-000000000005', jsonb_build_array(
    jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000001'),
      'submissionId', 'e2000000-0000-0000-0000-000000000002'),
    jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000002'),
      'submissionId', 'e2000000-0000-0000-0000-000000000003'),
    jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000003'),
      'submissionId', 'e2000000-0000-0000-0000-000000000005'),
    jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000005'),
      'submissionId', 'e2000000-0000-0000-0000-000000000006')))$q$);

-- Exactly at the hard limit the tally pays nothing for it, so the same ballot
-- (still without a Late task pick) goes through.
update public.submissions s
  set created_at = g.game_start + make_interval(mins => g.hard_limit_minutes)
  from public.game_state g
  where g.id = 1 and s.id = 'e2000000-0000-0000-0000-000000000009';
select public.submit_ballot('a2000000-0000-0000-0000-000000000005', jsonb_build_array(
  jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000001'),
    'submissionId', 'e2000000-0000-0000-0000-000000000002'),
  jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000002'),
    'submissionId', 'e2000000-0000-0000-0000-000000000003'),
  jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000003'),
    'submissionId', 'e2000000-0000-0000-0000-000000000005'),
  jsonb_build_object('bonusId', (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000005'),
    'submissionId', 'e2000000-0000-0000-0000-000000000006')));
select p1517_assert(
  (select picks = 4 from public.vote_ballots
   where person_id = 'a2000000-0000-0000-0000-000000000005'),
  'an entry past the hard limit is not a required pick');
select public.close_votes();

-- ---------------------------------------------------------------------------
-- The game window still bounds the tally: an entry created after the game end
-- is never a candidate, and cannot be auto-awarded on an otherwise empty task.
-- ---------------------------------------------------------------------------
-- The game runs a little longer so the entry exists at all (the admission
-- trigger refuses a submission after the end); its created_at is then moved
-- past ended_at, which is the exclusion the tally must apply.
update public.game_state set ended_at = null where id = 1;
insert into public.submissions (id, task_id, team_id, person_id, person_name) values
  ('e2000000-0000-0000-0000-000000000008', 'c2000000-0000-0000-0000-000000000004',
   'b2000000-0000-0000-0000-000000000001', 'a2000000-0000-0000-0000-000000000001',
   'Pat One');
update public.game_state set ended_at = now() - interval '1 minute' where id = 1;
update public.submissions set created_at = now()
  where id = 'e2000000-0000-0000-0000-000000000008';
select public.open_votes();
select p1517_assert(
  public.vote_is_open((select id from public.bonuses
    where config->>'task_id' = 'c2000000-0000-0000-0000-000000000001')),
  'the host can open the ballot after the game ended');
select p1517_assert(
  (public.open_votes())->>'opened' = '0',
  'opening after the game end is still idempotent');
select public.close_votes();
select p1517_assert(
  not exists (select 1 from public.bonus_awards
    where bonus_id = (select id from public.bonuses where config->>'task_id' = 'c2000000-0000-0000-0000-000000000004')),
  'a post-end entry is not a candidate, so the empty task still awards nothing');

-- ---------------------------------------------------------------------------
-- Judged mode is untouched: the host still awards it by hand, no ballot.
-- ---------------------------------------------------------------------------
insert into public.bonuses (id, name, points, rule_type, config, active) values
  ('d2000000-0000-0000-0000-000000000009', 'Judged decoration', 5, 'vote',
   jsonb_build_object('task_id', 'c2000000-0000-0000-0000-000000000001', 'judged', true), true);
select p1517_assert(
  not public.vote_is_open('d2000000-0000-0000-0000-000000000009'),
  'a judged vote is never part of the ballot');
select p1517_fails('P0001', 'not open for player votes',
  $q$select public.cast_bonus_vote('d2000000-0000-0000-0000-000000000009',
    'e2000000-0000-0000-0000-000000000002', 'a2000000-0000-0000-0000-000000000001')$q$);
select p1517_assert(
  public.record_awards(jsonb_build_array(jsonb_build_object(
    'bonusId', 'd2000000-0000-0000-0000-000000000009',
    'teamId', 'b2000000-0000-0000-0000-000000000002',
    'submissionId', 'e2000000-0000-0000-0000-000000000002')), false) = 1,
  'the host can still award a judged vote by hand');

-- ---------------------------------------------------------------------------
-- Every reset path: no ballot survives into the next game, and the switch
-- never stays open across one (a ballot filled against the old clock must not
-- stand as final, and a fresh game must collect fresh ballots).
-- ---------------------------------------------------------------------------
-- (a) Non-wiping clock reset clears both pending votes and decided rounds.
update public.people set team_id = 'b2000000-0000-0000-0000-000000000003'
  where id = 'a2000000-0000-0000-0000-000000000004';
select public.open_votes();
select public.submit_ballot('a2000000-0000-0000-0000-000000000004', (
  select jsonb_agg(jsonb_build_object('bonusId', b.id, 'submissionId', s.id))
  from public.submissions s join public.bonuses b on b.config->>'task_id' = s.task_id::text
  where b.rule_type = 'vote' and b.config->>'judged' is distinct from 'true'
    and s.id in ('e2000000-0000-0000-0000-000000000002',
                 'e2000000-0000-0000-0000-000000000003',
                 'e2000000-0000-0000-0000-000000000005',
                 'e2000000-0000-0000-0000-000000000006')));
select p1517_assert(
  (select picks = 4 from public.vote_ballots
    where person_id = 'a2000000-0000-0000-0000-000000000004')
    and exists (select 1 from public.vote_decisions where award_id is not null),
  'fixture: a fresh ballot and earlier round awards exist');
select public.host_clock_reset(false, true);
select p1517_assert(
  (select votes_open_at is null from public.game_state where id = 1)
    and not exists (select 1 from public.vote_ballots)
    and not exists (select 1 from public.bonus_votes)
    and not exists (select 1 from public.vote_decisions),
  'a non-wiping clock reset clears the switch, ballots, picks, and decisions');
select p1517_assert(
  (select array_agg(bonus_id) from public.bonus_awards)
    = array['d2000000-0000-0000-0000-000000000009']::uuid[]
    and exists (select 1 from public.submissions),
  'the reset clears round awards but preserves the judged award and submissions');

update public.game_state set game_start = now() - interval '5 minutes', ended_at = clock_timestamp()
  where id = 1;
select public.open_votes();
create temp table closed_after_clock_reset as select public.close_votes() as result;
select p1517_assert(
  not exists (select 1 from public.vote_ballots)
    and (select result->>'ballots' = '0' from closed_after_clock_reset)
    and not exists (select 1 from closed_after_clock_reset,
      jsonb_array_elements(result->'results') as round where round->>'votes' <> '0')
    and exists (select 1 from closed_after_clock_reset,
      jsonb_array_elements(result->'results') as round
      where round->>'taskTitle' = 'Best decoration' and round->>'reason' = 'no eligible votes'),
  'reopening without new ballots counts no stale picks, even with eligible entries');

-- (b) Wiping clock reset.
update public.game_state set game_start = now() - interval '5 minutes', ended_at = clock_timestamp()
  where id = 1;
select public.open_votes();
insert into public.vote_ballots (person_id, picks) values
  ('a2000000-0000-0000-0000-000000000002', 4);
select public.host_clock_reset(true, true);
select p1517_assert(
  (select votes_open_at is null from public.game_state where id = 1)
    and not exists (select 1 from public.vote_ballots),
  'a wiping clock reset closes the switch and drops the ballots');

-- (c) A restart is a NEW game with the roster intact, so it deletes ballots
-- explicitly instead of leaning on the people cascade.
update public.game_state set game_start = now() - interval '5 minutes', ended_at = now()
  where id = 1;
select public.open_votes();
insert into public.vote_ballots (person_id, picks) values
  ('a2000000-0000-0000-0000-000000000002', 4);
select public.host_game_restart(true, null, null, null);
select p1517_assert(
  (select votes_open_at is null from public.game_state where id = 1)
    and not exists (select 1 from public.vote_ballots)
    and (select count(*) from public.people) > 0,
  'a game restart closes the switch and drops the ballots, keeping the roster');

-- (d) Full reset (seed = reset) wipes people, so the ballot cascades with it.
update public.game_state set ended_at = clock_timestamp() where id = 1;
select public.open_votes();
insert into public.vote_ballots (person_id, picks) values
  ('a2000000-0000-0000-0000-000000000002', 4);
select public.reset_game(test_game_setup(), true);
select p1517_assert(
  (select votes_open_at is null from public.game_state where id = 1)
    and not exists (select 1 from public.vote_ballots),
  'a full reset closes the switch and drops the ballots');
