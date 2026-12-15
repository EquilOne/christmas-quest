-- P-1529 quiz-style ballot (owner spec 2026-12-13, confirmed 2026-12-15).
--
-- Replaces the per-task instant vote and its team-count gate (see
-- 20270110000002_vote_task_gate.sql, superseded here):
--
--   * The host taps Open votes. Nothing votes before that, and votes never
--     open on their own when the game ends. `game_state.votes_open_at` is the
--     one switch; null means no ballot is being collected.
--   * A player fills ONE ballot across every votable task that has an entry
--     they are allowed to pick (quiz-style: one set at a time in the UI). A
--     pick is required for each such task — no skipping — and the ballot is
--     final: one row in vote_ballots per person, forever, for that game.
--   * A task with a single eligible entry still takes a pick (the player
--     marks it) and is auto-awarded when the host closes, per the owner call.
--   * The old team-count gate is gone: opening, awarding, and balloting no
--     longer wait for every team to enter.
--   * Unchanged: normal task points (a vote task scores like any other task),
--     one vote per task per person, no vote for your own team's entry,
--     plurality with the configured earliest/latest tiebreak, host
--     open/close/award, judged mode (record_awards), and live scoring.
--
-- cast_bonus_vote survives as the single-pick primitive shared by
-- submit_ballot and the test fixtures that pin tally semantics; it stays
-- service_role only and no longer gates on the team set.

-- ---------------------------------------------------------------------------
-- The host switch and the ballot record.
-- ---------------------------------------------------------------------------
alter table public.game_state add column votes_open_at timestamptz;

comment on column public.game_state.votes_open_at is
  'Host opened the quiz ballot (P-1529); null = no ballot is being collected.';

create table public.vote_ballots (
  person_id uuid primary key references public.people (id) on delete cascade,
  submitted_at timestamptz not null default clock_timestamp(),
  picks integer not null default 0 check (picks >= 0)
);

alter table public.vote_ballots enable row level security;

create policy "public read vote ballots" on public.vote_ballots
  for select to anon using (true);

grant select on public.vote_ballots to anon;
grant select, insert, update, delete on public.vote_ballots to service_role;

revoke insert, update, delete, truncate, references, trigger
  on public.vote_ballots from anon, authenticated, public;

-- ---------------------------------------------------------------------------
-- The authoritative "may I ballot on this bonus right now" predicate. The
-- client mirrors it from votes_open_at + the bonus row; the server is the
-- authority, including for the vote-open notification below.
-- ---------------------------------------------------------------------------
create or replace function public.vote_is_open(p_bonus uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select gs.votes_open_at is not null
      and b.rule_type = 'vote'
      and b.active
      and b.config->>'judged' is distinct from 'true'
      and exists (
        select 1 from public.tasks t
        where t.id::text = b.config->>'task_id' and t.votable)
    from public.bonuses b
    cross join public.game_state gs
    where b.id = p_bonus and gs.id = 1), false);
$$;

revoke all on function public.vote_is_open(uuid) from public;
grant execute on function public.vote_is_open(uuid) to anon, authenticated, service_role;

-- The team-count gate is retired with the spec that introduced it.
drop function public.vote_teams_entered(text);
drop function public.vote_contest_count(text);

-- ---------------------------------------------------------------------------
-- One pick: the primitive. Same eligibility as before (approved entry on the
-- bonus's task, voter seated on a different team) minus the team gate and the
-- two-entry rule — a single-entry task is a valid contest now.
-- ---------------------------------------------------------------------------
create or replace function public.cast_bonus_vote(p_bonus uuid, p_submission uuid, p_person uuid)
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

-- ---------------------------------------------------------------------------
-- The player ballot: every pick at once, final.
-- ---------------------------------------------------------------------------
create function public.submit_ballot(p_person uuid, p_picks jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  gs public.game_state;
  voter public.people;
  pick record;
  b public.bonuses;
  s public.submissions;
  task_id text;
  seen_bonus uuid[] := '{}';
  seen_task text[] := '{}';
  missing text;
  total integer;
begin
  select * into strict gs from public.game_state where id = 1 for share;
  if gs.votes_open_at is null then
    raise exception 'Voting is not open' using errcode = 'P17VO';
  end if;
  select * into strict voter from public.people where id = p_person for share;
  if voter.team_id is null then
    raise exception 'Only seated players vote — join a team first' using errcode = 'P17VB';
  end if;
  if exists (select 1 from public.vote_ballots where person_id = voter.id) then
    raise exception 'Your ballot is already in — it cannot be changed' using errcode = 'P17VB';
  end if;
  if jsonb_typeof(p_picks) is distinct from 'array' then
    raise exception 'Ballot must be a list of picks' using errcode = 'P17VB';
  end if;

  total := jsonb_array_length(p_picks);
  if total = 0 then
    raise exception 'Pick an entry for every votable task' using errcode = 'P17VB';
  end if;

  -- The ballot row is the finality lock: a racing second submit hits the
  -- primary key instead of writing a second ballot. Map that race onto the
  -- same P17VB answer a slower duplicate gets, never a raw 23505.
  begin
    insert into public.vote_ballots (person_id) values (voter.id);
  exception when unique_violation then
    raise exception 'Your ballot is already in — it cannot be changed' using errcode = 'P17VB';
  end;

  for pick in
    select "bonusId", "submissionId"
    from jsonb_to_recordset(p_picks) as x("bonusId" uuid, "submissionId" uuid)
  loop
    if pick."bonusId" is null or pick."submissionId" is null then
      raise exception 'Every pick needs a vote and an entry' using errcode = 'P17VB';
    end if;
    select * into strict b from public.bonuses where id = pick."bonusId";
    task_id := b.config->>'task_id';
    if b.rule_type <> 'vote' or b.config->>'judged' = 'true' or not b.active
      or not exists (select 1 from public.tasks t where t.id::text = task_id and t.votable)
    then
      raise exception 'That vote is not on this ballot' using errcode = 'P17VB';
    end if;
    if b.id = any(seen_bonus) or task_id = any(seen_task) then
      raise exception 'One pick per task' using errcode = 'P17VB';
    end if;
    seen_bonus := seen_bonus || b.id;
    seen_task := seen_task || task_id;
    -- Same eligibility the low-level pick enforces, re-raised as a ballot
    -- error so the screen speaks one code for every rejection.
    select * into strict s from public.submissions where id = pick."submissionId";
    if s.status <> 'approved' or s.task_id::text is distinct from task_id then
      raise exception 'Every pick must be an approved submission on the voting task'
        using errcode = 'P17VB';
    end if;
    if s.team_id = voter.team_id then
      raise exception 'Vote for another team''s entry — you cannot pick your own team'
        using errcode = 'P17VB';
    end if;
    perform public.cast_bonus_vote(b.id, s.id, voter.id);
  end loop;

  -- No skipping: every votable task with an entry this player may pick needs
  -- a pick. Tasks with nothing to choose between (no entries, or only their
  -- own team's) are absent from the ballot by construction. The entry must
  -- also fall inside the game window the tally counts (award_vote_round), so
  -- nobody is forced to pick an entry that cannot win.
  select string_agg(t.title, ', ' order by t.title) into missing
  from public.tasks t
  where t.votable
    and exists (
      select 1 from public.bonuses b2
      where b2.rule_type = 'vote' and b2.active
        and b2.config->>'judged' is distinct from 'true'
        and b2.config->>'task_id' = t.id::text)
    and exists (
      select 1 from public.submissions s2
      where s2.task_id = t.id and s2.status = 'approved'
        and s2.team_id <> voter.team_id
        and gs.game_start is not null
        and (gs.test_mode
          or s2.created_at < gs.game_start + make_interval(mins => gs.hard_limit_minutes))
        and (gs.ended_at is null or s2.created_at <= gs.ended_at))
    and not (t.id::text = any(seen_task));
  if missing is not null then
    raise exception 'Pick an entry for every votable task — still missing: %', missing
      using errcode = 'P17VB';
  end if;

  update public.vote_ballots set picks = total where person_id = voter.id;
  return jsonb_build_object('picks', total, 'tasks', cardinality(seen_task));
end;
$$;

-- ---------------------------------------------------------------------------
-- Award one round. Internal: close_vote locks and validates the round first,
-- close_votes walks every open round in one transaction.
-- ---------------------------------------------------------------------------
create function public.award_vote_round(p_bonus uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  gs public.game_state;
  b public.bonuses;
  win record;
  award public.bonus_awards;
  entry_count integer;
  single record;
begin
  select * into strict gs from public.game_state where id = 1 for share;
  select * into strict b from public.bonuses where id = p_bonus for update;

  insert into public.vote_decisions (bonus_id, round, award_id, votes)
    values (b.id, b.vote_round, null, 0)
    on conflict (bonus_id, round) do update
      set award_id = null, votes = 0, closed_at = clock_timestamp();

  -- Eligible entries: approved on the vote task, inside the game window
  -- (test mode ignores the hard stop; nothing after the end counts). One
  -- scratch table per call: close_votes awards several rounds in one
  -- transaction, so it is dropped and rebuilt each time.
  drop table if exists pg_temp.vote_entries;
  create temporary table pg_temp.vote_entries on commit drop as
    select s.id, s.team_id from public.submissions s
    where s.task_id::text = b.config->>'task_id' and s.status = 'approved'
      and gs.game_start is not null
      and (gs.test_mode
        or s.created_at < gs.game_start + make_interval(mins => gs.hard_limit_minutes))
      and (gs.ended_at is null or s.created_at <= gs.ended_at);
  select count(*) into entry_count from pg_temp.vote_entries;

  update public.bonus_awards set superseded_at = clock_timestamp()
    where bonus_id = b.id and is_vote and superseded_at is null;

  if entry_count = 0 then
    update public.bonuses set active = false where id = b.id;
    return jsonb_build_object('awarded', false, 'reason', 'no entries', 'votes', 0);
  end if;

  if entry_count = 1 then
    select e.id as submission_id, e.team_id,
      (select count(*) from public.bonus_votes v
        join public.people p on p.id = v.person_id
        where v.bonus_id = b.id and v.submission_id = e.id and p.team_id <> e.team_id) as votes
      into single
    from pg_temp.vote_entries e;
    insert into public.bonus_awards (bonus_id, team_id, submission_id, awarded_at)
      values (b.id, single.team_id, single.submission_id, clock_timestamp())
      returning * into award;
    update public.vote_decisions set award_id = award.id, votes = single.votes,
      closed_at = clock_timestamp()
      where bonus_id = b.id and round = b.vote_round;
    update public.bonuses set active = false where id = b.id;
    return jsonb_build_object('awarded', true, 'reason', 'single entry',
      'submissionId', award.submission_id, 'teamId', award.team_id, 'votes', single.votes);
  end if;

  select s.id as submission_id, s.team_id, count(*) as votes into win
  from public.bonus_votes v
    join public.submissions s on s.id = v.submission_id
    join public.people p on p.id = v.person_id
  where v.bonus_id = b.id and s.status = 'approved' and p.team_id <> s.team_id
    and s.task_id::text = b.config->>'task_id'
    and s.id in (select e.id from pg_temp.vote_entries e)
  group by s.id, s.team_id, s.created_at
  order by count(*) desc,
    case when b.config->>'tiebreak' = 'latest' then s.created_at end desc,
    s.created_at, s.id
  limit 1;

  if win.submission_id is not null then
    insert into public.bonus_awards (bonus_id, team_id, submission_id, awarded_at)
      values (b.id, win.team_id, win.submission_id, clock_timestamp())
      returning * into award;
  end if;
  update public.vote_decisions
    set award_id = award.id, votes = coalesce(win.votes, 0), closed_at = clock_timestamp()
    where bonus_id = b.id and round = b.vote_round;
  update public.bonuses set active = false where id = b.id;

  if award.id is null then
    return jsonb_build_object('awarded', false, 'reason', 'no eligible votes', 'votes', 0);
  end if;
  return jsonb_build_object('awarded', true, 'submissionId', award.submission_id,
    'teamId', award.team_id, 'votes', win.votes);
end;
$$;

-- Host: close one round by hand (same contract as before minus the team gate,
-- plus the single-entry auto-award).
create or replace function public.close_vote(p_bonus uuid, p_round integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  b public.bonuses;
  decision public.vote_decisions;
  award public.bonus_awards;
begin
  select * into strict b from public.bonuses where id = p_bonus for update;
  if b.rule_type <> 'vote' or b.config->>'judged' = 'true' then
    raise exception 'Only player voting can be closed';
  end if;
  if b.vote_round is distinct from p_round then
    raise exception 'Voting round changed — refresh before closing';
  end if;

  if b.active then
    return public.award_vote_round(b.id);
  end if;

  select * into decision from public.vote_decisions where bonus_id = b.id and round = p_round;
  if not found then
    return jsonb_build_object('awarded', false, 'reason', 'already closed');
  end if;
  select * into award from public.bonus_awards where id = decision.award_id;
  if award.id is null then
    return jsonb_build_object('awarded', false, 'reason', 'no eligible votes');
  end if;
  return jsonb_build_object('awarded', true, 'submissionId', award.submission_id,
    'teamId', award.team_id, 'votes', decision.votes);
end;
$$;

-- Host: open the ballot across every votable task. Idempotent — a double tap
-- cannot bump the rounds twice.
create function public.open_votes()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  gs public.game_state;
  opened integer;
begin
  select * into strict gs from public.game_state where id = 1 for update;
  if gs.votes_open_at is not null then
    return jsonb_build_object('opened', 0, 'votesOpenAt', gs.votes_open_at);
  end if;
  update public.bonuses b
    set active = true, vote_round = b.vote_round + 1
  from public.tasks t
  where b.rule_type = 'vote' and b.config->>'judged' is distinct from 'true'
    and t.id::text = b.config->>'task_id' and t.votable;
  get diagnostics opened = row_count;
  update public.game_state set votes_open_at = clock_timestamp() where id = 1
    returning votes_open_at into gs.votes_open_at;
  -- P-1531: the in-app "Voting is open" alert follows the host tap, not the
  -- game clock — the event key is per bonus per round, so a reopened round
  -- notifies again.
  perform public.queue_vote_notifications();
  return jsonb_build_object('opened', opened, 'votesOpenAt', gs.votes_open_at);
end;
$$;

-- Host: close the ballot. Every open round is awarded in this one
-- transaction, then voting is closed.
create function public.close_votes()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  gs public.game_state;
  b record;
  results jsonb := '[]'::jsonb;
  one jsonb;
begin
  select * into strict gs from public.game_state where id = 1 for update;
  if gs.votes_open_at is null then
    raise exception 'Voting is not open' using errcode = 'P17VO';
  end if;
  for b in
    select bon.id, bon.config->>'task_id' as task_id, t.title
    from public.bonuses bon
      join public.tasks t on t.id::text = bon.config->>'task_id'
    where bon.rule_type = 'vote' and bon.config->>'judged' is distinct from 'true'
      and bon.active and t.votable
    order by t.title
  loop
    one := public.award_vote_round(b.id) || jsonb_build_object('bonusId', b.id, 'taskId', b.task_id,
      'taskTitle', b.title);
    results := results || jsonb_build_array(one);
  end loop;
  update public.game_state set votes_open_at = null where id = 1;
  return jsonb_build_object('closed', jsonb_array_length(results), 'results', results,
    'ballots', (select count(*) from public.vote_ballots));
end;
$$;

revoke all on function public.cast_bonus_vote(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.cast_bonus_vote(uuid, uuid, uuid) to service_role;

revoke all on function public.submit_ballot(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.submit_ballot(uuid, jsonb) to service_role;

revoke all on function public.award_vote_round(uuid) from public, anon, authenticated;
grant execute on function public.award_vote_round(uuid) to service_role;

revoke all on function public.close_vote(uuid, integer) from public, anon, authenticated;
grant execute on function public.close_vote(uuid, integer) to service_role;

revoke all on function public.open_votes() from public, anon, authenticated;
grant execute on function public.open_votes() to service_role;

revoke all on function public.close_votes() from public, anon, authenticated;
grant execute on function public.close_votes() to service_role;

-- ---------------------------------------------------------------------------
-- Reset/wipe: a new game collects new ballots and never inherits an open
-- ballot. reset_game deletes people (the ballot row cascades), while the
-- restart and BOTH clock-reset paths keep the roster, so they delete ballots
-- explicitly. A non-wiping clock reset also clears picks, decisions, and the
-- awards linked to those decisions; submissions and other awards remain.
-- ---------------------------------------------------------------------------
do $$
declare
  patch record;
  def text;
begin
  for patch in select * from (values
    ('public.reset_game(jsonb, boolean)',
      E'    results_exported_at = null,\n    results_fingerprint = null',
      E'    votes_open_at = null,\n    results_exported_at = null,\n    results_fingerprint = null'),
    ('public.host_game_restart(boolean, numeric, numeric, numeric, integer, integer, integer, boolean)',
      'delete from public.vote_decisions where true;',
      'delete from public.vote_ballots where true; delete from public.vote_decisions where true;'),
    ('public.host_game_restart(boolean, numeric, numeric, numeric, integer, integer, integer, boolean)',
      E'    results_exported_at = null,\n    results_fingerprint = null',
      E'    votes_open_at = null,\n    results_exported_at = null,\n    results_fingerprint = null'),
    ('public.host_clock_reset(boolean, boolean)',
      '  delete from public.evidence_intents where true;',
      $reset$
  delete from public.evidence_intents where true;
  delete from public.vote_ballots where true;
  if p_wipe is not true then
    delete from public.bonus_votes where true;
    with cleared_decisions as (
      delete from public.vote_decisions where true returning award_id
    )
    delete from public.bonus_awards
      where id in (select award_id from cleared_decisions);
  end if;$reset$),
    ('public.host_clock_reset(boolean, boolean)',
      '  update public.game_state set game_start = null, ended_at = null,',
      '  update public.game_state set game_start = null, ended_at = null, votes_open_at = null,')
  ) as patches(fn, anchor, replacement) loop
    def := pg_get_functiondef(patch.fn::regprocedure);
    if strpos(def, patch.replacement) > 0 then
      continue;
    end if;
    if strpos(def, patch.anchor) = 0 then
      raise exception 'Quiz ballot: % definition drifted (missing %)', patch.fn, patch.anchor;
    end if;
    execute replace(def, patch.anchor, patch.replacement);
  end loop;
end;
$$;
