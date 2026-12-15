-- P-1569 / P-1571 / P-1574: two read surfaces over the standing trivia round.
--
-- get_trivia_progress() is HOST-ONLY (service_role through host-op's
-- `trivia-progress`): one row per person — seat/pool membership, whether their
-- attempt is submitted, the submitted score out of the round's question count,
-- and a `place` that orders exactly like close_trivia (score desc, elapsed asc,
-- submitted asc, person_id) so the host can rank the pool BEFORE captains are
-- chosen. The persisted `rank` fills in after the host closes the round.
--
-- get_trivia_review(p_person) is PLAYER-SCOPED (no host code, through
-- host-op's `trivia-review`): the submitted attempt of the person id the caller
-- names, resolved against the private key, one entry per question with that
-- attempt's pick, the correct option, and the match verdict. This is the ONE
-- sanctioned way the answer key leaves SQL, and only after the attempt it
-- belongs to is submitted (a submission is final — one attempt per cycle,
-- changed answers refused — so the resolved key cannot still change a score).
-- The person id is client-asserted like every other player action (accepted
-- trust model, see AGENTS.md): host-op forwards any uuid and the SQL scopes by
-- p_person alone, so one player can read another SUBMITTED player's review. The
-- trivia_answer_key TABLE stays RLS deny-all with no anon grant and outside the
-- realtime publication; neither function is executable by anon or
-- authenticated.

-- ---------------------------------------------------------------------------
-- (a) Host progress read: everyone, ranked by trivia score, unplayed last.
-- ---------------------------------------------------------------------------
create function public.get_trivia_progress()
returns jsonb
language sql
stable
set search_path = ''
as $$
  with round as (
    -- Exactly one row: a round that never started reports everyone unplayed.
    select (select cycle from public.draft_state order by cycle desc limit 1) as cycle
  ), total as (
    select count(*) as questions
    from public.trivia_questions q join round r on q.cycle = r.cycle
    where q.active
  ), scored as (
    select p.id, p.name, p.team_id, p.small_team,
           a.submitted_at, a.score, a.rank,
           case when a.submitted_at is null then null else row_number() over (
             order by a.score desc nulls last, a.elapsed_ms asc nulls last,
                      a.submitted_at asc nulls last, p.id asc)
           end as place
    from public.people p
    left join round r on true
    left join public.trivia_attempts a
      on a.person_id = p.id and a.cycle = r.cycle
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'personId', s.id,
      'name', s.name,
      'teamId', s.team_id,
      'smallTeam', s.small_team,
      'submitted', s.submitted_at is not null,
      'score', s.score,
      'total', total.questions,
      'rank', s.rank,
      'place', s.place)
    order by s.place nulls last, s.name, s.id), '[]'::jsonb)
  from scored s cross join total;
$$;

-- ---------------------------------------------------------------------------
-- (b) Player review: one person's submitted attempt, key resolved.
--
-- SECURITY INVOKER on purpose: the caller's service_role privileges decide
-- what it may read, and the key table is never granted to anyone. That means
-- the option matcher below must be executable by service_role too — without
-- the grant this function raises "permission denied for function
-- norm_option_match" (P-1571).
-- ---------------------------------------------------------------------------
create function public.get_trivia_review(p_person uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  ds public.draft_state;
  a public.trivia_attempts;
begin
  select * into ds from public.draft_state order by cycle desc limit 1;
  if not found then
    raise exception 'Trivia has not started yet' using errcode = 'P17TC';
  end if;
  select * into a from public.trivia_attempts
    where cycle = ds.cycle and person_id = p_person;
  if not found then
    raise exception 'Fetch the questions before the review' using errcode = 'P17TC';
  end if;
  if a.submitted_at is null then
    raise exception 'Submit your answers before the review' using errcode = 'P17TC';
  end if;
  return jsonb_build_object(
    'cycle', ds.cycle,
    'score', a.score,
    'total', (select count(*) from public.trivia_questions q
              where q.cycle = ds.cycle and q.active),
    'questions', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', q.id,
          'ordinal', q.ordinal,
          'prompt', q.prompt,
          'picked', a.answers ->> q.id::text,
          'correct', ak.correct_option,
          'isCorrect', a.answers ? q.id::text
            and public.norm_option_match(ak.correct_option, a.answers ->> q.id::text))
        order by q.ordinal)
      from public.trivia_questions q
      join public.trivia_answer_key ak on ak.question_id = q.id
      where q.cycle = ds.cycle and q.active), '[]'::jsonb));
end;
$$;

revoke all on function public.get_trivia_progress(), public.get_trivia_review(uuid)
  from public, anon, authenticated;
grant execute on function public.get_trivia_progress(), public.get_trivia_review(uuid)
  to service_role;
-- P-1571: get_trivia_review is SECURITY INVOKER, so the option matcher it calls
-- must be executable by the calling role. Scoped to service_role: the review is
-- the only invoker-side caller, anon still cannot reach it.
grant execute on function public.norm_option_match(text, text) to service_role;
