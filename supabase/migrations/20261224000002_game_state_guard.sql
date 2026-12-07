-- P-1503 review F6: the game_state row must never be deleted. A
-- delete-and-reinsert would reset game_start to null and bypass the
-- time-limit lock; the row is seeded once (id = 1) and updated in place.
create function public.protect_game_state_row()
returns trigger
language plpgsql
as $$
begin
  raise exception 'The game_state row cannot be deleted';
end;
$$;

create trigger protect_game_state_row_delete
  before delete on public.game_state
  for each row
  execute function public.protect_game_state_row();

create trigger protect_game_state_row_truncate
  before truncate on public.game_state
  for each statement
  execute function public.protect_game_state_row();
