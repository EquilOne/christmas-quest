-- Vote-task gate suite (run by tests/run-sql.sh after the engagement suite).
-- Pins the rule from 20270110000002_vote_task_gate.sql:
--   * a `vote` bonus ballot is accepted only once EVERY team in public.teams
--     has an approved submission on the bonus's task, or once the game ended;
--   * a vote needs at least two approved entries — one entry is no contest,
--     so ballots still wait and close_vote awards nothing (and keeps the bonus
--     active);
--   * the team set is dynamic (a team added mid-game closes the vote again),
--     a rejected submission never satisfies either rule, the dedicated errcode
--     is P17VG, and the read-only public.vote_is_open predicate agrees with the
--     gate at every step.
-- Helpers p1517_assert / p1517_fails persist from tests/identity.sql.

\set ON_ERROR_STOP on

select public.reset_game('{}'::jsonb, true);

-- Setup runs with the clock stopped (the teams guard refuses team mutations
-- during a live game); submissions need the admission window, so it starts
-- after the roster exists.
insert into public.teams (id, join_code, color) values
  ('b1000000-0000-0000-0000-000000000001', 'VG01', '#a61b1b'),
  ('b1000000-0000-0000-0000-000000000002', 'VG02', '#1e4e36');
insert into public.categories (name, display_order) values ('vote', 1);
insert into public.tasks (id, title, category, difficulty, points) values
  ('c1000000-0000-0000-0000-000000000001', 'Vote task', 'vote', 'easy', 10),
  ('c1000000-0000-0000-0000-000000000002', 'Turned off', 'vote', 'easy', 10);
insert into public.bonuses (id, name, description, points, rule_type, config) values
  ('d1000000-0000-0000-0000-000000000001', 'Best vote', '', 10, 'vote',
   '{"task_id": "c1000000-0000-0000-0000-000000000001"}'::jsonb);
update public.tasks set votable = true;
select public.replace_tasks(
  (select jsonb_agg(to_jsonb(t) - 'votable' ||
    case when title = 'Turned off' then '{"votable":false}'::jsonb else '{}'::jsonb end)
   from public.tasks t));
select p1517_assert(
  (select votable from public.tasks where title = 'Vote task')
    and not (select votable from public.tasks where title = 'Turned off')
    and (select count(*) from public.bonuses where rule_type = 'vote') = 2,
  'enabling reuses a configured round, and bulk edits retain omitted flags and apply off');
insert into public.people (id, name, name_key, team_id) values
  ('a1000000-0000-0000-0000-000000000001', 'Voter One', 'voter one',
   'b1000000-0000-0000-0000-000000000001'),
  ('a1000000-0000-0000-0000-000000000002', 'Voter Two', 'voter two',
   'b1000000-0000-0000-0000-000000000002'),
  ('a1000000-0000-0000-0000-000000000003', 'Voter Three', 'voter three', null);
update public.game_state
  set game_start = now() - interval '1 minute', ended_at = null
  where id = 1;

-- Team 1 enters; team 2 has nothing yet.
insert into public.submissions (id, task_id, team_id, person_id, person_name) values
  ('e1000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001',
   'b1000000-0000-0000-0000-000000000001', 'a1000000-0000-0000-0000-000000000001', 'Voter One');

-- ---------------------------------------------------------------------------
-- Grants: the predicate is public read-only, the ballot stays service_role.
-- ---------------------------------------------------------------------------
select p1517_assert(
  has_function_privilege('anon', 'public.vote_is_open(uuid)', 'execute')
    and has_function_privilege('authenticated', 'public.vote_is_open(uuid)', 'execute')
    and has_function_privilege('service_role', 'public.vote_is_open(uuid)', 'execute'),
  'vote_is_open is executable by anon/authenticated/service_role');

select p1517_assert(
  not has_function_privilege('anon', 'public.cast_bonus_vote(uuid, uuid, uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.cast_bonus_vote(uuid, uuid, uuid)', 'execute')
    and has_function_privilege('service_role', 'public.cast_bonus_vote(uuid, uuid, uuid)', 'execute'),
  'cast_bonus_vote remains service_role only');

select p1517_assert(
  not has_function_privilege('anon', 'public.vote_contest_count(text)', 'execute')
    and not has_function_privilege('anon', 'public.vote_teams_entered(text)', 'execute')
    and has_function_privilege('service_role', 'public.vote_contest_count(text)', 'execute')
    and has_function_privilege('service_role', 'public.vote_teams_entered(text)', 'execute'),
  'the gate internals are not part of the public surface');

-- ---------------------------------------------------------------------------
-- Gate closed: one team still has no entry. The ballot is otherwise valid
-- (approved submission on the vote task, voter seated on the other team), so
-- the gate is the only thing that can reject it.
-- ---------------------------------------------------------------------------
select p1517_assert(not public.vote_is_open('d1000000-0000-0000-0000-000000000001'),
  'vote_is_open is false while a team has no approved entry');

select p1517_fails('P17VG', 'Voting opens when every team has entered',
  $q$select public.cast_bonus_vote(
    'd1000000-0000-0000-0000-000000000001',
    'e1000000-0000-0000-0000-000000000001',
    'a1000000-0000-0000-0000-000000000002')$q$);

select p1517_assert(not exists (select 1 from public.bonus_votes),
  'a gated ballot is not recorded');

-- A rejected submission does not satisfy the gate.
insert into public.submissions (id, task_id, team_id, person_id, person_name, status) values
  ('e1000000-0000-0000-0000-000000000002', 'c1000000-0000-0000-0000-000000000001',
   'b1000000-0000-0000-0000-000000000002', 'a1000000-0000-0000-0000-000000000002',
   'Voter Two', 'rejected');
select p1517_assert(not public.vote_is_open('d1000000-0000-0000-0000-000000000001'),
  'a rejected submission does not open the vote');
select p1517_fails('P17VG', 'Voting opens when every team has entered',
  $q$select public.cast_bonus_vote(
    'd1000000-0000-0000-0000-000000000001',
    'e1000000-0000-0000-0000-000000000001',
    'a1000000-0000-0000-0000-000000000002')$q$);

-- ---------------------------------------------------------------------------
-- No contest: all teams entered with ONE approved entry is still not a vote.
-- The host close awards nothing, records no decision, and leaves the bonus
-- active for the second entry.
-- ---------------------------------------------------------------------------
update public.game_state set ended_at = now() where id = 1;
select p1517_assert(not public.vote_is_open('d1000000-0000-0000-0000-000000000001'),
  'the ended game lifts the team gate but not the two-entry rule');
select p1517_fails('P17VG', 'at least two entries',
  $q$select public.cast_bonus_vote(
    'd1000000-0000-0000-0000-000000000001',
    'e1000000-0000-0000-0000-000000000001',
    'a1000000-0000-0000-0000-000000000002')$q$);

create temp table vote_gate_no_contest as
  select public.close_vote('d1000000-0000-0000-0000-000000000001', 1) as result;
select p1517_assert(
  (select result->>'reason' from vote_gate_no_contest) = 'no contest'
    and not (select (result->>'awarded')::boolean from vote_gate_no_contest),
  'close_vote reports no contest instead of awarding');
select p1517_assert(
  not exists (select 1 from public.bonus_awards)
    and not exists (select 1 from public.vote_decisions),
  'no contest records no award and no decision');
select p1517_assert(
  (select active and vote_round = 1 from public.bonuses
   where id = 'd1000000-0000-0000-0000-000000000001'),
  'a no-contest close leaves the bonus open for a later entry');
update public.game_state set ended_at = null where id = 1;

-- ---------------------------------------------------------------------------
-- Gate open: every team has an approved entry, and there are two of them.
-- ---------------------------------------------------------------------------
update public.submissions set status = 'approved'
  where id = 'e1000000-0000-0000-0000-000000000002';
select p1517_assert(public.vote_is_open('d1000000-0000-0000-0000-000000000001'),
  'vote_is_open is true once every team has an approved entry');

insert into public.submissions (id, task_id, team_id, person_id, person_name) values
  ('e1000000-0000-0000-0000-000000000011', 'c1000000-0000-0000-0000-000000000002',
   'b1000000-0000-0000-0000-000000000001', 'a1000000-0000-0000-0000-000000000001', 'Voter One'),
  ('e1000000-0000-0000-0000-000000000012', 'c1000000-0000-0000-0000-000000000002',
   'b1000000-0000-0000-0000-000000000002', 'a1000000-0000-0000-0000-000000000002', 'Voter Two');
select p1517_assert(
  not public.vote_is_open((select id from public.bonuses where name = 'Best entry: Turned off')),
  'turning votable off blocks the open round even when every team entered');
select p1517_fails('P17VG', '',
  $q$select public.cast_bonus_vote(
    (select id from public.bonuses where name = 'Best entry: Turned off'),
    'e1000000-0000-0000-0000-000000000011',
    'a1000000-0000-0000-0000-000000000002')$q$);

select public.cast_bonus_vote(
  'd1000000-0000-0000-0000-000000000001',
  'e1000000-0000-0000-0000-000000000001',
  'a1000000-0000-0000-0000-000000000002');
select p1517_assert(
  (select count(*) from public.bonus_votes) = 1
    and (select submission_id from public.bonus_votes
         where person_id = 'a1000000-0000-0000-0000-000000000002')
      = 'e1000000-0000-0000-0000-000000000001',
  'the ballot lands once the gate opens');

-- One ballot per person (updatable), unchanged by the gate.
select public.cast_bonus_vote(
  'd1000000-0000-0000-0000-000000000001',
  'e1000000-0000-0000-0000-000000000001',
  'a1000000-0000-0000-0000-000000000002');
select p1517_assert((select count(*) from public.bonus_votes) = 1,
  're-casting by the same person still leaves one ballot');

select public.cast_bonus_vote(
  'd1000000-0000-0000-0000-000000000001',
  'e1000000-0000-0000-0000-000000000002',
  'a1000000-0000-0000-0000-000000000001');
select p1517_assert((select count(*) from public.bonus_votes) = 2,
  'a second voter gets their own ballot');

-- ---------------------------------------------------------------------------
-- The team set is dynamic: a third team without an approved entry closes the
-- gate again. Team mutations during a live game need the sanctioned force
-- marker (the host's setup path sets it; inert here otherwise).
-- ---------------------------------------------------------------------------
begin;
set local app.force_team_change = 'true';
insert into public.teams (id, join_code, color) values
  ('b1000000-0000-0000-0000-000000000003', 'VG03', '#9cc5dc');
commit;
update public.people set team_id = 'b1000000-0000-0000-0000-000000000003'
  where id = 'a1000000-0000-0000-0000-000000000003';
select p1517_assert(not public.vote_is_open('d1000000-0000-0000-0000-000000000001'),
  'adding a team without an approved entry closes the vote again');
select p1517_fails('P17VG', 'Voting opens when every team has entered',
  $q$select public.cast_bonus_vote(
    'd1000000-0000-0000-0000-000000000001',
    'e1000000-0000-0000-0000-000000000001',
    'a1000000-0000-0000-0000-000000000002')$q$);

insert into public.submissions (id, task_id, team_id, person_id, person_name, status) values
  ('e1000000-0000-0000-0000-000000000003', 'c1000000-0000-0000-0000-000000000001',
   'b1000000-0000-0000-0000-000000000003', 'a1000000-0000-0000-0000-000000000003',
   'Voter Three', 'rejected');
select p1517_assert(not public.vote_is_open('d1000000-0000-0000-0000-000000000001'),
  'the third team needs an approved entry, not any entry');
update public.submissions set status = 'approved'
  where id = 'e1000000-0000-0000-0000-000000000003';
select p1517_assert(public.vote_is_open('d1000000-0000-0000-0000-000000000001'),
  'all three teams entered — the vote is open again');
select public.cast_bonus_vote(
  'd1000000-0000-0000-0000-000000000001',
  'e1000000-0000-0000-0000-000000000001',
  'a1000000-0000-0000-0000-000000000002');

-- ---------------------------------------------------------------------------
-- An ended game lifts the team gate even with a team missing an entry (two
-- approved entries remain, so it is still a real contest).
-- ---------------------------------------------------------------------------
update public.game_state set ended_at = now() where id = 1;
update public.submissions set status = 'rejected'
  where id = 'e1000000-0000-0000-0000-000000000003';
select p1517_assert(public.vote_is_open('d1000000-0000-0000-0000-000000000001'),
  'the ended game opens the vote regardless of the team set');
select public.cast_bonus_vote(
  'd1000000-0000-0000-0000-000000000001',
  'e1000000-0000-0000-0000-000000000001',
  'a1000000-0000-0000-0000-000000000002');

-- The predicate also mirrors the bonus's own state: with the team gate lifted
-- and a real contest, only the bonus row can make it false.
insert into public.bonuses (id, name, points, rule_type, active, config) values
  ('d1000000-0000-0000-0000-000000000002', 'Closed vote', 10, 'vote', false,
   '{"task_id": "c1000000-0000-0000-0000-000000000001"}'::jsonb),
  ('d1000000-0000-0000-0000-000000000003', 'Judged vote', 10, 'vote', true,
   '{"task_id": "c1000000-0000-0000-0000-000000000001", "judged": "true"}'::jsonb);
select p1517_assert(not public.vote_is_open('d1000000-0000-0000-0000-000000000002'),
  'vote_is_open is false for an inactive vote bonus');
select p1517_assert(not public.vote_is_open('d1000000-0000-0000-0000-000000000003'),
  'vote_is_open is false for a host-judged vote bonus');
select p1517_assert(
  not public.vote_is_open((select id from public.bonuses where rule_type = 'sweep_category' limit 1)),
  'vote_is_open is false for a non-vote bonus');
select p1517_assert(not public.vote_is_open('d1000000-0000-0000-0000-0000000000ff'),
  'vote_is_open is false for an unknown bonus');

-- ---------------------------------------------------------------------------
-- Host actions are not gated: close_vote/reopen_vote still tally and reopen
-- while a team is missing an entry (two entries here, so it is a contest),
-- and the vote stays closed to ballots until the gate opens again.
-- ---------------------------------------------------------------------------
update public.game_state set ended_at = null where id = 1;
select p1517_assert(not public.vote_is_open('d1000000-0000-0000-0000-000000000001'),
  'clearing ended_at restores the gate');

-- Two approved entries: the host close behaves exactly as before.
select p1517_assert(
  (public.close_vote('d1000000-0000-0000-0000-000000000001', 1))->>'awarded' = 'true',
  'close_vote awards with two approved entries');
select p1517_assert(
  (select count(*) from public.bonus_awards
   where bonus_id = 'd1000000-0000-0000-0000-000000000001') = 1
    and (select votes from public.vote_decisions
         where bonus_id = 'd1000000-0000-0000-0000-000000000001' and round = 1) = 1
    and (select submission_id from public.bonus_awards
         where bonus_id = 'd1000000-0000-0000-0000-000000000001')
      = 'e1000000-0000-0000-0000-000000000001',
  'a real contest records one award and one decision, tally unchanged');
select p1517_assert(
  not (select active from public.bonuses where id = 'd1000000-0000-0000-0000-000000000001'),
  'a real contest closes the bonus');
select p1517_assert(not public.vote_is_open('d1000000-0000-0000-0000-000000000001'),
  'vote_is_open is false once close_vote deactivates the bonus');

select public.reopen_vote('d1000000-0000-0000-0000-000000000001', 1);
select p1517_assert(
  (select active and vote_round = 2 from public.bonuses
   where id = 'd1000000-0000-0000-0000-000000000001'),
  'reopen_vote reopens the bonus for the next round');
select p1517_fails('P17VG', 'Voting opens when every team has entered',
  $q$select public.cast_bonus_vote(
    'd1000000-0000-0000-0000-000000000001',
    'e1000000-0000-0000-0000-000000000001',
    'a1000000-0000-0000-0000-000000000002')$q$);
