-- P-1586: Frostbyte's mid-game cadence is a host setting, not a code
-- constant. The interval lives on game_state beside the scoring settings so
-- the narrator and the host panel read the same row, and it shares the P-1503
-- pre-game lock: editable while game_start is null, frozen once the clock
-- starts. Default 10 keeps every existing game exactly where it was.
alter table public.game_state
  add column if not exists frostbyte_interval_minutes int not null default 10
    constraint game_state_frostbyte_interval_range
    check (frostbyte_interval_minutes between 1 and 60);

comment on column public.game_state.frostbyte_interval_minutes is
  'Game-clock minutes between Frostbyte narrator posts. Host setting, default 10, 1-60. Locked with the scoring settings once the clock starts; a full seed reset restores 10.';

-- Seed = reset: reset_game restores the seeded defaults explicitly (it
-- rewrites game_state rather than recreating the row, so the column default
-- alone would not bring the interval back). Same string-surgery pattern as
-- the test_mode/votable patches: the current definition is patched, never
-- copied.
do $$
declare
  def text := pg_get_functiondef('public.reset_game(jsonb, boolean)'::regprocedure);
  anchor constant text := E'max_penalty = 50,\n    test_mode = false,';
  patched constant text := E'max_penalty = 50,\n    test_mode = false,\n    frostbyte_interval_minutes = 10,';
begin
  if strpos(def, 'frostbyte_interval_minutes') > 0 then
    return;
  end if;
  if strpos(def, anchor) = 0 then
    raise exception 'P-1586: reset_game anchor drifted — frostbyte_interval_minutes was NOT reset';
  end if;
  execute replace(def, anchor, patched);
end $$;

-- The lock trigger gains the new column: a write that bypasses host-op
-- set-limits/set-scoring-settings still cannot change the cadence mid-game.
create or replace function public.lock_time_limits_once_started()
returns trigger
language plpgsql
as $$
begin
  if new.game_start is null and old.game_start is not null then
    new.test_mode := false;
  elsif new.game_start is not null
    and new.game_start = old.game_start
    and (new.soft_limit_minutes, new.hard_limit_minutes, new.max_penalty, new.test_mode,
         new.frostbyte_interval_minutes)
      is distinct from (old.soft_limit_minutes, old.hard_limit_minutes, old.max_penalty, old.test_mode,
         old.frostbyte_interval_minutes) then
    raise exception 'Time limits are locked once the game starts';
  end if;
  return new;
end;
$$;

drop trigger lock_time_limits_once_started on public.game_state;
create trigger lock_time_limits_once_started
  before update of game_start, soft_limit_minutes, hard_limit_minutes, max_penalty, test_mode,
    frostbyte_interval_minutes on public.game_state
  for each row
  execute function public.lock_time_limits_once_started();
