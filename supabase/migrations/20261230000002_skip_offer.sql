create function public.skip_current_offer(p_person uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ds public.draft_state;
begin
  perform 1 from public.game_state where id = 1 for share;
  select * into ds from public.draft_state order by cycle desc limit 1 for update;
  if not found or ds.phase <> 'offers' then
    raise exception 'No pending offer for this player' using errcode = 'P17TC';
  end if;

  update public.captain_offers
  set status = 'passed'
  where cycle = ds.cycle and person_id = p_person and status = 'pending';
  if not found then
    raise exception 'No pending offer for this player' using errcode = 'P17TC';
  end if;

  insert into public.draft_log (cycle, seq, person_id, action, actor)
    values (ds.cycle,
      (select coalesce(max(l.seq), 0) from public.draft_log l where l.cycle = ds.cycle) + 1,
      p_person, 'skip', 'host');

  return public.advance_offers();
end;
$$;

revoke all on function public.skip_current_offer(uuid) from public, anon, authenticated;
grant execute on function public.skip_current_offer(uuid) to service_role;
