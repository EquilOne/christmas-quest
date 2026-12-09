-- Focused compatibility suite for the P-1517 additive player-pool metadata
-- (supabase/migrations/20261227000001_player_pool_additive.sql).
--
-- The migration only adds two inert columns to public.people:
--   enrollment_status text not null default 'legacy'
--     check (enrollment_status in ('legacy', 'active'))
--   small_team boolean not null default false
--
-- What this suite proves, on a disposable database:
--   1. pre-existing roster rows of ANY size keep their rows and receive the
--      backwards-compatible defaults. No fixed roster count is assumed:
--      anon's visible row count is captured under anon and compared against
--      the fixture's actual (service-role) row count, and all suite-owned
--      probe rows are isolated;
--   2. anon's effective access is unchanged. Assertions are behavioral
--      (attempt the write, then prove it had no effect), never grant-bit
--      introspection, so they hold under BOTH grant layouts:
--        explicit layout: 20261225000001 grants anon SELECT only, so every
--          write path errors with permission denied;
--        legacy layout: the local dev stack's default ACL grants anon ALL
--          on public tables and RLS still denies everything: INSERT errors
--          on the missing anon insert policy, while UPDATE and DELETE match
--          zero rows (default deny, no anon policy) and change nothing;
--   3. CHECK rejects an invalid enrollment_status and NOT NULL rejects an
--      explicit NULL for each new column (and for the preserved name);
--   4. the exact-name unique key and the seed's ON CONFLICT (name) DO
--      NOTHING conflict target still work;
--   5. the legacy claim path still propagates through player_pairs and
--      preserves the new defaults on every touched row;
--   6. the hazard block at the bottom documents today's trigger behavior.
--
-- HAZARD + CUTOVER PREREQUISITE (comment only: this slice changes no
-- trigger, RLS, exposure, metadata, or production runtime): the
-- player_pairing_update transition-table trigger propagates on EVERY people
-- UPDATE, including metadata-only ones. When a pair's members historically
-- sit on different teams (only possible on inconsistent historical data;
-- on consistent rows propagation is a no-op), a metadata-only UPDATE
-- converges the partner onto the updated row's team. No application writer
-- exists in this slice, so the hazard is inert today. Any cutover work that
-- enables a small_team or enrollment_status writer MUST FIRST verify that
-- metadata-only writes preserve team assignments (assignment-carrying
-- writes, trigger scoping, or equivalent) and then update the hazard block
-- to assert preservation instead of convergence.
--
-- Fixture prerequisites (disposable PostgreSQL 15+ with contrib pgcrypto;
-- never a hosted or shared database):
--   * cluster started with wal_level=logical (migrations create a
--     publication) and lc_messages=C or English (the NOT NULL assertions
--     match the default message text);
--   * roles: create role anon; create role authenticated;
--     create role service_role bypassrls;
--   * the invoking user is a cluster superuser (the suite switches roles
--     with SET LOCAL ROLE);
--   * the public schema built from supabase/migrations/*.sql in name
--     order, after stubbing the platform objects the migrations expect
--     (storage schema tables and the supabase_realtime publication);
--   * at least two teams exist (the seeded history provides four).
--
-- Reproducible local invocation (psql required: the suite uses \set and
-- \gset; it is deliberately NOT wired into pnpm test):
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
--   for sql in supabase/migrations/*.sql; do
--     psql -X -v ON_ERROR_STOP=1 -d p1517_fixture -1 -f "$sql"
--   done
--   psql -X -v ON_ERROR_STOP=1 -d p1517_fixture -f tests/p1517-player-pool-additive.sql
--
--   Legacy default-ACL layout: the local dev stack grants anon ALL on
--   public tables; the hosted project does not (see 20261225000001). Re-run:
--   psql -X -v ON_ERROR_STOP=1 -d p1517_fixture \
--     -c 'grant all on all tables in schema public to anon'
--   psql -X -v ON_ERROR_STOP=1 -d p1517_fixture -f tests/p1517-player-pool-additive.sql
--
-- Suite-owned rows: every row this suite creates has a name starting with
-- 'P1517 ' (plus the lowercase twin 'p1517 active', which documents that
-- this slice adds no name normalization). The suite runs in one
-- transaction and rolls back, so it leaves the fixture unchanged.

\set ON_ERROR_STOP on

begin;

set local role service_role;

-- Isolated probe rows owned by this suite.
do $$
declare
  probe_id uuid;
  example_id uuid;
  partner_id uuid;
begin
  insert into public.people (name) values ('P1517 Probe') returning id into probe_id;
  insert into public.people (name) values ('P1517 Example') returning id into example_id;
  insert into public.people (name) values ('P1517 Partner') returning id into partner_id;

  -- Inserts that omit the new columns keep the backwards-compatible defaults.
  if exists (
    select 1 from public.people
    where id in (probe_id, example_id, partner_id)
      and (enrollment_status is distinct from 'legacy'
           or small_team is distinct from false)
  ) then
    raise exception 'inserts without the new columns must keep the legacy defaults';
  end if;
end;
$$;

-- Anon under either grant layout: reads see the whole fixture roster,
-- every write path is denied or silently ineffective, nothing changes.
set local role anon;

-- Anon-visible row count, captured under anon (psql variable; the value is
-- handed to the service-role block below through a temp table because psql
-- never substitutes variables inside dollar-quoted DO bodies).
select count(*) as anon_visible from public.people \gset

do $$
begin
  if not exists (select 1 from public.people where name = 'P1517 Probe') then
    raise exception 'anon must see the probe row through the public read policy';
  end if;

  begin
    insert into public.people (name) values ('P1517 Anon Ghost');
    raise exception 'anon insert into people unexpectedly succeeded';
  exception
    when insufficient_privilege then
      null;
  end;
  if exists (select 1 from public.people where name = 'P1517 Anon Ghost') then
    raise exception 'an anon insert into people took effect';
  end if;

  begin
    update public.people set small_team = true where name = 'P1517 Probe';
  exception
    when insufficient_privilege then
      null;
  end;
  begin
    update public.people set enrollment_status = 'active' where name = 'P1517 Probe';
  exception
    when insufficient_privilege then
      null;
  end;
  begin
    update public.people
      set team_id = (select id from public.teams order by join_code limit 1)
      where name = 'P1517 Probe';
  exception
    when insufficient_privilege then
      null;
  end;
  if exists (
    select 1 from public.people
    where name = 'P1517 Probe'
      and (small_team or enrollment_status = 'active' or team_id is not null)
  ) then
    raise exception 'an anon update on people took effect';
  end if;

  begin
    delete from public.people where name = 'P1517 Probe';
  exception
    when insufficient_privilege then
      null;
  end;
  if not exists (select 1 from public.people where name = 'P1517 Probe') then
    raise exception 'an anon delete on people took effect';
  end if;
end;
$$;

set local role service_role;

create temp table _p1517_anon_visible as
  select :anon_visible::bigint as anon_visible;

do $$
declare
  violated_constraint text;
  violated_message text;
  example_id uuid;
  partner_id uuid;
  split_one_id uuid;
  split_two_id uuid;
  target_team_id uuid;
  other_team_id uuid;
begin
  -- Anon visibility equals the fixture's actual roster (size agnostic).
  if (select count(*) from public.people)
       <> (select anon_visible from _p1517_anon_visible) then
    raise exception 'anon must see every fixture row';
  end if;

  -- Migration backfill: every pre-existing row (any roster size, none of
  -- them owned by this suite) carries the backwards-compatible defaults.
  if exists (
    select 1 from public.people
    where name not like 'P1517 %'
      and name not like 'p1517 %'
      and (enrollment_status is distinct from 'legacy'
           or small_team is distinct from false)
  ) then
    raise exception 'pre-existing roster rows must keep their data and get the legacy defaults';
  end if;

  -- Unique key + the seed conflict target still work with the new columns.
  insert into public.people (name) values ('P1517 Example') on conflict (name) do nothing;
  if found then
    raise exception 'the seed conflict target must still deduplicate exact names';
  end if;

  begin
    insert into public.people (name, enrollment_status) values ('P1517 Example', 'active');
    raise exception 'exact names must remain globally unique';
  exception
    when unique_violation then
      get stacked diagnostics violated_constraint = constraint_name;
      if violated_constraint is distinct from 'people_name_key' then
        raise;
      end if;
  end;

  -- CHECK: an invalid enrollment_status is rejected by the new constraint.
  begin
    insert into public.people (name, enrollment_status) values ('P1517 Invalid', 'bogus');
    raise exception 'invalid enrollment_status was accepted';
  exception
    when check_violation then
      get stacked diagnostics violated_constraint = constraint_name;
      if violated_constraint is distinct from 'people_enrollment_status_check' then
        raise;
      end if;
  end;

  -- NOT NULL: each explicit NULL is rejected. Every probe has exactly one
  -- null column, so the violated column is unambiguous; the message check
  -- additionally pins the constraint identity (English lc_messages).
  begin
    insert into public.people (name, enrollment_status) values ('P1517 Null Status', null);
    raise exception 'null enrollment_status was accepted';
  exception
    when not_null_violation then
      get stacked diagnostics violated_message = message_text;
      if position('"enrollment_status"' in violated_message) = 0 then
        raise;
      end if;
  end;

  begin
    insert into public.people (name, small_team) values ('P1517 Null Team', null);
    raise exception 'null small_team was accepted';
  exception
    when not_null_violation then
      get stacked diagnostics violated_message = message_text;
      if position('"small_team"' in violated_message) = 0 then
        raise;
      end if;
  end;

  begin
    insert into public.people (name) values (null);
    raise exception 'null name was accepted';
  exception
    when not_null_violation then
      get stacked diagnostics violated_message = message_text;
      if position('"name"' in violated_message) = 0 then
        raise;
      end if;
  end;

  if exists (
    select 1 from public.people
    where name in ('P1517 Invalid', 'P1517 Null Status', 'P1517 Null Team')
  ) then
    raise exception 'rejected rows must not be stored';
  end if;

  -- Explicit metadata round-trip: stored as given, no team assignment, and
  -- no name normalization in this slice (the lowercase twin coexists).
  insert into public.people (name, enrollment_status, small_team)
  values ('p1517 active', 'active', true);
  if not exists (
    select 1 from public.people
    where name = 'p1517 active'
      and enrollment_status = 'active'
      and small_team = true
      and team_id is null
  ) then
    raise exception 'explicit metadata must be stored without assigning a team';
  end if;

  -- Legacy claim path unchanged: claiming one member propagates to the
  -- pair and preserves the new defaults on every touched row.
  select id into strict example_id from public.people where name = 'P1517 Example';
  select id into strict partner_id from public.people where name = 'P1517 Partner';
  select id into strict target_team_id from public.teams order by join_code limit 1;
  select id into strict other_team_id from public.teams order by join_code offset 1 limit 1;

  insert into public.player_pairs (person_a, person_b)
  values (example_id, partner_id);
  update public.people set team_id = target_team_id
  where id = example_id and team_id is null;
  if not exists (
    select 1 from public.people
    where id in (example_id, partner_id)
      and team_id = target_team_id
      and enrollment_status = 'legacy'
      and small_team = false
  ) then
    raise exception 'legacy claims must still propagate to pairs and keep the defaults';
  end if;

  -- HAZARD DEMO (see header): on a pair whose members historically sit on
  -- different teams, a metadata-only UPDATE converges the partner onto the
  -- updated row's team. This asserts today's trigger behavior so cutover
  -- work that makes metadata-only writes assignment-preserving has a
  -- concrete expectation to flip.
  insert into public.people (name) values ('P1517 Split One') returning id into split_one_id;
  insert into public.people (name) values ('P1517 Split Two') returning id into split_two_id;
  update public.people set team_id = target_team_id where id = split_one_id;
  update public.people set team_id = other_team_id where id = split_two_id;
  insert into public.player_pairs (person_a, person_b)
  values (split_one_id, split_two_id);

  update public.people set small_team = true where id = split_one_id;
  if (select team_id from public.people where id = split_two_id)
       is distinct from target_team_id then
    raise exception 'hazard demo: metadata-only update must converge the paired member (flip at cutover)';
  end if;
end;
$$;

rollback;

select 'P-1517 player pool additive suite passed' as result;
