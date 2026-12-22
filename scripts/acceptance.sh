#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/docker-path.sh
node scripts/local-docker.mjs
if [[ "${ACCEPTANCE_PREBUILT:-false}" != true ]]; then
  docker build -t flare-server .
  docker build -f Dockerfile.web -t flare-web .
fi
created=$(mktemp -d "${TMPDIR:-/tmp}/flare-acceptance-XXXXXX")
ACCEPTANCE_DIRECTORY=$(cd "$created" && pwd -P)
ACCEPTANCE_PROJECT="flare-acceptance-$(date +%s)-$$"
ACCEPTANCE_STACK='bash scripts/acceptance/stack.sh'
export ACCEPTANCE_DIRECTORY ACCEPTANCE_PROJECT ACCEPTANCE_STACK
stack() { bash scripts/acceptance/stack.sh "$@"; }
cleanup() {
  result=$?
  if [[ $result -ne 0 ]]; then
    stack compose ps --all || true
    stack compose logs --no-color --tail 200 flare-migrate flare-server flare-web fixtures 2>/dev/null |
      node scripts/acceptance/diagnostics.mjs "$ACCEPTANCE_DIRECTORY/.env" || true
  fi
  stack compose down -v --remove-orphans || result=1
  rm -rf -- "$ACCEPTANCE_DIRECTORY"
  exit "$result"
}
trap cleanup EXIT
cp -R docker-compose.yml docker-compose.acceptance.yml migrations ops scripts "$ACCEPTANCE_DIRECTORY/"
rm -rf -- "$ACCEPTANCE_DIRECTORY/ops/certs" "$ACCEPTANCE_DIRECTORY/ops/postal/config"
{
  echo 'FLARE_ACCEPTANCE=true'
  echo 'MAIL_DEFAULT_DELIVERY_MODE=live'
  echo 'SEED_OWNER_EMAIL=owner@example.com'
  node scripts/acceptance/settings.mjs mailpit:1025 4100 5353
} >"$ACCEPTANCE_DIRECTORY/.env"
docker run --rm --user "$(id -u):$(id -g)" -v "$ACCEPTANCE_DIRECTORY:/work" -w /work flare-server setup --dev
stack compose up -d --wait --wait-timeout 600
stack cli seed
set -a
source "$ACCEPTANCE_DIRECTORY/.env"
set +a
node scripts/acceptance/run.mjs
node scripts/acceptance/browser.mjs
bash scripts/acceptance/backup.sh
echo 'The full stack passed acceptance with local DNS, mail and sign-in fixtures.'
