# Deploy Flare

This page is the short path to a server on the internet. Each step links to the page with the details.

No public host has been set up from this repository yet. What needs a real domain, real mailboxes or a second provider is listed as a [pilot check](docs/operations/staging/staging.md#real-pilot-and-recovery-gates). Keep sending limited to mailboxes you control until those checks pass.

## 1. Decide where it runs

| Part                                     | Where                                                                     |
| ---------------------------------------- | ------------------------------------------------------------------------- |
| `flare-server`, PostgreSQL, object store | One Linux host with Docker                                                |
| Dashboard                                | The same host, or [Vercel](docs/operations/staging/vercel.md)             |
| Outgoing mail                            | Any SMTP service, Amazon SES, your own server, or Postal on the same host |

The [owner checklist](docs/operations/staging/staging-owner-checklist.md) lists the accounts, the domain and the questions for the hosting provider.

## 2. Get the release

Deploy a tag, not a branch, so that later work cannot change what you run. `v0.1.0-rc.1` is the last release with the TypeScript backend; use a newer one. If there is none yet, write down the commit you deploy.

```sh
git clone https://github.com/ChariPramod/flare.git
cd flare
git checkout <tag>
git rev-parse HEAD
```

## 3. Configure, check and start

Follow the [staging runbook](docs/operations/staging/staging.md). In short:

1. `make setup` writes `.env` with new secrets.
2. Take over the settings from `ops/staging/env.example`, and choose the Compose files.
3. `node scripts/staging/preflight.mjs` names everything that is missing or unsafe.
4. Start, create the first user with `flare-server seed`, and turn on two-factor sign-in.
5. Set up a transport and [approve the organization](docs/product/sender-reputation.md).

## 4. Check from outside

`node scripts/staging/verify-public.mjs --manifest FILE` checks DNS, certificates and that private addresses are closed. Run it from another machine. Then go through the pilot checks.

## 5. Keep it running

- [Backup and recovery](docs/operations/recovery/backup-recovery.md): encrypted backups, and how to test one.
- [Alerting](docs/operations/monitoring/alerting.md): metrics and rules for Prometheus.
- [Upgrades](docs/operations/deployment.md#upgrade-procedure), and the [upgrade from the TypeScript version](docs/operations/deployment.md#upgrade-from-the-typescript-version).
