-- P-1575: captain offers loop, and the third loop seats the best remaining
-- ranked players so the draft cannot stall on an all-refuse round.
--
-- One loop = every ranked, team-less candidate is offered once. A loop is
-- SPENT when no offer from it is still pending and no candidate in it is
-- left to offer; advance_offers() then rolls the loop and re-offers the
-- passed candidates in rank order (offer_loop on the row records the loop
-- that issued it; passed rows from an earlier loop become eligible again).
--
-- When loop 2 is spent the loop does NOT issue a third batch of offers: it
-- seats the highest-ranked players still in the pool on the captainless
-- teams (rank order, lowest-seated team first) and opens the draft. The
-- auto seats are logged in draft_log (action 'auto', actor 'system', with
-- the person and team set — the draft's own auto skips carry no person and
-- its auto-picks carry actor 'host') so the host panel can name exactly who
-- was auto-assigned.
--
-- The offer row is reused (unique cycle + person), so a player always has
-- exactly one row: re-offering flips it back to 'pending' and stamps the
-- new loop. respond_captain_offer keeps its status contract; a passed row
-- from an earlier loop refuses a stale accept until it is re-offered.

alter table public.draft_state
  add column if not exists offer_loop int not null default 1 check (offer_loop >= 1);

alter table public.captain_offers
  add column if not exists offer_loop int not null default 1 check (offer_loop >= 1);

-- Accepted offers in captain-rank order become the snake order: shared by
-- the final accept and the auto-assign path so both materialize it exactly
-- once, with the same ordering.
create or replace function public.captain_draft_order(p_cycle int)
returns void
language sql
set search_path = ''
as $$
  insert into public.draft_order (cycle, team_id, ordinal)
  select p_cycle, t.id, row_number() over (order by a.rank)
  from public.teams t
  join public.captain_offers o
    on o.team_id = t.id and o.cycle = p_cycle and o.status = 'accepted'
  join public.trivia_attempts a on a.cycle = p_cycle and a.person_id = o.person_id
  order by a.rank;
$$;

revoke all on function public.captain_draft_order(int) from public, anon, authenticated;

create or replace function public.advance_offers()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ds public.draft_state;
  pending int;
  empty_teams int;
  next_person uuid;
  next_rank int;
  offered int := 0;
  targets uuid[];
  target uuid;
  auto_assigned int := 0;
begin
  select * into ds from public.draft_state order by cycle desc limit 1 for update;
  if not found or ds.phase is distinct from 'offers' then
    return jsonb_build_object('offered', 0, 'pending', 0,
      'captainless', 0, 'phase', coalesce(ds.phase, 'none'),
      'candidatesExhausted', false, 'offerLoop', coalesce(ds.offer_loop, 1),
      'autoAssigned', 0);
  end if;

  -- Top up: pending offers must not exceed the captainless teams, and the
  -- next ranked candidate who has not been offered in THIS loop fills each
  -- gap. A passed row from an earlier loop is eligible again.
  loop
    select count(*) into empty_teams from public.teams where captain_person_id is null;
    select count(*) into pending from public.captain_offers
      where cycle = ds.cycle and status = 'pending';
    exit when pending >= empty_teams;
    select a.person_id, a.rank into next_person, next_rank
      from public.trivia_attempts a
      where a.cycle = ds.cycle and a.rank is not null
        and not exists (select 1 from public.captain_offers o
                        where o.cycle = ds.cycle and o.person_id = a.person_id
                          and (o.status <> 'passed' or o.offer_loop = ds.offer_loop))
        and not exists (select 1 from public.people p
                        where p.id = a.person_id and p.team_id is not null)
      order by a.rank
      limit 1;
    if next_person is not null then
      insert into public.captain_offers (cycle, person_id, rank, offered_at, offer_loop)
        values (ds.cycle, next_person, next_rank, clock_timestamp(), ds.offer_loop)
      on conflict (cycle, person_id) do update
        set status = 'pending', rank = excluded.rank, team_id = null,
            offered_at = excluded.offered_at, offer_loop = excluded.offer_loop;
      offered := offered + 1;
      continue;
    end if;

    -- No candidate left in this loop. Wait while its offers are live; a loop
    -- that never issued an offer (no ranked players) cannot roll.
    exit when exists (select 1 from public.captain_offers
      where cycle = ds.cycle and offer_loop = ds.offer_loop and status = 'pending');
    exit when not exists (select 1 from public.captain_offers
      where cycle = ds.cycle and offer_loop = ds.offer_loop);
    exit when ds.offer_loop >= 3;

    if ds.offer_loop + 1 < 3 then
      update public.draft_state set offer_loop = offer_loop + 1
        where cycle = ds.cycle returning * into ds;
      continue;
    end if;

    -- Third loop: seat the best remaining ranked players instead of asking
    -- again. Team order is the seating order accepts use.
    update public.draft_state set offer_loop = 3
      where cycle = ds.cycle returning * into ds;
    select array_agg(t.id order by t.created_at, t.id) into targets
      from public.teams t where t.captain_person_id is null;
    foreach target in array coalesce(targets, '{}'::uuid[]) loop
      select a.person_id, a.rank into next_person, next_rank
        from public.trivia_attempts a
        where a.cycle = ds.cycle and a.rank is not null
          and not exists (select 1 from public.people p
                          where p.id = a.person_id and p.team_id is not null)
        order by a.rank
        limit 1;
      exit when next_person is null;
      insert into public.captain_offers (cycle, person_id, rank, status, team_id, offer_loop)
        values (ds.cycle, next_person, next_rank, 'accepted', target, 3)
      on conflict (cycle, person_id) do update
        set status = 'accepted', rank = excluded.rank, team_id = excluded.team_id,
            offer_loop = excluded.offer_loop;
      update public.people set team_id = target where id = next_person;
      update public.teams set captain_person_id = next_person where id = target;
      insert into public.draft_log (cycle, seq, team_id, person_id, action, actor)
        values (ds.cycle,
          (select coalesce(max(l.seq), 0) from public.draft_log l where l.cycle = ds.cycle) + 1,
          target, next_person, 'auto', 'system');
      auto_assigned := auto_assigned + 1;
    end loop;

    if not exists (select 1 from public.teams where captain_person_id is null) then
      perform public.captain_draft_order(ds.cycle);
      update public.draft_state set phase = 'draft'
        where cycle = ds.cycle returning * into ds;
    end if;
    exit;
  end loop;

  select count(*) into pending from public.captain_offers
    where cycle = ds.cycle and status = 'pending';
  select count(*) into empty_teams from public.teams where captain_person_id is null;
  -- Keep the team_count column a snapshot for the record: the authority is
  -- the live teams table, refreshed whenever the chain actually advanced.
  if offered > 0 then
    update public.draft_state
      set team_count = (select count(*) from public.teams)
      where cycle = ds.cycle;
  end if;
  return jsonb_build_object('offered', offered, 'pending', pending,
    'captainless', empty_teams, 'phase', ds.phase,
    'offerLoop', ds.offer_loop,
    'autoAssigned', auto_assigned,
    'candidatesExhausted', pending < empty_teams);
end;
$$;

create or replace function public.respond_captain_offer(p_person uuid, p_accept boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ds public.draft_state;
  offer public.captain_offers;
  who public.people;
  v_team_id uuid;
begin
  if p_person is null or p_accept is null then
    raise exception 'personId and accept are required';
  end if;
  select * into ds from public.draft_state order by cycle desc limit 1 for update;
  if not found then
    return jsonb_build_object('status', 'none');
  end if;
  select * into offer from public.captain_offers
    where cycle = ds.cycle and person_id = p_person for update;
  if not found then
    return jsonb_build_object('status', 'none');
  end if;
  if offer.status = 'accepted' then
    return jsonb_build_object('status', 'accepted', 'teamId', offer.team_id, 'phase', ds.phase);
  end if;
  if offer.status = 'passed' then
    return jsonb_build_object('status', 'passed');
  end if;
  if ds.phase <> 'offers' then
    return jsonb_build_object('status', 'none');
  end if;
  select * into who from public.people where id = p_person;
  if not found then
    return jsonb_build_object('status', 'none');
  end if;

  if p_accept then
    select id into v_team_id from public.teams
      where captain_person_id is null
      order by created_at, id
      limit 1
      for update;
    if v_team_id is null then
      return jsonb_build_object('status', 'full');
    end if;
    update public.captain_offers set status = 'accepted', team_id = v_team_id
      where cycle = ds.cycle and person_id = p_person;
    update public.people set team_id = v_team_id where id = p_person;
    update public.teams set captain_person_id = p_person where id = v_team_id;
    insert into public.draft_log (cycle, seq, team_id, person_id, action, actor)
      values (ds.cycle,
        (select coalesce(max(l.seq), 0) from public.draft_log l where l.cycle = ds.cycle) + 1,
        v_team_id, p_person, 'pick', who.name);
    update public.draft_state
      set phase = case when exists (select 1 from public.teams where captain_person_id is null)
        then 'offers' else 'draft' end
      where cycle = ds.cycle returning * into ds;
    if ds.phase = 'draft' then
      perform public.captain_draft_order(ds.cycle);
    end if;
    return jsonb_build_object('status', 'accepted', 'teamId', v_team_id,
      'phase', ds.phase, 'version', ds.version);
  end if;

  update public.captain_offers set status = 'passed'
    where cycle = ds.cycle and person_id = p_person;
  insert into public.draft_log (cycle, seq, team_id, person_id, action, actor)
    values (ds.cycle,
      (select coalesce(max(l.seq), 0) from public.draft_log l where l.cycle = ds.cycle) + 1,
      null, p_person, 'skip', who.name);
  perform public.advance_offers();
  return jsonb_build_object('status', 'passed');
end;
$$;

create or replace function public.get_onboarding_state(p_person uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ds public.draft_state;
  a public.trivia_attempts;
  o public.captain_offers;
  pending int;
  empty_teams int;
  total_teams int;
  eligible int;
  clock_running boolean;
begin
  select (game_start is not null and ended_at is null) into clock_running
    from public.game_state where id = 1 for share;
  perform public.advance_offers();
  select * into ds from public.draft_state order by cycle desc limit 1;
  if not found then
    return jsonb_build_object('cycle', null, 'phase', 'none', 'serverTime', clock_timestamp(),
      'clockRunning', clock_running);
  end if;
  if p_person is not null then
    select * into a from public.trivia_attempts
      where cycle = ds.cycle and person_id = p_person;
    -- A passed row stays readable so the decline copy survives a reload
    -- (P-1594); the next loop re-offers the same row as pending.
    select * into o from public.captain_offers
      where cycle = ds.cycle and person_id = p_person
        and status in ('pending', 'accepted', 'passed');
  end if;
  select count(*) into pending from public.captain_offers
    where cycle = ds.cycle and status = 'pending';
  select count(*) into empty_teams from public.teams where captain_person_id is null;
  select count(*) into total_teams from public.teams;
  select count(*) into eligible
    from public.trivia_attempts a2
    where a2.cycle = ds.cycle and a2.rank is not null
      and not exists (select 1 from public.captain_offers o2
                      where o2.cycle = ds.cycle and o2.person_id = a2.person_id
                        and (o2.status <> 'passed' or o2.offer_loop = ds.offer_loop))
      and not exists (select 1 from public.people p
                      where p.id = a2.person_id and p.team_id is not null);
  return jsonb_build_object(
    'cycle', ds.cycle,
    'phase', ds.phase,
    'version', ds.version,
    'teamCount', total_teams,
    'currentPickIndex', ds.current_pick_index,
    'serverTime', clock_timestamp(),
    'clockRunning', clock_running,
    'offerLoop', ds.offer_loop,
    'autoCaptains', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'personId', l.person_id, 'teamId', l.team_id) order by l.seq), '[]'::jsonb)
      from public.draft_log l
      where l.cycle = ds.cycle and l.action = 'auto' and l.actor = 'system'
        and l.person_id is not null),
    'attempt', case when a.id is null then null else
      jsonb_build_object('startedAt', a.started_at, 'submittedAt', a.submitted_at)
      || case when a.submitted_at is not null then
        jsonb_build_object('score', a.score, 'total',
          (select count(*) from public.trivia_questions q where q.cycle = ds.cycle and q.active))
        else '{}'::jsonb end
      || case when ds.phase <> 'idle' then jsonb_build_object('rank', a.rank)
        else '{}'::jsonb end
      end,
    'offer', case when o.id is null then null else jsonb_build_object(
      'status', o.status, 'teamId', o.team_id,
      'offeredAt', o.offered_at) end,
    'candidatesExhausted', ds.phase = 'offers' and pending < empty_teams and eligible = 0);
end;
$$;
