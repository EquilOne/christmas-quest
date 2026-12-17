-- P-1594: keep a passed captain offer readable through get_onboarding_state.
--
-- The captain waiting screen has to show the same decline copy after a reload
-- as it did right after the tap, but the state read only returned pending and
-- accepted rows. Including 'passed' makes the settled decline part of the
-- server state; the client keeps no local copy. Everything else in the
-- function is unchanged from 20270115000003_offer_loops.sql, and
-- create-or-replace keeps the existing anon execute grant.
--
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
    -- A passed row stays readable so the client's decline copy survives a
    -- reload (P-1594); the next offer loop re-offers the same row as pending.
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
