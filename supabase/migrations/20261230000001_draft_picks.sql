-- P-1521: the capacity-safe snake draft, enforced entirely in SQL.
--
-- P-1519 materialized draft_order (captain-rank order) at the last captain
-- accept and flipped the phase to 'draft'; this migration adds the draft
-- engine itself: a frozen pool snapshot, snake turn tracking, atomic
-- turn-checked picks with capacity 5/4, the flagged spread rule with a
-- pigeonhole escape, completion feasibility, host skip/auto-pick, and the
-- automatic skip sweep.
--
-- DECISIONS (documented for review):
--
-- Current turn: draft_state gains current_team_id and keeps
-- current_pick_index as the 0-based SNAKE position. Deriving the turn from
-- draft_log counts was rejected: the log mixes P-1519's captain-seat 'pick'
-- rows with draft picks/skips/autos, so a count is ambiguous. draft_order
-- stays the order authority, shuffled once by start_draft; the snake maps position to ordinal:
--   ordinal = round even ? (pos mod N) + 1 : N - (pos mod N)
-- so 3 teams pick 1-2-3-3-2-1-1-2-3... Consumers (P-1522) read
-- current_team_id/current_pick_index straight off draft_state realtime.
--
-- Pool snapshot: draft_pool (cycle, person_id) is captured ONCE by
-- start_draft() from people with team_id null (captains are seated and
-- hence excluded; an explicit captain exclusion stays as belt and braces).
-- Everyone unassigned at the moment the host starts the draft is
-- draftable; later joiners are free agents (P-1523's pickup surface) and
-- never block completion. Rows are KEPT after picking (people.team_id is
-- set) so the snapshot stays auditable; the live pool is draft_pool joined
-- to people where team_id is null. Pool flags live in draft_pool; the
-- initial seats' flags are aggregated into draft_order.initial_small_team.
--
-- Capacity: a team holds at most 5 members, or 4 once it holds >=1
-- small_team person. Captains count toward size; they are seated and never
-- draftable.
--
-- Spread rule (doubling guard): a flagged pick onto a team that ALREADY
-- holds a small_team person is blocked while any OTHER team without a
-- small_team member could legally receive that player. "Legally receive" =
-- team size <= 3 AND the placement stays completion-feasible. A team's
-- FIRST flagged pick is never spread-blocked (it IS the spread); doubling
-- happens only under pigeonhole, as a last resort. The feasibility clause
-- matters: without it the literal rule can block every team at once and
-- wedge the draft; with it, the only feasible landing is always allowed.
--
-- Completion feasibility: every pick must leave a state where the
-- remaining pool can still be seated (never accept a pick that strands
-- someone). Simulation in draft_feasible_after(): flagged players land
-- only on teams with size <= 3, and seating the first flagged player on a
-- flagless team converts its capacity 5 -> 4, so the minimum capacity loss
-- for f remaining flagged players is f slots plus one extra slot per
-- flagless team that must be converted (largest free first: exact for this
-- structure). The pick is refused when flagged capacity is short or the
-- unflagged remainder no longer fits. start_draft() refuses a snapshot
-- that can NEVER complete (pool larger than seats, more flagged players
-- than flaggable slots) with would_strand instead of wedging.
--
-- Automatic skip: after every pick/skip the engine advances the snake and,
-- while the parked team has NO legal pick (full, spread-blocked, or every
-- candidate would strand), logs an 'auto' skip (actor 'system') and moves
-- on. Two full snake rounds (2N positions) cover every team, so a sweep
-- that finds no legal pick anywhere parks the turn and the draft waits for
-- the host (restart-captains is the way out); the bound keeps every sweep
-- terminating. No server turn timeout for this event: the host uses skip
-- or auto-pick for stalls; revisit timeout after the event.
--
-- Lock order (extends P-1519's): game_state (FOR SHARE, reset
-- serialization) -> draft_state (FOR UPDATE, the writer serializer every
-- draft writer holds) -> trivia_attempts -> captain_offers -> teams ->
-- people. draft_pool is read only under the draft_state lock (no row
-- locks); draft_log rows are written while draft_state is held, so seq
-- allocation serializes. Resets keep game_state first, so reset-vs-pick
-- blocks, never deadlocks.
--
-- Turn actions require started_at and their observed turn_seq. The sequence
-- is not reset with the onboarding chain. Stale turns include current state
-- in the SQL error detail. Violations raise P17TC (host-op maps it to 409) with an
-- actionable code prefixing the message: not_turn, full, flagged_spread,
-- would_strand, not_in_pool, already_drafted, wrong_phase, stale_turn, no_legal_pick.
--
-- get_onboarding_state is deliberately untouched: draft_state, draft_order,
-- draft_log, and draft_pool are all anon-readable and in the realtime
-- publication, which is what P-1522 consumes live.

-- ---------------------------------------------------------------------------
-- (a) Schema: the pool snapshot, the turn columns, and the log vocabulary.
-- ---------------------------------------------------------------------------
create table public.draft_pool (
  cycle int not null check (cycle >= 1),
  person_id uuid not null references public.people (id) on delete cascade,
  small_team boolean not null,
  primary key (cycle, person_id)
);

create sequence public.draft_turn_seq as bigint;

alter table public.draft_state
  add column current_team_id uuid references public.teams (id) on delete set null,
  add column started_at timestamptz,
  add column turn_seq bigint not null default nextval('public.draft_turn_seq');

alter table public.draft_order
  add column initial_small_team boolean not null default false,
  drop constraint draft_order_cycle_ordinal_key,
  add constraint draft_order_cycle_ordinal_key unique (cycle, ordinal) deferrable;

create or replace function public.guard_teams_onboarding()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_setting('app.force_team_change', true) = 'true' then
    return null;
  end if;
  perform 1 from public.game_state where id = 1 for update;
  perform 1 from public.draft_state order by cycle desc limit 1 for update;
  if exists (
    select 1 from public.game_state
    where id = 1 and game_start is not null and ended_at is null
  ) then
    raise exception 'Teams are locked while a live game is running — stop the clock or pass force'
      using errcode = 'P17TC';
  end if;
  if exists (select 1 from public.draft_state where phase in ('offers', 'draft')) then
    raise exception 'Teams are locked while captain offers or the draft are running — use restart-captains or force'
      using errcode = 'P17TC';
  end if;
  return null;
end;
$$;

create function public.lock_draft_roster_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform 1 from public.draft_state order by cycle desc limit 1 for update;
  return null;
end;
$$;

create trigger lock_draft_captain_change
  before update of captain_person_id on public.teams
  for each statement execute function public.lock_draft_roster_change();

create trigger lock_draft_participant_change
  before update of small_team or delete on public.people
  for each statement execute function public.lock_draft_roster_change();

create function public.guard_draft_captains()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.draft_state ds
    where ds.phase in ('offers', 'draft') and not (
      ds.phase = 'offers' and old.captain_person_id is null and exists (
        select 1 from public.captain_offers o
        where o.cycle = ds.cycle and o.team_id = old.id and o.status = 'accepted'
          and o.person_id = new.captain_person_id
      )
    )
  ) then
    raise exception 'Captains are locked during offers and draft — use restart-captains first'
      using errcode = 'P17TC';
  end if;
  return new;
end;
$$;

create trigger guard_draft_captains
  before update of captain_person_id on public.teams
  for each row execute function public.guard_draft_captains();

create function public.guard_draft_participants()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if exists (
      select 1 from public.draft_state ds
      where ds.phase in ('offers', 'draft') and (
        exists (select 1 from public.teams t where t.captain_person_id = old.id)
        or (ds.phase = 'draft' and ds.started_at is not null and exists (
          select 1 from public.draft_pool dp where dp.cycle = ds.cycle and dp.person_id = old.id
        ))
      )
    ) then
      raise exception 'Draft participants cannot be deleted — use restart-captains first'
        using errcode = 'P17TC';
    end if;
    return old;
  end if;
  if exists (
    select 1 from public.draft_state ds where ds.started_at is not null
  ) then
    raise exception 'Small-team flags are locked after draft start — use restart-captains first'
      using errcode = 'P17TC';
  end if;
  return new;
end;
$$;

create trigger guard_draft_participants
  before update of small_team or delete on public.people
  for each row execute function public.guard_draft_participants();

-- The completion entry needs its own action; the snapshot is kept so the
-- pool stays auditable after the draft.
alter table public.draft_log drop constraint if exists draft_log_action_check;
alter table public.draft_log
  add constraint draft_log_action_check
  check (action in ('pick', 'skip', 'auto', 'complete'));

-- ---------------------------------------------------------------------------
-- (b) Snake + feasibility helpers. Internal: revoked below; they run under
--     the draft_state lock held by the entry points.
-- ---------------------------------------------------------------------------

-- Snake position (0-based) to draft_order ordinal: round 0 runs 1..N, the
-- next round runs N..1, repeating (1-2-3-3-2-1 for N=3).
create function public.draft_snake_ordinal(p_pos int, p_teams int)
returns int
language sql
immutable
as $$
  select case
    when p_teams <= 0 then null
    when (p_pos / p_teams) % 2 = 0 then (p_pos % p_teams) + 1
    else p_teams - (p_pos % p_teams)
  end;
$$;

create function public.draft_team_sizes(p_cycle int)
returns table (team_id uuid, size int, small boolean)
language sql
stable
set search_path = ''
as $$
  select d.team_id, count(p.id)::int,
         d.initial_small_team or coalesce(bool_or(dp.small_team), false)
  from public.draft_order d
  left join public.people p on p.team_id = d.team_id
  left join public.draft_pool dp on dp.person_id = p.id and dp.cycle = d.cycle
  where d.cycle = p_cycle
  group by d.team_id, d.initial_small_team;
$$;

create function public.draft_feasible_after(p_cycle int, p_pick uuid, p_team uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  t record;
  v_size int;
  v_flag boolean;
  v_free bigint := 0;
  v_small_free bigint := 0;
  v_conv int[] := '{}';
  v_f bigint := 0;
  v_u bigint := 0;
  v_flagcap bigint := 0;
  v_rem bigint;
  v_loss bigint;
  v_k1 bigint;
  v_g bigint;
  v_c int;
begin
  for t in select * from public.draft_team_sizes(p_cycle) loop
    v_size := t.size;
    v_flag := t.small;
    if p_pick is not null and p_team = t.team_id then
      v_size := v_size + 1;
      v_flag := v_flag or coalesce(
        (select dp.small_team from public.draft_pool dp
         where dp.cycle = p_cycle and dp.person_id = p_pick), false);
    end if;
    if v_size > (case when v_flag then 4 else 5 end) then
      return false;
    end if;
    v_free := v_free + greatest((case when v_flag then 4 else 5 end) - v_size, 0);
    v_flagcap := v_flagcap + greatest(4 - v_size, 0);
    if v_flag then
      v_small_free := v_small_free + greatest(4 - v_size, 0);
    elsif v_size <= 3 then
      v_conv := v_conv || (4 - v_size);
    end if;
  end loop;
  select count(*) filter (where dp.small_team),
         count(*) filter (where not dp.small_team)
    into v_f, v_u
    from public.draft_pool dp
    join public.people pl on pl.id = dp.person_id
    where dp.cycle = p_cycle and pl.team_id is null
      and (p_pick is null or pl.id <> p_pick);
  if v_f > v_flagcap then
    return false;
  end if;
  -- Cheapest seating for the remaining flagged players: free slots on
  -- already-flagged teams cost 1 slot each; a flagless team's first flagged
  -- player additionally burns its 5th seat (capacity 5 -> 4), so convert as
  -- few flagless teams as possible, largest free capacity first.
  v_rem := v_f;
  v_k1 := least(v_rem, v_small_free);
  v_loss := v_k1;
  v_rem := v_rem - v_k1;
  if v_rem > 0 then
    for v_c in select c from unnest(v_conv) as c order by c desc loop
      exit when v_rem = 0;
      v_g := least(v_rem, v_c);
      exit when v_g <= 0;
      v_loss := v_loss + v_g + 1;
      v_rem := v_rem - v_g;
    end loop;
  end if;
  return v_free - v_loss >= v_u;
end;
$$;

create function public.draft_pick_error(p_cycle int, p_team uuid, p_pick uuid)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_small boolean;
  v_assigned uuid;
  v_team record;
begin
  if exists (select 1 from public.teams where captain_person_id = p_pick) then
    return 'not_in_pool: captains are not draftable';
  end if;
  select dp.small_team, p.team_id into v_small, v_assigned
    from public.draft_pool dp join public.people p on p.id = dp.person_id
    where dp.cycle = p_cycle and dp.person_id = p_pick;
  if not found then
    return 'not_in_pool: this player is not in the locked draft pool';
  end if;
  if v_assigned is not null then
    return 'already_drafted: this player is already on a team';
  end if;
  select * into v_team from public.draft_team_sizes(p_cycle) t where t.team_id = p_team;
  if not found then
    return 'wrong_phase: the current team is not in the draft order';
  end if;
  if v_team.size >= (case when v_small or v_team.small then 4 else 5 end) then
    return 'full: this team has no seat for this player';
  end if;
  if v_small and v_team.small and exists (
    select 1 from public.draft_team_sizes(p_cycle) other
    where other.team_id <> p_team and not other.small and other.size < 4
      and public.draft_feasible_after(p_cycle, p_pick, other.team_id)
  ) then
    return 'flagged_spread: spread small-team players across teams first';
  end if;
  if not public.draft_feasible_after(p_cycle, p_pick, p_team) then
    return 'would_strand: this pick leaves someone unplaceable';
  end if;
  return null;
end;
$$;

create function public.draft_first_legal_pick(p_cycle int, p_team uuid)
returns uuid
language sql
set search_path = ''
as $$
  select p.id
  from public.draft_pool dp join public.people p on p.id = dp.person_id
  where dp.cycle = p_cycle and p.team_id is null
    and public.draft_pick_error(p_cycle, p_team, p.id) is null
  order by p.created_at, p.id
  limit 1;
$$;

-- One pick's durable effects: the log row, the seat, and the turn advance.
-- Callers hold draft_state FOR UPDATE (seq allocation serializes on it).
create function public.draft_apply_pick(p_cycle int, p_team uuid, p_person uuid,
  p_action text, p_actor text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_seq bigint;
begin
  v_seq := (select coalesce(max(l.seq), 0)
            from public.draft_log l where l.cycle = p_cycle) + 1;
  insert into public.draft_log (cycle, seq, team_id, person_id, action, actor)
    values (p_cycle, v_seq, p_team, p_person, p_action, p_actor);
  if p_person is not null then
    update public.people set team_id = p_team where id = p_person;
  end if;
  perform public.draft_advance(p_cycle);
  return v_seq;
end;
$$;

-- Advance the snake and run the skip sweep: park on the first team with a
-- legal pick, log an 'auto' skip (actor 'system') for every team that has
-- none, and complete the draft when the pool is empty. The sweep starts at
-- p_start when given (start_draft parks the FIRST turn at position 0) and
-- otherwise one past the current position. Two snake rounds (2N positions)
-- cover every team, so the bound below means a sweep that still found
-- nothing parks the turn and waits for the host.
create function public.draft_advance(p_cycle int, p_start int default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pos int;
  v_nt int;
  v_team uuid;
  v_checked int := 0;
  v_turn_seq bigint := nextval('public.draft_turn_seq');
begin
  if p_start is not null then
    v_pos := p_start;
  else
    select current_pick_index + 1 into v_pos
      from public.draft_state where cycle = p_cycle;
  end if;
  select count(*) into v_nt from public.draft_order where cycle = p_cycle;
  if not exists (
    select 1 from public.draft_pool dp
    join public.people pl on pl.id = dp.person_id
    where dp.cycle = p_cycle and pl.team_id is null
  ) then
    update public.draft_state
      set phase = 'complete', current_team_id = null, turn_seq = v_turn_seq
      where cycle = p_cycle;
    insert into public.draft_log (cycle, seq, team_id, person_id, action, actor)
      values (p_cycle,
        (select coalesce(max(l.seq), 0)
         from public.draft_log l where l.cycle = p_cycle) + 1,
        null, null, 'complete', 'system');
    return;
  end if;
  loop
    select d.team_id into v_team from public.draft_order d
      where d.cycle = p_cycle
        and d.ordinal = public.draft_snake_ordinal(v_pos, v_nt);
    exit when v_checked >= 2 * v_nt or public.draft_first_legal_pick(p_cycle, v_team) is not null;
    insert into public.draft_log (cycle, seq, team_id, person_id, action, actor)
      values (p_cycle,
        (select coalesce(max(l.seq), 0)
         from public.draft_log l where l.cycle = p_cycle) + 1,
        v_team, null, 'auto', 'system');
    v_pos := v_pos + 1;
    v_checked := v_checked + 1;
    v_turn_seq := nextval('public.draft_turn_seq');
  end loop;
  update public.draft_state
    set current_pick_index = v_pos,
        current_team_id = v_team,
        turn_seq = v_turn_seq
    where cycle = p_cycle;
end;
$$;

-- ---------------------------------------------------------------------------
-- (c) Entry points. All service_role (host-op): draft-pick is the player
--     action (the captain's session personId is the caller), the rest are
--     host actions.
-- ---------------------------------------------------------------------------

create function public.draft_turn_state(ds public.draft_state)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('cycle', ds.cycle, 'phase', ds.phase,
    'startedAt', ds.started_at, 'turnSeq', ds.turn_seq,
    'currentPickIndex', ds.current_pick_index, 'currentTeamId', ds.current_team_id);
$$;

create function public.start_draft()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ds public.draft_state;
  v_cyc int;
  v_nt int;
  v_pool int;
begin
  perform 1 from public.game_state where id = 1 for share;
  select * into ds from public.draft_state order by cycle desc limit 1 for update;
  if not found or ds.phase is distinct from 'draft' then
    raise exception 'wrong_phase: the draft opens only after every captain accepts (phase: %)',
      coalesce(ds.phase, 'none') using errcode = 'P17TC';
  end if;
  v_cyc := ds.cycle;
  select count(*) into v_nt from public.draft_order where cycle = v_cyc;
  if v_nt = 0 or exists (
    select 1
    from public.draft_order d join public.teams t on t.id = d.team_id
    left join public.people p on p.id = t.captain_person_id and p.team_id = t.id
    where d.cycle = v_cyc and p.id is null
  ) then
    raise exception 'wrong_phase: the draft order or its captains are missing' using errcode = 'P17TC';
  end if;
  if ds.started_at is not null then
    select count(*) into v_pool
      from public.draft_pool dp
      join public.people pl on pl.id = dp.person_id
      where dp.cycle = v_cyc and pl.team_id is null;
    return public.draft_turn_state(ds)
      || jsonb_build_object('status', 'already_started', 'pool', v_pool);
  end if;
  insert into public.draft_pool (cycle, person_id, small_team)
    select v_cyc, p.id, p.small_team
    from public.people p
    where p.team_id is null
      and not exists (select 1 from public.teams t where t.captain_person_id = p.id);
  select count(*) into v_pool from public.draft_pool where cycle = v_cyc;
  with shuffled as (
    select d.team_id, row_number() over (order by random())::int as ordinal,
      exists (select 1 from public.people p where p.team_id = d.team_id and p.small_team) as small
    from public.draft_order d where d.cycle = v_cyc
  )
  update public.draft_order d set ordinal = s.ordinal, initial_small_team = s.small
    from shuffled s where d.cycle = v_cyc and d.team_id = s.team_id;
  if not public.draft_feasible_after(v_cyc, null, null) then
    raise exception 'would_strand: this pool cannot be seated by these teams — use restart-captains and adjust the teams'
      using errcode = 'P17TC';
  end if;
  update public.draft_state set started_at = clock_timestamp(), team_count = v_nt
    where cycle = v_cyc;
  perform public.draft_advance(v_cyc, 0);
  select * into ds from public.draft_state where cycle = v_cyc;
  return public.draft_turn_state(ds) || jsonb_build_object(
    'status', case when ds.phase = 'complete' then 'complete' else 'started' end,
    'pool', v_pool, 'draftOrder', (
      select jsonb_agg(d.team_id order by d.ordinal)
      from public.draft_order d where d.cycle = v_cyc
    ));
end;
$$;

-- Player (captain): draft one pool person for the currently-picking team.
-- Phase, turn, pool membership, capacity 5/4, spread, and completion
-- feasibility are all checked in THIS transaction with the documented lock
-- order; the log row, the seat, and the turn advance commit atomically.
create function public.draft_move(p_action text, p_turn_seq bigint, p_captain uuid, p_pick uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  ds public.draft_state;
  v_team uuid;
  v_cycle int;
  v_person uuid;
  v_actor text := 'host';
  v_status text;
  v_error text;
  v_seq bigint;
  v_pool int;
begin
  perform 1 from public.game_state where id = 1 for share;
  select * into ds from public.draft_state order by cycle desc limit 1 for update;
  if ds.started_at is null then
    raise exception 'wrong_phase: the draft has not started'
      using errcode = 'P17TC';
  end if;
  if p_turn_seq is distinct from ds.turn_seq then
    raise exception 'stale_turn: the turn changed — refresh before trying again'
      using errcode = 'P17TC', detail = public.draft_turn_state(ds)::text;
  end if;
  if ds.phase <> 'draft' or ds.current_team_id is null then
    raise exception 'wrong_phase: the draft is not running' using errcode = 'P17TC';
  end if;
  v_cycle := ds.cycle;
  v_team := ds.current_team_id;
  case p_action
    when 'pick' then
      select p.name into v_actor
        from public.teams t join public.people p on p.id = t.captain_person_id
        where t.id = v_team and p.id = p_captain;
      if not found then
        raise exception 'not_turn: it is not your team''s turn to pick' using errcode = 'P17TC';
      end if;
      v_error := public.draft_pick_error(v_cycle, v_team, p_pick);
      if v_error is not null then
        raise exception '%', v_error using errcode = 'P17TC';
      end if;
      v_person := p_pick;
      v_status := 'picked';
    when 'auto' then
      v_person := public.draft_first_legal_pick(v_cycle, v_team);
      if v_person is null then
        raise exception 'no_legal_pick: the current team has no legal pick — use draft-skip'
          using errcode = 'P17TC';
      end if;
      v_status := 'auto_picked';
    when 'skip' then
      v_status := 'skipped';
  end case;

  v_seq := public.draft_apply_pick(v_cycle, v_team, v_person, p_action, v_actor);
  select * into ds from public.draft_state where cycle = v_cycle;
  select count(*) into v_pool
    from public.draft_pool dp
    join public.people pl on pl.id = dp.person_id
    where dp.cycle = v_cycle and pl.team_id is null;
  return public.draft_turn_state(ds) || jsonb_build_object('status', v_status,
    'seq', v_seq, 'teamId', v_team, 'personId', v_person, 'poolRemaining', v_pool);
end;
$$;

create function public.draft_pick(p_captain uuid, p_pick uuid, p_turn_seq bigint)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select public.draft_move('pick', p_turn_seq, p_captain, p_pick);
$$;

create function public.draft_skip(p_turn_seq bigint)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select public.draft_move('skip', p_turn_seq, null, null);
$$;

create function public.draft_auto_pick(p_turn_seq bigint)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select public.draft_move('auto', p_turn_seq, null, null);
$$;

-- ---------------------------------------------------------------------------
-- (d) Reset paths: the pool snapshot dies with the rest of the chain.
--     (create or replace: identical bodies plus draft_pool in the truncate
--     list; host_clock_reset keeps leaving the chain alone by design.)
-- ---------------------------------------------------------------------------
create or replace function public.clear_onboarding_chain(p_stop_clock boolean default false)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  gs public.game_state;
begin
  -- Lock order: game_state FIRST, so a concurrent poll holding draft_state
  -- can only block this transaction, never deadlock with it.
  select * into gs from public.game_state where id = 1 for update;
  if gs.game_start is not null and gs.ended_at is null then
    if not p_stop_clock then
      raise exception 'A live game is running — stop the clock before resetting onboarding'
        using errcode = 'P17TC';
    end if;
    update public.game_state set game_start = null, ended_at = null where id = 1;
    delete from public.evidence_intents where true;
  end if;
  truncate public.draft_state, public.trivia_attempts, public.captain_offers,
    public.draft_log, public.draft_order, public.draft_pool;
  update public.teams set captain_person_id = null where true;
  update public.people set team_id = null where true;
end;
$$;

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

  -- The full reseed is the sanctioned way to change teams during a live
  -- game: marker-scoped like app.person_rename, transaction-local, so the
  -- P-1519 teams guard steps aside for exactly this transaction.
  perform set_config('app.force_team_change', 'true', true);

  -- FK-safe wipe (same shape as section (a)): an explicit null of the
  -- captains clears the only people back-reference, and the ordered DELETEs
  -- let bug_reports survive (task_id/team_id land on SET NULL).
  -- player_pairs is deliberately absent: P-1518's 20261229000001 drops the
  -- table, so a truncate here would break the fresh-DB chain.
  truncate public.draft_state, public.vote_decisions, public.bonus_awards, public.bonus_votes,
    public.media, public.submissions, public.evidence_intents,
    public.narrator_posts,
    public.trivia_attempts, public.captain_offers, public.draft_log,
    public.draft_order, public.draft_pool;
  update public.teams set captain_person_id = null where true;
  delete from public.people where true;
  delete from public.tasks where true;
  delete from public.teams where true;
  delete from public.bonuses where true;
  delete from public.categories where true;
  delete from public.trivia_questions where true;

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
-- (e) Grants + RLS + realtime. draft_pool joins the public draft surfaces.
-- ---------------------------------------------------------------------------
alter table public.draft_pool enable row level security;

create policy "public read draft pool" on public.draft_pool
  for select to anon using (true);

revoke all on public.draft_pool from anon, authenticated, public;
grant select on public.draft_pool to service_role;
grant select on public.draft_pool to anon;

revoke all on function
  public.start_draft(),
  public.draft_pick(uuid, uuid, bigint),
  public.draft_skip(bigint),
  public.draft_auto_pick(bigint),
  public.draft_move(text, bigint, uuid, uuid),
  public.draft_turn_state(public.draft_state),
  public.draft_advance(int, int),
  public.draft_apply_pick(int, uuid, uuid, text, text),
  public.draft_pick_error(int, uuid, uuid),
  public.draft_team_sizes(int),
  public.draft_first_legal_pick(int, uuid),
  public.draft_feasible_after(int, uuid, uuid),
  public.draft_snake_ordinal(int, int)
  from public, anon, authenticated;
grant execute on function
  public.start_draft(),
  public.draft_pick(uuid, uuid, bigint),
  public.draft_skip(bigint),
  public.draft_auto_pick(bigint)
  to service_role;

alter publication supabase_realtime add table public.draft_pool;
