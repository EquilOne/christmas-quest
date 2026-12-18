\set ON_ERROR_STOP on

begin;
select public.reset_game($json$
  {"teams":[{"join_code":"TST1","color":"#aa0000"},{"join_code":"TST2","color":"#00aa00"}],
   "categories":["challenges"],
   "tasks":[
     {"title":"Photo","category":"challenges","difficulty":"easy","points":10,"votable":true},
     {"title":"Return","category":"challenges","difficulty":"easy","points":10,"is_return":true}]}
$json$, true);

do $$
declare
  photo uuid := (select id from public.tasks where title = 'Photo');
  return_task uuid := (select id from public.tasks where title = 'Return');
  red uuid := (select id from public.teams where join_code = 'TST1');
  green uuid := (select id from public.teams where join_code = 'TST2');
  alice uuid;
  ben uuid;
  first_entry uuid;
  late_entry uuid;
  ballot uuid;
  judged uuid;
  return_entry uuid := gen_random_uuid();
  started timestamptz := now() - interval '120 minutes';
  submit text;
begin
  insert into public.people (name, name_key, team_id) values ('Alice', 'alice', red) returning id into alice;
  insert into public.people (name, name_key, team_id) values ('Ben', 'ben', green) returning id into ben;
  insert into public.bonuses (name, rule_type, points, config)
    values ('Best photo', 'vote', 10, jsonb_build_object('task_id', photo)) returning id into ballot;
  insert into public.bonuses (name, rule_type, points, config)
    values ('Judged photo', 'vote', 5, jsonb_build_object('task_id', photo, 'judged', true)) returning id into judged;

  update public.game_state set game_start = started where id = 1;
  submit := format('insert into public.submissions (task_id, team_id, person_id, person_name)
    values (%L, %L, %L, %L)', photo, green, ben, 'Ben');
  perform p1517_fails('P0001', '90-minute hard stop', submit);
  perform public.host_clock_reset(false, true);

  update public.game_state set game_start = started, test_mode = true,
    start_lat = 32.78, start_lng = -96.80 where id = 1;
  perform p1517_fails('P0001', 'locked once the game starts',
    'update public.game_state set test_mode = false where id = 1');
  execute submit || ' returning id' into late_entry;
  insert into public.submissions (task_id, team_id, person_id, person_name)
    values (photo, red, alice, 'Alice') returning id into first_entry;
  update public.submissions set created_at = started + interval '1 minute' where id = first_entry;
  perform p1517_assert(public.prepare_evidence(return_entry, return_task, alice, 32.79, -96.80) = 'ok',
    'test mode permits a late return upload');
  insert into storage.objects (bucket_id, name)
    values ('images', 'evidence/' || return_entry || '/photo.jpg');
  perform p1517_assert((select status = 'flagged' from public.submissions where id = return_entry),
    'test mode still enforces return GPS');

  perform public.cast_bonus_vote(ballot, late_entry, alice);
  perform p1517_assert(public.record_awards(jsonb_build_array(jsonb_build_object(
    'bonusId', judged, 'teamId', green, 'submissionId', late_entry)), false) = 1,
    'test mode allows judged awards on late entries');
  update public.game_state set ended_at = now() where id = 1;
  perform p1517_fails('P0001', 'The game has ended', submit);
  perform p1517_assert(public.close_vote(ballot, 1) ->> 'submissionId' = late_entry::text,
    'test mode counts a vote for an entry past hard but at or before game end');
  update public.game_state set results_finalised_at = clock_timestamp() where id = 1;
  perform p1517_assert(public.export_game_results() -> 'game' -> 'test_mode' = 'true'::jsonb,
    'the archive includes test_mode');

  perform public.reopen_vote(ballot, 1);
  update public.game_state set ended_at = now() - interval '1 second' where id = 1;
  -- The late entry is now past the end, so the ballot for it cannot pay: the
  -- P-1529 single-entry rule awards the one entry still inside the window.
  perform p1517_assert(public.close_vote(ballot, 2) ->> 'submissionId' = first_entry::text,
    'test mode still excludes entries after game end');

  perform public.host_clock_reset(false, true);
  perform p1517_assert((select not test_mode from public.game_state where id = 1),
    'clock reset turns off test mode');
  update public.game_state set game_start = started, ended_at = now() where id = 1;
  perform public.reopen_vote(ballot, 2);
  perform p1517_assert(public.close_vote(ballot, 3) ->> 'submissionId' = first_entry::text,
    'timed mode does not count a vote for the same late entry');

  perform public.host_game_restart(true, 32.78, -96.80, null, p_test_mode => true);
  perform p1517_assert((select test_mode from public.game_state where id = 1),
    'a restart accepts an explicit test mode for the new game');
  update public.game_state set ended_at = clock_timestamp() where id = 1;
  perform public.host_game_restart(true, 32.78, -96.80, null);
  perform p1517_assert((select not test_mode from public.game_state where id = 1),
    'a restart does not inherit test mode');

  perform public.host_clock_reset(true, true);
  update public.game_state set test_mode = true where id = 1;
  perform public.reset_game(test_game_setup(), true);
  perform p1517_assert((select not test_mode from public.game_state where id = 1),
    'full reset clears test mode even before the clock starts');
end $$;

rollback;
\echo test-mode.sql: ALL ASSERTIONS PASSED
