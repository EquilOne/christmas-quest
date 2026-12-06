alter table public.bonuses add column vote_round integer not null default 1;
alter table public.bonus_awards
  add column is_vote boolean not null default false,
  add column superseded_at timestamptz,
  add constraint only_vote_awards_can_be_superseded check (is_vote or superseded_at is null);

with history as (
  select a.id, row_number() over (partition by a.bonus_id order by a.awarded_at desc, a.id desc) as rank,
    first_value(a.awarded_at) over (partition by a.bonus_id order by a.awarded_at desc, a.id desc) as latest
  from public.bonus_awards a join public.bonuses b on b.id = a.bonus_id
  where b.rule_type = 'vote'
)
update public.bonus_awards a set is_vote = true, superseded_at = case when h.rank > 1 then h.latest end
from history h where a.id = h.id;

drop index public.bonus_awards_one_per_team;
create unique index bonus_awards_nonvote_dedup on public.bonus_awards
  (bonus_id, team_id, coalesce(submission_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where not is_vote;
create unique index bonus_awards_one_current_vote on public.bonus_awards (bonus_id)
  where is_vote and superseded_at is null;

create function public.set_award_kind() returns trigger
language plpgsql set search_path = public as $$
begin
  select rule_type = 'vote' into strict new.is_vote from bonuses where id = new.bonus_id;
  return new;
end $$;
create trigger set_award_kind before insert or update of bonus_id, is_vote on public.bonus_awards
  for each row execute function public.set_award_kind();

create table public.vote_decisions (
  bonus_id uuid not null references public.bonuses on delete cascade,
  round integer not null,
  award_id uuid references public.bonus_awards,
  votes bigint not null,
  closed_at timestamptz not null default clock_timestamp(),
  primary key (bonus_id, round)
);
alter table public.vote_decisions enable row level security;
revoke all on public.vote_decisions from anon, authenticated;

create function public.reopen_vote(p_bonus uuid, p_round integer) returns void
language plpgsql set search_path = public as $$
declare b bonuses;
begin
  select * into strict b from bonuses where id = p_bonus for update;
  if b.rule_type <> 'vote' or b.config->>'judged' = 'true' then
    raise exception 'Only player voting can be reopened';
  end if;
  if b.active and b.vote_round = p_round + 1 then return; end if;
  if b.active or b.vote_round is distinct from p_round then
    raise exception 'Voting round changed — refresh before reopening';
  end if;
  update bonuses set active = true, vote_round = vote_round + 1 where id = b.id;
end $$;

drop function public.close_vote(uuid);
create function public.close_vote(p_bonus uuid, p_round integer) returns jsonb
language plpgsql set search_path = public as $$
declare gs game_state; b bonuses; win record; decision vote_decisions; award bonus_awards;
begin
  select * into strict gs from game_state where id = 1 for share;
  select * into strict b from bonuses where id = p_bonus for update;
  if b.rule_type <> 'vote' or b.config->>'judged' = 'true' then
    raise exception 'Only player voting can be closed';
  end if;
  if b.vote_round is distinct from p_round then raise exception 'Voting round changed — refresh before closing'; end if;

  if b.active then
    select s.id as submission_id, s.team_id, count(*) as votes into win
    from bonus_votes v
      join submissions s on s.id = v.submission_id
      join people p on p.name = v.voter_key
    where v.bonus_id = b.id and s.status = 'approved' and p.team_id <> s.team_id
      and s.task_id::text = b.config->>'task_id'
      and s.created_at < gs.game_start + make_interval(mins => gs.hard_limit_minutes)
      and (gs.ended_at is null or s.created_at <= gs.ended_at)
    group by s.id, s.team_id, s.created_at
    order by count(*) desc,
      case when b.config->>'tiebreak' = 'latest' then s.created_at end desc,
      s.created_at, s.id
    limit 1;

    update bonus_awards set superseded_at = clock_timestamp()
      where bonus_id = b.id and is_vote and superseded_at is null;
    if win.submission_id is not null then
      insert into bonus_awards(bonus_id, team_id, submission_id, awarded_at)
      values (b.id, win.team_id, win.submission_id, clock_timestamp()) returning * into award;
    end if;
    insert into vote_decisions(bonus_id, round, award_id, votes)
      values (b.id, p_round, award.id, coalesce(win.votes, 0)) returning * into decision;
    update bonuses set active = false where id = b.id;
  else
    select * into decision from vote_decisions where bonus_id = b.id and round = p_round;
    if not found then return jsonb_build_object('awarded', false, 'reason', 'already closed'); end if;
    select * into award from bonus_awards where id = decision.award_id;
  end if;

  if award.id is null then return jsonb_build_object('awarded', false, 'reason', 'no eligible votes'); end if;
  return jsonb_build_object('awarded', true, 'submissionId', award.submission_id,
    'teamId', award.team_id, 'votes', decision.votes);
end $$;

create or replace function public.first_team_winners(cfg jsonb, gs public.game_state) returns setof uuid
language plpgsql stable set search_path = public as $$
declare tasks text[]; task text; winner submissions; seen uuid[] := '{}'; n integer := 1;
begin
  if gs.game_start is null then return; end if;
  if jsonb_typeof(cfg->'task_ids') = 'array' then
    select array_agg(lower(value #>> '{}') order by ord) into tasks
    from jsonb_array_elements(cfg->'task_ids') with ordinality as ids(value, ord)
    where jsonb_typeof(value) = 'string'
      and (value #>> '{}') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  end if;
  if tasks is not null then
    foreach task in array tasks loop
      select * into winner from submissions s where s.status = 'approved'
        and s.task_id = task::uuid and not (s.team_id = any(seen))
        and s.created_at < gs.game_start + make_interval(mins => gs.hard_limit_minutes)
        and (gs.ended_at is null or s.created_at <= gs.ended_at)
        order by s.created_at, s.id limit 1;
      if found then seen := array_append(seen, winner.team_id); return next winner.id; end if;
    end loop;
  else
    if jsonb_typeof(cfg->'n') = 'number' then
      n := floor(least(2147483647, greatest(1, (cfg->>'n')::numeric))::double precision)::integer;
    end if;
    return query select w.id from (
      select distinct on (s.team_id) s.id, s.created_at from submissions s where s.status = 'approved'
        and s.created_at < gs.game_start + make_interval(mins => gs.hard_limit_minutes)
        and (gs.ended_at is null or s.created_at <= gs.ended_at)
        order by s.team_id, s.created_at, s.id
    ) w order by w.created_at, w.id limit n;
  end if;
end $$;

create or replace function public.record_awards(items jsonb, computed boolean) returns integer
language plpgsql set search_path = public as $$
declare a record; b bonuses; gs game_state; s submissions; inserted integer := 0;
begin
  select * into strict gs from game_state where id = 1 for share;
  lock table submissions in share mode;
  for a in select * from jsonb_to_recordset(items) as x("bonusId" uuid,"teamId" uuid,"submissionId" uuid)
    order by "bonusId" loop
    select * into strict b from bonuses where id = a."bonusId" for update;
    if computed and b.rule_type <> 'first_team' then raise exception 'Only first-team awards can be backfilled'; end if;
    if exists (select 1 from bonus_awards where bonus_id = b.id and team_id = a."teamId"
      and submission_id is not distinct from a."submissionId" and superseded_at is null) then continue; end if;
    if not b.active or b.rule_type = 'sweep_category' then raise exception 'Bonus cannot be awarded'; end if;
    if a."submissionId" is not null or b.rule_type <> 'manual' then
      select * into strict s from submissions where id = a."submissionId";
      if s.team_id <> a."teamId" or s.status <> 'approved' or gs.game_start is null
        or s.created_at >= gs.game_start + make_interval(mins => gs.hard_limit_minutes)
        or s.created_at > gs.ended_at then raise exception 'Submission is not eligible for this award'; end if;
      if b.rule_type = 'vote' and (s.task_id::text is distinct from b.config->>'task_id' or
        b.config->>'judged' is distinct from 'true') then raise exception 'Select a submission for the judged task'; end if;
      if b.rule_type = 'first_team' and s.id not in (select public.first_team_winners(b.config, gs)) then
        raise exception 'Submission is no longer a first-team winner'; end if;
    end if;
    if b.rule_type = 'vote' then
      update bonus_awards set superseded_at = clock_timestamp()
        where bonus_id = b.id and is_vote and superseded_at is null;
    end if;
    insert into bonus_awards(bonus_id,team_id,submission_id,awarded_at)
      values (b.id,a."teamId",a."submissionId",case when b.rule_type = 'vote' then clock_timestamp() else now() end);
    inserted := inserted + 1;
  end loop;
  return inserted;
end $$;

revoke all on function public.close_vote(uuid, integer), public.reopen_vote(uuid, integer) from public, anon, authenticated;
grant execute on function public.close_vote(uuid, integer), public.reopen_vote(uuid, integer) to service_role;
