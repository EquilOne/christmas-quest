-- Issue #17: hosted Supabase preloads pg_safeupdate, which rejects a DELETE
-- without a WHERE clause ("DELETE requires a WHERE clause"). Both reset
-- functions carried bare `delete from public.vote_decisions;` (plus the
-- engagement tables host_clock_reset gained in 20270102000001), so the whole
-- reset transaction aborted on the hosted database and neither path did
-- anything. Local PG does not enforce the rule, which is why the suite stayed
-- green — the guard below is the regression protection, not a test.
--
-- Patch the CURRENT definitions with string surgery (pg_get_functiondef), same
-- pattern as the P-1514 engagement patch: a stale copy here would silently
-- drop the P-1526 guard or the P-1527 start-marker clear. `where true` keeps
-- the intent (delete every row) so the hosted guard is satisfied. Idempotent:
-- a second run finds no bare delete and re-executes the same definition.
do $$
declare
  fns constant text[] := array[
    'public.host_clock_reset(boolean, boolean)',
    'public.host_game_restart(boolean, numeric, numeric, numeric, integer, integer, integer)'];
  tables constant text[] := array['vote_decisions', 'submission_reactions', 'submission_comments'];
  def text;
  fn text;
  t text;
  bare text;
begin
  foreach fn in array fns loop
    if to_regprocedure(fn) is null then
      continue;
    end if;
    def := pg_get_functiondef(fn::regprocedure);
    foreach t in array tables loop
      bare := format('delete from public.%s;', t);
      def := replace(def, bare, format('delete from public.%s where true;', t));
    end loop;
    foreach t in array tables loop
      if strpos(def, format('delete from public.%s;', t)) > 0 then
        raise exception 'Issue #17: % still holds a bare "delete from public.%s;" — the hosted delete guard aborts the whole reset', fn, t;
      end if;
    end loop;
    execute def;
  end loop;
end $$;
