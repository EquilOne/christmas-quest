-- P-1526: results archive, acknowledgement, and the fingerprint-checked reset guard.

alter table public.game_state
  add column if not exists results_fingerprint text;

create function public.results_archive()
returns jsonb
language sql
stable
security definer
set search_path = ''
set timezone = 'UTC'
as $$
  select jsonb_build_object(
    'schema_version', '1',
    'game', (
      select jsonb_build_object(
        'game_start', gs.game_start,
        'ended_at', gs.ended_at,
        'soft_limit_minutes', gs.soft_limit_minutes,
        'hard_limit_minutes', gs.hard_limit_minutes)
      from public.game_state gs
      where gs.id = 1),
    'teams', (
      select coalesce(jsonb_agg(
        to_jsonb(t) || jsonb_build_object('members', (
          select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name)
            order by p.created_at, p.id), '[]'::jsonb)
          from public.people p
          where p.team_id = t.id))
        order by t.created_at, t.id), '[]'::jsonb)
      from public.teams t),
    'people', (
      select coalesce(jsonb_agg(to_jsonb(p) order by p.created_at, p.id), '[]'::jsonb)
      from public.people p),
    'categories', (
      select coalesce(jsonb_agg(to_jsonb(c) order by c.display_order, c.id), '[]'::jsonb)
      from public.categories c),
    'tasks', (
      select coalesce(jsonb_agg(to_jsonb(tk) order by tk.created_at, tk.id), '[]'::jsonb)
      from public.tasks tk),
    'bonuses', (
      select coalesce(jsonb_agg(to_jsonb(b) order by b.name, b.id), '[]'::jsonb)
      from public.bonuses b),
    'submissions', (
      select coalesce(jsonb_agg(
        to_jsonb(s) || jsonb_build_object(
          'task_title', tk.title,
          'team_name', tm.name,
          'media', (
            select coalesce(jsonb_agg(to_jsonb(m) - 'submission_id'
              order by m.created_at, m.id), '[]'::jsonb)
            from public.media m
            where m.submission_id = s.id))
        order by s.created_at, s.id), '[]'::jsonb)
      from public.submissions s
        left join public.tasks tk on tk.id = s.task_id
        left join public.teams tm on tm.id = s.team_id),
    'bonus_awards', (
      select coalesce(jsonb_agg(
        to_jsonb(a) || jsonb_build_object('bonus_name', b.name, 'team_name', tm.name)
        order by a.awarded_at, a.id), '[]'::jsonb)
      from public.bonus_awards a
        left join public.bonuses b on b.id = a.bonus_id
        left join public.teams tm on tm.id = a.team_id),
    'bonus_votes', (
      select coalesce(jsonb_agg(to_jsonb(v) order by v.created_at, v.id), '[]'::jsonb)
      from public.bonus_votes v),
    'vote_decisions', (
      select coalesce(jsonb_agg(to_jsonb(d) order by d.closed_at, d.bonus_id, d.round), '[]'::jsonb)
      from public.vote_decisions d),
    'narrator_posts', (
      select coalesce(jsonb_agg(to_jsonb(n) order by n.tick, n.id), '[]'::jsonb)
      from public.narrator_posts n
      where n.body <> ''),
    'draft_state', (
      select coalesce(jsonb_agg(to_jsonb(ds) order by ds.cycle), '[]'::jsonb)
      from public.draft_state ds),
    'draft_order', (
      select coalesce(jsonb_agg(to_jsonb(dord) order by dord.cycle, dord.ordinal, dord.team_id), '[]'::jsonb)
      from public.draft_order dord),
    'draft_log', (
      select coalesce(jsonb_agg(to_jsonb(dl) order by dl.cycle, dl.seq), '[]'::jsonb)
      from public.draft_log dl),
    'draft_pool', (
      select coalesce(jsonb_agg(to_jsonb(dp) order by dp.cycle, dp.person_id), '[]'::jsonb)
      from public.draft_pool dp),
    'captain_offers', (
      select coalesce(jsonb_agg(to_jsonb(co) order by co.cycle, co.rank, co.id), '[]'::jsonb)
      from public.captain_offers co),
    'trivia_questions', (
      select coalesce(jsonb_agg(to_jsonb(q) order by q.cycle, q.ordinal, q.id), '[]'::jsonb)
      from public.trivia_questions q),
    'trivia_attempts', (
      select coalesce(jsonb_agg(to_jsonb(ta) order by ta.cycle, ta.person_id, ta.id), '[]'::jsonb)
      from public.trivia_attempts ta)
  );
$$;

create function public.export_game_results()
returns jsonb
language plpgsql
security definer
set search_path = ''
set timezone = 'UTC'
as $$
declare
  doc jsonb := public.results_archive();
begin
  return doc || jsonb_build_object('exported_at', clock_timestamp(), 'fingerprint', md5(doc::text));
end;
$$;

create function public.acknowledge_game_results_export(p_fingerprint text)
returns jsonb
language plpgsql
security definer
set search_path = ''
set timezone = 'UTC'
as $$
declare
  stamp timestamptz;
begin
  perform 1 from public.game_state where id = 1 for update;
  if p_fingerprint is distinct from md5(public.results_archive()::text) then
    raise exception 'Results changed since the export — export again' using errcode = 'P17XC';
  end if;
  stamp := clock_timestamp();
  update public.game_state
    set results_exported_at = stamp, results_fingerprint = p_fingerprint
    where id = 1;
  return jsonb_build_object('exported_at', stamp, 'fingerprint', p_fingerprint);
end;
$$;

create or replace function public.reset_game(p_setup jsonb, p_force boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  gs public.game_state;
  bad_titles text;
  bonus jsonb;
  task_id uuid;
  cfg jsonb;
begin
  select * into strict gs from public.game_state where id = 1 for update;
  -- FOR UPDATE here is the EXCLUSIVE side of the reset/prepare handshake:
  -- prepares and the upload webhook hold FOR SHARE on this row, so they
  -- either commit before this wipe (their rows go with it) or run after it
  -- (prepare finds no person; the webhook's admission trigger rejects
  -- against the cleared clock) — never straddle it.
  if gs.ended_at is not null and p_force is not true then
    lock table public.teams, public.people, public.categories, public.tasks, public.bonuses, public.submissions, public.media, public.bonus_awards, public.bonus_votes, public.vote_decisions, public.narrator_posts, public.draft_state, public.draft_order, public.draft_log, public.draft_pool, public.captain_offers, public.trivia_attempts, public.trivia_questions in share row exclusive mode;
    if gs.results_exported_at is null or gs.results_exported_at < gs.ended_at then
      raise exception 'Results were not exported after the game ended — export first, or call reset with force'
        using errcode = 'P17IX';
    elsif gs.results_fingerprint is distinct from md5(public.results_archive()::text) then
      raise exception 'Results changed after the last export — export again, or call reset with force'
        using errcode = 'P17IX';
    end if;
  end if;

  -- The full reseed is the sanctioned way to change teams during a live
  -- game: marker-scoped like app.person_rename, transaction-local, so the
  -- P-1519 teams guard steps aside for exactly this transaction.
  perform set_config('app.force_team_change', 'true', true);

  -- FK-safe wipe (same shape as section (a)): an explicit null of the
  -- captains clears the only people back-reference, and the ordered DELETEs
  -- let bug_reports survive (task_id/team_id land on SET NULL).
  -- player_pairs is deliberately absent: P-1518's 20261229000001 drops the
  -- table, so a truncate here would break the fresh-DB chain.
  truncate public.draft_state, public.vote_decisions, public.bonus_awards, public.bonus_votes,
    public.media, public.submissions, public.evidence_intents,
    public.narrator_posts,
    public.trivia_attempts, public.captain_offers, public.draft_log,
    public.draft_order, public.draft_pool;
  update public.teams set captain_person_id = null where true;
  delete from public.people where true;
  delete from public.tasks where true;
  delete from public.teams where true;
  delete from public.bonuses where true;
  delete from public.categories where true;
  delete from public.trivia_questions where true;

  if jsonb_typeof(p_setup->'categories') = 'array' then
    insert into public.categories (name, display_order)
    select value #>> '{}', ord
    from jsonb_array_elements(p_setup->'categories') with ordinality as c(value, ord);
  end if;

  if jsonb_typeof(p_setup->'teams') = 'array' then
    insert into public.teams (join_code, color, name)
    select t->>'join_code', coalesce(t->>'color', '#374151'), nullif(t->>'name', '')
    from jsonb_array_elements(p_setup->'teams') as t;
  end if;

  if jsonb_typeof(p_setup->'tasks') = 'array' then
    select string_agg(t->>'title', ', ') into bad_titles
    from jsonb_array_elements(p_setup->'tasks') as t
    where not exists (select 1 from public.categories where name = t->>'category');
    if bad_titles is not null then
      raise exception 'Task references an unknown category'
        using errcode = '23503',
          detail = 'Tasks: ' || bad_titles,
          hint = 'Add the category to the payload''s categories array first.';
    end if;
    insert into public.tasks (title, description, category, difficulty, points, lat, lng)
    select t->>'title', coalesce(t->>'description', ''), t->>'category', t->>'difficulty',
      (t->>'points')::int, nullif(t->>'lat', '')::numeric, nullif(t->>'lng', '')::numeric
    from jsonb_array_elements(p_setup->'tasks') as t;
  end if;

  if jsonb_typeof(p_setup->'bonuses') = 'array' then
    for bonus in select * from jsonb_array_elements(p_setup->'bonuses') loop
      cfg := coalesce(bonus->'config', '{}'::jsonb) - 'taskTitle';
      if bonus->>'ruleType' = 'vote' then
        if jsonb_typeof(bonus->'config'->'taskTitle') <> 'string' then
          raise exception 'Vote bonus must reference a task via config.taskTitle'
            using detail = 'Bonus: ' || (bonus->>'name');
        end if;
        select id into task_id from public.tasks where title = bonus->'config'->>'taskTitle';
        if task_id is null then
          raise exception 'Vote bonus references an unknown taskTitle'
            using errcode = '23503',
              detail = 'Bonus: ' || (bonus->>'name')
                  || ' — taskTitle: ' || (bonus->'config'->>'taskTitle');
        end if;
        cfg := jsonb_set(cfg, '{task_id}', to_jsonb(task_id));
      end if;
      insert into public.bonuses (name, description, points, rule_type, config)
      values (bonus->>'name', coalesce(bonus->>'description', ''), (bonus->>'points')::int,
        bonus->>'ruleType', cfg);
    end loop;
  end if;

  update public.game_state set
    game_start = null,
    ended_at = null,
    soft_limit_minutes = 60,
    hard_limit_minutes = 90,
    results_exported_at = null,
    results_fingerprint = null
  where id = 1;

  return jsonb_build_object(
    'teams', (select count(*) from public.teams),
    'categories', (select count(*) from public.categories),
    'tasks', (select count(*) from public.tasks),
    'bonuses', (select count(*) from public.bonuses));
end;
$$;

create or replace function public.host_clock_reset(p_wipe boolean, p_force boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  gs public.game_state;
begin
  -- FOR UPDATE = the exclusive side of the reset/prepare handshake (see
  -- prepare_evidence): in-flight prepares and uploads commit first (their
  -- rows are wiped below) or run after (no person / admission rejects).
  select * into strict gs from public.game_state where id = 1 for update;
  if gs.game_start is null then
    raise exception 'No game to reset — the clock is already cleared';
  end if;
  if gs.ended_at is not null and p_force is not true then
    lock table public.teams, public.people, public.categories, public.tasks, public.bonuses, public.submissions, public.media, public.bonus_awards, public.bonus_votes, public.vote_decisions, public.narrator_posts, public.draft_state, public.draft_order, public.draft_log, public.draft_pool, public.captain_offers, public.trivia_attempts, public.trivia_questions in share row exclusive mode;
    if gs.results_exported_at is null or gs.results_exported_at < gs.ended_at then
      raise exception 'Results were not exported after the game ended — export first, or reset with force'
        using errcode = 'P17IX';
    elsif gs.results_fingerprint is distinct from md5(public.results_archive()::text) then
      raise exception 'Results changed after the last export — export again, or reset with force'
        using errcode = 'P17IX';
    end if;
  end if;
  update public.game_state set game_start = null, ended_at = null where id = 1;
  delete from public.evidence_intents where true;
  if p_wipe then
    delete from public.vote_decisions;
    delete from public.bonus_awards where true;
    delete from public.bonus_votes where true;
    delete from public.media where true;
    delete from public.submissions where true;
    delete from public.narrator_posts where true;
  end if;
end;
$$;

revoke all on function public.results_archive()
  from public, anon, authenticated, service_role;
revoke all on function public.export_game_results(), public.acknowledge_game_results_export(text)
  from public, anon, authenticated;
grant execute on function public.export_game_results(), public.acknowledge_game_results_export(text)
  to service_role;
