-- P-1519 trivia/captain-offers suite. Runs (via tests/run-sql.sh) on the
-- disposable cluster after tests/identity.sql, reusing its assertion helpers
-- (p1517_assert / p1517_fails — they persist as real functions). Pins:
-- the private answer key is anon-invisible AND not in the realtime
-- publication, exactly-12-per-round, one attempt with idempotent-equal /
-- refused-different submissions, person-scoped score after submission,
-- rank and host leaderboard only after close, the player-scoped key-resolved
-- review (P-1571) and the host completion/score progress read (P-1569/P-1574),
-- deterministic ranking including
-- an exact tie, captain offers without deadlines,
-- transactional accept/pass returning STATUS objects (no raises for
-- onboarding state), idempotent starts, teams locked during offers/draft
-- with the force + restart-captains recovery paths, seat-clearing resets,
-- and the seed=reset wipe.

\set ON_ERROR_STOP on

-- ---------------------------------------------------------------------------
-- Fixtures: 3 teams, 6 people.
-- ---------------------------------------------------------------------------
delete from public.teams where join_code in ('DFT1', 'DFT2');
insert into public.teams (id, join_code, color) values
  ('11111111-1010-1010-1010-101010101010', 'TRVA', '#ff0000'),
  ('11111111-2020-2020-2020-202020202020', 'TRVB', '#00ff00'),
  ('11111111-3030-3030-3030-303030303030', 'TRVC', '#0000ff');

insert into public.people (id, name, name_key) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Ada', 'ada'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'Ben', 'ben'),
  ('aaaaaaaa-0000-0000-0000-000000000003', 'Cleo', 'cleo'),
  ('aaaaaaaa-0000-0000-0000-000000000004', 'Dov', 'dov'),
  ('aaaaaaaa-0000-0000-0000-000000000005', 'Eve', 'eve'),
  ('aaaaaaaa-0000-0000-0000-000000000006', 'Finn', 'finn');

-- The private surfaces are never in the realtime publication; the public
-- draft surfaces are.
select p1517_assert(not exists (
  select 1 from pg_publication_tables
  where pubname = 'supabase_realtime'
    and tablename in ('trivia_answer_key', 'trivia_attempts')),
  'answer key and attempts must not be in the realtime publication');
select p1517_assert((select count(*) from pg_publication_tables
    where pubname = 'supabase_realtime'
      and tablename in ('draft_state', 'draft_order', 'draft_log', 'captain_offers')) = 4,
  'the draft surfaces are in the realtime publication');

-- ---------------------------------------------------------------------------
-- Seed: 12 questions; Q1..Q12 correct options are Alpha..Delta cycling so
-- submissions can be crafted to exact scores. Q1→Alpha, Q2→Bravo, Q3→Charlie,
-- Q4→Delta, Q5→Alpha, Q6→Bravo, Q7→Charlie, Q8→Delta, Q9→Alpha, Q10→Bravo,
-- Q11→Charlie, Q12→Delta.
-- ---------------------------------------------------------------------------
select p1517_fails('P17TC', 'has not started', 'select public.start_trivia_attempt(null::uuid)');
select '{"questions": [
  {"ordinal":1,"prompt":"P1","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Alpha"},
  {"ordinal":2,"prompt":"P2","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Bravo"},
  {"ordinal":3,"prompt":"P3","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Charlie"},
  {"ordinal":4,"prompt":"P4","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Delta"},
  {"ordinal":5,"prompt":"P5","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Alpha"},
  {"ordinal":6,"prompt":"P6","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Bravo"},
  {"ordinal":7,"prompt":"P7","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Charlie"},
  {"ordinal":8,"prompt":"P8","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Delta"},
  {"ordinal":9,"prompt":"P9","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Alpha"},
  {"ordinal":10,"prompt":"P10","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Bravo"},
  {"ordinal":11,"prompt":"P11","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Charlie"},
  {"ordinal":12,"prompt":"P12","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Delta"}
 ]}' as trivia_seed \gset

select p1517_assert((public.reset_trivia(:'trivia_seed') ->> 'questions') = '12',
  'reset_trivia returns the count');
select p1517_assert((select count(*) = 1 and bool_and(
    cycle = 1 and phase = 'idle' and team_count = 3 and current_pick_index = 0)
  from public.draft_state), 'the initial seed opens exactly one idle round');
select public.reset_trivia(:'trivia_seed');
select p1517_assert((select count(*) = 1 and bool_and(phase = 'idle')
  from public.draft_state), 'seeding twice still leaves one idle round');

select p1517_assert((select count(*) from public.trivia_questions) = 12, '12 questions seeded');
select p1517_assert((select count(*) from public.trivia_answer_key) = 12, '12 answer keys seeded');
select p1517_assert((select count(*) from public.trivia_questions where not active) = 0,
  'all seeded questions are active');

-- A bad payload must be refused BEFORE any write: the standing round survives.
select p1517_fails('P0001', 'Exactly 12', $f$select public.reset_trivia('{"questions": [
  {"ordinal":1,"prompt":"P1","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":2,"prompt":"P2","options":["Alpha","Bravo"],"answer":"Bravo"},
  {"ordinal":3,"prompt":"P3","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":4,"prompt":"P4","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":5,"prompt":"P5","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":6,"prompt":"P6","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":7,"prompt":"P7","options":["Alpha","Bravo"],"answer":"Alpha"}
 ]}')$f$);
select p1517_fails('P0001', 'one of the options', $f$select public.reset_trivia('{"questions": [
  {"ordinal":1,"prompt":"P1","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":2,"prompt":"P2","options":["Alpha","Bravo"],"answer":"Bravo"},
  {"ordinal":3,"prompt":"P3","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":4,"prompt":"P4","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":5,"prompt":"P5","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":6,"prompt":"P6","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":7,"prompt":"P7","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":8,"prompt":"P8","options":["Alpha","Bravo"],"answer":"Nope"}
 ]}')$f$);
select p1517_fails('P0001', 'ordinals 1..12', $f$select public.reset_trivia('{"questions": [
  {"ordinal":1,"prompt":"P1","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":1,"prompt":"P2","options":["Alpha","Bravo"],"answer":"Bravo"},
  {"ordinal":3,"prompt":"P3","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":4,"prompt":"P4","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":5,"prompt":"P5","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":6,"prompt":"P6","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":7,"prompt":"P7","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":8,"prompt":"P8","options":["Alpha","Bravo"],"answer":"Bravo"},
  {"ordinal":9,"prompt":"P9","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":10,"prompt":"P10","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":11,"prompt":"P11","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":12,"prompt":"P12","options":["Alpha","Bravo"],"answer":"Bravo"}
 ]}')$f$);
-- Option elements: strings or numbers only (booleans/objects rejected with
-- an actionable type error); a number and its string twin are duplicates.
select p1517_fails('P0001', 'Each option must be a string or number', $f$select public.reset_trivia('{"questions": [
  {"ordinal":1,"prompt":"P1","options":["Alpha",true],"answer":"Alpha"},
  {"ordinal":2,"prompt":"P2","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":3,"prompt":"P3","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":4,"prompt":"P4","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":5,"prompt":"P5","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":6,"prompt":"P6","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":7,"prompt":"P7","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":8,"prompt":"P8","options":["Alpha","Bravo"],"answer":"Bravo"}
 ]}')$f$);
select p1517_fails('P0001', 'Options must not repeat', $f$select public.reset_trivia('{"questions": [
  {"ordinal":1,"prompt":"P1","options":[7,"7"],"answer":7},
  {"ordinal":2,"prompt":"P2","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":3,"prompt":"P3","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":4,"prompt":"P4","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":5,"prompt":"P5","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":6,"prompt":"P6","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":7,"prompt":"P7","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":8,"prompt":"P8","options":["Alpha","Bravo"],"answer":"Bravo"}
 ]}')$f$);
select p1517_assert((select count(*) from public.trivia_questions) = 12,
  'a refused payload leaves the standing round intact');

-- Exactly 12 active per round, enforced outside seeding too (fresh cycle so
-- the row-level ordinal guard doesn't fire first).
select p1517_fails('P0001', 'exactly 12',
  $f$insert into public.trivia_questions (cycle, ordinal, prompt, options)
   values (2, 1, 'P9', '["Alpha","Bravo"]'::jsonb)$f$);
select p1517_assert((select count(*) from public.trivia_questions) = 12,
  'the rejected 9th question is gone');

-- ---------------------------------------------------------------------------
-- Anon surface: questions + draft tables readable; the answer key and the
-- attempts (they hold submitted answers) are denied at grants AND RLS.
-- ---------------------------------------------------------------------------
select p1517_assert(not has_table_privilege('anon', 'public.trivia_answer_key', 'select'),
  'anon must hold NO select on the answer key');
select p1517_assert(not has_table_privilege('anon', 'public.trivia_attempts', 'select'),
  'anon must hold NO select on attempts');
select p1517_assert(has_table_privilege('anon', 'public.trivia_questions', 'select')
  and has_table_privilege('anon', 'public.draft_state', 'select')
  and has_table_privilege('anon', 'public.draft_order', 'select')
  and has_table_privilege('anon', 'public.draft_log', 'select')
  and has_table_privilege('anon', 'public.captain_offers', 'select'),
  'anon holds the public-safe read set');
select p1517_assert(has_table_privilege('service_role', 'public.trivia_answer_key', 'select'),
  'service_role reads the answer key (host-op)');
select p1517_assert(has_function_privilege('anon', 'public.get_onboarding_state(uuid)', 'execute'),
  'get_onboarding_state is the one anon RPC');
select p1517_assert(not has_function_privilege('anon', 'public.submit_trivia(uuid, jsonb)', 'execute')
  and not has_function_privilege('anon', 'public.reset_trivia(jsonb)', 'execute')
  and has_function_privilege('service_role', 'public.submit_trivia(uuid, jsonb)', 'execute'),
  'writes are service_role only');
select p1517_assert(has_function_privilege('service_role', 'public.get_trivia_scores()', 'execute')
  and not has_function_privilege('anon', 'public.get_trivia_scores()', 'execute')
  and not has_function_privilege('authenticated', 'public.get_trivia_scores()', 'execute'),
  'the trivia leaderboard is service_role only');

-- P-1569/P-1571: both new reads are service_role only — the host progress
-- list and the player's key-resolved review never reach anon.
select p1517_assert(
  has_function_privilege('service_role', 'public.get_trivia_progress()', 'execute')
  and not has_function_privilege('anon', 'public.get_trivia_progress()', 'execute')
  and not has_function_privilege('authenticated', 'public.get_trivia_progress()', 'execute'),
  'trivia progress is service_role only');
select p1517_assert(
  has_function_privilege('service_role', 'public.get_trivia_review(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.get_trivia_review(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.get_trivia_review(uuid)', 'execute'),
  'the trivia review is service_role only');
-- P-1571: the review is SECURITY INVOKER and calls this matcher, so service_role
-- needs execute on it; anon still cannot reach it (the key stays unreadable).
select p1517_assert(
  has_function_privilege('service_role', 'public.norm_option_match(text, text)', 'execute')
  and not has_function_privilege('anon', 'public.norm_option_match(text, text)', 'execute')
  and not has_function_privilege('authenticated', 'public.norm_option_match(text, text)', 'execute'),
  'the option matcher is reachable by service_role and no one else');

set role anon;
select p1517_fails('42501', '', 'select * from public.trivia_answer_key');
select p1517_fails('42501', '', 'select * from public.trivia_attempts');
select p1517_assert((select count(*) from public.trivia_questions) = 12,
  'anon can read the questions');
select p1517_assert((select count(*) from public.draft_state) = 1, 'anon can read draft_state');
select p1517_assert(public.get_onboarding_state(null) ->> 'phase' = 'idle',
  'anon sees trivia open after seeding without host action');
reset role;

-- ---------------------------------------------------------------------------
-- Lifecycle: start → attempts → submissions.
-- ---------------------------------------------------------------------------
select p1517_assert((public.start_trivia() ->> 'status') = 'already_started',
  'host start after seeding is idempotent');

-- Question fetch starts the attempt idempotently (started_at recorded once).
select public.get_trivia_questions('aaaaaaaa-0000-0000-0000-000000000001'::uuid);
select public.get_trivia_questions('aaaaaaaa-0000-0000-0000-000000000001'::uuid);
select p1517_assert((select count(*) from public.trivia_attempts
    where person_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 1,
  'repeated fetches converge on one attempt');
select p1517_assert(
  (public.get_trivia_questions('aaaaaaaa-0000-0000-0000-000000000001')->>'startedAt')::timestamptz =
  (select started_at from public.trivia_attempts
    where person_id = 'aaaaaaaa-0000-0000-0000-000000000001'),
  'question fetch returns the persisted attempt timestamp');
select p1517_assert(not exists (
  select 1 from public.get_trivia_questions('aaaaaaaa-0000-0000-0000-000000000001'::uuid) as g,
    jsonb_array_elements(g->'questions') q
  where q ? 'answer'),
  'served questions never carry an answer field');

-- P-1571: the key-resolved review exists ONLY for a submitted attempt.
select p1517_fails('P17TC', 'Submit your answers',
  $f$select public.get_trivia_review('aaaaaaaa-0000-0000-0000-000000000001'::uuid)$f$);
select p1517_fails('P17TC', 'Fetch the questions before the review',
  $f$select public.get_trivia_review('aaaaaaaa-0000-0000-0000-000000000006'::uuid)$f$);
set role anon;
select p1517_fails('42501', '', 'select public.get_trivia_review(''aaaaaaaa-0000-0000-0000-000000000001''::uuid)');
select p1517_fails('42501', '', 'select public.get_trivia_progress()');
reset role;

-- P-1569/P-1574: before anyone plays, the host progress read lists every
-- player as unplayed (no place, no score) in name order. Scoped to this
-- suite's six people — earlier suites leave their own rows behind.
select p1517_assert((select jsonb_agg(entry - 'personId' order by position)
  from jsonb_array_elements(public.get_trivia_progress()) with ordinality as p(entry, position)
  where entry ->> 'name' in ('Ada', 'Ben', 'Cleo', 'Dov', 'Eve', 'Finn'))
  = '[
    {"name":"Ada","teamId":null,"smallTeam":false,"submitted":false,"score":null,"total":12,"rank":null,"place":null},
    {"name":"Ben","teamId":null,"smallTeam":false,"submitted":false,"score":null,"total":12,"rank":null,"place":null},
    {"name":"Cleo","teamId":null,"smallTeam":false,"submitted":false,"score":null,"total":12,"rank":null,"place":null},
    {"name":"Dov","teamId":null,"smallTeam":false,"submitted":false,"score":null,"total":12,"rank":null,"place":null},
    {"name":"Eve","teamId":null,"smallTeam":false,"submitted":false,"score":null,"total":12,"rank":null,"place":null},
    {"name":"Finn","teamId":null,"smallTeam":false,"submitted":false,"score":null,"total":12,"rank":null,"place":null}
  ]'::jsonb,
  'host progress starts with every player unplayed and no scores');

select public.start_trivia_attempt('aaaaaaaa-0000-0000-0000-000000000002'::uuid);
select public.start_trivia_attempt('aaaaaaaa-0000-0000-0000-000000000003'::uuid);
select public.start_trivia_attempt('aaaaaaaa-0000-0000-0000-000000000004'::uuid);
select public.start_trivia_attempt('aaaaaaaa-0000-0000-0000-000000000005'::uuid);

-- Craft answers from the live question ids (stable order by ordinal).
create temp table _q as
  select id, ordinal, correct_option, options from public.trivia_questions q
    join public.trivia_answer_key k on k.question_id = q.id
  where q.cycle = 1;

-- answers_for(through): correct for ordinals ≤ through, wrong otherwise —
-- Ada 8, Ben 6, Cleo 6 (exact tie with Ben), Dov 1, Eve 0.
create function pg_temp._answers_for(p_through int) returns jsonb
language plpgsql as $$
declare
  result jsonb;
begin
  select jsonb_object_agg(
    q.id::text,
    case when q.ordinal <= p_through then q.correct_option
         else (select o from jsonb_array_elements_text(q.options) as t(o)
               where o <> q.correct_option limit 1) end
    order by q.ordinal)
  into result from _q q;
  return coalesce(result, '{}'::jsonb);
end;
$$;

select p1517_fails('P0001', 'unknown question id',
  $f$select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000001'::uuid,
   '{"ffffffff-ffff-ffff-ffff-ffffffffffff": "Alpha"}'::jsonb)$f$);
-- Numeric values are valid TYPE-wise; 42 is simply not an option.
select p1517_fails('P0001', 'not one of the options',
  $f$select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000001'::uuid,
   (select jsonb_build_object((select id from _q order by ordinal limit 1)::text, 42)))$f$);
select p1517_fails('P0001', 'option value (string or number)',
  $f$select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000001'::uuid,
   (select jsonb_build_object((select id from _q order by ordinal limit 1)::text, true)))$f$);
select p1517_fails('P17TC', 'Fetch the questions before submitting',
  $f$select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000006'::uuid, '{}'::jsonb)$f$);

-- Scoring: Ada 8, Ben 6, Cleo 6 (exact tie with Ben), Dov 1, Eve 0.
select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000001'::uuid, pg_temp._answers_for(12))
  as ada_submit \gset
select p1517_assert(:'ada_submit'::jsonb = (select jsonb_build_object(
    'status', 'submitted', 'submittedAt', submitted_at, 'score', 12, 'total', 12)
    from public.trivia_attempts where person_id = 'aaaaaaaa-0000-0000-0000-000000000001'),
  'fresh submit returns only the timestamp, status and aggregate result');

-- P-1571: Ada's review resolves the key for her own submitted attempt only.
select p1517_assert(public.get_trivia_review('aaaaaaaa-0000-0000-0000-000000000001'::uuid)
    - 'questions'
    = '{"cycle": 1, "score": 12, "total": 12}'::jsonb,
  'the review reports the cycle, score and total');
select p1517_assert((select count(*) from jsonb_array_elements(
    public.get_trivia_review('aaaaaaaa-0000-0000-0000-000000000001'::uuid) -> 'questions')) = 12,
  'the review carries one entry per active question');
select p1517_assert((select bool_and((q ->> 'isCorrect')::boolean
      and q ->> 'correct' is not null and q ->> 'picked' is not null)
    from jsonb_array_elements(
      public.get_trivia_review('aaaaaaaa-0000-0000-0000-000000000001'::uuid) -> 'questions') q),
  'a perfect attempt reviews as twelve correct picks with the key resolved');
select p1517_assert((select q ->> 'correct'
    from jsonb_array_elements(
      public.get_trivia_review('aaaaaaaa-0000-0000-0000-000000000001'::uuid) -> 'questions') q
    where (q ->> 'ordinal')::int = 2) = 'Bravo'
  and (select q ->> 'prompt'
    from jsonb_array_elements(
      public.get_trivia_review('aaaaaaaa-0000-0000-0000-000000000001'::uuid) -> 'questions') q
    where (q ->> 'ordinal')::int = 2) = 'P2',
  'the review entry carries the question text and its correct option');
-- The review runs SECURITY INVOKER, so it must work as the role host-op calls
-- it with — the function grant alone is not enough (P-1571: the key matcher
-- inside it had no service_role grant and every review 400ed).
set role service_role;
select p1517_assert(
  public.get_trivia_review('aaaaaaaa-0000-0000-0000-000000000001'::uuid) -> 'score' = '12'::jsonb,
  'service_role can execute the review (no permission denied on the key matcher)');
reset role;
-- Someone else's unsubmitted attempt is still refused.
select p1517_fails('P17TC', 'Submit your answers',
  $f$select public.get_trivia_review('aaaaaaaa-0000-0000-0000-000000000002'::uuid)$f$);

set role anon;
select p1517_assert((public.get_onboarding_state(
    'aaaaaaaa-0000-0000-0000-000000000002'::uuid) -> 'attempt') - 'startedAt'
    = '{"submittedAt": null}'::jsonb,
  'an unsubmitted attempt has no score, total or rank even after someone else submits');
select p1517_assert(public.get_onboarding_state(null)
    - array['cycle', 'phase', 'version', 'teamCount', 'currentPickIndex',
      'serverTime', 'clockRunning', 'offerLoop', 'autoCaptains', 'candidatesExhausted']
    = '{"attempt": null, "offer": null}'::jsonb,
  'an unscoped poll exposes no attempts, aggregate scores or leaderboard');
reset role;

select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000002'::uuid, pg_temp._answers_for(6));
select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000003'::uuid, pg_temp._answers_for(6));
select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000004'::uuid, pg_temp._answers_for(1));
select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000005'::uuid, pg_temp._answers_for(0));

select p1517_assert((select score from public.trivia_attempts
    where person_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 12, 'Ada scored 12');
select p1517_assert((select score from public.trivia_attempts
    where person_id = 'aaaaaaaa-0000-0000-0000-000000000005') = 0, 'Eve scored 0 (all wrong)');

select p1517_assert(public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000001'::uuid,
    pg_temp._answers_for(12)) = :'ada_submit'::jsonb, 'identical resubmission returns the same result');

set role anon;
select p1517_assert((public.get_onboarding_state(
    'aaaaaaaa-0000-0000-0000-000000000002'::uuid) -> 'attempt') - 'startedAt' - 'submittedAt'
    = '{"score": 6, "total": 12}'::jsonb,
  'a submitted poll returns only the scoped score and total, with no rank or answers');
select p1517_assert((public.get_onboarding_state(
    'aaaaaaaa-0000-0000-0000-000000000005'::uuid) -> 'attempt' -> 'score') = '0'::jsonb,
  'a submitted poll includes a zero score');
reset role;

-- P-1571: a partial score reviews the picks against the key — the wrong ones
-- carry the picked option AND the correct one, the right ones just match.
select p1517_assert((select count(*) from jsonb_array_elements(
    public.get_trivia_review('aaaaaaaa-0000-0000-0000-000000000002'::uuid) -> 'questions') q
    where (q ->> 'isCorrect')::boolean) = 6,
  'Ben reviews six correct of twelve');
select p1517_assert((select q ->> 'picked'
    from jsonb_array_elements(
      public.get_trivia_review('aaaaaaaa-0000-0000-0000-000000000002'::uuid) -> 'questions') q
    where (q ->> 'ordinal')::int = 7) <> 'Charlie'
  and (select q ->> 'correct'
    from jsonb_array_elements(
      public.get_trivia_review('aaaaaaaa-0000-0000-0000-000000000002'::uuid) -> 'questions') q
    where (q ->> 'ordinal')::int = 7) = 'Charlie'
  and (select q ->> 'isCorrect'
    from jsonb_array_elements(
      public.get_trivia_review('aaaaaaaa-0000-0000-0000-000000000002'::uuid) -> 'questions') q
    where (q ->> 'ordinal')::int = 7) = 'false',
  'a wrong pick reviews as wrong with the correct option resolved');

-- Changed answers are refused — one attempt per person.
select p1517_fails('P17TC', 'one attempt per person',
  $f$select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000001'::uuid, pg_temp._answers_for(7))$f$);

-- Pin the exact tie: identical elapsed_ms AND submitted_at — ranking must
-- still be deterministic (person_id breaks it). Direct updates are test-only
-- clock pinning on a disposable cluster.
update public.trivia_attempts set elapsed_ms = 1000, submitted_at = '2026-12-24 12:00:00+00'
  where cycle = 1 and person_id in ('aaaaaaaa-0000-0000-0000-000000000002',
                                    'aaaaaaaa-0000-0000-0000-000000000003');
update public.trivia_attempts set submitted_at = now(), elapsed_ms = 5000
  where cycle = 1 and person_id in ('aaaaaaaa-0000-0000-0000-000000000001',
                                    'aaaaaaaa-0000-0000-0000-000000000004',
                                    'aaaaaaaa-0000-0000-0000-000000000005');

select p1517_assert(public.get_trivia_scores() = '[]'::jsonb,
  'no leaderboard before the round closes');
-- P-1569: `place` already ranks submitted players before the close, while the
-- persisted `rank` is still null and the unplayed player has no place at all.
select p1517_assert((select jsonb_agg(
    (entry ->> 'place') || '/' || coalesce(entry ->> 'rank', 'null') order by position)
  from jsonb_array_elements(public.get_trivia_progress()) with ordinality as p(entry, position)
  where entry ->> 'name' in ('Ada', 'Ben', 'Cleo', 'Dov', 'Eve', 'Finn'))
  = '["1/null","2/null","3/null","4/null","5/null",null]'::jsonb,
  'host progress ranks by place before the close, with rank still null');
select p1517_assert((select count(*) from jsonb_array_elements(public.get_trivia_progress()) p
    where p ->> 'name' = 'Finn' and p -> 'place' = 'null'::jsonb) = 1,
  'an unplayed player has no pre-close place');
alter table public.captain_offers add column expires_at timestamptz not null;
select p1517_fails('23502', 'null value in column "expires_at"', 'select public.close_trivia()');
\ir ../supabase/migrations/20270116000001_captain_offer_default.sql
select p1517_assert((public.close_trivia() ->> 'ranked') = '5', 'close ranks 5 submissions');
select p1517_assert((select phase from public.draft_state) = 'offers', 'close advances to offers');
select p1517_assert((select rank from public.trivia_attempts
    where person_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 1, 'Ada is rank 1');
select p1517_assert((select rank from public.trivia_attempts
    where person_id = 'aaaaaaaa-0000-0000-0000-000000000006') is null,
  'the unsubmitted player is unranked');
select p1517_assert((select rank from public.trivia_attempts where score = 6
    order by person_id limit 1) = 2
  and (select rank from public.trivia_attempts where score = 6
    order by person_id desc limit 1) = 3,
  'exact ties break by person_id (deterministic)');
set role service_role;
select p1517_assert((select jsonb_agg(entry - 'personId' order by position)
  from jsonb_array_elements(public.get_trivia_scores()) with ordinality as scores(entry, position))
  = '[
    {"name":"Ada","rank":1,"score":12,"total":12},
    {"name":"Ben","rank":2,"score":6,"total":12},
    {"name":"Cleo","rank":3,"score":6,"total":12},
    {"name":"Dov","rank":4,"score":1,"total":12},
    {"name":"Eve","rank":5,"score":0,"total":12}
  ]'::jsonb,
  'host leaderboard follows persisted rank without answers or unsubmitted players');
reset role;

select p1517_assert((public.get_onboarding_state(
    'aaaaaaaa-0000-0000-0000-000000000001'::uuid) -> 'attempt') - 'startedAt' - 'submittedAt'
    = '{"score": 12, "total": 12, "rank": 1}'::jsonb,
  'onboarding state adds the scoped rank after close');

-- P-1569/P-1574: after close the host progress read keeps the same order in
-- `place` and fills the persisted `rank`; the unplayed player sorts last.
select p1517_assert((select jsonb_agg(entry ->> 'name' order by position)
  from jsonb_array_elements(public.get_trivia_progress()) with ordinality as p(entry, position)
  where entry ->> 'name' in ('Ada', 'Ben', 'Cleo', 'Dov', 'Eve', 'Finn'))
  = '["Ada","Ben","Cleo","Dov","Eve","Finn"]'::jsonb,
  'host progress ranks submitted players first, unplayed last');
select p1517_assert((select jsonb_agg(
    (entry ->> 'place') || '/' || (entry ->> 'rank') order by position)
  from jsonb_array_elements(public.get_trivia_progress()) with ordinality as p(entry, position)
  where entry ->> 'name' in ('Ada', 'Ben', 'Cleo', 'Dov', 'Eve', 'Finn'))
  = '["1/1","2/2","3/3","4/4","5/5",null]'::jsonb,
  'host progress place matches the persisted rank and stays null when unplayed');
select p1517_assert((select entry -> 'submitted'
  from jsonb_array_elements(public.get_trivia_progress()) with ordinality as p(entry, position)
  where entry ->> 'name' = 'Finn') = 'false'::jsonb,
  'an unplayed player reports submitted false');
select p1517_assert((select entry ->> 'score'
  from jsonb_array_elements(public.get_trivia_progress()) with ordinality as p(entry, position)
  where entry ->> 'name' = 'Ada') = '12',
  'host progress carries the submitted score');

-- Identical retry AFTER close still returns the persisted submission (the
-- idempotency check precedes any phase rejection); changed answers refuse.
select p1517_assert(public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000001'::uuid,
    pg_temp._answers_for(12)) = (select jsonb_build_object(
    'status', 'submitted', 'submittedAt', submitted_at, 'score', 12, 'total', 12)
    from public.trivia_attempts where person_id = 'aaaaaaaa-0000-0000-0000-000000000001'),
  'post-close retry returns the persisted submission and score');
select p1517_fails('P17TC', 'one attempt per person',
  $f$select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000001'::uuid, pg_temp._answers_for(7))$f$);
select p1517_fails('P17TC', 'Fetch the questions before submitting',
  $f$select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000006'::uuid, '{}'::jsonb)$f$);
select p1517_fails('P17TC', 'Trivia is closed',
  $f$select public.get_trivia_questions('aaaaaaaa-0000-0000-0000-000000000006'::uuid)$f$);

-- ---------------------------------------------------------------------------
-- Draft stage 1: top 3 ranked candidates, one per captainless team.
-- ---------------------------------------------------------------------------
select p1517_assert((select count(*) from public.captain_offers where status = 'pending') = 3,
  'close issued one offer per captainless team');
select p1517_assert((select min(rank) from public.captain_offers) = 1
  and (select max(rank) from public.captain_offers) = 3,
  'offers go to the top ranked candidates');
set role anon;
select p1517_assert((select bool_and(
    (public.get_onboarding_state(person_id) -> 'offer' ->> 'status') is not distinct from 'pending')
  from public.captain_offers), 'every selected player can read their pending offer');
reset role;
update public.captain_offers set offered_at = now() - interval '1 day' where rank in (2, 3);
set role anon;
select p1517_assert((public.get_onboarding_state(
    'aaaaaaaa-0000-0000-0000-000000000003') -> 'offer' ->> 'status') = 'pending',
  'a day-old offer remains pending when the player returns');
reset role;
select p1517_fails('P17TC', 'only after every captain accepts', 'select public.start_draft()');

begin;
select p1517_assert(not has_function_privilege('anon', 'public.skip_current_offer(uuid)', 'EXECUTE'),
  'anon cannot skip an offer');
select p1517_assert((select status from public.captain_offers
    where person_id = 'aaaaaaaa-0000-0000-0000-000000000002') = 'pending',
  'Ben holds a live offer before the skip');
set local role service_role;
select public.skip_current_offer('aaaaaaaa-0000-0000-0000-000000000002'::uuid);
reset role;
select p1517_assert((select status from public.captain_offers
    where person_id = 'aaaaaaaa-0000-0000-0000-000000000002') = 'passed',
  'the skip passes exactly the targeted offer');
select p1517_assert(exists (select 1 from public.draft_log
    where person_id = 'aaaaaaaa-0000-0000-0000-000000000002' and action = 'skip' and actor = 'host'),
  'the host skip is logged');
select p1517_assert((select status from public.captain_offers
    where person_id = 'aaaaaaaa-0000-0000-0000-000000000004') = 'pending',
  'the skip issues the next ranked candidate (Dov, rank 4)');
select p1517_assert((select status from public.captain_offers
    where person_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 'pending'
  and (select status from public.captain_offers
    where person_id = 'aaaaaaaa-0000-0000-0000-000000000003') = 'pending',
  'other live offers are untouched');
select p1517_assert((select count(*) from public.captain_offers where status = 'pending') = 3,
  'the batch stays at one offer per captainless team');
select p1517_fails('P17TC', 'No pending offer', $f$
  select public.skip_current_offer('aaaaaaaa-0000-0000-0000-000000000002'::uuid)
$f$);
rollback;

-- Pass: the offer moves to the next ranked candidate.
select p1517_assert((public.respond_captain_offer(
    'aaaaaaaa-0000-0000-0000-000000000001'::uuid, false) ->> 'status') = 'passed',
  'Ada passes');
select p1517_assert((select status from public.captain_offers
    where person_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 'passed', 'Ada offer passed');
-- P-1594: the decline survives a reload, so the client keeps the passed copy.
set role anon;
select p1517_assert((public.get_onboarding_state(
    'aaaaaaaa-0000-0000-0000-000000000001') -> 'offer' ->> 'status') = 'passed',
  'a passed offer stays readable so the decline copy survives a reload');
reset role;
select p1517_assert((select status from public.captain_offers
    where person_id = 'aaaaaaaa-0000-0000-0000-000000000004') = 'pending',
  'rank 4 (Dov) gets the next offer');
select p1517_assert((select count(*) from public.captain_offers where status = 'pending') = 3,
  'the batch refilled to one per captainless team');
select p1517_assert((select count(*) from public.draft_log where action = 'skip'
    and person_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 1, 'the pass is logged');

select public.skip_current_offer('aaaaaaaa-0000-0000-0000-000000000003');
select p1517_assert((select status from public.captain_offers
    where person_id = (select person_id from public.captain_offers where cycle = 1 and rank = 3))
  = 'passed', 'an explicit host skip replaces the pending offer');
select p1517_assert((select status from public.captain_offers
    where person_id = 'aaaaaaaa-0000-0000-0000-000000000005') = 'pending',
  'rank 5 (Eve) was offered by the same skip');
select p1517_assert((public.respond_captain_offer(
    (select person_id from public.captain_offers where cycle = 1 and rank = 3), true)
    ->> 'status') = 'passed', 'a stale accept cannot reclaim a skipped offer');
select p1517_assert((public.respond_captain_offer(
    'aaaaaaaa-0000-0000-0000-000000000006'::uuid, true) ->> 'status') = 'none',
  'a person without an offer responds with status none');

-- Accepts: captain + team seat, transactional, then the draft opens. There
-- are NO player_pairs rows and, per the owner decision, no pairing machinery
-- at all after P-1518's drop — accepts must succeed without it and seat
-- exactly the person who accepted.
-- Ben vs Cleo tie: the rank-2 offer belongs to the lower person_id.
select p1517_assert(public.respond_captain_offer(
  (select person_id from public.trivia_attempts where cycle = 1 and rank = 2), true)
  ->> 'status' = 'accepted', 'a day-old offer can still be accepted');
select p1517_assert((select count(*) from public.teams where captain_person_id is not null) = 1,
  'first accept seats one captain');
select p1517_assert((select count(*) from public.people where team_id is not null) = 1,
  'the captain joined the team');

select public.respond_captain_offer('aaaaaaaa-0000-0000-0000-000000000004'::uuid, true);
select public.respond_captain_offer('aaaaaaaa-0000-0000-0000-000000000005'::uuid, true);

select p1517_assert((select phase from public.draft_state) = 'draft',
  'all teams captained → phase draft');
select p1517_assert((select count(*) = 5 and bool_and(expires_at = 'infinity')
  from public.captain_offers), 'initial and replacement offers fill the legacy column without a deadline');
alter table public.captain_offers drop column expires_at;
select p1517_assert((select count(*) from public.teams where captain_person_id is null) = 0,
  'no captainless teams remain');
select p1517_assert((select count(*) from public.draft_order) = 3, 'draft_order materialized');
select p1517_assert((select array_agg(a.rank order by d.ordinal) from public.draft_order d
    join public.teams t on t.id = d.team_id
    join public.trivia_attempts a on a.person_id = t.captain_person_id and a.cycle = d.cycle)
  = array[2, 4, 5],
  'draft order follows captain rank');
select p1517_assert(not exists (
  select 1 from pg_proc p
  where p.pronamespace = 'public'::regnamespace
    and p.proname in ('respond_captain_offer', 'advance_offers', 'close_trivia',
      'submit_trivia', 'reset_trivia', 'start_trivia', 'start_trivia_attempt',
      'get_trivia_questions', 'get_onboarding_state', 'skip_current_offer')
    and pg_get_functiondef(p.oid) ~ 'player_pairs|propagate_player_pairing'),
  'trivia/offer functions reference no pairing machinery');
select p1517_assert((select count(*) from public.people
    where id = 'aaaaaaaa-0000-0000-0000-000000000006' and team_id is not null) = 0,
  'accept seats only the accepting person — no partner propagation');
select p1517_assert((select version from public.draft_state) > 0, 'draft_state version bumped');
select p1517_assert((select current_pick_index from public.draft_state) = 0, 'picks start at 0');
select p1517_assert((select count(*) from public.draft_log where action = 'pick') = 3,
  'three accepts logged as picks');

select p1517_assert((select count(*) from pg_index
  where indrelid = 'public.captain_offers'::regclass and indisunique
    and (select string_agg(a.attname, ',' order by a.attnum)
         from unnest(indkey) u(attnum)
         join pg_attribute a on a.attrelid = indrelid and a.attnum = u.attnum)
      = 'cycle,team_id') = 1,
  'the unique accepted-captain-per-team index exists');

-- ---------------------------------------------------------------------------
-- Teams are locked while offers/draft run; the clock reset preserves the
-- onboarding chain; reset_trivia clears seats.
-- ---------------------------------------------------------------------------
select p1517_fails('P17TC', 'Teams are locked',
  $f$insert into public.teams (join_code, color) values ('TRVD', '#123123')$f$);
select p1517_fails('P17TC', 'Teams are locked',
  $f$delete from public.teams where join_code = 'TRVC'$f$);

-- clock-reset (wipe=false) leaves the trivia/draft surfaces intact: captains
-- and draft history must survive into the running game.
update public.game_state set game_start = clock_timestamp() where id = 1;
select public.host_clock_reset(false, false);
select p1517_assert((select phase from public.draft_state) = 'draft'
  and (select count(*) from public.trivia_attempts) = 5
  and (select count(*) from public.captain_offers) = 5,
  'clock-reset preserves the onboarding chain');

-- reset_trivia clears onboarding SEATS (the restarted round cannot stall in
-- offers with phantom captains): captains → null, people back to the pool,
-- chain wiped, teams/tasks/game state kept, questions re-seeded.
select p1517_assert((public.reset_trivia('{"questions": [
  {"ordinal":1,"prompt":"P1","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Alpha"},
  {"ordinal":2,"prompt":"P2","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Bravo"},
  {"ordinal":3,"prompt":"P3","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Charlie"},
  {"ordinal":4,"prompt":"P4","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Delta"},
  {"ordinal":5,"prompt":"P5","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Alpha"},
  {"ordinal":6,"prompt":"P6","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Bravo"},
  {"ordinal":7,"prompt":"P7","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Charlie"},
  {"ordinal":8,"prompt":"P8","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Delta"},
  {"ordinal":9,"prompt":"P9","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Alpha"},
  {"ordinal":10,"prompt":"P10","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Bravo"},
  {"ordinal":11,"prompt":"P11","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Charlie"},
  {"ordinal":12,"prompt":"P12","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Delta"}
 ]}') ->> 'questions') = '12', 'reset_trivia re-seeds');
select p1517_assert((select count(*) from public.teams where captain_person_id is not null) = 0,
  'reset_trivia clears captains');
select p1517_assert((select count(*) from public.people where team_id is not null) = 0,
  'reset_trivia returns players to the pool');
select p1517_assert((select count(*) from public.trivia_attempts) = 0
  and (select count(*) from public.captain_offers) = 0
  and (select phase from public.draft_state) = 'idle'
  and (select count(*) from public.draft_order) = 0
  and (select count(*) from public.draft_log) = 0
  and (select count(*) from public.teams where join_code in ('TRVA', 'TRVB', 'TRVC')) = 3
  and (select count(*) from public.people where id::text like 'aaaaaaaa-%') = 6,
  'reset_trivia wipes the chain, reopens trivia and keeps teams/people');
select p1517_assert((select count(*) from public.trivia_questions) = 12,
  'reset_trivia re-seeded the questions');
select p1517_assert(public.get_trivia_scores() = '[]'::jsonb, 'reset clears the trivia leaderboard');

-- Teams are editable again once the chain is cleared.
select p1517_assert((select count(*) from public.teams where join_code = 'TRVD') = 0,
  'the guarded insert never landed');

-- ---------------------------------------------------------------------------
-- Recovery: candidatesExhausted surfaces in the onboarding state and
-- restart-captains is the explicit host path out.
-- ---------------------------------------------------------------------------
select public.start_trivia();
select p1517_assert((public.close_trivia() ->> 'ranked') = '0', 'close with no attempts ranks 0');
select p1517_assert((public.get_onboarding_state(null) ->> 'candidatesExhausted') = 'true',
  'candidatesExhausted surfaces with zero ranked players');
select p1517_assert((public.restart_captains() ->> 'status') = 'restarted',
  'restart-captains reopens the round');
select p1517_assert((select phase from public.draft_state) = 'idle'
  and (select count(*) from public.captain_offers) = 0
  and (select count(*) from public.trivia_attempts) = 0
  and (select count(*) from public.trivia_questions) = 12,
  'restart clears offers/attempts and keeps the questions');
select p1517_fails('P17TC', 'already open', 'select public.restart_captains()');

-- ---------------------------------------------------------------------------
-- C3: team changes during idle never stale the draft — draft_order matches
-- the ACTUAL team count, and the onboarding state displays the live count.
-- ---------------------------------------------------------------------------
select public.start_trivia();
select public.start_trivia_attempt('aaaaaaaa-0000-0000-0000-000000000001'::uuid);
select public.start_trivia_attempt('aaaaaaaa-0000-0000-0000-000000000002'::uuid);
create temp table _q3 as
  select id, ordinal, correct_option, options from public.trivia_questions q
    join public.trivia_answer_key k on k.question_id = q.id where q.cycle = 1;
select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000001'::uuid,
  (select jsonb_object_agg(q.id::text, case when q.ordinal <= 12 then q.correct_option end)
   from _q3 q));
select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000002'::uuid,
  (select jsonb_object_agg(q.id::text, case when q.ordinal <= 6 then q.correct_option
     else (select o from jsonb_array_elements_text(q.options) as t(o)
           where o <> q.correct_option limit 1) end)
   from _q3 q));
delete from public.teams where join_code = 'TRVC';
select p1517_assert((public.get_onboarding_state(null) ->> 'teamCount') = '2',
  'onboarding teamCount is the LIVE count, not the stale snapshot');
select p1517_assert((public.close_trivia() ->> 'ranked') = '2', 'close ranks the two submissions');
select p1517_assert((select team_count from public.draft_state) = 2,
  'close refreshes the team_count snapshot');
select p1517_assert((select count(*) from public.captain_offers where status = 'pending') = 2,
  'offers match the ACTUAL captainless team count (2, not the stale 3)');
select public.respond_captain_offer('aaaaaaaa-0000-0000-0000-000000000001'::uuid, true);
select public.respond_captain_offer('aaaaaaaa-0000-0000-0000-000000000002'::uuid, true);
select p1517_assert((select phase from public.draft_state) = 'draft'
  and (select count(*) from public.draft_order) = 2
  and public.get_onboarding_state(null) -> 'autoCaptains' = '[]'::jsonb
  and (select count(*) from public.teams where join_code in ('TRVA', 'TRVB')) = 2,
  'all accept: the draft opens with all live teams and no auto-assigned captains');

-- ---------------------------------------------------------------------------
-- Numeric option round: options may be numbers; comparisons are normalized —
-- JS [1.0, 2.0] arrives as 1 and 2, raw JSON keeps 1.0, and both are the
-- same option (numeric equality), and a number and its string twin collide
-- at seed time.
-- ---------------------------------------------------------------------------
select p1517_fails('P0001', 'Options must not repeat', $f$select public.reset_trivia('{"questions": [
  {"ordinal":1,"prompt":"N1","options":[1,"1"],"answer":1},
  {"ordinal":2,"prompt":"N2","options":[1,2],"answer":1},
  {"ordinal":3,"prompt":"N3","options":[1,2],"answer":1},
  {"ordinal":4,"prompt":"N4","options":[1,2],"answer":1},
  {"ordinal":5,"prompt":"N5","options":[1,2],"answer":1},
  {"ordinal":6,"prompt":"N6","options":[1,2],"answer":1},
  {"ordinal":7,"prompt":"N7","options":[1,2],"answer":1},
  {"ordinal":8,"prompt":"N8","options":[1,2],"answer":1}
 ]}')$f$);
select p1517_assert((public.reset_trivia('{"questions": [
  {"ordinal":1,"prompt":"N1","options":[1,2,3,4],"answer":1.0},
  {"ordinal":2,"prompt":"N2","options":[1,2,3,4],"answer":1.0},
  {"ordinal":3,"prompt":"N3","options":[1,2,3,4],"answer":1.0},
  {"ordinal":4,"prompt":"N4","options":[1,2,3,4],"answer":1.0},
  {"ordinal":5,"prompt":"N5","options":[1,2,3,4],"answer":1.0},
  {"ordinal":6,"prompt":"N6","options":[1,2,3,4],"answer":1.0},
  {"ordinal":7,"prompt":"N7","options":[1,2,3,4],"answer":1.0},
  {"ordinal":8,"prompt":"N8","options":[1,2,3,4],"answer":1.0},
  {"ordinal":9,"prompt":"N9","options":[1,2,3,4],"answer":1.0},
  {"ordinal":10,"prompt":"N10","options":[1,2,3,4],"answer":1.0},
  {"ordinal":11,"prompt":"N11","options":[1,2,3,4],"answer":1.0},
  {"ordinal":12,"prompt":"N12","options":[1,2,3,4],"answer":1.0}
 ]}') ->> 'questions') = '12', 'numeric option round seeds (answer 1.0)');
select public.start_trivia();
select public.start_trivia_attempt('aaaaaaaa-0000-0000-0000-000000000001'::uuid);
create temp table _nq as select id from public.trivia_questions where cycle = 1 order by ordinal;
-- The client submits 1 (JS collapsed 1.0); the key holds 1.0 — same option.
select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000001'::uuid,
  (select jsonb_object_agg(id::text, to_jsonb(1)) from _nq));
select p1517_assert((select score from public.trivia_attempts
    where person_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 12,
  '1 and 1.0 normalize to the same option (numeric-aware scoring)');
-- P-1571: an attempt submitted with NO answers reviews as unanswered — every
-- question carries a null pick and a false verdict, and the score stays 0.
select public.start_trivia_attempt('aaaaaaaa-0000-0000-0000-000000000004'::uuid);
select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000004'::uuid, '{}'::jsonb);
select p1517_assert(public.get_trivia_review('aaaaaaaa-0000-0000-0000-000000000004'::uuid)
    - 'questions' = '{"cycle": 1, "score": 0, "total": 12}'::jsonb
  and (select count(*) from jsonb_array_elements(
      public.get_trivia_review('aaaaaaaa-0000-0000-0000-000000000004'::uuid) -> 'questions')) = 12
  and (select count(*) from jsonb_array_elements(
      public.get_trivia_review('aaaaaaaa-0000-0000-0000-000000000004'::uuid) -> 'questions') q
    where q -> 'picked' <> 'null'::jsonb or (q ->> 'isCorrect')::boolean) = 0,
  'an attempt submitted with no answers reviews every question as unanswered');

-- ---------------------------------------------------------------------------
-- Re-closing does not change pending offers.
-- ---------------------------------------------------------------------------
select p1517_assert((public.reset_trivia('{"questions": [
  {"ordinal":1,"prompt":"P1","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Alpha"},
  {"ordinal":2,"prompt":"P2","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Bravo"},
  {"ordinal":3,"prompt":"P3","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Charlie"},
  {"ordinal":4,"prompt":"P4","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Delta"},
  {"ordinal":5,"prompt":"P5","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Alpha"},
  {"ordinal":6,"prompt":"P6","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Bravo"},
  {"ordinal":7,"prompt":"P7","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Charlie"},
  {"ordinal":8,"prompt":"P8","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Delta"},
  {"ordinal":9,"prompt":"P9","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Alpha"},
  {"ordinal":10,"prompt":"P10","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Bravo"},
  {"ordinal":11,"prompt":"P11","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Charlie"},
  {"ordinal":12,"prompt":"P12","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Delta"}
 ]}') ->> 'questions') = '12', 'round re-seeded for the re-close test');
select public.start_trivia();
select public.start_trivia_attempt('aaaaaaaa-0000-0000-0000-000000000001'::uuid);
select public.start_trivia_attempt('aaaaaaaa-0000-0000-0000-000000000002'::uuid);
create temp table _q5 as
  select id, ordinal, correct_option, options from public.trivia_questions q
    join public.trivia_answer_key k on k.question_id = q.id where q.cycle = 1;
select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000001'::uuid,
  (select jsonb_object_agg(q.id::text, case when q.ordinal <= 12 then q.correct_option end) from _q5 q));
select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000002'::uuid,
  (select jsonb_object_agg(q.id::text, case when q.ordinal <= 6 then q.correct_option
     else (select o from jsonb_array_elements_text(q.options) as t(o)
           where o <> q.correct_option limit 1) end)
   from _q5 q));
select p1517_assert((public.close_trivia() ->> 'status') is null, 'the first close is a real close');
update public.captain_offers set offered_at = clock_timestamp() - interval '1 day'
  where cycle = 1 and rank = 1 and status = 'pending';
select p1517_assert((public.close_trivia() ->> 'status') = 'already_closed',
  're-closing returns a conflict status, not a raise');
select p1517_assert((select status from public.captain_offers where cycle = 1 and rank = 1) = 'pending'
  and (select status from public.captain_offers where cycle = 1 and rank = 2) = 'pending',
  're-close leaves both offers pending, even if they are old');
select p1517_assert((public.get_onboarding_state(null) ->> 'candidatesExhausted') = 'false',
  'the pending offers still cover the captain positions');

-- ---------------------------------------------------------------------------
-- C1: the destructive onboarding clears refuse while the clock runs; the
-- force path stops the clock and clears evidence reservations atomically.
-- ---------------------------------------------------------------------------
update public.game_state set game_start = clock_timestamp(), ended_at = null where id = 1;
insert into public.categories (name) values ('intentcat');
insert into public.tasks (title, category, difficulty, points) values ('Intent task', 'intentcat', 'easy', 10);
insert into public.evidence_intents (id, task_id, person_id)
  values ('66666666-5555-5555-5555-555555555556',
    (select id from public.tasks where title = 'Intent task'),
    'aaaaaaaa-0000-0000-0000-000000000001');
select p1517_fails('P17TC', 'live game', 'select public.restart_captains()');
select p1517_fails('P17TC', 'live game', $f$select public.reset_trivia('{"questions": [
  {"ordinal":1,"prompt":"P1","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Alpha"},
  {"ordinal":2,"prompt":"P2","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Bravo"},
  {"ordinal":3,"prompt":"P3","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Charlie"},
  {"ordinal":4,"prompt":"P4","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Delta"},
  {"ordinal":5,"prompt":"P5","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Alpha"},
  {"ordinal":6,"prompt":"P6","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Bravo"},
  {"ordinal":7,"prompt":"P7","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Charlie"},
  {"ordinal":8,"prompt":"P8","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Delta"},
  {"ordinal":9,"prompt":"P9","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Alpha"},
  {"ordinal":10,"prompt":"P10","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Bravo"},
  {"ordinal":11,"prompt":"P11","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Charlie"},
  {"ordinal":12,"prompt":"P12","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Delta"}
 ]}')$f$);
select p1517_fails('P17TC', 'live game', 'select public.clear_onboarding_for_team_change()');
select p1517_fails('P17TC', 'live game',
  $f$insert into public.teams (join_code, color) values ('TRLV', '#123123')$f$);
select p1517_assert((public.clear_onboarding_for_team_change(true) ->> 'clockStopped') = 'true',
  'the force path stops the clock');
select p1517_assert((select game_start from public.game_state where id = 1) is null
  and (select count(*) from public.evidence_intents) = 0,
  'force cleared the clock and the evidence reservations');
select p1517_assert((select count(*) from public.trivia_attempts) = 0
  and (select count(*) from public.captain_offers) = 0
  and (select count(*) from public.draft_state) = 0,
  'force cleared the onboarding chain');

-- ---------------------------------------------------------------------------
-- Seed = reset: reset_game wipes the trivia/draft surfaces too (a fresh
-- database is the only supported state).
-- ---------------------------------------------------------------------------
select public.reset_game(test_game_setup('{"teams":[{"join_code":"TRVA","color":"#ff0000"},{"join_code":"TRVB","color":"#00ff00"},{"join_code":"TRVC","color":"#0000ff"}]}'));
select p1517_assert((select count(*) from public.trivia_questions) = 0
  and (select count(*) from public.trivia_answer_key) = 0
  and (select count(*) from public.trivia_attempts) = 0
  and (select count(*) from public.captain_offers) = 0
  and (select count(*) from public.draft_state) = 0
  and (select count(*) from public.draft_order) = 0
  and (select count(*) from public.draft_log) = 0,
  'reset_game wipes the trivia and draft surfaces');
select p1517_assert((select count(*) from public.teams where join_code in ('TRVA', 'TRVB', 'TRVC')) = 3
  and (select count(*) from public.people) = 0,
  'reset_game rebuilds teams and wipes people');
create function pg_temp.captain_fixture(p_teams int, p_candidates int)
returns void language plpgsql as $$
begin
  perform public.reset_game(test_game_setup(jsonb_build_object('teams', (
    select jsonb_agg(jsonb_build_object('join_code', 'LP' || lpad(i::text, 2, '0')))
    from generate_series(1, p_teams) i))));
  perform public.reset_trivia(jsonb_build_object('questions', (
    select jsonb_agg(jsonb_build_object('ordinal', i, 'prompt', 'L' || i,
      'options', jsonb_build_array('A', 'B'), 'answer', 'A') order by i)
    from generate_series(1, 12) i)));
  insert into public.people (id, name, name_key)
    select ('cccccccc-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid,
      'Player ' || i, 'player ' || i
    from generate_series(1, p_candidates) i;
  perform public.start_trivia();
  insert into public.trivia_attempts
    (cycle, person_id, started_at, submitted_at, answers, score, elapsed_ms)
    select 1, ('cccccccc-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid,
      clock_timestamp(), clock_timestamp(), '{}', 12, i
    from generate_series(1, p_candidates) i;
  perform public.close_trivia();
end;
$$;

\echo 'Captain selection: everyone passes once, every team gets a captain in rank order, and the draft opens'
select pg_temp.captain_fixture(3, 5);
do $$
declare
  candidate_rank int;
  pid uuid;
begin
  for candidate_rank in 1..5 loop
    select person_id into pid from public.captain_offers
      where cycle = 1 and status = 'pending' order by rank limit 1;
    perform p1517_assert(
      (select rank from public.captain_offers where person_id = pid and cycle = 1)
        = candidate_rank,
      'each candidate gets one choice in rank order');
    perform public.respond_captain_offer(pid, false);
  end loop;
end;
$$;
select p1517_assert((select phase from public.draft_state where cycle = 1) = 'draft',
  'one all-pass round opens the draft without host action');
select p1517_assert((select count(*) from public.teams where captain_person_id is null) = 0,
  'every captainless team was auto-assigned');
select p1517_assert((select array_agg(a.rank order by t.created_at, t.id)
    from public.teams t
    join public.trivia_attempts a on a.person_id = t.captain_person_id and a.cycle = 1)
  = array[1, 2, 3], 'auto-assignment pairs ranked players with teams in seating order');
select p1517_assert((select array_agg(a.rank order by d.ordinal)
    from public.draft_order d
    join public.teams t on t.id = d.team_id
    join public.trivia_attempts a on a.person_id = t.captain_person_id and a.cycle = d.cycle)
  = array[1, 2, 3],
  'auto-assigned captains take the draft in rank order');
select p1517_assert((select count(*) from public.captain_offers
    where cycle = 1 and status = 'accepted' and offer_loop = 2) = 3,
  'auto-seated captains keep the accepted status');
select p1517_assert((select array_agg(a.rank order by c.position)
    from jsonb_array_elements(public.get_onboarding_state(null) -> 'autoCaptains')
      with ordinality as c(entry, position)
    join public.trivia_attempts a on a.cycle = 1 and a.person_id = (c.entry ->> 'personId')::uuid
    join public.teams t on t.id = (c.entry ->> 'teamId')::uuid and t.captain_person_id = a.person_id)
  = array[1, 2, 3],
  'the host poll names who was auto-assigned');
select p1517_assert(not exists (
  select 1 from public.captain_offers where cycle = 1 and status = 'pending'),
  'a converged selection leaves no pending offer');
select p1517_assert((select count(*) = 5 and count(distinct person_id) = 5
    and bool_and(title = 'Be a captain?'
      and body = 'Your captain offer is ready in stage 1 of the draft.'
      and expires_at <= clock_timestamp())
    from public.notification_events where kind = 'captain-offer'),
  'every candidate receives exactly one choice notification and none stay live');
select p1517_assert(public.start_draft() ->> 'status' = 'started',
  'the auto-assigned draft starts with no host recovery');
select p1517_assert(exists (select 1 from public.notification_events
    where kind = 'draft-turn' and title = 'Your turn to pick'
      and body = 'Choose the next player for your team.'
      and person_id = (select t.captain_person_id from public.teams t
        join public.draft_state ds on ds.current_team_id = t.id)),
  'an auto-assigned captain receives the normal draft turn notification');

do $$
declare
  picked uuid;
  caps jsonb;
begin
  perform public.draft_auto_pick((select turn_seq from public.draft_state where cycle = 1));
  select l.person_id into picked from public.draft_log l
    where l.cycle = 1 and l.action = 'auto' and l.actor = 'host'
    order by l.seq desc limit 1;
  caps := public.get_onboarding_state(null) -> 'autoCaptains';
  perform p1517_assert(picked is not null and jsonb_array_length(caps) = 3
    and not exists (
      select 1 from jsonb_array_elements(caps) c
      where (c ->> 'personId')::uuid = picked),
    'a normal draft auto-pick is not listed as an auto-assigned captain');
end;
$$;

select pg_temp.captain_fixture(3, 5);
select public.respond_captain_offer(
  (select person_id from public.captain_offers where cycle = 1 and rank = 2), true);
do $$
declare
  candidate_rank int;
begin
  foreach candidate_rank in array array[1, 4, 5] loop
    perform public.respond_captain_offer(
      (select person_id from public.captain_offers where cycle = 1 and rank = candidate_rank),
      false);
  end loop;
end;
$$;
update public.captain_offers set offered_at = clock_timestamp() - interval '1 day'
  where cycle = 1 and rank = 3;
select p1517_assert((public.get_onboarding_state(null) ->> 'phase') = 'offers'
  and (select array_agg(rank) from public.captain_offers where status = 'pending') = array[3]
  and (select count(*) from public.teams where captain_person_id is not null) = 1,
  'a silent offer blocks fallback even when every other candidate has responded');
select p1517_assert(public.skip_current_offer(
  (select person_id from public.captain_offers where cycle = 1 and rank = 3))
  @> '{"phase": "draft", "offered": 0, "pending": 0, "autoAssigned": 2}'::jsonb,
  'skipping the final silent offer immediately fills the remaining captain slots');
select p1517_assert((select phase from public.draft_state where cycle = 1) = 'draft'
  and (select count(*) from public.teams where captain_person_id is null) = 0,
  'one accept, passes and a host skip produce a full captain set');
select p1517_assert((select array_agg(a.rank order by c.position)
    from jsonb_array_elements(public.get_onboarding_state(null) -> 'autoCaptains')
      with ordinality as c(entry, position)
    join public.trivia_attempts a
      on a.cycle = 1 and a.person_id = (c.entry ->> 'personId')::uuid) = array[1, 3],
  'passed and skipped players are auto-assigned in rank order');
select p1517_assert((select array_agg(a.rank order by t.created_at, t.id)
    from public.teams t
    join public.trivia_attempts a on a.person_id = t.captain_person_id and a.cycle = 1)
  = array[2, 1, 3], 'the manual accept keeps its team, and auto-assignment fills the rest');

select p1517_assert(has_function_privilege('service_role', 'public.finalize_captains()', 'execute')
  and not has_function_privilege('anon', 'public.finalize_captains()', 'execute')
  and not has_function_privilege('authenticated', 'public.finalize_captains()', 'execute'),
  'only the service role can finalize captain offers');
select p1517_fails('P17TC', 'Captain offers are not open', 'select public.finalize_captains()');

select pg_temp.captain_fixture(4, 6);
select public.respond_captain_offer(
  (select person_id from public.captain_offers where cycle = 1 and rank = 1), false);
select public.respond_captain_offer(
  (select person_id from public.captain_offers where cycle = 1 and rank = 2), true);
select p1517_assert((select array_agg(rank order by rank) from public.captain_offers
  where cycle = 1 and status = 'pending') = array[3, 4, 5], 'three unanswered offers remain');
select p1517_assert(public.finalize_captains() =
  '{"phase":"draft","passed":3,"autoAssigned":3,"captainless":0,"captainlessTeams":[]}'::jsonb,
  'one finalize passes all unanswered offers and opens the draft');
select p1517_assert((select array_agg(a.rank order by l.seq) from public.draft_log l
  join public.trivia_attempts a using (cycle, person_id)
  where l.cycle = 1 and l.action = 'skip' and l.actor = 'host') = array[3, 4, 5],
  'each unanswered offer is logged as a host skip');
select p1517_assert((select status from public.captain_offers where cycle = 1 and rank = 5) = 'passed'
  and not exists (select 1 from public.captain_offers where cycle = 1 and (status = 'pending' or rank = 6)),
  'unassigned silent players stay passed and no further choice is offered');
select p1517_assert((select array_agg(a.rank order by t.created_at, t.id)
    from public.teams t
    join public.trivia_attempts a on a.person_id = t.captain_person_id and a.cycle = 1)
  = array[2, 1, 3, 4], 'finalize preserves the manual choice and assigns the rest in rank order');
select p1517_assert((select array_agg(a.rank order by d.ordinal)
    from public.draft_order d
    join public.teams t on t.id = d.team_id
    join public.trivia_attempts a on a.person_id = t.captain_person_id and a.cycle = d.cycle)
  = array[1, 2, 3, 4], 'finalize materializes the normal draft order');
select p1517_assert(public.finalize_captains() =
  '{"phase":"draft","passed":0,"autoAssigned":0,"captainless":0,"captainlessTeams":[]}'::jsonb,
  'a repeated finalize reports no work');
select p1517_assert((select count(*) from public.draft_log where cycle = 1) = 8,
  'replaying finalize creates no extra log rows');

select pg_temp.captain_fixture(3, 2);
create temp table _finalized as select public.finalize_captains() as outcome;
select p1517_assert((select outcome from _finalized) = jsonb_build_object(
    'phase', 'draft', 'passed', 2, 'autoAssigned', 2, 'captainless', 1,
    'captainlessTeams', (select jsonb_agg(id) from public.teams where captain_person_id is null)),
  'finalize reports the team that could not be assigned a captain');

select pg_temp.captain_fixture(3, 2);
select public.respond_captain_offer(
  (select person_id from public.captain_offers where cycle = 1 and rank = 1), false);
select p1517_assert(public.respond_captain_offer(
  (select person_id from public.captain_offers where cycle = 1 and rank = 2), true)
  @> '{"status": "accepted", "phase": "draft"}'::jsonb,
  'the last acceptance opens the draft even when there are too few ranked players');
select p1517_assert((select count(*) from public.teams) = 3
  and (select count(*) from public.teams where captain_person_id is null) = 1
  and (select count(*) from public.draft_order) = 2
  and jsonb_array_length(public.get_onboarding_state(null) -> 'autoCaptains') = 1,
  'a captain shortage leaves teams configured and gives only captained teams a turn');
select p1517_assert(public.start_draft() ->> 'status' = 'complete',
  'a short draft can start and complete without a captainless team picking');

insert into public.people (id, name, name_key)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'Ada', 'ada');

-- ---------------------------------------------------------------------------
-- Final round for the run-sql.sh contention race: standard seed, Ada's
-- attempt pinned into the future so elapsed clamps to 0 (never negative),
-- submitted, round left OPEN for close_trivia under lock contention.
-- ---------------------------------------------------------------------------
select p1517_assert((public.reset_trivia(:'trivia_seed') ->> 'questions') = '12',
  'standard round re-seeded');
select p1517_assert(public.get_onboarding_state('aaaaaaaa-0000-0000-0000-000000000001') ->> 'phase' = 'idle',
  'reset_game followed by reset_trivia opens trivia for a new player');
select p1517_fails('P17TC', 'Captain offers are not open', 'select public.finalize_captains()');
select public.start_trivia_attempt('aaaaaaaa-0000-0000-0000-000000000001'::uuid);
create temp table _f as select id, ordinal, correct_option, options from public.trivia_questions q
  join public.trivia_answer_key k on k.question_id = q.id where q.cycle = 1;
-- Hostile clock: a start stamped in the future must never yield a negative
-- elapsed — submit_trivia clamps at zero through the real path.
update public.trivia_attempts set started_at = clock_timestamp() + interval '10 seconds'
  where cycle = 1 and person_id = 'aaaaaaaa-0000-0000-0000-000000000001';
select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000001'::uuid,
  (select jsonb_object_agg(q.id::text, case when q.ordinal <= 12 then q.correct_option end)
   from _f q));
select p1517_assert((select elapsed_ms from public.trivia_attempts
    where cycle = 1 and person_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 0,
  'elapsed clamps at zero (never negative)');
select p1517_assert((select score from public.trivia_attempts
    where cycle = 1 and person_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 12,
  'the clamped submission still scores');
-- The round stays OPEN here: run-sql.sh races close_trivia against a long
-- draft_state holder and asserts the offer is issued after the wait.

\echo 'trivia.sql: ALL ASSERTIONS PASSED'
