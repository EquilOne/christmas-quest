-- Configurable setup (Linear P-1452): the game definition becomes runtime data
-- managed by the host. Categories become a table (tasks reference them by FK),
-- kid_mom_pairs generalizes to player_pairs, and game_state gains the
-- allow_free_names host setting. No geo-fence anywhere; lat/lng stays
-- display-only.

-- ---------------------------------------------------------------------------
-- Categories: host-managed task groupings. The three hardcoded categories
-- (fetch/landmark/action) migrate into rows; tasks keep a text category
-- column but it is now an FK to categories(name) — ON UPDATE CASCADE so a
-- host rename propagates to tasks, ON DELETE RESTRICT so categories in use
-- cannot be deleted.
-- ---------------------------------------------------------------------------
create table public.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  display_order int not null default 0
);

insert into public.categories (name, display_order)
values ('fetch', 1), ('landmark', 2), ('action', 3)
on conflict (name) do nothing;

alter table public.categories enable row level security;
create policy "public read categories" on public.categories
  for select to anon using (true);

-- The existing tasks.category text column becomes an FK to categories(name):
-- ON UPDATE CASCADE so a host rename propagates to tasks, ON DELETE RESTRICT
-- so categories in use cannot be deleted.
alter table public.tasks drop constraint tasks_category_check;
alter table public.tasks
  add constraint tasks_category_fkey
  foreign key (category) references public.categories (name)
  on update cascade on delete restrict;

-- ---------------------------------------------------------------------------
-- player_pairs: generalizes kid_mom_pairs. Two people who must share a team —
-- the kid-mom case is just a labeled instance. References people(id) so host
-- renames never break pairs. Same trigger semantics as before: setting a team
-- on one member moves the partner onto it; clearing one clears both.
-- ---------------------------------------------------------------------------
create table public.player_pairs (
  id uuid primary key default gen_random_uuid(),
  person_a uuid not null references public.people (id) on delete cascade,
  person_b uuid not null references public.people (id) on delete cascade,
  label text,
  created_at timestamptz not null default now()
);

insert into public.player_pairs (person_a, person_b, label)
select kid.id, mom.id, 'kid–mom'
from public.kid_mom_pairs km
join public.people kid on kid.name = km.kid
join public.people mom on mom.name = km.mom;

drop table public.kid_mom_pairs;

alter table public.player_pairs enable row level security;
create policy "public read player pairs" on public.player_pairs
  for select to anon using (true);

drop trigger kid_mom_pairing on public.people;
drop function public.enforce_kid_mom_pairing();

create function public.enforce_player_pairing()
returns trigger
language plpgsql
as $$
declare
  partner record;
begin
  -- Nested firings (the partner update below) must not cascade further; the
  -- top-level row already carries the target team.
  if pg_trigger_depth() > 1 then
    return new;
  end if;

  for partner in
    select person_b as pid from public.player_pairs where person_a = new.id
    union
    select person_a from public.player_pairs where person_b = new.id
  loop
    update public.people
      set team_id = new.team_id
      where id = partner.pid
        and team_id is distinct from new.team_id;
  end loop;

  return new;
end;
$$;

create trigger player_pairing
  before insert or update of team_id on public.people
  for each row
  execute function public.enforce_player_pairing();

-- ---------------------------------------------------------------------------
-- Host setting: when true the join screen accepts names not on the roster.
-- Rows are created through the Edge Function (service-role path) — anon has
-- no INSERT on people by design.
-- ---------------------------------------------------------------------------
alter table public.game_state
  add column allow_free_names boolean not null default false;

-- Categories and pairs feed the join screen / task list live; add both to the
-- realtime publication. Re-runnable: duplicate membership is swallowed.
do $$
declare
  t text;
begin
  foreach t in array array['categories', 'player_pairs'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception
      when duplicate_object then null;
    end;
  end loop;
end $$;
