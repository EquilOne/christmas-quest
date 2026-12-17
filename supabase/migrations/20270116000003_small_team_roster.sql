do $$
begin
  if exists (
    select 1 from public.people where team_id is not null
    group by team_id
    having count(*) filter (where small_team) > 1
       or (bool_or(small_team) and count(*) > 4)
  ) then
    raise exception 'Clear duplicate Small-team flags and fix overfilled small teams before applying';
  end if;
end;
$$;

create function public.guard_small_team_roster()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_size int;
  v_flags int;
begin
  perform 1 from public.teams where id = new.team_id for no key update;
  select count(*), count(*) filter (where small_team) into v_size, v_flags
    from public.people where team_id = new.team_id;
  if v_flags > 1 then
    raise exception 'flagged_spread: this team already has a Small-team player'
      using errcode = 'P17TC';
  end if;
  if v_flags = 1 and v_size > 4 then
    raise exception 'full: a Small-team roster can have at most four players'
      using errcode = 'P17TC';
  end if;
  return null;
end;
$$;

revoke all on function public.guard_small_team_roster() from public, anon, authenticated;

create trigger guard_small_team_roster
  after insert or update of team_id, small_team on public.people
  for each row when (new.team_id is not null)
  execute function public.guard_small_team_roster();

create or replace function public.draft_team_sizes(p_cycle int)
returns table (team_id uuid, size int, small boolean)
language sql
stable
set search_path = ''
as $$
  select d.team_id, count(p.id)::int, coalesce(bool_or(p.small_team), false)
  from public.draft_order d
  left join public.people p on p.team_id = d.team_id
  where d.cycle = p_cycle
  group by d.team_id;
$$;

create or replace function public.draft_feasible_after(p_cycle int, p_pick uuid, p_team uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  t record;
  v_small_pick boolean := coalesce((
    select small_team from public.draft_pool where cycle = p_cycle and person_id = p_pick
  ), false);
  v_free int := 0;
  v_flaggable int := 0;
  v_flags int;
  v_players int;
begin
  for t in select * from public.draft_team_sizes(p_cycle) loop
    if p_pick is not null and t.team_id = p_team then
      if t.small and v_small_pick then
        return false;
      end if;
      t.size := t.size + 1;
      t.small := t.small or v_small_pick;
    end if;
    if t.size > (case when t.small then 4 else 5 end) then
      return false;
    end if;
    v_free := v_free + (case when t.small then 4 else 5 end) - t.size;
    if not t.small and t.size < 4 then
      v_flaggable := v_flaggable + 1;
    end if;
  end loop;
  select count(*), count(*) filter (where dp.small_team) into v_players, v_flags
    from public.draft_pool dp join public.people p on p.id = dp.person_id
    where dp.cycle = p_cycle and p.team_id is null
      and p.id is distinct from p_pick;
  return v_flags <= v_flaggable and v_players + v_flags <= v_free;
end;
$$;

create or replace function public.draft_pick_error(p_cycle int, p_team uuid, p_pick uuid)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_small boolean;
  v_assigned uuid;
  v_team record;
begin
  if exists (select 1 from public.teams where captain_person_id = p_pick) then
    return 'not_in_pool: captains are not draftable';
  end if;
  select dp.small_team, p.team_id into v_small, v_assigned
    from public.draft_pool dp join public.people p on p.id = dp.person_id
    where dp.cycle = p_cycle and dp.person_id = p_pick;
  if not found then
    return 'not_in_pool: this player is not in the locked draft pool';
  end if;
  if v_assigned is not null then
    return 'already_drafted: this player is already on a team';
  end if;
  select * into v_team from public.draft_team_sizes(p_cycle) t where t.team_id = p_team;
  if not found then
    return 'wrong_phase: the current team is not in the draft order';
  end if;
  if v_small and v_team.small then
    return 'flagged_spread: this team already has a Small-team player';
  end if;
  if v_team.size >= (case when v_small or v_team.small then 4 else 5 end) then
    return 'full: this team has no seat for this player';
  end if;
  if not public.draft_feasible_after(p_cycle, p_pick, p_team) then
    return 'would_strand: this pick leaves someone unplaceable';
  end if;
  return null;
end;
$$;

create or replace function public.team_has_seat_for(p_team uuid, p_small boolean)
returns boolean
language sql
stable
set search_path = ''
as $$
  select not (coalesce(p_small, false) and coalesce(bool_or(m.small_team), false))
    and count(*) < (case when p_small or bool_or(m.small_team) then 4 else 5 end)
  from public.people m
  where m.team_id = p_team;
$$;

create or replace function public.team_count_error(p_teams int)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  n int;
  f int;
  seats int;
  need int;
  requested int := greatest(p_teams, 0);
begin
  select count(*), count(*) filter (where small_team) into n, f from public.people;
  if n = 0 then
    return null;
  end if;
  need := greatest(f, (n + f + 4) / 5);
  if requested >= need then
    return null;
  end if;
  seats := 5 * requested - least(f, requested);
  return format('%s player%s (%s small-team) need at least %s team%s — %s would seat at most %s',
    n, case when n = 1 then '' else 's' end, f, need,
    case when need = 1 then '' else 's' end, requested, seats);
end;
$$;
