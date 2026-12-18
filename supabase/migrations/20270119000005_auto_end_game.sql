do $$
declare
  def text := pg_get_functiondef('public.refresh_game_notifications()'::regprocedure);
  lock_anchor constant text := '  select * into gs from public.game_state where id = 1 for share;';
  hard_notice constant text := $notice$    if observed_at >= hard_at then
      perform public.queue_game_end_notification();
    end if;
$notice$;
begin
  if strpos(def, lock_anchor) = 0 or strpos(def, hard_notice) = 0 then
    raise exception 'Auto-end: refresh_game_notifications definition drifted';
  end if;

  def := replace(def, hard_notice, '');
  execute replace(def, lock_anchor, $patch$
  if current_setting('role') = 'service_role' then
    update public.game_state
      set ended_at = game_start + make_interval(mins => hard_limit_minutes)
      where id = 1
        and ended_at is null
        and game_start is not null
        and not test_mode
        and observed_at >= game_start + make_interval(mins => hard_limit_minutes);
  end if;
  select * into gs from public.game_state where id = 1 for share;$patch$);
end;
$$;
