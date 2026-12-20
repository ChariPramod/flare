#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
B="${FLARE_PG_BIN:-$PWD/.tools/pg17/bin}"
[ -x "$B/initdb" ] || B="$(dirname "$(command -v initdb || echo "$B/initdb")")"
[ -x "$B/initdb" ] || { echo "Install PostgreSQL 17, or set FLARE_PG_BIN to the folder that holds initdb" >&2; exit 1; }
mkdir -p .tools
DATA="$PWD/.tools/pgdata"
PORT="${FLARE_PG_PORT:-55440}"
export PGPASSWORD=flare_dev
case "${1:-start}" in
  start)
    if [ ! -d "$DATA" ]; then
      printf 'flare_dev\n' > .tools/pw.txt
      "$B/initdb" -D "$DATA" -U flare --pwfile=.tools/pw.txt -E UTF8 --locale=C --auth-host=scram-sha-256 --auth-local=trust > .tools/initdb.log
      rm .tools/pw.txt
    fi
    "$B/pg_isready" -q -h 127.0.0.1 -p "$PORT" || "$B/pg_ctl" -D "$DATA" -l .tools/postgres.log -w -o "-c listen_addresses=127.0.0.1 -c port=$PORT -c unix_socket_directories= -c max_connections=900 -c shared_buffers=128MB -c fsync=off -c synchronous_commit=off -c full_page_writes=off" start
    "$B/psql" -X -q -h 127.0.0.1 -p "$PORT" -U flare -d postgres -tc "select 1 from pg_database where datname='flare'" | grep -q 1 || "$B/createdb" -h 127.0.0.1 -p "$PORT" -U flare flare
    echo "postgres://flare:flare_dev@127.0.0.1:$PORT/flare"
    ;;
  stop) "$B/pg_ctl" -D "$DATA" -m fast stop ;;
  psql) shift; "$B/psql" -X -h 127.0.0.1 -p "$PORT" -U flare "$@" ;;
  clean) for d in $("$B/psql" -X -h 127.0.0.1 -p "$PORT" -U flare -d postgres -Atc "select datname from pg_database where datname like 'flare_t_%'"); do "$B/dropdb" --force --if-exists -h 127.0.0.1 -p "$PORT" -U flare "$d"; done ;;
  *) echo "usage: scripts/rust-db.sh start|stop|psql|clean" >&2; exit 2 ;;
esac
