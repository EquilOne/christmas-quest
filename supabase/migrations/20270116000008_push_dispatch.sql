-- Push dispatch configuration and schedule (P-1531).
--
-- pg_cron calls the push-notify Edge Function every 10 seconds; pg_net makes
-- the HTTP request. The project URL and the dispatch secret live in a table
-- instead of Vault, so the scheduler SQL needs no decrypted_secrets lookups.
--
-- The real secret is NEVER in this file: the migration inserts a single row
-- with an empty dispatch_secret, and the value is written out of band after
-- the push (see docs/NOTIFICATIONS.md). The table is readable only by the
-- postgres role that owns the cron job, so no client role can read it.

create table if not exists public.push_dispatch_config (
  id boolean primary key default true,
  project_url text not null,
  dispatch_secret text not null
);

alter table public.push_dispatch_config enable row level security;
revoke all on table public.push_dispatch_config from public, anon, authenticated;

-- Single configuration row. `do nothing` keeps a real secret in place if this
-- migration is ever re-applied.
insert into public.push_dispatch_config (id, project_url, dispatch_secret)
values (true, 'https://dahelbhcabveiutpobuq.supabase.co', '')
on conflict (id) do nothing;

-- The disposable local PG cluster used by tests/run-sql.sh ships neither
-- extension, so the schedule is only created where the scheduler can run.
do $do$
begin
  if to_regclass('cron.job') is null then
    raise notice 'pg_cron is not installed here; skipping the quest-push schedule';
    return;
  end if;
  if not exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'net' and p.proname = 'http_post'
  ) then
    raise notice 'pg_net is not installed here; skipping the quest-push schedule';
    return;
  end if;

  perform cron.unschedule('quest-push')
  where exists (select 1 from cron.job where jobname = 'quest-push');

  perform cron.schedule('quest-push', '10 seconds', $job$
    select net.http_post(
      url := (select project_url from public.push_dispatch_config) || '/functions/v1/push-notify',
      headers := jsonb_build_object('Content-Type','application/json',
        'x-push-dispatch-secret', (select dispatch_secret from public.push_dispatch_config)),
      body := '{}'::jsonb,
      timeout_milliseconds := 9000);
  $job$);
end $do$;
