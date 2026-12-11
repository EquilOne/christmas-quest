-- Vote-task gate: a `vote` bonus ballot opens only once every team in the
-- CURRENT game has at least one approved submission on the bonus's task, or
-- once the game has ended.
--
-- A vote-task submission is an ordinary submission (it keeps the task's
-- normal points); the ballot only decides the "best entry" award. Casting it
-- while the field is still filling would tally a partial field, so the gate
-- waits. The team set is read from public.teams on every call — teams added
-- or deleted mid-game close or open the vote with them, and nothing here
-- assumes a roster size. An ended game lifts the gate outright: the game is
-- over, so ballots on what was entered remain valid (close_vote still only
-- counts submissions inside the game window).
--
-- A vote also needs something to choose between: fewer than two approved
-- entries on the task is no contest, so ballots are refused until a second
-- entry lands and close_vote awards nothing (the bonus stays active so a
-- later entry can still turn it into a real vote).
--
-- The gate is a dedicated errcode (P17VG) distinct from every other
-- cast_bonus_vote rejection, so the client can tell "voting is not open yet"
-- from "this ballot is not eligible".

-- Approved entries on the bonus's task: the contest size. Shared by the
-- predicate and the ballot gate so the "at least two" rule lives in one
-- place. Internal (the predicate is the public surface) — the caller is
-- always a security definer function owned by the migration role.
create or replace function public.vote_contest_count(p_task text)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer from public.submissions s
  where s.task_id::text = p_task and s.status = 'approved';
$$;

-- The team gate alone: ended game, or no team lacks an approved entry on the
-- task. Internal, same reason as the count.
create or replace function public.vote_teams_entered(p_task text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  ended timestamptz;
begin
  select ended_at into ended from public.game_state where id = 1;
  if ended is not null then return true; end if;
  return not exists (
    select 1 from public.teams t
    where not exists (
      select 1 from public.submissions s
      where s.team_id = t.id
        and s.task_id::text = p_task
        and s.status = 'approved'));
end;
$$;

-- Authoritative read-only predicate for the same rule, so the UI can call it
-- (or mirror it) instead of duplicating the team/submission logic. It answers
-- the whole question a vote card asks — "would a ballot land right now?" —
-- so it also requires the bonus itself to be open for player votes
-- (active, not host-judged), exactly like cast_bonus_vote.
-- Granted to anon/authenticated: it reads only game_state.ended_at, the team
-- list, and approved submissions on the task — all already public read data —
-- and returns a single boolean, so it leaks nothing new.
create or replace function public.vote_is_open(p_bonus uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  b public.bonuses;
begin
  select * into b from public.bonuses where id = p_bonus;
  if not found or b.rule_type <> 'vote' or not b.active or b.config->>'judged' = 'true' then
    return false;
  end if;
  return public.vote_contest_count(b.config->>'task_id') >= 2
    and public.vote_teams_entered(b.config->>'task_id');
end;
$$;

-- Same body as 20261228000001_identity.sql (e3) with the gate added after
-- every existing eligibility check: an ineligible ballot still fails with its
-- own message, and the gate only fires on an otherwise-valid ballot.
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
  if not public.vote_teams_entered(b.config->>'task_id') then
    raise exception 'Voting opens when every team has entered — or when the game ends'
      using errcode = 'P17VG';
  end if;
  if public.vote_contest_count(b.config->>'task_id') < 2 then
    raise exception 'Voting needs at least two entries — there is nothing to choose between yet'
      using errcode = 'P17VG';
  end if;
  insert into public.bonus_votes (bonus_id, submission_id, person_id, voter_name)
    values (b.id, s.id, voter.id, voter.name)
    on conflict (bonus_id, person_id) do update
      set submission_id = excluded.submission_id,
          voter_name = excluded.voter_name,
          created_at = now();
end;
$$;

revoke all on function public.vote_contest_count(text) from public, anon, authenticated;
grant execute on function public.vote_contest_count(text) to service_role;

revoke all on function public.vote_teams_entered(text) from public, anon, authenticated;
grant execute on function public.vote_teams_entered(text) to service_role;

revoke all on function public.vote_is_open(uuid) from public;
grant execute on function public.vote_is_open(uuid) to anon, authenticated, service_role;

revoke all on function public.cast_bonus_vote(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.cast_bonus_vote(uuid, uuid, uuid) to service_role;

-- close_vote keeps its tally (person ballots, eligibility re-checked at tally
-- time). New: a closed round with fewer than two approved entries is no
-- contest — nothing is awarded, no decision is recorded, and the bonus stays
-- active so a later second entry can still make it a real vote. Everything
-- else about the host action is unchanged (host code gates the caller; the
-- ballot gate above does not apply to closing).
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
    if public.vote_contest_count(b.config->>'task_id') < 2 then
      return jsonb_build_object('awarded', false, 'reason', 'no contest');
    end if;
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
