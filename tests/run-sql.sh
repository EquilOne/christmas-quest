#!/usr/bin/env bash
# P-1517 identity SQL suite: disposable PostgreSQL cluster only (never a
# hosted or shared database). Boots a bare PG (C.UTF-8 locale → UTF8
# encoding, never --no-locale's SQL_ASCII), listening on the unix socket
# ONLY (no TCP, so trust auth is unreachable off-box), creates the storage
# stub + platform roles the migrations assume, applies every migration, then
# runs tests/identity.sql plus two concurrency races: concurrent joins with
# one identity key, and a prepare racing a reset (the reservation must never
# straddle the wipe). wal_level=logical silences the harmless publication
# warning the realtime stub would otherwise emit — these tests never
# replicate. Every temp file lives under the cluster root, so the EXIT trap
# cleans up on failure paths too.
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

for m in supabase/migrations/*.sql; do psqlq -f "$m" >/dev/null; done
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
TRIVIA_8='{"questions":[{"ordinal":1,"prompt":"P1","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Alpha"},{"ordinal":2,"prompt":"P2","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Bravo"},{"ordinal":3,"prompt":"P3","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Charlie"},{"ordinal":4,"prompt":"P4","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Delta"},{"ordinal":5,"prompt":"P5","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Alpha"},{"ordinal":6,"prompt":"P6","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Bravo"},{"ordinal":7,"prompt":"P7","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Charlie"},{"ordinal":8,"prompt":"P8","options":["Alpha","Bravo","Charlie","Delta"],"answer":"Delta"}]}'

# Race 1 — reset vs poll: a poll-shaped holder keeps draft_state FOR UPDATE
# while reset_trivia (which truncates that table) runs. Lock discipline
# (game_state → draft_state → attempts → offers → teams → people) means this
# BLOCKS, never deadlocks.
psql -X -qAt -v ON_ERROR_STOP=1 \
  -c "begin; select 1 from public.draft_state for update; select pg_sleep(1.2); commit;" &
hold_pid=$!
sleep 0.4
psql -X -qAt -v ON_ERROR_STOP=1 \
  -c "select public.reset_trivia('$TRIVIA_8'::jsonb)" >/dev/null
wait "$hold_pid"

# Race 2 — contended close: close_trivia waits out a long draft_state holder,
# then stamps offered_at/expires_at with the WALL CLOCK after the lock. The
# offer window must be exactly 30 s (never eaten by the wait) and the offer
# must be freshly stamped (offered_at < 0.6 s old at check time; the old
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
dur=$(psqlq -c "select extract(epoch from (expires_at - offered_at))::int
  from public.captain_offers where status = 'pending' limit 1")
fresh=$(psqlq -c "select extract(epoch from (clock_timestamp() - min(offered_at)))
  from public.captain_offers where status = 'pending'")
if [[ "$pend" != "1" ]]; then
  echo "offer race: expected 1 pending offer, got $pend" >&2; exit 1
fi
if [[ "$dur" != "30" ]]; then
  echo "offer race: offer window is ${dur}s, expected 30s" >&2; exit 1
fi
if ! awk "BEGIN{exit !($fresh < 0.6)}"; then
  echo "offer race: offered_at stamped ${fresh}s ago — the window was eaten by the lock wait" >&2
  exit 1
fi

# Race 3 — live poll-vs-reset loop: 50 iterations of get_onboarding_state on
# one connection racing reset_trivia → start_trivia → team insert/delete →
# close_trivia → restart_captains on another. Every onboarding function takes
# game_state before draft_state, so contention BLOCKS; any 40P01 (or any
# other failure) fails the suite.
race_log="$root/looprace.log"
cat > "$root/loop.sql" <<SQL
select public.reset_trivia('$TRIVIA_8'::jsonb);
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

# P-1521 draft suite, then the draft pick races. draft.sql leaves the field
# ready: phase 'draft', the snake parked at position 0 (captain A's team),
# and a pool of exactly three unassigned players X/Y/Z.
psqlq -f tests/draft.sql

# Race 1: the SAME captain double-submits (a stale double-click) — one pick
# wins, the loser is rejected with not_turn, nobody is double-assigned.
draft_race="$root/draft-race.out"
CA=$(psqlq -c "select id from public.people where name_key = 'draft captain a'")
CB=$(psqlq -c "select id from public.people where name_key = 'draft captain b'")
PX=$(psqlq -c "select id from public.people where name_key = 'draft x'")
PY=$(psqlq -c "select id from public.people where name_key = 'draft y'")
PZ=$(psqlq -c "select id from public.people where name_key = 'draft z'")
: > "$draft_race"
psql -X -qAt -v ON_ERROR_STOP=1 \
  -c "select public.draft_pick('$CA', '$PX');" >>"$draft_race" 2>&1 &
p1=$!
psql -X -qAt -v ON_ERROR_STOP=1 \
  -c "select public.draft_pick('$CA', '$PY');" >>"$draft_race" 2>&1 &
p2=$!
wait "$p1" || true
wait "$p2" || true
if [[ $(grep -c '"status": "picked"' "$draft_race") -ne 1 || $(grep -c 'not_turn' "$draft_race") -ne 1 ]]; then
  echo "draft race 1 failed: expected exactly one picked and one not_turn, got:" >&2
  cat "$draft_race" >&2
  exit 1
fi

# Race 2: a STALE captain (A) races the current one (B) for the same player.
: > "$draft_race"
psql -X -qAt -v ON_ERROR_STOP=1 \
  -c "select public.draft_pick('$CA', '$PZ');" >>"$draft_race" 2>&1 &
p1=$!
psql -X -qAt -v ON_ERROR_STOP=1 \
  -c "select public.draft_pick('$CB', '$PZ');" >>"$draft_race" 2>&1 &
p2=$!
wait "$p1" || true
wait "$p2" || true
if [[ $(grep -c '"status": "picked"' "$draft_race") -ne 1 || $(grep -c 'not_turn' "$draft_race") -ne 1 ]]; then
  echo "draft race 2 failed: expected exactly one picked and one not_turn, got:" >&2
  cat "$draft_race" >&2
  exit 1
fi

# Both races together: exactly two of X/Y/Z seated, nobody twice, and the
# log shows one pick row per seated player.
seated=$(psqlq -c "select count(*) from public.people
  where id in ('$PX', '$PY', '$PZ') and team_id is not null")
dupes=$(psqlq -c "select count(*) from (
  select person_id from public.draft_log
  where action = 'pick' and person_id in ('$PX', '$PY', '$PZ')
  group by person_id having count(*) > 1) d")
if [[ "$seated" != "2" ]]; then
  echo "draft races seated $seated of X/Y/Z — expected exactly 2" >&2
  exit 1
fi
if [[ "$dupes" != "0" ]]; then
  echo "draft races double-assigned a player ($dupes duplicate pick rows)" >&2
  exit 1
fi

echo "identity SQL suite: passed (migrations + identity.sql + trivia.sql + draft.sql + concurrent join race + reset/prepare race + trivia races + draft pick races)"
