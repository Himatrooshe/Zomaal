#!/bin/bash
# Proves the backups work: restores into a throwaway container and volume, runs
# a few queries, then removes both. Production keeps running and is only read.
#   ./backup/restore-test.sh ['2026-01-31 14:05:00 UTC']
set -euo pipefail
cd "$(dirname "$0")/.."

compose() { docker compose -f docker-compose.prod.yml "$@"; }
id=zomaal-restore-test-$(date -u +%Y%m%d%H%M%S)
cleanup() {
  docker rm -f "$id" >/dev/null 2>&1 || true
  docker volume rm "$id" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker volume create "$id" >/dev/null
compose run --rm --no-deps -T -v "$id:/restore" --entrypoint /backup/fetch.sh backup "$@"

# The backup service mounts the live data read-only, and archive_mode=off keeps
# this copy from writing to the real WAL archive.
compose run -d --no-deps --name "$id" -v "$id:/restore" --entrypoint gosu backup \
  postgres postgres -D /restore -c archive_mode=off -c shared_buffers=128MB \
  -c max_connections=100 -c listen_addresses= -c hba_file=/restore/pg_hba.conf >/dev/null

query() { docker exec -u postgres -e PGHOST=/var/run/postgresql "$id" psql -v ON_ERROR_STOP=1 -Atc "$1"; }

echo "Replaying WAL..."
for _ in $(seq 1 "${RESTORE_TIMEOUT_SECONDS:-1800}"); do
  if [ "$(docker inspect -f '{{.State.Running}}' "$id")" != true ]; then
    docker logs --tail 40 "$id" >&2
    echo "RESTORE TEST FAILED: PostgreSQL stopped" >&2
    exit 1
  fi
  [ "$(query 'select pg_is_in_recovery()' 2>/dev/null || true)" = f ] && ready=1 && break
  sleep 1
done
[ "${ready:-}" = 1 ] || { echo "RESTORE TEST FAILED: recovery timed out" >&2; exit 1; }

migrations=$(query 'select count(*) from "_prisma_migrations" where finished_at is not null')
echo "Finished migrations: $migrations"
echo "Users:               $(query 'select count(*) from "User"')"
echo "Stores:              $(query 'select count(*) from "Store"')"
echo "Last transaction:    $(query "select coalesce(pg_last_xact_replay_timestamp()::text, 'none after the base backup')")"
[ "$migrations" -gt 0 ] || { echo "RESTORE TEST FAILED: no migrations" >&2; exit 1; }
echo "RESTORE TEST PASSED"
