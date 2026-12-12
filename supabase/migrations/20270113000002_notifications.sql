create table public.notification_events (
  id bigint generated always as identity primary key,
  event_key text unique,
  kind text not null,
  title text not null,
  body text not null,
  route text not null check (route in ('tasks', 'draft', 'team', 'feed', 'scoreboard')),
  audience text not null default 'all' check (audience in ('all', 'pool', 'seated', 'host')),
  person_id uuid,
  team_id uuid,
  exclude_person_id uuid,
  important boolean not null default true,
  sticky boolean not null default false,
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default clock_timestamp() + interval '5 minutes',
  push_claimed boolean not null default false
);

create table public.push_subscriptions (
  endpoint text primary key,
  person_id uuid not null references public.people(id) on delete cascade,
  p256dh text not null,
  auth text not null,
  level text not null default 'important' check (level in ('all', 'important')),
  is_host boolean not null default false
);

alter table public.notification_events enable row level security;
alter table public.push_subscriptions enable row level security;
revoke all on public.notification_events, public.push_subscriptions from public, anon, authenticated;
grant select on public.notification_events to anon, authenticated;
grant select, insert, update, delete on public.push_subscriptions to service_role;
create policy "public read notification events" on public.notification_events
  for select to anon, authenticated using (true);
alter publication supabase_realtime add table public.notification_events;

create function public.queue_vote_notifications()
returns void
language sql security definer set search_path = ''
as $$
  insert into public.notification_events (event_key, kind, title, body, route, audience)
  select 'vote:' || b.id || ':' || b.vote_round, 'vote-open', 'Voting is open', b.name, 'feed', 'seated'
  from public.bonuses b
  where b.rule_type = 'vote' and public.vote_is_open(b.id)
  on conflict (event_key) do nothing;
$$;

create function public.record_game_notification()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  s public.submissions;
  captain uuid;
  label text;
begin
  case tg_table_name
  when 'captain_offers' then
    if tg_op = 'INSERT' and new.status = 'pending' then
      insert into public.notification_events
        (event_key, kind, title, body, route, person_id, expires_at)
      values ('offer:' || new.id, 'captain-offer', 'Be a captain?',
        'Your captain offer is ready in stage 1 of the draft.', 'draft', new.person_id,
        'infinity');
    elsif tg_op = 'UPDATE' and old.status = 'pending' and new.status <> 'pending' then
      update public.notification_events set expires_at = clock_timestamp()
      where event_key = 'offer:' || new.id;
    end if;
  when 'draft_state' then
    if new.phase = 'idle' and (tg_op = 'INSERT' or old.phase <> 'idle') then
      insert into public.notification_events (kind, title, body, route, audience)
      values ('phase-change', 'Trivia is open', 'Play trivia for a chance to captain a team.',
        'draft', 'pool');
    end if;
    if new.phase = 'draft' and new.started_at is not null
      and (tg_op = 'INSERT' or old.started_at is null) then
      insert into public.notification_events (kind, title, body, route)
      values ('phase-change', 'The draft has started', 'Watch teams take shape.', 'draft');
    end if;
    if tg_op = 'INSERT' or old.turn_seq <> new.turn_seq
      or old.phase <> new.phase or old.current_team_id is distinct from new.current_team_id then
      update public.notification_events set expires_at = clock_timestamp()
      where kind = 'draft-turn' and expires_at = 'infinity';
      if new.phase = 'draft' and new.started_at is not null then
        select captain_person_id into captain from public.teams where id = new.current_team_id;
        if captain is not null then
          insert into public.notification_events
            (kind, title, body, route, person_id, sticky, expires_at)
          values ('draft-turn', 'Your turn to pick', 'Choose the next player for your team.',
            'draft', captain, true, 'infinity');
        end if;
      end if;
    end if;
  when 'people' then
    if new.team_id is not null and new.team_id is distinct from old.team_id
      and not exists (select 1 from public.captain_offers o
        where o.person_id = new.id and o.status = 'accepted' and o.team_id = new.team_id) then
      insert into public.notification_events (kind, title, body, route, person_id, team_id)
      values ('team-seated', 'You’re on a team!', 'Open My team to see who’s with you.',
        'team', new.id, new.team_id);
    end if;
  when 'media' then
    select * into s from public.submissions where id = new.submission_id;
    select title into label from public.tasks where id = s.task_id;
    insert into public.notification_events
      (event_key, kind, title, body, route, exclude_person_id, important)
    values ('post:' || s.id, 'feed-post', 'New quest entry', coalesce(label, 'See the photo or video.'),
      'feed', s.person_id, false)
    on conflict (event_key) do nothing;
    perform public.queue_vote_notifications();
  when 'submission_comments' then
    select * into s from public.submissions where id = new.submission_id;
    insert into public.notification_events (kind, title, body, route, team_id, exclude_person_id)
    values ('comment-' || s.id, 'New comment on your team’s entry', 'Open the feed to read it.',
      'feed', s.team_id, new.person_id);
  when 'submissions' then
    if new.status in ('flagged', 'rejected') and (tg_op = 'INSERT' or old.status <> new.status) then
      insert into public.notification_events (kind, title, body, route, team_id)
      values ('sub-review-' || new.id,
        case new.status when 'flagged' then 'Entry flagged for review' else 'Entry rejected' end,
        'Check your team’s entry in the feed.', 'feed', new.team_id);
      if new.status = 'flagged' then
        insert into public.notification_events (kind, title, body, route, audience)
        values ('host-alert', 'Entry needs review', 'Open Host setup to review the entry.',
          'scoreboard', 'host');
      end if;
    end if;
    if new.status = 'approved' and (tg_op = 'INSERT' or old.status <> new.status) then
      if tg_op = 'UPDATE' then perform public.queue_vote_notifications(); end if;
      if exists (select 1 from public.tasks where id = new.task_id and is_return) then
        update public.notification_events set expires_at = clock_timestamp()
        where kind = 'clock-warning' and team_id = new.team_id and expires_at > clock_timestamp();
      end if;
    end if;
  when 'bonus_awards' then
    select name into label from public.bonuses where id = new.bonus_id;
    insert into public.notification_events (kind, title, body, route)
    values ('bonus-award', 'Bonus awarded', coalesce(label, 'See the standings.'), 'scoreboard');
  when 'narrator_posts' then
    insert into public.notification_events (kind, title, body, route)
    values ('frostbyte', 'Frostbyte has an update', 'Open the feed for the latest.', 'feed');
  when 'bug_reports' then
    insert into public.notification_events (kind, title, body, route, audience)
    values ('host-alert', 'New bug report', 'Open Host setup to see the report.', 'scoreboard', 'host');
  when 'game_state' then
    if new.game_start is distinct from old.game_start then
      if old.game_start is not null then
        delete from public.notification_events
        where kind not in ('captain-offer', 'draft-turn', 'phase-change', 'team-seated');
      end if;
      if new.game_start is not null then
        insert into public.notification_events (kind, title, body, route)
        values ('game-clock', 'The game has started', 'Go to Tasks to get going.', 'tasks');
      end if;
    elsif new.ended_at is not null and old.ended_at is null then
      update public.notification_events set expires_at = clock_timestamp()
      where kind = 'clock-warning' and expires_at > clock_timestamp();
      insert into public.notification_events (event_key, kind, title, body, route)
      values ('game-end:' || new.game_start, 'game-clock', 'The game has ended',
        'Check the final standings.', 'scoreboard')
      on conflict (event_key) do nothing;
      perform public.queue_vote_notifications();
    end if;
  end case;
  return null;
end;
$$;

create trigger notify_captain_offer after insert or update of status on public.captain_offers
  for each row execute function public.record_game_notification();
create trigger notify_draft after insert or update on public.draft_state
  for each row execute function public.record_game_notification();
create trigger notify_team_seat after update of team_id on public.people
  for each row execute function public.record_game_notification();
create trigger notify_ready_evidence after insert on public.media
  for each row execute function public.record_game_notification();
create trigger notify_comment after insert on public.submission_comments
  for each row execute function public.record_game_notification();
create trigger notify_review after insert or update of status on public.submissions
  for each row execute function public.record_game_notification();
create trigger notify_award after insert on public.bonus_awards
  for each row execute function public.record_game_notification();
create trigger notify_narrator after insert on public.narrator_posts
  for each row execute function public.record_game_notification();
create trigger notify_report after insert on public.bug_reports
  for each row execute function public.record_game_notification();
create trigger notify_game_clock after update of game_start, ended_at on public.game_state
  for each row execute function public.record_game_notification();

create function public.clear_board_notifications()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.notification_events
  where kind in ('captain-offer', 'draft-turn', 'phase-change', 'team-seated');
  return null;
end;
$$;

create trigger clear_board_notifications after truncate on public.draft_state
  for each statement execute function public.clear_board_notifications();

create function public.clear_round_notifications()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.notification_events
  where kind not in ('captain-offer', 'draft-turn', 'phase-change', 'team-seated');
  return null;
end;
$$;

create trigger clear_round_notifications after truncate on public.submissions
  for each statement execute function public.clear_round_notifications();

create function public.refresh_game_notifications()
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
  if observed_at >= hard_at then
    insert into public.notification_events (event_key, kind, title, body, route)
    values ('game-end:' || gs.game_start, 'game-clock', 'Time is up',
      'Task submissions are closed. Check the standings.', 'scoreboard')
    on conflict (event_key) do nothing;
  elsif observed_at >= soft_at - interval '15 minutes'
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

create function public.claim_push_notifications()
returns setof public.notification_events
language sql security definer set search_path = ''
as $$
  update public.notification_events
  set push_claimed = true
  where not push_claimed and expires_at > clock_timestamp()
    and created_at > clock_timestamp() - interval '5 minutes'
  returning *;
$$;

revoke all on function public.queue_vote_notifications(), public.record_game_notification(),
  public.clear_board_notifications(), public.clear_round_notifications(), public.refresh_game_notifications(),
  public.claim_push_notifications() from public, anon, authenticated;
grant execute on function public.refresh_game_notifications() to anon, authenticated, service_role;
grant execute on function public.claim_push_notifications() to service_role;
