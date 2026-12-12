-- Full game reset from the STORED setup.
--
-- The host panel's single "Reset game" control used to mean "clear the clock"
-- (host_clock_reset): draft_state stayed at offers/complete, team names,
-- colors, and mascots survived, seats survived, and a new joiner landed in a
-- closed onboarding instead of trivia. The owner's decision: reset returns the
-- game to its seeded start, and the seed payloads are the source of truth.
--
-- reset_game(p_setup, p_force) already wipes and rebuilds teams/people/
-- categories/tasks/bonuses and clears the clock and the whole onboarding
-- chain; reset_trivia(p_questions) rebuilds the question cycle. Neither
-- persisted its payload, so this migration adds the missing snapshot:
--
--   public.game_setup — the singleton (id = 1) holding the last successful
--   seed payloads: the full game definition (with resolved mascot_key values)
--   and the trivia question set. Written only by store_setup (the seed
--   scripts), read only inside reset_stored_game.
--
--   public.store_setup(p_game, p_trivia = null) — the snapshot writer. The
--   game payload is required to CREATE the singleton; a null game preserves
--   the stored one, and a null trivia preserves the stored questions (that is
--   how scripts/seed-trivia.mjs reseeds trivia without dropping the game).
--
--   public.reset_stored_game(p_force = false) — one transaction: the P-1526
--   export guard and full rebuild via reset_game, then reset_trivia when a
--   trivia payload was stored. A trivia failure rolls the whole reset back.
--
-- The snapshot is populated by the seed scripts (scripts/seed-game.mjs and
-- scripts/seed-trivia.mjs call store_setup through PostgREST).

create table if not exists public.game_setup (
  id int primary key default 1 check (id = 1),
  game jsonb not null,
  trivia jsonb,
  updated_at timestamptz not null default now()
);

-- No client read or write path: the snapshot is seed data, served only through
-- the functions below. RLS is on as the belt to the revoke's braces.
alter table public.game_setup enable row level security;

revoke all on public.game_setup from public, anon, authenticated;

comment on table public.game_setup is
  'Last successful seed payloads (game + trivia); the source of truth for reset_stored_game (P-1526 follow-up).';

-- ---------------------------------------------------------------------------
-- store_setup: upsert the singleton snapshot. phone-free of client concerns;
-- the seed scripts hold the service-role key.
-- ---------------------------------------------------------------------------
create or replace function public.store_setup(p_game jsonb, p_trivia jsonb default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  has_row boolean;
begin
  if p_game is not null and jsonb_typeof(p_game) is distinct from 'object' then
    raise exception 'store_setup: the game payload must be a JSON object';
  end if;
  if p_trivia is not null and p_trivia <> 'null'::jsonb
    and jsonb_typeof(p_trivia) is distinct from 'object' then
    raise exception 'store_setup: the trivia payload must be a JSON object';
  end if;

  select exists (select 1 from public.game_setup where id = 1) into has_row;

  if not has_row then
    if p_game is null then
      raise exception 'store_setup: the game payload is required to create the setup snapshot'
        using hint = 'Run scripts/seed-game.mjs first; seed-trivia.mjs only replaces the trivia payload.';
    end if;
    insert into public.game_setup (id, game, trivia)
    values (1, p_game, nullif(p_trivia, 'null'::jsonb));
  else
    update public.game_setup set
      game = coalesce(p_game, game),
      trivia = coalesce(nullif(p_trivia, 'null'::jsonb), trivia),
      updated_at = now()
    where id = 1;
  end if;

  return jsonb_build_object('stored', true);
end;
$$;

revoke all on function public.store_setup(jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.store_setup(jsonb, jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- reset_stored_game: the full reset the host panel's one button performs.
-- reset_game owns the P-1526 export guard (P17IX) and every wipe; this only
-- reads the snapshot and chains reset_trivia inside the same transaction, so
-- an invalid stored trivia rolls the whole reset back.
-- ---------------------------------------------------------------------------
create or replace function public.reset_stored_game(p_force boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  snap public.game_setup;
  summary jsonb;
  phase text;
begin
  select * into snap from public.game_setup where id = 1;
  if not found then
    raise exception 'No stored setup — run scripts/seed-game.mjs and scripts/seed-trivia.mjs'
      using errcode = 'P0002';
  end if;

  summary := public.reset_game(snap.game, p_force);

  if snap.trivia is not null then
    summary := summary || jsonb_build_object(
      'trivia', (public.reset_trivia(snap.trivia) ->> 'questions')::int);
  else
    summary := summary || jsonb_build_object('trivia', 0);
  end if;

  select ds.phase into phase from public.draft_state ds order by ds.cycle desc limit 1;

  return summary || jsonb_build_object('phase', coalesce(phase, 'none'));
end;
$$;

revoke all on function public.reset_stored_game(boolean) from public, anon, authenticated;
grant execute on function public.reset_stored_game(boolean) to service_role;
