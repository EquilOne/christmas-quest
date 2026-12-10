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
-- stays the ORDER authority; the snake maps position to ordinal:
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
-- to people where team_id is null. small_team is read LIVE at pick time:
-- the snapshot pins WHO drafts, not their flags.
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
-- terminating no matter what the live flags do mid-draft.
--
-- Lock order (extends P-1519's): game_state (FOR SHARE, reset
-- serialization) -> draft_state (FOR UPDATE, the writer serializer every
-- draft writer holds) -> trivia_attempts -> captain_offers -> teams ->
-- people. draft_pool is read only under the draft_state lock (no row
-- locks); draft_log rows are written while draft_state is held, so seq
-- allocation serializes. Resets keep game_state first, so reset-vs-pick
-- blocks, never deadlocks.
--
-- Violations raise errcode 'P17TC' (host-op maps it to 409) with an
-- actionable code prefixing the message: not_turn, full, flagged_spread,
-- would_strand, not_in_pool, already_drafted, wrong_phase, no_legal_pick.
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
  primary key (cycle, person_id)
);

alter table public.draft_state
  add column if not exists current_team_id uuid references public.teams (id)
    on delete set null;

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

-- Would the remaining pool still be seatable if p_pick joined p_team (both
-- null: evaluate the state as it stands)? Returns false when the pick
-- would strand someone. See the header for the capacity-loss model.
create function public.draft_feasible_after(p_pick uuid default null, p_team uuid default null)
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
  v_cyc int;
  v_rem bigint;
  v_loss bigint;
  v_k1 bigint;
  v_g bigint;
  v_c int;
begin
  select cycle into v_cyc from public.draft_state order by cycle desc limit 1;
  if v_cyc is null then
    return true;
  end if;
  for t in select id from public.teams order by id loop
    select count(*), coalesce(bool_or(pm.small_team), false)
      into v_size, v_flag
      from public.people pm
      where pm.team_id = t.id;
    if p_pick is not null and p_team = t.id then
      v_size := v_size + 1;
      v_flag := v_flag or coalesce(
        (select p.small_team from public.people p where p.id = p_pick), false);
    end if;
    v_free := v_free + greatest((case when v_flag then 4 else 5 end) - v_size, 0);
    v_flagcap := v_flagcap + greatest(4 - v_size, 0);
    if v_flag then
      v_small_free := v_small_free + greatest(4 - v_size, 0);
    elsif v_size <= 3 then
      v_conv := v_conv || (4 - v_size);
    end if;
  end loop;
  select count(*) filter (where pl.small_team),
         count(*) filter (where not pl.small_team)
    into v_f, v_u
    from public.draft_pool dp
    join public.people pl on pl.id = dp.person_id
    where dp.cycle = v_cyc and pl.team_id is null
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

-- The first (join order: created_at, id) pool person the given team may
-- legally draft: capacity, spread, and completion feasibility all pass.
-- This is the single definition of "has a legal pick".
create function public.draft_first_legal_pick(p_team uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  x record;
  v_size int;
  v_flag boolean;
begin
  if p_team is null then
    return null;
  end if;
  select count(*), coalesce(bool_or(pm.small_team), false)
    into v_size, v_flag
    from public.people pm
    where pm.team_id = p_team;
  for x in
    select pl.id, pl.small_team
    from public.draft_pool dp
    join public.people pl on pl.id = dp.person_id
    where pl.team_id is null
    order by pl.created_at, pl.id
  loop
    if x.small_team then
      if v_size > 3 then
        continue;
      end if;
      if v_flag and exists (
        select 1 from public.teams t2
        where t2.id <> p_team
          and not exists (select 1 from public.people pm2
                          where pm2.team_id = t2.id and pm2.small_team)
          and (select count(*) from public.people pm3
               where pm3.team_id = t2.id) <= 3
          and public.draft_feasible_after(x.id, t2.id)
      ) then
        continue;
      end if;
    else
      if v_size >= (case when v_flag then 4 else 5 end) then
        continue;
      end if;
    end if;
    if public.draft_feasible_after(x.id, p_team) then
      return x.id;
    end if;
  end loop;
  return null;
end;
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
  update public.people set team_id = p_team where id = p_person;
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
  v_nteam int;
  v_team uuid;
  v_checked int := 0;
  v_pool int;
begin
  if p_start is not null then
    v_pos := p_start;
  else
    select current_pick_index + 1 into v_pos
      from public.draft_state where cycle = p_cycle;
  end if;
  select count(*) into v_nt from public.draft_order where cycle = p_cycle;
  select count(*) into v_nteam from public.teams;
  if v_nt = 0 or v_nteam = 0 then
    update public.draft_state set phase = 'complete', current_team_id = null
      where cycle = p_cycle;
    insert into public.draft_log (cycle, seq, team_id, person_id, action, actor)
      values (p_cycle,
        (select coalesce(max(l.seq), 0)
         from public.draft_log l where l.cycle = p_cycle) + 1,
        null, null, 'complete', 'system');
    return;
  end if;
  loop
    select count(*) into v_pool
      from public.draft_pool dp
      join public.people pl on pl.id = dp.person_id
      where dp.cycle = p_cycle and pl.team_id is null;
    if v_pool = 0 then
      update public.draft_state set phase = 'complete', current_team_id = null
        where cycle = p_cycle;
      insert into public.draft_log (cycle, seq, team_id, person_id, action, actor)
        values (p_cycle,
          (select coalesce(max(l.seq), 0)
           from public.draft_log l where l.cycle = p_cycle) + 1,
          null, null, 'complete', 'system');
      return;
    end if;
    exit when v_checked >= 2 * v_nt;
    select d.team_id into v_team from public.draft_order d
      where d.cycle = p_cycle
        and d.ordinal = public.draft_snake_ordinal(v_pos, v_nt);
    if public.draft_first_legal_pick(v_team) is not null then
      exit;
    end if;
    insert into public.draft_log (cycle, seq, team_id, person_id, action, actor)
      values (p_cycle,
        (select coalesce(max(l.seq), 0)
         from public.draft_log l where l.cycle = p_cycle) + 1,
        v_team, null, 'auto', 'system');
    v_pos := v_pos + 1;
    v_checked := v_checked + 1;
  end loop;
  update public.draft_state
    set current_pick_index = v_pos,
        current_team_id = (select d.team_id from public.draft_order d
          where d.cycle = p_cycle
            and d.ordinal = public.draft_snake_ordinal(v_pos, v_nt))
    where cycle = p_cycle;
end;
$$;

-- ---------------------------------------------------------------------------
-- (c) Entry points. All service_role (host-op): draft-pick is the player
--     action (the captain's session personId is the caller), the rest are
--     host actions.
-- ---------------------------------------------------------------------------

-- Host: open the draft. Requires P-1519's 'draft' phase (every captain
-- accepted, draft_order materialized). Snapshots the pool ONCE and parks
-- the turn on the first team with a legal pick; a snapshot that can never
-- complete is refused (rollback removes it) instead of wedging mid-draft.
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
  if v_nt = 0 then
    raise exception 'wrong_phase: the draft order is missing' using errcode = 'P17TC';
  end if;
  if exists (select 1 from public.draft_pool dp where dp.cycle = v_cyc) then
    select * into ds from public.draft_state where cycle = v_cyc;
    select count(*) into v_pool
      from public.draft_pool dp
      join public.people pl on pl.id = dp.person_id
      where dp.cycle = v_cyc and pl.team_id is null;
    return jsonb_build_object('status', 'already_started', 'cycle', v_cyc,
      'pool', v_pool, 'phase', ds.phase,
      'currentPickIndex', ds.current_pick_index, 'currentTeamId', ds.current_team_id);
  end if;
  insert into public.draft_pool (cycle, person_id)
    select v_cyc, p.id
    from public.people p
    where p.team_id is null
      and not exists (select 1 from public.teams t where t.captain_person_id = p.id);
  select count(*) into v_pool from public.draft_pool where cycle = v_cyc;
  if not public.draft_feasible_after(null, null) then
    raise exception 'would_strand: this pool cannot be seated by these teams — use restart-captains and adjust the teams'
      using errcode = 'P17TC';
  end if;
  perform public.draft_advance(v_cyc, 0);
  select * into ds from public.draft_state where cycle = v_cyc;
  return jsonb_build_object(
    'status', case when ds.phase = 'complete' then 'complete' else 'started' end,
    'cycle', v_cyc, 'pool', v_pool, 'phase', ds.phase,
    'currentPickIndex', ds.current_pick_index, 'currentTeamId', ds.current_team_id);
end;
$$;

-- Player (captain): draft one pool person for the currently-picking team.
-- Phase, turn, pool membership, capacity 5/4, spread, and completion
-- feasibility are all checked in THIS transaction with the documented lock
-- order; the log row, the seat, and the turn advance commit atomically.
create function public.draft_pick(p_captain uuid, p_pick uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ds public.draft_state;
  px public.people;
  v_cyc int;
  v_pos int;
  v_nt int;
  v_team uuid;
  v_size int;
  v_flag boolean;
  v_seq bigint;
  v_pool int;
  v_captain_name text;
begin
  if p_captain is null or p_pick is null then
    raise exception 'captain personId and pickPersonId are required';
  end if;
  perform 1 from public.game_state where id = 1 for share;
  select * into ds from public.draft_state order by cycle desc limit 1 for update;
  if not found or ds.phase is distinct from 'draft' then
    raise exception 'wrong_phase: the draft is not running (phase: %)',
      coalesce(ds.phase, 'none') using errcode = 'P17TC';
  end if;
  v_cyc := ds.cycle;
  v_pos := ds.current_pick_index;
  select count(*) into v_nt from public.draft_order where cycle = v_cyc;
  v_team := null;
  if v_nt > 0 then
    select d.team_id into v_team from public.draft_order d
      where d.cycle = v_cyc
        and d.ordinal = public.draft_snake_ordinal(v_pos, v_nt);
  end if;
  if v_team is null then
    raise exception 'wrong_phase: the draft order is missing' using errcode = 'P17TC';
  end if;
  -- Turn check: the caller must be the CAPTAIN of the currently-picking
  -- team (captains are identified by their session person id).
  if not exists (
    select 1 from public.teams t
    where t.id = v_team and t.captain_person_id = p_captain
  ) then
    raise exception 'not_turn: it is not your team''s turn to pick'
      using errcode = 'P17TC';
  end if;
  select * into px from public.people where id = p_pick;
  if not found then
    raise exception 'not_in_pool: no such person' using errcode = 'P17TC';
  end if;
  if exists (select 1 from public.teams t where t.captain_person_id = p_pick) then
    raise exception 'not_in_pool: captains are not draftable' using errcode = 'P17TC';
  end if;
  if not exists (
    select 1 from public.draft_pool dp
    where dp.cycle = v_cyc and dp.person_id = p_pick
  ) then
    raise exception 'not_in_pool: this player is not in the draft pool (joined after the draft started?)'
      using errcode = 'P17TC';
  end if;
  if px.team_id is not null then
    raise exception 'already_drafted: this player is already on a team'
      using errcode = 'P17TC';
  end if;
  select count(*), coalesce(bool_or(pm.small_team), false)
    into v_size, v_flag
    from public.people pm
    where pm.team_id = v_team;
  if px.small_team then
    if v_size > 3 then
      raise exception 'full: a team with a small-team player holds at most 4'
        using errcode = 'P17TC';
    end if;
    -- Spread (doubling guard): blocked while another flagless team with
    -- room could legally receive this player.
    if v_flag and exists (
      select 1 from public.teams t2
      where t2.id <> v_team
        and not exists (select 1 from public.people pm2
                        where pm2.team_id = t2.id and pm2.small_team)
        and (select count(*) from public.people pm3
             where pm3.team_id = t2.id) <= 3
        and public.draft_feasible_after(p_pick, t2.id)
    ) then
      raise exception 'flagged_spread: spread small-team players across teams first'
        using errcode = 'P17TC';
    end if;
  else
    if v_size >= (case when v_flag then 4 else 5 end) then
      raise exception 'full: this team is at capacity' using errcode = 'P17TC';
    end if;
  end if;
  if not public.draft_feasible_after(p_pick, v_team) then
    raise exception 'would_strand: this pick leaves someone unplaceable'
      using errcode = 'P17TC';
  end if;
  -- Lock order: teams before people.
  perform 1 from public.teams where id = v_team for update;
  select name into v_captain_name from public.people where id = p_captain;
  v_seq := public.draft_apply_pick(v_cyc, v_team, p_pick, 'pick', v_captain_name);
  select * into ds from public.draft_state where cycle = v_cyc;
  select count(*) into v_pool
    from public.draft_pool dp
    join public.people pl on pl.id = dp.person_id
    where dp.cycle = v_cyc and pl.team_id is null;
  return jsonb_build_object('status', 'picked', 'seq', v_seq, 'teamId', v_team,
    'personId', p_pick, 'phase', ds.phase,
    'currentPickIndex', ds.current_pick_index, 'currentTeamId', ds.current_team_id,
    'poolRemaining', v_pool);
end;
$$;

-- Host: pass this turn (logged 'skip', actor 'host'). The sweep still runs:
-- the next team is parked only when it has a legal pick.
create function public.draft_skip()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ds public.draft_state;
  v_cyc int;
  v_pos int;
  v_nt int;
  v_team uuid;
  v_seq bigint;
  v_pool int;
begin
  perform 1 from public.game_state where id = 1 for share;
  select * into ds from public.draft_state order by cycle desc limit 1 for update;
  if not found or ds.phase is distinct from 'draft' then
    raise exception 'wrong_phase: the draft is not running (phase: %)',
      coalesce(ds.phase, 'none') using errcode = 'P17TC';
  end if;
  v_cyc := ds.cycle;
  v_pos := ds.current_pick_index;
  select count(*) into v_nt from public.draft_order where cycle = v_cyc;
  select d.team_id into v_team from public.draft_order d
    where d.cycle = v_cyc
      and d.ordinal = public.draft_snake_ordinal(v_pos, v_nt);
  if v_team is null then
    raise exception 'wrong_phase: the draft order is missing' using errcode = 'P17TC';
  end if;
  v_seq := (select coalesce(max(l.seq), 0)
            from public.draft_log l where l.cycle = v_cyc) + 1;
  insert into public.draft_log (cycle, seq, team_id, person_id, action, actor)
    values (v_cyc, v_seq, v_team, null, 'skip', 'host');
  perform public.draft_advance(v_cyc);
  select * into ds from public.draft_state where cycle = v_cyc;
  select count(*) into v_pool
    from public.draft_pool dp
    join public.people pl on pl.id = dp.person_id
    where dp.cycle = v_cyc and pl.team_id is null;
  return jsonb_build_object('status', 'skipped', 'seq', v_seq, 'teamId', v_team,
    'phase', ds.phase, 'currentPickIndex', ds.current_pick_index,
    'currentTeamId', ds.current_team_id, 'poolRemaining', v_pool);
end;
$$;

-- Host: draft the deterministic first legal pool person for the current
-- team (join order: created_at, id), logged 'auto', actor 'host'.
create function public.draft_auto_pick()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ds public.draft_state;
  v_cyc int;
  v_pos int;
  v_nt int;
  v_team uuid;
  v_person uuid;
  v_seq bigint;
  v_pool int;
begin
  perform 1 from public.game_state where id = 1 for share;
  select * into ds from public.draft_state order by cycle desc limit 1 for update;
  if not found or ds.phase is distinct from 'draft' then
    raise exception 'wrong_phase: the draft is not running (phase: %)',
      coalesce(ds.phase, 'none') using errcode = 'P17TC';
  end if;
  v_cyc := ds.cycle;
  v_pos := ds.current_pick_index;
  select count(*) into v_nt from public.draft_order where cycle = v_cyc;
  select d.team_id into v_team from public.draft_order d
    where d.cycle = v_cyc
      and d.ordinal = public.draft_snake_ordinal(v_pos, v_nt);
  if v_team is null then
    raise exception 'wrong_phase: the draft order is missing' using errcode = 'P17TC';
  end if;
  v_person := public.draft_first_legal_pick(v_team);
  if v_person is null then
    raise exception 'no_legal_pick: the current team has no legal pick — use draft-skip'
      using errcode = 'P17TC';
  end if;
  v_seq := public.draft_apply_pick(v_cyc, v_team, v_person, 'auto', 'host');
  select * into ds from public.draft_state where cycle = v_cyc;
  select count(*) into v_pool
    from public.draft_pool dp
    join public.people pl on pl.id = dp.person_id
    where dp.cycle = v_cyc and pl.team_id is null;
  return jsonb_build_object('status', 'auto_picked', 'seq', v_seq, 'teamId', v_team,
    'personId', v_person, 'phase', ds.phase,
    'currentPickIndex', ds.current_pick_index, 'currentTeamId', ds.current_team_id,
    'poolRemaining', v_pool);
end;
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
    delete from public.evidence_intents;
  end if;
  truncate public.trivia_attempts, public.captain_offers, public.draft_log,
    public.draft_order, public.draft_state, public.draft_pool;
  update public.teams set captain_person_id = null;
  update public.people set team_id = null;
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
  truncate public.vote_decisions, public.bonus_awards, public.bonus_votes,
    public.media, public.submissions, public.evidence_intents,
    public.narrator_posts,
    public.trivia_attempts, public.captain_offers, public.draft_log,
    public.draft_order, public.draft_state, public.draft_pool;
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

-- ---------------------------------------------------------------------------
-- (e) Grants + RLS + realtime. draft_pool joins the public draft surfaces.
-- ---------------------------------------------------------------------------
alter table public.draft_pool enable row level security;

create policy "public read draft pool" on public.draft_pool
  for select to anon using (true);

revoke all on public.draft_pool from anon, authenticated, public;
grant select, insert, update, delete on public.draft_pool to service_role;
grant select on public.draft_pool to anon;

revoke all on function
  public.start_draft(),
  public.draft_pick(uuid, uuid),
  public.draft_skip(),
  public.draft_auto_pick(),
  public.draft_advance(int, int),
  public.draft_apply_pick(int, uuid, uuid, text, text),
  public.draft_first_legal_pick(uuid),
  public.draft_feasible_after(uuid, uuid),
  public.draft_snake_ordinal(int, int)
  from public, anon, authenticated;
grant execute on function
  public.start_draft(),
  public.draft_pick(uuid, uuid),
  public.draft_skip(),
  public.draft_auto_pick()
  to service_role;

alter publication supabase_realtime add table public.draft_pool;
