-- Bonuses join the realtime publication so bonus rows added mid-game (host
-- panel) and vote open/close toggles invalidate every client's live scoreboard.
-- Re-runnable: duplicate membership raises duplicate_object, swallowed.
do $$
begin
  begin
    alter publication supabase_realtime add table public.bonuses;
  exception
    when duplicate_object then null;
  end;
end $$;
