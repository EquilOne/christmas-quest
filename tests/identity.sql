-- P-1517 identity suite. Runs (via tests/run-sql.sh) on a disposable
-- PostgreSQL cluster after ALL migrations: schema shape, identity locks
-- (P17IM), join_person resume-or-create + rate limit, person-bound voting,
-- evidence reservation flow, rename gate, reset_game and host_clock_reset
-- (seed = reset, export guard, reservation invalidation). The TS twin of
-- these rules lives in tests/personName.test.ts.

\set ON_ERROR_STOP on

create or replace function p1517_assert(cond boolean, msg text) returns void
language plpgsql as $$
begin
  if not coalesce(cond, false) then raise exception 'ASSERT FAILED: %', msg; end if;
end $$;

-- Runs stmt; expects sqlstate = state and (when pattern ≠ '') a message
-- containing pattern. Anything else (including success) fails the suite.
-- The success raise lives OUTSIDE the guarded block, so the helper never
-- catches its own failure (P0001) and misreports it as a wrong sqlstate.
create or replace function p1517_fails(state text, pattern text, stmt text) returns void
language plpgsql as $$
begin
  begin
    execute stmt;
  exception
    when others then
      if sqlstate is distinct from state or (pattern <> '' and position(pattern in sqlerrm) = 0) then
        raise exception 'ASSERT FAILED: expected % (%), got % (%) from: %', state, pattern, sqlstate, sqlerrm, stmt;
      end if;
      return;
  end;
  raise exception 'ASSERT FAILED: expected % (%), got success from: %', state, pattern, stmt;
end $$;

-- prepare_evidence's client-input failures RETURN a status instead of
-- raising (so the rate-limit increment commits) — assert the status.
create or replace function p1517_yields(expected text, stmt text) returns void
language plpgsql as $$
declare
  got text;
begin
  execute 'select (' || stmt || ')::text' into got;
  if got is distinct from expected then
    raise exception 'ASSERT FAILED: expected status %, got % from: %',
      expected, coalesce(got, 'null'), stmt;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Schema shape: the identity column and the dead surfaces are really gone.
-- ---------------------------------------------------------------------------
select p1517_assert(
  (select a.attcollation = (select oid from pg_collation
                            where collname = 'C' and collnamespace = 'pg_catalog'::regnamespace)
   from pg_attribute a
   where a.attrelid = 'public.people'::regclass and a.attname = 'name_key'),
  'people.name_key must be collate "C"');

select p1517_assert(not exists (
  select 1 from information_schema.columns
  where table_schema = 'public' and table_name = 'people' and column_name = 'enrollment_status'),
  'people.enrollment_status must be dropped');

select p1517_assert(not exists (
  select 1 from information_schema.columns
  where table_schema = 'public' and table_name = 'game_state' and column_name = 'allow_free_names'),
  'game_state.allow_free_names must be dropped');

select p1517_assert(exists (
  select 1 from information_schema.columns
  where table_schema = 'public' and table_name = 'game_state' and column_name = 'results_exported_at'),
  'game_state.results_exported_at must exist (P-1526)');

select p1517_assert(exists (
  select 1 from information_schema.columns
  where table_schema = 'public' and table_name = 'bonus_votes' and column_name = 'voter_name'
    and not exists (select 1 from information_schema.columns
                    where table_schema = 'public' and table_name = 'bonus_votes'
                      and column_name = 'voter_key')),
  'bonus_votes.voter_key must be renamed to voter_name');

select p1517_assert((select count(*) from pg_index
  where indrelid = 'public.bonus_votes'::regclass and indisunique
    and (select string_agg(a.attname, ',' order by a.attnum)
         from unnest(indkey) u(attnum)
         join pg_attribute a on a.attrelid = indrelid and a.attnum = u.attnum)
      = 'bonus_id,person_id') = 1,
  'bonus_votes must have unique (bonus_id, person_id)');

-- The auto-sweep trigger is gone: categories never mint sweep bonuses.
select p1517_assert(not exists (
  select 1 from pg_trigger
  where tgrelid = 'public.categories'::regclass and tgname = 'sync_category_sweep'),
  'sync_category_sweep must be dropped (sweep bonuses come only from the payload)');

-- P-1518 cutover: mom/kid pairing is gone entirely — the table, the
-- propagation triggers, and the recursive function.
select p1517_assert(not exists (
  select 1 from pg_tables where schemaname = 'public' and tablename = 'player_pairs'),
  'player_pairs must be dropped (P-1518 cutover)');
select p1517_assert(not exists (
  select 1 from pg_proc where proname = 'propagate_player_pairing'),
  'propagate_player_pairing must be dropped (P-1518 cutover)');
select p1517_assert(not exists (
  select 1 from pg_proc where proname = 'enforce_player_pairing'),
  'enforce_player_pairing must be dropped (P-1518 cutover)');
select p1517_assert(not exists (
  select 1 from pg_trigger where tgrelid = 'public.people'::regclass
    and tgname in ('player_pairing_insert', 'player_pairing_update')),
  'pairing propagation triggers must be dropped (P-1518 cutover)');

-- C ordering is bytewise: uppercase sorts before lowercase.
insert into public.people (name, name_key) values ('Zeta', 'zeta'), ('Beta', 'Beta');
select p1517_assert((select name_key from public.people order by name_key limit 1) = 'Beta',
  'name_key must order byte-wise (C collation)');

-- One identity, one row.
select p1517_fails('23505', '', 'insert into public.people (name, name_key) values (''Zeta 2'', ''zeta'')');

-- Display shape: 1–40 characters, checked by the DB without folding.
select p1517_fails('23514', '', 'insert into public.people (name, name_key) values (repeat(''x'', 41), ''x41'')');
select p1517_fails('23514', '', 'insert into public.people (name, name_key) values ('''', ''empty'')');

-- ---------------------------------------------------------------------------
-- Identity lock: name and name_key are immutable through ordinary writes —
-- superuser and service_role included. Only rename_person (marker-gated,
-- pre-game) can touch them, and the marker is THAT person's id.
-- ---------------------------------------------------------------------------
select p1517_fails('P17IM', '', 'update public.people set name = ''Hacked'' where name_key = ''zeta''');
select p1517_fails('P17IM', '', 'update public.people set name_key = ''hacked'' where name_key = ''zeta''');
select p1517_fails('P17IM', '', 'update public.people set id = gen_random_uuid() where name_key = ''zeta''');

-- The old bare 'on' marker no longer authorizes anything.
begin;
set local app.person_rename = 'on';
select p1517_fails('P17IM', '', 'update public.people set name = ''Hacked'' where name_key = ''zeta''');
reset app.person_rename;
commit;

begin;
set local role service_role;
select p1517_fails('P17IM', '', 'update public.people set name_key = ''service-role-hack'' where name_key = ''zeta''');
reset role;
commit;

-- ---------------------------------------------------------------------------
-- rename gate: allowed pre-game, atomic, taken keys rejected, hard-locked
-- once the clock starts.
-- ---------------------------------------------------------------------------
select public.rename_person((select id from public.people where name_key = 'zeta'), 'Zeta Renamed', 'zeta renamed');
select p1517_assert((select name from public.people where name_key = 'zeta renamed') = 'Zeta Renamed',
  'rename_person updates name and name_key together');

select p1517_fails('23505', '', 'select public.rename_person((select id from public.people where name_key = ''zeta renamed''), ''Beta'', ''Beta'')');

-- A name-only rename must never move anyone's team (the old pairing
-- propagation skipped statements that never touched team_id; with pairs
-- dropped in P-1518 there is no propagation at all — this pins that a
-- rename stays a name-only write even against seated people).
insert into public.teams (id, join_code, color) values
  ('11111111-9999-9999-9999-999999999999', 'PAIR', '#0044ff'),
  ('11111111-8888-8888-8888-888888888888', 'PRR2', '#0088ff');
insert into public.people (id, name, name_key, team_id) values
  ('aaaaaaaa-9999-9999-9999-999999999999', 'Pair One', 'pair one', '11111111-9999-9999-9999-999999999999');
insert into public.people (id, name, name_key, team_id) values
  ('bbbbbbbb-9999-9999-9999-999999999999', 'Pair Two', 'pair two', '11111111-8888-8888-8888-888888888888');
select public.rename_person((select id from public.people where name_key = 'pair one'), 'Pair One Renamed', 'pair one renamed');
select p1517_assert((select team_id from public.people where name_key = 'pair two')
    = '11111111-8888-8888-8888-888888888888',
  'a name-only rename leaves everyone''s team alone');
select p1517_assert((select team_id from public.people where name_key = 'pair one renamed')
    = '11111111-9999-9999-9999-999999999999',
  'a rename never unseats the renamed person');
delete from public.people where name_key like 'pair %';
delete from public.teams where join_code in ('PAIR', 'PRR2');

-- Even service_role cannot bypass the post-start lock.
update public.game_state set game_start = now() - interval '1 minute';
select p1517_fails('P17IM', 'locked once the game starts',
  'select public.rename_person((select id from public.people where name_key = ''zeta renamed''), ''Late'', ''late'')');
begin;
set local role service_role;
select p1517_fails('P17IM', 'locked once the game starts',
  'select public.rename_person((select id from public.people where name_key = ''zeta renamed''), ''Late'', ''late'')');
reset role;
commit;

-- The live clock above was only for the rename lock — clear it so the later
-- sections can mutate teams (the P-1519 teams guard refuses during a live
-- game).
update public.game_state set game_start = null, ended_at = null where id = 1;

-- ---------------------------------------------------------------------------
-- join_person: resume-or-create on the identity key; rate limited 30/min.
-- Folded keys converge even across case/accents/sigma shape.
-- ---------------------------------------------------------------------------
select created as j1_created, person_id as j1_person_id, (team_id is null) as j1_teamless
  from public.join_person('Chase K.', 'chase k.') \gset
select p1517_assert(:'j1_created'::boolean, 'first join creates');
select p1517_assert(:'j1_teamless'::boolean, 'a fresh join has no team');
select created as j2_created, person_id as j2_person_id
  from public.join_person('Chase K.', 'chase k.') \gset
select p1517_assert(not :'j2_created'::boolean, 'second join resumes');
select p1517_assert(:'j1_person_id' = :'j2_person_id', 'resume converges on the same person');

-- Sigma folding: the caller derives BOTH keys from the shared module —
-- 'ΣΟΦΟΣ' and 'σοφος' produce ONE key there, so the DB must converge them.
-- The pinned key is the module's ACTUAL output (lowercase FIRST, then the
-- ς/σ fold): an all-plain-σ 'σοφος' built from chr() codes (963, 959, 966,
-- 959, 963) — never the word-final-ς form toLowerCase alone leaves behind.
-- Written via chr() so the fixture bytes cannot drift; the TS twin asserts
-- the module side (tests/personName.test.ts).
select created as gk_created, person_id as gk_person_id
  from public.join_person('ΣΟΦΟΣ', chr(963) || chr(959) || chr(966) || chr(959) || chr(963)) \gset
select p1517_assert(:'gk_created'::boolean, 'sigma join creates');
select created as gk2_created, person_id as gk2_person_id
  from public.join_person('σοφος', chr(963) || chr(959) || chr(966) || chr(959) || chr(963)) \gset
select p1517_assert(not :'gk2_created'::boolean and :'gk_person_id' = :'gk2_person_id',
  'ΣΟΦΟΣ and σοφος converge on one person (final-sigma fold)');

select p1517_fails('P0001', '1–40 characters', $f$select public.join_person(repeat('x', 41), repeat('x', 41))$f$);

delete from public.rate_limit;
do $$
begin
  for i in 1 .. 30 loop
    perform public.join_person('JoinP' || i, 'joinp' || i);
  end loop;
end $$;
select p1517_fails('P17RL', 'Too many joins', $f$select public.join_person('JoinP31', 'joinp31')$f$);
delete from public.rate_limit;

-- service_role only: anon has no direct execute.
begin;
set local role anon;
select p1517_fails('42501', '', $f$select public.join_person('Anon', 'anon')$f$);
reset role;
commit;

-- ---------------------------------------------------------------------------
-- Voting: ballots bind to person ids, one per person per bonus. The tally
-- counts BALLOTS (person rows), never distinct name strings — and eligibility
-- is re-checked at tally time.
-- ---------------------------------------------------------------------------
delete from public.people where name_key like 'joinp%' or name_key in ('zeta', 'zeta renamed', 'Beta', 'beta', 'chase k.')
  or name_key = (chr(963) || chr(959) || chr(966) || chr(959) || chr(963));
-- The trivia/captains lineage (20261229000002) locks teams during a live
-- game; these fixtures set up the voting table behind a started clock, so
-- carry the sanctioned force marker (inert where the guard doesn't exist).
begin;
set local app.force_team_change = 'true';
insert into public.teams (id, join_code, color) values
  ('11111111-1111-1111-1111-111111111111', 'AAAA', '#ff0000'),
  ('22222222-2222-2222-2222-222222222222', 'BBBB', '#00ff00');
commit;
insert into public.categories (name, display_order) values ('fetch', 1);
insert into public.people (id, name, name_key, team_id) values
  ('aaaaaaaa-1111-1111-1111-111111111111', 'Alice TeamA', 'alice teama', '11111111-1111-1111-1111-111111111111'),
  ('bbbbbbbb-2222-2222-2222-222222222222', 'Bob TeamB',   'bob teamb',   '22222222-2222-2222-2222-222222222222'),
  ('cccccccc-3333-3333-3333-333333333333', 'Carol Solo',  'carol solo',  null),
  ('bbbbbbbb-5555-5555-5555-555555555555', 'Chris',       'chris b1',    '22222222-2222-2222-2222-222222222222'),
  ('bbbbbbbb-6666-6666-6666-666666666666', 'Chris',       'chris b2',    '22222222-2222-2222-2222-222222222222');
insert into public.tasks (id, title, category, difficulty, points, votable) values
  ('33333333-1111-1111-1111-111111111111', 'Vote task', 'fetch', 'easy', 10, true),
  ('33333333-2222-2222-2222-222222222222', 'Other task', 'fetch', 'easy', 10, false);
-- Team fixtures are created with the clock STOPPED (the P-1519 teams guard
-- refuses team mutations during a live game); the clock starts again before
-- the submissions, which require an admission window.
update public.game_state set game_start = now() - interval '1 minute' where id = 1;
insert into public.submissions (id, task_id, team_id, person_id, person_name) values
  ('44444444-1111-1111-1111-111111111111', '33333333-1111-1111-1111-111111111111',
   '11111111-1111-1111-1111-111111111111', 'aaaaaaaa-1111-1111-1111-111111111111', 'Alice TeamA'),
  ('44444444-2222-2222-2222-222222222222', '33333333-1111-1111-1111-111111111111',
   '11111111-1111-1111-1111-111111111111', 'aaaaaaaa-1111-1111-1111-111111111111', 'Alice TeamA'),
  ('44444444-3333-3333-3333-333333333333', '33333333-2222-2222-2222-222222222222',
   '11111111-1111-1111-1111-111111111111', 'aaaaaaaa-1111-1111-1111-111111111111', 'Alice TeamA'),
  -- P17VG vote gate: team B needs an approved entry on the vote task too, or
  -- every ballot below is refused as premature.
  ('44444444-4444-4444-4444-444444444444', '33333333-1111-1111-1111-111111111111',
   '22222222-2222-2222-2222-222222222222', 'bbbbbbbb-2222-2222-2222-222222222222', 'Bob TeamB');
insert into public.bonuses (id, name, points, rule_type, config) values
  ('55555555-1111-1111-1111-111111111111', 'Best of the task', 10, 'vote',
   jsonb_build_object('task_id', '33333333-1111-1111-1111-111111111111'));

-- Own team and teamless voters are ineligible.
select p1517_fails('P0001', 'different team from the submission',
  $f$select public.cast_bonus_vote('55555555-1111-1111-1111-111111111111', '44444444-1111-1111-1111-111111111111',
        'aaaaaaaa-1111-1111-1111-111111111111')$f$);
select p1517_fails('P0001', 'different team from the submission',
  $f$select public.cast_bonus_vote('55555555-1111-1111-1111-111111111111', '44444444-1111-1111-1111-111111111111',
        'cccccccc-3333-3333-3333-333333333333')$f$);

-- Wrong task, flagged submission: rejected.
select p1517_fails('P0001', 'approved submission on the voting task',
  $f$select public.cast_bonus_vote('55555555-1111-1111-1111-111111111111', '44444444-3333-3333-3333-333333333333',
        'bbbbbbbb-2222-2222-2222-222222222222')$f$);

-- A vote lands; changing it upserts (one ballot per person per bonus).
select public.cast_bonus_vote('55555555-1111-1111-1111-111111111111', '44444444-1111-1111-1111-111111111111',
  'bbbbbbbb-2222-2222-2222-222222222222');
select p1517_assert((select voter_name from public.bonus_votes
  where bonus_id = '55555555-1111-1111-1111-111111111111'
    and person_id = 'bbbbbbbb-2222-2222-2222-222222222222') = 'Bob TeamB',
  'voter_name is a display snapshot of people.name');
select public.cast_bonus_vote('55555555-1111-1111-1111-111111111111', '44444444-2222-2222-2222-222222222222',
  'bbbbbbbb-2222-2222-2222-222222222222');
select p1517_assert((select count(*) from public.bonus_votes
  where bonus_id = '55555555-1111-1111-1111-111111111111'
    and person_id = 'bbbbbbbb-2222-2222-2222-222222222222') = 1,
  're-voting upserts, never adds a ballot');
select p1517_assert((select submission_id from public.bonus_votes
  where bonus_id = '55555555-1111-1111-1111-111111111111'
    and person_id = 'bbbbbbbb-2222-2222-2222-222222222222') = '44444444-2222-2222-2222-222222222222',
  'the ballot points at the new submission');

-- The constraint itself (not the function) is the last line of defense.
select p1517_fails('23505', '', $f$do $$ begin
  insert into public.bonus_votes (bonus_id, submission_id, person_id, voter_name)
  values ('55555555-1111-1111-1111-111111111111', '44444444-1111-1111-1111-111111111111',
          'bbbbbbbb-2222-2222-2222-222222222222', 'Bob TeamB');
end $$ $f$);

-- Artifact lock: ballots never re-bind, any role.
select p1517_fails('P17IM', '',
  $f$update public.bonus_votes set person_id = 'aaaaaaaa-1111-1111-1111-111111111111'$f$);
begin;
set local role service_role;
select p1517_fails('P17IM', '',
  $f$update public.submissions set person_id = 'bbbbbbbb-2222-2222-2222-222222222222' where id = '44444444-1111-1111-1111-111111111111'$f$);
reset role;
commit;

-- close_vote tallies by person_id and awards the plurality submission.
-- Bob moves his ballot back first; Bea joins in; two ballots, one winner.
select public.cast_bonus_vote('55555555-1111-1111-1111-111111111111', '44444444-1111-1111-1111-111111111111',
  'bbbbbbbb-2222-2222-2222-222222222222');
insert into public.people (id, name, name_key, team_id) values
  ('bbbbbbbb-4444-4444-4444-444444444444', 'Bea TeamB', 'bea teamb', '22222222-2222-2222-2222-222222222222');
select public.cast_bonus_vote('55555555-1111-1111-1111-111111111111', '44444444-1111-1111-1111-111111111111',
  'bbbbbbbb-4444-4444-4444-444444444444');
with r as (select close_vote('55555555-1111-1111-1111-111111111111', 1) as v)
select (v->>'awarded') as closed_awarded, (v->>'submissionId') as closed_submission_id, (v->>'votes') as closed_votes
  from r \gset
select p1517_assert(:'closed_awarded'::boolean, 'close_vote awards the winner');
select p1517_assert(:'closed_submission_id' = '44444444-1111-1111-1111-111111111111', 'winner is the tallied submission');
select p1517_assert(:'closed_votes'::int = 2, 'tally counts ballots, not strings');

-- Divergent snapshots: two DIFFERENT people share one display name ('Chris')
-- and split their ballots across two submissions, with Pat voting with the
-- majority. A tally keyed on voter_name (dedupe or group-by-name) cannot
-- produce winner 44444444-1111 with exactly 2 votes.
insert into public.bonuses (id, name, points, rule_type, config) values
  ('55555555-2222-2222-2222-222222222222', 'Same-name tally', 10, 'vote',
   jsonb_build_object('task_id', '33333333-1111-1111-1111-111111111111'));
select public.cast_bonus_vote('55555555-2222-2222-2222-222222222222', '44444444-1111-1111-1111-111111111111',
  'bbbbbbbb-5555-5555-5555-555555555555');
select public.cast_bonus_vote('55555555-2222-2222-2222-222222222222', '44444444-2222-2222-2222-222222222222',
  'bbbbbbbb-6666-6666-6666-666666666666');
select public.cast_bonus_vote('55555555-2222-2222-2222-222222222222', '44444444-1111-1111-1111-111111111111',
  'bbbbbbbb-4444-4444-4444-444444444444');
with r as (select close_vote('55555555-2222-2222-2222-222222222222', 1) as v)
select (v->>'submissionId') as snap_submission_id, (v->>'votes') as snap_votes from r \gset
select p1517_assert(:'snap_submission_id' = '44444444-1111-1111-1111-111111111111'
    and :'snap_votes'::int = 2,
  'tally counts person ballots even when two people share a name (name-join mutant fails)');

-- Eligibility at tally time, voter side: a ballot from someone who has since
-- MOVED to the submission's team must not count (removing the re-check
-- yields 3 and fails the assertion).
insert into public.bonuses (id, name, points, rule_type, config) values
  ('55555555-3333-3333-3333-333333333333', 'Moved-voter tally', 10, 'vote',
   jsonb_build_object('task_id', '33333333-1111-1111-1111-111111111111'));
select public.cast_bonus_vote('55555555-3333-3333-3333-333333333333', '44444444-1111-1111-1111-111111111111',
  'bbbbbbbb-2222-2222-2222-222222222222');
select public.cast_bonus_vote('55555555-3333-3333-3333-333333333333', '44444444-1111-1111-1111-111111111111',
  'bbbbbbbb-4444-4444-4444-444444444444');
select public.cast_bonus_vote('55555555-3333-3333-3333-333333333333', '44444444-1111-1111-1111-111111111111',
  'bbbbbbbb-5555-5555-5555-555555555555');
update public.people set team_id = '11111111-1111-1111-1111-111111111111'
  where id = 'bbbbbbbb-5555-5555-5555-555555555555';
with r as (select close_vote('55555555-3333-3333-3333-333333333333', 1) as v)
select (v->>'votes') as elig_votes from r \gset
select p1517_assert(:'elig_votes'::int = 2,
  'close_vote re-checks voter team at tally time (eligibility mutant fails)');

-- Eligibility at tally time, submission side: flagging the submission after
-- the votes land makes the round award nothing (removing the re-check
-- awards and fails the assertion).
insert into public.bonuses (id, name, points, rule_type, config) values
  ('55555555-4444-4444-4444-444444444444', 'Flagged tally', 10, 'vote',
   jsonb_build_object('task_id', '33333333-1111-1111-1111-111111111111'));
select public.cast_bonus_vote('55555555-4444-4444-4444-444444444444', '44444444-1111-1111-1111-111111111111',
  'bbbbbbbb-2222-2222-2222-222222222222');
update public.submissions set status = 'flagged' where id = '44444444-1111-1111-1111-111111111111';
with r as (select close_vote('55555555-4444-4444-4444-444444444444', 1) as v)
select (v->>'awarded') as flag_awarded from r \gset
select p1517_assert(not :'flag_awarded'::boolean,
  'close_vote re-checks submission status at tally time (eligibility mutant fails)');

-- ---------------------------------------------------------------------------
-- Anon surface: read-all, prepare_evidence, and nothing else.
-- ---------------------------------------------------------------------------
begin;
set local role anon;
select p1517_fails('42501', '', $f$insert into public.submissions (task_id, team_id, person_id, person_name)
  values ('33333333-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111',
          'aaaaaaaa-1111-1111-1111-111111111111', 'Nope')$f$);
select p1517_fails('42501', '', $f$update public.submissions set status = 'approved' where id = '44444444-1111-1111-1111-111111111111'$f$);
select p1517_fails('42501', '', $f$insert into public.media (submission_id, type, storage_path)
  values ('44444444-1111-1111-1111-111111111111', 'image', 'evidence/nope/photo.jpg')$f$);
select p1517_fails('42501', '', $f$insert into public.bonus_votes (bonus_id, submission_id, person_id, voter_name)
  values ('55555555-1111-1111-1111-111111111111', '44444444-1111-1111-1111-111111111111',
          'aaaaaaaa-1111-1111-1111-111111111111', 'Nope')$f$);
select p1517_fails('42501', '', $f$insert into public.people (name, name_key) values ('Nope', 'nope')$f$);
select p1517_fails('42501', '', 'truncate public.submissions');
select p1517_fails('42501', '', $f$select public.reset_game('{}'::jsonb)$f$);
select p1517_fails('42501', '', $f$select public.host_clock_reset(false, false)$f$);
select p1517_assert((select count(*)) > 0, 'anon reads work') from public.submissions;
reset role;
commit;

-- ---------------------------------------------------------------------------
-- Evidence: reserve by person id; the storage webhook consumes the slot and
-- writes the submission with the authoritative team/id/name. Client-input
-- failures RETURN a status (the rate-limit increment commits for them).
-- ---------------------------------------------------------------------------
select p1517_yields('no_team',
  $f$select public.prepare_evidence(gen_random_uuid(), '33333333-1111-1111-1111-111111111111',
        'cccccccc-3333-3333-3333-333333333333', null, null)$f$);
select p1517_yields('no_team',
  $f$select public.prepare_evidence(gen_random_uuid(), '33333333-1111-1111-1111-111111111111',
        gen_random_uuid(), null, null)$f$);

-- Alice reserves an upload slot for the vote task.
select p1517_yields('ok',
  $f$select public.prepare_evidence('66666666-1111-1111-1111-111111111111', '33333333-1111-1111-1111-111111111111',
        'aaaaaaaa-1111-1111-1111-111111111111', 32.1, -96.2)$f$);
select p1517_yields('ok',
  $f$select public.prepare_evidence('66666666-1111-1111-1111-111111111111', '33333333-1111-1111-1111-111111111111',
        'aaaaaaaa-1111-1111-1111-111111111111', 32.1, -96.2)$f$);
select p1517_assert((select count(*) from public.evidence_intents
  where id = '66666666-1111-1111-1111-111111111111') = 1, 'idempotent retry keeps one intent');

-- A different person (or different task) may not reuse the slot.
select p1517_yields('slot_used',
  $f$select public.prepare_evidence('66666666-1111-1111-1111-111111111111', '33333333-1111-1111-1111-111111111111',
        'bbbbbbbb-2222-2222-2222-222222222222', null, null)$f$);
select p1517_yields('slot_used',
  $f$select public.prepare_evidence('66666666-1111-1111-1111-111111111111', '33333333-2222-2222-2222-222222222222',
        'aaaaaaaa-1111-1111-1111-111111111111', null, null)$f$);

-- A slot whose id is already a submission reports that distinctly.
select p1517_yields('already_submitted',
  $f$select public.prepare_evidence('44444444-1111-1111-1111-111111111111', '33333333-1111-1111-1111-111111111111',
        'aaaaaaaa-1111-1111-1111-111111111111', null, null)$f$);

-- An unknown task id RETURNS a status instead of raising an FK error — a
-- raised error would roll the rate-limit increment back, making probe spam
-- free. The budget-burn proof: 60 invalid probes exhaust the bucket exactly
-- like valid traffic.
delete from public.rate_limit;
do $$
begin
  for i in 1 .. 60 loop
    perform public.prepare_evidence(gen_random_uuid(), gen_random_uuid(),
      'aaaaaaaa-1111-1111-1111-111111111111', null, null);
  end loop;
end $$;
select p1517_yields('rate_limited',
  $f$select public.prepare_evidence(gen_random_uuid(), '33333333-1111-1111-1111-111111111111',
        'aaaaaaaa-1111-1111-1111-111111111111', null, null)$f$);
delete from public.rate_limit;

-- Invalid input still burns the caller's rate-limit budget: 60 valid-or-not
-- calls exhaust the bucket (the increment commits — no raise to roll it back).
delete from public.rate_limit;
do $$
begin
  for i in 1 .. 60 loop
    perform public.prepare_evidence(gen_random_uuid(), '33333333-1111-1111-1111-111111111111',
      'cccccccc-3333-3333-3333-333333333333', null, null);
  end loop;
end $$;
select p1517_yields('rate_limited',
  $f$select public.prepare_evidence(gen_random_uuid(), '33333333-1111-1111-1111-111111111111',
        'aaaaaaaa-1111-1111-1111-111111111111', null, null)$f$);
delete from public.rate_limit;

-- The webhook writes the submission from people's authoritative columns.
-- Alice moves teams between prepare and upload — the submission follows
-- (attribution = team at LINK time, not prepare time).
update public.people set team_id = '22222222-2222-2222-2222-222222222222'
  where id = 'aaaaaaaa-1111-1111-1111-111111111111';
insert into storage.objects (bucket_id, name) values ('images', 'evidence/66666666-1111-1111-1111-111111111111/photo.jpg');
select p1517_assert((select team_id from public.submissions where id = '66666666-1111-1111-1111-111111111111')
    = '22222222-2222-2222-2222-222222222222', 'link uses the authoritative team, not the reservation');
select p1517_assert((select person_name from public.submissions where id = '66666666-1111-1111-1111-111111111111')
    = 'Alice TeamA', 'link snapshots people.name');
select p1517_assert((select person_id from public.submissions where id = '66666666-1111-1111-1111-111111111111')
    = 'aaaaaaaa-1111-1111-1111-111111111111', 'link binds the person id');
select p1517_assert((select count(*) from public.media where submission_id = '66666666-1111-1111-1111-111111111111') = 1,
  'link writes the media row');
select p1517_assert((select count(*) from public.evidence_intents
  where id = '66666666-1111-1111-1111-111111111111') = 0, 'the reservation is consumed');

update public.people set team_id = '11111111-1111-1111-1111-111111111111'
  where id = 'aaaaaaaa-1111-1111-1111-111111111111';

-- Unreserved and expired uploads are refused distinctly.
select p1517_fails('P0001', 'Upload has no reservation — retry',
  $f$do $$ declare o storage.objects; begin
    insert into storage.objects (bucket_id, name) values ('images', 'evidence/77777777-1111-1111-1111-111111111111/photo.jpg')
    returning * into o;
  end $$ $f$);

select public.prepare_evidence('88888888-1111-1111-1111-111111111111', '33333333-1111-1111-1111-111111111111',
  'aaaaaaaa-1111-1111-1111-111111111111', null, null);
update public.evidence_intents set created_at = now() - interval '61 minutes'
  where id = '88888888-1111-1111-1111-111111111111';
select p1517_fails('P0001', 'Upload expired — retry',
  $f$do $$ declare o storage.objects; begin
    insert into storage.objects (bucket_id, name) values ('media', 'evidence/88888888-1111-1111-1111-111111111111/video')
    returning * into o;
  end $$ $f$);
delete from public.evidence_intents where id = '88888888-1111-1111-1111-111111111111';

-- prepare sweeps expired reservations at the write boundary.
select public.prepare_evidence('88888888-2222-2222-2222-222222222222', '33333333-1111-1111-1111-111111111111',
  'aaaaaaaa-1111-1111-1111-111111111111', null, null);
update public.evidence_intents set created_at = now() - interval '61 minutes'
  where id = '88888888-2222-2222-2222-222222222222';
select public.prepare_evidence('88888888-3333-3333-3333-333333333333', '33333333-1111-1111-1111-111111111111',
  'aaaaaaaa-1111-1111-1111-111111111111', null, null);
select p1517_assert((select count(*) from public.evidence_intents
  where id = '88888888-2222-2222-2222-222222222222') = 0, 'expired intents are swept on the next prepare');

-- ---------------------------------------------------------------------------
-- reset_game (seed = reset) + the P-1526 export guard, and host_clock_reset.
-- Every reset path invalidates pending evidence and preserves bug_reports.
-- ---------------------------------------------------------------------------
delete from public.rate_limit;
delete from public.evidence_intents;

select public.reset_game(test_game_setup('{
  "teams": [{"join_code": "TEST", "color": "#123456", "name": "Testers"}],
  "categories": ["fetch", "test"],
  "tasks": [{"title": "T1", "category": "test", "difficulty": "easy", "points": 10},
            {"title": "T2", "category": "test", "difficulty": "hard", "points": 50}],
  "bonuses": [{"name": "Best of T1", "points": 5, "ruleType": "vote",
               "config": {"taskTitle": "T1", "tiebreak": "latest"}}]
}'), false) as seeded \gset
select p1517_assert((:'seeded'::jsonb->>'teams')::int = 1 and (:'seeded'::jsonb->>'tasks')::int = 3,
  'reset_game reports counts');
select p1517_assert((select config->>'task_id' from public.bonuses where name = 'Best of T1')
    = (select id::text from public.tasks where title = 'T1'),
  'taskTitle resolves to task_id inside SQL');
select p1517_assert(exists (select 1 from public.categories where name = 'test')
    and not exists (select 1 from public.categories where name = 'sightings'),
  'categories rebuild from the payload');
select p1517_assert((select count(*) from public.bonuses where rule_type = 'sweep_category') = 0,
  'no sweep bonus is auto-generated — the payload decides');

-- Rename-then-sweep (round 3): an explicit payload sweep bonus, then a
-- category rename. Tasks follow via the FK's ON UPDATE CASCADE and the sweep
-- bonus's config follows via the rename-sync trigger — the live sweep
-- computation matches config.category against task.category, so this pairing
-- is what keeps the sweep awarding points after a rename.
insert into public.bonuses (id, name, points, rule_type, config) values
  ('55555555-6666-6666-6666-666666666666', 'Test Sweep', 0, 'sweep_category',
   jsonb_build_object('category', 'test'));
update public.categories set name = 'renamed' where name = 'test';
select p1517_assert(
    (select config->>'category' from public.bonuses where id = '55555555-6666-6666-6666-666666666666') = 'renamed',
  'a category rename carries sweep bonus configs along');
select p1517_assert((select count(*) from public.tasks where category = 'renamed') = 2,
  'tasks follow the category rename (FK cascade)');
select p1517_assert((select count(*) from public.bonuses where rule_type = 'sweep_category') = 1,
  'a rename never mints another sweep bonus');

insert into public.people (name, name_key) values ('Wipe me', 'wipe me');

-- A pending evidence reservation and a bug report that must survive the
-- reset. The bug report carries task/team refs (screen must be task_detail
-- for task_id to be set).
insert into public.evidence_intents (id, task_id, person_id) values
  ('66666666-9999-9999-9999-999999999999',
   (select id from public.tasks where title = 'T1'),
   (select id from public.people where name_key = 'wipe me'));
insert into public.bug_reports (id, description, screen, request_hash, task_id, team_id) values
  (gen_random_uuid(), 'Rehearsal triage survives reseeds', 'task_detail',
   digest('bug-report', 'sha256'),
   (select id from public.tasks where title = 'T1'),
   (select id from public.teams where join_code = 'TEST'));

-- Unknown category: the whole payload rolls back, nothing is touched.
select p1517_fails('23503', 'unknown category', $f$select public.reset_game(test_game_setup('{
  "teams": [{"join_code": "TEST", "color": "#123456", "name": "Testers"}],
  "categories": ["fetch"],
  "tasks": [{"title": "T9", "category": "nope", "difficulty": "easy", "points": 10}]
}'))$f$);
select p1517_assert((select count(*) from public.tasks where title in ('T1', 'T2')) = 2,
  'failed reset rolls back cleanly');
select p1517_assert(exists (select 1 from public.people where name_key = 'wipe me'),
  'failed reset does not wipe');

-- Unknown vote taskTitle: rejected loudly.
select p1517_fails('23503', 'unknown taskTitle', $f$select public.reset_game(test_game_setup('{
  "teams": [{"join_code": "TEST", "color": "#123456", "name": "Testers"}],
  "categories": ["fetch"],
  "tasks": [],
  "bonuses": [{"name": "B", "points": 5, "ruleType": "vote", "config": {"taskTitle": "Missing"}}]
}'))$f$);

-- P-1526 export guard: ended + unexported refuses to reset.
update public.game_state set game_start = now() - interval '2 hours', ended_at = now() - interval '1 hour';
select p1517_fails('P17IX', 'export first, or call reset with force',
  $f$select public.reset_game('{}'::jsonb)$f$);
-- NULL force is NOT a bypass.
select p1517_fails('P17IX', 'export first, or call reset with force',
  $f$select public.reset_game('{}'::jsonb, null)$f$);

-- Acknowledged export: reset succeeds...
select public.acknowledge_game_results_export(public.export_game_results()->>'fingerprint');
select public.reset_game(test_game_setup('{
  "teams": [{"join_code": "TEST", "color": "#123456", "name": "Testers"}],
  "categories": ["fetch"],
  "tasks": [{"title": "T1", "category": "fetch", "difficulty": "easy", "points": 10}]
}'), false);
select p1517_assert((select results_exported_at from public.game_state where id = 1) is null,
  'reset clears results_exported_at');
select p1517_assert((select game_start is null and ended_at is null from public.game_state where id = 1),
  'reset clears the clock');
select p1517_assert((select (soft_limit_minutes, hard_limit_minutes) from public.game_state where id = 1) = (60, 90),
  'reset restores the default limits');
select p1517_assert(not exists (select 1 from public.people), 'reset wipes people (never seeded)');
select p1517_assert(not exists (select 1 from public.evidence_intents), 'reset invalidates pending evidence');
select p1517_assert(not exists (select 1 from public.narrator_posts), 'reset clears narrator posts');
select p1517_assert(exists (select 1 from public.bug_reports
    where description = 'Rehearsal triage survives reseeds'
      and task_id is null and team_id is null),
  'reset preserves bug_reports (FK columns land on SET NULL)');

-- Not ended: reset succeeds even unexported.
select public.reset_game(test_game_setup(), false);

-- force bypasses the guard, deliberately.
update public.game_state set game_start = now() - interval '2 hours', ended_at = now() - interval '1 hour';
select public.reset_game(test_game_setup(), true);
select p1517_assert((select ended_at is null from public.game_state where id = 1), 'forced reset succeeds');

-- ---------------------------------------------------------------------------
-- host_clock_reset (the host-op clock-reset path): the same P17IX guard, the
-- same reservation invalidation, bug_reports preserved, and it never touches
-- setup data.
-- ---------------------------------------------------------------------------
-- The last reset used an empty payload — seed a task for the reservation FK.
insert into public.categories (name, display_order) values ('fetch2', 1)
  on conflict (name) do nothing;
insert into public.tasks (title, category, difficulty, points)
  values ('Clock task', 'fetch2', 'easy', 10);
insert into public.narrator_posts (tick, body) values (15, 'tick 15');
insert into public.bug_reports (id, description, screen, request_hash) values
  (gen_random_uuid(), 'Triage survives clock resets', 'tasks', digest('bug-report', 'sha256'));
insert into public.people (name, name_key) values ('Still Here', 'still here');
insert into public.evidence_intents (id, task_id, person_id) values
  ('66666666-8888-8888-8888-888888888888',
   (select id from public.tasks where title = 'Clock task'),
   (select id from public.people where name_key = 'still here'));

-- Running clock (not ended): reset proceeds and invalidates reservations.
update public.game_state set game_start = now() - interval '30 minutes';
select public.host_clock_reset(false, false);
select p1517_assert((select game_start is null and ended_at is null from public.game_state where id = 1),
  'clock-reset clears the clock');
select p1517_assert(not exists (select 1 from public.evidence_intents
    where id = '66666666-8888-8888-8888-888888888888'),
  'clock-reset invalidates pending evidence');
select p1517_assert(exists (select 1 from public.people where name_key = 'still here'),
  'clock-reset keeps the roster (setup data is never touched)');

-- Ended + unexported: refused, and the refusal touches nothing.
insert into public.evidence_intents (id, task_id, person_id) values
  ('66666666-7777-7777-7777-777777777777',
   (select id from public.tasks where title = 'Clock task'),
   (select id from public.people where name_key = 'still here'));
update public.game_state set game_start = now() - interval '2 hours', ended_at = now() - interval '1 hour';
select p1517_fails('P17IX', 'export first, or reset with force',
  $f$select public.host_clock_reset(false, false)$f$);
select p1517_fails('P17IX', 'export first, or reset with force',
  $f$select public.host_clock_reset(false, null)$f$);
select p1517_fails('P17IX', 'export first, or reset with force',
  $f$select public.host_clock_reset(true, false)$f$);
select p1517_assert(exists (select 1 from public.evidence_intents
    where id = '66666666-7777-7777-7777-777777777777'),
  'a refused clock-reset invalidates nothing');
select p1517_assert((select game_start is not null from public.game_state where id = 1),
  'a refused clock-reset leaves the clock alone');

-- NULL/TRUE force: NULL refuses, TRUE proceeds.
select public.host_clock_reset(true, true);
select p1517_assert((select ended_at is null from public.game_state where id = 1), 'forced clock-reset succeeds');
select p1517_assert(not exists (select 1 from public.narrator_posts), 'wiping clock-reset clears narrator posts');
select p1517_assert(not exists (select 1 from public.evidence_intents),
  'wiping clock-reset invalidates pending evidence');
select p1517_assert(exists (select 1 from public.bug_reports
    where description = 'Triage survives clock resets'),
  'clock-reset preserves bug_reports');

-- No game to reset (clock already cleared) is refused.
select p1517_fails('P0001', 'No game to reset', $f$select public.host_clock_reset(false, false)$f$);

select 'identity.sql: ALL ASSERTIONS PASSED' as result;
