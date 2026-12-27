#!/bin/bash
# Restores the production database from the backup storage.
#   ./backup/restore.sh                               newest state
#   ./backup/restore.sh '2026-01-31 14:05:00 UTC'     that moment
#
# It restores into a NEW volume and switches to it. The old volume is kept, and
# is switched back automatically if the restore fails.
set -euo pipefail
cd "$(dirname "$0")/.."

compose() { docker compose -f docker-compose.prod.yml "$@"; }
set_env() { sed -i -E "s|^$1=.*|$1=$2|" .env; }

target=${1:-}
old=$(sed -n 's/^POSTGRES_VOLUME=//p' .env)
[ -n "$old" ] || { echo "POSTGRES_VOLUME is missing from .env" >&2; exit 1; }
new=zomaal_prod_postgres_data_$(date -u +%Y%m%d%H%M%S)

echo "This replaces the live database with ${target:-the newest backup and all WAL after it}."
echo "The API is offline until it finishes. The current data stays in volume $old."
read -r -p "Type RESTORE to continue: " answer
[ "$answer" = RESTORE ] || { echo "Cancelled"; exit 1; }

compose build postgres
docker volume create --label com.docker.compose.project=zomaal-prod \
  --label com.docker.compose.volume=postgres_data "$new" >/dev/null

# Stop writers first, then let PostgreSQL archive its last WAL while stopping.
compose stop api cron backup
compose stop postgres

switched=0
rollback() {
  code=$?
  [ "$code" -eq 0 ] && return
  echo "RESTORE FAILED. Going back to volume $old." >&2
  if [ "$switched" = 1 ]; then
    compose logs --tail 40 postgres >&2 || true
    compose rm -sf postgres || true
    set_env POSTGRES_VOLUME "$old"
  fi
  if docker volume inspect "$old" >/dev/null 2>&1; then
    compose up -d || true
  fi
  echo "The incomplete copy is in volume $new; remove it with: docker volume rm $new" >&2
}
trap rollback EXIT

compose run --rm --no-deps -T -v "$new:/restore" --entrypoint /backup/fetch.sh backup ${target:+"$target"}

compose rm -sf postgres
set_env POSTGRES_VOLUME "$new"
switched=1
compose up -d postgres

query() { compose exec -T -u postgres postgres sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "$1"' _ "$1"; }
echo "Replaying WAL..."
ready=0
for _ in $(seq 1 "${RESTORE_TIMEOUT_SECONDS:-3600}"); do
  if [ "$(query 'select pg_is_in_recovery()' 2>/dev/null || true)" = f ]; then
    ready=1
    break
  fi
  if [ "$(docker inspect -f '{{.RestartCount}}' "$(compose ps -aq postgres)")" -gt 2 ]; then
    echo "PostgreSQL keeps stopping during recovery" >&2
    exit 1
  fi
  sleep 1
done
[ "$ready" = 1 ] || { echo "Recovery timed out" >&2; exit 1; }

# A later backup must not carry this recovery target.
for setting in recovery_target_time recovery_target_action recovery_target_timeline; do
  query "alter system reset $setting" >/dev/null
done
echo "Finished migrations: $(query 'select count(*) from "_prisma_migrations" where finished_at is not null')"
echo "Users:               $(query 'select count(*) from "User"')"

trap - EXIT
if [ "$(sed -n 's/^IMAGE_TAG=//p' .env)" = none ]; then
  echo "Database restored. No API version is installed yet: run the deploy now."
else
  compose up -d
fi
echo "Now take a fresh base backup: docker compose -f docker-compose.prod.yml exec backup /backup/nightly.sh"
echo "When you are sure the data is right, free the space: docker volume rm $old"
