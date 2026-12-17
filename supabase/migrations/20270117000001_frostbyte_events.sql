-- P-1608: Frostbyte posts that are not clock ticks.
--
-- The narrator used to publish only periodic ticks (15/30/45/...) plus the
-- wrap-up, all keyed by the unique (tick, game_start) index. Event posts
-- (halfway, soft/hard deadline warnings, game end, lead changes) are driven by
-- the clock and by standings, not by a tick number: they need their own
-- namespace so they can neither collide with a tick nor double-post across the
-- overlapping watch drivers (the host-panel heartbeat and the push-notify
-- cron).
--
-- `kind` says how the body was produced; `event_key` is the idempotency key.
-- Deterministic reminders use a constant key ('halfway', 'soft-warning', ...),
-- a lead change uses 'lead:<team id>:<clock minute>'. Interval ticks, the
-- wrap-up and the host test post keep `event_key` null and stay guarded by the
-- tick index, which is now partial so event rows can share a reserved tick
-- (every lead-change row uses the same one).
alter table public.narrator_posts
  add column if not exists kind text not null default 'interval',
  add column if not exists event_key text;

comment on column public.narrator_posts.kind is
  'How the body was produced: interval (periodic tick), over (wrap-up), lead-change, halfway, soft-warning, hard-warning, game-end.';
comment on column public.narrator_posts.event_key is
  'Idempotency key for event posts, unique per game_start. Null for tick-keyed posts (interval, wrap-up, host test post).';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.narrator_posts'::regclass
      and conname = 'narrator_posts_kind_check'
  ) then
    alter table public.narrator_posts
      add constraint narrator_posts_kind_check
      check (kind in (
        'interval', 'over', 'lead-change', 'halfway', 'soft-warning', 'hard-warning', 'game-end'
      ));
  end if;
end $$;

-- Tick uniqueness now covers only tick-keyed posts.
drop index if exists narrator_posts_tick_per_game;
create unique index narrator_posts_tick_per_game
  on public.narrator_posts (
    tick,
    coalesce(game_start, '0001-01-01T00:00:00Z'::timestamptz)
  )
  where event_key is null;

-- One row per event per game, whoever claims it first.
create unique index narrator_posts_event_key
  on public.narrator_posts (
    coalesce(game_start, '0001-01-01T00:00:00Z'::timestamptz),
    kind,
    event_key
  )
  where event_key is not null;
