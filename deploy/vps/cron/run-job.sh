#!/bin/sh
# Calls one scheduler endpoint. The secret goes to curl on stdin, so it never
# appears in the logs or the process list.
set -eu

name=$1
prefix=$2
path=$3

if [ "$(printenv "${prefix}_ENABLED" || true)" != "true" ]; then
  [ "${VERBOSE:-}" = "1" ] && echo "job=$name skipped: ${prefix}_ENABLED is not true"
  exit 0
fi
secret=$(printenv "${prefix}_SECRET" || true)
if [ -z "$secret" ]; then
  echo "job=$name FAILED: ${prefix}_SECRET is empty" >&2
  exit 1
fi

body=$(mktemp)
trap 'rm -f "$body"' EXIT
started=$(date +%s)
code=0
status=$(printf 'x-zomaal-scheduler-secret: %s\n' "$secret" |
  curl --silent --show-error --request POST --header @- \
    --connect-timeout 10 --max-time "${JOB_TIMEOUT_SECONDS:-600}" \
    --output "$body" --write-out '%{http_code}' "${API_URL}${path}") || code=$?
seconds=$(($(date +%s) - started))

if [ "$code" -ne 0 ] || [ "$status" != "200" ]; then
  echo "job=$name FAILED status=${status:-none} curl=$code seconds=$seconds body=$(head -c 500 "$body" | tr '\n' ' ')" >&2
  exit 1
fi
echo "job=$name ok seconds=$seconds result=$(head -c 300 "$body" | tr '\n' ' ')"
