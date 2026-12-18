alter table public.game_state add column results_finalised_at timestamptz;

-- Legacy stops without a voting stage.
update public.game_state
  set results_finalised_at = coalesce(ended_at, clock_timestamp())
  where id = 1
    and ended_at is not null
    and votes_open_at is null
    and results_finalised_at is null;

create function public.eligible_vote_entries(gs public.game_state)
returns table (id uuid, task_id uuid, team_id uuid)
language sql stable set search_path = ''
as $$
  select s.id, s.task_id, s.team_id
  from public.submissions s
  where s.status = 'approved'
    and gs.game_start is not null
    and (gs.test_mode or s.created_at < gs.game_start + make_interval(mins => gs.hard_limit_minutes))
    and (gs.ended_at is null or s.created_at <= gs.ended_at);
$$;

create function public.finalise_vote_rounds()
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  b record;
  results jsonb := '[]'::jsonb;
begin
  for b in
    select bon.id, t.id as task_id, t.title
    from public.bonuses bon
    join public.tasks t on t.id::text = bon.config->>'task_id'
    where bon.rule_type = 'vote' and bon.config->>'judged' is distinct from 'true'
      and bon.active and t.votable
    order by t.title, bon.id
  loop
    results := results || jsonb_build_array(
      public.award_vote_round(b.id) || jsonb_build_object(
        'bonusId', b.id, 'taskId', b.task_id, 'taskTitle', b.title));
  end loop;

  update public.game_state set votes_open_at = null, results_finalised_at = clock_timestamp()
    where id = 1;
  return jsonb_build_object('closed', jsonb_array_length(results), 'results', results,
    'ballots', (select count(*) from public.vote_ballots));
end;
$$;

create or replace function public.open_votes()
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  gs public.game_state;
  opened integer;
begin
  select * into strict gs from public.game_state where id = 1 for update;
  if gs.ended_at is null then
    raise exception 'Voting is available after the clock stops' using errcode = 'P17VO';
  end if;
  if gs.results_finalised_at is not null then
    raise exception 'Results are already finalised' using errcode = 'P17VO';
  end if;
  if gs.votes_open_at is not null then
    return jsonb_build_object('opened', 0, 'votesOpenAt', gs.votes_open_at);
  end if;

  update public.bonuses b
    set active = true, vote_round = b.vote_round + 1
  from public.tasks t
  where b.rule_type = 'vote' and b.config->>'judged' is distinct from 'true'
    and t.id::text = b.config->>'task_id' and t.votable;
  get diagnostics opened = row_count;

  if opened = 0 or not exists (
    select 1
    from public.eligible_vote_entries(gs) e
    join public.tasks t on t.id = e.task_id
    where t.votable and exists (
      select 1 from public.bonuses b
      where b.rule_type = 'vote' and b.active and b.config->>'judged' is distinct from 'true'
        and b.config->>'task_id' = t.id::text)
    group by e.task_id
    having count(*) >= 2
  ) then
    perform public.finalise_vote_rounds();
    return jsonb_build_object('opened', 0, 'votesOpenAt', null);
  end if;

  update public.game_state set votes_open_at = clock_timestamp() where id = 1
    returning votes_open_at into gs.votes_open_at;
  perform public.queue_vote_notifications();
  return jsonb_build_object('opened', opened, 'votesOpenAt', gs.votes_open_at);
end;
$$;

create or replace function public.close_votes()
returns jsonb
language plpgsql security definer set search_path = ''
as $$
begin
  perform 1 from public.game_state
    where id = 1 and votes_open_at is not null and results_finalised_at is null
    for update;
  if not found then
    raise exception 'Voting is not open' using errcode = 'P17VO';
  end if;
  return public.finalise_vote_rounds();
end;
$$;

create or replace function public.host_clock_stop()
returns timestamptz
language plpgsql security definer set search_path = ''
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
  update public.game_state
    set ended_at = case when test_mode then clock_timestamp()
      else least(clock_timestamp(), game_start + make_interval(mins => hard_limit_minutes)) end
    where id = 1 returning ended_at into stopped_at;
  perform public.open_votes();
  return stopped_at;
end;
$$;

revoke all on function public.eligible_vote_entries(public.game_state),
  public.finalise_vote_rounds(), public.open_votes() from public, anon, authenticated, service_role;

do $$
declare
  patch record;
  def text;
  fn text;
  reset_anchor constant text :=
    '    if gs.results_exported_at is null or gs.results_exported_at < gs.ended_at then';
begin
  for patch in select * from (values
    ('public.refresh_game_notifications()',
      E'        and observed_at >= game_start + make_interval(mins => hard_limit_minutes);\n  end if;',
      $sql$        and observed_at >= game_start + make_interval(mins => hard_limit_minutes);
    if found then
      perform public.open_votes();
    end if;
  end if;$sql$),
    ('public.vote_is_open(uuid)',
      '      and gs.votes_open_at is not null',
      E'      and gs.votes_open_at is not null\n      and gs.results_finalised_at is null'),
    ('public.award_vote_round(uuid)',
      $sql$    select s.id, s.team_id from public.submissions s
    where s.task_id::text = b.config->>'task_id' and s.status = 'approved'
      and gs.game_start is not null
      and (gs.test_mode
        or s.created_at < gs.game_start + make_interval(mins => gs.hard_limit_minutes))
      and (gs.ended_at is null or s.created_at <= gs.ended_at);$sql$,
      $sql$    select e.id, e.team_id from public.eligible_vote_entries(gs) e
    where e.task_id::text = b.config->>'task_id';$sql$),
    ('public.submit_ballot(uuid, jsonb)',
      '  select * into strict gs from public.game_state where id = 1 for share;',
      '  select * into strict gs from public.game_state where id = 1 for update;'),
    ('public.submit_ballot(uuid, jsonb)',
      '  if gs.ended_at is null or gs.votes_open_at is null then',
      '  if gs.ended_at is null or gs.votes_open_at is null or gs.results_finalised_at is not null then'),
    ('public.submit_ballot(uuid, jsonb)',
      $sql$  if total = 0 then
    raise exception 'Pick an entry for every votable task' using errcode = 'P17VB';
  end if;
$sql$, ''),
    ('public.submit_ballot(uuid, jsonb)',
      $sql$    if s.status <> 'approved' or s.task_id::text is distinct from task_id then$sql$,
      $sql$    if s.task_id::text is distinct from task_id
      or not exists (select 1 from public.eligible_vote_entries(gs) e where e.id = s.id)
    then$sql$),
    ('public.submit_ballot(uuid, jsonb)',
      $sql$      select 1 from public.submissions s2
      where s2.task_id = t.id and s2.status = 'approved'
        and s2.team_id <> voter.team_id
        and gs.game_start is not null
        and (gs.test_mode
          or s2.created_at < gs.game_start + make_interval(mins => gs.hard_limit_minutes))
        and (gs.ended_at is null or s2.created_at <= gs.ended_at))$sql$,
      $sql$      select 1 from public.eligible_vote_entries(gs) e
      where e.task_id = t.id and e.team_id <> voter.team_id)$sql$),
    ('public.submit_ballot(uuid, jsonb)',
      '  update public.vote_ballots set picks = total where person_id = voter.id;',
      $sql$  update public.vote_ballots set picks = total where person_id = voter.id;
  if not exists (
    select 1 from public.people p
    where p.team_id is not null and not exists (
      select 1 from public.vote_ballots ballot where ballot.person_id = p.id)
  ) then
    perform public.finalise_vote_rounds();
  end if;$sql$),
    ('public.results_archive()',
      $sql$        'ended_at', gs.ended_at,$sql$,
      $sql$        'ended_at', gs.ended_at,
        'results_finalised_at', gs.results_finalised_at,$sql$),
    ('public.export_game_results()',
      E'  doc jsonb := public.results_archive();\nbegin',
      $sql$  doc jsonb;
begin
  perform 1 from public.game_state where id = 1 and results_finalised_at is not null for share;
  if not found then
    raise exception 'Results are not finalised yet' using errcode = 'P17XF';
  end if;
  doc := public.results_archive();$sql$),
    ('public.acknowledge_game_results_export(text)',
      '  perform 1 from public.game_state where id = 1 for update;',
      $sql$  perform 1 from public.game_state where id = 1 and results_finalised_at is not null for update;
  if not found then
    raise exception 'Results are not finalised yet' using errcode = 'P17XF';
  end if;$sql$),
    ('public.host_clock_reset(boolean, boolean)',
      'ended_at = null, votes_open_at = null,',
      E'ended_at = null, votes_open_at = null,\n    results_exported_at = null, results_fingerprint = null,')
  ) as patches(fn, anchor, replacement) loop
    def := pg_get_functiondef(patch.fn::regprocedure);
    if strpos(def, patch.anchor) = 0 then
      raise exception 'Vote then finalise: % definition drifted (missing %)', patch.fn, patch.anchor;
    end if;
    execute replace(def, patch.anchor, patch.replacement);
  end loop;

  foreach fn in array array[
    'public.reset_game(jsonb, boolean)',
    'public.host_game_restart(boolean, numeric, numeric, numeric, integer, integer, integer, boolean)',
    'public.host_clock_reset(boolean, boolean)'
  ] loop
    def := pg_get_functiondef(fn::regprocedure);
    if strpos(def, reset_anchor) = 0 or strpos(def, 'ended_at = null,') = 0 then
      raise exception 'Vote then finalise: % reset definition drifted', fn;
    end if;
    execute replace(replace(replace(def, reset_anchor,
      $sql$    if gs.results_finalised_at is null then
      raise exception 'Close voting before resetting or restarting the game' using errcode = 'P17XF';
    elsif gs.results_exported_at is null or gs.results_exported_at < gs.results_finalised_at then$sql$),
      'Results were not exported after the game ended',
      'Results were not exported after finalisation'),
      'ended_at = null,', 'ended_at = null, results_finalised_at = null,');
  end loop;
end;
$$;
