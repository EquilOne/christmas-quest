\set ON_ERROR_STOP on

begin;

set local role anon;

do $$
begin
  if (select count(id) from public.people where name is not null) <> 16 then
    raise exception 'Expected the legacy roster to remain readable by anon';
  end if;

  if has_any_column_privilege('public.people', 'INSERT')
      or has_any_column_privilege('public.people', 'UPDATE')
      or has_table_privilege('public.people', 'DELETE') then
    raise exception 'Anon must not gain write access to people';
  end if;
end;
$$;

set local role service_role;

do $$
declare
  person_id uuid;
  partner_id uuid;
  target_team_id uuid;
  violated_constraint text;
begin
  if exists (
    select 1 from public.people
    where enrollment_status is distinct from 'legacy' or small_team is distinct from false
  ) then
    raise exception 'Existing roster rows must get the legacy defaults';
  end if;

  insert into public.people (name) values ('P1517 Example') returning id into person_id;
  insert into public.people (name) values ('P1517 Partner') returning id into partner_id;

  insert into public.people (name) values ('P1517 Example') on conflict (name) do nothing;
  if found then
    raise exception 'The legacy seed conflict target must still deduplicate exact names';
  end if;

  insert into public.people (name, enrollment_status, small_team)
  values ('p1517 example', 'active', true);

  begin
    insert into public.people (name, enrollment_status) values ('P1517 Example', 'active');
    raise exception 'Exact names must remain globally unique';
  exception when unique_violation then
    get stacked diagnostics violated_constraint = constraint_name;
    if violated_constraint <> 'people_name_key' then
      raise;
    end if;
  end;

  select id into strict target_team_id from public.teams where join_code = 'XMAS';
  insert into public.player_pairs (person_a, person_b) values (person_id, partner_id);

  update public.people set team_id = target_team_id where id = person_id and team_id is null;
  if not found or (
    select count(*) from public.people
    where id in (person_id, partner_id)
      and team_id = target_team_id
      and enrollment_status = 'legacy'
      and small_team = false
  ) <> 2 then
    raise exception 'Legacy claims must still propagate to pairs and preserve the defaults';
  end if;

  if not exists (
    select 1 from public.people
    where name = 'p1517 example' and enrollment_status = 'active'
      and small_team = true and team_id is null
  ) then
    raise exception 'Explicit metadata must be stored without team assignment';
  end if;
end;
$$;

rollback;
