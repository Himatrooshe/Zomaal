#!/bin/bash
# Deploys one image tag, on the server, from /opt/zomaal.
#   ./deploy.sh <tag>        pull, migrate once, restart, check health
#   ./deploy.sh --rollback   go back to the previous tag
# If the new version does not become healthy, the previous one is started again.
# Migrations are never undone.
set -euo pipefail
cd "$(dirname "$0")"

exec 9>.deploy.lock
flock -w 600 9 || { echo "Another deploy is running" >&2; exit 1; }

compose() { docker compose -f docker-compose.prod.yml "$@"; }
value() { sed -n "s/^$1=//p" .env; }
current=$(value IMAGE_TAG)
image=$(value API_IMAGE)
[ -n "$current" ] && [ -n "$image" ] || { echo "IMAGE_TAG and API_IMAGE must be in .env" >&2; exit 1; }
storages=0
for name in WALG_GS_PREFIX WALG_S3_PREFIX; do
  if [ -n "$(value "$name")" ]; then storages=$((storages + 1)); fi
done
[ "$storages" = 1 ] || { echo "Set exactly one of WALG_GS_PREFIX and WALG_S3_PREFIX in .env" >&2; exit 1; }
mkdir -p secrets

start_api() {
  IMAGE_TAG=$1 compose up -d --no-deps --wait --wait-timeout 180 api
}
save_tag() { sed -i -E "s|^IMAGE_TAG=.*|IMAGE_TAG=$1|" .env; }

if [ "${1:-}" = --rollback ]; then
  previous=$(cat .previous_image_tag 2>/dev/null || true)
  [ -n "$previous" ] || { echo "There is no previous version" >&2; exit 1; }
  start_api "$previous"
  save_tag "$previous"
  rm -f .previous_image_tag
  echo "Rolled back to $previous"
  exit 0
fi

tag=${1:-}
[[ "$tag" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || { echo "Usage: $0 <tag> | --rollback" >&2; exit 1; }

export IMAGE_TAG=$tag
registry=${image%%/*}
if [[ "$registry" == *-docker.pkg.dev ]]; then
  # Google Artifact Registry: sign in with this server's own identity.
  curl -fsS -H 'Metadata-Flavor: Google' \
    http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token |
    sed -E 's/.*"access_token" *: *"([^"]+)".*/\1/' |
    docker login -u oauth2accesstoken --password-stdin "https://$registry" >/dev/null 2>&1
fi
compose pull api
compose build postgres cron
compose up -d --wait --wait-timeout 180 postgres redis
# If this fails the running version is untouched.
compose run --rm --no-deps -T api npx prisma migrate deploy

if ! start_api "$tag"; then
  IMAGE_TAG=$tag compose logs --tail 60 api >&2 || true
  if [ "$current" != none ]; then
    echo "$tag is not healthy. Starting $current again." >&2
    start_api "$current"
  fi
  exit 1
fi

compose up -d --remove-orphans
# Picks up a changed Caddyfile; an invalid one keeps the old config running.
compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile

if [ "$current" != "$tag" ]; then
  if [ "$current" = none ]; then rm -f .previous_image_tag; else echo "$current" >.previous_image_tag; fi
  save_tag "$tag"
fi

# Keep only the current and previous API images.
keep="$tag $(cat .previous_image_tag 2>/dev/null || true)"
docker image ls --format '{{.Tag}}' "$image" | while read -r old; do
  case " $keep " in *" $old "*) ;; *) docker image rm "$image:$old" >/dev/null 2>&1 || true ;; esac
done
echo "Deployed $tag"
