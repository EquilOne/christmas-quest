-- P-1518 cutover: the join screen is the game welcome — players join by
-- name through join_person and wait in the pool until the host draft seats
-- them. Mom/kid pairing is gone by owner decision (kids join like everyone;
-- no team codes at join). This drops the pairing machinery: the player_pairs
-- table, its propagation triggers on people.team_id, and the recursive
-- propagation function.
--
-- teams.join_code stays (host setup data), but nothing at join reads it:
-- claim-player and the pair actions are removed from host-op in this lane
-- and seating happens through people.team_id set by the draft.
drop table if exists public.player_pairs;

drop trigger if exists player_pairing_insert on public.people;
drop trigger if exists player_pairing_update on public.people;
-- 20261219000001 created this alongside its (since-dropped) trigger; it
-- references the dropped table, so it goes too.
drop function if exists public.enforce_player_pairing();
drop function if exists public.propagate_player_pairing();
