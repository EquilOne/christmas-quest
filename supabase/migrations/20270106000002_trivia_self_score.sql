create or replace function public.submit_trivia(p_person uuid, p_answers jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ds public.draft_state;
  a public.trivia_attempts;
  n_keys int;
  n_known int;
  k text;
  v jsonb;
  v_score int;
  v_total int;
  elapsed bigint;
  v_submitted_at timestamptz;
begin
  select * into ds from public.draft_state order by cycle desc limit 1 for update;
  if not found then
    raise exception 'Trivia has not started yet' using errcode = 'P17TC';
  end if;
  select * into a from public.trivia_attempts
    where cycle = ds.cycle and person_id = p_person for update;
  if not found then
    raise exception 'Fetch the questions before submitting' using errcode = 'P17TC';
  end if;
  select count(*) into v_total
    from public.trivia_questions q where q.cycle = ds.cycle and q.active;

  if a.submitted_at is not null then
    if a.answers is not distinct from p_answers then
      return jsonb_build_object('status', 'submitted', 'submittedAt', a.submitted_at,
        'score', a.score, 'total', v_total);
    end if;
    raise exception 'Trivia answers already submitted — one attempt per person'
      using errcode = 'P17TC';
  end if;
  if ds.phase is distinct from 'idle' then
    raise exception 'Trivia is closed (phase: %)', ds.phase using errcode = 'P17TC';
  end if;
  if jsonb_typeof(p_answers) is distinct from 'object' then
    raise exception 'Answers must be an object of question id → option value';
  end if;

  select count(*) into n_keys from jsonb_each(p_answers) e;
  select count(*) into n_known
    from jsonb_each(p_answers) e
    join public.trivia_questions q
      on q.cycle = ds.cycle and q.active and q.id::text = e.key;
  if n_keys <> n_known then
    raise exception 'Answers include an unknown question id';
  end if;
  for k, v in select e.key, e.value from jsonb_each(p_answers) e loop
    if jsonb_typeof(v) not in ('string', 'number') then
      raise exception 'Each answer must be an option value (string or number)';
    end if;
    if char_length(v #>> '{}') not between 1 and 120 then
      raise exception 'Each answer must be 1–120 characters';
    end if;
    if not exists (
      select 1 from public.trivia_questions q
      where q.id::text = k and q.cycle = ds.cycle and q.active
        and exists (select 1 from jsonb_array_elements(q.options) as t(o)
                    where public.norm_option_match(o #>> '{}', v #>> '{}'))) then
      raise exception 'Answer for % is not one of the options', k;
    end if;
  end loop;

  select count(*) into v_score
    from jsonb_each(p_answers) e
    join public.trivia_questions q
      on q.cycle = ds.cycle and q.active and q.id::text = e.key
    join public.trivia_answer_key ak on ak.question_id = q.id
    where public.norm_option_match(ak.correct_option, e.value #>> '{}');
  elapsed := greatest(0,
    extract(epoch from (clock_timestamp() - a.started_at)) * 1000)::bigint;
  update public.trivia_attempts
    set answers = p_answers, submitted_at = clock_timestamp(),
        score = v_score, elapsed_ms = elapsed
    where cycle = ds.cycle and person_id = p_person
    returning submitted_at into v_submitted_at;
  return jsonb_build_object('status', 'submitted', 'submittedAt', v_submitted_at,
    'score', v_score, 'total', v_total);
end;
$$;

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
    select * into o from public.captain_offers
      where cycle = ds.cycle and person_id = p_person
        and status in ('pending', 'accepted');
  end if;
  select count(*) into pending from public.captain_offers
    where cycle = ds.cycle and status = 'pending';
  select count(*) into empty_teams from public.teams where captain_person_id is null;
  select count(*) into total_teams from public.teams;
  select count(*) into eligible
    from public.trivia_attempts a2
    where a2.cycle = ds.cycle and a2.rank is not null
      and not exists (select 1 from public.captain_offers o2
                      where o2.cycle = ds.cycle and o2.person_id = a2.person_id)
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

create function public.get_trivia_scores()
returns jsonb
language sql
stable
set search_path = ''
as $$
  with round as (
    select cycle from public.draft_state order by cycle desc limit 1
  ), total as (
    select count(*) as questions
    from public.trivia_questions q join round r using (cycle)
    where q.active
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'personId', p.id, 'name', p.name, 'rank', a.rank, 'score', a.score,
      'total', total.questions) order by a.rank), '[]'::jsonb)
  from public.trivia_attempts a
  join round r using (cycle)
  join public.people p on p.id = a.person_id
  cross join total
  where a.rank is not null;
$$;

revoke all on function public.get_trivia_scores() from public, anon, authenticated;
grant execute on function public.get_trivia_scores() to service_role;
