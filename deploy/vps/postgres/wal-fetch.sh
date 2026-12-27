#!/bin/sh
# restore_command. WAL-G exits 74 when a file is not in the archive, which is
# how recovery normally ends. For any other error PostgreSQL must stop, or it
# would finish early and silently lose data; codes above 125 make it stop.
wal-g wal-fetch "$1" "$2"
code=$?
case "$code" in
  0) exit 0 ;;
  74) exit 1 ;;
  *) echo "wal-fetch: WAL-G failed with code $code for $1" >&2; exit 200 ;;
esac
