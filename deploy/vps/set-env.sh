#!/bin/bash
# Reads NAME=value lines from stdin, writes them to .env and restarts what they
# change. If the API does not start with them, the old .env is put back.
set -euo pipefail
cd "$(dirname "$0")"
umask 077

# The same lock as deploy.sh.
exec 9>.deploy.lock
flock -w 600 9 || { echo "A deploy is running" >&2; exit 1; }

compose() { docker compose -f docker-compose.prod.yml "$@"; }
new=$(mktemp .env.new.XXXXXX)
trap 'rm -f "$new"' EXIT
# Values are taken literally: awk reads both files, nothing is expanded.
awk '
  NR == FNR { if (match($0, /^[A-Z][A-Z0-9_]*=/)) { name = substr($0, 1, RLENGTH - 1); line[name] = $0; order[++n] = name } next }
  match($0, /^[A-Z][A-Z0-9_]*=/) { name = substr($0, 1, RLENGTH - 1); if (name in line) { print line[name]; done[name] = 1; next } }
  { print }
  END { for (i = 1; i <= n; i++) if (!(order[i] in done)) { print line[order[i]]; done[order[i]] = 1 } }
' /dev/stdin .env >"$new"

cp -p .env .env.before
cat "$new" >.env
if [ "$(sed -n 's/^IMAGE_TAG=//p' .env)" = none ]; then echo "Saved. Nothing is deployed yet."; exit 0; fi
if compose up -d --wait --wait-timeout 180 api && compose up -d; then
  rm -f .env.before
  echo "Saved. The API is healthy."
else
  compose logs --tail 200 api 2>&1 | grep 'Invalid environment configuration' >&2 || true
  cat .env.before >.env
  rm -f .env.before
  compose up -d --wait --wait-timeout 180 api
  echo "The API did not start with these values. The old ones are back." >&2
  exit 1
fi
