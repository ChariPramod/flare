#!/usr/bin/env bash
set -euo pipefail
action=$1
shift
root=${ACCEPTANCE_DIRECTORY:?}
export ACCEPTANCE_DATABASE=${ACCEPTANCE_DATABASE:-flare}
compose() {
  docker compose --project-name "${ACCEPTANCE_PROJECT:?}" --project-directory "$root" \
    --env-file "$root/.env" -f "$root/docker-compose.yml" -f "$root/docker-compose.acceptance.yml" "$@"
}
case "$action" in
  compose) compose "$@" ;;
  psql) compose exec -T postgres psql -X -q -At -v ON_ERROR_STOP=1 -U flare -d "$ACCEPTANCE_DATABASE" ;;
  dump) compose exec -T postgres pg_dump -U flare "$ACCEPTANCE_DATABASE" ;;
  cli) compose run --rm --no-deps -T flare-server "$@" ;;
  operator) printf 'FLARE_OPERATOR_USER_IDS=%s\n' "$1" >>"$root/.env" ;;
  kill) compose kill flare-server ;;
  start) compose up -d --no-deps --wait --wait-timeout 120 flare-server ;;
  *) echo "Unknown action: $action" >&2; exit 2 ;;
esac
