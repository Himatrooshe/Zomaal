#!/bin/sh
set -eu

# Apply committed migrations exactly once through Prisma's production workflow.
# Any failure stops the new revision instead of attempting an unrelated repair.
# The VPS deployment sets RUN_MIGRATIONS_ON_START=false and runs this command
# once per deploy, before the new container starts.
if [ "${RUN_MIGRATIONS_ON_START:-true}" != "false" ]; then
  npx prisma migrate deploy
fi

exec node dist/main
