-- Schema-level privileges for the Data API roles.
--
-- A fresh Supabase project ships with USAGE on schema public granted to
-- anon/authenticated/service_role. Dropping and recreating the schema (the
-- fresh-database policy in AGENTS.md) discards that bootstrap, and without
-- USAGE every PostgREST call fails with "permission denied for schema public"
-- even though the table grants below are intact. Idempotent; safe everywhere.
grant usage on schema public to anon, authenticated, service_role;
