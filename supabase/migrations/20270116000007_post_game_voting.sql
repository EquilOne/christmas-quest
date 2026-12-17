create or replace function public.vote_is_open(p_bonus uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select gs.ended_at is not null
      and gs.votes_open_at is not null
      and b.rule_type = 'vote'
      and b.active
      and b.config->>'judged' is distinct from 'true'
      and exists (
        select 1 from public.tasks t
        where t.id::text = b.config->>'task_id' and t.votable)
    from public.bonuses b
    cross join public.game_state gs
    where b.id = p_bonus and gs.id = 1), false);
$$;

do $$
declare
  patch record;
  def text;
begin
  for patch in select * from (values
    ('public.open_votes()',
      '  if gs.votes_open_at is not null then',
      $gate$  if gs.ended_at is null then
    raise exception 'Open votes is available after the game ends' using errcode = 'P17VO';
  end if;
  if gs.votes_open_at is not null then$gate$),
    ('public.submit_ballot(uuid, jsonb)',
      '  if gs.votes_open_at is null then',
      '  if gs.ended_at is null or gs.votes_open_at is null then'),
    ('public.submission_admission()',
      'select * into gs from public.game_state where id = 1;',
      'select * into gs from public.game_state where id = 1 for share;')
  ) as patches(fn, anchor, replacement) loop
    def := pg_get_functiondef(patch.fn::regprocedure);
    if strpos(def, patch.replacement) > 0 then
      continue;
    end if;
    if strpos(def, patch.anchor) = 0 then
      raise exception 'Post-game voting: % definition drifted (missing %)', patch.fn, patch.anchor;
    end if;
    execute replace(def, patch.anchor, patch.replacement);
  end loop;
end;
$$;

create function public.host_clock_stop()
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  stopped_at timestamptz;
begin
  perform 1 from public.game_state
    where id = 1 and game_start is not null and ended_at is null
    for update;
  if not found then
    return null;
  end if;
  update public.game_state set ended_at = clock_timestamp() where id = 1
    returning ended_at into stopped_at;
  return stopped_at;
end;
$$;

revoke all on function public.host_clock_stop() from public, anon, authenticated;
grant execute on function public.host_clock_stop() to service_role;

update public.game_state set votes_open_at = null
where id = 1 and ended_at is null and votes_open_at is not null;
