-- Scheduled push delivery prerequisites (pg_cron schedules the push-notify
-- Edge Function, pg_net performs the HTTP call).
--
-- This migration was already applied to the hosted project from a branch that
-- never merged, leaving the remote history ahead of the repository. The file is
-- restored from the remote history row (version 20270116000006, name
-- "push_cron") so `supabase db push` can keep local and remote ordered. It is
-- idempotent and a no-op on databases that already have the extensions.
--
-- The install is guarded so the disposable local PG cluster (which ships
-- neither extension) can still apply every migration in tests/run-sql.sh.

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
  else
    raise notice 'pg_cron is not available here; skipping (hosted has it preinstalled)';
  end if;
  if exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net;
  else
    raise notice 'pg_net is not available here; skipping (hosted has it preinstalled)';
  end if;
end $$;
