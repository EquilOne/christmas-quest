-- Focused compatibility suite for the P-1517 additive player-pool metadata
-- (supabase/migrations/20261227000001_player_pool_additive.sql).
--
-- The migration only adds two inert columns to public.people:
--   enrollment_status text not null default 'legacy'
--     check (enrollment_status in ('legacy', 'active'))
--   small_team boolean not null default false
--
-- What this suite proves, on a disposable database:
--   1. pre-existing roster rows of ANY size keep their rows, names, team
--      assignments and receive the backwards-compatible defaults. No fixed
--      roster count is assumed and NO name-prefix filter is used to classify
--      rows: the suite takes an inventory snapshot (counts + rows for people,
--      player_pairs and their team assignments) immediately BEFORE the
--      additive migration, and compares it AFTER, so a migration that loses
--      or alters an original row fails the suite. Every suite-created row is
--      tracked by ID (temp table _p1517_probe_ids), and a fixture that
--      already contains a suite probe name (e.g. 'P1517 Existing Guest' as a
--      real roster row is fine, but a literal 'P1517 Probe' pre-existing row)
--      fails fast instead of colliding silently;
--   2. anon's effective DML surface is unchanged, per declared grant layout
--      (see the matrix below): attempts are behavioral (attempt the write,
--      then prove it had no effect) and are additionally pinned to the
--      layout-specific failure mode (grant-check denial vs RLS default-deny
--      vs zero-row match), so mutating the write policies (e.g. adding a
--      conditional policy that would let anon insert an active player or
--      update/delete an assigned player) fails the suite;
--   3. TRUNCATE is a separate, documented surface: RLS never restricts it,
--      so a GRANT ALL does smuggle it past every RLS-based denial. See the
--      matrix. (PostgreSQL 15 manual, 5.8 Row Security Policies:
--      "Operations that apply to the whole table, such as TRUNCATE and
--      REFERENCES, are not subject to row security." -- RLS is DML-only.)
--   4. the CHECK rejects every enrollment_status outside the allowed domain
--      ('legacy', 'active') on both the INSERT and UPDATE paths, and the
--      allowed values are stored verbatim; NOT NULL rejects an explicit NULL
--      for each new column (and for the preserved name);
--   5. every raised constraint violation is pinned to its source: schema,
--      table and (where PostgreSQL reports it) column are checked via GET
--      STACKED DIAGNOSTICS, so a mutant trigger raising a lookalike error
--      from another table fails the suite;
--   6. the exact-name unique key and the seed's ON CONFLICT (name) DO
--      NOTHING conflict target still work, and name uniqueness is
--      case-SENSITIVE (a case-variant twin coexists; no normalization);
--   7. the legacy claim path still propagates to BOTH members of the pair
--      and preserves the new defaults on every touched row;
--   8. the hazard block at the bottom documents today's trigger behavior.
--
-- Grant layouts. The suite must be told (via -v p1517_grant_layout=...) which
-- one it is asserting; they are NOT equivalent, and the per-layout
-- expectations below are asserted, not assumed:
--
--   explicit: only the migrations' own grants (20261225000001) exist. Anon
--     has SELECT on people; every DML statement errors 42501 "permission
--     denied" at the grant check (Postgres checks table grants BEFORE RLS);
--     TRUNCATE is also denied (no TRUNCATE grant).
--     Guard: anon on people = SELECT only.
--   default-acl: the local dev stack's legacy default ACL granted anon ALL on
--     every table as it was created (reproduce on a disposable cluster with
--     `alter default privileges in schema public grant all on tables to anon`
--     as the migrating role, BEFORE the migrations). After the full run anon
--     retains SELECT, INSERT, DELETE and TRUNCATE on people: 20261220000001
--     revoked UPDATE (so UPDATE errors 42501 "permission denied"), and
--     20261225000001's GRANT SELECT is a no-op. INSERT fails on the missing
--     anon insert policy ("new row violates row-level security policy"),
--     DELETE matches zero rows (no delete policy, default deny) and changes
--     nothing; TRUNCATE succeeds because RLS does not apply to it.
--     Guard: anon on people = SELECT, INSERT, DELETE, TRUNCATE.
--   posthoc: `grant all on all tables in schema public to anon` applied AFTER
--     every migration. INSERT fails on the missing anon insert policy (RLS
--     violation); UPDATE and DELETE run but match ZERO rows (default deny,
--     no anon policy) and change nothing; TRUNCATE succeeds.
--     Guard: anon on people = SELECT, INSERT, UPDATE, DELETE, TRUNCATE.
--
--   The two GRANT-ALL layouts differ observably: with the default ACL the
--   migration-era REVOKE leaves anon UPDATE denied (42501), while a post-hoc
--   GRANT ALL re-grants UPDATE and yields UPDATE 0. The suite asserts each
--   layout's own behavior and cross-checks it against the grant guard, so
--   running with the wrong -v p1517_grant_layout fails fast.
--
-- HAZARD + CUTOVER PREREQUISITE (comment only: this slice changes no
-- trigger, RLS, exposure, metadata, or production runtime): the
-- player_pairing_update transition-table trigger propagates on EVERY people
-- UPDATE, including metadata-only ones AND self-assignments: even
-- `update people set team_id = team_id` re-propagates the updated row's team
-- onto its whole player_pairs component. On consistent rows propagation is a
-- no-op, but when a pair's members historically sit on different teams
-- (possible only on inconsistent historical data), a metadata-only UPDATE
-- CONVERGES the partner onto the updated row's team: metadata-only edits are
-- therefore currently UNSUPPORTED on inconsistent fixtures. Cutover work
-- that enables a small_team or enrollment_status writer MUST FIRST verify
-- precisely this:
--   1. on consistent fixtures, metadata-only writes are no-ops (propagation
--      only touches rows whose team actually differs), and
--   2. on inconsistent fixtures, either the trigger is scoped to skip
--      updates that leave team_id unchanged (making metadata-only writes
--      assignment-preserving), or metadata-only edits are declared
--      unsupported and every supported write is a real reassignment whose
--      propagation is intended.
-- Then update the hazard block to assert preservation instead of convergence.
--
-- Fixture prerequisites (disposable PostgreSQL 15+ with contrib pgcrypto;
-- never a hosted or shared database):
--   * cluster started with wal_level=logical (migrations create a
--     publication) and lc_messages=C or English (the assertion error
--     classes match the default message text);
--   * roles: create role anon; create role authenticated;
--     create role service_role bypassrls;
--   * the invoking user is a cluster superuser (the suite switches roles
--     with SET LOCAL ROLE);
--   * the public schema built from supabase/migrations/*.sql in name
--     order, after stubbing the platform objects the migrations expect
--     (storage schema tables and the supabase_realtime publication);
--   * at least two teams exist (the seeded history provides four).
--
-- Reproducible local invocation (psql required: the suite uses \if, \set and
-- \gset; it is deliberately NOT wired into pnpm test). The suite runs in two
-- phases against the SAME database:
--   * pre phase: right before the additive migration (inventory snapshot);
--   * main phase: after every migration (all assertions).
-- Every psql step is chained with `|| exit 1` (or run under set -e):
-- ON_ERROR_STOP alone only makes each individual psql exit nonzero, and a
-- bare `for` loop would keep applying the remaining migrations after a
-- failure.
--
--   createdb p1517_fixture
--   psql -X -v ON_ERROR_STOP=1 -d p1517_fixture \
--     -c 'create role anon' \
--     -c 'create role authenticated' \
--     -c 'create role service_role bypassrls' \
--     -c 'create schema storage' \
--     -c 'create table storage.buckets (id text primary key, name text not null, public boolean, file_size_limit bigint)' \
--     -c 'create table storage.objects (id uuid primary key default gen_random_uuid(), name text, bucket_id text references storage.buckets (id))' \
--     -c 'alter table storage.objects enable row level security' \
--     -c 'create publication supabase_realtime'
--
--   layout=explicit   # or: default-acl | posthoc
--
--   # default-acl ONLY, before any table exists, as the role that will apply
--   # the migrations (reproduces the local dev stack's legacy default ACL):
--   [ "$layout" = default-acl ] && \
--     psql -X -v ON_ERROR_STOP=1 -d p1517_fixture \
--       -c 'alter default privileges in schema public grant all on tables to anon' \
--       || exit 1
--
--   for sql in supabase/migrations/*.sql; do
--     case "$sql" in
--       *20261227000001_player_pool_additive.sql*)
--         psql -X -v ON_ERROR_STOP=1 -d p1517_fixture \
--           -v p1517_phase=pre -v p1517_grant_layout="$layout" \
--           -f tests/p1517-player-pool-additive.sql || exit 1 ;;
--     esac
--     psql -X -v ON_ERROR_STOP=1 -d p1517_fixture -1 -f "$sql" || exit 1
--   done
--
--   # posthoc ONLY, after every migration:
--   [ "$layout" = posthoc ] && \
--     psql -X -v ON_ERROR_STOP=1 -d p1517_fixture \
--       -c 'grant all on all tables in schema public to anon' || exit 1
--
--   psql -X -v ON_ERROR_STOP=1 -d p1517_fixture \
--     -v p1517_phase=main -v p1517_grant_layout="$layout" \
--     -f tests/p1517-player-pool-additive.sql || exit 1
--
-- Suite-owned rows: rows are identified by ID (the pre-migration snapshot's
-- IDs for original roster rows, _p1517_probe_ids for suite-created rows), so
-- a pre-existing 'P1517 Existing Guest' is verified like any other roster
-- row rather than silently classified by its name. A fixture that already
-- contains a row with one of the suite's probe names fails the collision
-- guard below. The main phase runs in one transaction and rolls back, so it
-- leaves the fixture unchanged.

\set ON_ERROR_STOP on

\if :{?p1517_phase}
\if :{?p1517_grant_layout}
select :'p1517_phase' = 'pre' as p1517_is_pre \gset
\if :p1517_is_pre
-- ---------------------------------------------------------------------------
-- PRE PHASE: inventory snapshot, taken between 20261226000001 and the
-- additive migration. Runs as the invoking superuser (service_role cannot
-- create the suite schema). Committed (own transaction) so the main phase,
-- in a later session, can compare against it.
-- ---------------------------------------------------------------------------
begin;

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'people'
      and column_name = 'enrollment_status'
  ) then
    raise exception 'pre phase must run before 20261227000001_player_pool_additive.sql';
  end if;

  create schema if not exists p1517_suite;
end $$;

create table if not exists p1517_suite.pre_snapshot (
  taken_at timestamptz not null default now(),
  people_count bigint not null,
  pairs_count bigint not null,
  people_rows jsonb not null,
  pair_rows jsonb not null
);

delete from p1517_suite.pre_snapshot;

insert into p1517_suite.pre_snapshot
  (people_count, pairs_count, people_rows, pair_rows)
select
  (select count(*) from public.people),
  (select count(*) from public.player_pairs),
  (select coalesce(jsonb_agg(jsonb_build_object(
           'id', id, 'name', name, 'team_id', team_id) order by id),
           '[]'::jsonb)
     from public.people),
  (select coalesce(jsonb_agg(jsonb_build_object(
           'id', id, 'person_a', person_a, 'person_b', person_b) order by id),
           '[]'::jsonb)
     from public.player_pairs);

do $$ begin
  if (select people_count from p1517_suite.pre_snapshot) < 1 then
    raise exception 'fixture has an empty roster: seed history must be present';
  end if;
end $$;
grant usage on schema p1517_suite to service_role;
grant select on p1517_suite.pre_snapshot to service_role;
commit;
\echo 'P-1517 pre-migration inventory snapshot recorded.'
\else
-- ---------------------------------------------------------------------------
-- MAIN PHASE
-- ---------------------------------------------------------------------------
begin;

set local p1517.grant_layout = :'p1517_grant_layout';

set local role service_role;

-- Inventory comparison against the pre-migration snapshot. Runs BEFORE any
-- probe row exists, so the counts must still match the snapshot exactly.
do $$
declare
  snap_people_count bigint;
  snap_pairs_count bigint;
  missing_count int;
  altered_count int;
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'people'
      and column_name = 'enrollment_status'
  ) then
    raise exception 'main phase requires 20261227000001_player_pool_additive.sql to be applied';
  end if;
  if to_regclass('p1517_suite.pre_snapshot') is null then
    raise exception 'pre-migration snapshot missing: run the pre phase (-v p1517_phase=pre) between 20261226000001 and the additive migration';
  end if;

  select people_count, pairs_count
    into strict snap_people_count, snap_pairs_count
    from p1517_suite.pre_snapshot;

  -- Every original person still present...
  with snap as (
    select r->>'id' as id
    from p1517_suite.pre_snapshot, jsonb_array_elements(people_rows) as r
  )
  select count(*) into missing_count from snap s
   where not exists (
     select 1 from public.people p where p.id::text = s.id
   );
  if missing_count > 0 then
    raise exception 'the migration lost % pre-existing people row(s)', missing_count;
  end if;

  -- ...unchanged (name and team assignment included)...
  with snap as (
    select r->>'id' as id, r->>'name' as name, r->>'team_id' as team_id
    from p1517_suite.pre_snapshot, jsonb_array_elements(people_rows) as r
  )
  select count(*) into altered_count from snap s
    join public.people p on p.id::text = s.id
   where p.name is distinct from s.name
      or p.team_id::text is distinct from s.team_id;
  if altered_count > 0 then
    raise exception 'the migration altered % pre-existing people row(s)', altered_count;
  end if;

  -- ...and every original pair row too.
  with snap as (
    select r->>'id' as id
    from p1517_suite.pre_snapshot, jsonb_array_elements(pair_rows) as r
  )
  select count(*) into missing_count from snap s
   where not exists (
     select 1 from public.player_pairs pp where pp.id::text = s.id
   );
  if missing_count > 0 then
    raise exception 'the migration lost % pre-existing player_pairs row(s)', missing_count;
  end if;

  with snap as (
    select r->>'id' as id, r->>'person_a' as person_a, r->>'person_b' as person_b
    from p1517_suite.pre_snapshot, jsonb_array_elements(pair_rows) as r
  )
  select count(*) into altered_count from snap s
    join public.player_pairs pp on pp.id::text = s.id
   where pp.person_a::text is distinct from s.person_a
      or pp.person_b::text is distinct from s.person_b;
  if altered_count > 0 then
    raise exception 'the migration altered % pre-existing player_pairs row(s)', altered_count;
  end if;

  -- Nothing added or dropped across the migration (probes come later).
  if (select count(*) from public.people) <> snap_people_count then
    raise exception 'people row count changed across the additive migration';
  end if;
  if (select count(*) from public.player_pairs) <> snap_pairs_count then
    raise exception 'player_pairs row count changed across the additive migration';
  end if;
end $$;

-- Backfill defaults: every pre-existing row (identified by its snapshot ID,
-- never by a name prefix) carries the backwards-compatible defaults.
do $$
begin
  if exists (
    select 1 from public.people p
    where p.id::text in (
      select r->>'id'
      from p1517_suite.pre_snapshot, jsonb_array_elements(people_rows) as r
    )
      and (p.enrollment_status is distinct from 'legacy'
           or p.small_team is distinct from false)
  ) then
    raise exception 'pre-existing roster rows must keep their data and get the legacy defaults';
  end if;
end $$;

-- Grant guard: fail fast if the declared layout does not match the fixture's
-- actual grants (the DML assertions below pin per-layout behavior; this
-- sanity check keeps a mislabeled invocation from comparing against the
-- wrong expectations).
do $$
declare
  v_layout text;
  v_select boolean;
  v_insert boolean;
  v_update boolean;
  v_delete boolean;
  v_truncate boolean;
begin
  v_layout := current_setting('p1517.grant_layout');
  if v_layout not in ('explicit', 'default-acl', 'posthoc') then
    raise exception 'unknown p1517_grant_layout "%": use explicit, default-acl or posthoc', v_layout;
  end if;

  select has_table_privilege('anon', 'public.people', 'select'),
         has_table_privilege('anon', 'public.people', 'insert'),
         has_table_privilege('anon', 'public.people', 'update'),
         has_table_privilege('anon', 'public.people', 'delete'),
         has_table_privilege('anon', 'public.people', 'truncate')
    into v_select, v_insert, v_update, v_delete, v_truncate;

  if (v_select, v_insert, v_update, v_delete, v_truncate)
       is distinct from
       (true,
        v_layout <> 'explicit',
        v_layout = 'posthoc',
        v_layout <> 'explicit',
        v_layout <> 'explicit') then
    raise exception 'anon grants on public.people do not match the declared p1517_grant_layout "%": select=% insert=% update=% delete=% truncate=%',
      v_layout, v_select, v_insert, v_update, v_delete, v_truncate;
  end if;
end $$;

-- Collision guard: no pre-existing roster row may use a suite probe name.
do $$
declare
  v_probe_names text[] := array[
    'P1517 Probe', 'P1517 Example', 'P1517 Partner', 'P1517 Anon Target',
    'P1517 Anon Ghost', 'p1517 active', 'P1517 Active',
    'P1517 Legacy OK', 'P1517 Active OK',
    'P1517 Invalid', 'P1517 Null Status', 'P1517 Null Team',
    'P1517 Split One', 'P1517 Split Two', 'P1517 Split Five', 'P1517 Split Six'
  ];
begin
  if exists (
    select 1
    from p1517_suite.pre_snapshot, jsonb_array_elements(people_rows) as r
    where r->>'name' = any (v_probe_names)
  ) then
    raise exception 'a suite probe name collides with a pre-existing roster row: rebuild the fixture or rename the row';
  end if;
end $$;

-- Suite-owned rows, tracked by ID.
create temp table _p1517_probe_ids (id uuid primary key);

do $$
declare
  probe_id uuid;
  example_id uuid;
  partner_id uuid;
  target_id uuid;
  some_team_id uuid;
begin
  select id into strict some_team_id from public.teams order by join_code limit 1;

  insert into public.people (name) values ('P1517 Probe') returning id into probe_id;
  insert into _p1517_probe_ids values (probe_id);
  insert into public.people (name) values ('P1517 Example') returning id into example_id;
  insert into _p1517_probe_ids values (example_id);
  insert into public.people (name) values ('P1517 Partner') returning id into partner_id;
  insert into _p1517_probe_ids values (partner_id);

  -- Assigned + active target for the anon block: a mutated write policy
  -- keyed on assignment or metadata must still not let anon touch it.
  insert into public.people (name, enrollment_status, small_team, team_id)
    values ('P1517 Anon Target', 'active', true, some_team_id)
    returning id into target_id;
  insert into _p1517_probe_ids values (target_id);

  -- Inserts that omit the new columns keep the backwards-compatible defaults.
  if exists (
    select 1 from public.people
    where id in (probe_id, example_id, partner_id)
      and (enrollment_status is distinct from 'legacy'
           or small_team is distinct from false)
  ) then
    raise exception 'inserts without the new columns must keep the legacy defaults';
  end if;
end $$;

-- Anon under the declared grant layout: reads see the whole fixture roster,
-- every DML write path is denied per the layout matrix, nothing changes.
set local role anon;

-- Anon-visible row count, captured under anon (psql variable; the value is
-- handed to the service-role block below through a temp table because psql
-- never substitutes variables inside dollar-quoted DO bodies).
select count(*) as anon_visible from public.people \gset

do $$
declare
  v_layout text;
  d_message text;
  rc_count bigint;
  probe_id uuid;
  target_id uuid;
  some_team_id uuid;
  other_team_id uuid;
  s record;
  u record;
  d record;
begin
  v_layout := current_setting('p1517.grant_layout');

  select id into strict probe_id from public.people where name = 'P1517 Probe';
  select id into strict target_id from public.people where name = 'P1517 Anon Target';
  select id into strict some_team_id from public.teams order by join_code limit 1;
  select id into strict other_team_id from public.teams order by join_code offset 1 limit 1;

  -- INSERT: no anon insert policy may exist, whatever the row looks like.
  --   explicit: no INSERT grant at all, so the grant check denies first.
  --   default-acl / posthoc: INSERT granted, RLS default-deny (no policy).
  for s in select * from (
    values
      ('legacy'::text, false::boolean, null::uuid,  'plain legacy'),
      ('active',       false,          null::uuid,  'active'),
      ('legacy',       true,           null::uuid,  'small_team'),
      ('legacy',       false,          some_team_id,'team-assigned')
  ) as t(status, small, team, label)
  loop
    begin
      insert into public.people (name, enrollment_status, small_team, team_id)
        values ('P1517 Anon Ghost', s.status, s.small, s.team);
      raise exception 'anon insert of an % row unexpectedly succeeded', s.label;
    exception
      when insufficient_privilege then
        get stacked diagnostics d_message = message_text;
        if v_layout = 'explicit' then
          if position('permission denied' in d_message) = 0 then
            raise exception 'explicit layout: anon insert must fail at the grant check, got [%]', d_message;
          end if;
        elsif position('row-level security policy' in d_message) = 0 then
          raise exception 'grant layouts: anon insert must fail on the missing insert policy, got [%]', d_message;
        end if;
    end;
  end loop;

  -- UPDATE: no anon update policy may exist, on an unassigned legacy probe
  -- OR on an assigned active target (a conditional policy like
  -- `using (team_id is not null)` must not open the assigned rows).
  --   explicit: no UPDATE grant; default-acl: UPDATE was revoked by
  --   20261220000001; both deny at the grant check.
  --   posthoc: UPDATE granted, so it must run and match ZERO rows.
  for u in select * from (
    values
      (probe_id,  'small_team'::text,  'true',            'unassigned probe small_team'),
      (probe_id,  'enrollment_status', 'active',          'unassigned probe enrollment_status'),
      (probe_id,  'team_id',           some_team_id::text,'unassigned probe team_id'),
      (target_id, 'small_team',        'false',           'assigned target small_team'),
      (target_id, 'enrollment_status', 'legacy',          'assigned target enrollment_status'),
      (target_id, 'team_id',           other_team_id::text,'assigned target team_id')
  ) as t(row_id, col, val, label)
  loop
    begin
      execute format('update public.people set %I = %L where id = %L',
                     u.col, u.val, u.row_id);
      get diagnostics rc_count = row_count;
      if v_layout <> 'posthoc' then
        raise exception 'layout %: anon update on % must be denied at the grant check, but it ran (rows=%)',
          v_layout, u.label, rc_count;
      end if;
      if rc_count <> 0 then
        raise exception 'no anon update policy may exist: % matched % row(s)', u.label, rc_count;
      end if;
    exception
      when insufficient_privilege then
        if v_layout = 'posthoc' then
          raise exception 'posthoc layout: anon update on % must match zero rows, not error', u.label;
        end if;
        get stacked diagnostics d_message = message_text;
        if position('permission denied' in d_message) = 0 then
          raise exception 'layouts explicit/default-acl: anon update on % must fail at the grant check, got [%]',
            u.label, d_message;
        end if;
    end;
  end loop;

  -- DELETE: no anon delete policy may exist.
  --   explicit: no DELETE grant, denied at the grant check.
  --   default-acl / posthoc: DELETE granted, matches zero rows.
  for d in select * from (
    values
      (probe_id,  'unassigned probe'),
      (target_id, 'assigned target')
  ) as t(row_id, label)
  loop
    begin
      delete from public.people where id = d.row_id;
      get diagnostics rc_count = row_count;
      if v_layout = 'explicit' then
        raise exception 'explicit layout: anon delete on % must be denied at the grant check, but it ran', d.label;
      end if;
      if rc_count <> 0 then
        raise exception 'no anon delete policy may exist: % matched % row(s)', d.label, rc_count;
      end if;
    exception
      when insufficient_privilege then
        if v_layout <> 'explicit' then
          raise exception 'layout %: anon delete on % must match zero rows, not error', v_layout, d.label;
        end if;
        get stacked diagnostics d_message = message_text;
        if position('permission denied' in d_message) = 0 then
          raise exception 'explicit layout: anon delete must fail at the grant check, got [%]', d_message;
        end if;
    end;
  end loop;

  -- Prove it all had no effect: both targets intact with their metadata.
  if 2 <> (select count(*) from public.people where id in (probe_id, target_id)) then
    raise exception 'an anon delete on people took effect';
  end if;
  if not exists (
    select 1 from public.people
    where id = probe_id and enrollment_status = 'legacy'
      and small_team = false and team_id is null
  ) or not exists (
    select 1 from public.people
    where id = target_id and enrollment_status = 'active'
      and small_team = true and team_id = some_team_id
  ) then
    raise exception 'an anon update on people took effect';
  end if;
  if exists (select 1 from public.people where name = 'P1517 Anon Ghost') then
    raise exception 'an anon insert into people took effect';
  end if;
end $$;

-- TRUNCATE, asserted separately from the DML denials above: row security is
-- DML-only. PostgreSQL 15 manual, 5.8 Row Security Policies:
-- "Operations that apply to the whole table, such as TRUNCATE and
-- REFERENCES, are not subject to row security." So under a GRANT ALL layout
-- the TRUNCATE privilege rides along and RLS cannot block it; only the
-- explicit layout (no TRUNCATE grant) denies it. bonus_votes is a leaf table
-- (nothing references it), so no FK cascade noise. Confined to a savepoint:
-- in the grant layouts this genuinely truncates.
savepoint p1517_truncate_probe;
do $$
begin
  if current_setting('p1517.grant_layout') = 'explicit' then
    begin
      truncate table public.bonus_votes;
      raise exception 'anon TRUNCATE must be denied without a TRUNCATE grant';
    exception
      when insufficient_privilege then
        null;
    end;
  else
    -- GRANT ALL includes TRUNCATE and RLS does not restrict it: this runs.
    truncate table public.bonus_votes;
  end if;
end $$;
rollback to savepoint p1517_truncate_probe;

set local role service_role;

create temp table _p1517_anon_visible as
  select :anon_visible::bigint as anon_visible;

do $$
declare
  d_schema text;
  d_table text;
  d_column text;
  d_constraint text;
  d_message text;
  rc_count bigint;
  example_id uuid;
  partner_id uuid;
  probe_id uuid;
  legacy_ok_id uuid;
  active_ok_id uuid;
  split_one_id uuid;
  split_two_id uuid;
  split_five_id uuid;
  split_six_id uuid;
  target_team_id uuid;
  other_team_id uuid;
  v_team_id uuid;
  forbidden_value text;
begin
  -- Anon visibility equals the fixture's actual roster (size agnostic).
  if (select count(*) from public.people)
       <> (select anon_visible from _p1517_anon_visible) then
    raise exception 'anon must see every fixture row';
  end if;

  -- Unique key + the seed conflict target still work with the new columns.
  insert into public.people (name) values ('P1517 Example') on conflict (name) do nothing;
  if found then
    raise exception 'the seed conflict target must still deduplicate exact names';
  end if;

  -- Exact-name uniqueness, pinned to its source (schema, table, constraint):
  -- a mutant raising a lookalike error elsewhere must not pass.
  begin
    insert into public.people (name, enrollment_status) values ('P1517 Example', 'active');
    raise exception 'exact names must remain globally unique';
  exception
    when unique_violation then
      get stacked diagnostics
        d_schema = schema_name, d_table = table_name, d_constraint = constraint_name;
      if d_schema is distinct from 'public'
         or d_table is distinct from 'people'
         or d_constraint is distinct from 'people_name_key' then
        raise;
      end if;
  end;

  -- CHECK domain: every value outside ('legacy', 'active') is rejected, on
  -- the INSERT path...
  foreach forbidden_value in array array[
    'pending', 'bogus', '', 'ACTIVE', 'Legacy',
    'legacy ', ' active', 'active ', 'enrolled', 'none'
  ]
  loop
    begin
      insert into public.people (name, enrollment_status)
        values ('P1517 Invalid', forbidden_value);
      raise exception 'enrollment_status "%" must be rejected', forbidden_value;
    exception
      when check_violation then
        get stacked diagnostics
          d_schema = schema_name, d_table = table_name, d_constraint = constraint_name;
        if d_schema is distinct from 'public'
           or d_table is distinct from 'people'
           or d_constraint is distinct from 'people_enrollment_status_check' then
          raise;
        end if;
    end;
  end loop;

  -- ...and the UPDATE path.
  select id into strict probe_id from public.people where name = 'P1517 Probe';
  begin
    update public.people set enrollment_status = 'pending' where id = probe_id;
    raise exception 'an update to a forbidden enrollment_status was accepted';
  exception
    when check_violation then
      get stacked diagnostics
        d_schema = schema_name, d_table = table_name, d_constraint = constraint_name;
      if d_schema is distinct from 'public'
         or d_table is distinct from 'people'
         or d_constraint is distinct from 'people_enrollment_status_check' then
        raise;
      end if;
  end;

  -- Allowed domain: both values are stored verbatim, with the defaults for
  -- everything omitted.
  insert into public.people (name, enrollment_status)
    values ('P1517 Legacy OK', 'legacy') returning id into legacy_ok_id;
  insert into _p1517_probe_ids values (legacy_ok_id);
  insert into public.people (name, enrollment_status)
    values ('P1517 Active OK', 'active') returning id into active_ok_id;
  insert into _p1517_probe_ids values (active_ok_id);
  if not exists (
    select 1 from public.people
    where id = legacy_ok_id and enrollment_status = 'legacy'
      and small_team = false and team_id is null
  ) or not exists (
    select 1 from public.people
    where id = active_ok_id and enrollment_status = 'active'
      and small_team = false and team_id is null
  ) then
    raise exception 'allowed enrollment_status values must be stored verbatim';
  end if;

  -- NOT NULL: each explicit NULL is rejected, pinned to schema, table and
  -- the violated column (PostgreSQL fills COLUMN_NAME for these, while
  -- CONSTRAINT_NAME stays empty; both fields are asserted so a lookalike
  -- error raised by a trigger cannot pass).
  begin
    insert into public.people (name, enrollment_status) values ('P1517 Null Status', null);
    raise exception 'null enrollment_status was accepted';
  exception
    when not_null_violation then
      get stacked diagnostics
        d_schema = schema_name, d_table = table_name, d_column = column_name;
      if d_schema is distinct from 'public'
         or d_table is distinct from 'people'
         or d_column is distinct from 'enrollment_status' then
        raise;
      end if;
  end;

  begin
    insert into public.people (name, small_team) values ('P1517 Null Team', null);
    raise exception 'null small_team was accepted';
  exception
    when not_null_violation then
      get stacked diagnostics
        d_schema = schema_name, d_table = table_name, d_column = column_name;
      if d_schema is distinct from 'public'
         or d_table is distinct from 'people'
         or d_column is distinct from 'small_team' then
        raise;
      end if;
  end;

  begin
    insert into public.people (name) values (null);
    raise exception 'null name was accepted';
  exception
    when not_null_violation then
      get stacked diagnostics
        d_schema = schema_name, d_table = table_name, d_column = column_name;
      if d_schema is distinct from 'public'
         or d_table is distinct from 'people'
         or d_column is distinct from 'name' then
        raise;
      end if;
  end;

  if exists (
    select 1 from public.people
    where name in ('P1517 Invalid', 'P1517 Null Status', 'P1517 Null Team',
                   'P1517 Anon Ghost')
  ) then
    raise exception 'rejected rows must not be stored';
  end if;

  -- Case variants: this slice adds no name normalization and the unique key
  -- is case-SENSITIVE, so a lowercase/uppercase twin pair coexists (if
  -- case-insensitive uniqueness is ever added, the second insert fails and
  -- this assertion must flip).
  insert into public.people (name, enrollment_status, small_team)
    values ('p1517 active', 'active', true)
    returning id into probe_id;
  insert into _p1517_probe_ids values (probe_id);
  insert into public.people (name, enrollment_status, small_team)
    values ('P1517 Active', 'active', true)
    returning id into probe_id;
  insert into _p1517_probe_ids values (probe_id);
  if 2 <> (select count(*) from public.people
           where name in ('p1517 active', 'P1517 Active')) then
    raise exception 'case-variant twin names must coexist: uniqueness here is exact, not case-insensitive';
  end if;
  if exists (
    select 1 from public.people
    where name in ('p1517 active', 'P1517 Active')
      and (team_id is not null
           or enrollment_status is distinct from 'active'
           or small_team is distinct from true)
  ) then
    raise exception 'explicit metadata must be stored without assigning a team';
  end if;

  -- Legacy claim path unchanged: claiming one member propagates to BOTH
  -- members of the pair and preserves the new defaults on every touched row.
  select id into strict example_id from public.people where name = 'P1517 Example';
  select id into strict partner_id from public.people where name = 'P1517 Partner';
  select id into strict target_team_id from public.teams order by join_code limit 1;
  select id into strict other_team_id from public.teams order by join_code offset 1 limit 1;

  insert into public.player_pairs (person_a, person_b)
  values (example_id, partner_id);
  update public.people set team_id = target_team_id
  where id = example_id and team_id is null;

  -- Both members are checked individually: a trigger that assigns only the
  -- picked player (or only the partner) must fail here.
  select team_id into v_team_id from public.people where id = example_id;
  if v_team_id is distinct from target_team_id then
    raise exception 'legacy claim must assign the picked player';
  end if;
  select team_id into v_team_id from public.people where id = partner_id;
  if v_team_id is distinct from target_team_id then
    raise exception 'legacy claim must propagate to the pair partner (both members)';
  end if;
  if exists (
    select 1 from public.people
    where id in (example_id, partner_id)
      and (enrollment_status is distinct from 'legacy'
           or small_team is distinct from false)
  ) then
    raise exception 'legacy claims must keep the defaults on every touched row';
  end if;

  -- HAZARD DEMO 1 (see header): on a pair whose members historically sit on
  -- different teams, a metadata-only UPDATE converges the partner onto the
  -- updated row's team.
  insert into public.people (name) values ('P1517 Split One') returning id into split_one_id;
  insert into _p1517_probe_ids values (split_one_id);
  insert into public.people (name) values ('P1517 Split Two') returning id into split_two_id;
  insert into _p1517_probe_ids values (split_two_id);
  update public.people set team_id = target_team_id where id = split_one_id;
  update public.people set team_id = other_team_id where id = split_two_id;
  insert into public.player_pairs (person_a, person_b)
  values (split_one_id, split_two_id);

  update public.people set small_team = true where id = split_one_id;
  if (select team_id from public.people where id = split_two_id)
       is distinct from target_team_id then
    raise exception 'hazard demo: metadata-only update must converge the paired member (flip at cutover)';
  end if;

  -- HAZARD DEMO 2: even a self-assignment (`team_id = team_id`, which changes
  -- nothing on the updated row) re-fires the trigger and moves the partner.
  insert into public.people (name) values ('P1517 Split Five') returning id into split_five_id;
  insert into _p1517_probe_ids values (split_five_id);
  insert into public.people (name) values ('P1517 Split Six') returning id into split_six_id;
  insert into _p1517_probe_ids values (split_six_id);
  update public.people set team_id = target_team_id where id = split_five_id;
  update public.people set team_id = other_team_id where id = split_six_id;
  insert into public.player_pairs (person_a, person_b)
  values (split_five_id, split_six_id);

  update public.people set team_id = team_id where id = split_five_id;
  if (select team_id from public.people where id = split_six_id)
       is distinct from target_team_id then
    raise exception 'hazard demo: team_id = team_id must still propagate and move the paired member';
  end if;

  -- Accounting closure: every people row is either an original (snapshot) or
  -- a tracked probe, and the only new pairs are the claim pair plus the two
  -- hazard pairs.
  if (select count(*) from public.people)
       <> (select people_count from p1517_suite.pre_snapshot)
         + (select count(*) from _p1517_probe_ids) then
    raise exception 'unaccounted people rows: every suite-created row must be a tracked probe';
  end if;
  if (select count(*) from public.player_pairs)
       <> (select pairs_count from p1517_suite.pre_snapshot) + 3 then
    raise exception 'unaccounted player_pairs rows (one claim pair + two hazard pairs expected)';
  end if;
end $$;

rollback;

select 'P-1517 player pool additive suite passed' as result;
\endif
\else
do $$ begin raise exception 'pass -v p1517_phase=pre (before the additive migration) or =main (after all migrations)'; end $$;
\endif
\else
do $$ begin raise exception 'pass -v p1517_phase=pre (before the additive migration) or =main (after all migrations)'; end $$;
\endif
