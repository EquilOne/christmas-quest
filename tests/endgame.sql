\set ON_ERROR_STOP on

create function endgame_fixture(contest_entries integer, votable boolean)
returns void language plpgsql as $$
begin
  perform public.reset_game(test_game_setup(jsonb_build_object(
    'categories', jsonb_build_array('Endgame'),
    'tasks', jsonb_build_array(
      jsonb_build_object('title', 'Contest', 'category', 'Endgame', 'difficulty', 'easy',
        'points', 10, 'votable', votable),
      jsonb_build_object('title', 'Single', 'category', 'Endgame', 'difficulty', 'easy',
        'points', 10, 'votable', votable)))), true);
  insert into public.people (name, name_key, team_id)
    select 'Endgame One', 'endgame one', id from public.teams where join_code = 'DFT1'
    union all
    select 'Endgame Two', 'endgame two', id from public.teams where join_code = 'DFT2'
    union all
    select 'Endgame Pool', 'endgame pool', null;
  update public.game_state set game_start = clock_timestamp() - interval '5 minutes' where id = 1;

  insert into public.submissions (task_id, person_id, person_name, team_id)
    select t.id, p.id, p.name, p.team_id
    from public.tasks t
    cross join public.people p
    cross join lateral generate_series(1, case when t.title = 'Contest' then contest_entries else 1 end)
    where t.title in ('Contest', 'Single') and p.name_key = 'endgame one';

  update public.game_state set game_start = clock_timestamp() - interval '100 minutes' where id = 1;
  update public.submissions
    set created_at = (select game_start + interval '50 minutes' from public.game_state where id = 1);
end;
$$;

create function endgame_ballot(voter text)
returns jsonb language sql as $$
  select public.submit_ballot(p.id, coalesce((
    select jsonb_agg(jsonb_build_object('bonusId', b.id, 'submissionId', (
      select s.id from public.submissions s where s.task_id = t.id order by s.id limit 1)))
    from public.tasks t join public.bonuses b on b.config->>'task_id' = t.id::text
    where p.name_key = 'endgame two' and t.votable and b.ballot_selected
  ), '[]'::jsonb))
  from public.people p where p.name_key = voter;
$$;

select endgame_fixture(2, false);
set role service_role;
select public.refresh_game_notifications();
reset role;
select ctid as first_final from public.game_state where id = 1 \gset
set role service_role;
select public.refresh_game_notifications();
reset role;
select p1517_assert(
  (select ctid = :'first_final'::tid and votes_open_at is null
    and ended_at = game_start + make_interval(mins => hard_limit_minutes)
    and results_finalised_at >= ended_at from public.game_state where id = 1)
  and not exists (select from public.notification_events where kind = 'vote-open')
  and not exists (select from public.bonus_awards),
  'a non-votable game finalises at the hard stop and is not rewritten on the next tick');

select endgame_fixture(2, true);
update public.submissions set created_at = (
  select game_start + make_interval(mins => hard_limit_minutes) from public.game_state where id = 1)
  where id = (select s.id from public.submissions s join public.tasks t on t.id = s.task_id
    where t.title = 'Contest' order by s.id limit 1);
set role service_role;
select public.refresh_game_notifications();
reset role;
select p1517_assert(
  (select votes_open_at is null and results_finalised_at >= ended_at from public.game_state where id = 1)
  and (select count(*) = 2 and bool_and(votes = 0 and award_id is not null) from public.vote_decisions)
  and (select count(*) from public.bonus_awards) = 2
  and not exists (select from public.notification_events where kind = 'vote-open'),
  'single eligible entries are awarded without ballots; an entry right at the hard deadline cannot count');
select p1517_fails('P17IX', 'after finalisation', $q$select public.reset_game(test_game_setup())$q$);
update public.game_state
  set results_exported_at = ended_at, results_fingerprint = md5(public.results_archive()::text);
select p1517_fails('P17IX', 'after finalisation', $q$select public.reset_game(test_game_setup())$q$);

select endgame_fixture(1, true);
set role service_role;
insert into public.bonuses (name, points, rule_type, config)
select 'Explicit vote', 25, 'vote', jsonb_build_object('task_id', id, 'judged', false)
from public.tasks where title = 'Contest';
select public.host_clock_stop();
reset role;
select p1517_assert(
  (select count(*) = 1 and sum(b.points) = 25
    from public.bonus_awards a join public.bonuses b on b.id = a.bonus_id
    join public.submissions s on s.id = a.submission_id
    join public.tasks t on t.id = s.task_id where t.title = 'Contest'),
  'an uncontested task with an explicit bonus gets exactly one 25-point award');
select p1517_assert(
  (select count(*) = 1 and sum(b.points) = 10 and bool_and(b.automatic_vote)
    from public.bonus_awards a join public.bonuses b on b.id = a.bonus_id
    join public.submissions s on s.id = a.submission_id
    join public.tasks t on t.id = s.task_id where t.title = 'Single'),
  'an uncontested task without an explicit bonus gets exactly one automatic 10-point award');

select endgame_fixture(2, true);
insert into public.bonuses (name, points, rule_type, config, active)
select bonuses.name, bonuses.points, 'vote', jsonb_build_object('task_id', t.id, 'judged', false),
  bonuses.active
from public.tasks t cross join (values
  ('Older explicit', 15, true, 1), ('Newest active', 25, true, 2), ('Newer inactive', 50, false, 3)
) bonuses(name, points, active, sequence)
where t.title = 'Contest' order by bonuses.sequence;
select public.host_clock_stop();
select p1517_assert(
  (select array_agg(b.name order by b.name) = array['Best entry: Single', 'Newest active']
    from public.bonuses b where public.vote_is_open(b.id))
  and (select count(*) = 2 from public.notification_events where kind = 'vote-open'),
  'only the newest active explicit bonus and the fallback open and send vote alerts');
set role service_role;
select p1517_fails('P17VF', 'That vote has already opened', $q$
  update public.bonuses
    set config = jsonb_build_object('task_id', (select id from public.tasks where title = 'Single'))
    where name = 'Newest active'
$q$);
select p1517_fails('P17VF', 'That vote has already opened',
  $$update public.bonuses set rule_type = 'manual' where name = 'Newest active'$$);
select p1517_fails('P17VF', 'That vote has already opened',
  $$update public.bonuses set active = false where name = 'Newest active'$$);
update public.bonuses set config = jsonb_build_object('task_id',
  (select id from public.tasks where title = 'Single')) where name = 'Older explicit';
reset role;
select p1517_assert(
  (select b.config = jsonb_build_object('task_id', t.id, 'judged', false)
     and b.active and b.rule_type = 'vote' and b.ballot_selected
    from public.bonuses b cross join public.tasks t
    where b.name = 'Newest active' and t.title = 'Contest')
  and (select b.config->>'task_id' = t.id::text and not b.ballot_selected
    from public.bonuses b cross join public.tasks t
    where b.name = 'Older explicit' and t.title = 'Single'),
  'the selected bonus is unchanged and an unselected bonus can still be moved');
select p1517_fails('P17VB', 'not on this ballot', $q$
  select public.submit_ballot((select id from public.people where name_key = 'endgame two'),
    jsonb_build_array(jsonb_build_object(
      'bonusId', (select id from public.bonuses where name = 'Best entry: Contest'),
      'submissionId', (select s.id from public.submissions s join public.tasks t on t.id = s.task_id
        where t.title = 'Contest' order by s.id limit 1))))
$q$);
insert into public.bonuses (name, points, rule_type, config)
select 'Added mid-ballot', 75, 'vote', jsonb_build_object('task_id', id, 'judged', false)
from public.tasks where title = 'Contest';
select endgame_ballot('endgame two');
set role service_role;
select public.close_votes();
reset role;
select p1517_assert(
  (select count(*) = 1 and sum(b.points) = 25 and bool_and(b.name = 'Newest active')
    from public.bonus_awards a join public.bonuses b on b.id = a.bonus_id
    join public.submissions s on s.id = a.submission_id
    join public.tasks t on t.id = s.task_id where t.title = 'Contest')
  and (select count(*) = 2 from public.bonus_awards),
  'host close pays exactly the frozen newest active vote bonus; later inserts do not replace it');

select endgame_fixture(2, true);
select public.host_clock_stop();
select public.host_clock_reset(false, true);
select p1517_assert(not exists (select 1 from public.bonuses where ballot_selected),
  'forcing a clock reset during voting clears the bonus selections');

select endgame_fixture(2, true);
