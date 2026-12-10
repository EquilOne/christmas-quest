-- P-1512: check-in map pills label teams and tasks live.
do $$
declare
  t text;
begin
  foreach t in array array['teams', 'tasks'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception
      when duplicate_object then null;
    end;
  end loop;
end $$;
