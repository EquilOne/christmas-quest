-- P-1521 snake draft suite. Runs (via tests/run-sql.sh, after the trivia
-- races) on the disposable cluster, reusing identity.sql's assertion
-- helpers. Pins: draft_pool is public-read and in the realtime publication
-- while the draft RPCs are service_role only, the pool snapshot freezes at
-- start_draft (pre-start joiners draftable, post-start joiners are free
-- agents that never block completion), the snake sequence 1-2-3-3-2-1 with
-- the wrap (1-2-3-3-2-1-1-2-3), capacity 5 and 4 (flagged team, flagged
-- captain), the spread rule blocks doubling until pigeonhole forces it,
-- completion feasibility refuses would-strand picks AND an unstartable
-- pool, out-of-turn/captain/already-drafted picks rejected with actionable
-- codes, host skip + deterministic auto-pick, automatic skips (spread
-- blocked, team full), the completion transition, the reset paths clearing
-- the pool, and concurrent picks serializing (one winner, one not_turn —
-- the races live in run-sql.sh, which consumes this file's end state).

\set ON_ERROR_STOP on

\set triv8 '{"questions":[{"ordinal":1,"prompt":"P1","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Alpha"},{"ordinal":2,"prompt":"P2","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Bravo"},{"ordinal":3,"prompt":"P3","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Charlie"},{"ordinal":4,"prompt":"P4","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Delta"},{"ordinal":5,"prompt":"P5","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Alpha"},{"ordinal":6,"prompt":"P6","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Bravo"},{"ordinal":7,"prompt":"P7","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Charlie"},{"ordinal":8,"prompt":"P8","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Delta"}]}'

-- ---------------------------------------------------------------------------
-- Surface shape: the pool is a public draft surface; the RPCs are not.
-- ---------------------------------------------------------------------------
select p1517_assert((select count(*) from pg_publication_tables
    where pubname = 'supabase_realtime' and tablename = 'draft_pool') = 1,
  'draft_pool is in the realtime publication');
select p1517_assert(has_table_privilege('anon', 'public.draft_pool', 'select')
  and not has_function_privilege('anon', 'public.draft_pick(uuid, uuid)', 'execute')
  and not has_function_privilege('anon', 'public.start_draft()', 'execute')
  and not has_function_privilege('anon', 'public.draft_skip()', 'execute')
  and not has_function_privilege('anon', 'public.draft_auto_pick()', 'execute')
  and has_function_privilege('service_role', 'public.draft_pick(uuid, uuid)', 'execute')
  and has_function_privilege('service_role', 'public.start_draft()', 'execute'),
  'draft_pool is anon-readable; the draft RPCs are service_role only');
select p1517_assert(exists (
  select 1 from information_schema.columns
  where table_schema = 'public' and table_name = 'draft_state'
    and column_name = 'current_team_id'),
  'draft_state tracks the current turn team');

set role anon;
select p1517_assert((select count(*) from public.draft_pool) = 0,
  'anon can read the (empty) draft pool');
reset role;

-- Direct-fixture helpers (test-only state construction on the disposable
-- cluster): seat a captain, build a 2-team draft_state + draft_order, fill
-- the pool from the unassigned roster.
create function pg_temp._cap(p_code text, p_id uuid) returns void
language sql as $$
  update public.teams set captain_person_id = p_id where join_code = p_code;
  update public.people
    set team_id = (select id from public.teams where join_code = p_code)
    where id = p_id;
$$;

create function pg_temp._mk2team_draft(p_first_code text) returns void
language sql as $$
  insert into public.draft_state (cycle, phase, team_count, current_pick_index, current_team_id)
    values (1, 'draft', 2, 0,
      (select id from public.teams where join_code = p_first_code));
  insert into public.draft_order (cycle, team_id, ordinal)
    values (1, (select id from public.teams where join_code = p_first_code), 1),
           (1, (select id from public.teams
                where join_code <> p_first_code
                order by join_code limit 1), 2);
$$;

create function pg_temp._fill_pool() returns void
language sql as $$
  insert into public.draft_pool (cycle, person_id)
    select 1, id from public.people where team_id is null;
$$;

-- Park the turn on an explicit snake position (test-only clock-style pin).
create function pg_temp._park(p_pos int, p_ordinal int) returns void
language sql as $$
  update public.draft_state
    set current_pick_index = p_pos,
        current_team_id = (select team_id from public.draft_order
                           where cycle = 1 and ordinal = p_ordinal)
    where cycle = 1;
$$;

-- ---------------------------------------------------------------------------
-- Fixture A: the REAL chain into the draft. 3 teams, 16 people with
-- distinct scores (captains rank 1-3), pool of 12. Pins the snake
-- 1-2-3-3-2-1-1-2-3-3-2-1, the host auto-pick, turn/pool/captain
-- rejections, capacity 5 exactly filled, completion, and wrong_phase after.
-- ---------------------------------------------------------------------------
select p1517_assert((public.reset_trivia(:'triv8') ->> 'questions') = '8',
  'fixture A: round seeded');
delete from public.people;
-- Exactly the three fixture teams (run-sql.sh's earlier races leave a spare).
delete from public.teams where join_code not in ('TRVA', 'TRVB', 'TRVC');
select public.start_trivia();

insert into public.people (id, name, name_key, created_at) values
  ('dddddddd-0000-0000-0000-00000000c001', 'Draft K1', 'draft k1', '2026-12-24 10:00:00+00'),
  ('dddddddd-0000-0000-0000-00000000c002', 'Draft K2', 'draft k2', '2026-12-24 10:00:00+00'),
  ('dddddddd-0000-0000-0000-00000000c003', 'Draft K3', 'draft k3', '2026-12-24 10:00:00+00'),
  ('dddddddd-0000-0000-0000-00000000a001', 'Draft P01', 'draft p01', '2026-12-24 10:00:01+00'),
  ('dddddddd-0000-0000-0000-00000000a002', 'Draft P02', 'draft p02', '2026-12-24 10:00:02+00'),
  ('dddddddd-0000-0000-0000-00000000a003', 'Draft P03', 'draft p03', '2026-12-24 10:00:03+00'),
  ('dddddddd-0000-0000-0000-00000000a004', 'Draft P04', 'draft p04', '2026-12-24 10:00:04+00'),
  ('dddddddd-0000-0000-0000-00000000a005', 'Draft P05', 'draft p05', '2026-12-24 10:00:05+00'),
  ('dddddddd-0000-0000-0000-00000000a006', 'Draft P06', 'draft p06', '2026-12-24 10:00:06+00'),
  ('dddddddd-0000-0000-0000-00000000a007', 'Draft P07', 'draft p07', '2026-12-24 10:00:07+00'),
  ('dddddddd-0000-0000-0000-00000000a008', 'Draft P08', 'draft p08', '2026-12-24 10:00:08+00'),
  ('dddddddd-0000-0000-0000-00000000a009', 'Draft P09', 'draft p09', '2026-12-24 10:00:09+00'),
  ('dddddddd-0000-0000-0000-00000000a010', 'Draft P10', 'draft p10', '2026-12-24 10:00:10+00'),
  ('dddddddd-0000-0000-0000-00000000a011', 'Draft P11', 'draft p11', '2026-12-24 10:00:11+00'),
  ('dddddddd-0000-0000-0000-00000000a012', 'Draft P12', 'draft p12', '2026-12-24 10:00:12+00');

create temp table _dq as
  select q.id, q.ordinal, k.correct_option, q.options
  from public.trivia_questions q
  join public.trivia_answer_key k on k.question_id = q.id
  where q.cycle = 1;

-- Correct answers for the first p_through ordinals, one wrong option
-- otherwise: score = p_through. Distinct scores keep ranks deterministic.
create function pg_temp._dans(p_through int) returns jsonb
language sql as $$
  select coalesce(jsonb_object_agg(q.id::text,
    case when q.ordinal <= p_through then q.correct_option
         else (select o from jsonb_array_elements_text(q.options) as t(o)
               where o <> q.correct_option limit 1)
    end order by q.ordinal), '{}'::jsonb)
  from _dq q;
$$;

-- Captains score 15/14/13 (ranks 1-3); the pool scores 12..1.
select public.start_trivia_attempt('dddddddd-0000-0000-0000-00000000c001'::uuid);
select public.start_trivia_attempt('dddddddd-0000-0000-0000-00000000c002'::uuid);
select public.start_trivia_attempt('dddddddd-0000-0000-0000-00000000c003'::uuid);
select public.start_trivia_attempt('dddddddd-0000-0000-0000-00000000a001'::uuid);
select public.start_trivia_attempt('dddddddd-0000-0000-0000-00000000a002'::uuid);
select public.start_trivia_attempt('dddddddd-0000-0000-0000-00000000a003'::uuid);
select public.start_trivia_attempt('dddddddd-0000-0000-0000-00000000a004'::uuid);
select public.start_trivia_attempt('dddddddd-0000-0000-0000-00000000a005'::uuid);
select public.start_trivia_attempt('dddddddd-0000-0000-0000-00000000a006'::uuid);
select public.start_trivia_attempt('dddddddd-0000-0000-0000-00000000a007'::uuid);
select public.start_trivia_attempt('dddddddd-0000-0000-0000-00000000a008'::uuid);
select public.start_trivia_attempt('dddddddd-0000-0000-0000-00000000a009'::uuid);
select public.start_trivia_attempt('dddddddd-0000-0000-0000-00000000a010'::uuid);
select public.start_trivia_attempt('dddddddd-0000-0000-0000-00000000a011'::uuid);
select public.start_trivia_attempt('dddddddd-0000-0000-0000-00000000a012'::uuid);
select public.submit_trivia('dddddddd-0000-0000-0000-00000000c001'::uuid, pg_temp._dans(15));
select public.submit_trivia('dddddddd-0000-0000-0000-00000000c002'::uuid, pg_temp._dans(14));
select public.submit_trivia('dddddddd-0000-0000-0000-00000000c003'::uuid, pg_temp._dans(13));
select public.submit_trivia('dddddddd-0000-0000-0000-00000000a001'::uuid, pg_temp._dans(12));
select public.submit_trivia('dddddddd-0000-0000-0000-00000000a002'::uuid, pg_temp._dans(11));
select public.submit_trivia('dddddddd-0000-0000-0000-00000000a003'::uuid, pg_temp._dans(10));
select public.submit_trivia('dddddddd-0000-0000-0000-00000000a004'::uuid, pg_temp._dans(9));
select public.submit_trivia('dddddddd-0000-0000-0000-00000000a005'::uuid, pg_temp._dans(8));
select public.submit_trivia('dddddddd-0000-0000-0000-00000000a006'::uuid, pg_temp._dans(7));
select public.submit_trivia('dddddddd-0000-0000-0000-00000000a007'::uuid, pg_temp._dans(6));
select public.submit_trivia('dddddddd-0000-0000-0000-00000000a008'::uuid, pg_temp._dans(5));
select public.submit_trivia('dddddddd-0000-0000-0000-00000000a009'::uuid, pg_temp._dans(4));
select public.submit_trivia('dddddddd-0000-0000-0000-00000000a010'::uuid, pg_temp._dans(3));
select public.submit_trivia('dddddddd-0000-0000-0000-00000000a011'::uuid, pg_temp._dans(2));
select public.submit_trivia('dddddddd-0000-0000-0000-00000000a012'::uuid, pg_temp._dans(1));

select p1517_assert((public.close_trivia() ->> 'ranked') = '15',
  'fixture A: all 15 ranked');
select public.respond_captain_offer('dddddddd-0000-0000-0000-00000000c001'::uuid, true);
select public.respond_captain_offer('dddddddd-0000-0000-0000-00000000c002'::uuid, true);
select public.respond_captain_offer('dddddddd-0000-0000-0000-00000000c003'::uuid, true);
select p1517_assert((select phase from public.draft_state) = 'draft',
  'fixture A: phase draft after three accepts');
select p1517_assert((select array_agg(a.rank order by d.ordinal)
    from public.draft_order d
    join public.teams t on t.id = d.team_id
    join public.trivia_attempts a on a.person_id = t.captain_person_id
      and a.cycle = d.cycle where d.cycle = 1) = array[1, 2, 3],
  'fixture A: draft_order follows captain rank');

-- start_draft snapshots the pool (everyone unassigned) and parks the FIRST
-- snake position (0) on the rank-1 captain's team.
select p1517_assert((public.start_draft() ->> 'status') = 'started'
  and (public.start_draft() ->> 'pool') = '12',
  'start_draft snapshots 12 pool players (idempotent second call)');
select p1517_assert((select current_pick_index from public.draft_state where cycle = 1) = 0
  and (select current_team_id from public.draft_state where cycle = 1)
    = (select team_id from public.draft_order where cycle = 1 and ordinal = 1),
  'start_draft parks the turn at snake position 0');
select p1517_assert((select count(*) from public.draft_pool dp
    join public.people pl on pl.id = dp.person_id
    where dp.cycle = 1 and pl.team_id is not null) = 0
  and (select count(*) from public.draft_pool where cycle = 1) = 12,
  'the snapshot excludes seated captains');

-- Post-start joiners are NOT in the snapshot (free agents, P-1523).
insert into public.people (id, name, name_key)
  values ('dddddddd-0000-0000-0000-00000000a090', 'Larry Late', 'larry late');
select p1517_fails('P17TC', 'not_in_pool',
  $f$select public.draft_pick('dddddddd-0000-0000-0000-00000000c001'::uuid,
    'dddddddd-0000-0000-0000-00000000a090'::uuid)$f$);
select p1517_fails('P17TC', 'not_turn',
  $f$select public.draft_pick('dddddddd-0000-0000-0000-00000000c002'::uuid,
    'dddddddd-0000-0000-0000-00000000a001'::uuid)$f$);
select p1517_fails('P17TC', 'not_turn',
  $f$select public.draft_pick('dddddddd-0000-0000-0000-00000000a001'::uuid,
    'dddddddd-0000-0000-0000-00000000a002'::uuid)$f$);

-- pos0: rank-1 captain picks P01; the turn advances to ordinal 2.
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c001'::uuid,
    'dddddddd-0000-0000-0000-00000000a001'::uuid) ->> 'status') = 'picked',
  'pos0: pick lands');
select p1517_assert((select current_pick_index from public.draft_state where cycle = 1) = 1
  and (select current_team_id from public.draft_state where cycle = 1)
    = (select team_id from public.draft_order where cycle = 1 and ordinal = 2),
  'the turn advanced to the ordinal-2 team');

-- pos1: the stale ordinal-1 captain is out of turn; the host auto-picks
-- the deterministic first legal player (join order: created_at, id = P02).
select p1517_fails('P17TC', 'not_turn',
  $f$select public.draft_pick('dddddddd-0000-0000-0000-00000000c001'::uuid,
    'dddddddd-0000-0000-0000-00000000a002'::uuid)$f$);
select p1517_assert((public.draft_auto_pick() ->> 'personId')
    = 'dddddddd-0000-0000-0000-00000000a002',
  'host auto-pick takes the first legal pool player (P02)');
select p1517_assert((select count(*) from public.draft_log
    where action = 'auto' and actor = 'host'
      and person_id = 'dddddddd-0000-0000-0000-00000000a002') = 1,
  'the host auto-pick is logged');

-- pos2: pool/a draft-audit rejections, then the real pick.
select p1517_fails('P17TC', 'already_drafted',
  $f$select public.draft_pick('dddddddd-0000-0000-0000-00000000c003'::uuid,
    'dddddddd-0000-0000-0000-00000000a001'::uuid)$f$);
select p1517_fails('P17TC', 'captains are not draftable',
  $f$select public.draft_pick('dddddddd-0000-0000-0000-00000000c003'::uuid,
    'dddddddd-0000-0000-0000-00000000c001'::uuid)$f$);
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c003'::uuid,
    'dddddddd-0000-0000-0000-00000000a003'::uuid) ->> 'status') = 'picked', 'pos2: P03');

-- pos3..pos11: the snake continues 3-3-2-1-1-2-3-3-2-1; a team may pick
-- twice across the wrap, and the pool empties exactly at pos11.
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c003'::uuid,
    'dddddddd-0000-0000-0000-00000000a004'::uuid) ->> 'status') = 'picked', 'pos3: P04');
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c002'::uuid,
    'dddddddd-0000-0000-0000-00000000a005'::uuid) ->> 'status') = 'picked', 'pos4: P05');
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c001'::uuid,
    'dddddddd-0000-0000-0000-00000000a006'::uuid) ->> 'status') = 'picked', 'pos5: P06');
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c001'::uuid,
    'dddddddd-0000-0000-0000-00000000a007'::uuid) ->> 'status') = 'picked', 'pos6: P07 (wrap repeats ordinal 1)');
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c002'::uuid,
    'dddddddd-0000-0000-0000-00000000a008'::uuid) ->> 'status') = 'picked', 'pos7: P08');
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c003'::uuid,
    'dddddddd-0000-0000-0000-00000000a009'::uuid) ->> 'status') = 'picked', 'pos8: P09');
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c003'::uuid,
    'dddddddd-0000-0000-0000-00000000a010'::uuid) ->> 'status') = 'picked', 'pos9: P10');
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c002'::uuid,
    'dddddddd-0000-0000-0000-00000000a011'::uuid) ->> 'status') = 'picked', 'pos10: P11');
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c001'::uuid,
    'dddddddd-0000-0000-0000-00000000a012'::uuid) ->> 'status') = 'picked', 'pos11: P12 completes');

select p1517_assert((select phase from public.draft_state where cycle = 1) = 'complete',
  'the draft completes when the pool empties');
select p1517_assert((select current_team_id from public.draft_state where cycle = 1) is null,
  'no team holds the turn after completion');
select p1517_assert((select count(*) from public.draft_log
    where action = 'complete' and actor = 'system') = 1,
  'the completion is logged');

-- The snake, read off the log: pool picks in seq order hit ordinals
-- 1-2-3-3-2-1-1-2-3-3-2-1 (the auto-pick at pos1 included).
select p1517_assert((select coalesce(array_agg(d.ordinal order by l.seq), '{}')
    from public.draft_log l
    join public.draft_order d on d.cycle = l.cycle and d.team_id = l.team_id
    where l.seq > (select coalesce(max(seq), 0) from public.draft_log
                   where person_id in ('dddddddd-0000-0000-0000-00000000c001'::uuid,
                                       'dddddddd-0000-0000-0000-00000000c002'::uuid,
                                       'dddddddd-0000-0000-0000-00000000c003'::uuid))
      and l.person_id is not null) = array[1, 2, 3, 3, 2, 1, 1, 2, 3, 3, 2, 1],
  'the snake pick order is 1-2-3-3-2-1 repeating');
select p1517_assert((select max(c) from (
    select count(*) as c from public.people group by team_id having team_id is not null) s) = 5,
  'capacity 5: every team filled to exactly 5 (captain + 4)');
select p1517_assert((select count(*) from public.people
    where id::text like 'dddddddd-0000-0000-0000-00000000a0%' and team_id is not null) = 12,
  'all 12 pool players seated');
select p1517_assert((select team_id from public.people
    where id = 'dddddddd-0000-0000-0000-00000000a090') is null,
  'the post-start joiner stayed a free agent and never blocked completion');
select p1517_assert((select count(*) from public.draft_pool where cycle = 1) = 12,
  'the snapshot is kept (auditable) after the draft');

-- After completion everything is wrong_phase.
select p1517_fails('P17TC', 'wrong_phase',
  $f$select public.draft_pick('dddddddd-0000-0000-0000-00000000c001'::uuid,
    'dddddddd-0000-0000-0000-00000000a090'::uuid)$f$);
select p1517_fails('P17TC', 'wrong_phase', 'select public.draft_skip()');
select p1517_fails('P17TC', 'wrong_phase', 'select public.draft_auto_pick()');
select p1517_fails('P17TC', 'wrong_phase', 'select public.start_draft()');

-- ---------------------------------------------------------------------------
-- Fixture B: capacity 4, spread + pigeonhole, host skip, and the automatic
-- skips. Direct 2-team state: A drafts F1 early and is then spread-blocked
-- while B stays flagless; B fills to its flagged cap of 4 and is
-- auto-skipped when full.
-- ---------------------------------------------------------------------------
select p1517_assert((public.reset_trivia(:'triv8') ->> 'questions') = '8',
  'fixture B: round seeded');
delete from public.people;
-- Two teams only: a third would add phantom capacity to the feasibility math.
delete from public.teams where join_code not in ('TRVA', 'TRVB');
insert into public.people (id, name, name_key, small_team) values
  ('dddddddd-0000-0000-0000-00000000c001', 'Draft CA', 'draft ca', false),
  ('dddddddd-0000-0000-0000-00000000c002', 'Draft CB', 'draft cb', false),
  ('dddddddd-0000-0000-0000-00000000a001', 'Draft F1', 'draft f1', true),
  ('dddddddd-0000-0000-0000-00000000a002', 'Draft F2', 'draft f2', true),
  ('dddddddd-0000-0000-0000-00000000a003', 'Draft F3', 'draft f3', true),
  ('dddddddd-0000-0000-0000-00000000a004', 'Draft F4', 'draft f4', true),
  ('dddddddd-0000-0000-0000-00000000b001', 'Draft U1', 'draft u1', false),
  ('dddddddd-0000-0000-0000-00000000b002', 'Draft U2', 'draft u2', false);
select pg_temp._cap('TRVA', 'dddddddd-0000-0000-0000-00000000c001'::uuid);
select pg_temp._cap('TRVB', 'dddddddd-0000-0000-0000-00000000c002'::uuid);
select pg_temp._mk2team_draft('TRVA');
select pg_temp._fill_pool();

select p1517_assert((public.start_draft() ->> 'status') = 'already_started',
  'start_draft is idempotent once the snapshot exists');

-- pos0: A's FIRST flagged pick is the spread (never blocked).
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c001'::uuid,
    'dddddddd-0000-0000-0000-00000000a001'::uuid) ->> 'status') = 'picked',
  'pos0: a flagless team takes its first small-team player');
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c002'::uuid,
    'dddddddd-0000-0000-0000-00000000b001'::uuid) ->> 'status') = 'picked', 'pos1: B takes U1');
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c002'::uuid,
    'dddddddd-0000-0000-0000-00000000b002'::uuid) ->> 'status') = 'picked', 'pos2: B takes U2');

-- A now holds a flag while B is flagless with room: every A pick of the
-- remaining flagged players is spread-blocked, so the sweep auto-skips A
-- twice and parks the turn on B (pos5).
select p1517_assert((select current_pick_index from public.draft_state where cycle = 1) = 5,
  'the sweep skipped spread-blocked A and parked on B');
select p1517_assert((select count(*) from public.draft_log
    where action = 'auto' and actor = 'system'
      and team_id = (select team_id from public.draft_order
                     where cycle = 1 and ordinal = 1)) = 2,
  'spread-blocked turns are logged as system auto-skips');

-- The explicit rejection, pinned via a direct park on A's blocked turn.
select pg_temp._park(3, 1);
select p1517_fails('P17TC', 'flagged_spread',
  $f$select public.draft_pick('dddddddd-0000-0000-0000-00000000c001'::uuid,
    'dddddddd-0000-0000-0000-00000000a002'::uuid)$f$);
select p1517_fails('P17TC', 'flagged_spread',
  $f$select public.draft_pick('dddddddd-0000-0000-0000-00000000c001'::uuid,
    'dddddddd-0000-0000-0000-00000000a003'::uuid)$f$);
select p1517_fails('P17TC', 'flagged_spread',
  $f$select public.draft_pick('dddddddd-0000-0000-0000-00000000c001'::uuid,
    'dddddddd-0000-0000-0000-00000000a004'::uuid)$f$);

-- Host skip: logged, then the sweep still skips A (pos4) and parks B.
select p1517_assert((public.draft_skip() ->> 'status') = 'skipped', 'host skip');
select p1517_assert((select count(*) from public.draft_log
    where action = 'skip' and actor = 'host') = 1,
  'the host skip is logged');
select p1517_assert((select current_pick_index from public.draft_state where cycle = 1) = 5,
  'the sweep re-parked on B after the skip');

-- pos5: B takes its first flagged player (allowed, B flagless), which
-- fills B to its flagged cap of 4: the sweep auto-skips full B at pos6 and
-- parks A (pos7).
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c002'::uuid,
    'dddddddd-0000-0000-0000-00000000a002'::uuid) ->> 'status') = 'picked',
  'pos5: B takes its first small-team player');
select p1517_assert((select current_pick_index from public.draft_state where cycle = 1) = 7,
  'full B was auto-skipped');
select p1517_assert((select count(*) from public.draft_log
    where action = 'auto' and actor = 'system'
      and team_id = (select team_id from public.draft_order
                     where cycle = 1 and ordinal = 2)) = 1,
  'the full-team skip is logged as a system auto-skip');

-- Capacity 4, pinned: full B cannot take a fifth member.
select pg_temp._park(6, 2);
select p1517_fails('P17TC', 'full',
  $f$select public.draft_pick('dddddddd-0000-0000-0000-00000000c002'::uuid,
    'dddddddd-0000-0000-0000-00000000a003'::uuid)$f$);
select pg_temp._park(7, 1);

-- Pigeonhole: A holds a flag, no flagless team remains, so A may double.
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c001'::uuid,
    'dddddddd-0000-0000-0000-00000000a003'::uuid) ->> 'status') = 'picked',
  'pos7: doubling allowed only when no flagless team can receive');
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c001'::uuid,
    'dddddddd-0000-0000-0000-00000000a004'::uuid) ->> 'status') = 'picked',
  'pos8: the last pick completes the draft');
select p1517_assert((select phase from public.draft_state where cycle = 1) = 'complete',
  'fixture B completes');
select p1517_assert((select count(*) from public.people
    where team_id = (select id from public.teams where join_code = 'TRVA')) = 4
  and (select count(*) from public.people
    where team_id = (select id from public.teams where join_code = 'TRVB')) = 4,
  'both flagged teams hold exactly 4 (capacity 4)');
select p1517_assert((select coalesce(array_agg(d.ordinal order by l.seq), '{}')
    from public.draft_log l
    join public.draft_order d on d.cycle = l.cycle and d.team_id = l.team_id) = array[1, 2, 2, 1, 1, 1, 1, 2, 2, 1, 1],
  'fixture B turn sequence: picks + skips follow the snake');
select p1517_fails('P17TC', 'wrong_phase',
  $f$select public.draft_pick('dddddddd-0000-0000-0000-00000000c001'::uuid,
    'dddddddd-0000-0000-0000-00000000a001'::uuid)$f$);

-- ---------------------------------------------------------------------------
-- Fixture C: start_draft refusals (would-strand), the exact-fit success,
-- mid-draft feasibility, and the flagged captain.
-- ---------------------------------------------------------------------------

-- C1: 11 pool players against 2 teams (8 pool seats) cannot complete.
select p1517_assert((public.reset_trivia(:'triv8') ->> 'questions') = '8', 'C1 seeded');
delete from public.people;
insert into public.people (id, name, name_key, created_at) values
  ('dddddddd-0000-0000-0000-00000000c001', 'Draft CA', 'draft ca', '2026-12-24 10:00:00+00'),
  ('dddddddd-0000-0000-0000-00000000c002', 'Draft CB', 'draft cb', '2026-12-24 10:00:00+00'),
  ('dddddddd-0000-0000-0000-00000000b001', 'Draft W01', 'draft w01', '2026-12-24 10:00:01+00'),
  ('dddddddd-0000-0000-0000-00000000b002', 'Draft W02', 'draft w02', '2026-12-24 10:00:02+00'),
  ('dddddddd-0000-0000-0000-00000000b003', 'Draft W03', 'draft w03', '2026-12-24 10:00:03+00'),
  ('dddddddd-0000-0000-0000-00000000b004', 'Draft W04', 'draft w04', '2026-12-24 10:00:04+00'),
  ('dddddddd-0000-0000-0000-00000000b005', 'Draft W05', 'draft w05', '2026-12-24 10:00:05+00'),
  ('dddddddd-0000-0000-0000-00000000b006', 'Draft W06', 'draft w06', '2026-12-24 10:00:06+00'),
  ('dddddddd-0000-0000-0000-00000000b007', 'Draft W07', 'draft w07', '2026-12-24 10:00:07+00'),
  ('dddddddd-0000-0000-0000-00000000b008', 'Draft W08', 'draft w08', '2026-12-24 10:00:08+00'),
  ('dddddddd-0000-0000-0000-00000000b009', 'Draft W09', 'draft w09', '2026-12-24 10:00:09+00'),
  ('dddddddd-0000-0000-0000-00000000b010', 'Draft W10', 'draft w10', '2026-12-24 10:00:10+00'),
  ('dddddddd-0000-0000-0000-00000000b011', 'Draft W11', 'draft w11', '2026-12-24 10:00:11+00');
select pg_temp._cap('TRVA', 'dddddddd-0000-0000-0000-00000000c001'::uuid);
select pg_temp._cap('TRVB', 'dddddddd-0000-0000-0000-00000000c002'::uuid);
select pg_temp._mk2team_draft('TRVA');
select p1517_fails('P17TC', 'would_strand', 'select public.start_draft()');
select p1517_assert((select count(*) from public.draft_pool) = 0,
  'a refused snapshot is rolled back (pool empty)');
select p1517_assert((select phase from public.draft_state where cycle = 1) = 'draft',
  'the refusal leaves the draft phase standing');

-- C2: more flagged players than flaggable slots (2 captains hold 2 of the
-- 8 slots; 9 flagged players need 6).
select p1517_assert((public.reset_trivia(:'triv8') ->> 'questions') = '8', 'C2 seeded');
delete from public.people;
insert into public.people (id, name, name_key, small_team) values
  ('dddddddd-0000-0000-0000-00000000c001', 'Draft CA', 'draft ca', false),
  ('dddddddd-0000-0000-0000-00000000c002', 'Draft CB', 'draft cb', false),
  ('dddddddd-0000-0000-0000-00000000a001', 'Draft G01', 'draft g01', true),
  ('dddddddd-0000-0000-0000-00000000a002', 'Draft G02', 'draft g02', true),
  ('dddddddd-0000-0000-0000-00000000a003', 'Draft G03', 'draft g03', true),
  ('dddddddd-0000-0000-0000-00000000a004', 'Draft G04', 'draft g04', true),
  ('dddddddd-0000-0000-0000-00000000a005', 'Draft G05', 'draft g05', true),
  ('dddddddd-0000-0000-0000-00000000a006', 'Draft G06', 'draft g06', true),
  ('dddddddd-0000-0000-0000-00000000a007', 'Draft G07', 'draft g07', true),
  ('dddddddd-0000-0000-0000-00000000a008', 'Draft G08', 'draft g08', true),
  ('dddddddd-0000-0000-0000-00000000a009', 'Draft G09', 'draft g09', true);
select pg_temp._cap('TRVA', 'dddddddd-0000-0000-0000-00000000c001'::uuid);
select pg_temp._cap('TRVB', 'dddddddd-0000-0000-0000-00000000c002'::uuid);
select pg_temp._mk2team_draft('TRVA');
select p1517_fails('P17TC', 'would_strand', 'select public.start_draft()');
select p1517_assert((select count(*) from public.draft_pool) = 0,
  'the flagged-capacity refusal rolls back too');

-- C3: the exact fit (6 flagged, 2 captains holding 2 of 8 slots) is
-- feasible and completes with both flagged teams at exactly 4.
select p1517_assert((public.reset_trivia(:'triv8') ->> 'questions') = '8', 'C3 seeded');
delete from public.people;
insert into public.people (id, name, name_key, small_team) values
  ('dddddddd-0000-0000-0000-00000000c001', 'Draft CA', 'draft ca', false),
  ('dddddddd-0000-0000-0000-00000000c002', 'Draft CB', 'draft cb', false),
  ('dddddddd-0000-0000-0000-00000000a001', 'Draft G01', 'draft g01', true),
  ('dddddddd-0000-0000-0000-00000000a002', 'Draft G02', 'draft g02', true),
  ('dddddddd-0000-0000-0000-00000000a003', 'Draft G03', 'draft g03', true),
  ('dddddddd-0000-0000-0000-00000000a004', 'Draft G04', 'draft g04', true),
  ('dddddddd-0000-0000-0000-00000000a005', 'Draft G05', 'draft g05', true),
  ('dddddddd-0000-0000-0000-00000000a006', 'Draft G06', 'draft g06', true);
select pg_temp._cap('TRVA', 'dddddddd-0000-0000-0000-00000000c001'::uuid);
select pg_temp._cap('TRVB', 'dddddddd-0000-0000-0000-00000000c002'::uuid);
select pg_temp._mk2team_draft('TRVA');
select p1517_assert((public.start_draft() ->> 'status') = 'started'
  and (public.start_draft() ->> 'pool') = '6',
  'the exact-fit flagged pool starts');
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c001'::uuid,
    'dddddddd-0000-0000-0000-00000000a001'::uuid) ->> 'status') = 'picked', 'C3 pos0');
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c002'::uuid,
    'dddddddd-0000-0000-0000-00000000a002'::uuid) ->> 'status') = 'picked', 'C3 pos1');
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c002'::uuid,
    'dddddddd-0000-0000-0000-00000000a003'::uuid) ->> 'status') = 'picked', 'C3 pos2 (pigeonhole)');
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c001'::uuid,
    'dddddddd-0000-0000-0000-00000000a004'::uuid) ->> 'status') = 'picked', 'C3 pos3');
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c001'::uuid,
    'dddddddd-0000-0000-0000-00000000a005'::uuid) ->> 'status') = 'picked', 'C3 pos4');
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c002'::uuid,
    'dddddddd-0000-0000-0000-00000000a006'::uuid) ->> 'status') = 'picked', 'C3 pos5 completes');
select p1517_assert((select phase from public.draft_state where cycle = 1) = 'complete'
  and (select count(*) from public.people
       where small_team and team_id is not null) = 6,
  'the exact fit seats all 6 flagged players (teams at 4/4)');

-- C4: mid-draft feasibility. A holds 5 (flagless), B holds 4; the pool is
-- one flagged + two unflagged. Every A pick hits capacity; B's unflagged
-- pick would strand the flagged player.
select p1517_assert((public.reset_trivia(:'triv8') ->> 'questions') = '8', 'C4 seeded');
delete from public.people;
insert into public.people (id, name, name_key, small_team) values
  ('dddddddd-0000-0000-0000-00000000c001', 'Draft CA', 'draft ca', false),
  ('dddddddd-0000-0000-0000-00000000c002', 'Draft CB', 'draft cb', false),
  ('dddddddd-0000-0000-0000-00000000b101', 'Draft Am1', 'draft am1', false),
  ('dddddddd-0000-0000-0000-00000000b102', 'Draft Am2', 'draft am2', false),
  ('dddddddd-0000-0000-0000-00000000b103', 'Draft Am3', 'draft am3', false),
  ('dddddddd-0000-0000-0000-00000000b104', 'Draft Am4', 'draft am4', false),
  ('dddddddd-0000-0000-0000-00000000b105', 'Draft Bm1', 'draft bm1', false),
  ('dddddddd-0000-0000-0000-00000000b106', 'Draft Bm2', 'draft bm2', false),
  ('dddddddd-0000-0000-0000-00000000b107', 'Draft Bm3', 'draft bm3', false),
  ('dddddddd-0000-0000-0000-00000000a001', 'Draft F1', 'draft f1', true),
  ('dddddddd-0000-0000-0000-00000000b001', 'Draft U1', 'draft u1', false),
  ('dddddddd-0000-0000-0000-00000000b002', 'Draft U2', 'draft u2', false);
select pg_temp._cap('TRVA', 'dddddddd-0000-0000-0000-00000000c001'::uuid);
select pg_temp._cap('TRVB', 'dddddddd-0000-0000-0000-00000000c002'::uuid);
update public.people set team_id = (select id from public.teams where join_code = 'TRVA')
  where id in ('dddddddd-0000-0000-0000-00000000b101'::uuid,
               'dddddddd-0000-0000-0000-00000000b102'::uuid,
               'dddddddd-0000-0000-0000-00000000b103'::uuid,
               'dddddddd-0000-0000-0000-00000000b104'::uuid);
update public.people set team_id = (select id from public.teams where join_code = 'TRVB')
  where id in ('dddddddd-0000-0000-0000-00000000b105'::uuid,
               'dddddddd-0000-0000-0000-00000000b106'::uuid,
               'dddddddd-0000-0000-0000-00000000b107'::uuid);
select pg_temp._mk2team_draft('TRVA');
insert into public.draft_pool (cycle, person_id) values
  (1, 'dddddddd-0000-0000-0000-00000000a001'::uuid),
  (1, 'dddddddd-0000-0000-0000-00000000b001'::uuid),
  (1, 'dddddddd-0000-0000-0000-00000000b002'::uuid);

select p1517_fails('P17TC', 'full',
  $f$select public.draft_pick('dddddddd-0000-0000-0000-00000000c001'::uuid,
    'dddddddd-0000-0000-0000-00000000a001'::uuid)$f$);
select p1517_fails('P17TC', 'full',
  $f$select public.draft_pick('dddddddd-0000-0000-0000-00000000c001'::uuid,
    'dddddddd-0000-0000-0000-00000000b001'::uuid)$f$);
select p1517_fails('P17TC', 'not_turn',
  $f$select public.draft_pick('dddddddd-0000-0000-0000-00000000c002'::uuid,
    'dddddddd-0000-0000-0000-00000000b001'::uuid)$f$);
select pg_temp._park(1, 2);
select p1517_fails('P17TC', 'would_strand',
  $f$select public.draft_pick('dddddddd-0000-0000-0000-00000000c002'::uuid,
    'dddddddd-0000-0000-0000-00000000b001'::uuid)$f$);
select p1517_fails('P17TC', 'full',
  $f$select public.draft_pick('dddddddd-0000-0000-0000-00000000c002'::uuid,
    'dddddddd-0000-0000-0000-00000000a001'::uuid)$f$);
select p1517_assert((select count(*) from public.draft_pool dp
    join public.people pl on pl.id = dp.person_id
    where dp.cycle = 1 and pl.team_id is null) = 3,
  'rejected picks changed nothing (pool intact)');
select p1517_assert(not exists (select 1 from public.draft_log),
  'rejected picks logged nothing');

-- C5: a flagged CAPTAIN caps their team at 4 from the start.
select p1517_assert((public.reset_trivia(:'triv8') ->> 'questions') = '8', 'C5 seeded');
delete from public.people;
insert into public.people (id, name, name_key, small_team, created_at) values
  ('dddddddd-0000-0000-0000-00000000c001', 'Draft CA', 'draft ca', true, '2026-12-24 10:00:00+00'),
  ('dddddddd-0000-0000-0000-00000000c002', 'Draft CB', 'draft cb', false, '2026-12-24 10:00:00+00'),
  ('dddddddd-0000-0000-0000-00000000b001', 'Draft W01', 'draft w01', false, '2026-12-24 10:00:01+00'),
  ('dddddddd-0000-0000-0000-00000000b002', 'Draft W02', 'draft w02', false, '2026-12-24 10:00:02+00'),
  ('dddddddd-0000-0000-0000-00000000b003', 'Draft W03', 'draft w03', false, '2026-12-24 10:00:03+00'),
  ('dddddddd-0000-0000-0000-00000000b004', 'Draft W04', 'draft w04', false, '2026-12-24 10:00:04+00'),
  ('dddddddd-0000-0000-0000-00000000b005', 'Draft W05', 'draft w05', false, '2026-12-24 10:00:05+00'),
  ('dddddddd-0000-0000-0000-00000000b006', 'Draft W06', 'draft w06', false, '2026-12-24 10:00:06+00'),
  ('dddddddd-0000-0000-0000-00000000b007', 'Draft W07', 'draft w07', false, '2026-12-24 10:00:07+00');
select pg_temp._cap('TRVA', 'dddddddd-0000-0000-0000-00000000c001'::uuid);
select pg_temp._cap('TRVB', 'dddddddd-0000-0000-0000-00000000c002'::uuid);
select pg_temp._mk2team_draft('TRVA');
select p1517_assert((public.start_draft() ->> 'status') = 'started'
  and (public.start_draft() ->> 'pool') = '7',
  'the flagged-captain pool starts (7 = 3 + 4 seats)');
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c001'::uuid,
    'dddddddd-0000-0000-0000-00000000b001'::uuid) ->> 'status') = 'picked', 'C5 pos0');
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c002'::uuid,
    'dddddddd-0000-0000-0000-00000000b002'::uuid) ->> 'status') = 'picked', 'C5 pos1');
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c002'::uuid,
    'dddddddd-0000-0000-0000-00000000b003'::uuid) ->> 'status') = 'picked', 'C5 pos2');
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c001'::uuid,
    'dddddddd-0000-0000-0000-00000000b004'::uuid) ->> 'status') = 'picked', 'C5 pos3');
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c001'::uuid,
    'dddddddd-0000-0000-0000-00000000b005'::uuid) ->> 'status') = 'picked', 'C5 pos4 fills A to 4');
select pg_temp._park(7, 1);
select p1517_fails('P17TC', 'full',
  $f$select public.draft_pick('dddddddd-0000-0000-0000-00000000c001'::uuid,
    'dddddddd-0000-0000-0000-00000000b006'::uuid)$f$);
select pg_temp._park(5, 2);
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c002'::uuid,
    'dddddddd-0000-0000-0000-00000000b006'::uuid) ->> 'status') = 'picked', 'C5 pos5');
select p1517_assert((public.draft_pick('dddddddd-0000-0000-0000-00000000c002'::uuid,
    'dddddddd-0000-0000-0000-00000000b007'::uuid) ->> 'status') = 'picked', 'C5 pos6 completes');
select p1517_assert((select phase from public.draft_state where cycle = 1) = 'complete'
  and (select count(*) from public.people
       where team_id = (select id from public.teams where join_code = 'TRVA')) = 4
  and (select count(*) from public.people
       where team_id = (select id from public.teams where join_code = 'TRVB')) = 5,
  'the flagged captain capped A at 4 while B filled to 5');

-- Reset paths clear the pool with the rest of the chain.
select public.restart_captains();
select p1517_assert((select count(*) from public.draft_pool) = 0
  and (select count(*) from public.draft_log) = 0
  and (select phase from public.draft_state where cycle = 1) = 'idle',
  'restart-captains clears the pool snapshot with the chain');
select public.reset_game('{"teams":[{"join_code":"DRVA","color":"#ff0000"},{"join_code":"DRVB","color":"#00ff00"}]}');
select p1517_assert((select count(*) from public.draft_pool) = 0
  and (select count(*) from public.teams where join_code in ('DRVA', 'DRVB')) = 2,
  'reset_game wipes the pool and rebuilds the teams');

-- ---------------------------------------------------------------------------
-- Fixture D: leave the race field ready for run-sql.sh — phase 'draft',
-- turn parked at snake position 0 (captain A), pool of exactly three
-- unassigned players. The races below (in run-sql.sh) pin: same-captain
-- double-submit yields one picked + one not_turn; a stale captain racing
-- the current one for the same player yields one picked + one not_turn;
-- nobody is ever double-assigned.
-- ---------------------------------------------------------------------------
insert into public.people (id, name, name_key) values
  ('dddddddd-0000-0000-0000-00000000c001', 'Draft Captain A', 'draft captain a'),
  ('dddddddd-0000-0000-0000-00000000c002', 'Draft Captain B', 'draft captain b'),
  ('dddddddd-0000-0000-0000-00000000a001', 'Draft X', 'draft x'),
  ('dddddddd-0000-0000-0000-00000000a002', 'Draft Y', 'draft y'),
  ('dddddddd-0000-0000-0000-00000000a003', 'Draft Z', 'draft z');
select pg_temp._cap('DRVA', 'dddddddd-0000-0000-0000-00000000c001'::uuid);
select pg_temp._cap('DRVB', 'dddddddd-0000-0000-0000-00000000c002'::uuid);
select pg_temp._mk2team_draft('DRVA');
insert into public.draft_pool (cycle, person_id) values
  (1, 'dddddddd-0000-0000-0000-00000000a001'::uuid),
  (1, 'dddddddd-0000-0000-0000-00000000a002'::uuid),
  (1, 'dddddddd-0000-0000-0000-00000000a003'::uuid);
select p1517_assert((select phase from public.draft_state where cycle = 1) = 'draft'
  and (select current_pick_index from public.draft_state where cycle = 1) = 0
  and (select count(*) from public.draft_pool
       join public.people on people.id = draft_pool.person_id
       where people.team_id is null) = 3
  and (select captain_person_id from public.teams
       where id = (select team_id from public.draft_order
                   where cycle = 1 and ordinal = 1))
    = 'dddddddd-0000-0000-0000-00000000c001',
  'race field ready: draft open, turn on captain A, pool X/Y/Z');

\echo 'draft.sql: ALL ASSERTIONS PASSED'
