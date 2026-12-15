\set ON_ERROR_STOP on

select p1517_assert((select count(*) from pg_publication_tables
    where pubname = 'supabase_realtime'
      and tablename in ('draft_pool', 'draft_state', 'draft_order', 'draft_log')) = 4
  and has_table_privilege('anon', 'public.draft_pool', 'select')
  and not has_table_privilege('anon', 'public.draft_pool', 'insert'),
  'draft surfaces are public-read and realtime');
select p1517_assert(bool_and(has_function_privilege('service_role', sig, 'execute')
  and not has_function_privilege('anon', sig, 'execute')
  and not has_function_privilege('authenticated', sig, 'execute')),
  'draft writes require service_role')
from unnest(array['public.draft_pick(uuid, uuid, bigint)', 'public.draft_skip(bigint)',
  'public.draft_auto_pick(bigint)', 'public.start_draft()']) as f(sig);

create function pg_temp.pid(n int) returns uuid language sql immutable as $$
  select ('dddddddd-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid
$$;

create function pg_temp.turn_seq() returns bigint language sql as $$
  select turn_seq from public.draft_state where cycle = 1
$$;

create function pg_temp.team(n int) returns uuid language sql as $$
  select team_id from public.draft_order where cycle = 1 and ordinal = n
$$;

create function pg_temp.captain(n int) returns uuid language sql as $$
  select captain_person_id from public.teams where id = pg_temp.team(n)
$$;

create function pg_temp.pick(n int) returns jsonb language sql as $$
  select public.draft_pick(t.captain_person_id, pg_temp.pid(n), ds.turn_seq)
  from public.draft_state ds join public.teams t on t.id = ds.current_team_id
$$;

create function pg_temp.fixture(n_teams int, pool int, flagged int[] default '{}',
  accept boolean default true)
returns void language plpgsql as $$
declare
  n int;
begin
  perform public.reset_game(jsonb_build_object('teams', (
    select jsonb_agg(jsonb_build_object('join_code', 'D' || lpad(i::text, 3, '0')))
    from generate_series(1, n_teams) i)), true);
  perform public.reset_trivia(jsonb_build_object('questions', (
    select jsonb_agg(jsonb_build_object('ordinal', i, 'prompt', 'Question ' || i,
      'options', jsonb_build_array('A', 'B'), 'answer', 'A') order by i)
    from generate_series(1, 8) i)));
  insert into public.people (id, name, name_key, created_at, small_team)
    select pg_temp.pid(i), 'Player ' || i, 'player ' || i,
      timestamptz '2026-12-23 10:00:00Z' + i * interval '1 second', i = any(flagged)
    from generate_series(1, n_teams + pool) i;
  perform public.start_trivia();
  insert into public.trivia_attempts
    (cycle, person_id, started_at, submitted_at, answers, score, elapsed_ms)
    select 1, pg_temp.pid(i), '2026-12-23 10:10:00Z', '2026-12-23 10:10:01Z',
      '{}', 8, i * 10
    from generate_series(1, n_teams) i;
  perform public.close_trivia();
  if accept then
    for n in 1..n_teams loop
      perform public.respond_captain_offer(pg_temp.pid(n), true);
    end loop;
    perform p1517_assert((select phase = 'draft' from public.draft_state),
      'all offers accepted and captains pre-seated');
  end if;
end;
$$;

select pg_temp.fixture(3, 12, '{}', false);
select public.respond_captain_offer(pg_temp.pid(1), true);
set role service_role;
select p1517_fails('P17TC', 'Captains are locked',
  'update public.teams set captain_person_id = null where captain_person_id is not null');
select p1517_fails('P17TC', 'restart-captains',
  'delete from public.people where name_key = ''player 1''');
reset role;
select public.respond_captain_offer(pg_temp.pid(2), true);
select public.respond_captain_offer(pg_temp.pid(3), true);
select p1517_fails('P17TC', 'wrong_phase', 'select public.draft_skip(pg_temp.turn_seq())');
select p1517_fails('P17TC', 'wrong_phase', 'select public.draft_auto_pick(pg_temp.turn_seq())');
select p1517_fails('P17TC', 'wrong_phase',
  'select public.draft_pick(pg_temp.pid(1), pg_temp.pid(4), pg_temp.turn_seq())');
select p1517_fails('P17TC', 'Captains are locked',
  'update public.teams set captain_person_id = null where captain_person_id is not null');
select p1517_fails('P17TC', 'Teams are locked',
  'insert into public.teams (join_code, color) values (''LATE'', ''#123456'')');

do $$
declare
  before_order uuid[];
  started jsonb;
  shuffled uuid[];
  n int;
begin
  select array_agg(team_id order by team_id) into before_order from public.draft_order;
  started := public.start_draft();
  select array_agg(team_id order by ordinal) into shuffled from public.draft_order;
  perform p1517_assert(started->>'status' = 'started' and (started->>'pool')::int = 12
    and (started->>'currentPickIndex')::int = 0
    and (started->>'currentTeamId')::uuid = shuffled[1]
    and started->'draftOrder' = to_jsonb(shuffled),
    'start exposes the shuffled order and parks the first turn');
  perform p1517_assert((select array_agg(team_id order by team_id) from public.draft_order) = before_order
    and (select array_agg(ordinal order by ordinal) from public.draft_order) = array[1,2,3]
    and (select count(*) from public.draft_order d join public.teams t on t.id = d.team_id
      join public.people p on p.id = t.captain_person_id and p.team_id = d.team_id) = 3,
    'the persisted permutation preserves every captain seat');
  perform p1517_assert(public.start_draft()->>'status' = 'already_started'
    and (select array_agg(team_id order by ordinal) from public.draft_order) = shuffled,
    'retry does not reshuffle or recapture');

  insert into public.people (id, name, name_key) values (pg_temp.pid(99), 'Late', 'late');
  perform p1517_fails('P17TC', 'not_in_pool', 'select pg_temp.pick(99)');
  perform p1517_fails('P17TC', 'captains are not draftable', 'select pg_temp.pick(1)');
  perform p1517_fails('P17TC', 'not_turn',
    'select public.draft_pick(pg_temp.captain(2), pg_temp.pid(4), pg_temp.turn_seq())');
  perform p1517_assert(public.draft_auto_pick(pg_temp.turn_seq())->>'personId' = pg_temp.pid(4)::text,
    'auto-pick selects the first legal player by join order');
  perform p1517_fails('P17TC', 'already_drafted', 'select pg_temp.pick(4)');
  for n in 5..15 loop
    perform p1517_assert(pg_temp.pick(n)->>'status' = 'picked', 'snake pick ' || n);
  end loop;
  perform p1517_assert((select array_agg(d.ordinal order by l.seq)
    from public.draft_log l join public.draft_order d using (cycle, team_id)
    join public.draft_pool dp using (cycle, person_id)) = array[1,2,3,3,2,1,1,2,3,3,2,1],
    'persisted pick order follows the snake');
  perform p1517_assert((select count(*) from public.draft_team_sizes(1) where size = 5) = 3
    and (select count(*) from public.draft_pool) = 12
    and (select team_id is null from public.people where id = pg_temp.pid(99))
    and (select phase = 'complete' and current_team_id is null from public.draft_state)
    and (select count(*) from public.draft_log where action = 'complete') = 1,
    'capacity five, no late-joiner blockage, and one logged completion');
end;
$$;

select p1517_fails('P17TC', 'wrong_phase', 'select public.draft_skip(pg_temp.turn_seq())');
select p1517_fails('P17TC', 'wrong_phase', 'select public.start_draft()');

select pg_temp.fixture(2, 6, array[3,4,5,6]);
select public.start_draft();
select pg_temp.pick(3);
select pg_temp.pick(7);
select p1517_assert(public.draft_pick_error(1, pg_temp.team(1), pg_temp.pid(4))
    like 'flagged_spread:%', 'doubling blocked while the other team can legally receive');
select pg_temp.pick(8);
select p1517_assert((select current_pick_index = 5 and current_team_id = pg_temp.team(2)
    from public.draft_state)
  and (select count(*) from public.draft_log where actor = 'system' and action = 'auto') = 2,
  'two spread-blocked turns are automatically skipped');
update public.draft_state set current_team_id = pg_temp.team(1) where cycle = 1;
select p1517_fails('P17TC', 'flagged_spread', 'select pg_temp.pick(4)');
select p1517_fails('P17TC', 'no_legal_pick', 'select public.draft_auto_pick(pg_temp.turn_seq())');
update public.draft_state set current_team_id = pg_temp.team(2) where cycle = 1;
select pg_temp.pick(4);
select p1517_assert((select current_pick_index = 7 and current_team_id = pg_temp.team(1)
    from public.draft_state)
  and public.draft_pick_error(1, pg_temp.team(2), pg_temp.pid(5)) like 'full:%',
  'the newly flagged team is full at four and its turn is skipped');
select pg_temp.pick(5);
select pg_temp.pick(6);
select p1517_assert((select count(*) from public.draft_team_sizes(1) where size = 4 and small) = 2
  and (select phase = 'complete' from public.draft_state), 'pigeonhole doubles only once forced');

select pg_temp.fixture(4, 6, array[5,6,7,8,9,10]);
select public.start_draft();
do $$
declare
  n int;
begin
  for n in 1..4 loop
    perform public.draft_auto_pick(pg_temp.turn_seq());
  end loop;
  perform p1517_assert((select count(*) from public.draft_team_sizes(1) where small and size = 2) = 4,
    'ten people, six flagged: no team doubles before each has a flag');
  perform public.draft_auto_pick(pg_temp.turn_seq());
  perform p1517_assert(public.draft_auto_pick(pg_temp.turn_seq())->>'phase' = 'complete',
    'the extra two flags can double when forced');
end;
$$;

select pg_temp.fixture(2, 11);
select p1517_fails('P17TC', 'would_strand', 'select public.start_draft()');
select p1517_assert((select started_at is null from public.draft_state)
  and not exists (select 1 from public.draft_pool), 'failed start leaves snapshot unlocked');
select pg_temp.fixture(2, 7, array[3,4,5,6,7,8,9]);
select p1517_fails('P17TC', 'would_strand', 'select public.start_draft()');

select pg_temp.fixture(3, 9);
delete from public.draft_order where ordinal = 3;
select p1517_fails('P17TC', 'would_strand', 'select public.start_draft()');
select p1517_assert((select count(*) from public.teams) = 3
  and (select count(*) from public.draft_team_sizes(1)) = 2,
  'an unordered team never contributes capacity');

select pg_temp.fixture(2, 7);
update public.people set team_id = pg_temp.team(1)
  where id in (pg_temp.pid(5), pg_temp.pid(6));
update public.people set team_id = pg_temp.team(2)
  where id in (pg_temp.pid(7), pg_temp.pid(8), pg_temp.pid(9));
update public.people set small_team = true where id = pg_temp.pid(3);
select public.start_draft();
select p1517_assert((select small_team from public.draft_pool where person_id = pg_temp.pid(3)),
  'the pre-start flag edit was captured');
set role service_role;
select p1517_fails('P17TC', 'Small-team flags are locked',
  'update public.people set small_team = false where name_key = ''player 3''');
select p1517_fails('P17TC', 'restart-captains',
  'delete from public.people where name_key = ''player 3''');
select p1517_fails('P17TC', 'Captains are locked',
  'update public.teams set captain_person_id = null where captain_person_id is not null');
reset role;
alter table public.people disable trigger guard_draft_participants;
update public.people set small_team = false where id = pg_temp.pid(3);
alter table public.people enable trigger guard_draft_participants;
select p1517_assert(public.draft_pick_error(1,
    (select team_id from public.people where id = pg_temp.pid(1)), pg_temp.pid(4))
  like 'would_strand:%', 'taking the final flaggable seat would strand the frozen flagged player');
select p1517_assert(public.draft_pick_error(1,
    (select team_id from public.people where id = pg_temp.pid(2)), pg_temp.pid(3))
  like 'full:%', 'live flag changes cannot open a flagged pick at size four');
do $$
declare
  a uuid := (select team_id from public.people where id = pg_temp.pid(1));
begin
  update public.draft_state set current_team_id = a,
    current_pick_index = (select ordinal - 1 from public.draft_order where team_id = a);
  perform p1517_fails('P17TC', 'would_strand', 'select pg_temp.pick(4)');
  perform p1517_assert(public.draft_auto_pick(pg_temp.turn_seq())->>'personId' = pg_temp.pid(3)::text,
    'auto and manual share the frozen legality check');
  perform p1517_fails('P17TC', 'restart-captains',
    'delete from public.people where name_key = ''player 4''');
  perform p1517_assert((select phase = 'draft' from public.draft_state)
    and public.start_draft()->>'pool' = '1', 'the final pool row cannot disappear or reopen the draft');
  perform p1517_assert(pg_temp.pick(4)->>'phase' = 'complete', 'feasible continuation completes');
end;
$$;

select pg_temp.fixture(2, 7, array[1]);
select public.start_draft();
select p1517_assert((select initial_small_team from public.draft_order
  where team_id = (select team_id from public.people where id = pg_temp.pid(1))),
  'a flagged captain is frozen into their team snapshot');
do $$
declare
  n int;
  old_seq bigint := pg_temp.turn_seq();
begin
  perform p1517_assert(public.draft_skip(old_seq)->>'status' = 'skipped', 'host skip is accepted');
  perform p1517_assert(exists (select 1 from public.draft_log where action = 'skip' and actor = 'host'),
    'host skip is logged');
  for n in 1..7 loop
    perform public.draft_auto_pick(pg_temp.turn_seq());
  end loop;
  perform p1517_assert((select count(*) from public.draft_team_sizes(1)
      where (small and size = 4) or (not small and size = 5)) = 2,
    'the flagged captain counts toward capacity four');
  perform public.restart_captains();
  perform p1517_assert(pg_temp.turn_seq() > old_seq and not exists (select 1 from public.draft_pool)
    and not exists (select 1 from public.draft_log), 'restart clears the chain without reusing tokens');
end;
$$;

select pg_temp.fixture(1, 0);
select p1517_assert(public.start_draft()->>'phase' = 'complete',
  'an intentionally empty locked pool completes at start');

-- ---------------------------------------------------------------------------
-- P-1573: roster capacity for team-count changes. host-op asks
-- team_count_error(target) BEFORE a resize clears onboarding, so a count
-- that cannot seat the roster is refused instead of stranding the draft.
-- ---------------------------------------------------------------------------
select public.reset_game('{"teams":[{"join_code":"CAPA","color":"#a61b1b"},{"join_code":"CAPB","color":"#1e4e36"}]}');
select p1517_assert(public.team_count_error(1) is null, 'an empty roster fits any team count');
select p1517_assert(public.team_count_error(0) is null,
  'an empty roster fits even a zero-team target');
insert into public.people (name, name_key) values ('Cap solo', 'cap solo');
select p1517_assert(public.team_count_error(0)
  = '1 player (0 small-team) need at least 1 team — 0 would seat at most 0',
  'a one-player roster refuses zero teams with singular wording');
delete from public.people where name_key = 'cap solo';
insert into public.people (name, name_key, small_team)
  select 'Cap player ' || i, 'cap player ' || i, false from generate_series(1, 10) i;
select p1517_assert(public.team_count_error(2) is null,
  '10 players fit 2 teams at 5 seats each');
select p1517_assert(public.team_count_error(0)
  = '10 players (0 small-team) need at least 2 teams — 0 would seat at most 0',
  'zero teams cannot hold a non-empty pool');
select p1517_assert(public.team_count_error(1)
  = '10 players (0 small-team) need at least 2 teams — 1 would seat at most 5',
  '1 team cannot seat 10 players and says why');
update public.people set small_team = true
  where name_key in ('cap player 1', 'cap player 2', 'cap player 3', 'cap player 4');
select p1517_assert(public.team_count_error(2)
  = '10 players (4 small-team) need at least 3 teams — 2 would seat at most 9',
  'one converted team costs its 5th seat, so 2 teams no longer fit');
select p1517_assert(public.team_count_error(3) is null, '3 teams seat the flagged roster');
update public.people set small_team = true where not small_team;
delete from public.people where name_key = 'cap player 10';
select p1517_assert(public.team_count_error(2)
  = '9 players (9 small-team) need at least 3 teams — 2 would seat at most 8',
  'flags that cannot spread inside the target are counted, never assumed');
select p1517_assert(public.team_count_error(3) is null, '3 small teams seat nine flagged players');
select p1517_assert(not has_function_privilege('anon', 'public.team_count_error(int)', 'execute')
  and has_function_privilege('service_role', 'public.team_count_error(int)', 'execute'),
  'capacity stays a host-op read');

-- The fixture the run-sql.sh draft race depends on: 2 teams, one accepted
-- captain, one pending offer on player 2.
select pg_temp.fixture(2, 4, '{}', false);
select public.respond_captain_offer(pg_temp.pid(1), true);

\echo 'draft.sql: ALL ASSERTIONS PASSED'
