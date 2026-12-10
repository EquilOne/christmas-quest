-- P-1519 trivia/captain-offers suite. Runs (via tests/run-sql.sh) on the
-- disposable cluster after tests/identity.sql, reusing its assertion helpers
-- (p1517_assert / p1517_fails — they persist as real functions). Pins:
-- the private answer key is anon-invisible, exactly-8-per-round, one attempt
-- with idempotent-equal / refused-different submissions, deterministic
-- ranking including an exact tie, lazy offer expiry advanced BY A READ,
-- transactional accept/pass, one captain per team, and the seed=reset wipe.

\set ON_ERROR_STOP on

-- ---------------------------------------------------------------------------
-- Fixtures: 3 teams, 6 people.
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- Seed: 8 questions; Q1..Q8 correct options are Alpha..Delta cycling so
-- submissions can be crafted to exact scores. Q1→Alpha, Q2→Bravo, Q3→Charlie,
-- Q4→Delta, Q5→Alpha, Q6→Bravo, Q7→Charlie, Q8→Delta.
-- ---------------------------------------------------------------------------
select p1517_assert((public.reset_trivia('{"questions": [
  {"ordinal":1,"prompt":"P1","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Alpha"},
  {"ordinal":2,"prompt":"P2","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Bravo"},
  {"ordinal":3,"prompt":"P3","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Charlie"},
  {"ordinal":4,"prompt":"P4","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Delta"},
  {"ordinal":5,"prompt":"P5","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Alpha"},
  {"ordinal":6,"prompt":"P6","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Bravo"},
  {"ordinal":7,"prompt":"P7","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Charlie"},
  {"ordinal":8,"prompt":"P8","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Delta"}
 ]}') ->> 'questions') = '8', 'reset_trivia returns the count');

select p1517_assert((select count(*) from public.trivia_questions) = 8, '8 questions seeded');
select p1517_assert((select count(*) from public.trivia_answer_key) = 8, '8 answer keys seeded');
select p1517_assert((select count(*) from public.trivia_questions where not active) = 0,
  'all seeded questions are active');

-- A bad payload must be refused BEFORE any write: the standing round survives.
select p1517_fails('P0001', 'Exactly 8', $f$select public.reset_trivia('{"questions": [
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
select p1517_fails('P0001', 'ordinals 1..8', $f$select public.reset_trivia('{"questions": [
  {"ordinal":1,"prompt":"P1","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":1,"prompt":"P2","options":["Alpha","Bravo"],"answer":"Bravo"},
  {"ordinal":3,"prompt":"P3","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":4,"prompt":"P4","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":5,"prompt":"P5","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":6,"prompt":"P6","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":7,"prompt":"P7","options":["Alpha","Bravo"],"answer":"Alpha"},
  {"ordinal":8,"prompt":"P8","options":["Alpha","Bravo"],"answer":"Bravo"}
 ]}')$f$);
select p1517_assert((select count(*) from public.trivia_questions) = 8,
  'a refused payload leaves the standing round intact');

-- Exactly 8 active per round, enforced outside seeding too (fresh cycle so
-- the row-level ordinal guard doesn't fire first).
select p1517_fails('P0001', 'exactly 8',
  $f$insert into public.trivia_questions (cycle, ordinal, prompt, options)
   values (2, 1, 'P9', '["Alpha","Bravo"]'::jsonb)$f$);
select p1517_assert((select count(*) from public.trivia_questions) = 8,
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

set role anon;
select p1517_fails('42501', '', 'select * from public.trivia_answer_key');
select p1517_fails('42501', '', 'select * from public.trivia_attempts');
select p1517_assert((select count(*) from public.trivia_questions) = 8,
  'anon can read the questions');
select p1517_assert((select count(*) from public.draft_state) = 0, 'anon can read draft_state');
select p1517_assert(public.get_onboarding_state(null)::text like '%none%',
  'anon onboarding state before trivia starts');
reset role;

-- ---------------------------------------------------------------------------
-- Lifecycle: start → attempts → submissions.
-- ---------------------------------------------------------------------------
select p1517_fails('P17TC', 'has not started', 'select public.start_trivia_attempt(null::uuid)');
select p1517_assert((public.start_trivia() ->> 'phase') = 'idle',
  'start_trivia opens the idle phase');
select p1517_assert((select team_count from public.draft_state) = 3, 'team_count snapshot');
select p1517_fails('P17TC', 'already started', 'select public.start_trivia()');

-- Question fetch starts the attempt idempotently (started_at recorded once).
select public.get_trivia_questions('aaaaaaaa-0000-0000-0000-000000000001'::uuid);
select public.get_trivia_questions('aaaaaaaa-0000-0000-0000-000000000001'::uuid);
select p1517_assert((select count(*) from public.trivia_attempts
    where person_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 1,
  'repeated fetches converge on one attempt');
select p1517_assert(not exists (
  select 1 from public.get_trivia_questions('aaaaaaaa-0000-0000-0000-000000000001'::uuid) as g,
    jsonb_array_elements(g->'questions') q
  where q ? 'answer'),
  'served questions never carry an answer field');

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
select p1517_fails('P0001', 'Each answer must be the option text',
  $f$select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000001'::uuid,
   (select jsonb_build_object((select id from _q order by ordinal limit 1)::text, 42)))$f$);
select p1517_fails('P0001', 'not one of the options',
  $f$select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000001'::uuid,
   (select jsonb_build_object((select id from _q order by ordinal limit 1)::text, 'Nope')))$f$);
select p1517_fails('P17TC', 'Fetch the questions before submitting',
  $f$select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000006'::uuid, '{}'::jsonb)$f$);

-- Scoring: Ada 8, Ben 6, Cleo 6 (exact tie with Ben), Dov 1, Eve 0.
select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000001'::uuid, pg_temp._answers_for(8));
select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000002'::uuid, pg_temp._answers_for(6));
select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000003'::uuid, pg_temp._answers_for(6));
select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000004'::uuid, pg_temp._answers_for(1));
select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000005'::uuid, pg_temp._answers_for(0));

select p1517_assert((select score from public.trivia_attempts
    where person_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 8, 'Ada scored 8');
select p1517_assert((select score from public.trivia_attempts
    where person_id = 'aaaaaaaa-0000-0000-0000-000000000005') = 0, 'Eve scored 0 (all wrong)');

-- Same answers again → idempotent duplicate, never a re-score.
select p1517_assert((public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000001'::uuid,
    pg_temp._answers_for(8)) ->> 'duplicate') = 'true', 'identical resubmission is a duplicate');
-- Changed answers → refused.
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
select p1517_fails('P17TC', 'Trivia is closed',
  $f$select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000006'::uuid, '{}'::jsonb)$f$);
select p1517_fails('P17TC', 'not open for scoring', 'select public.close_trivia()');

-- ---------------------------------------------------------------------------
-- Offers: top 3 ranked candidates, one per captainless team.
-- ---------------------------------------------------------------------------
select p1517_assert((select count(*) from public.captain_offers where status = 'pending') = 3,
  'close issued one offer per captainless team');
select p1517_assert((select min(rank) from public.captain_offers) = 1
  and (select max(rank) from public.captain_offers) = 3,
  'offers go to the top ranked candidates');
select p1517_assert((public.issue_captain_offers(3) ->> 'offered') = '0',
  'issue is idempotent while the batch stands');

-- Pass: the offer moves to the next ranked candidate.
select p1517_assert((public.respond_captain_offer(
    'aaaaaaaa-0000-0000-0000-000000000001'::uuid, false) ->> 'status') = 'passed',
  'Ada passes');
select p1517_assert((select status from public.captain_offers
    where person_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 'passed', 'Ada offer passed');
select p1517_assert((select status from public.captain_offers
    where person_id = 'aaaaaaaa-0000-0000-0000-000000000004') = 'pending',
  'rank 4 (Dov) gets the next offer');
select p1517_assert((select count(*) from public.captain_offers where status = 'pending') = 3,
  'the batch refilled to one per captainless team');
select p1517_assert((select count(*) from public.draft_log where action = 'skip'
    and person_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 1, 'the pass is logged');

-- Lazy expiry advanced BY A READ: force rank-3's offer overdue, poll as anon.
update public.captain_offers set expires_at = now() - interval '5 seconds'
  where cycle = 1 and status = 'pending'
    and person_id = (select person_id from public.captain_offers where cycle = 1 and rank = 3);
set role anon;
select p1517_assert((public.get_onboarding_state(null) ->> 'phase') = 'offers',
  'anon poll reads the offers phase');
reset role;
select p1517_assert((select status from public.captain_offers
    where person_id = (select person_id from public.captain_offers where cycle = 1 and rank = 3))
  = 'expired', 'the read expired the overdue offer');
select p1517_assert((select status from public.captain_offers
    where person_id = 'aaaaaaaa-0000-0000-0000-000000000005') = 'pending',
  'rank 5 (Eve) was offered by the same read');
select p1517_assert((select count(*) from public.draft_log where action = 'auto') >= 1,
  'the expiry is logged as an auto skip');
select p1517_fails('P17TC', 'no longer open',
  $f$select public.respond_captain_offer(
    (select person_id from public.captain_offers where cycle = 1 and rank = 3), true)$f$);

-- Accepts: captain + team seat, transactional, then the draft opens. There
-- are NO player_pairs rows and, per the owner decision, no pairing machinery
-- at all after P-1518's drop — accepts must succeed without it and seat
-- exactly the person who accepted.
select p1517_fails('P17TC', 'No captain offer',
  $f$select public.respond_captain_offer('aaaaaaaa-0000-0000-0000-000000000006'::uuid, true)$f$);

-- Ben vs Cleo tie: the rank-2 offer belongs to the lower person_id.
select public.respond_captain_offer(
  (select person_id from public.trivia_attempts where cycle = 1 and rank = 2), true);
select p1517_assert((select count(*) from public.teams where captain_person_id is not null) = 1,
  'first accept seats one captain');
select p1517_assert((select count(*) from public.people where team_id is not null) = 1,
  'the captain joined the team');

select public.respond_captain_offer('aaaaaaaa-0000-0000-0000-000000000004'::uuid, true);
select public.respond_captain_offer('aaaaaaaa-0000-0000-0000-000000000005'::uuid, true);

select p1517_assert((select phase from public.draft_state) = 'draft',
  'all teams captained → phase draft');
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
      'get_trivia_questions', 'get_onboarding_state', 'issue_captain_offers',
      'expire_captain_offers')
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
-- Seed = reset: reset_game wipes the whole onboarding chain.
-- ---------------------------------------------------------------------------
select public.reset_game('{"teams": [{"join_code":"WINT","color":"#123456"}]}');
select p1517_assert((select count(*) from public.trivia_questions) = 0
  and (select count(*) from public.trivia_answer_key) = 0
  and (select count(*) from public.trivia_attempts) = 0
  and (select count(*) from public.captain_offers) = 0
  and (select count(*) from public.draft_state) = 0
  and (select count(*) from public.draft_order) = 0
  and (select count(*) from public.draft_log) = 0,
  'reset_game wipes the trivia and draft surfaces');

\echo 'trivia.sql: ALL ASSERTIONS PASSED'
