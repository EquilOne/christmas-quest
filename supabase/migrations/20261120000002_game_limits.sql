-- Host-configurable time limits (60 soft / 90 hard by default). Scores are
-- computed live from these, so changing them mid-game applies retroactively
-- by design. DB-level sanity: soft at least 1 minute, hard at least the soft
-- limit, hard capped at 10 hours.
alter table public.game_state
  add column soft_limit_minutes int not null default 60,
  add column hard_limit_minutes int not null default 90;

alter table public.game_state
  add constraint game_state_limits_sane check (
    soft_limit_minutes >= 1
    and hard_limit_minutes >= soft_limit_minutes
    and hard_limit_minutes <= 600
  );
