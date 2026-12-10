-- Hosted databases applied the pre-palette version of update_team_identity,
-- so the SQL-side color check still rejected the ten-color Christmas palette
-- with 'Unknown team color'. Redefine the function with the current list.

create or replace function public.update_team_identity(p_team uuid, p_captain uuid, p_name text, p_mascot text, p_color text)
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
