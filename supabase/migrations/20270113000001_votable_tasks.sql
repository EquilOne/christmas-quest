alter table public.tasks add column votable boolean not null default false;

alter table public.tasks disable trigger protect_tasks_with_submissions;
update public.tasks t set votable = true
where exists (
  select 1 from public.bonuses b
  where b.rule_type = 'vote' and b.config->>'task_id' = t.id::text
    and b.config->>'judged' is distinct from 'true'
);
alter table public.tasks enable trigger protect_tasks_with_submissions;

create function public.ensure_task_vote_bonus()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  insert into public.bonuses (name, points, rule_type, config)
  select 'Best entry: ' || new.title, 10, 'vote', jsonb_build_object('task_id', new.id)
  where not exists (
    select 1 from public.bonuses b
    where b.rule_type = 'vote' and b.config->>'task_id' = new.id::text
      and b.config->>'judged' is distinct from 'true'
  );
  return new;
end;
$$;

revoke all on function public.ensure_task_vote_bonus() from public, anon, authenticated;

create trigger ensure_task_vote_bonus
  after insert or update of votable on public.tasks
  for each row when (new.votable)
  execute function public.ensure_task_vote_bonus();

create or replace function public.vote_contest_count(p_task text)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer
  from public.submissions s
  join public.tasks t on t.id = s.task_id
  where s.task_id::text = p_task and s.status = 'approved' and t.votable;
$$;

do $$
declare
  def text;
  anchor constant text := '  update public.game_state set';
begin
  def := pg_get_functiondef('public.reset_game(jsonb, boolean)'::regprocedure);
  if strpos(def, anchor) = 0 then
    raise exception 'reset_game: no setup insertion point for votable';
  end if;
  execute replace(def, anchor, $patch$  if jsonb_typeof(p_setup->'tasks') = 'array' then
    update public.tasks t set votable = true
    from jsonb_array_elements(p_setup->'tasks') j
    where t.title = j->>'title' and (j->>'votable')::boolean;
  end if;

  update public.game_state set$patch$);

  def := pg_get_functiondef('public.replace_tasks(jsonb)'::regprocedure);
  if strpos(def, 't.is_return, t.first_team)') = 0
    or strpos(def, $match$coalesce(nullif(j->>'first_team', '')::boolean, t.first_team))$match$) = 0
    or strpos(def, $match$first_team = coalesce(nullif(j->>'first_team', '')::boolean, t.first_team)$match$) = 0
    or strpos(def, $match$or (coalesce(nullif(j->>'first_team', '')::boolean, t.first_team) is distinct from t.first_team))$match$) = 0
  then
    raise exception 'replace_tasks: no flag insertion point for votable';
  end if;
  def := replace(def, 't.is_return, t.first_team)', 't.is_return, t.first_team, t.votable)');
  def := replace(def,
    $match$coalesce(nullif(j->>'first_team', '')::boolean, t.first_team))$match$,
    $patch$coalesce(nullif(j->>'first_team', '')::boolean, t.first_team),
         coalesce((j->>'votable')::boolean, t.votable))$patch$);
  def := replace(def,
    $match$first_team = coalesce(nullif(j->>'first_team', '')::boolean, t.first_team)$match$,
    $patch$first_team = coalesce(nullif(j->>'first_team', '')::boolean, t.first_team),
           votable = coalesce((j->>'votable')::boolean, t.votable)$patch$);
  execute replace(def,
    $match$or (coalesce(nullif(j->>'first_team', '')::boolean, t.first_team) is distinct from t.first_team))$match$,
    $patch$or (coalesce(nullif(j->>'first_team', '')::boolean, t.first_team) is distinct from t.first_team)
         or (coalesce((j->>'votable')::boolean, t.votable) is distinct from t.votable))$patch$);
end;
$$;
