-- P-1503: soft/hard time limits are locked whenever the row keeps the same
-- non-null game_start (the clock is running on that start). They may change
-- while game_start is null (pre-game edit), when it is being cleared (new
-- game), or when game_start itself is changing — a restart starts a new game
-- and host-op clock-start may carry new limits in that same write. host-op
-- set-limits enforces the pre-game check; this trigger is the backstop for
-- writes that bypass the Edge function.
create function public.lock_time_limits_once_started()
returns trigger
language plpgsql
as $$
begin
  if new.game_start is not null
    and new.game_start = old.game_start
    and (new.soft_limit_minutes, new.hard_limit_minutes)
      is distinct from (old.soft_limit_minutes, old.hard_limit_minutes) then
    raise exception 'Time limits are locked once the game starts';
  end if;
  return new;
end;
$$;

create trigger lock_time_limits_once_started
  before update of game_start, soft_limit_minutes, hard_limit_minutes on public.game_state
  for each row
  execute function public.lock_time_limits_once_started();
