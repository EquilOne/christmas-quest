-- Tier-1 remediation follow-up (re-review of P-1453): findings #19, #15, #13.
-- Re-runnable: every statement is idempotent or precondition-safe, so it can
-- be applied to a DB that already ran 20261220 as well as one where 20261220
-- was skipped or rolled back.
--
-- Data assumptions (documented per #19):
--   * sweep_category bonus_awards rows are FORBIDDEN from 20261220 onward
--     (sweeps are computed live; a stored row double-counts). Pre-existing
--     rows are quarantined (deleted), not preserved — they have no correct
--     meaning to migrate to.
--   * game_state rows with soft_limit_minutes >= hard_limit_minutes cannot
--     satisfy the 20261220 CHECK; they are clamped back to the seeded
--     defaults (60 full / 90 hard stop).
--   * duplicate (bonus_id, team_id, coalesce(submission_id, zero-uuid))
--     bonus_awards rows would fail the unique index; the earliest row of each
--     triple is kept (awarded_at, then id), later duplicates are removed.
--   * tasks.title duplicates are NOT cleaned here: which duplicate to keep is
--     a host decision. 20261220's tasks_title_unique requires a clean tasks
--     table before it can run (repair manually if hit).

-- ---------------------------------------------------------------------------
-- #19 (1/2): clamp soft >= hard limits to the seeded defaults BEFORE the
-- CHECK constraint is (re)created, so pre-existing rows validate.
-- ---------------------------------------------------------------------------
update public.game_state
set soft_limit_minutes = 60,
    hard_limit_minutes = 90
where soft_limit_minutes >= hard_limit_minutes;

alter table public.game_state drop constraint if exists game_state_soft_lt_hard;
alter table public.game_state
  add constraint game_state_soft_lt_hard check (soft_limit_minutes < hard_limit_minutes);

-- ---------------------------------------------------------------------------
-- #19 (2/2): quarantine stored sweep awards, dedupe award triples, then make
-- sure the unique index exists (drop + recreate so the ordering holds on any
-- starting state).
-- ---------------------------------------------------------------------------
delete from public.bonus_awards a
using public.bonuses b
where a.bonus_id = b.id
  and b.rule_type = 'sweep_category';

delete from public.bonus_awards a
using public.bonus_awards b
where a.bonus_id = b.bonus_id
  and a.team_id = b.team_id
  and coalesce(a.submission_id, '00000000-0000-0000-0000-000000000000'::uuid)
    = coalesce(b.submission_id, '00000000-0000-0000-0000-000000000000'::uuid)
  and (a.awarded_at, a.id) > (b.awarded_at, b.id);

drop index if exists bonus_awards_one_per_team;
create unique index bonus_awards_one_per_team
  on public.bonus_awards (
    bonus_id,
    team_id,
    coalesce(submission_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

-- ---------------------------------------------------------------------------
-- #15: submissions must also be rejected BEFORE the game clock starts. The
-- 20261220 admission trigger only checked the upper deadline, so rows could
-- land while game_start is still in the future. Recreated in full (same body
-- plus the lower-bound check); the trigger definition itself is unchanged.
-- ---------------------------------------------------------------------------
create or replace function public.submission_admission()
returns trigger
language plpgsql
as $$
declare
  gs public.game_state;
begin
  new.created_at := now();

  select * into gs from public.game_state where id = 1;
  if gs.game_start is null then
    raise exception 'The game clock has not started yet';
  end if;
  if gs.ended_at is not null then
    raise exception 'The game has ended — no more submissions';
  end if;
  -- #15: pre-start rejection — game_start set but in the future.
  if new.created_at < gs.game_start then
    raise exception 'The game has not started yet';
  end if;
  if new.created_at - gs.game_start >= make_interval(mins => gs.hard_limit_minutes) then
    raise exception 'Submission past the %-minute hard stop', gs.hard_limit_minutes;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- #13: host-code lockout, redesigned. Per-INSTANCE buckets (keyed by the
-- client's x-host-instance id) with exempt-success semantics: the host code
-- is compared FIRST, a correct code always succeeds and clears the bucket, so
-- anonymous bad attempts can never lock the real host out. Wrong attempts
-- advance an atomic failure counter (single INSERT ... ON CONFLICT ...
-- RETURNING statement — no read-then-write race) with exponential backoff
-- after a raised threshold, and the counter auto-expires after 10 clean
-- minutes. The client-supplied bucket key is untrusted — it only partitions
-- buckets; the global host-op request cap is the brute-force floor. Residual
-- exposure is documented in supabase/functions/host-op/README.md.
-- ---------------------------------------------------------------------------
create table if not exists public.host_lockout (
  key text primary key,
  failures int not null default 0,
  last_failure timestamptz not null default now(),
  locked_until timestamptz not null default '-infinity'::timestamptz
);

alter table public.host_lockout enable row level security;
-- No policies: RLS denies anon/authenticated everything. service_role bypasses.

-- Atomic failure record. One statement computes the (possibly reset) failure
-- count, re-arms the exponential backoff once the threshold is crossed, and
-- returns whether the bucket is now locked. Backoff doubles per failure past
-- the threshold, capped at p_max_backoff_secs; a failure older than the clean
-- window resets the counter to 1 (auto-expiry).
create or replace function public.record_host_failure(
  p_key text,
  p_threshold int,
  p_expiry_secs int,
  p_max_backoff_secs int
)
returns boolean
language sql
security definer
set search_path = public
as $$
  with upsert as (
    insert into public.host_lockout as h (key, failures, last_failure, locked_until)
    values (p_key, 1, now(), '-infinity'::timestamptz)
    on conflict (key) do update set
      failures = case
        when h.last_failure < now() - make_interval(secs => p_expiry_secs) then 1
        else h.failures + 1
      end,
      last_failure = now(),
      locked_until =
        case
          when (case
                  when h.last_failure < now() - make_interval(secs => p_expiry_secs) then 1
                  else h.failures + 1
                end) >= p_threshold
          then now() + least(
                 power(
                   2,
                   greatest(
                     (case
                        when h.last_failure < now() - make_interval(secs => p_expiry_secs) then 1
                        else h.failures + 1
                      end) - p_threshold,
                     0
                   )
                 ),
                 p_max_backoff_secs
               ) * interval '1 second'
          else '-infinity'::timestamptz
        end
    returning locked_until
  )
  select coalesce((select locked_until > now() from upsert), false);
$$;

-- Exempt-success: a correct code wipes its bucket unconditionally (even
-- mid-backoff — the code proved itself).
create or replace function public.clear_host_failures(p_key text)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.host_lockout where key = p_key;
$$;

revoke all on function public.record_host_failure(text, int, int, int) from public, anon, authenticated;
revoke all on function public.clear_host_failures(text) from public, anon, authenticated;
grant execute on function public.record_host_failure(text, int, int, int) to service_role;
grant execute on function public.clear_host_failures(text) to service_role;
