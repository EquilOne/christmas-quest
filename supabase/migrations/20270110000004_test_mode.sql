alter table public.game_state
  add column if not exists test_mode boolean not null default false;

comment on column public.game_state.test_mode is
  'Opt in before start; locked with the scoring settings. No time limit, point decay, or late-return penalty. Submissions and votes on approved entries count through the host-set ended_at, which freezes elapsed time. Return GPS and first-mover rules are unchanged. Clock and setup resets clear the flag; a restart defaults to timed play.';

create or replace function public.lock_time_limits_once_started()
returns trigger
language plpgsql
as $$
begin
  if new.game_start is null and old.game_start is not null then
    new.test_mode := false;
  elsif new.game_start is not null
    and new.game_start = old.game_start
    and (new.soft_limit_minutes, new.hard_limit_minutes, new.max_penalty, new.test_mode)
      is distinct from (old.soft_limit_minutes, old.hard_limit_minutes, old.max_penalty, old.test_mode) then
    raise exception 'Time limits are locked once the game starts';
  end if;
  return new;
end;
$$;

drop trigger lock_time_limits_once_started on public.game_state;
create trigger lock_time_limits_once_started
  before update of game_start, soft_limit_minutes, hard_limit_minutes, max_penalty, test_mode on public.game_state
  for each row
  execute function public.lock_time_limits_once_started();

do $$
declare
  patch record;
  def text;
begin
  for patch in select * from (values
    ('public.submission_admission()',
      'if new.created_at - gs.game_start >= make_interval(mins => gs.hard_limit_minutes) then',
      'if not gs.test_mode and new.created_at - gs.game_start >= make_interval(mins => gs.hard_limit_minutes) then'),
    ('public.close_vote(uuid, integer)',
      'and s.created_at < gs.game_start + make_interval(mins => gs.hard_limit_minutes)',
      E'and gs.game_start is not null\n      and (gs.test_mode or s.created_at < gs.game_start + make_interval(mins => gs.hard_limit_minutes))'),
    ('public.record_awards(jsonb, boolean)',
      'or s.created_at >= gs.game_start + make_interval(mins => gs.hard_limit_minutes)',
      'or (not gs.test_mode and s.created_at >= gs.game_start + make_interval(mins => gs.hard_limit_minutes))'),
    ('public.reset_game(jsonb, boolean)',
      'max_penalty = 50,',
      E'max_penalty = 50,\n    test_mode = false,'),
    ('public.results_archive()',
      '''max_penalty'', gs.max_penalty,',
      E'''max_penalty'', gs.max_penalty,\n        ''test_mode'', gs.test_mode,')
  ) as patches(fn, anchor, replacement) loop
    def := pg_get_functiondef(patch.fn::regprocedure);
    if strpos(def, patch.replacement) > 0 then
      continue;
    end if;
    if strpos(def, 'test_mode') > 0 and strpos(def, patch.anchor) = 0 then
      continue;
    end if;
    if strpos(def, patch.anchor) = 0 then
      raise exception 'Test mode: % definition drifted (missing %)', patch.fn, patch.anchor;
    end if;
    execute replace(def, patch.anchor, patch.replacement);
  end loop;
end $$;

do $$
begin
  if to_regprocedure('public.host_game_restart(boolean, numeric, numeric, numeric, integer, integer, integer, boolean)') is not null then
    return;
  end if;
  if to_regprocedure('public.host_game_restart(boolean, numeric, numeric, numeric, integer, integer, integer)') is null then
    return;
  end if;
end $$;

do $$
declare
  old_fn constant regprocedure :=
    'public.host_game_restart(boolean, numeric, numeric, numeric, integer, integer, integer)'::regprocedure;
  args constant text := '(' || pg_get_function_arguments(old_fn) || ')';
  setting constant text := 'max_penalty = coalesce(p_max_penalty, max_penalty),';
  result constant text := '''max_penalty'', gs.max_penalty,';
  def text := pg_get_functiondef(old_fn);
begin
  if strpos(def, args) = 0 or strpos(def, setting) = 0 or strpos(def, result) = 0 then
    raise exception 'Test mode: % definition drifted', old_fn;
  end if;
  def := replace(def, args, left(args, -1) || ', p_test_mode boolean DEFAULT false)');
  def := replace(def, setting, setting || E'\n    test_mode = coalesce(p_test_mode, false),');
  def := replace(def, result, result || E'\n    ''test_mode'', gs.test_mode,');
  drop function public.host_game_restart(boolean, numeric, numeric, numeric, integer, integer, integer);
  execute def;
end $$;

revoke all on function public.host_game_restart(boolean, numeric, numeric, numeric, integer, integer, integer, boolean)
  from public, anon, authenticated;
grant execute on function public.host_game_restart(boolean, numeric, numeric, numeric, integer, integer, integer, boolean)
  to service_role;
