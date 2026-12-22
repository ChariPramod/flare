#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077
[[ -f .env ]] || { echo 'Run make setup first.' >&2; exit 1; }
[[ ! -e ops/postal/config/postal.yml ]] || { echo 'ops/postal/config/postal.yml already exists. Nothing was changed.' >&2; exit 1; }
setting() {
  local value
  value=$(sed -n "s/^$1=//p" .env | tail -n 1)
  printf '%s' "${value:-$2}"
}
password=$(setting POSTAL_DB_PASSWORD '')
if [[ -z "$password" ]]; then
  password=$(openssl rand -hex 32)
  printf 'POSTAL_DB_PASSWORD=%s\n' "$password" >>.env
fi
hostname=$(setting POSTAL_HOSTNAME postal.localhost)
mkdir -p ops/postal/config ops/certs
openssl genrsa -out ops/postal/config/signing.key 2048 2>/dev/null
openssl rsa -in ops/postal/config/signing.key -pubout -out ops/certs/postal-public.pem 2>/dev/null
chmod 644 ops/certs/postal-public.pem
cat >ops/postal/config/postal.yml <<YAML
version: 2
postal:
  web_hostname: $hostname
  web_protocol: http
  smtp_hostname: $hostname
  allowed_request_destinations:
    - flare-server
main_db:
  host: postal-mariadb
  username: root
  password: $password
  database: postal
message_db:
  host: postal-mariadb
  username: root
  password: $password
  prefix: postal
rails:
  secret_key: $(openssl rand -hex 32)
dns:
  mx_records:
    - $hostname
  spf_include: $(setting POSTAL_SPF_HOST "$hostname")
  return_path_domain: $(setting POSTAL_RETURN_PATH "$hostname")
  route_domain: routes.$hostname
YAML
echo 'Created ops/postal/config and ops/certs/postal-public.pem. Secrets were not printed.'
