do $$
declare
  open_at timestamptz;
begin
  select votes_open_at into open_at from public.game_state where id = 1 for update;
  if open_at is not null then
    raise exception 'Cannot migrate while a ballot is open. Finalise voting and export results first.';
  end if;
end;
$$;

alter table public.bonuses
  add column creation_order bigint generated always as identity,
  add column automatic_vote boolean not null default false,
  add column ballot_selected boolean not null default false;

create function public.guard_selected_vote_bonus()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'That vote has already opened. Change the bonus before the ballot opens.'
    using errcode = 'P17VF';
end;
$$;

create trigger guard_selected_vote_bonus before update on public.bonuses
  for each row when (old.ballot_selected and (
    old.config is distinct from new.config
    or old.rule_type is distinct from new.rule_type
    or old.active is distinct from new.active))
  execute function public.guard_selected_vote_bonus();

create or replace function public.ensure_task_vote_bonus()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  insert into public.bonuses (name, points, rule_type, config, automatic_vote)
  select 'Best entry: ' || new.title, 10, 'vote', jsonb_build_object('task_id', new.id), true
  where not exists (
    select 1 from public.bonuses b
    where b.rule_type = 'vote' and b.config->>'task_id' = new.id::text
      and b.active and b.config->>'judged' is distinct from 'true'
  );
  return new;
end;
$$;

create or replace function public.vote_is_open(p_bonus uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.bonuses b cross join public.game_state gs
    where b.id = p_bonus and gs.id = 1 and b.ballot_selected
      and gs.ended_at is not null and gs.votes_open_at is not null
      and gs.results_finalised_at is null
  );
$$;

create function public.clear_vote_bonus_selection()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.bonuses set ballot_selected = false where ballot_selected;
  return null;
end;
$$;

revoke all on function public.clear_vote_bonus_selection()
  from public, anon, authenticated, service_role;

create trigger clear_vote_bonus_selection after update of votes_open_at on public.game_state
  for each row when (old.votes_open_at is not null and new.votes_open_at is null)
  execute function public.clear_vote_bonus_selection();

create or replace function public.finalise_vote_rounds()
returns jsonb
language plpgsql set search_path = ''
as $$
declare
  b record;
  results jsonb := '[]'::jsonb;
begin
  for b in
    select bon.id, t.id as task_id, t.title
    from public.bonuses bon
    join public.tasks t on t.id::text = bon.config->>'task_id'
    where bon.ballot_selected
    order by t.title, bon.id
  loop
    update public.bonuses set ballot_selected = false where id = b.id;
    results := results || jsonb_build_array(
      public.award_vote_round(b.id) || jsonb_build_object(
        'bonusId', b.id, 'taskId', b.task_id, 'taskTitle', b.title));
    update public.bonuses set active = true where id = b.id;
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

  lock table public.bonuses in share row exclusive mode;

  insert into public.bonuses (name, points, rule_type, config, automatic_vote)
  select 'Best entry: ' || t.title, 10, 'vote', jsonb_build_object('task_id', t.id), true
  from public.tasks t
  where t.votable and not exists (
    select 1 from public.bonuses b
    where b.rule_type = 'vote' and b.config->>'task_id' = t.id::text
      and b.active and b.config->>'judged' is distinct from 'true'
  );

  -- Freeze one bonus per task: newest active explicit row, then the automatic fallback.
  update public.bonuses set ballot_selected = false where ballot_selected;
  with selected as (
    select distinct on (t.id) b.id
    from public.tasks t
    join public.bonuses b on b.config->>'task_id' = t.id::text
    where t.votable and b.rule_type = 'vote' and b.active
      and b.config->>'judged' is distinct from 'true'
    order by t.id, b.automatic_vote, b.creation_order desc
  )
  update public.bonuses b set ballot_selected = true, vote_round = b.vote_round + 1
  from selected where b.id = selected.id;
  get diagnostics opened = row_count;

  if opened = 0 or not exists (
    select 1
    from public.eligible_vote_entries(gs) e
    join public.bonuses b on b.config->>'task_id' = e.task_id::text and b.ballot_selected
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

do $$
declare
  def text := pg_get_functiondef('public.submit_ballot(uuid, jsonb)'::regprocedure);
  pick_gate constant text :=
    $pick$if b.rule_type <> 'vote' or b.config->>'judged' = 'true' or not b.active
      or not exists (select 1 from public.tasks t where t.id::text = task_id and t.votable)$pick$;
  coverage_gate constant text :=
    $coverage$where b2.rule_type = 'vote' and b2.active
        and b2.config->>'judged' is distinct from 'true'$coverage$;
begin
  if strpos(def, pick_gate) = 0 or strpos(def, coverage_gate) = 0 then
    raise exception 'One bonus per ballot task: submit_ballot definition drifted';
  end if;
  execute replace(replace(def, pick_gate, 'if not b.ballot_selected'),
    coverage_gate, 'where b2.ballot_selected');
end;
$$;
