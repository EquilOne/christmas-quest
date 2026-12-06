-- The upload's final storage.objects insert is the commit point for evidence.
-- A reservation alone never scores; a failed admission/link rolls back the
-- object metadata with the scoring row (Storage handles blob cleanup).
create table public.evidence_intents (
  id uuid primary key,
  team_id uuid not null references public.teams on delete cascade,
  task_id uuid not null references public.tasks on delete cascade,
  person_name text not null,
  lat numeric, lng numeric,
  created_at timestamptz not null default now()
);
alter table public.evidence_intents enable row level security;
revoke all on public.evidence_intents from anon, authenticated;

create function public.prepare_evidence(p_id uuid, p_team uuid, p_task uuid, p_name text, p_lat numeric, p_lng numeric)
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.evidence_intents where created_at < now() - interval '1 day';
  insert into public.evidence_intents(id, team_id, task_id, person_name, lat, lng)
    select p_id, p_team, p_task, p_name, p_lat, p_lng
    where not exists (select 1 from public.submissions where id = p_id)
    on conflict (id) do nothing;
end $$;
revoke all on function public.prepare_evidence(uuid,uuid,uuid,text,numeric,numeric) from public;
grant execute on function public.prepare_evidence(uuid,uuid,uuid,text,numeric,numeric) to anon, authenticated;

create function public.link_uploaded_evidence() returns trigger
language plpgsql security definer set search_path = '' as $$
declare i public.evidence_intents;
begin
  delete from public.evidence_intents where id = split_part(new.name, '/', 2)::uuid returning * into strict i;
  insert into public.submissions(id, team_id, task_id, person_name, lat, lng)
    values (i.id, i.team_id, i.task_id, i.person_name, i.lat, i.lng);
  insert into public.media(submission_id, type, storage_path)
    values (i.id, case new.bucket_id when 'media' then 'video' else 'image' end, new.name);
  return new;
end $$;
create trigger link_uploaded_evidence after insert on storage.objects for each row
  when (new.bucket_id in ('images','media') and new.name like 'evidence/%')
  execute function public.link_uploaded_evidence();

alter table public.submissions add column revision integer not null default 0;
create function public.bump_submission_revision() returns trigger language plpgsql as $$
begin new.revision := old.revision + 1; return new; end $$;
create trigger bump_submission_revision before update on public.submissions
  for each row execute function public.bump_submission_revision();

create function public.sync_category_sweep() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    update bonuses set config = jsonb_set(config, '{category}', to_jsonb(new.name))
    where rule_type = 'sweep_category' and config->>'category' = old.name;
  end if;
  insert into bonuses(name, points, rule_type, config)
    select new.name || ' Sweep', 0, 'sweep_category', jsonb_build_object('category', new.name)
    where not exists (
      select 1 from bonuses where rule_type = 'sweep_category' and config->>'category' = new.name
    );
  return new;
end $$;
create trigger sync_category_sweep after insert or update of name on public.categories
  for each row execute function public.sync_category_sweep();

insert into public.bonuses(name, points, rule_type, config)
select c.name || ' Sweep', 0, 'sweep_category', jsonb_build_object('category', c.name)
from public.categories c
where not exists (
  select 1 from public.bonuses b where b.rule_type = 'sweep_category' and b.config->>'category' = c.name
);

alter publication supabase_realtime add table public.bonus_votes;

-- close_vote locks this same bonus FOR UPDATE before it counts the votes.
create function public.cast_bonus_vote(p_bonus uuid, p_submission uuid, p_voter text)
returns void language plpgsql set search_path = public as $$
declare b bonuses; s submissions; voter people;
begin
  select * into strict b from bonuses where id = p_bonus for share;
  if b.rule_type <> 'vote' or not b.active or b.config->>'judged' = 'true' then
    raise exception 'This bonus is not open for player votes';
  end if;
  select * into strict s from submissions where id = p_submission for share;
  if s.status <> 'approved' or s.task_id::text is distinct from b.config->>'task_id' then
    raise exception 'Choose an approved submission on the voting task';
  end if;
  select * into strict voter from people where name = p_voter for share;
  if voter.team_id is null or voter.team_id = s.team_id then
    raise exception 'Voters must be on a different team from the submission';
  end if;
  insert into bonus_votes(bonus_id, submission_id, voter_key) values (b.id, s.id, voter.name)
    on conflict (bonus_id, voter_key) do update set submission_id = excluded.submission_id, created_at = now();
end $$;

create or replace function public.close_vote(p_bonus uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare gs game_state; b bonuses; win record;
begin
  select * into strict gs from game_state where id = 1 for share;
  select * into strict b from bonuses where id = p_bonus for update;
  if b.rule_type <> 'vote' or b.config->>'judged' = 'true' then
    raise exception 'Only player voting can be closed';
  end if;
  if not b.active then return jsonb_build_object('awarded', false, 'reason', 'already closed'); end if;

  select s.id as submission_id, s.team_id, count(*) as votes into win
  from bonus_votes v
    join submissions s on s.id = v.submission_id
    join people p on p.name = v.voter_key
  where v.bonus_id = p_bonus and s.status = 'approved' and p.team_id <> s.team_id
    and s.task_id::text = b.config->>'task_id'
    and s.created_at < gs.game_start + make_interval(mins => gs.hard_limit_minutes)
    and (gs.ended_at is null or s.created_at <= gs.ended_at)
  group by s.id, s.team_id, s.created_at
  order by count(*) desc,
    case when b.config->>'tiebreak' = 'latest' then -1 else 1 end * extract(epoch from s.created_at), s.id
  limit 1;

  update bonuses set active = false where id = p_bonus;
  if win.submission_id is null then
    return jsonb_build_object('awarded', false, 'reason', 'no eligible votes');
  end if;
  insert into bonus_awards(bonus_id, team_id, submission_id)
    values (p_bonus, win.team_id, win.submission_id) on conflict do nothing;
  return jsonb_build_object('awarded', true, 'submissionId', win.submission_id, 'teamId', win.team_id, 'votes', win.votes);
end $$;

-- No count of historic award rows: only today's eligible winners can receive
-- first-team points. Voided history occupies no slot. Match evaluateFirstTeam:
-- one distinct team per task_ids entry in order, or n distinct teams overall.
create function public.first_team_winners(cfg jsonb, gs public.game_state) returns setof uuid
language plpgsql stable set search_path = public as $$
declare task text; winner submissions; seen uuid[] := '{}';
begin
  if jsonb_typeof(cfg->'task_ids') = 'array' and cfg->'task_ids' <> '[]'::jsonb then
    for task in select jsonb_array_elements_text(cfg->'task_ids') loop
      select * into winner from submissions s where s.status = 'approved'
        and s.task_id::text = task and not (s.team_id = any(seen))
        and s.created_at < gs.game_start + make_interval(mins => gs.hard_limit_minutes)
        and (gs.ended_at is null or s.created_at <= gs.ended_at)
        order by s.created_at, s.id limit 1;
      if found then seen := array_append(seen, winner.team_id); return next winner.id; end if;
    end loop;
  else
    return query select w.id from (
      select distinct on (s.team_id) s.id, s.created_at from submissions s where s.status = 'approved'
        and s.created_at < gs.game_start + make_interval(mins => gs.hard_limit_minutes)
        and (gs.ended_at is null or s.created_at <= gs.ended_at)
        order by s.team_id, s.created_at, s.id
    ) w order by w.created_at, w.id
      limit case when cfg->>'n' ~ '^[0-9]+(\.[0-9]+)?$'
        then least(2147483647, greatest(1, floor((cfg->>'n')::numeric)))::integer else 1 end;
  end if;
end $$;

create function public.record_awards(items jsonb, computed boolean) returns integer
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
      and submission_id is not distinct from a."submissionId") then continue; end if;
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
    insert into bonus_awards(bonus_id,team_id,submission_id) values (b.id,a."teamId",a."submissionId");
    inserted := inserted + 1;
  end loop;
  return inserted;
end $$;
revoke all on function public.record_awards(jsonb,boolean), public.cast_bonus_vote(uuid,uuid,text), public.first_team_winners(jsonb,public.game_state) from public, anon, authenticated;
grant execute on function public.record_awards(jsonb,boolean), public.cast_bonus_vote(uuid,uuid,text), public.first_team_winners(jsonb,public.game_state) to service_role;
