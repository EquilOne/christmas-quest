-- P-1523: team identity and post-draft free agents (catalogs mirror _shared/team-identity.ts).

alter table public.teams
  add column mascot_key text
    check (mascot_key in ('Santa', 'Reindeer', 'Snowman', 'Elf', 'Penguin', 'PolarBear', 'Gingerbread', 'Nutcracker'));

alter table public.bug_reports drop constraint if exists bug_reports_screen_check;
alter table public.bug_reports add constraint bug_reports_screen_check
  check (screen in ('join', 'team_load', 'tasks', 'task_detail', 'feed', 'map', 'scoreboard', 'team'));

create function public.team_has_seat_for(p_team uuid, p_small boolean)
returns boolean
language sql
stable
set search_path = ''
as $$
  select count(m.id) < (case when coalesce(p_small, false) or coalesce(bool_or(m.small_team), false) then 4 else 5 end)
  from public.people m
  where m.team_id = p_team;
$$;

create function public.update_team_identity(p_team uuid, p_captain uuid, p_name text, p_mascot text, p_color text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.teams;
  v_name text := btrim(p_name);
  v_color text := lower(p_color);
begin
  perform 1 from public.game_state where id = 1 for share;
  select * into t from public.teams where id = p_team for update;
  if not found then
    raise exception 'Team not found' using errcode = 'P0002';
  end if;
  if p_captain is not null and t.captain_person_id is distinct from p_captain then
    raise exception 'Only this team''s captain can change its identity' using errcode = 'P17AU';
  end if;
  if v_name is null or char_length(v_name) not between 1 and 40 then
    raise exception 'Team name must be 1–40 characters' using errcode = '22023';
  end if;
  if p_mascot is null or p_mascot not in ('Santa', 'Reindeer', 'Snowman', 'Elf', 'Penguin', 'PolarBear', 'Gingerbread', 'Nutcracker') then
    raise exception 'Unknown team mascot' using errcode = '22023';
  end if;
  if v_color is null or v_color not in (
    '#a61b1b', '#7e1f2e', '#1e4e36', '#2f6b4f', '#5e7f2e',
    '#a67c00', '#e9d8a6', '#9cc5dc', '#1d3a63', '#5b2e7e'
  ) then
    raise exception 'Unknown team color' using errcode = '22023';
  end if;
  update public.teams set name = v_name, mascot_key = p_mascot, color = v_color where id = p_team;
  return jsonb_build_object('teamId', p_team, 'name', v_name, 'mascotKey', p_mascot, 'color', v_color);
end;
$$;

create function public.pickup_free_agent(p_captain uuid, p_person uuid, p_team uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ds public.draft_state;
  v_person public.people;
  v_team uuid;
begin
  perform 1 from public.game_state where id = 1 for share;
  select * into ds from public.draft_state order by cycle desc limit 1 for update;
  if not found or ds.phase is distinct from 'complete' then
    raise exception 'wrong_phase: free agents can be added once the draft is complete' using errcode = 'P17TC';
  end if;
  if p_captain is not null then
    select t.id into v_team from public.teams t where t.captain_person_id = p_captain;
    if v_team is null then
      raise exception 'Only a team captain can add free agents' using errcode = 'P17AU';
    end if;
  else
    v_team := p_team;
  end if;
  select * into v_person from public.people where id = p_person for update;
  if not found then
    raise exception 'Person not found' using errcode = 'P0002';
  end if;
  if v_person.team_id is not null then
    raise exception 'already_seated: this person already has a team' using errcode = 'P17TC';
  end if;
  if exists (select 1 from public.draft_pool dp where dp.cycle = ds.cycle and dp.person_id = p_person) then
    raise exception 'in_draft_pool: this person belongs to the locked draft pool' using errcode = 'P17TC';
  end if;
  if v_team is null then
    select t.id into v_team
      from public.teams t
      where public.team_has_seat_for(t.id, v_person.small_team)
      order by (select count(*) from public.people m where m.team_id = t.id), t.created_at, t.id
      limit 1;
    if v_team is null then
      raise exception 'full: every team is full' using errcode = 'P17TC';
    end if;
  end if;
  if not exists (select 1 from public.teams where id = v_team) then
    raise exception 'Team not found' using errcode = 'P0002';
  end if;
  if not public.team_has_seat_for(v_team, v_person.small_team) then
    raise exception 'full: this team has no seat for this person' using errcode = 'P17TC';
  end if;
  update public.people set team_id = v_team where id = p_person;
  return jsonb_build_object('teamId', v_team, 'personId', p_person);
end;
$$;

revoke all on function public.team_has_seat_for(uuid, boolean) from public, anon, authenticated;
revoke all on function
  public.update_team_identity(uuid, uuid, text, text, text),
  public.pickup_free_agent(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function
  public.update_team_identity(uuid, uuid, text, text, text),
  public.pickup_free_agent(uuid, uuid, uuid)
  to service_role;

do $$
begin
  alter publication supabase_realtime add table public.teams;
exception
  when duplicate_object then null;
end $$;
