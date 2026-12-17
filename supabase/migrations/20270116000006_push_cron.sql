-- Scheduled push delivery prerequisites (pg_cron schedules the push-notify
-- Edge Function, pg_net performs the HTTP call).
--
-- This migration was already applied to the hosted project from a branch that
-- never merged, leaving the remote history ahead of the repository. The file is
-- restored verbatim from the remote history row (version 20270116000006,
-- name "push_cron") so `supabase db push` can keep local and remote ordered.
-- It is idempotent and a no-op on databases that already have the extensions.

create extension if not exists pg_cron;
create extension if not exists pg_net;
