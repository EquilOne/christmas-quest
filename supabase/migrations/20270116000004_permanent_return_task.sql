create unique index tasks_single_return on public.tasks (is_return) where is_return;

create function public.guard_return_task()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.is_return and current_setting('app.resetting_tasks', true) is distinct from 'true' then
      raise exception 'The seeded return task cannot be deleted' using errcode = 'P17RT';
    end if;
    return old;
  end if;

  if new.is_return is distinct from old.is_return then
    raise exception 'The return task role is set by the game seed' using errcode = 'P17RT';
  end if;
  return new;
end;
$$;

create trigger guard_return_task
before update of is_return or delete on public.tasks
for each row execute function public.guard_return_task();

do $$
declare
  def text := pg_get_functiondef('public.reset_game(jsonb, boolean)'::regprocedure);
  validation_anchor constant text := '  -- The full reseed is the sanctioned way';
  delete_anchor constant text := '  delete from public.tasks where true;';
begin
  if strpos(def, validation_anchor) = 0 or strpos(def, delete_anchor) = 0 then
    raise exception 'P-1601: reset_game anchors drifted';
  end if;

  def := replace(def, validation_anchor, $patch$
  if (case when jsonb_typeof(p_setup->'tasks') = 'array' then
    (select count(*) from jsonb_array_elements(p_setup->'tasks') t
      where coalesce(nullif(t->>'is_return', '')::boolean, false)) <> 1
  else true end) then
    raise exception 'Game setup must include exactly one task with is_return: true'
      using errcode = 'P17RT';
  end if;

$patch$ || validation_anchor);
  def := replace(def, delete_anchor, $patch$  perform set_config('app.resetting_tasks', 'true', true);
  delete from public.tasks where true;
  perform set_config('app.resetting_tasks', 'false', true);$patch$);
  execute def;
end $$;
