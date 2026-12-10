create or replace function public.reset_trivia(p_questions jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  q jsonb;
  n int := 0;
  prompt text;
  opts jsonb;
  answer jsonb;
  opt jsonb;
  opt_text text;
  seen text[];
begin
  if jsonb_typeof(coalesce(p_questions->'questions', 'null'::jsonb)) is distinct from 'array' then
    raise exception 'Trivia payload must be {"questions": [...]}';
  end if;

  for q in select * from jsonb_array_elements(p_questions->'questions') loop
    n := n + 1;
    prompt := q->>'prompt';
    opts := q->'options';
    answer := q->'answer';
    if (q->>'ordinal')::int is distinct from n then
      raise exception 'Questions must be ordinals 1..8 in order (position % has ordinal %)',
        n, q->>'ordinal';
    end if;
    if prompt is null or char_length(prompt) not between 1 and 200 then
      raise exception 'Question prompt must be 1–200 characters';
    end if;
    if jsonb_typeof(opts) is distinct from 'array'
      or jsonb_array_length(opts) not between 2 and 6 then
      raise exception 'Question options must be an array of 2–6 strings or numbers';
    end if;
    seen := '{}';
    for opt in select o from jsonb_array_elements(opts) as t(o) loop
      if jsonb_typeof(opt) not in ('string', 'number') then
        raise exception 'Each option must be a string or number (1–120 characters)'
          using detail = 'Question ' || n::text || ' has an option of type '
            || coalesce(jsonb_typeof(opt), 'null');
      end if;
      opt_text := opt #>> '{}';
      if char_length(opt_text) not between 1 and 120 then
        raise exception 'Each option must be 1–120 characters';
      end if;
      if opt_text = any(seen)
        or exists (select 1 from unnest(seen) as s(s)
                   where public.norm_option_match(s.s, opt_text)) then
        raise exception 'Options must not repeat';
      end if;
      seen := seen || opt_text;
    end loop;
    if jsonb_typeof(answer) not in ('string', 'number') or not exists (
      select 1 from jsonb_array_elements(opts) as t(o)
      where public.norm_option_match(o #>> '{}', answer #>> '{}')) then
      raise exception 'Answer must be one of the options (question %)', n;
    end if;
  end loop;
  if n <> 8 then
    raise exception 'Exactly 8 questions are required (got %)', n;
  end if;

  perform public.clear_onboarding_chain();
  delete from public.trivia_questions where true;
  with ins as (
    insert into public.trivia_questions (cycle, ordinal, prompt, options, active)
    select 1, (qe->>'ordinal')::int, qe->>'prompt', qe->'options', true
    from jsonb_array_elements(p_questions->'questions') qe
    returning id, ordinal
  )
  insert into public.trivia_answer_key (question_id, correct_option)
  select i.id, e.value->>'answer'
  from ins i
  join jsonb_array_elements(p_questions->'questions') e
    on (e.value->>'ordinal')::int = i.ordinal;

  insert into public.draft_state (cycle, phase, team_count, current_pick_index)
  select 1, 'idle', count(*), 0 from public.teams
  on conflict (cycle) do nothing;

  return jsonb_build_object('questions', n);
end;
$$;
