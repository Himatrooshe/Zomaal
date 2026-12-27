#!/bin/bash
# Nightly backup, run inside the `backup` container:
#   docker compose -f docker-compose.prod.yml exec backup /backup/nightly.sh
#
# 1. full base backup; with the WAL archive it allows restoring to any second
# 2. pg_dump every Sunday and on the 1st, as weekly and monthly copies
# 3. shop images
# 4. .env and secrets/, encrypted for the age key you keep offline
# Every step runs even if an earlier one failed.
set -uo pipefail

KEEP_DAILY=14
KEEP_WEEKLY=8
KEEP_MONTHLY=12
stamp=$(date -u +%Y%m%dT%H%M%SZ)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
failed=()

log() { echo "backup: $*"; }

step() {
  local name=$1
  shift
  log "$name: started"
  # A subshell with -e, not `if (...)`, which would switch -e off.
  (set -e; "$@")
  local code=$?
  if [ "$code" -eq 0 ]; then
    log "$name: ok"
  else
    log "$name: FAILED (code $code)" >&2
    failed+=("$name")
  fi
}

# Keeps the newest $2 files in a storage folder. File names sort by date.
prune() {
  local folder=$1 keep=$2 names name
  names=$(wal-g st ls "$folder/" | awk '$1 == "obj" {print $NF}' | sort -r)
  for name in $(tail -n "+$((keep + 1))" <<<"$names"); do
    wal-g st rm "$folder/$name"
  done
}

base_backup() {
  gosu postgres wal-g backup-push "$PGDATA"
  gosu postgres wal-g delete retain FULL "$KEEP_DAILY" --use-sentinel-time --confirm
}

# Fails when PostgreSQL's latest attempt to archive WAL failed.
wal_archive() {
  local state
  state=$(psql -Atc "select case when last_failed_time > coalesce(last_archived_time, '-infinity') then 'failing: ' || last_failed_wal else 'ok' end from pg_stat_archiver")
  [ "$state" = ok ] || { log "WAL archiving is $state" >&2; return 1; }
}

logical_dump() {
  local folder=$1 keep=$2
  pg_dump --format=custom --compress=0 --file="$work/db.dump"
  wal-g st put "$work/db.dump" "$folder/$stamp.dump"
  rm -f "$work/db.dump"
  prune "$folder" "$keep"
}

shop_images() {
  tar -C /shop-images -cf "$work/images.tar" .
  wal-g st put "$work/images.tar" "shop-images/$stamp.tar"
  rm -f "$work/images.tar"
  prune shop-images "$KEEP_DAILY"
}

config() {
  local items=(.env)
  [ -d /zomaal/secrets ] && items+=(secrets)
  tar -C /zomaal -c "${items[@]}" | age -r "$BACKUP_AGE_RECIPIENT" -o "$work/config.tar.age"
  wal-g st put "$work/config.tar.age" "config/$stamp.tar.age" --no-compress --no-encrypt
  prune config "$KEEP_DAILY"
}

step base-backup base_backup
step wal-archive wal_archive
[ "$(date -u +%u)" = 7 ] || [ "${1:-}" = --all ] && step weekly-dump logical_dump logical/weekly "$KEEP_WEEKLY"
[ "$(date -u +%d)" = 01 ] || [ "${1:-}" = --all ] && step monthly-dump logical_dump logical/monthly "$KEEP_MONTHLY"
step shop-images shop_images
step config config

if [ "${#failed[@]}" -gt 0 ]; then
  log "FINISHED WITH ERRORS: ${failed[*]}" >&2
  exit 1
fi
if [ -n "${BACKUP_PING_URL:-}" ]; then
  curl -fsS --max-time 20 --retry 3 -o /dev/null "$BACKUP_PING_URL" || log "could not reach BACKUP_PING_URL" >&2
fi
log "all steps finished"
