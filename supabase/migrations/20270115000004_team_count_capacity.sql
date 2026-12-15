-- P-1573: roster-capacity check for team-count changes.
--
-- team_count_error(p_teams) answers one question BEFORE a team resize clears
-- onboarding: can the current roster (every person, small_team flags
-- included) actually be seated in p_teams teams? It returns an explanatory
-- message when not, NULL when the target holds the roster. A zero or NULL
-- target with a non-empty roster is refused too: deleting the last team must
-- not leave players stranded in a zero-team game.
--
-- The rule is the draft's own capacity rule (20261230000001_draft_picks.sql):
-- a standard team seats 5, a team holding a small-team player seats 4, and a
-- flagless team that takes its first small-team player loses its 5th seat.
-- Cheapest seating converts as few teams as possible, so the seats a target
-- count can offer are 5*t minus ceil(flagged/4). Tests: tests/draft.sql.
--
-- This is the hard FLOOR, not the recommendation: the host panel recommends
-- ceil((players + flagged) / 4) teams and the host may override DOWN to this
-- minimum (or up) while it still seats everyone.
create or replace function public.team_count_error(p_teams int)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  n int;
  f int;
  converted int;
  seats int;
  need int;
  t int;
  requested int := coalesce(p_teams, 0);
begin
  select count(*), count(*) filter (where small_team) into n, f from public.people;
  if n = 0 then
    return null;
  end if;
  converted := (f + 3) / 4;
  for t in 1..64 loop
    if converted <= t and 5 * t - converted >= n then
      need := t;
      exit;
    end if;
  end loop;
  need := coalesce(need, 64);
  if requested >= need then
    return null;
  end if;
  seats := case when converted > requested then 4 * requested
    else 5 * requested - converted end;
  return format('%s player%s (%s small-team) need at least %s team%s — %s would seat at most %s',
    n, case when n = 1 then '' else 's' end, f, need,
    case when need = 1 then '' else 's' end, requested, seats);
end;
$$;

revoke all on function public.team_count_error(int) from public, anon, authenticated;
grant execute on function public.team_count_error(int) to service_role;
