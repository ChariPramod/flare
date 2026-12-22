#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
source scripts/docker-path.sh
umask 077
staging_fixture=$(mktemp -d "${TMPDIR:-/tmp}/flare-staging-config-XXXXXX")
trap 'rm -rf -- "$staging_fixture"' EXIT
mkdir -p "$staging_fixture/ops/staging"
cp docker-compose.yml docker-compose.staging.yml docker-compose.staging-split-web.yml "$staging_fixture/"
cp ops/staging/Caddyfile ops/staging/Caddyfile.split-web ops/staging/smtp.yml "$staging_fixture/ops/staging/"
cp .env.example "$staging_fixture/.env"
proxy_secret="fdp_$(printf '\033%.0s' {1..32} | base64)"
cat >>"$staging_fixture/.env" <<ENV
STAGING_DASHBOARD_HOST=dashboard.staging.example.com
STAGING_API_HOST=api.staging.example.com
STAGING_TRACKING_HOST=track.staging.example.com
STAGING_ACME_EMAIL=operator@example.com
FLARE_DASHBOARD_PROXY_SECRET=$proxy_secret
ENV
compose=(docker compose --project-name "flare-staging-config-$$" --project-directory "$staging_fixture" --env-file "$staging_fixture/.env" -f "$staging_fixture/docker-compose.yml" -f "$staging_fixture/docker-compose.staging.yml")
for web_mode in compose vercel; do
  selected=("${compose[@]}")
  validate=(node scripts/staging/validate-model.mjs)
  if [[ "$web_mode" == vercel ]]; then
    selected+=(-f "$staging_fixture/docker-compose.staging-split-web.yml")
    validate+=(--split-web)
  fi
  for profile in '' postal; do
    "${selected[@]}" --profile "$profile" config --format json | "${validate[@]}"
    "${selected[@]}" -f "$staging_fixture/ops/staging/smtp.yml" --profile "$profile" config --format json | "${validate[@]}" --smtp
  done
done
printf 'Both staging web modes validated, with and without public SMTP and the bundled Postal server.\n'
[[ "${1:-}" != --model-only ]] || exit 0
node scripts/local-docker.mjs
for caddyfile in Caddyfile Caddyfile.split-web; do
  docker run --rm --network none \
    -e STAGING_DASHBOARD_HOST=dashboard.staging.example.com \
    -e STAGING_API_HOST=api.staging.example.com \
    -e STAGING_TRACKING_HOST=track.staging.example.com \
    -e STAGING_ACME_EMAIL=operator@example.com \
    -v "$staging_fixture/ops/staging/$caddyfile:/etc/caddy/Caddyfile:ro" \
    caddy:2.10.2-alpine caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
done
bash scripts/staging/check-ingress.sh
