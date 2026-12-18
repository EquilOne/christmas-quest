-- Issue #17 reset suite (run by tests/run-sql.sh after the scoring suite).
-- The hosted database rejects a bare DELETE ("DELETE requires a WHERE
-- clause"), which aborted both reset paths; local PG accepts it, so the
-- migration's internal guard is the regression protection for the WHERE
-- clauses. What this suite pins instead is the EFFECT: a wiping
-- host_clock_reset clears the clock and every per-game table, leaves setup
-- data alone, and the non-wipe path keeps the scores. Helpers p1517_assert /
-- p1517_fails persist from tests/identity.sql.

\set ON_ERROR_STOP on

delete from public.rate_limit;
select public.reset_game(test_game_setup('{
  "teams": [{"join_code": "RST1", "color": "#a61b1b", "name": "Resetters"},
            {"join_code": "RST2", "color": "#1e4e36"}],
  "categories": ["reset"],
  "tasks": [{"title": "Reset photo", "category": "reset", "difficulty": "easy", "points": 10}],
  "bonuses": [{"name": "Reset vote", "points": 5, "ruleType": "vote",
               "config": {"taskTitle": "Reset photo", "tiebreak": "latest"}},
              {"name": "Reset manual", "points": 5, "ruleType": "manual", "config": {}}]
}'), true);

-- Fixture: a played game. Submissions must land while the clock runs
-- (submission_admission), so ended_at goes on afterwards.
insert into public.people (id, name, name_key) values
  ('aaa00000-0000-0000-0000-000000000001', 'Resetter', 'resetter'),
  ('aaa00000-0000-0000-0000-000000000002', 'Voter', 'voter');
update public.people set team_id = (select id from public.teams where join_code = 'RST1')
  where name_key = 'resetter';

update public.game_state set
  game_start = now() - interval '10 minutes',
  soft_limit_minutes = 60,
  hard_limit_minutes = 90,
  start_lat = 32.78,
  start_lng = -96.8,
  start_accuracy = 8
where id = 1;

insert into public.submissions (id, task_id, team_id, person_id, person_name, status)
  select 'bbb00000-0000-0000-0000-000000000001', t.id,
         (select id from public.teams where join_code = 'RST1'),
         'aaa00000-0000-0000-0000-000000000001', 'Resetter', 'approved'
  from public.tasks t where t.title = 'Reset photo';
insert into public.media (submission_id, type, storage_path)
  values ('bbb00000-0000-0000-0000-000000000001', 'image', 'evidence/x/reset.jpg');
insert into public.submission_reactions (submission_id, person_id)
  values ('bbb00000-0000-0000-0000-000000000001', 'aaa00000-0000-0000-0000-000000000002');
insert into public.submission_comments (submission_id, person_id, body)
  values ('bbb00000-0000-0000-0000-000000000001', 'aaa00000-0000-0000-0000-000000000002', 'reset me');
insert into public.bonus_awards (bonus_id, team_id, submission_id)
  select id, (select id from public.teams where join_code = 'RST1'),
         'bbb00000-0000-0000-0000-000000000001'
  from public.bonuses where name = 'Reset manual';
insert into public.bonus_votes (bonus_id, submission_id, person_id, voter_name)
  select id, 'bbb00000-0000-0000-0000-000000000001',
         'aaa00000-0000-0000-0000-000000000002', 'Voter'
  from public.bonuses where name = 'Reset vote';
insert into public.vote_decisions (bonus_id, round, votes)
  select id, 1, 1 from public.bonuses where name = 'Reset vote';
insert into public.narrator_posts (tick, body, game_start)
  select 15, 'old game chatter', game_start from public.game_state where id = 1;
insert into public.evidence_intents (id, task_id, person_id, lat, lng)
  select 'ccc00000-0000-0000-0000-000000000001', id,
         'aaa00000-0000-0000-0000-000000000001', 32.78, -96.8
  from public.tasks where title = 'Reset photo';

update public.game_state set ended_at = now(), results_finalised_at = now() where id = 1;

select p1517_assert(
  (select count(*) from public.submissions) = 1
    and (select count(*) from public.media) = 1
    and (select count(*) from public.submission_reactions) = 1
    and (select count(*) from public.submission_comments) = 1
    and (select count(*) from public.bonus_awards) = 1
    and (select count(*) from public.bonus_votes) = 1
    and (select count(*) from public.vote_decisions) = 1
    and (select count(*) from public.narrator_posts) = 1
    and (select count(*) from public.evidence_intents) = 1,
  'fixture: every wipe target holds a row');

select public.acknowledge_game_results_export(public.export_game_results()->>'fingerprint');
select public.host_clock_reset(true, false);

select p1517_assert(
  (select game_start is null and ended_at is null
     and results_finalised_at is null and results_exported_at is null and results_fingerprint is null
     and start_lat is null and start_lng is null and start_accuracy is null
   from public.game_state where id = 1),
  'a wiping clock-reset clears the clock, start marker and export acknowledgement');

select p1517_assert(
  (select count(*) from public.submissions) = 0
    and (select count(*) from public.media) = 0
    and (select count(*) from public.submission_reactions) = 0
    and (select count(*) from public.submission_comments) = 0
    and (select count(*) from public.bonus_awards) = 0
    and (select count(*) from public.bonus_votes) = 0
    and (select count(*) from public.vote_decisions) = 0
    and (select count(*) from public.narrator_posts) = 0
    and (select count(*) from public.evidence_intents) = 0,
  'a wiping clock-reset empties submissions/media/engagement/awards/votes/decisions/narrator/intents');

select p1517_assert(
  (select count(*) from public.teams) = 2
    and (select count(*) from public.tasks) = 2
    and (select count(*) from public.tasks where is_return) = 1
    and (select count(*) from public.bonuses) = 2
    and (select count(*) from public.people) = 2,
  'a clock-reset never touches setup data or the roster');

select p1517_fails('P0001', 'already cleared',
  $f$select public.host_clock_reset(true, true)$f$);

-- Non-wipe reset: the clock clears, the scores stay.
update public.game_state set game_start = now() - interval '5 minutes' where id = 1;
insert into public.submissions (id, task_id, team_id, person_id, person_name, status)
  select 'bbb00000-0000-0000-0000-000000000002', t.id,
         (select id from public.teams where join_code = 'RST1'),
         'aaa00000-0000-0000-0000-000000000001', 'Resetter', 'approved'
  from public.tasks t where t.title = 'Reset photo';
select public.host_clock_reset(false, false);
select p1517_assert(
  (select game_start is null from public.game_state where id = 1)
    and (select count(*) from public.submissions) = 1,
  'a non-wiping clock-reset clears the clock and keeps the scores');

-- The migration's guard, restated: no bare DELETE survives in either reset
-- function (hosted pg_safeupdate aborts the transaction on one).
select p1517_assert(
  not (pg_get_functiondef('public.host_clock_reset(boolean, boolean)'::regprocedure)
      ~ 'delete from public\.(vote_decisions|submission_reactions|submission_comments);')
    and not (pg_get_functiondef(
        'public.host_game_restart(boolean, numeric, numeric, numeric, integer, integer, integer, boolean)'::regprocedure)
      ~ 'delete from public\.(vote_decisions|submission_reactions|submission_comments);'),
  'neither reset function holds a bare DELETE on the vote/engagement tables');
