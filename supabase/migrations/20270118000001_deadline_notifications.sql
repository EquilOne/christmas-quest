-- P-1619: deadline and decay pushes, not just the return reminder.
--
-- The only clock notification used to be the return reminder: per team, the
-- return-task copy, retired by an approved return. A team that is not chasing
-- the return never hears that its points are falling, and every game needs the
-- generic deadline beats. This migration adds three game-wide notices plus a
-- shared "the clock stopped" notice, all on the path the 10 second quest-push
-- cron already drives through refresh_game_notifications():
--
--   deadline:<game_start>:soft-warning   full value until the soft limit
--   deadline:<game_start>:soft           decay is now running
--   deadline:<game_start>:hard-warning   last minutes before the hard stop
--   game-end:<game_start>                submissions closed (existing key)
--
-- Each row is keyed on event_key and inserted with `on conflict do nothing`,
-- so the 10 second refresher cannot duplicate one, and the same key holds
-- across the end-of-game boundary (the clock-driven insert and the ended_at
-- trigger both emit game-end:<game_start>, whichever lands first wins).
-- The key carries game_start: a restart is a new game, gets fresh keys, and
-- the game_start trigger already deletes the previous game's rows.
--
-- Copy is decay language only. The return reminder below stays the single
-- place that tells a team to head back with the return task, so a team that
-- already returned gets the generic notices without being told twice
-- (recorded decision on P-1619: keep both, clearly distinct).
--
-- Windows close behind the clock: a refresher that was down through a whole
-- window skips that notice instead of announcing a deadline that has already
-- passed, the same rule the Frostbyte reminders (P-1608) use. Copy mirrors
-- their phrasing so the feed and the lockscreen say the same thing.
--
-- No decay milestone: decay is continuous, so a "points fell below N" alert
-- would need a per team, per task key and would land several pushes in one
-- 10 second cycle. Skipped deliberately (recorded on P-1619).
--
-- Not delivered: a test game has no limits, no decay and no closed window, so
-- the generic deadline notices are skipped there. Frostbyte (`narrator_posts`)
-- already emits a notification event the sender claims, so its pushes need no
-- wiring here.

-- The clock-stopped notice, shared by the refresher (hard stop) and the
-- ended_at trigger (the host ends early). Both land on the same key, so the
-- first one wins and neither can fire twice. NULL game_start (a game that
-- never started) queues nothing.
create or replace function public.queue_game_end_notification()
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  gs public.game_state;
  stop_at timestamptz;
  elapsed_min int;
  has_return boolean;
begin
  select * into gs from public.game_state where id = 1;
  if gs.game_start is null then return; end if;

  stop_at := coalesce(gs.ended_at, clock_timestamp());
  elapsed_min := greatest(0, round(extract(epoch from (stop_at - gs.game_start)) / 60)::int);
  has_return := exists (select 1 from public.tasks where is_return);

  insert into public.notification_events (event_key, kind, title, body, route)
  values (
    'game-end:' || gs.game_start,
    'game-clock',
    'Submissions closed',
    'The clock stopped at minute ' || elapsed_min || '. No more entries count.'
      || case when has_return then ' The return-to-start late penalty is now frozen.' else '' end,
    'scoreboard')
  on conflict (event_key) do nothing;
end;
$$;

revoke all on function public.queue_game_end_notification() from public, anon, authenticated;

-- The ended_at branch hands its notice to the shared function so early end and
-- hard stop carry the same copy. Patched in place: the rest of the trigger
-- function is untouched, and a drifted anchor fails the migration loudly.
do $$
declare
  def text;
  anchor constant text := $a$
      insert into public.notification_events (event_key, kind, title, body, route)
      values ('game-end:' || new.game_start, 'game-clock', 'The game has ended',
        'Check the final standings.', 'scoreboard')
      on conflict (event_key) do nothing;$a$;
  replacement constant text := $a$
      perform public.queue_game_end_notification();$a$;
begin
  def := pg_get_functiondef('public.record_game_notification()'::regprocedure);
  if strpos(def, replacement) > 0 then
    return;
  end if;
  if strpos(def, anchor) = 0 then
    raise exception 'P-1619: record_game_notification drifted — the game-end insert was not found';
  end if;
  execute replace(def, anchor, replacement);
end $$;

create or replace function public.refresh_game_notifications()
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  gs public.game_state;
  ds public.draft_state;
  observed_at timestamptz := clock_timestamp();
  soft_at timestamptz;
  hard_at timestamptz;
begin
  select * into gs from public.game_state where id = 1 for share;
  select * into ds from public.draft_state order by cycle desc limit 1;
  if ds.phase = 'offers' then
    insert into public.notification_events (event_key, kind, title, body, route, audience)
    select 'exhausted:' || ds.created_at, 'host-alert', 'Captain candidates exhausted',
      'Open Host setup to finish captain selection.', 'scoreboard', 'host'
    where not exists (
      select 1 from public.trivia_attempts a join public.people p on p.id = a.person_id
      where a.cycle = ds.cycle and a.rank is not null and p.team_id is null
        and not exists (select 1 from public.captain_offers o
          where o.cycle = ds.cycle and o.person_id = a.person_id))
    and (select count(*) from public.captain_offers where cycle = ds.cycle and status = 'pending')
      < (select count(*) from public.teams where captain_person_id is null)
    on conflict (event_key) do nothing;
  end if;

  if gs.game_start is null then return; end if;
  perform public.queue_vote_notifications();
  if gs.ended_at is not null then return; end if;
  soft_at := gs.game_start + make_interval(mins => gs.soft_limit_minutes);
  hard_at := gs.game_start + make_interval(mins => gs.hard_limit_minutes);

  -- P-1619: the generic deadline beats. Seated players only: the crowd in the
  -- pool is not submitting anything, and a test game has no clock to warn
  -- about.
  if not gs.test_mode then
    if observed_at >= hard_at then
      perform public.queue_game_end_notification();
    end if;
    if observed_at >= soft_at - interval '15 minutes' and observed_at < soft_at then
      insert into public.notification_events
        (event_key, kind, title, body, route, audience, expires_at)
      values ('deadline:' || gs.game_start || ':soft-warning', 'deadline-warning',
        'Full points end at minute ' || gs.soft_limit_minutes,
        'Approved tasks still score their full value until minute '
          || gs.soft_limit_minutes || ', then every point decays to zero at minute '
          || gs.hard_limit_minutes || '. Submit what you have now.',
        'tasks', 'seated', greatest(soft_at, observed_at + interval '5 minutes'))
      on conflict (event_key) do nothing;
    end if;
    if observed_at >= soft_at and observed_at < hard_at then
      insert into public.notification_events
        (event_key, kind, title, body, route, audience, expires_at)
      values ('deadline:' || gs.game_start || ':soft', 'decay-start',
        'Points are now decaying',
        'Past minute ' || gs.soft_limit_minutes
          || ', every approved task loses value minute by minute. It reaches zero at minute '
          || gs.hard_limit_minutes || ', then submissions close.',
        'scoreboard', 'seated', greatest(hard_at, observed_at + interval '5 minutes'))
      on conflict (event_key) do nothing;
    end if;
    if observed_at >= hard_at - interval '10 minutes' and observed_at < hard_at then
      insert into public.notification_events
        (event_key, kind, title, body, route, audience, expires_at)
      values ('deadline:' || gs.game_start || ':hard-warning', 'hard-warning',
        'Last 10 minutes',
        'The hard stop is minute ' || gs.hard_limit_minutes
          || ': entries submitted after that are rejected. Send what you have.',
        'tasks', 'seated', greatest(hard_at, observed_at + interval '5 minutes'))
      on conflict (event_key) do nothing;
    end if;
  end if;

  -- The return reminder keeps its per team scope and retires on an approved
  -- return; it never fires at or past the hard stop.
  if observed_at >= soft_at - interval '15 minutes'
    and observed_at < hard_at
    and exists (select 1 from public.tasks where is_return) then
    insert into public.notification_events
      (event_key, kind, title, body, route, team_id, sticky, expires_at)
    select 'clock:' || gs.game_start || ':' || t.id ||
        case when observed_at < soft_at then ':warning' else ':soft' end,
      'clock-warning',
      case when observed_at < soft_at then 'Return deadline approaching' else 'Return deadline reached' end,
      case when observed_at < soft_at then 'Head back to the start and complete the return task.'
        else 'Return to the start now to stop the late penalty.' end,
      'tasks', t.id, true, case when observed_at < soft_at then soft_at else hard_at end
    from public.teams t
    where not exists (
      select 1 from public.submissions s join public.tasks task on task.id = s.task_id
      where s.team_id = t.id and s.status = 'approved' and task.is_return
        and s.created_at >= gs.game_start)
    on conflict (event_key) do nothing;
  end if;
end;
$$;
