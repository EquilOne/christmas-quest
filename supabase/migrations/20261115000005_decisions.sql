-- Decisions locked today (Linear P-1444): kid-mom pairing enforcement,
-- game_state table, realtime publication membership.

-- Kid-mom pairs from config/roster.js (KIDS). The DB cannot read JS config,
-- so the pairs are encoded here; keep in sync with roster.js.
create table public.kid_mom_pairs (
  kid text primary key references public.people (name) on delete cascade,
  mom text not null references public.people (name) on delete cascade
);

insert into public.kid_mom_pairs (kid, mom)
values
  ('Henzley Mae', 'Alli A.'),
  ('Josie Star', 'Lindsay A.')
on conflict (kid) do nothing;

alter table public.kid_mom_pairs enable row level security;
create policy "public read kid mom pairs" on public.kid_mom_pairs
  for select to anon using (true);

-- Invariant: a kid and her mom are always on the same team. The trigger makes
-- it true rather than rejecting: setting a team on one of the pair moves the
-- other onto it. Setting team_id to null while the partner still has a team is
-- rejected — the pair leaves together or not at all.
create function public.enforce_kid_mom_pairing()
returns trigger
language plpgsql
as $$
declare
  pair record;
  partner public.people;
begin
  -- Nested firings (the partner update below) must not cascade further; the
  -- top-level row already carries the target team.
  if pg_trigger_depth() > 1 then
    return new;
  end if;

  select * into pair from public.kid_mom_pairs where kid = new.name;
  if found then
    if new.team_id is null then
      select * into partner from public.people where name = pair.mom;
      if found and partner.team_id is not null then
        raise exception '% cannot leave her mom''s team', new.name;
      end if;
    else
      update public.people
        set team_id = new.team_id
        where name = pair.mom
          and team_id is distinct from new.team_id;
    end if;
    return new;
  end if;

  select * into pair from public.kid_mom_pairs where mom = new.name;
  if found then
    if new.team_id is null then
      select * into partner from public.people where name = pair.kid;
      if found and partner.team_id is not null then
        raise exception '% cannot leave her kid''s team', new.name;
      end if;
    else
      update public.people
        set team_id = new.team_id
        where name = pair.kid
          and team_id is distinct from new.team_id;
    end if;
  end if;

  return new;
end;
$$;

create trigger kid_mom_pairing
  before insert or update of team_id on public.people
  for each row
  execute function public.enforce_kid_mom_pairing();

-- Single-row game state: game clock + end timestamp. Public read; no anon
-- write policy — host starts/ends the game through the Edge Function with the
-- service-role key (same pattern as other host-only operations).
create table public.game_state (
  id int primary key default 1 check (id = 1),
  game_start timestamptz,
  ended_at timestamptz
);

insert into public.game_state (id) values (1) on conflict (id) do nothing;

alter table public.game_state enable row level security;
create policy "public read game state" on public.game_state
  for select to anon using (true);

-- Realtime for live feed/scoreboard/map. Re-runnable: adding a table that is
-- already a member raises duplicate_object, which we swallow.
do $$
declare
  t text;
begin
  foreach t in array array['submissions', 'media', 'bonus_awards', 'people', 'game_state'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception
      when duplicate_object then null;
    end;
  end loop;
end $$;
