\set ON_ERROR_STOP on

begin;
select public.reset_game(test_game_setup(), true);

select p1517_assert(has_table_privilege('anon', 'public.notification_events', 'select')
  and not has_table_privilege('anon', 'public.notification_events', 'insert')
  and not has_table_privilege('anon', 'public.push_subscriptions', 'select')
  and not has_function_privilege('anon', 'public.claim_push_notifications()', 'execute'),
  'notification feed is read-only and the push endpoints and drain are private');

-- P-1550 (GH #40): host push authorization carries a server-side deadline
-- the dispatcher checks at send time (fail-closed when null).
select p1517_assert(exists (
  select 1 from information_schema.columns
  where table_schema = 'public' and table_name = 'push_subscriptions'
    and column_name = 'host_until'
    and is_nullable = 'YES'), 'host push carries a server-side deadline');

delete from public.teams where join_code in ('DFT1', 'DFT2');
insert into public.teams (id, join_code, color) values
  ('b1531000-0000-0000-0000-000000000001', 'NT01', '#aa0000'),
  ('b1531000-0000-0000-0000-000000000002', 'NT02', '#00aa00');
insert into public.people (id, name, name_key) values
  ('a1531000-0000-0000-0000-000000000001', 'Notification One', 'notification one'),
  ('a1531000-0000-0000-0000-000000000002', 'Notification Two', 'notification two');
insert into public.draft_state (cycle, team_count) values (1, 2);
select p1517_assert((select count(*) = 1 from public.notification_events
  where kind = 'phase-change' and audience = 'pool'), 'opening trivia alerts the pool');
update public.draft_state set phase = 'offers';
insert into public.captain_offers (cycle, person_id, rank, offered_at)
values (1, 'a1531000-0000-0000-0000-000000000001', 1, now() - interval '1 day');
select p1517_assert((select count(*) = 1 from public.notification_events
  where kind = 'captain-offer' and expires_at = 'infinity'
    and person_id = 'a1531000-0000-0000-0000-000000000001'),
  'the active captain alert targets only its recipient and preserves untimed offers');
update public.captain_offers set status = 'passed';
select p1517_assert((select count(*) = 0 from public.notification_events
  where kind = 'captain-offer' and expires_at > clock_timestamp()), 'passed offer is retired');
truncate public.draft_state, public.captain_offers;

update public.people set team_id = 'b1531000-0000-0000-0000-000000000001'
where name_key = 'notification one';
update public.people set team_id = 'b1531000-0000-0000-0000-000000000002'
where name_key = 'notification two';
update public.teams t set captain_person_id = p.id from public.people p where p.team_id = t.id;
insert into public.draft_state (cycle, phase, team_count, started_at, current_team_id)
values (1, 'draft', 2, now(), 'b1531000-0000-0000-0000-000000000001');
update public.draft_state set turn_seq = turn_seq + 1,
  current_team_id = 'b1531000-0000-0000-0000-000000000002';
select p1517_assert((select array_agg(person_id::text) = array['a1531000-0000-0000-0000-000000000002']
  from public.notification_events where kind = 'draft-turn' and expires_at > clock_timestamp()),
  'a new turn invalidates the previous captain’s alert');

insert into public.categories (name) values ('notification');
insert into public.tasks (id, title, category, difficulty, points, votable) values
  ('c1531000-0000-0000-0000-000000000001', 'Photo', 'notification', 'easy', 10, true);
update public.game_state set game_start = clock_timestamp() - interval '1 minute',
  soft_limit_minutes = 5, hard_limit_minutes = 10 where id = 1;
select public.refresh_game_notifications();
select public.refresh_game_notifications();
select p1517_assert((select count(*) = 2 from public.notification_events
  where kind = 'clock-warning' and sticky), 'clock warnings are recorded once for each team');

insert into public.submissions (id, task_id, team_id, person_id, person_name) values
  ('e1531000-0000-0000-0000-000000000001', 'c1531000-0000-0000-0000-000000000001',
    'b1531000-0000-0000-0000-000000000001', 'a1531000-0000-0000-0000-000000000001', 'Notification One');
select p1517_assert(not exists (select 1 from public.notification_events
  where kind in ('feed-post','vote-open')), 'no feed notification before evidence is ready');
insert into public.media (submission_id, type, storage_path) values
  ('e1531000-0000-0000-0000-000000000001', 'image', 'photo-one'),
  ('e1531000-0000-0000-0000-000000000001', 'image', 'photo-two');
select p1517_assert((select count(*) = 1 from public.notification_events where kind = 'feed-post'
  and exclude_person_id = 'a1531000-0000-0000-0000-000000000001' and not important),
  'additional media does not spam and a poster is excluded');
insert into public.submissions (id, task_id, team_id, person_id, person_name) values
  ('e1531000-0000-0000-0000-000000000002', 'c1531000-0000-0000-0000-000000000001',
    'b1531000-0000-0000-0000-000000000002', 'a1531000-0000-0000-0000-000000000002', 'Notification Two'),
  ('e1531000-0000-0000-0000-000000000003', (select id from public.tasks where is_return),
    'b1531000-0000-0000-0000-000000000002', 'a1531000-0000-0000-0000-000000000002', 'Notification Two');
insert into public.media (submission_id, type, storage_path)
values ('e1531000-0000-0000-0000-000000000002', 'video', 'video');
insert into public.submission_comments (submission_id, person_id, body)
values ('e1531000-0000-0000-0000-000000000001', 'a1531000-0000-0000-0000-000000000002', 'Nice!');
select public.refresh_game_notifications();
select p1517_assert((select count(*) = 1 from public.notification_events
  where kind = 'clock-warning' and expires_at > clock_timestamp()),
  'an approved return retires the returning team’s warning');
update public.game_state set ended_at = clock_timestamp() where id = 1;
select p1517_assert(not exists (select 1 from public.notification_events
  where kind = 'vote-open'), 'ending the game does not announce voting before the host opens it');
select public.open_votes();
select p1517_assert((select count(*) = 1 from public.notification_events
  where kind = 'vote-open' and audience = 'seated' and route = 'feed'
    and sticky and expires_at = 'infinity'), 'opening the ballot records one sticky Feed alert');
select public.open_votes();
select p1517_assert((select count(*) = 1 from public.notification_events
  where kind = 'vote-open' and audience = 'seated'),
  'opening again while it is open does not duplicate the alert');
update public.notification_events set created_at = created_at - interval '11 minutes',
  expires_at = expires_at - interval '11 minutes' where kind = 'vote-open';
select p1517_assert((select count(*) = 1 from public.notification_events
  where kind = 'vote-open' and created_at < clock_timestamp() - interval '10 minutes'
    and expires_at > clock_timestamp()), 'vote alert is still active after ten minutes');
select public.close_votes();
select public.refresh_game_notifications();
select p1517_assert((select count(*) = 1 and bool_and(expires_at <= clock_timestamp())
  from public.notification_events where kind = 'vote-open'), 'closing votes retires the existing alert');
select public.open_votes();
select p1517_assert((select count(*) = 2 and count(*) filter (where expires_at = 'infinity') = 1
  from public.notification_events where kind = 'vote-open'), 'reopening alerts only for the new round');
select public.close_votes();
select p1517_assert((select count(*) = 1 from public.notification_events
  where kind like 'comment-%' and team_id = 'b1531000-0000-0000-0000-000000000001'
    and exclude_person_id = 'a1531000-0000-0000-0000-000000000002'), 'comment alerts target the team');

insert into public.narrator_posts (tick, body) values (15, 'Frozen news.');
insert into public.bonuses (id, name, points, rule_type)
values ('d1531000-0000-0000-0000-000000000001', 'Extra credit', 5, 'manual');
insert into public.bonus_awards (bonus_id, team_id)
values ('d1531000-0000-0000-0000-000000000001', 'b1531000-0000-0000-0000-000000000002');
update public.game_state set ended_at = clock_timestamp() where id = 1;
select p1517_assert(
  exists (select 1 from public.notification_events where kind = 'frostbyte' and route = 'feed')
  and exists (select 1 from public.notification_events where kind = 'bonus-award' and route = 'scoreboard')
  and exists (select 1 from public.notification_events where kind = 'game-clock' and route = 'scoreboard')
  and not exists (select 1 from public.notification_events where kind = 'clock-warning' and expires_at > clock_timestamp()),
  'narration reaches Feed, bonuses and game end reach Scores, and warnings retire at end');

-- P-1550 (GH #38): the Frostbyte alert waits for content — an empty claim
-- announces nothing, filling it announces once, and editing content never
-- re-alerts.
delete from public.notification_events where kind = 'frostbyte';
insert into public.narrator_posts (tick, body) values (14, '');
select p1517_assert((select count(*) = 0 from public.notification_events
  where kind = 'frostbyte'), 'an empty narrator claim alerts no one');
update public.narrator_posts set body = 'Frozen news.' where tick = 14;
select p1517_assert((select count(*) = 1 from public.notification_events
  where kind = 'frostbyte'), 'a filled narrator body is announced once');
update public.narrator_posts set body = 'Frozen news. Still frosty.' where tick = 14;
select p1517_assert((select count(*) = 1 from public.notification_events
  where kind = 'frostbyte'), 'editing narrator content does not alert again');

-- P-1550 (GH #40): a new bug report alerts the host only.
insert into public.bug_reports (id, description, screen, request_hash)
values ('f1531000-0000-0000-0000-000000000001', 'Feed will not load', 'feed',
  decode(repeat('aa', 32), 'hex'));
select p1517_assert(exists (select 1 from public.notification_events
  where kind = 'host-alert' and title = 'New bug report'
    and route = 'scoreboard' and audience = 'host'),
  'a new bug report alerts the host');

set local role service_role;
select p1517_assert((select count(*) > 0 from public.claim_push_notifications()),
  'sender claims current events');
select p1517_assert((select count(*) = 0 from public.claim_push_notifications()),
  'claims do not send a second time');
reset role;

insert into public.push_subscriptions (endpoint, person_id, auth, p256dh)
values ('example-endpoint', 'a1531000-0000-0000-0000-000000000001', 'auth', 'key');

-- P-1608: event posts are keyed by kind + event_key instead of by tick, so a
-- reminder can only exist once per game while several lead changes can share
-- the reserved tick. Tick-keyed posts (interval, wrap-up, host test post) keep
-- their own unique index.
insert into public.narrator_posts (tick, kind, event_key, body, game_start)
values (-101, 'halfway', 'halfway', 'Halfway there.', '2026-12-23T18:00:00Z'),
  (-110, 'lead-change', 'lead:a:10', 'Reindeer take the lead.', '2026-12-23T18:00:00Z'),
  (-110, 'lead-change', 'lead:b:12', 'Elves take the lead.', '2026-12-23T18:00:00Z');
select p1517_assert(
  (select count(*) = 2 from public.narrator_posts where tick = -110),
  'event posts may share a reserved tick');

do $$
begin
  begin
    insert into public.narrator_posts (tick, kind, event_key, body, game_start)
    values (-101, 'halfway', 'halfway', 'Halfway again.', '2026-12-23T18:00:00Z');
    raise exception 'P-1608: a duplicate reminder was accepted';
  exception when unique_violation then null;
  end;
  begin
    insert into public.narrator_posts (tick, body, game_start)
    values (77, 'Tick 77.', '2026-12-23T18:00:00Z');
    insert into public.narrator_posts (tick, body, game_start)
    values (77, 'Tick 77 again.', '2026-12-23T18:00:00Z');
    raise exception 'P-1608: a duplicate interval tick was accepted';
  exception when unique_violation then null;
  end;
  begin
    insert into public.narrator_posts (tick, kind, body) values (78, 'nonsense', 'Not a kind.');
    raise exception 'P-1608: an unknown narrator kind was accepted';
  exception when check_violation then null;
  end;
end $$;

-- A clock restart is a new namespace: the same reminder key posts again.
insert into public.narrator_posts (tick, kind, event_key, body, game_start)
values (-101, 'halfway', 'halfway', 'Halfway there.', '2026-12-24T18:00:00Z');
select p1517_assert(
  (select count(*) = 2 from public.narrator_posts where event_key = 'halfway'),
  'a new game may post the same reminder key');

select p1517_assert(not has_function_privilege('anon',
    'public.post_frostbyte_reminder(timestamptz,text,integer,text)', 'execute')
  and not has_function_privilege('anon',
    'public.publish_frostbyte_claim(uuid,text,integer)', 'execute'),
  'only the server publishes Frostbyte minutes');

set local role service_role;
select clock_timestamp() - interval '3 minutes 10 seconds' as frostbyte_start \gset
insert into public.narrator_posts (tick, game_start, body) values (3, :'frostbyte_start', '')
returning id as interval_claim \gset
select p1517_assert(not public.publish_frostbyte_claim(:'interval_claim', 'Too late.', 2),
  'a claim cannot spill into the next minute');
select p1517_assert(public.publish_frostbyte_claim(:'interval_claim', 'Standings.', 3),
  'one claim can publish in the current minute');

insert into public.narrator_posts (tick, game_start, kind, event_key, body)
  values (-101, :'frostbyte_start', 'halfway', 'halfway', '');
do $$
begin
  perform public.publish_frostbyte_claim(
    (select id from public.narrator_posts where tick = -101 and body = ''), 'Halfway.', 3);
  raise exception 'two unrelated claims published in the same minute';
exception when unique_violation then null;
end $$;

select public.post_frostbyte_reminder(:'frostbyte_start', 'soft-warning', -102, 'Soft warning.');
select public.post_frostbyte_reminder(:'frostbyte_start', 'hard-warning', -103, 'Hard warning.');
select public.post_frostbyte_reminder(:'frostbyte_start', 'game-end', -104, 'Game ended.');
select public.post_frostbyte_reminder(:'frostbyte_start', 'game-end', -104, 'Game ended again.');
select p1517_assert((select count(*) = 1
    and min(body) = E'Game ended.\n\nHard warning.\n\nSoft warning.\n\nStandings.'
  from public.narrator_posts where game_start = :'frostbyte_start' and body <> ''),
  'late or simultaneous reminders lead the same card, without dropping copy or duplicating it');
reset role;

-- P-1619: generic deadline and decay pushes. Each beat fires once per game,
-- never before the start, and a team that already returned still gets the
-- generic notices without a second return instruction.
delete from public.notification_events
where kind in ('deadline-warning', 'decay-start', 'hard-warning', 'game-clock', 'clock-warning');

-- A game that never started queues nothing.
update public.game_state set game_start = null, ended_at = null where id = 1;
select public.refresh_game_notifications();
select p1517_assert(not exists (select 1 from public.notification_events
  where kind in ('deadline-warning', 'decay-start', 'hard-warning')
    or (kind = 'game-clock' and title = 'Submissions closed')),
  'no deadline push before the game starts');

-- 50 minutes into a 60/90 game: the soft warning, once, for seated players.
update public.game_state
  set game_start = clock_timestamp() - interval '50 minutes',
    soft_limit_minutes = 60, hard_limit_minutes = 90
where id = 1;
select public.refresh_game_notifications();
select public.refresh_game_notifications();
select p1517_assert(
  (select count(*) = 1 from public.notification_events
    where kind = 'deadline-warning' and audience = 'seated' and important
      and route = 'tasks' and title = 'Full points end at minute 60'),
  'the soft warning is one important tasks notice for seated players');
select p1517_assert(not exists (select 1 from public.notification_events
  where kind in ('decay-start', 'hard-warning')), 'nothing decays before the soft limit');
select p1517_assert(
  (select count(*) = 1 from public.notification_events
    where kind = 'clock-warning' and team_id = 'b1531000-0000-0000-0000-000000000001'),
  'the team still owing the return keeps the return reminder');
select p1517_assert(
  not exists (select 1 from public.notification_events
    where kind = 'clock-warning' and team_id = 'b1531000-0000-0000-0000-000000000002')
  and (select body not ilike '%return%' from public.notification_events
    where kind = 'deadline-warning'),
  'the team that already returned gets no second return instruction');

-- Past the soft limit: one decay notice, and the closed warning window is
-- skipped rather than announced late.
update public.game_state set game_start = clock_timestamp() - interval '65 minutes' where id = 1;
select public.refresh_game_notifications();
select public.refresh_game_notifications();
select p1517_assert(
  (select count(*) = 1 from public.notification_events
    where kind = 'decay-start' and audience = 'seated' and important
      and route = 'scoreboard' and title = 'Points are now decaying'),
  'the decay notice fires once when the soft limit passes');
select p1517_assert(not exists (select 1 from public.notification_events
  where kind = 'deadline-warning'), 'a passed soft-warning window is skipped');

-- The last ten minutes.
update public.game_state set game_start = clock_timestamp() - interval '85 minutes' where id = 1;
set local role service_role;
select public.refresh_game_notifications();
select public.refresh_game_notifications();
reset role;
select p1517_assert((select ended_at is null from public.game_state where id = 1),
  'refresh before the hard limit keeps the game running');
select p1517_assert(
  (select count(*) = 1 from public.notification_events
    where kind = 'hard-warning' and audience = 'seated' and important
      and title = 'Last 10 minutes'),
  'the hard warning fires once in the last ten minutes');

select p1517_fails('P17VO', 'after the game ends', $f$select public.open_votes()$f$);

update public.game_state set game_start = clock_timestamp() - interval '95 minutes' where id = 1;
set local role anon;
select public.refresh_game_notifications();
reset role;
select p1517_assert((select ended_at is null from public.game_state where id = 1)
  and not exists (select 1 from public.notification_events where event_key like 'game-end:%'),
  'the browser refresh neither ends the game nor announces an end');

set local role service_role;
select public.refresh_game_notifications();
reset role;
select p1517_assert(
  (select ended_at = game_start + make_interval(mins => hard_limit_minutes)
    from public.game_state where id = 1),
  'the first service refresh ends the game at the exact hard limit');
select ctid as ended_row from public.game_state where id = 1 \gset

set local role service_role;
select public.refresh_game_notifications();
reset role;
select p1517_assert((select ctid = :'ended_row'::tid from public.game_state where id = 1),
  'a second service refresh does not rewrite the end');
select p1517_assert(
  (select count(*) = 1 from public.notification_events
    where kind = 'game-clock' and route = 'scoreboard' and title = 'Submissions closed'
      and body like 'The clock stopped at minute 90.%return-to-start late penalty is now frozen%'
      and event_key = 'game-end:' || (select game_start from public.game_state)),
  'auto-end queues one closed notice with the hard limit and frozen return penalty');

set local role service_role;
select public.open_votes();
reset role;
select p1517_assert((select votes_open_at is not null from public.game_state where id = 1)
  and exists (select 1 from public.notification_events where kind = 'vote-open'),
  'voting can open after the clock auto-ends');
select public.close_votes();

update public.game_state
  set game_start = clock_timestamp() - interval '95 minutes', ended_at = null
where id = 1;
update public.game_state set ended_at = game_start + interval '80 minutes' where id = 1;
set local role service_role;
select public.refresh_game_notifications();
reset role;
select p1517_assert(
  (select ended_at = game_start + interval '80 minutes' from public.game_state where id = 1),
  'service refresh preserves an early host end even after the hard limit');

-- A test game has no limits: no deadline, decay, or closed notice is invented.
update public.game_state
  set game_start = clock_timestamp() - interval '200 minutes',
    ended_at = null, test_mode = true
where id = 1;
set local role service_role;
select public.refresh_game_notifications();
reset role;
select p1517_assert((select ended_at is null from public.game_state where id = 1)
  and not exists (select 1 from public.notification_events
  where kind in ('deadline-warning', 'decay-start', 'hard-warning')
    or (kind = 'game-clock' and title = 'Submissions closed')),
  'test mode remains untimed and gets no deadline or closed push');

select public.reset_game(test_game_setup(), true);
select p1517_assert(not exists (select 1 from public.push_subscriptions)
  and not exists (select 1 from public.notification_events),
  'full game reset clears subscriptions and queued alerts');
rollback;
