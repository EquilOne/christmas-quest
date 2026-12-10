-- P-1512 map publication suite (run by tests/run-sql.sh after all migrations).

\set ON_ERROR_STOP on

select p1517_assert(
  (select count(*) from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public'
      and tablename in ('submissions', 'teams', 'tasks')) = 3,
  'map realtime: submissions, teams and tasks are published');

select p1517_assert(
  exists (select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'categories'),
  'map realtime: categories stay published');

select p1517_assert(
  exists (select 1 from pg_policies
    where schemaname = 'public' and tablename = 'teams'
      and policyname = 'public read teams' and 'anon' = any (roles) and cmd = 'SELECT'),
  'map realtime: anon select policy on teams');

select p1517_assert(
  exists (select 1 from pg_policies
    where schemaname = 'public' and tablename = 'tasks'
      and policyname = 'public read tasks' and 'anon' = any (roles) and cmd = 'SELECT'),
  'map realtime: anon select policy on tasks');

select p1517_assert(
  has_table_privilege('anon', 'public.teams', 'select')
    and has_table_privilege('anon', 'public.tasks', 'select'),
  'map labels: anon can read teams and tasks');

select p1517_assert(
  not has_table_privilege('anon', 'public.teams', 'insert')
    and not has_table_privilege('anon', 'public.teams', 'update')
    and not has_table_privilege('anon', 'public.tasks', 'insert')
    and not has_table_privilege('anon', 'public.tasks', 'update')
    and not has_table_privilege('anon', 'public.tasks', 'delete'),
  'map labels: anon cannot write teams or tasks');

\ir ../supabase/migrations/20261231000003_map_realtime.sql

select p1517_assert(
  (select count(*) from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public'
      and tablename in ('submissions', 'teams', 'tasks')) = 3,
  'map realtime: migration re-runs without duplicate membership');
