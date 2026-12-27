#!/bin/bash
# Used by restore.sh and restore-test.sh inside a one-off container.
# Downloads a base backup into /restore and prepares recovery.
#   fetch.sh [target time]
set -euo pipefail

target=${1:-}
backups=$(wal-g backup-list --detail --json)
if [ -n "$target" ]; then
  target_utc=$(date -u -d "$target" +%Y-%m-%dT%H:%M:%SZ)
  name=$(jq -r --arg t "$target_utc" \
    '[.[] | select((.finish_time | sub("\\.[0-9]+"; "")) <= $t)] | sort_by(.finish_time) | last | .backup_name // empty' <<<"$backups")
  [ -n "$name" ] || { echo "No base backup finished before $target_utc" >&2; exit 1; }
else
  name=$(jq -r 'sort_by(.finish_time) | last | .backup_name // empty' <<<"$backups")
  [ -n "$name" ] || { echo "The storage holds no base backup" >&2; exit 1; }
fi

echo "Restoring base backup $name"
chown postgres:postgres /restore
chmod 700 /restore
gosu postgres wal-g backup-fetch /restore "$name"

conf=/restore/postgresql.auto.conf
sed -i -E '/^(restore_command|recovery_target)/d' "$conf"
{
  echo "restore_command = 'wal-fetch.sh \"%f\" \"%p\"'"
  echo "recovery_target_timeline = 'latest'"
  if [ -n "$target" ]; then
    echo "recovery_target_time = '$(date -u -d "$target_utc" '+%Y-%m-%d %H:%M:%S+00')'"
    echo "recovery_target_action = 'promote'"
  fi
} >>"$conf"
touch /restore/recovery.signal
chown postgres:postgres "$conf" /restore/recovery.signal
