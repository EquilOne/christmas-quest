#!/usr/bin/env bash
# P-1517 identity SQL suite: disposable PostgreSQL cluster only (never a
# hosted or shared database). Boots a bare PG (C.UTF-8 locale → UTF8
# encoding, never --no-locale's SQL_ASCII), listening on the unix socket
# ONLY (no TCP, so trust auth is unreachable off-box), creates the storage
# stub + platform roles the migrations assume, applies every migration, then
# runs tests/identity.sql plus a concurrent join_person race. Every temp
# file lives under the cluster root, so the EXIT trap cleans up on failure
# paths too.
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
# only way in (and -A trust is only reachable through it).
pg_ctl -D "$root/data" -o "-k $root -p 54329 -c listen_addresses=''" -w start >/dev/null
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

echo "identity SQL suite: passed (migrations + identity.sql + concurrent join race)"
