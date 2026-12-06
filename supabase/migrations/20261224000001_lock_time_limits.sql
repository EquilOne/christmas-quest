-- P-1503: soft/hard time limits are editable only while game_start is null —
-- they lock once the clock starts and re-open whenever a fresh game clears
-- game_start. host-op set-limits enforces the same check; this trigger is the
-- backstop for writes that bypass the Edge function.
create function public.lock_time_limits_once_started()
returns trigger
language plpgsql
as $$
begin
  if new.game_start is not null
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
