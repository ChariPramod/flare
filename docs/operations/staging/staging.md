# Staging pilot: email, Inbox and password/MFA

This runbook puts Flare on one public host with HTTPS. Caddy is the only service that faces the internet; mail ports are opened only when you ask for them. No host has been set up from this repository yet, so the parts that need a real domain are untested.

Do the [owner checklist](staging-owner-checklist.md) first. If the dashboard goes to Vercel, read [Vercel](vercel.md) next to this page.

## Provisioning checklist

- A Linux host with a fixed IPv4 address, Docker with Compose v2, Node 22 and OpenSSL. The images are built on the host, which takes the most memory; 4 CPUs, 8 GB of memory and 80 GB of disk are a first estimate, not a measurement. With the bundled Postal, the host must be x86-64 and wants more of each.
- Outgoing TCP port 25 and control of the reverse DNS of the address, if this host sends or receives mail itself.
- A domain whose DNS you can change.
- Open ports: 80 and 443, and with the mail option 25 and 587. SSH only from your own address. PostgreSQL, MinIO, Postal and port 4000 stay private.
- The network `172.30.250.0/24` must be free. Caddy gets `.10` and the dashboard `.11`, and the server believes the client address only from them.

## Hostnames and routing

| Setting                  | Serves                                                                                        |
| ------------------------ | --------------------------------------------------------------------------------------------- |
| `STAGING_DASHBOARD_HOST` | The dashboard                                                                                 |
| `STAGING_API_HOST`       | The API: the root, `/v1/*`, `/inbox/*`, tracked links at `/t/*` and images at `/i/*`          |
| `STAGING_TRACKING_HOST`  | Only `/t/*`, under the name of your sending domain, such as `track.notifications.example.com` |
| `STAGING_ACME_EMAIL`     | The contact for the certificates                                                              |

Point the first two at the host with A records. The tracking name is a CNAME to the API host, as the **Domains** page shows. Do not add AAAA records: this profile and its checks are for IPv4.

Caddy answers 404 for `/internal/*`, `/health`, `/ready`, `/livez` and `/readyz`. It keeps addresses and headers of requests out of its error log, because they can contain tokens. Do not put another proxy with full request logs in front of it.

For mail, the host also needs an A record for `MAIL_HELO_NAME`, reverse DNS from the address to the same name, and an MX record for each domain that receives.

## Choose the canonical Compose profile

Use the same files, in the same order, for every command. Define them once in each shell:

```sh
flare_compose=(docker compose --project-name flare-staging --project-directory "$PWD" \
  --env-file "$PWD/.env" -f docker-compose.yml -f docker-compose.staging.yml)
```

With the dashboard on Vercel, add this:

```sh
flare_compose+=(-f docker-compose.staging-split-web.yml)
```

If Flare itself receives mail or accepts it over SMTP, add this last. It publishes ports 25 and 587:

```sh
flare_compose+=(-f ops/staging/smtp.yml)
```

To run Postal on the same host, set `COMPOSE_PROFILES=postal` in `.env`. Postal then listens on port 25 only inside the Compose network.

<a id="secrets-and-internal-relay-trust"></a>

## Secrets and first start

1. `make setup` writes `.env` with new secrets. Never reuse those of a development machine.
2. Take over the settings from [`ops/staging/env.example`](../../../ops/staging/env.example), and for Vercel those from `ops/staging/env.split-web.example`. Replace the lines that exist; a name may be there only once.
3. Set the owner in `SEED_OWNER_EMAIL`, and your sending domain in `SEED_DOMAIN`.
4. Put a public certificate for `MAIL_HELO_NAME` at `ops/certs/relay.crt`, with its chain, and the key at `ops/certs/relay.key`. `.env` and the key must be readable only by you: `chmod 600`. The certificates of Caddy are for HTTPS only; renew this one yourself.
5. Set `MAIL_TRANSPORTS`, as the [sender guide](../../product/sender-reputation.md) describes. With the bundled Postal, run `bash ops/postal/setup.sh`, create an organization and a mail server in Postal, and allow your domain there.
6. Start everything except Caddy, and create the first user:

   ```sh
   "${flare_compose[@]}" up -d --build --wait flare-server flare-web
   "${flare_compose[@]}" exec flare-server /usr/local/bin/flare-server seed
   ```

7. Find your user id, and write it to `FLARE_OPERATOR_USER_IDS`:

   ```sh
   "${flare_compose[@]}" exec postgres psql -U flare -d flare -c "select id, email from users"
   ```

## Offline preflight and deployment

```sh
pnpm install --frozen-lockfile
node scripts/staging/preflight.mjs
"${flare_compose[@]}" config --quiet
"${flare_compose[@]}" config --format json | node scripts/staging/validate-model.mjs
```

Add `--split-web` and `--smtp` to the last command when you use those files. The preflight reads `.env` and the certificates and names what is missing or unsafe. It prints names, never values, and contacts nobody. The output of `config --format json` contains secrets, so send it only to the validator.

When both agree, start everything:

```sh
"${flare_compose[@]}" up -d --build --wait
```

Then sign in, turn on two-factor sign-in, and approve the organization on the operator page or with `flare-server approve`.

The services start again after a reboot of the host. Try it once, and check that all of them become healthy.

`bash scripts/staging/check-config.sh` tests the Compose and Caddy files themselves with made-up settings. It needs Docker for the Caddy part; with `--model-only` it needs only the `docker compose` command.

## Pilot acceptance and recovery

<a id="public-dns-and-https-verification"></a>

### Public DNS and HTTPS verification

Copy `ops/staging/public-manifest.example.json`, or `ops/staging/public-manifest.split-web.example.json` with Vercel, to a private place. Fill in the address and the four names: dashboard, API, tracking and mail. Run this from another machine:

```sh
node scripts/staging/verify-public.mjs --manifest /absolute/private/path/public-manifest.json
```

It checks the A, CNAME and reverse DNS records, the certificates, and that they are valid for another week. Then it asks for a few pages: the sign-in page must answer, the API must refuse a call without a key, and `/health`, `/readyz` and `/internal/metrics` must be 404. It sends no credentials and follows no redirects. Exit code 0 means that all of this is right. The report lists what it does not check, such as port 25 and real delivery.

<a id="real-pilot-and-recovery-gates"></a>

### Real pilot and recovery gates

Before you invite anybody, see each of these work on the real host, and write down the date:

1. Sign-in with two-factor, and that a viewer cannot change anything.
2. An email to mailboxes you control at two providers: delivered, with SPF, DKIM and DMARC passing in the headers that arrived.
3. A bounce or a delivery report that appears on the email.
4. A received email with an attachment, if this host receives mail.
5. A workflow that reaches the in-app inbox of your product, also after the browser loses its connection.
6. A test alert that arrives and resolves; see [alerting](../monitoring/alerting.md).
7. A backup, fetched from another provider and restored; see [backup and recovery](../recovery/backup-recovery.md). Use the profile with the same name as your Compose files.
8. A reboot of the host.

Keep the sending limits low until then. Never send an email again whose outcome is unknown.
