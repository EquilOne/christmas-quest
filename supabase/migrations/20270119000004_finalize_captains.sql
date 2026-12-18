alter table public.draft_state
  add column captain_offers_finalized boolean not null default false;

create function public.finalize_captains()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ds public.draft_state;
  passed int := 0;
  advanced jsonb;
  vacancies jsonb;
begin
  perform 1 from public.game_state where id = 1 for share;
  select * into ds from public.draft_state order by cycle desc limit 1 for update;
  if not found or (ds.phase <> 'offers' and not ds.captain_offers_finalized) then
    raise exception 'Captain offers are not open' using errcode = 'P17TC';
  end if;

  if ds.phase = 'offers' and not ds.captain_offers_finalized then
    with unanswered as (
      update public.captain_offers
        set status = 'passed'
        where cycle = ds.cycle and status = 'pending'
        returning person_id, rank
    )
    insert into public.draft_log (cycle, seq, person_id, action, actor)
      select ds.cycle,
        (select coalesce(max(l.seq), 0) from public.draft_log l where l.cycle = ds.cycle)
          + row_number() over (order by u.rank, u.person_id),
        u.person_id, 'skip', 'host'
      from unanswered u;
    get diagnostics passed = row_count;

    if passed > 0 then
      update public.draft_state
        set offer_loop = 2, captain_offers_finalized = true
        where cycle = ds.cycle;
      advanced := public.advance_offers();
    end if;
  end if;

  select coalesce(jsonb_agg(t.id order by t.created_at, t.id), '[]'::jsonb)
    into vacancies from public.teams t where t.captain_person_id is null;
  return jsonb_build_object(
    'phase', coalesce(advanced ->> 'phase', ds.phase),
    'passed', passed,
    'autoAssigned', coalesce((advanced ->> 'autoAssigned')::int, 0),
    'captainless', jsonb_array_length(vacancies),
    'captainlessTeams', vacancies);
end;
$$;

revoke all on function public.finalize_captains() from public, anon, authenticated;
grant execute on function public.finalize_captains() to service_role;
