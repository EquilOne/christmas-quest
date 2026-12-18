do $$
declare
  def text := pg_get_functiondef('public.reset_game(jsonb, boolean)'::regprocedure);
  anchor constant text := '  -- The full reseed is the sanctioned way';
begin
  if strpos(def, anchor) = 0 then
    raise exception 'reset_game: team count validation anchor drifted';
  end if;

  execute replace(def, anchor, $patch$
  if (case when jsonb_typeof(p_setup->'teams') = 'array'
    then jsonb_array_length(p_setup->'teams') < 2
    else true end) then
    raise exception 'Game setup must include at least 2 teams' using errcode = '22023';
  end if;

$patch$ || anchor);
end $$;
