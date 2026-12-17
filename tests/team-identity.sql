\set ON_ERROR_STOP on

select p1517_assert(has_column_privilege('anon', 'public.teams', 'mascot_key', 'select')
  and not has_function_privilege('anon', 'public.update_team_identity(uuid, uuid, text, text, text)', 'execute')
  and not has_function_privilege('authenticated', 'public.update_team_identity(uuid, uuid, text, text, text)', 'execute')
  and has_function_privilege('service_role', 'public.update_team_identity(uuid, uuid, text, text, text)', 'execute')
  and not has_function_privilege('anon', 'public.pickup_free_agent(uuid, uuid, uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.pickup_free_agent(uuid, uuid, uuid)', 'execute')
  and has_function_privilege('service_role', 'public.pickup_free_agent(uuid, uuid, uuid)', 'execute')
  and not has_function_privilege('anon', 'public.team_has_seat_for(uuid, boolean)', 'execute')
  and not has_function_privilege('authenticated', 'public.team_has_seat_for(uuid, boolean)', 'execute')
  and (select count(*) from pg_publication_tables
    where pubname = 'supabase_realtime' and tablename = 'teams') = 1,
  'team identity is public-read, realtime, and service-role only');

select p1517_assert((select pg_get_constraintdef(oid) like '%''team''%' from pg_constraint
  where conname = 'bug_reports_screen_check'), 'bug reports accept the team screen');

select public.reset_game(test_game_setup('{"teams":[{"join_code":"REDA","mascot_key":"Santa"},{"join_code":"REDB","mascot_key":"Santa"}]}'), true);
select p1517_assert((select array_agg(mascot_key order by join_code) from public.teams)
  = array['Santa', 'Santa'], 'reset_game stores seeded mascot keys and permits duplicates');
select public.reset_game(test_game_setup('{"teams":[{"join_code":"REDA","mascot_key":"Penguin"},{"join_code":"REDB","mascot_key":"Elf"}]}'), true);
select p1517_assert((select array_agg(mascot_key order by join_code) from public.teams)
  = array['Penguin', 'Elf'], 'reseed stores the new mascot keys');

create function pg_temp.pid(n int) returns uuid language sql immutable as $$
  select ('ee000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid
$$;

create function pg_temp.team_id(n int) returns uuid language sql as $$
  select id from public.teams order by join_code offset n - 1 limit 1
$$;

create function pg_temp.captain_id(n int) returns uuid language sql as $$
  select captain_person_id from public.teams where id = pg_temp.team_id(n)
$$;

create function pg_temp.fixture(n_teams int, pool int, flagged int[])
returns void language plpgsql as $$
begin
  perform public.reset_game(test_game_setup(jsonb_build_object('teams', (
    select jsonb_agg(jsonb_build_object('join_code', 'E' || lpad(i::text, 3, '0')))
    from generate_series(1, n_teams) i))), true);
  perform public.reset_trivia(jsonb_build_object('questions', (
    select jsonb_agg(jsonb_build_object('ordinal', i, 'prompt', 'Question ' || i,
      'options', jsonb_build_array('A', 'B'), 'answer', 'A') order by i)
    from generate_series(1, 12) i)));
  insert into public.people (id, name, name_key, created_at, small_team)
    select pg_temp.pid(i), 'Player ' || i, 'player ' || i,
      timestamptz '2026-12-23 10:00:00Z' + i * interval '1 second', i = any(flagged)
    from generate_series(1, n_teams + pool) i;
  perform public.start_trivia();
  insert into public.trivia_attempts
    (cycle, person_id, started_at, submitted_at, answers, score, elapsed_ms)
    select 1, pg_temp.pid(i), '2026-12-23 10:10:00Z', '2026-12-23 10:10:01Z', '{}', 8, i * 10
    from generate_series(1, n_teams) i;
  perform public.close_trivia();
  for n in 1..n_teams loop
    perform public.respond_captain_offer(pg_temp.pid(n), true);
  end loop;
  perform p1517_assert((select phase = 'draft' from public.draft_state), 'fixture reached the draft');
end;
$$;

create function pg_temp.complete_draft() returns void language plpgsql as $$
declare
  guard int := 0;
  seq bigint;
begin
  while (select phase from public.draft_state) <> 'complete' loop
    guard := guard + 1;
    if guard > 100 then raise exception 'draft did not complete'; end if;
    select turn_seq into seq from public.draft_state;
    perform public.draft_auto_pick(seq);
  end loop;
end;
$$;

select pg_temp.fixture(3, 10, '{5}');
select public.start_draft();
insert into public.people (id, name, name_key) values
  (pg_temp.pid(20), 'Late One', 'late one'),
  (pg_temp.pid(21), 'Late Two', 'late two'),
  (pg_temp.pid(22), 'Late Three', 'late three');

select p1517_fails('P17TC', 'wrong_phase',
  format('select public.pickup_free_agent(%L, %L, null)', pg_temp.captain_id(1), pg_temp.pid(20)));

select p1517_fails('P17AU', 'Only this team', format(
  'select public.update_team_identity(%L, %L, ''Nope'', ''Santa'', ''#a61b1b'')',
  pg_temp.team_id(1), pg_temp.captain_id(2)));
select p1517_fails('22023', 'name', format(
  'select public.update_team_identity(%L, null, ''   '', ''Santa'', ''#a61b1b'')', pg_temp.team_id(1)));
select p1517_fails('22023', 'name', format(
  'select public.update_team_identity(%L, null, %L, ''Santa'', ''#a61b1b'')', pg_temp.team_id(1), repeat('x', 41)));
select p1517_fails('22023', 'name', format(
  'select public.update_team_identity(%L, null, null, ''Santa'', ''#a61b1b'')', pg_temp.team_id(1)));
select p1517_fails('22023', 'mascot', format(
  'select public.update_team_identity(%L, null, ''Team'', ''Dragon'', ''#a61b1b'')', pg_temp.team_id(1)));
select p1517_fails('22023', 'mascot', format(
  'select public.update_team_identity(%L, null, ''Team'', null, ''#a61b1b'')', pg_temp.team_id(1)));
select p1517_fails('22023', 'color', format(
  'select public.update_team_identity(%L, null, ''Team'', ''Santa'', ''#000000'')', pg_temp.team_id(1)));
select p1517_fails('P0002', 'Team not found',
  'select public.update_team_identity(gen_random_uuid(), null, ''Team'', ''Santa'', ''#a61b1b'')');

select public.update_team_identity(pg_temp.team_id(1), pg_temp.captain_id(1), '  Rudolph Crew  ', 'Reindeer', '#A61B1B');
select p1517_assert((select name = 'Rudolph Crew' and mascot_key = 'Reindeer' and color = '#a61b1b'
  from public.teams where id = pg_temp.team_id(1)),
  'captain identity is trimmed, catalog-checked, and lowercased');
select public.update_team_identity(pg_temp.team_id(2), null, 'Vixen Squad', 'Snowman', '#9cc5dc');
select p1517_assert((select name = 'Vixen Squad' and mascot_key = 'Snowman' and color = '#9cc5dc'
  from public.teams where id = pg_temp.team_id(2)),
  'host identity writes without a captain');

select pg_temp.complete_draft();
select p1517_assert((select phase = 'complete' from public.draft_state)
  and (select count(*) from public.people where team_id is null) = 3,
  'draft completes with the late joiners still unassigned');

select p1517_assert(bool_and(
  public.team_has_seat_for(t.id, false) = (t.sz < case when t.sm then 4 else 5 end)
  and public.team_has_seat_for(t.id, true) = (not t.sm and t.sz < 4)),
  'seat caps are 5 or 4, and flagged players cannot double up')
from (
  select tm.id,
    (select count(*) from public.people p where p.team_id = tm.id) as sz,
    coalesce((select bool_or(p.small_team) from public.people p where p.team_id = tm.id), false) as sm
  from public.teams tm
) t;
select p1517_assert((select count(*) from public.people where small_team) = 1
  and (select team_id is not null from public.people where small_team),
  'the flagged person is seated, so one team runs at 4');

select p1517_fails('P17AU', 'Only a team captain', format(
  'select public.pickup_free_agent(%L, %L, null)', pg_temp.pid(4), pg_temp.pid(20)));
select p1517_fails('P17TC', 'already_seated', format(
  'select public.pickup_free_agent(%L, %L, null)', pg_temp.captain_id(1), pg_temp.pid(4)));
select p1517_fails('P0002', 'Person not found', format(
  'select public.pickup_free_agent(%L, gen_random_uuid(), null)', pg_temp.captain_id(1)));
select p1517_fails('P0002', 'Team not found', format(
  'select public.pickup_free_agent(null, %L, gen_random_uuid())', pg_temp.pid(20)));

select public.pickup_free_agent(null, pg_temp.pid(20), null);
select p1517_assert((select team_id is not null from public.people where id = pg_temp.pid(20)),
  'host seats a free agent on the team with room');
select p1517_assert(not exists (select 1 from public.teams tm where public.team_has_seat_for(tm.id, false)),
  'the single free seat is filled, so every team is at capacity');

select p1517_fails('P17TC', 'full', format(
  'select public.pickup_free_agent(%L, %L, null)', pg_temp.captain_id(1), pg_temp.pid(21)));
select p1517_fails('P17TC', 'full', format(
  'select public.pickup_free_agent(null, %L, %L)', pg_temp.pid(21), pg_temp.team_id(2)));
select p1517_fails('P17TC', 'full', format(
  'select public.pickup_free_agent(null, %L, null)', pg_temp.pid(21)));

do $$
declare
  t uuid;
  c uuid;
  r jsonb;
begin
  select team_id into t from public.people where id = pg_temp.pid(6);
  select captain_person_id into c from public.teams where id = t;
  delete from public.people where id = pg_temp.pid(6);
  r := public.pickup_free_agent(c, pg_temp.pid(21), null);
  perform p1517_assert((r->>'teamId')::uuid = t
    and (select team_id from public.people where id = pg_temp.pid(21)) = t,
    'a captain seats a free agent on their own team once a seat frees');
end;
$$;

update public.people set team_id = null where id = pg_temp.pid(7);
select p1517_fails('P17TC', 'in_draft_pool', format(
  'select public.pickup_free_agent(%L, %L, null)', pg_temp.captain_id(2), pg_temp.pid(7)));

select pg_temp.fixture(3, 10, '{5}');
select p1517_assert(not exists (select 1 from public.teams where mascot_key is not null)
  and not exists (select 1 from public.draft_pool), 'fixture reset clears identity and the pool snapshot');

-- P-1523 M2: free-agent caps, host placement and tie-breaks, draft_log invariant.
create function pg_temp.seat_sizes() returns void language plpgsql as $$
begin
  update public.people set team_id = null
    where id in (pg_temp.pid(4), pg_temp.pid(5), pg_temp.pid(6), pg_temp.pid(7), pg_temp.pid(8), pg_temp.pid(9));
  update public.people set team_id = pg_temp.team_id(1) where id = pg_temp.pid(4);
  update public.people set team_id = pg_temp.team_id(2) where id in (pg_temp.pid(5), pg_temp.pid(6));
  update public.people set team_id = pg_temp.team_id(3) where id in (pg_temp.pid(7), pg_temp.pid(8), pg_temp.pid(9));
end;
$$;

select pg_temp.fixture(3, 6, '{}');
select public.start_draft();
insert into public.people (id, name, name_key, small_team) values
  (pg_temp.pid(20), 'Small A', 'small a', true),
  (pg_temp.pid(21), 'Small B', 'small b', true),
  (pg_temp.pid(22), 'Plain', 'plain', false),
  (pg_temp.pid(23), 'Plain Two', 'plain two', false);
select pg_temp.complete_draft();
select pg_temp.seat_sizes();
select p1517_assert((select count(*) from public.people where team_id = pg_temp.team_id(3)) = 4
  and (select count(*) from public.people where team_id = pg_temp.team_id(2)) = 3
  and (select count(*) from public.people where team_id = pg_temp.team_id(1)) = 2,
  'seats are 2, 3, and 4 before the free-agent checks');
select p1517_fails('P17TC', 'full', format(
  'select public.pickup_free_agent(%L, %L, null)', pg_temp.captain_id(3), pg_temp.pid(20)));
select public.pickup_free_agent(pg_temp.captain_id(2), pg_temp.pid(20), null);
select p1517_assert((select team_id from public.people where id = pg_temp.pid(20)) = pg_temp.team_id(2),
  'a small free agent seats on the 3-member team (cap 4 leaves one seat)');
select p1517_fails('P17TC', 'full', format(
  'select public.pickup_free_agent(null, %L, %L)', pg_temp.pid(23), pg_temp.team_id(2)));
update public.people set team_id = null where id = pg_temp.pid(5);
select p1517_fails('P17TC', 'full', format(
  'select public.pickup_free_agent(null, %L, %L)', pg_temp.pid(21), pg_temp.team_id(2)));
select p1517_fails('P17TC', 'flagged_spread', format(
  'update public.people set team_id = %L where id = %L', pg_temp.team_id(2), pg_temp.pid(21)));
update public.people set team_id = pg_temp.team_id(1) where id = pg_temp.pid(20);
select p1517_assert((select small and size = 3 from public.draft_team_sizes(1)
    where team_id = pg_temp.team_id(1))
  and (select not small from public.draft_team_sizes(1) where team_id = pg_temp.team_id(2)),
  'moving the marked player moves the cap to the receiving team');
select public.pickup_free_agent(null, pg_temp.pid(23), pg_temp.team_id(2));
select public.pickup_free_agent(pg_temp.captain_id(3), pg_temp.pid(22), null);
select p1517_assert((select team_id from public.people where id = pg_temp.pid(22)) = pg_temp.team_id(3),
  'a plain free agent still fills a 4-member team to 5');

select pg_temp.fixture(2, 5, '{}');
update public.people set small_team = true where id = pg_temp.captain_id(1);
update public.people set team_id = pg_temp.team_id(1)
  where id in (pg_temp.pid(3), pg_temp.pid(4), pg_temp.pid(5));
select p1517_fails('P17TC', 'flagged_spread', format(
  'update public.people set small_team = true where id = %L', pg_temp.pid(3)));
select p1517_fails('P17TC', 'full', format(
  'update public.people set team_id = %L where id = %L', pg_temp.team_id(1), pg_temp.pid(6)));
update public.people set small_team = false where id = pg_temp.captain_id(1);
update public.people set team_id = pg_temp.team_id(1) where id = pg_temp.pid(6);
select p1517_assert((select not small and size = 5 from public.draft_team_sizes(1)
    where team_id = pg_temp.team_id(1)), 'clearing the flag restores the fifth seat');
select p1517_fails('P17TC', 'full', format(
  'update public.people set small_team = true where id = %L', pg_temp.pid(3)));

select pg_temp.fixture(3, 6, '{}');
select public.start_draft();
insert into public.people (id, name, name_key) values
  (pg_temp.pid(20), 'Host 1', 'host 1'), (pg_temp.pid(21), 'Host 2', 'host 2'),
  (pg_temp.pid(22), 'Host 3', 'host 3'), (pg_temp.pid(23), 'Host 4', 'host 4'),
  (pg_temp.pid(24), 'Host 5', 'host 5'), (pg_temp.pid(25), 'Host 6', 'host 6'),
  (pg_temp.pid(26), 'Host 7', 'host 7');
select pg_temp.complete_draft();
do $$
declare
  p uuid;
  q uuid;
  r uuid;
  expected uuid[];
  logs_before bigint;
  logs_after bigint;
begin
  select id into p from public.teams order by id desc limit 1;
  select id into q from public.teams order by id desc offset 1 limit 1;
  select id into r from public.teams order by id limit 1;
  update public.people set team_id = null
    where id in (pg_temp.pid(4), pg_temp.pid(5), pg_temp.pid(6), pg_temp.pid(7), pg_temp.pid(8), pg_temp.pid(9));
  update public.people set team_id = p where id = pg_temp.pid(4);
  update public.people set team_id = q where id in (pg_temp.pid(5), pg_temp.pid(6));
  update public.people set team_id = r where id in (pg_temp.pid(7), pg_temp.pid(8), pg_temp.pid(9));
  update public.teams set created_at = '2026-12-01T00:00:00Z' where id = p;
  update public.teams set created_at = '2026-12-02T00:00:00Z' where id = q;
  update public.teams set created_at = '2026-12-03T00:00:00Z' where id = r;
  expected := array[p, p, q, p, q, r];
  select count(*) into logs_before from public.draft_log;
  for i in 1..6 loop
    perform p1517_assert((public.pickup_free_agent(null, pg_temp.pid(19 + i), null)->>'teamId')::uuid = expected[i],
      format('host placement %s takes the fewest-member team, ties go to the earlier created_at', i));
  end loop;
  select count(*) into logs_after from public.draft_log;
  perform p1517_assert(logs_before > 0 and logs_after = logs_before,
    'free-agent pickups write no draft_log rows');
end;
$$;
select p1517_fails('P17TC', 'full', format('select public.pickup_free_agent(null, %L, null)', pg_temp.pid(26)));

select pg_temp.fixture(3, 6, '{}');
select public.start_draft();
insert into public.people (id, name, name_key) values
  (pg_temp.pid(20), 'Tie 1', 'tie 1'), (pg_temp.pid(21), 'Tie 2', 'tie 2'), (pg_temp.pid(22), 'Tie 3', 'tie 3');
select pg_temp.complete_draft();
update public.people set team_id = null
  where id in (pg_temp.pid(4), pg_temp.pid(5), pg_temp.pid(6), pg_temp.pid(7), pg_temp.pid(8), pg_temp.pid(9));
update public.people set team_id = pg_temp.team_id(1) where id in (pg_temp.pid(4), pg_temp.pid(5));
update public.people set team_id = pg_temp.team_id(2) where id in (pg_temp.pid(6), pg_temp.pid(7));
update public.people set team_id = pg_temp.team_id(3) where id in (pg_temp.pid(8), pg_temp.pid(9));
update public.teams set created_at = '2026-12-01T00:00:00Z';
do $$
declare
  ids uuid[];
begin
  select array_agg(id order by id) into ids from public.teams;
  perform p1517_assert((public.pickup_free_agent(null, pg_temp.pid(20), null)->>'teamId')::uuid = ids[1],
    'equal counts and created_at: the lowest team id takes the first free agent');
  perform p1517_assert((public.pickup_free_agent(null, pg_temp.pid(21), null)->>'teamId')::uuid = ids[2],
    'the next tie goes to the next lowest id');
  perform p1517_assert((public.pickup_free_agent(null, pg_temp.pid(22), null)->>'teamId')::uuid = ids[3],
    'the last team with the fewest members takes the last free agent');
end;
$$;
