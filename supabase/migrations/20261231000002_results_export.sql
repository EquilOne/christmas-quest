-- P-1526: results archive export (service role only).

create function public.export_game_results()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  gs public.game_state;
  stamp timestamptz;
begin
  select * into strict gs from public.game_state where id = 1 for update;
  stamp := clock_timestamp();
  update public.game_state set results_exported_at = stamp where id = 1;

  return jsonb_build_object(
    'schema_version', '1',
    'exported_at', stamp,
    'game', jsonb_build_object(
      'game_start', gs.game_start,
      'ended_at', gs.ended_at,
      'soft_limit_minutes', gs.soft_limit_minutes,
      'hard_limit_minutes', gs.hard_limit_minutes),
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
      select coalesce(jsonb_agg(to_jsonb(t) order by t.created_at, t.id), '[]'::jsonb)
      from public.tasks t),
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
      from public.vote_decisions d));
end;
$$;

revoke all on function public.export_game_results() from public, anon, authenticated;
grant execute on function public.export_game_results() to service_role;
