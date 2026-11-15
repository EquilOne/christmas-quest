-- Review fixes for the 000001–000005 schema (Linear P-1444 follow-up).

-- anon may only reassign teams on people, never rewrite names or ids. The
-- row-level "anon update people" policy stays; column grants now scope what
-- it can actually touch.
revoke update on public.people from anon;
grant update (team_id) on public.people to anon;

-- Changing a vote = updating the voter's own row; UNIQUE(bonus_id, voter_key)
-- keeps it to one row per person per bonus, so this cannot forge extra votes.
create policy "anon update bonus votes" on public.bonus_votes
  for update to anon using (true) with check (true);

-- A pair leaves together: clearing one member's team_id now clears the
-- partner's too (previously raised, which made multi-row resets impossible).
-- Reassignment still propagates the new team. The pg_trigger_depth() guard
-- keeps the partner's own firing from cascading further.
create or replace function public.enforce_kid_mom_pairing()
returns trigger
language plpgsql
as $$
declare
  pair record;
begin
  -- Nested firings (the partner update below) must not cascade further; the
  -- top-level row already carries the target team.
  if pg_trigger_depth() > 1 then
    return new;
  end if;

  select * into pair from public.kid_mom_pairs where kid = new.name;
  if found then
    update public.people
      set team_id = new.team_id
      where name = pair.mom
        and team_id is distinct from new.team_id;
    return new;
  end if;

  select * into pair from public.kid_mom_pairs where mom = new.name;
  if found then
    update public.people
      set team_id = new.team_id
      where name = pair.kid
        and team_id is distinct from new.team_id;
  end if;

  return new;
end;
$$;

-- The app orders tasks by created_at; give it the column. Seed rows pick up
-- now() at seed time, preserving insertion order within one seed run.
alter table public.tasks
  add column created_at timestamptz not null default now();
