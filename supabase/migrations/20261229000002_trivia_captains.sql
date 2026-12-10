-- P-1519: trivia scoring and timed captain offers, all server-side.
--
-- The onboarding chain (P-1516 design): everyone answers one 8-question
-- trivia round; the host closes it; the SQL engine ranks deterministically
-- (score desc, elapsed asc, submitted asc, person_id) and rolls 30-second
-- captain offers to the top candidates. Accepting seats the captain on a
-- captainless team; passing or expiring rolls the offer to the next
-- candidate. When every team has a captain the phase advances to 'draft'
-- and draft_order is materialized in captain-rank order for the snake draft
-- (P-1520 consumes all of this).
--
-- NO SCHEDULER (owner constraint): offer expiry is LAZY. advance_offers()
-- expires overdue pendings and issues the next ranked candidates, and it
-- runs at the top of every onboarding read/write (get_onboarding_state,
-- respond_captain_offer, close_trivia, issue/expire) — any poll advances
-- the chain. Someone always has the app open at a party.
--
-- Trust shape (unchanged, P-1517): player actions run as service_role
-- through host-op (`trivia-questions`, `submit-trivia`,
-- `respond-captain-offer` — no host code); host actions carry the host
-- code (`start-trivia`, `close-trivia`, `issue-captain-offers`,
-- `expire-captain-offers`). Anon keeps the public read set only. The
-- answer key NEVER leaves SQL: RLS deny-all, no anon grant, not in the
-- realtime publication, never returned by any function.
--
-- Cycle model: one trivia round per seed. reset_trivia() seeds exactly 8
-- questions (cycle 1) and wipes the whole onboarding chain; start_trivia()
-- refuses a second cycle — re-running onboarding means re-seeding
-- (seed = reset). The cycle column keeps attempts/offers scoped per round.

-- ---------------------------------------------------------------------------
-- (a) Tables.
-- ---------------------------------------------------------------------------
create table public.trivia_questions (
  id uuid primary key default gen_random_uuid(),
  cycle int not null check (cycle >= 1),
  ordinal int not null,
  prompt text not null,
  options jsonb not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (cycle, ordinal)
);

-- PRIVATE: the correct option text per question. Deny-all RLS below, no
-- anon grant, never published, never returned.
create table public.trivia_answer_key (
  question_id uuid primary key references public.trivia_questions (id) on delete cascade,
  correct_option text not null
);

create table public.trivia_attempts (
  id uuid primary key default gen_random_uuid(),
  cycle int not null check (cycle >= 1),
  person_id uuid not null references public.people (id) on delete cascade,
  started_at timestamptz not null default now(),
  submitted_at timestamptz,
  answers jsonb,
  score int,
  elapsed_ms bigint,
  rank int,
  unique (cycle, person_id),
  -- one submission: every submitted column is set together or not at all
  check ((answers is null) = (submitted_at is null)),
  check ((score is null) = (submitted_at is null)),
  check ((elapsed_ms is null) = (submitted_at is null)),
  check (score is null or score >= 0),
  check (rank is null or rank >= 1)
);

-- Ranking is deterministic and therefore unique per cycle (ties fall
-- through to person_id) — the partial unique index pins that.
create unique index trivia_attempts_cycle_rank
  on public.trivia_attempts (cycle, rank) where rank is not null;

create table public.draft_state (
  cycle int primary key check (cycle >= 1),
  phase text not null default 'idle'
    check (phase in ('idle', 'offers', 'draft', 'complete')),
  team_count int not null check (team_count between 1 and 64),
  current_pick_index int not null default 0 check (current_pick_index >= 0),
  version bigint not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.draft_order (
  cycle int not null,
  team_id uuid not null references public.teams (id) on delete cascade,
  ordinal int not null check (ordinal >= 1),
  primary key (cycle, team_id),
  unique (cycle, ordinal)
);

create table public.captain_offers (
  id uuid primary key default gen_random_uuid(),
  cycle int not null check (cycle >= 1),
  person_id uuid not null references public.people (id) on delete cascade,
  rank int not null check (rank >= 1),
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'passed', 'expired')),
  offered_at timestamptz not null default now(),
  expires_at timestamptz not null,
  team_id uuid references public.teams (id) on delete set null,
  -- one offer per person per cycle: passed/expired candidates are never
  -- re-offered (the chain moves on to the next ranked person)
  unique (cycle, person_id)
);

create unique index captain_offers_one_captain_per_team
  on public.captain_offers (cycle, team_id) where status = 'accepted';

create index captain_offers_pending
  on public.captain_offers (cycle, status) where status = 'pending';

create table public.draft_log (
  cycle int not null,
  seq bigint not null,
  team_id uuid references public.teams (id) on delete set null,
  person_id uuid references public.people (id) on delete set null,
  action text not null check (action in ('pick', 'skip', 'auto')),
  actor text not null,
  created_at timestamptz not null default now(),
  primary key (cycle, seq)
);

-- ---------------------------------------------------------------------------
-- (b) Guards: question shape (row) and exactly-8-active-per-cycle
--     (statement, insert/update + delete sides).
-- ---------------------------------------------------------------------------
create function public.validate_trivia_question()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  opt text;
  seen text[] := '{}';
begin
  if char_length(new.prompt) not between 1 and 200 then
    raise exception 'Question prompt must be 1–200 characters';
  end if;
  if new.ordinal not between 1 and 8 then
    raise exception 'Question ordinal must be 1–8';
  end if;
  if jsonb_typeof(new.options) is distinct from 'array'
    or jsonb_array_length(new.options) not between 2 and 6 then
    raise exception 'Question options must be an array of 2–6 strings';
  end if;
  for opt in select o from jsonb_array_elements_text(new.options) as t(o) loop
    if opt is null or char_length(opt) not between 1 and 80 then
      raise exception 'Each option must be 1–80 characters';
    end if;
    if opt = any(seen) then
      raise exception 'Options must not repeat';
    end if;
    seen := seen || opt;
  end loop;
  return new;
end;
$$;

create trigger validate_trivia_question
  before insert or update on public.trivia_questions
  for each row
  execute function public.validate_trivia_question();

create function public.guard_round_size_written()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  cyc int;
  n int;
begin
  for cyc in select distinct cycle from new_rows loop
    select count(*) into n from public.trivia_questions where cycle = cyc and active;
    if n <> 0 and n <> 8 then
      raise exception 'Each trivia round must have exactly 8 active questions (cycle % has %)',
        cyc, n;
    end if;
  end loop;
  return null;
end;
$$;

create function public.guard_round_size_removed()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  cyc int;
  n int;
begin
  for cyc in select distinct cycle from old_rows loop
    select count(*) into n from public.trivia_questions where cycle = cyc and active;
    if n <> 0 and n <> 8 then
      raise exception 'Each trivia round must have exactly 8 active questions (cycle % has %)',
        cyc, n;
    end if;
  end loop;
  return null;
end;
$$;

-- Transition tables require single-event triggers: one per event, same fn.
create trigger guard_round_size_inserted
  after insert on public.trivia_questions
  referencing new table as new_rows
  for each statement
  execute function public.guard_round_size_written();

create trigger guard_round_size_updated
  after update on public.trivia_questions
  referencing new table as new_rows
  for each statement
  execute function public.guard_round_size_written();

create trigger guard_round_size_removed
  after delete on public.trivia_questions
  referencing old table as old_rows
  for each statement
  execute function public.guard_round_size_removed();

-- Every draft_state mutation bumps version (realtime consumers re-sync).
create function public.bump_draft_state()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.version := old.version + 1;
  new.updated_at := now();
  return new;
end;
$$;

create trigger bump_draft_state
  before update on public.draft_state
  for each row
  execute function public.bump_draft_state();

-- ---------------------------------------------------------------------------
-- (c) The lazy offer chain. advance_offers() is the only writer of offer
--     states besides respond_captain_offer: every caller holds the
--     draft_state FOR UPDATE lock first, so accepts/passes/expiries
--     serialize on one row.
-- ---------------------------------------------------------------------------
create function public.advance_offers()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ds public.draft_state;
  pending int;
  empty_teams int;
  next_person uuid;
  next_rank int;
  expired int := 0;
  offered int := 0;
begin
  select * into ds from public.draft_state order by cycle desc limit 1 for update;
  if not found or ds.phase is distinct from 'offers' then
    return jsonb_build_object('expired', 0, 'offered', 0, 'pending', 0,
      'captainless', 0, 'phase', coalesce(ds.phase, 'none'), 'candidatesExhausted', false);
  end if;

  -- Expire overdue pendings and log each as a system auto-skip. The seq
  -- subquery reads the pre-statement max, so the window numbers cleanly.
  with gone as (
    update public.captain_offers
      set status = 'expired'
      where cycle = ds.cycle and status = 'pending' and expires_at < now()
      returning person_id
  )
  insert into public.draft_log (cycle, seq, team_id, person_id, action, actor)
  select ds.cycle,
         (select coalesce(max(l.seq), 0) from public.draft_log l where l.cycle = ds.cycle)
           + row_number() over (order by g.person_id),
         null::uuid, g.person_id, 'auto', 'expired'
  from gone g;
  get diagnostics expired = row_count;

  -- Top up: pending offers must not exceed the captainless teams, and the
  -- next ranked never-offered, team-less candidate fills each gap.
  loop
    select count(*) into empty_teams from public.teams where captain_person_id is null;
    select count(*) into pending from public.captain_offers
      where cycle = ds.cycle and status = 'pending';
    exit when pending >= empty_teams;
    select a.person_id, a.rank into next_person, next_rank
      from public.trivia_attempts a
      where a.cycle = ds.cycle and a.rank is not null
        and not exists (select 1 from public.captain_offers o
                        where o.cycle = ds.cycle and o.person_id = a.person_id)
        and not exists (select 1 from public.people p
                        where p.id = a.person_id and p.team_id is not null)
      order by a.rank
      limit 1;
    exit when next_person is null;
    insert into public.captain_offers (cycle, person_id, rank, status, offered_at, expires_at)
      values (ds.cycle, next_person, next_rank, 'pending', now(), now() + interval '30 seconds');
    offered := offered + 1;
  end loop;

  select count(*) into pending from public.captain_offers
    where cycle = ds.cycle and status = 'pending';
  select count(*) into empty_teams from public.teams where captain_person_id is null;
  return jsonb_build_object('expired', expired, 'offered', offered, 'pending', pending,
    'captainless', empty_teams, 'phase', ds.phase,
    'candidatesExhausted', pending < empty_teams);
end;
$$;

-- Host entry points over the same lazy chain (both idempotent). The host
-- panel's team count is advisory only — captainless teams in the DB are
-- the source of truth.
create function public.expire_captain_offers()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  return public.advance_offers();
end;
$$;

create function public.issue_captain_offers(p_team_count int default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_team_count is not null and p_team_count not between 1 and 16 then
    raise exception 'teamCount must be between 1 and 16';
  end if;
  return public.advance_offers();
end;
$$;

-- Transactional accept/pass. Accept seats the captain on the lowest-seated
-- captainless team (created_at, id order) — concurrent accepts serialize on
-- the draft_state lock. The last acceptance materializes draft_order in
-- captain-rank order and advances the phase to 'draft'. Pass rolls to the
-- next ranked candidate immediately.
create function public.respond_captain_offer(p_person uuid, p_accept boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ds public.draft_state;
  offer public.captain_offers;
  who public.people;
  v_team_id uuid;
begin
  if p_person is null or p_accept is null then
    raise exception 'personId and accept are required';
  end if;
  perform public.advance_offers();
  select * into ds from public.draft_state order by cycle desc limit 1 for update;
  if not found then
    raise exception 'No trivia round is running' using errcode = 'P17TC';
  end if;
  select * into offer from public.captain_offers
    where cycle = ds.cycle and person_id = p_person for update;
  if not found then
    raise exception 'No captain offer for that person' using errcode = 'P17TC';
  end if;
  if offer.status = 'accepted' then
    return jsonb_build_object('status', 'accepted', 'teamId', offer.team_id, 'phase', ds.phase);
  end if;
  if offer.status is distinct from 'pending' then
    raise exception 'That captain offer is no longer open (%)', offer.status
      using errcode = 'P17TC';
  end if;
  select * into who from public.people where id = p_person;
  if not found then
    raise exception 'Person not found';
  end if;

  if p_accept then
    select id into v_team_id from public.teams
      where captain_person_id is null
      order by created_at, id
      limit 1
      for update;
    if v_team_id is null then
      raise exception 'All teams already have captains' using errcode = 'P17TC';
    end if;
    update public.captain_offers set status = 'accepted', team_id = v_team_id
      where cycle = ds.cycle and person_id = p_person;
    update public.people set team_id = v_team_id where id = p_person;
    update public.teams set captain_person_id = p_person where id = v_team_id;
    insert into public.draft_log (cycle, seq, team_id, person_id, action, actor)
      values (ds.cycle,
        (select coalesce(max(l.seq), 0) from public.draft_log l where l.cycle = ds.cycle) + 1,
        v_team_id, p_person, 'pick', who.name);
    if not exists (select 1 from public.teams where captain_person_id is null) then
      update public.draft_state set phase = 'draft' where cycle = ds.cycle;
      insert into public.draft_order (cycle, team_id, ordinal)
        select ds.cycle, t.id, row_number() over (order by a.rank)
        from public.teams t
        join public.captain_offers o
          on o.team_id = t.id and o.cycle = ds.cycle and o.status = 'accepted'
        join public.trivia_attempts a on a.cycle = ds.cycle and a.person_id = o.person_id
        order by a.rank;
    end if;
    select * into ds from public.draft_state where cycle = ds.cycle;
    return jsonb_build_object('status', 'accepted', 'teamId', v_team_id,
      'phase', ds.phase, 'version', ds.version);
  end if;

  update public.captain_offers set status = 'passed'
    where cycle = ds.cycle and person_id = p_person;
  insert into public.draft_log (cycle, seq, team_id, person_id, action, actor)
    values (ds.cycle,
      (select coalesce(max(l.seq), 0) from public.draft_log l where l.cycle = ds.cycle) + 1,
      null, p_person, 'skip', who.name);
  perform public.advance_offers();
  return jsonb_build_object('status', 'passed');
end;
$$;

-- ---------------------------------------------------------------------------
-- (d) Trivia lifecycle.
-- ---------------------------------------------------------------------------
create function public.start_trivia()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  team_count int;
begin
  if exists (select 1 from public.draft_state) then
    raise exception 'Trivia already started — re-seed the trivia questions to run it again'
      using errcode = 'P17TC';
  end if;
  if not exists (select 1 from public.trivia_questions where cycle = 1 and active) then
    raise exception 'No trivia questions — run the trivia seed first';
  end if;
  select count(*) into team_count from public.teams;
  if team_count = 0 then
    raise exception 'Create the teams before starting trivia';
  end if;
  insert into public.draft_state (cycle, phase, team_count, current_pick_index)
    values (1, 'idle', team_count, 0);
  return jsonb_build_object('cycle', 1, 'phase', 'idle', 'teamCount', team_count);
end;
$$;

-- Idempotent attempt start: records started_at exactly once, on the first
-- question fetch. Server clock only — the client never supplies times.
create function public.start_trivia_attempt(p_person uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ds public.draft_state;
  a public.trivia_attempts;
begin
  select * into ds from public.draft_state order by cycle desc limit 1;
  if not found then
    raise exception 'Trivia has not started yet' using errcode = 'P17TC';
  end if;
  if ds.phase is distinct from 'idle' then
    raise exception 'Trivia is closed (phase: %)', ds.phase using errcode = 'P17TC';
  end if;
  if not exists (select 1 from public.people where id = p_person) then
    raise exception 'Person not found';
  end if;
  insert into public.trivia_attempts (cycle, person_id, started_at)
    values (ds.cycle, p_person, now())
    on conflict (cycle, person_id) do nothing;
  select * into a from public.trivia_attempts where cycle = ds.cycle and person_id = p_person;
  return jsonb_build_object('cycle', ds.cycle, 'startedAt', a.started_at,
    'submitted', a.submitted_at is not null, 'score', a.score);
end;
$$;

-- Serves the round's questions (public fields only — never the key) and
-- starts the attempt on first fetch. Rejected after submission so the
-- client moves to the waiting screen.
create function public.get_trivia_questions(p_person uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ds public.draft_state;
  attempt jsonb;
begin
  select * into ds from public.draft_state order by cycle desc limit 1;
  if not found then
    raise exception 'Trivia has not started yet' using errcode = 'P17TC';
  end if;
  attempt := public.start_trivia_attempt(p_person);
  if (attempt->>'submitted')::boolean then
    raise exception 'Trivia already submitted — one attempt per person' using errcode = 'P17TC';
  end if;
  return jsonb_build_object('cycle', ds.cycle, 'questions', coalesce((
    select jsonb_agg(jsonb_build_object(
        'id', q.id, 'ordinal', q.ordinal, 'prompt', q.prompt, 'options', q.options)
      order by q.ordinal)
    from public.trivia_questions q
    where q.cycle = ds.cycle and q.active), '[]'::jsonb));
end;
$$;

-- One attempt per person per cycle: score is computed INSIDE SQL against
-- the private key, timestamps are server-side, and identical retries are
-- idempotent while changed answers are refused. No per-question feedback —
-- the aggregate score only, and ranks exist only after close_trivia.
create function public.submit_trivia(p_person uuid, p_answers jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ds public.draft_state;
  a public.trivia_attempts;
  n_keys int;
  n_known int;
  k text;
  v jsonb;
  v_score int;
  elapsed bigint;
begin
  select * into ds from public.draft_state order by cycle desc limit 1 for update;
  if not found then
    raise exception 'Trivia has not started yet' using errcode = 'P17TC';
  end if;
  if ds.phase is distinct from 'idle' then
    raise exception 'Trivia is closed (phase: %)', ds.phase using errcode = 'P17TC';
  end if;
  select * into a from public.trivia_attempts
    where cycle = ds.cycle and person_id = p_person for update;
  if not found then
    raise exception 'Fetch the questions before submitting' using errcode = 'P17TC';
  end if;
  if jsonb_typeof(p_answers) is distinct from 'object' then
    raise exception 'Answers must be an object of question id → option text';
  end if;
  if a.submitted_at is not null then
    if a.answers is not distinct from p_answers then
      return jsonb_build_object('score', a.score, 'elapsedMs', a.elapsed_ms,
        'submittedAt', a.submitted_at, 'duplicate', true);
    end if;
    raise exception 'Trivia answers already submitted — one attempt per person'
      using errcode = 'P17TC';
  end if;

  select count(*) into n_keys from jsonb_each(p_answers) e;
  select count(*) into n_known
    from jsonb_each(p_answers) e
    join public.trivia_questions q
      on q.cycle = ds.cycle and q.active and q.id::text = e.key;
  if n_keys <> n_known then
    raise exception 'Answers include an unknown question id';
  end if;
  for k, v in select e.key, e.value from jsonb_each(p_answers) e loop
    if jsonb_typeof(v) is distinct from 'string' then
      raise exception 'Each answer must be the option text';
    end if;
    if not exists (select 1 from public.trivia_questions q
        where q.id::text = k and q.cycle = ds.cycle and q.active and q.options @> v) then
      raise exception 'Answer for % is not one of the options', k;
    end if;
  end loop;

  select count(*) into v_score
    from jsonb_each(p_answers) e
    join public.trivia_questions q
      on q.cycle = ds.cycle and q.active and q.id::text = e.key
    join public.trivia_answer_key ak on ak.question_id = q.id
    where (e.value #>> '{}') = ak.correct_option;
  elapsed := (extract(epoch from (now() - a.started_at)) * 1000)::bigint;
  update public.trivia_attempts
    set answers = p_answers, submitted_at = now(), score = v_score, elapsed_ms = elapsed
    where cycle = ds.cycle and person_id = p_person;
  return jsonb_build_object('score', v_score, 'elapsedMs', elapsed,
    'submittedAt', clock_timestamp(), 'duplicate', false);
end;
$$;

-- Host closes the round: deterministic ranking (score desc, elapsed asc,
-- submitted asc, person_id) persists into trivia_attempts.rank; unsubmitted
-- attempts stay unranked and are never offered captaincies. The first offer
-- batch rolls immediately via the lazy chain.
create function public.close_trivia()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ds public.draft_state;
  ranked int;
begin
  select * into ds from public.draft_state order by cycle desc limit 1 for update;
  if not found then
    raise exception 'No trivia round is running' using errcode = 'P17TC';
  end if;
  if ds.phase is distinct from 'idle' then
    raise exception 'Trivia is not open for scoring (phase: %)', ds.phase
      using errcode = 'P17TC';
  end if;
  with ranked as (
    select id, row_number() over (
      order by score desc, elapsed_ms asc, submitted_at asc, person_id asc) as rn
    from public.trivia_attempts
    where cycle = ds.cycle and submitted_at is not null
  )
  update public.trivia_attempts a set rank = r.rn from ranked r where r.id = a.id;
  get diagnostics ranked = row_count;
  update public.draft_state set phase = 'offers' where cycle = ds.cycle;
  perform public.advance_offers();
  select * into ds from public.draft_state where cycle = ds.cycle;
  return jsonb_build_object('cycle', ds.cycle, 'ranked', ranked, 'phase', ds.phase);
end;
$$;

-- ---------------------------------------------------------------------------
-- (e) Onboarding state read (anon-executable). Runs the lazy chain first,
--     so ANY poll advances offer expiry. Person-scoped attempt/offer data
--     comes from here — trivia_attempts and the answer key are denied to
--     anon at the table level.
-- ---------------------------------------------------------------------------
create function public.get_onboarding_state(p_person uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ds public.draft_state;
  a public.trivia_attempts;
  o public.captain_offers;
  pending int;
  empty_teams int;
  eligible int;
begin
  perform public.advance_offers();
  select * into ds from public.draft_state order by cycle desc limit 1;
  if not found then
    return jsonb_build_object('cycle', null, 'phase', 'none', 'serverTime', clock_timestamp());
  end if;
  if p_person is not null then
    select * into a from public.trivia_attempts
      where cycle = ds.cycle and person_id = p_person;
    select * into o from public.captain_offers
      where cycle = ds.cycle and person_id = p_person
        and status in ('pending', 'accepted');
  end if;
  select count(*) into pending from public.captain_offers
    where cycle = ds.cycle and status = 'pending';
  select count(*) into empty_teams from public.teams where captain_person_id is null;
  select count(*) into eligible
    from public.trivia_attempts a2
    where a2.cycle = ds.cycle and a2.rank is not null
      and not exists (select 1 from public.captain_offers o2
                      where o2.cycle = ds.cycle and o2.person_id = a2.person_id)
      and not exists (select 1 from public.people p
                      where p.id = a2.person_id and p.team_id is not null);
  return jsonb_build_object(
    'cycle', ds.cycle,
    'phase', ds.phase,
    'version', ds.version,
    'teamCount', ds.team_count,
    'currentPickIndex', ds.current_pick_index,
    'serverTime', clock_timestamp(),
    'attempt', case when a.id is null then null else jsonb_build_object(
      'startedAt', a.started_at, 'submittedAt', a.submitted_at,
      'score', a.score, 'rank', a.rank) end,
    'offer', case when o.id is null then null else jsonb_build_object(
      'status', o.status, 'teamId', o.team_id,
      'offeredAt', o.offered_at, 'expiresAt', o.expires_at) end,
    'candidatesExhausted', ds.phase = 'offers' and pending < empty_teams and eligible = 0);
end;
$$;

-- ---------------------------------------------------------------------------
-- (f) reset_trivia(p_questions): seed = reset for the onboarding chain.
--     Validates the WHOLE payload before touching anything (a bad payload
--     never wipes the standing round), then replaces questions + answer
--     keys and wipes attempts/offers/draft in one transaction. Answers live
--     in config/trivia.json (checked in — accepted spoiler risk for a
--     family party) but NEVER leave SQL at runtime.
-- ---------------------------------------------------------------------------
create function public.reset_trivia(p_questions jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  q jsonb;
  n int := 0;
  prompt text;
  opts jsonb;
  answer text;
  opt text;
  seen text[];
begin
  if jsonb_typeof(coalesce(p_questions->'questions', 'null'::jsonb)) is distinct from 'array' then
    raise exception 'Trivia payload must be {"questions": [...]}';
  end if;

  for q in select * from jsonb_array_elements(p_questions->'questions') loop
    n := n + 1;
    prompt := q->>'prompt';
    opts := q->'options';
    answer := q->>'answer';
    if (q->>'ordinal')::int is distinct from n then
      raise exception 'Questions must be ordinals 1..8 in order (position % has ordinal %)',
        n, q->>'ordinal';
    end if;
    if prompt is null or char_length(prompt) not between 1 and 200 then
      raise exception 'Question prompt must be 1–200 characters';
    end if;
    if jsonb_typeof(opts) is distinct from 'array'
      or jsonb_array_length(opts) not between 2 and 6 then
      raise exception 'Question options must be an array of 2–6 strings';
    end if;
    seen := '{}';
    for opt in select o from jsonb_array_elements_text(opts) as t(o) loop
      if opt is null or char_length(opt) not between 1 and 80 then
        raise exception 'Each option must be 1–80 characters';
      end if;
      if opt = any(seen) then
        raise exception 'Options must not repeat';
      end if;
      seen := seen || opt;
    end loop;
    if answer is null or not exists (
      select 1 from jsonb_array_elements_text(opts) as t(o) where o = answer) then
      raise exception 'Answer must be one of the options (question %)', n;
    end if;
  end loop;
  if n <> 8 then
    raise exception 'Exactly 8 questions are required (got %)', n;
  end if;

  truncate public.trivia_attempts, public.captain_offers, public.draft_log,
    public.draft_order, public.draft_state;
  delete from public.trivia_questions;
  with ins as (
    insert into public.trivia_questions (cycle, ordinal, prompt, options, active)
    select 1, (qe->>'ordinal')::int, qe->>'prompt', qe->'options', true
    from jsonb_array_elements(p_questions->'questions') qe
    returning id, ordinal
  )
  insert into public.trivia_answer_key (question_id, correct_option)
  select i.id, e.value->>'answer'
  from ins i
  join jsonb_array_elements(p_questions->'questions') e
    on (e.value->>'ordinal')::int = i.ordinal;
  return jsonb_build_object('questions', n);
end;
$$;

-- ---------------------------------------------------------------------------
-- (g) Seed = reset: reset_game wipes the whole onboarding chain too (fresh
--     database is the only supported state — re-seeding trivia afterwards
--     is a separate, deliberate step).
-- ---------------------------------------------------------------------------
create or replace function public.reset_game(p_setup jsonb, p_force boolean default false)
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
  -- player_pairs is deliberately absent: P-1518's 20261229000001 drops the
  -- table, so a truncate here would break the fresh-DB chain.
  truncate public.vote_decisions, public.bonus_awards, public.bonus_votes,
    public.media, public.submissions, public.evidence_intents,
    public.narrator_posts,
    public.trivia_attempts, public.captain_offers, public.draft_log,
    public.draft_order, public.draft_state;
  update public.teams set captain_person_id = null;
  delete from public.people;
  delete from public.tasks;
  delete from public.teams;
  delete from public.bonuses;
  delete from public.categories;
  delete from public.trivia_questions;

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

-- host_clock_reset deliberately leaves the trivia/draft surfaces alone: the
-- clock reset targets per-game scoring data, while captains
-- (teams.captain_person_id) and the draft history must survive into the
-- running game. Re-running onboarding means reset_trivia (or a full reseed).

-- ---------------------------------------------------------------------------
-- (h) Grants + RLS + realtime. New tables carry their own grants (the
--     hosted platform no longer adds default ACLs).
-- ---------------------------------------------------------------------------
alter table public.trivia_questions enable row level security;
alter table public.trivia_answer_key enable row level security;
alter table public.trivia_attempts enable row level security;
alter table public.draft_state enable row level security;
alter table public.draft_order enable row level security;
alter table public.captain_offers enable row level security;
alter table public.draft_log enable row level security;

create policy "public read trivia questions" on public.trivia_questions
  for select to anon using (true);
create policy "public read draft state" on public.draft_state
  for select to anon using (true);
create policy "public read draft order" on public.draft_order
  for select to anon using (true);
create policy "public read draft log" on public.draft_log
  for select to anon using (true);
create policy "public read captain offers" on public.captain_offers
  for select to anon using (true);
-- trivia_answer_key and trivia_attempts get NO policies: RLS deny-all.

revoke all on public.trivia_questions, public.trivia_answer_key,
  public.trivia_attempts, public.draft_state, public.draft_order,
  public.captain_offers, public.draft_log
  from anon, authenticated, public;

grant select, insert, update, delete on
  public.trivia_questions, public.trivia_answer_key, public.trivia_attempts,
  public.draft_state, public.draft_order, public.captain_offers, public.draft_log
  to service_role;

-- anon: public-safe reads only. The answer key and attempts stay ungranted.
grant select on
  public.trivia_questions, public.draft_state, public.draft_order,
  public.draft_log, public.captain_offers
  to anon;

revoke all on function
  public.start_trivia(),
  public.start_trivia_attempt(uuid),
  public.get_trivia_questions(uuid),
  public.submit_trivia(uuid, jsonb),
  public.close_trivia(),
  public.issue_captain_offers(int),
  public.respond_captain_offer(uuid, boolean),
  public.expire_captain_offers(),
  public.reset_trivia(jsonb),
  public.advance_offers()
  from public, anon, authenticated;
grant execute on function
  public.start_trivia(),
  public.start_trivia_attempt(uuid),
  public.get_trivia_questions(uuid),
  public.submit_trivia(uuid, jsonb),
  public.close_trivia(),
  public.issue_captain_offers(int),
  public.respond_captain_offer(uuid, boolean),
  public.expire_captain_offers(),
  public.reset_trivia(jsonb)
  to service_role;
-- The one anon surface: a public read that also advances the lazy chain.
grant execute on function public.get_onboarding_state(uuid) to anon;

-- Realtime: the draft surfaces the party watches live. The answer key and
-- attempts are deliberately NOT in the publication.
alter publication supabase_realtime add table public.draft_state;
alter publication supabase_realtime add table public.draft_order;
alter publication supabase_realtime add table public.draft_log;
alter publication supabase_realtime add table public.captain_offers;
