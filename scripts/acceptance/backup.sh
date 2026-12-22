#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
work=$(cd "$(mktemp -d)" && pwd -P)
target="${ACCEPTANCE_PROJECT:?}-restored"
restored() { docker compose --project-name "$target" -f "$work/restored/compose.restore.json" "$@"; }
cleanup() {
  result=$?
  if [[ -f "$work/restored/compose.restore.json" ]]; then restored down -v || result=1; fi
  rm -rf -- "$work"
  exit "$result"
}
trap cleanup EXIT
count='select count(*) from messages; select count(*) from contacts; select count(*) from flare_migrations'
before=$(bash scripts/acceptance/stack.sh psql <<<"$count")
umask 077
openssl rand 32 >"$work/key"
node scripts/operations/backup.mjs backup --root "${ACCEPTANCE_DIRECTORY:?}" --project "$ACCEPTANCE_PROJECT" \
  --profile acceptance --output "$work/archive" --key-file "$work/key" --maintenance
node scripts/operations/backup.mjs restore --archive "$work/archive" --key-file "$work/key" \
  --target-root "$work/restored" --target-project "$target" --isolated
for _ in $(seq 60); do
  if restored exec -T postgres pg_isready -q -h 127.0.0.1 -U flare; then break; fi
  sleep 1
done
after=$(restored exec -T postgres psql -X -q -At -U flare -d flare <<<"$count")
[[ "$before" == "$after" ]] || { echo 'The restored database has other row counts.' >&2; exit 1; }
echo 'passed  encrypted backup and isolated restore'
