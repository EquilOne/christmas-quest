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

  select count(*) into empty_teams from public.teams where captain_person_id is null;
  select count(*) into pending from public.captain_offers
    where cycle = ds.cycle and status = 'pending';

  if ds.offer_loop = 1 and pending < empty_teams then
    insert into public.captain_offers (cycle, person_id, rank, offered_at)
    select ds.cycle, a.person_id, a.rank, clock_timestamp()
    from public.trivia_attempts a
    join public.people p on p.id = a.person_id
    where a.cycle = ds.cycle and a.rank is not null and p.team_id is null
      and not exists (select 1 from public.captain_offers o
                      where o.cycle = ds.cycle and o.person_id = a.person_id)
    order by a.rank
    limit empty_teams - pending;
    get diagnostics offered = row_count;
    pending := pending + offered;
  end if;

  if pending = 0 then
    for target in
      select t.id from public.teams t where t.captain_person_id is null
      order by t.created_at, t.id
    loop
      select a.person_id, a.rank into next_person, next_rank
      from public.trivia_attempts a
      join public.people p on p.id = a.person_id
      where a.cycle = ds.cycle and a.rank is not null and p.team_id is null
      order by a.rank
      limit 1;
      exit when not found;

      insert into public.captain_offers (cycle, person_id, rank, status, team_id, offer_loop)
        values (ds.cycle, next_person, next_rank, 'accepted', target, 2)
      on conflict (cycle, person_id) do update
        set status = excluded.status, team_id = excluded.team_id, offer_loop = excluded.offer_loop;
      update public.people set team_id = target where id = next_person;
      update public.teams set captain_person_id = next_person where id = target;
      insert into public.draft_log (cycle, seq, team_id, person_id, action, actor)
        values (ds.cycle,
          (select coalesce(max(l.seq), 0) from public.draft_log l where l.cycle = ds.cycle) + 1,
          target, next_person, 'auto', 'system');
      auto_assigned := auto_assigned + 1;
      empty_teams := empty_teams - 1;
    end loop;

    perform public.captain_draft_order(ds.cycle);
    if exists (select 1 from public.draft_order where cycle = ds.cycle) then
      update public.draft_state
        set phase = 'draft', offer_loop = case when auto_assigned > 0 then 2 else ds.offer_loop end
        where cycle = ds.cycle returning * into ds;
    end if;
  elsif offered > 0 then
    update public.draft_state
      set team_count = (select count(*) from public.teams)
      where cycle = ds.cycle;
  end if;

  return jsonb_build_object('offered', offered, 'pending', pending,
    'captainless', empty_teams, 'phase', ds.phase,
    'offerLoop', ds.offer_loop, 'autoAssigned', auto_assigned,
    'candidatesExhausted', ds.phase = 'offers' and pending < empty_teams);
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
  perform 1 from public.game_state where id = 1 for share;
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
    perform public.advance_offers();
    update public.draft_state set version = version + 1
      where cycle = ds.cycle and version = ds.version;
    select * into ds from public.draft_state where cycle = ds.cycle;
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
