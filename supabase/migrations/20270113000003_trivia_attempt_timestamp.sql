create or replace function public.get_trivia_questions(p_person uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cycle int;
  attempt jsonb;
begin
  attempt := public.start_trivia_attempt(p_person);
  v_cycle := (attempt->>'cycle')::int;
  if (attempt->>'submitted')::boolean then
    raise exception 'Trivia already submitted — one attempt per person' using errcode = 'P17TC';
  end if;
  return jsonb_build_object(
    'cycle', v_cycle,
    'startedAt', attempt->'startedAt',
    'questions', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', q.id, 'ordinal', q.ordinal, 'prompt', q.prompt, 'options', q.options)
        order by q.ordinal)
      from public.trivia_questions q
      where q.cycle = v_cycle and q.active
    ), '[]'::jsonb)
  );
end;
$$;
