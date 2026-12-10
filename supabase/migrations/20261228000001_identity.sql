-- P-1517 identity rewrite. A person's identity is people.name_key (collate
-- "C", unique, derived by supabase/functions/_shared/person-name.ts) — the
-- database never folds, normalizes, or interprets names itself. Ballots and
-- evidence are bound to person_id once, immutably. Votes and joins run
-- through security-definer functions; anon holds only the public read set,
-- prepare_evidence, and nothing else.
--
-- Hosted databases are RECREATED, not upgraded: this migration truncates all
-- game data (fresh database is the only supported state) and rebuilds the
-- identity surfaces in place. No backward compatibility.
--
-- Seed = reset (P-1526): reset_game() at the bottom is the single seeding
-- entry point, and refuses to destroy an ended, unexported game unless
-- forced.
--
-- Trust boundary (accepted scope): the service_role key lives only in
-- server-side surfaces (edge functions, seeder) and those sessions are
-- TRUSTED — a hostile service_role SQL session is out of the threat model
-- for this family-party app. The identity locks below are invariant
-- enforcement (no path forgets them), not a defense against the trusted
-- role: any SQL session can mint its own app.person_rename marker, but
-- rename_person is the only sanctioned writer and it is host-code-gated.
--
-- "Ended" means ended_at IS NOT NULL (M:415): a game is over exactly when
-- the host pressed End — a later clock-reset or forced reset is a NEW game,
-- and the P17IX export guard keys on that column alone.

-- ---------------------------------------------------------------------------
-- (a) All game data goes. bug_reports is PRESERVED (its task_id/team_id FKs
--     are ON DELETE SET NULL, so a blanket TRUNCATE ... CASCADE of
--     tasks/teams would wipe it — rehearsal bug triage survives the reseed).
--     Tables whose FK graph closes inside this list are truncated; teams/
--     tasks (referenced by bug_reports) and people (referenced back by
--     teams.captain_person_id) are DELETEd in FK-safe order.
-- ---------------------------------------------------------------------------
truncate public.vote_decisions, public.bonus_awards, public.bonus_votes,
  public.media, public.submissions, public.evidence_intents,
  public.player_pairs, public.narrator_posts;

update public.teams set captain_person_id = null;
delete from public.people;
delete from public.tasks;
delete from public.teams;
delete from public.bonuses;
delete from public.categories;

-- ---------------------------------------------------------------------------
-- (b) people: name becomes a display label (1–40 characters, not unique);
--     name_key is the identity. enrollment_status and the plain-name unique
--     constraint are gone — fresh database, no upgrade path.
-- ---------------------------------------------------------------------------
alter table public.people
  drop constraint if exists people_name_key,
  drop column if exists enrollment_status,
  add column if not exists name_key text collate "C" not null,
  add column if not exists small_team boolean not null default false,
  add column if not exists created_at timestamptz not null default now(),
  add constraint people_name_key_unique unique (name_key),
  add constraint people_name_shape check (char_length(name) between 1 and 40);

-- ---------------------------------------------------------------------------
-- (c) Artifacts bind to person ids (tables are empty — NOT NULL is safe).
--     bonus_votes: voter_key (a re-resolved string) becomes voter_name, a
--     display snapshot; one ballot per person per bonus. evidence_intents:
--     team and person_name are gone — attribution is decided at LINK time:
--     the authoritative team, person id, and name are read from people when
--     the upload lands (a team move between prepare and link attributes the
--     submission to the team at link time).
-- ---------------------------------------------------------------------------
alter table public.submissions
  add column person_id uuid not null references public.people (id);

alter table public.bonus_votes
  drop constraint if exists bonus_votes_bonus_id_voter_key_key;
alter table public.bonus_votes
  rename column voter_key to voter_name;
alter table public.bonus_votes
  add column person_id uuid not null references public.people (id);

alter table public.bonus_votes
  add constraint bonus_votes_one_per_person unique (bonus_id, person_id);

-- A reservation is not an artifact: it dies with its person (and expires in
-- an hour anyway). Submissions and ballots are artifacts — no cascade, so a
-- person with evidence or votes cannot be deleted.
alter table public.evidence_intents
  drop column if exists team_id,
  drop column if exists person_name,
  add column person_id uuid not null references public.people (id) on delete cascade;

alter table public.game_state
  add column if not exists results_exported_at timestamptz;

-- ---------------------------------------------------------------------------
-- (d) The P-1516/P-1517 string-identity machinery is gone (also on branches
--     that never merged — if exists keeps this re-runnable against either
--     lineage). sync_category_sweep (20261222) auto-created a sweep bonus
--     for every category: sweep bonuses now come ONLY from the payload's
--     explicit bonus definitions (reset_game/host panel) — a payload that
--     omits them gets none. What stays: rename synchronization — a category
--     rename must carry its sweep bonuses' config.category along (tasks
--     follow via the FK's ON UPDATE CASCADE; without this a renamed category
--     sweeps zero, see 20261222's rename-sync half, minus auto-creation).
-- ---------------------------------------------------------------------------
drop trigger if exists bind_submission_person on public.submissions;
drop trigger if exists link_uploaded_evidence on storage.objects;
drop trigger if exists sync_category_sweep on public.categories;
drop function if exists public.bind_submission_person();
drop function if exists public.resolve_person(text);
drop function if exists public.find_active_player(text);
drop function if exists public.find_active_player(text, text);
drop function if exists public.register_pool_player(text);
drop function if exists public.register_pool_player(text, text);
drop function if exists public.register_pool_player(text, text, boolean);
drop function if exists public.fold_name(text);
drop function if exists public.sync_category_sweep();
drop function if exists public.cast_bonus_vote(uuid, uuid, text);
drop function if exists public.prepare_evidence(uuid, uuid, uuid, text, numeric, numeric);
drop function if exists public.link_uploaded_evidence();

-- Minimal category-rename sync: sweep bonuses key their category by NAME in
-- config (config->>'category', the only config field holding a category
-- name — vote bonuses hold task_id, first_team holds n/task_ids), so a
-- rename must rewrite matching configs. This does NOT create bonuses.
create function public.sync_category_rename()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  update public.bonuses
    set config = jsonb_set(config, '{category}', to_jsonb(new.name))
    where rule_type = 'sweep_category' and config->>'category' = old.name;
  return new;
end;
$$;

create trigger sync_category_rename
  after update of name on public.categories
  for each row
  execute function public.sync_category_rename();

-- ---------------------------------------------------------------------------
-- (e1) Identity locks.
--      guard_person_identity: id, name, and name_key are immutable through
--      ordinary writes — every role, service_role included. The only path is
--      rename_person(), which sets a transaction-scoped marker and refuses
--      once the clock has started (owner amendment #1: pre-game renames are
--      allowed, post-game renames are hard-blocked).
--      guard_artifact_person: a submission or ballot never re-binds to a
--      different person, for any role.
-- ---------------------------------------------------------------------------
create function public.guard_person_identity()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- The id never moves, any role.
  if new.id is distinct from old.id then
    raise exception 'Person id is immutable' using errcode = 'P17IM';
  end if;
  -- Name/key changes are sanctioned only by rename_person, which sets
  -- app.person_rename to THAT person's id: the marker authorizes exactly one
  -- row, not the table.
  if (new.name is distinct from old.name or new.name_key is distinct from old.name_key)
    and coalesce(current_setting('app.person_rename', true), '') is distinct from old.id::text then
    raise exception 'Person identity is immutable — use the host rename before the game starts'
      using errcode = 'P17IM';
  end if;
  return new;
end;
$$;

create trigger guard_person_identity
  before update on public.people
  for each row
  execute function public.guard_person_identity();

create function public.guard_artifact_person()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.person_id is distinct from old.person_id then
    raise exception 'Evidence and votes stay attributed to the person who created them'
      using errcode = 'P17IM';
  end if;
  return new;
end;
$$;

create trigger guard_artifact_person
  before update on public.submissions
  for each row
  execute function public.guard_artifact_person();

create trigger guard_artifact_person
  before update on public.bonus_votes
  for each row
  execute function public.guard_artifact_person();

-- The sanctioned rename path (host-op `rename-person`, host code required).
-- Name and key land atomically from the same shared normalization the client
-- used; a taken key surfaces as the unique violation (23505). The rename
-- marker is the TARGET person's id — the trigger requires an exact row match
-- and the marker is cleared immediately after the UPDATE, so no later
-- statement in this transaction can touch anyone else's identity. Setting
-- the marker directly is possible for any SQL session, but service_role
-- sessions are trusted (accepted scope above).
create function public.rename_person(p_id uuid, p_name text, p_name_key text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  started timestamptz;
begin
  if p_name is null or char_length(p_name) not between 1 and 40
    or p_name_key is null or char_length(p_name_key) not between 1 and 40 then
    raise exception 'Person name must be 1–40 characters';
  end if;
  select game_start into started from public.game_state where id = 1 for share;
  if started is not null then
    raise exception 'Names are locked once the game starts' using errcode = 'P17IM';
  end if;
  perform set_config('app.person_rename', p_id::text, true);
  update public.people set name = p_name, name_key = p_name_key where id = p_id;
  if not found then
    perform set_config('app.person_rename', '', true);
    raise exception 'Person not found' using errcode = 'P0002';
  end if;
  perform set_config('app.person_rename', '', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- (e2) join_person: atomic resume-or-create on the identity key. The caller
--      (host-op edge, service role) owns normalization — this validates the
--      shape without folding. Concurrent joins with the same key converge on
--      one row; the 31st join in a minute is refused.
-- ---------------------------------------------------------------------------
create function public.join_person(p_name text, p_name_key text)
returns table (person_id uuid, name text, team_id uuid, created boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_id uuid;
  existing public.people;
begin
  if p_name is null or char_length(p_name) not between 1 and 40
    or p_name_key is null or char_length(p_name_key) not between 1 and 40 then
    raise exception 'Name must be 1–40 characters';
  end if;
  if not public.consume_rate_limit('join', 30, 60) then
    raise exception 'Too many joins — try again in a minute' using errcode = 'P17RL';
  end if;
  insert into public.people (name, name_key) values (p_name, p_name_key)
    on conflict (name_key) do nothing
    returning people.id into new_id;
  if new_id is not null then
    return query select new_id, p_name, null::uuid, true;
  else
    select * into existing from public.people where name_key = p_name_key;
    if not found then
      raise exception 'Person not found' using errcode = 'P0002';
    end if;
    return query select existing.id, existing.name, existing.team_id, false;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- (e3) Votes: one ballot per person per bonus, cast by person id. Lock order
--      bonus → submission → person; voter_name is a display snapshot from
--      people.name and is never read back for identity.
-- ---------------------------------------------------------------------------
create function public.cast_bonus_vote(p_bonus uuid, p_submission uuid, p_person uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  b public.bonuses;
  s public.submissions;
  voter public.people;
begin
  select * into strict b from public.bonuses where id = p_bonus for share;
  if b.rule_type <> 'vote' or not b.active or b.config->>'judged' = 'true' then
    raise exception 'This bonus is not open for player votes';
  end if;
  select * into strict s from public.submissions where id = p_submission for share;
  if s.status <> 'approved' or s.task_id::text is distinct from b.config->>'task_id' then
    raise exception 'Choose an approved submission on the voting task';
  end if;
  select * into strict voter from public.people where id = p_person for share;
  if voter.team_id is null or voter.team_id = s.team_id then
    raise exception 'Voters must be on a different team from the submission';
  end if;
  insert into public.bonus_votes (bonus_id, submission_id, person_id, voter_name)
    values (b.id, s.id, voter.id, voter.name)
    on conflict (bonus_id, person_id) do update
      set submission_id = excluded.submission_id,
          voter_name = excluded.voter_name,
          created_at = now();
end;
$$;

-- close_vote tallies by person_id (the ballot's bound identity, never the
-- voter_name display snapshot); eligibility is re-checked against the voter's
-- CURRENT team and the submission's CURRENT status at tally time.
create or replace function public.close_vote(p_bonus uuid, p_round integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  gs public.game_state;
  b public.bonuses;
  win record;
  decision public.vote_decisions;
  award public.bonus_awards;
begin
  select * into strict gs from public.game_state where id = 1 for share;
  select * into strict b from public.bonuses where id = p_bonus for update;
  if b.rule_type <> 'vote' or b.config->>'judged' = 'true' then
    raise exception 'Only player voting can be closed';
  end if;
  if b.vote_round is distinct from p_round then
    raise exception 'Voting round changed — refresh before closing';
  end if;

  if b.active then
    select s.id as submission_id, s.team_id, count(*) as votes into win
    from public.bonus_votes v
      join public.submissions s on s.id = v.submission_id
      join public.people p on p.id = v.person_id
    where v.bonus_id = b.id and s.status = 'approved' and p.team_id <> s.team_id
      and s.task_id::text = b.config->>'task_id'
      and s.created_at < gs.game_start + make_interval(mins => gs.hard_limit_minutes)
      and (gs.ended_at is null or s.created_at <= gs.ended_at)
    group by s.id, s.team_id, s.created_at
    order by count(*) desc,
      case when b.config->>'tiebreak' = 'latest' then s.created_at end desc,
      s.created_at, s.id
    limit 1;

    update public.bonus_awards set superseded_at = clock_timestamp()
      where bonus_id = b.id and is_vote and superseded_at is null;
    if win.submission_id is not null then
      insert into public.bonus_awards(bonus_id, team_id, submission_id, awarded_at)
      values (b.id, win.team_id, win.submission_id, clock_timestamp()) returning * into award;
    end if;
    insert into public.vote_decisions(bonus_id, round, award_id, votes)
      values (b.id, p_round, award.id, coalesce(win.votes, 0)) returning * into decision;
    update public.bonuses set active = false where id = b.id;
  else
    select * into decision from public.vote_decisions where bonus_id = b.id and round = p_round;
    if not found then return jsonb_build_object('awarded', false, 'reason', 'already closed'); end if;
    select * into award from public.bonus_awards where id = decision.award_id;
  end if;

  if award.id is null then
    return jsonb_build_object('awarded', false, 'reason', 'no eligible votes');
  end if;
  return jsonb_build_object('awarded', true, 'submissionId', award.submission_id,
    'teamId', award.team_id, 'votes', decision.votes);
end;
$$;

-- ---------------------------------------------------------------------------
-- (e4) Evidence: anon reserves an upload slot by person id; the storage
--      webhook (the commit point) consumes the reservation and writes the
--      submission with the authoritative team/id/name read from people.
--      Client-input failures RETURN a status instead of raising, so the
--      rate-limit increment commits — invalid-input spam still burns the
--      caller's budget. Only server-internal failures raise.
-- ---------------------------------------------------------------------------
create function public.prepare_evidence(p_id uuid, p_task uuid, p_person uuid, p_lat numeric, p_lng numeric)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  intent public.evidence_intents;
begin
  -- Serialize against resets (and the upload webhook below): resets lock
  -- game_state FOR UPDATE before wiping reservations, so a prepare either
  -- commits before the reset (its reservation is deleted with the rest) or
  -- runs after it (its person is gone) — it can never straddle the wipe and
  -- leave an orphaned reservation in the next game.
  perform 1 from public.game_state where id = 1 for share;
  -- Expired reservations are swept at the write boundary — no scheduler.
  delete from public.evidence_intents where created_at < now() - interval '1 hour';
  if not public.consume_rate_limit('evidence-intent', 60, 60) then
    return 'rate_limited';
  end if;
  if exists (select 1 from public.submissions where id = p_id) then
    return 'already_submitted';
  end if;
  if not exists (select 1 from public.people where id = p_person and team_id is not null) then
    return 'no_team';
  end if;
  -- Validate the task before the insert: an FK raise would roll the
  -- rate-limit increment back (client-input failures must return instead).
  if not exists (select 1 from public.tasks where id = p_task) then
    return 'invalid_task';
  end if;
  insert into public.evidence_intents (id, task_id, person_id, lat, lng)
    values (p_id, p_task, p_person, p_lat, p_lng)
    on conflict (id) do nothing;
  if found then
    -- Fresh reservation. A concurrent upload with the same id may have just
    -- committed the submission between our exists-check and this insert (the
    -- insert waits out the webhook's row lock, the reservation is gone, and
    -- the row is re-created here) — recheck and discard, so submissions=1 +
    -- intents=1 can never persist for a completed id.
    if exists (select 1 from public.submissions where id = p_id) then
      delete from public.evidence_intents where id = p_id;
      return 'already_submitted';
    end if;
    return 'ok';
  end if;
  select * into strict intent from public.evidence_intents where id = p_id;
  -- Same person reserving the same slot is an idempotent retry; anything
  -- else already owns the slot.
  if intent.person_id = p_person and intent.task_id = p_task then
    return 'ok';
  end if;
  return 'slot_used';
end;
$$;

create function public.link_uploaded_evidence()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  intent public.evidence_intents;
  person_id uuid;
  person_team uuid;
  person_name text;
begin
  -- Same reset serialization as prepare_evidence: hold a share lock on the
  -- clock so a reset waits for this commit (its wipe then removes the
  -- submission and media) or runs before it (the admission trigger then
  -- rejects the upload against the cleared clock). The commit point of the
  -- evidence flow must not straddle a reset either.
  perform 1 from public.game_state where id = 1 for share;
  delete from public.evidence_intents
    where id = split_part(new.name, '/', 2)::uuid
    returning * into intent;
  if intent.id is null then
    raise exception 'Upload has no reservation — retry';
  end if;
  if intent.created_at < now() - interval '1 hour' then
    raise exception 'Upload expired — retry';
  end if;
  select p.id, p.team_id, p.name
    into person_id, person_team, person_name
    from public.people p
    where p.id = intent.person_id;
  if person_id is null or person_team is null then
    raise exception 'Join a team before submitting — upload again after re-joining';
  end if;
  insert into public.submissions (id, task_id, team_id, person_id, person_name, lat, lng)
    values (intent.id, intent.task_id, person_team, person_id, person_name, intent.lat, intent.lng);
  insert into public.media (submission_id, type, storage_path)
    values (intent.id, case new.bucket_id when 'media' then 'video' else 'image' end, new.name);
  return new;
end;
$$;

create trigger link_uploaded_evidence
  after insert on storage.objects
  for each row
  when (new.bucket_id in ('images', 'media') and new.name like 'evidence/%')
  execute function public.link_uploaded_evidence();

-- ---------------------------------------------------------------------------
-- (e5) reset_game(p_setup, p_force): seed = reset. One transaction: the
--      export guard (P-1526), the wipe, and the rebuild of
--      teams/categories/tasks/bonuses from the payload. People are never
--      seeded — players join themselves. bonus.config.taskTitle resolves to
--      task_id inside SQL. Sweep bonuses are created ONLY from the payload's
--      explicit bonus definitions — a payload that omits them gets none (the
--      auto-generating sync_category_sweep trigger is dropped above).
-- ---------------------------------------------------------------------------
create function public.reset_game(p_setup jsonb, p_force boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  gs public.game_state;
  bad_titles text;
  bonus jsonb;
  task_id uuid;
  cfg jsonb;
begin
  select * into strict gs from public.game_state where id = 1 for update;
  -- FOR UPDATE here is the EXCLUSIVE side of the reset/prepare handshake:
  -- prepares and the upload webhook hold FOR SHARE on this row, so they
  -- either commit before this wipe (their rows go with it) or run after it
  -- (prepare finds no person; the webhook's admission trigger rejects
  -- against the cleared clock) — never straddle it.
  if gs.ended_at is not null and p_force is not true
    and (gs.results_exported_at is null or gs.results_exported_at < gs.ended_at) then
    raise exception 'Results were not exported after the game ended — export first, or call reset with force'
      using errcode = 'P17IX';
  end if;

  -- FK-safe wipe (same shape as section (a)): an explicit null of the
  -- captains clears the only people back-reference, and the ordered DELETEs
  -- let bug_reports survive (task_id/team_id land on SET NULL).
  truncate public.vote_decisions, public.bonus_awards, public.bonus_votes,
    public.media, public.submissions, public.evidence_intents,
    public.player_pairs, public.narrator_posts;
  update public.teams set captain_person_id = null;
  delete from public.people;
  delete from public.tasks;
  delete from public.teams;
  delete from public.bonuses;
  delete from public.categories;

  if jsonb_typeof(p_setup->'categories') = 'array' then
    insert into public.categories (name, display_order)
    select value #>> '{}', ord
    from jsonb_array_elements(p_setup->'categories') with ordinality as c(value, ord);
  end if;

  if jsonb_typeof(p_setup->'teams') = 'array' then
    insert into public.teams (join_code, color, name)
    select t->>'join_code', coalesce(t->>'color', '#374151'), nullif(t->>'name', '')
    from jsonb_array_elements(p_setup->'teams') as t;
  end if;

  if jsonb_typeof(p_setup->'tasks') = 'array' then
    select string_agg(t->>'title', ', ') into bad_titles
    from jsonb_array_elements(p_setup->'tasks') as t
    where not exists (select 1 from public.categories where name = t->>'category');
    if bad_titles is not null then
      raise exception 'Task references an unknown category'
        using errcode = '23503',
          detail = 'Tasks: ' || bad_titles,
          hint = 'Add the category to the payload''s categories array first.';
    end if;
    insert into public.tasks (title, description, category, difficulty, points, lat, lng)
    select t->>'title', coalesce(t->>'description', ''), t->>'category', t->>'difficulty',
      (t->>'points')::int, nullif(t->>'lat', '')::numeric, nullif(t->>'lng', '')::numeric
    from jsonb_array_elements(p_setup->'tasks') as t;
  end if;

  if jsonb_typeof(p_setup->'bonuses') = 'array' then
    for bonus in select * from jsonb_array_elements(p_setup->'bonuses') loop
      cfg := coalesce(bonus->'config', '{}'::jsonb) - 'taskTitle';
      if bonus->>'ruleType' = 'vote' then
        if jsonb_typeof(bonus->'config'->'taskTitle') <> 'string' then
          raise exception 'Vote bonus must reference a task via config.taskTitle'
            using detail = 'Bonus: ' || (bonus->>'name');
        end if;
        select id into task_id from public.tasks where title = bonus->'config'->>'taskTitle';
        if task_id is null then
          raise exception 'Vote bonus references an unknown taskTitle'
            using errcode = '23503',
              detail = 'Bonus: ' || (bonus->>'name')
                  || ' — taskTitle: ' || (bonus->'config'->>'taskTitle');
        end if;
        cfg := jsonb_set(cfg, '{task_id}', to_jsonb(task_id));
      end if;
      insert into public.bonuses (name, description, points, rule_type, config)
      values (bonus->>'name', coalesce(bonus->>'description', ''), (bonus->>'points')::int,
        bonus->>'ruleType', cfg);
    end loop;
  end if;

  update public.game_state set
    game_start = null,
    ended_at = null,
    soft_limit_minutes = 60,
    hard_limit_minutes = 90,
    results_exported_at = null
  where id = 1;

  return jsonb_build_object(
    'teams', (select count(*) from public.teams),
    'categories', (select count(*) from public.categories),
    'tasks', (select count(*) from public.tasks),
    'bonuses', (select count(*) from public.bonuses));
end;
$$;

-- ---------------------------------------------------------------------------
-- (e6) host_clock_reset(p_wipe, p_force): the host-op `clock-reset` path.
--      The P17IX export guard holds on EVERY reset path — an ended,
--      unexported game refuses to reset unless forced — and pending evidence
--      reservations are invalidated in the SAME transaction, so a prior-game
--      reservation can never produce a new-game submission. Setup data
--      (teams/roster/tasks/bonuses) is never touched; p_wipe also deletes
--      per-game scoring data (uploaded storage blobs stay but orphan).
-- ---------------------------------------------------------------------------
create function public.host_clock_reset(p_wipe boolean, p_force boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  gs public.game_state;
begin
  -- FOR UPDATE = the exclusive side of the reset/prepare handshake (see
  -- prepare_evidence): in-flight prepares and uploads commit first (their
  -- rows are wiped below) or run after (no person / admission rejects).
  select * into strict gs from public.game_state where id = 1 for update;
  if gs.game_start is null then
    raise exception 'No game to reset — the clock is already cleared';
  end if;
  if gs.ended_at is not null and p_force is not true
    and (gs.results_exported_at is null or gs.results_exported_at < gs.ended_at) then
    raise exception 'Results were not exported after the game ended — export first, or reset with force'
      using errcode = 'P17IX';
  end if;
  update public.game_state set game_start = null, ended_at = null where id = 1;
  delete from public.evidence_intents;
  if p_wipe then
    delete from public.vote_decisions;
    delete from public.bonus_awards;
    delete from public.bonus_votes;
    delete from public.media;
    delete from public.submissions;
    delete from public.narrator_posts;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- (e7) Pairing propagation fires only when a statement actually changed
--      team_id: a name-only rename (rename_person) must never drag a paired
--      partner onto the renamed person's team. Transition tables cannot take
--      column-list triggers, so the column guard lives in the function —
--      UPDATE triggers declare old_rows and the function exits when no
--      row's team_id moved.
-- ---------------------------------------------------------------------------
drop trigger if exists player_pairing_insert on public.people;
drop trigger if exists player_pairing_update on public.people;
drop function if exists public.propagate_player_pairing();

create or replace function public.propagate_player_pairing()
returns trigger
language plpgsql
as $$
declare
  conflict uuid;
begin
  -- The propagation UPDATE below re-fires this trigger; skip nested runs.
  if pg_trigger_depth() > 1 then
    return null;
  end if;

  if tg_op = 'UPDATE' then
    if not exists (
      select 1 from old_rows o join new_rows n on n.id = o.id
        where n.team_id is distinct from o.team_id
    ) then
      return null;
    end if;
  end if;

  -- Every person connected through player_pairs to a changed row, with that
  -- row's new team as the target. The recursive union walks the full graph
  -- (A–B–C chains included) in one pass.
  create temp table _pair_targets on commit drop as
  with recursive comp as (
    select s.id as pid, s.team_id as target
    from new_rows s
    union
    select case when pp.person_a = c.pid then pp.person_b else pp.person_a end,
           c.target
    from comp c
    join public.player_pairs pp on pp.person_a = c.pid or pp.person_b = c.pid
  )
  select distinct pid, target from comp;

  -- A person reachable from two changed rows with different target teams is
  -- ambiguous — reject instead of picking a winner silently.
  select pid into conflict
  from _pair_targets
  group by pid
  having count(*) > 1
  limit 1;
  if conflict is not null then
    drop table _pair_targets;
    raise exception 'Paired people were moved to conflicting teams in one statement';
  end if;

  update public.people p
  set team_id = t.target
  from _pair_targets t
  where p.id = t.pid
    and p.team_id is distinct from t.target;

  drop table _pair_targets;
  return null;
end;
$$;

create trigger player_pairing_insert
  after insert on public.people
  referencing new table as new_rows
  for each statement
  execute function public.propagate_player_pairing();

create trigger player_pairing_update
  after update on public.people
  referencing old table as old_rows new table as new_rows
  for each statement
  execute function public.propagate_player_pairing();

-- ---------------------------------------------------------------------------
-- (f) The Data API surface is exactly the public read set + two anon
--     entry points (prepare_evidence); everything else runs as service_role
--     through host-op or the seeder.
-- ---------------------------------------------------------------------------
-- Dead player-write policies (their grants are revoked below) go too —
-- submissions/media inserts happen only through the storage webhook, which
-- runs security-definer.
drop policy if exists "anon insert submissions" on public.submissions;
drop policy if exists "anon insert media" on public.media;

do $$
declare
  t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format(
      'revoke insert, update, delete, truncate, references, trigger on public.%I from anon, authenticated, public',
      t);
  end loop;
end $$;

-- PUBLIC inherits privileges by default on function EXECUTE and can hold
-- table grants from older migrations — revoke it alongside the roles.
revoke all on public.rate_limit from anon, authenticated, public;

grant select on
  public.teams, public.people, public.tasks, public.submissions, public.media,
  public.bonuses, public.bonus_awards, public.bonus_votes, public.game_state,
  public.categories, public.player_pairs, public.narrator_posts
  to anon;

revoke all on function public.prepare_evidence(uuid, uuid, uuid, numeric, numeric)
  from public, authenticated;
grant execute on function public.prepare_evidence(uuid, uuid, uuid, numeric, numeric) to anon;

revoke all on function
  public.join_person(text, text),
  public.cast_bonus_vote(uuid, uuid, uuid),
  public.close_vote(uuid, integer),
  public.reset_game(jsonb, boolean),
  public.host_clock_reset(boolean, boolean),
  public.rename_person(uuid, text, text),
  public.consume_rate_limit(text, int, int)
  from public, anon, authenticated;
grant execute on function
  public.join_person(text, text),
  public.cast_bonus_vote(uuid, uuid, uuid),
  public.close_vote(uuid, integer),
  public.reset_game(jsonb, boolean),
  public.host_clock_reset(boolean, boolean),
  public.rename_person(uuid, text, text),
  public.consume_rate_limit(text, int, int)
  to service_role;

-- ---------------------------------------------------------------------------
-- (g) allow_free_names is gone — joining is free-name by design.
-- ---------------------------------------------------------------------------
alter table public.game_state drop column if exists allow_free_names;
