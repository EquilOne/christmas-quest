#!/usr/bin/env bash
# P-1517 identity SQL suite: disposable PostgreSQL cluster only (never a
# hosted or shared database). Boots a bare PG (C.UTF-8 locale → UTF8
# encoding, never --no-locale's SQL_ASCII), listening on the unix socket
# ONLY (no TCP, so trust auth is unreachable off-box), creates the storage
# stub + platform roles the migrations assume, applies every migration, then
# runs the SQL test files (identity, trivia, draft, team identity, map,
# results export, scoring, reset, stored setup, feed engagement, quiz ballot,
# notifications, test mode) plus the concurrency races: concurrent joins with
# one identity key, a prepare racing a reset (the reservation must never
# straddle the wipe), the trivia poll/reset and draft turn races, and a
# duplicate ballot submit (P17VB, never a raw primary-key error).
# wal_level=logical silences the harmless publication warning the realtime
# stub would otherwise emit — these tests never replicate. Every temp file
# lives under the cluster root, so the EXIT trap cleans up on failure paths
# too.
#
#   PATH="$HOME/.local/share/mise/installs/postgres/15/bin:$PATH" \
#     bash tests/run-sql.sh
set -euo pipefail

root=$(mktemp -d "${TMPDIR:-/tmp}/identity-sql.XXXXXXXX")
export LC_ALL=C.UTF-8 PGUSER=p1517 PGDATABASE=postgres
unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGOPTIONS
cleanup() {
  pg_ctl -D "$root/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf -- "$root"
}
trap cleanup EXIT

initdb -D "$root/data" --locale=C.UTF-8 -A trust -U p1517 >/dev/null
# listen_addresses='' binds nothing on TCP: the socket under $root is the
# only way in (and -A trust is only reachable through it). wal_level=logical
# keeps the publication stub quiet (harmless: nothing replicates here).
pg_ctl -D "$root/data" -o "-k $root -p 54329 -c wal_level=logical -c listen_addresses=''" -w start >/dev/null
export PGHOST="$root" PGPORT=54329

psqlq() { psql -X -qAt -v ON_ERROR_STOP=1 "$@"; }

# Platform stubs: roles, pgcrypto, the storage schema/buckets the storage
# webhook trigger attaches to, and the realtime publication migrations add to.
psqlq <<'SQL'
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema storage;
create table storage.buckets (id text primary key, name text not null, public boolean, file_size_limit bigint);
create table storage.objects (id uuid primary key default gen_random_uuid(), name text, bucket_id text references storage.buckets (id));
alter table storage.objects enable row level security;
insert into storage.buckets (id, name) values ('images', 'images'), ('media', 'media');
create publication supabase_realtime;
SQL

for m in supabase/migrations/*.sql; do
  if [[ $(basename "$m") == 20261231000001_team_identity.sql ]]; then
    psqlq -c "alter publication supabase_realtime add table public.teams" >/dev/null
  fi
  if [[ ${1:-} != --realtime-only && $m == */20270119000007_vote_then_finalise.sql ]]; then
    psqlq -v migration="$m" <<'SQL'
begin;
update public.game_state
set game_start = now() - interval '20 minutes', ended_at = now() - interval '1 minute'
where id = 1;
\i :migration
set local role anon;
do $$
begin
  if not exists (
    select 1 from public.game_state where id = 1
      and ended_at = now() - interval '1 minute'
      and results_finalised_at = ended_at
      and isfinite(results_finalised_at)
      and votes_open_at is null
  ) then
    raise exception 'Stopped game must be finalised at clock stop and eligible for the winner banner';
  end if;
end;
$$;
set local role service_role;
do $$
declare
  doc jsonb := public.export_game_results();
  ack jsonb;
begin
  if (doc #>> '{game,results_finalised_at}')::timestamptz is distinct from now() - interval '1 minute'
    or doc->>'fingerprint' is null then
    raise exception 'Stopped game must export the backfilled finalisation timestamp and a fingerprint';
  end if;
  begin
    perform public.host_clock_reset(false, false);
    raise exception 'Backfilled game must refuse reset until its export is acknowledged';
  exception when sqlstate 'P17IX' then
    null;
  end;
  ack := public.acknowledge_game_results_export(doc->>'fingerprint');
  if ack->>'fingerprint' is distinct from doc->>'fingerprint'
    or (ack->>'exported_at')::timestamptz is null then
    raise exception 'Stopped game must acknowledge the exported fingerprint';
  end if;
  perform public.host_clock_reset(false, false);
end;
$$;
rollback;

begin;
update public.game_state set game_start = now() - interval '1 minute' where id = 1;
create temp table running_game_before as
  select to_jsonb(gs) as snapshot from public.game_state gs where gs.id = 1;
\i :migration
do $$
begin
  if not exists (
    select 1 from public.game_state gs cross join running_game_before b where gs.id = 1
      and gs.results_finalised_at is null
      and to_jsonb(gs) - 'results_finalised_at' = b.snapshot
  ) then
    raise exception 'Backfill must leave a running game unchanged and unfinalised';
  end if;
end;
$$;
rollback;
\echo Vote-then-finalise backfill: stopped game finalised, export guard and acknowledgement passed, running game unchanged
SQL
  fi
  if [[ ${1:-} != --realtime-only && $m == */20270119000008_one_vote_bonus_per_task.sql ]]; then
    if psqlq -v migration="$m" >"$root/open-ballot-migration.log" 2>&1 <<'SQL'
begin;
update public.game_state
set game_start = now() - interval '20 minutes', ended_at = now() - interval '1 minute',
    votes_open_at = now()
where id = 1;
\i :migration
rollback;
SQL
    then
      echo "one-vote-bonus migration should refuse an open ballot" >&2
      exit 1
    fi
    grep -F 'Cannot migrate while a ballot is open.' "$root/open-ballot-migration.log"
  fi
  psqlq -f "$m" >/dev/null
done
psqlq -c "select schemaname || '.' || tablename from pg_publication_tables where pubname = 'supabase_realtime'" |
  node scripts/check-contracts.mjs --publication
if [[ ${1:-} == --realtime-only ]]; then
  exit 0
fi
return_task=$(node -p 'JSON.stringify(require("./config/game.json").tasks.find(task => task.is_return))')
psqlq -v return_task="$return_task" <<'SQL'
create function test_game_setup(setup jsonb default '{}')
returns jsonb language sql immutable
return setup || jsonb_build_object(
  'teams', coalesce(setup->'teams', '[{"join_code":"DFT1"},{"join_code":"DFT2"}]'::jsonb),
  'tasks', coalesce(setup->'tasks', '[]'::jsonb) || jsonb_build_array(:'return_task'::jsonb),
  'categories', case when setup->'categories' ? (:'return_task'::jsonb->>'category')
    then setup->'categories'
    else coalesce(setup->'categories', '[]'::jsonb) || jsonb_build_array(:'return_task'::jsonb->>'category') end
);
SQL
psqlq -f tests/identity.sql
psqlq -f tests/trivia.sql


# Concurrent joins with the same identity key converge on ONE person row:
# exactly one caller reports created = true. The scratch file lives under the
# cluster root so the EXIT trap removes it even when the race fails.
race_out="$root/race.out"
for i in 1 2 3; do
  psql -X -qAt -v ON_ERROR_STOP=1 \
    -c "select created from public.join_person('Race Person', 'race person');" >>"$race_out" &
done
wait
if [[ $(sort "$race_out" | grep -c '^t$') -ne 1 || $(sort "$race_out" | grep -c '^f$') -ne 2 ]]; then
  echo "concurrent join race failed: expected exactly one created, got:" >&2
  cat "$race_out" >&2
  exit 1
fi
one=$(psqlq -c "select count(*) from public.people where name_key = 'race person'")
if [[ "$one" != 1 ]]; then
  echo "concurrent join race created $one people rows — expected 1" >&2
  exit 1
fi

# Reset vs prepare serialization: a prepare that straddles a reset's wipe
# must never leave an orphaned reservation in the next game. The resetter
# holds game_state FOR UPDATE (what reset_game/host_clock_reset do) and
# pre-inserts an uncommitted intent row that the prepare's INSERT conflicts
# on — so the prepare is frozen mid-flight inside the reset's critical
# section. With the FOR SHARE handshake the prepare blocks on the clock
# until the reset commits, re-checks, and returns 'no_team' (no insert);
# without it the insert lands after the wipe and the orphan counter below
# catches it.
psqlq -c "delete from public.rate_limit" >/dev/null
psqlq <<'SQL'
insert into public.teams (id, join_code, color) values
  ('11111111-7777-7777-7777-777777777777', 'RACE', '#123123');
insert into public.categories (name, display_order) values ('racecat', 1);
insert into public.tasks (title, category, difficulty, points) values ('Race task', 'racecat', 'easy', 10);
insert into public.people (id, name, name_key, team_id) values
  ('aaaaaaaa-7777-7777-7777-777777777777', 'Race Runner', 'race runner', '11111111-7777-7777-7777-777777777777');
SQL
psqlq <<'SQL' >/dev/null 2>&1 &
begin;
select 1 from public.game_state where id = 1 for update;
insert into public.evidence_intents (id, task_id, person_id) values
  ('66666666-5555-5555-5555-555555555555',
   (select id from public.tasks where title = 'Race task'),
   'aaaaaaaa-7777-7777-7777-777777777777');
select pg_sleep(1);
delete from public.evidence_intents;
delete from public.people;
commit;
SQL
reset_pid=$!
sleep 0.5
prep_out="$root/prepare.out"
# The prepare passes its person check (the resetter is still sleeping),
# then blocks on the pre-inserted conflicting intent row until the reset
# commits — exactly the straddle window the share lock guards. A raise here
# (|| true keeps the suite alive) means the handshake is gone: the FK fires
# at insert time and the caller gets a raw 23503 instead of a status.
psql -X -qAt \
  -c "select public.prepare_evidence('66666666-5555-5555-5555-555555555555',
        (select id from public.tasks where title = 'Race task'),
        'aaaaaaaa-7777-7777-7777-777777777777', null, null);" \
  >"$prep_out" 2>&1 || true
wait "$reset_pid"
if ! grep -qx 'no_team' "$prep_out" && ! grep -qx 'ok' "$prep_out"; then
  echo "reset-vs-prepare race: expected the clean 'no_team' status (reset first) or 'ok' (prepare first), got:" >&2
  cat "$prep_out" >&2
  exit 1
fi
orphans=$(psqlq -c "select count(*) from public.evidence_intents")
survivors=$(psqlq -c "select count(*) from public.people where name_key = 'race runner'")
if [[ "$orphans" != 0 ]]; then
  echo "reset-vs-prepare race left $orphans orphaned reservation(s) — the wipe straddled" >&2
  exit 1
fi
if [[ "$survivors" != 0 ]]; then
  echo "reset-vs-prepare race: the reset did not wipe the roster (people=$survivors)" >&2
  exit 1
fi

# P-1519 review races (trivia.sql leaves the field ready: phase idle, Ada's
# attempt submitted, 3 captainless teams). ON_ERROR_STOP fails the suite on
# any 40P01, so a deadlock anywhere here is caught.
TRIVIA_12='{"questions":[{"ordinal":1,"prompt":"P1","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Alpha"},{"ordinal":2,"prompt":"P2","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Bravo"},{"ordinal":3,"prompt":"P3","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Charlie"},{"ordinal":4,"prompt":"P4","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Delta"},{"ordinal":5,"prompt":"P5","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Alpha"},{"ordinal":6,"prompt":"P6","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Bravo"},{"ordinal":7,"prompt":"P7","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Charlie"},{"ordinal":8,"prompt":"P8","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Delta"},{"ordinal":9,"prompt":"P9","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Alpha"},{"ordinal":10,"prompt":"P10","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Bravo"},{"ordinal":11,"prompt":"P11","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Charlie"},{"ordinal":12,"prompt":"P12","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Delta"}]}'

# Race 1 — reset vs poll: a poll-shaped holder keeps draft_state FOR UPDATE
# while reset_trivia (which truncates that table) runs. Lock discipline
# (game_state → draft_state → attempts → offers → teams → people) means this
# BLOCKS, never deadlocks.
psql -X -qAt -v ON_ERROR_STOP=1 \
  -c "begin; select 1 from public.draft_state for update; select pg_sleep(1.2); commit;" &
hold_pid=$!
sleep 0.4
psql -X -qAt -v ON_ERROR_STOP=1 \
  -c "select public.reset_trivia('$TRIVIA_12'::jsonb)" >/dev/null
wait "$hold_pid"

# Race 2 — contended close: close_trivia waits out a long draft_state holder,
# then stamps offered_at with the WALL CLOCK after the lock. The offer
# must be freshly stamped (offered_at < 0.6 s old at check time; the
# transaction-start now() behavior would leave it ~1.2 s stale). The identity
# races above wiped the roster, so this race seats its own person.
psql -X -qAt -v ON_ERROR_STOP=1 -c "
  insert into public.people (id, name, name_key)
    values ('aaaaaaaa-0000-0000-0000-000000000009', 'Race Captain', 'race captain')
    on conflict (name_key) do nothing;
  select public.start_trivia();
  select public.start_trivia_attempt('aaaaaaaa-0000-0000-0000-000000000009');
  select public.submit_trivia('aaaaaaaa-0000-0000-0000-000000000009',
    (select jsonb_object_agg(q.id::text, k2.correct_option)
     from public.trivia_questions q
     join public.trivia_answer_key k2 on k2.question_id = q.id where q.cycle = 1));" >/dev/null
psql -X -qAt -v ON_ERROR_STOP=1 \
  -c "begin; select 1 from public.draft_state for update; select pg_sleep(1.5); commit;" &
hold_pid=$!
sleep 0.4
psql -X -qAt -v ON_ERROR_STOP=1 -c "select public.close_trivia()" >/dev/null
wait "$hold_pid"
pend=$(psqlq -c "select count(*) from public.captain_offers where status = 'pending'")
fresh=$(psqlq -c "select extract(epoch from (clock_timestamp() - min(offered_at)))
  from public.captain_offers where status = 'pending'")
if [[ "$pend" != "1" ]]; then
  echo "offer race: expected 1 pending offer, got $pend" >&2; exit 1
fi
if ! awk "BEGIN{exit !($fresh < 0.6)}"; then
  echo "offer race: offered_at stamped ${fresh}s ago — before the lock wait" >&2
  exit 1
fi

# Race 3 — live poll-vs-reset loop: 50 iterations of get_onboarding_state on
# one connection racing reset_trivia → start_trivia → team insert/delete →
# close_trivia → restart_captains on another. Every onboarding function takes
# game_state before draft_state, so contention BLOCKS; any 40P01 (or any
# other failure) fails the suite.
race_log="$root/looprace.log"
cat > "$root/loop.sql" <<SQL
select public.reset_trivia('$TRIVIA_12'::jsonb);
select public.start_trivia();
insert into public.teams (join_code, color) values ('LOOP', '#123123') on conflict (join_code) do nothing;
delete from public.teams where join_code = 'LOOP';
select public.close_trivia();
select public.restart_captains();
SQL
(
  for i in $(seq 1 50); do
    if ! psql -X -qAt -v ON_ERROR_STOP=1 -c "select public.get_onboarding_state(null)" >/dev/null 2>>"$race_log"; then
      echo "poll failed at iteration $i" >>"$race_log"
    fi
  done
) &
poll_pid=$!
(
  for i in $(seq 1 50); do
    if ! psql -X -qAt -v ON_ERROR_STOP=1 -f "$root/loop.sql" >/dev/null 2>>"$race_log"; then
      echo "mutation failed at iteration $i" >>"$race_log"
    fi
  done
) &
mut_pid=$!
wait "$poll_pid"
wait "$mut_pid"
if [[ -s "$race_log" ]]; then
  echo "loop race failed:" >&2
  cat "$race_log" >&2
  exit 1
fi

psqlq -f tests/draft.sql

draft_race() {
  local winner=$1 loser=$2 expected=$3 expected_rc=${4:-1} holder raced=0 contender_rc=0
  rm -f "$root/draft-ready"
  (
    psqlq <<SQL
begin;
$winner;
\\! touch "$root/draft-ready"
do \$\$
begin
  for i in 1..300 loop
    perform pg_stat_clear_snapshot();
    if exists (select 1 from pg_stat_activity
      where application_name = 'draft-contender' and wait_event_type = 'Lock'
        and pg_backend_pid() = any(pg_blocking_pids(pid))) then
      return;
    end if;
    perform pg_sleep(0.01);
  end loop;
  raise exception 'draft contender never blocked on the winner';
end
\$\$;
commit;
SQL
  ) >"$root/draft-winner" 2>&1 &
  holder=$!
  for _ in $(seq 1 300); do
    if [[ -f "$root/draft-ready" ]]; then
      raced=1
      break
    fi
    sleep 0.01
  done
  if [[ "$raced" == 1 ]]; then
    PGAPPNAME=draft-contender psqlq -c "$loser" >"$root/draft-loser" 2>&1 || contender_rc=1
  fi
  if [[ "$raced" != 1 || "$contender_rc" != "$expected_rc" ]] ||
    ! wait "$holder" ||
    ! grep -q "$expected" "$root/draft-loser"; then
    echo "draft race failed (expected $expected):" >&2
    cat "$root/draft-winner" "$root/draft-loser" >&2
    exit 1
  fi
  echo "draft race: $expected"
}

last_captain="(select id from public.people where name_key = 'player 2')"
draft_race "select public.respond_captain_offer($last_captain, true)" \
  "insert into public.teams (join_code, color) values ('RACE', '#123123')" "Teams are locked"
draft_race "select public.start_draft()" \
  "delete from public.people where name_key = 'player 3'" "Draft participants cannot be deleted"

turn="(select turn_seq from public.draft_state)"
captain="(select captain_person_id from public.teams where id = (select current_team_id from public.draft_state))"
player() { printf "(select id from public.people where name_key = 'player %s')" "$1"; }
psqlq -c "select public.draft_pick($captain, $(player 3), $turn)" >/dev/null

seq=$(psqlq -c "select $turn")
captain_id=$(psqlq -c "select $captain")
draft_race "select public.draft_pick('$captain_id', $(player 4), $seq)" \
  "select public.draft_pick('$captain_id', $(player 5), $seq)" 'stale_turn'
psqlq -c "select p1517_assert((select current_pick_index = 2 from public.draft_state)
  and (select $captain = '$captain_id'::uuid), 'same team still owns its second snake turn')"

seq=$(psqlq -c "select $turn")
draft_race "select public.draft_pick('$captain_id', $(player 5), $seq)" \
  "select public.draft_auto_pick($seq)" 'stale_turn'
grep -q "\"turnSeq\": $(psqlq -c "select $turn")" "$root/draft-loser"
psqlq -c "select p1517_fails('P17TC', 'stale_turn', 'select public.draft_skip($seq)')"

draft_race "select 1 from public.draft_state for update" \
  "update public.people set small_team = true where name_key = 'player 6'" "Small-team flags are locked"
draft_race "select 1 from public.draft_state for update" \
  "update public.teams set captain_person_id = null where captain_person_id is not null" "Captains are locked"

psqlq -c "select p1517_assert(
  (select count(*) from public.draft_log l join public.draft_pool dp using (cycle, person_id)) = 3
  and (select count(distinct l.person_id) from public.draft_log l
    join public.draft_pool dp using (cycle, person_id)) = 3
  and (select team_id is null and not small_team from public.people where name_key = 'player 6'),
  'one pick per turn and per player; stale auto-pick did not seat the last player')"
psqlq -c "select public.reset_game(test_game_setup(), true)" >/dev/null
psqlq -c "select p1517_assert(not exists (select 1 from public.draft_pool)
  and not exists (select 1 from public.draft_log), 'full reset clears the locked snapshot and log')"

psqlq -f tests/team-identity.sql

# P-1512: map realtime publication.
psqlq -f tests/map.sql >/dev/null

# P-1526 results export and scoring check (fixture left in place for the check).
command -v deno >/dev/null || { echo "deno is required for the results scoring check (P-1526)" >&2; exit 1; }
psqlq -v active_export="$root/export-active.json" -f tests/results-export.sql
psqlq >"$root/live.json" <<'SQL'
select jsonb_build_object(
  'game', (select jsonb_build_object('game_start', game_start, 'ended_at', ended_at,
    'soft_limit_minutes', soft_limit_minutes, 'hard_limit_minutes', hard_limit_minutes,
    'max_penalty', max_penalty)
    from public.game_state where id = 1),
  'teams', (select coalesce(jsonb_agg(to_jsonb(t) order by t.join_code, t.id), '[]'::jsonb) from public.teams t),
  'tasks', (select coalesce(jsonb_agg(to_jsonb(t) order by t.title, t.id), '[]'::jsonb) from public.tasks t),
  'submissions', (select coalesce(jsonb_agg(to_jsonb(s) order by s.created_at, s.id), '[]'::jsonb) from public.submissions s),
  'bonuses', (select coalesce(jsonb_agg(to_jsonb(b) order by b.name, b.id), '[]'::jsonb) from public.bonuses b),
  'bonus_awards', (select coalesce(jsonb_agg(to_jsonb(a) order by a.awarded_at, a.id), '[]'::jsonb) from public.bonus_awards a));
SQL
psqlq -c "select public.export_game_results()" >"$root/export.json"
deno run --allow-read tests/results-export.check.ts "$root/export.json" "$root/live.json" "$root/export-active.json"

# P-1526 reset vs ballot: the archive lock must not deadlock a concurrent ballot.
rm -f "$root/ballot-ready"
psql -X -qAt <<SQL >"$root/ballot.out" 2>&1 &
begin;
insert into public.bonus_votes (bonus_id, submission_id, person_id, voter_name)
  select b.id, '50000000-0000-0000-0000-000000000007', p.id, p.name
  from public.bonuses b, public.people p
  where b.name = 'Best sighting' and p.name_key = 'eli';
\\! touch "$root/ballot-ready"
select pg_sleep(1);
commit;
SQL
ballot_pid=$!
for _ in $(seq 1 300); do [[ -f "$root/ballot-ready" ]] && break; sleep 0.01; done
[[ -f "$root/ballot-ready" ]] || { echo "reset vs ballot: the ballot never took its lock" >&2; exit 1; }
reset_rc=0
psql -X -qAt -c "select public.reset_game(test_game_setup(), false)" >"$root/reset.out" 2>&1 || reset_rc=$?
wait "$ballot_pid" || true
if grep -q "deadlock" "$root/reset.out" "$root/ballot.out"; then
  echo "reset vs ballot deadlocked:" >&2
  cat "$root/reset.out" "$root/ballot.out" >&2
  exit 1
fi
if [[ $reset_rc -eq 0 ]] || ! grep -q "Results changed after the last export" "$root/reset.out"; then
  echo "reset vs ballot: expected the fingerprint refusal, got rc=$reset_rc:" >&2
  cat "$root/reset.out" >&2
  exit 1
fi
echo "reset vs ballot: refused on the changed archive, no deadlock"

# P-1527 scoring mechanic (settings lock, start marker, return-task GPS,
# task flags). It resets the game, so it must not disturb the draft fixtures
# above; P-1514's toggle race and engagement suite append after it.
psqlq -v game_config="$(<config/game.json)" -f tests/scoring.sql

# Issue #17 reset (clock-reset wipe/non-wipe, setup data untouched, and the
# WHERE-clause guard the hosted delete rule needs). Reseeds its own game.
psqlq -f tests/reset.sql

# Stored-setup full reset: the host panel's single control rebuilds from the
# seeded snapshot (teams/mascots/colors/trivia) behind the same P17IX guard.
psqlq -f tests/stored-setup.sql

# P-1514 toggle race: 5 parallel toggles on the SAME (submission, person) must
# serialize on the submission row (FOR UPDATE). Without the lock, concurrent
# insert attempts race the unique constraint and at least one transaction
# errors; with it, every call succeeds and the final row count is 5 mod 2 = 1.
psqlq <<'SQL'
select public.reset_game(test_game_setup(), true);
insert into public.teams (id, join_code, color) values
  ('eeeeeeee-0000-0000-0000-000000000001', 'TOGL', '#123456');
insert into public.categories (name, display_order) values ('toggle', 1);
insert into public.tasks (id, title, category, difficulty, points) values
  ('ffffffff-0000-0000-0000-000000000001', 'Toggle task', 'toggle', 'easy', 10);
insert into public.people (id, name, name_key) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Toggler', 'toggler');
update public.game_state set game_start = now() - interval '1 minute' where id = 1;
insert into public.submissions (id, task_id, team_id, person_id, person_name) values
  ('dddddddd-0000-0000-0000-000000000001',
   'ffffffff-0000-0000-0000-000000000001',
   'eeeeeeee-0000-0000-0000-000000000001',
   'aaaaaaaa-0000-0000-0000-000000000001', 'Toggler');
SQL
: >"$root/toggle.out"
: >"$root/toggle.err"
for _ in 1 2 3 4 5; do
  psql -X -qAt -v ON_ERROR_STOP=1 \
    -c "select public.toggle_submission_like(
      'aaaaaaaa-0000-0000-0000-000000000001',
      'dddddddd-0000-0000-0000-000000000001');" \
    >>"$root/toggle.out" 2>>"$root/toggle.err" &
done
wait || true
if [[ -s "$root/toggle.err" ]]; then
  echo "toggle race: concurrent same-key toggles errored — the submission row lock is gone:" >&2
  cat "$root/toggle.err" >&2
  exit 1
fi
if [[ $(wc -l <"$root/toggle.out") -ne 5 ]]; then
  echo "toggle race: expected 5 results, got $(wc -l <"$root/toggle.out")" >&2
  cat "$root/toggle.out" >&2
  exit 1
fi
toggle_rows=$(psqlq -c "select count(*) from public.submission_reactions
  where submission_id = 'dddddddd-0000-0000-0000-000000000001'")
if [[ "$toggle_rows" != 1 ]]; then
  echo "toggle race: expected exactly 1 row after 5 toggles, got $toggle_rows" >&2
  exit 1
fi

# P-1514 feed engagement: grants, limits, cascade, wipe, person-delete guard.
psqlq -f tests/engagement.sql

# P-1529 quiz ballot: the switch, the final single ballot, the tally, the
# window, and every reset path (run-sql.sh's concurrent duplicate below pins
# the second submit as P17VB rather than a raw primary-key error).
psqlq -f tests/vote-ballot.sql

# P-1529 concurrent duplicate ballot: two sessions submit for the same person
# on an open ballot. The loser's insert hits the vote_ballots primary key; the
# migration maps that onto P17VB "already in" instead of a raw 23505.
psqlq <<'SQL' >/dev/null
select public.reset_game(test_game_setup(), true);
insert into public.teams (id, join_code, color) values
  ('b2100000-0000-0000-0000-000000000001', 'QBR1', '#a61b1b'),
  ('b2100000-0000-0000-0000-000000000002', 'QBR2', '#1e4e36');
insert into public.categories (name, display_order) values ('ballot race', 1);
insert into public.tasks (id, title, category, difficulty, points, votable) values
  ('c2100000-0000-0000-0000-000000000001', 'Race ballot', 'ballot race', 'easy', 10, true);
insert into public.people (id, name, name_key, team_id) values
  ('a2100000-0000-0000-0000-000000000001', 'Ballot Racer', 'ballot racer',
   'b2100000-0000-0000-0000-000000000001'),
  ('a2100000-0000-0000-0000-000000000002', 'Ballot Rival', 'ballot rival',
   'b2100000-0000-0000-0000-000000000002');
update public.game_state
  set game_start = now() - interval '5 minutes', ended_at = null, test_mode = false
  where id = 1;
insert into public.submissions (id, task_id, team_id, person_id, person_name) values
  ('e2100000-0000-0000-0000-000000000001', 'c2100000-0000-0000-0000-000000000001',
   'b2100000-0000-0000-0000-000000000002', 'a2100000-0000-0000-0000-000000000002',
   'Ballot Rival'),
  ('e2100000-0000-0000-0000-000000000002', 'c2100000-0000-0000-0000-000000000001',
   'b2100000-0000-0000-0000-000000000001', 'a2100000-0000-0000-0000-000000000001',
   'Ballot Racer');
select public.host_clock_stop();
SQL
race_ballot() {
  psqlq -c "do \$\$
begin
  perform public.submit_ballot('a2100000-0000-0000-0000-000000000001',
    jsonb_build_array(jsonb_build_object(
      'bonusId', (select id from public.bonuses where config->>'task_id' = 'c2100000-0000-0000-0000-000000000001'),
      'submissionId', 'e2100000-0000-0000-0000-000000000001')));
  raise notice 'ballot race state=ok';
exception when others then
  raise notice 'ballot race state=%', sqlstate;
end \$\$;"
}
rm -f "$root/ballot-open"
psql -X -qAt -v ON_ERROR_STOP=1 <<SQL >"$root/ballot-winner.out" 2>&1 &
begin;
select public.submit_ballot('a2100000-0000-0000-0000-000000000001',
  jsonb_build_array(jsonb_build_object(
    'bonusId', (select id from public.bonuses where config->>'task_id' = 'c2100000-0000-0000-0000-000000000001'),
    'submissionId', 'e2100000-0000-0000-0000-000000000001')));
\! touch "$root/ballot-open"
select pg_sleep(1);
commit;
SQL
ballot_pid=$!
for _ in $(seq 1 300); do [[ -f "$root/ballot-open" ]] && break; sleep 0.01; done
[[ -f "$root/ballot-open" ]] || { echo "duplicate ballot race: the first submit never took its lock" >&2; exit 1; }
race_ballot >"$root/ballot-loser.out" 2>&1 || true
wait "$ballot_pid"
if ! grep -q 'ballot race state=P17VB' "$root/ballot-loser.out"; then
  echo "duplicate ballot race: expected SQLSTATE P17VB from the second submit, got:" >&2
  cat "$root/ballot-loser.out" >&2
  exit 1
fi
if [[ $(psqlq -c "select count(*) from public.vote_ballots") != 1 ]]; then
  echo "duplicate ballot race: expected exactly 1 ballot row" >&2
  exit 1
fi
echo "duplicate ballot race: the loser got P17VB"

psqlq -f tests/endgame.sql

draft_race \
  "set local role service_role; select public.refresh_game_notifications(); reset role" \
  "set role service_role; select public.refresh_game_notifications(); reset role;
   select p1517_assert(
    (select ended_at = game_start + make_interval(mins => hard_limit_minutes)
      and votes_open_at >= ended_at and results_finalised_at is null
      from public.game_state where id = 1)
    and (select count(*) from public.notification_events where event_key like 'game-end:%') = 1
    and (select count(*) from public.notification_events where kind = 'vote-open'
      and sticky and expires_at = 'infinity') = 2
    and (select bool_and(vote_round = 2) from public.bonuses where rule_type = 'vote'),
    'overlapping service ticks open only one ballot and stamp the hard limit');
   select 'endgame cron race: ok'" 'endgame cron race: ok' 0

psqlq <<'SQL'
select p1517_fails('P17XF', 'not finalised', $q$select public.export_game_results()$q$);
select p1517_fails('P17XF', 'not finalised',
  $q$select public.acknowledge_game_results_export(md5(public.results_archive()::text))$q$);
select p1517_fails('P17XF', 'Close voting', $q$select public.reset_game(test_game_setup())$q$);
select p1517_fails('P17XF', 'Close voting', $q$select public.host_clock_reset(true, false)$q$);
select p1517_fails('P17XF', 'Close voting', $q$select public.host_game_restart(false, null, null, null)$q$);
select p1517_fails('P17VB', 'still missing',
  $q$select public.submit_ballot((select id from public.people where name_key = 'endgame two'), '[]')$q$);
SQL

draft_race \
  "select endgame_ballot('endgame two')" \
  "select endgame_ballot('endgame one');
   select p1517_assert(
    (select ended_at = game_start + make_interval(mins => hard_limit_minutes)
       and votes_open_at is null and results_finalised_at > ended_at
       from public.game_state where id = 1)
    and (select count(*) from public.vote_ballots) = 2
    and (select picks from public.vote_ballots where person_id =
      (select id from public.people where name_key = 'endgame one')) = 0
    and (select count(*) from public.vote_decisions) = 2
    and (select count(*) from public.bonus_awards) = 2
    and not exists (select from public.notification_events where kind = 'vote-open'
      and expires_at > clock_timestamp()),
    'racing last ballots, including an empty ballot, tally and finalise once');
   select 'endgame ballot race: ok'" 'endgame ballot race: ok' 0

psqlq <<'SQL'
select public.acknowledge_game_results_export(public.export_game_results()->>'fingerprint');
select public.reset_game(test_game_setup());
select p1517_assert(
  (select ended_at is null and votes_open_at is null and results_finalised_at is null
    and results_exported_at is null from public.game_state where id = 1),
  'a finalised and acknowledged game can reset');
SQL

psqlq -f tests/notifications.sql

psqlq -f tests/test-mode.sql

echo "identity SQL suite: passed (migrations + identity.sql + trivia.sql + draft.sql + concurrent join race + reset/prepare race + trivia races + draft pick races + team identity and free agents + map publication + results export and reset guard + scoring mechanic + reset wipe + stored-setup reset + feed engagement + quiz ballot + ballot and endgame races + notifications + test mode)"
