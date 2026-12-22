# Deployment, upgrades and recovery

Flare needs one Linux host with Docker and Compose v2. The host runs `flare-server`, PostgreSQL, MinIO and the dashboard; Postal is optional. For a host that the internet can reach, follow the [staging runbook](staging/staging.md), which adds HTTPS and a firewall boundary to the steps here.

## Installation

```sh
make setup
make up
make seed
```

- `make setup` builds the server image and writes `.env` with new secrets and a certificate for this machine. It keeps every value that is already there and adds what is missing, so it is safe to run again.
- `make up` builds the images, runs the migrations and starts everything. It returns when all services are healthy.
- `make seed` creates the first organization, its owner, an API key and a sample domain from the `SEED_` settings. It changes nothing that exists.

The dashboard is at `http://localhost:3000`, the API at `http://localhost:4000` and its reference at `http://localhost:4000/reference`. Sign in with `SEED_OWNER_EMAIL` and `SEED_OWNER_PASSWORD` from `.env`.

Before other people use it:

1. Set `PUBLIC_API_URL`, `TRACKING_URL` and `WEB_ORIGIN` to the real HTTPS addresses, and `TRUST_PROXY` to the address of your reverse proxy. [`.env.example`](../../.env.example) explains every setting.
2. Put a certificate for the name in `MAIL_HELO_NAME` at `ops/certs/relay.crt` and `ops/certs/relay.key`. The one from setup is for this machine only. `FLARE_UID` and `FLARE_GID` are the user that owns the key.
3. Set `FLARE_ACCOUNT_EMAIL_FROM`, so that invitations and password resets can be sent.
4. Set `FLARE_REGION` to where this server and its data are, such as `eu-london`. Every new domain shows it, and a request for another region is refused.
5. Say how mail leaves in `MAIL_TRANSPORTS` and [approve the organization](../product/sender-reputation.md). Until then real mail is held.
6. Keep `.env`, `ops/certs` and, with Postal, `ops/postal/config` in your secret store. Without `FLARE_ENCRYPTION_KEY` the stored secrets cannot be read.

### What the internet may reach

| Address on the API port                                   | Who may call it                                      |
| --------------------------------------------------------- | ---------------------------------------------------- |
| The API at the root and at `/v1`, `/inbox`, `/t` and `/i` | Everybody. Each call checks its own key or signature |
| `/internal/metrics`                                       | Only your monitoring. The proxy must refuse it       |
| `/health`, `/ready`, `/livez`, `/readyz`                  | Only the host and your monitoring                    |

`/metrics` without `/internal` is a call of the public API: the email figures of a team. PostgreSQL, MinIO and the administration of Postal must stay private. The Caddy files in `ops/staging` apply these rules.

### Postal

Postal is off by default. To run it on the same host, set `COMPOSE_PROFILES=postal` in `.env`, then run:

```sh
bash ops/postal/setup.sh
make up
docker compose run --rm postal postal make-user
```

The script writes `ops/postal/config` and a key pair. Keep the setting in `.env`: every Compose command and the backup tool read it. Then follow [provider setup](../product/email-pipeline.md#provider-setup).

### One process or two

`flare-server serve` runs the API and the jobs. To put them on two machines, run `serve --no-worker` for the API and `worker` for the jobs, with the same `.env`. Several workers can share the work, because PostgreSQL decides who does a job. Each API process counts request limits for itself, so two of them allow twice the rate.

## Upgrade procedure

These steps are for an installation that already runs `flare-server`. For an older one, see [the TypeScript version](#upgrade-from-the-typescript-version).

1. Read the change log and take a [backup](recovery/backup-recovery.md).
2. Check out the new release. Keep `.env`; `make setup` adds settings that are new.
3. Run `make up`, or the same Compose files that you always use. `flare-migrate` runs first, and the server starts when it has finished.
4. Check `docker compose ps`, send an email to yourself, and look at **Dead letters** in the dashboard.

Only one migration runs at a time. Each file is one transaction. It waits at most one second for a busy table, lets other work through, and tries again for up to five minutes. Files that end in `.concurrent.sql` only create indexes and do not block writes. When a file fails, the files before it stay applied: fix the cause and run the command again. Never change a file that has been applied; the server compares each one with what the database remembers.

A database never goes back to an older version. If the new release does not work, restore the backup with the release that made it.

## Upgrade from the TypeScript version

This is for v0.1.0-rc.1 and every later version that still had `flare-api`, `flare-worker` and Novu. Plan a maintenance window. The new version uses the same PostgreSQL, MinIO and Postal volumes.

What is **not** carried over from Novu:

- **Runs that Novu had started.** A delay or a digest that was waiting there is not sent.
- **Runs that were still waiting to be handed to Novu.** They stay in the list and never start. Trigger them again if they still matter.
- **The in-app inbox.** Old notifications and what people had read are gone; the inbox starts empty.
- **Choices that people made inside the Novu inbox.** Preferences saved through Flare's API or dashboard are kept.
- **Steps of old runs.** Flare still lists the runs with their payload and status.
- **Providers that Flare does not have.** Their integrations stay in the list and cannot send. SMS works with Twilio and Plivo, push with Apple, and chat with Slack and Discord.

Workflows, subscribers, topics, integrations, layouts, translations, emails, contacts, domains, API keys, users and settings are in Flare's own database and are kept.

### 1. Prepare

1. Stop triggering workflows and wait until the delays and digests you care about have ended.
2. Look for variables that a payload may not contain. A missing variable now fails the step and names it. Write `{{ payload.name|default('there') }}` where it can be missing.
3. If your product shows the Novu inbox, prepare its replacement: your server asks `GET /v1/subscribers/{id}/inbox-token` for a token, and the browser uses it with `/inbox/*`.

### 2. Stop the old version and back up

In the old checkout, with the Compose files you always use:

```sh
docker compose stop flare-worker flare-smtp-relay flare-api
```

Then take a backup with the **old** checkout: its `scripts/operations/backup.mjs` includes the Redis and MongoDB volumes. The new tool cannot restore backups of the old one. Keep the old checkout, its `.env` and its images until you are sure.

### 3. Change the settings

Check out the new release in the same directory, so that Compose finds the same volumes. Then change `.env`:

| Old                                                                                        | New                                                                                                                   |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `TRANSPORT`, `TRANSPORT_PRIORITY`, `POSTAL_API_URL`, `POSTAL_API_KEY` and the AWS settings | One entry for each server in [`MAIL_TRANSPORTS`](../product/sender-reputation.md#configure-named-transport-instances) |
| Mailpit for development                                                                    | `MAIL_DEFAULT_DELIVERY_MODE=capture`: the test inbox of the dashboard. Mailpit still works through `SMTP_HOST`        |
| `SMTP_RELAY_PORT`, SMTP with an API key on port 2525                                       | Port **2587**, user `resend`, the API key as the password. Port 2525 now receives mail from the internet              |
| Postal, always on                                                                          | `COMPOSE_PROFILES=postal` when you use it                                                                             |
| `REDIS_URL`, `STORE_ENCRYPTION_KEY`, every `NOVU_` setting                                 | Remove them. The server ignores them and names them once when it starts                                               |

Keep `FLARE_ENCRYPTION_KEY`, `JWT_SECRET`, `POSTGRES_PASSWORD` and the S3 settings as they are.

With Postal, add `flare-server` to `allowed_request_destinations` in `ops/postal/config/postal.yml`, and change the address of its webhooks and HTTP endpoints from `http://flare-api:4000` to `http://flare-server:4000`.

### 4. Start and check

```sh
make setup
make up
docker compose up -d --remove-orphans
```

`--remove-orphans` removes the containers of the old services and keeps their volumes. Then:

1. `docker compose logs flare-migrate` names each migration it applied, and `docker compose ps` shows every service as healthy.
2. Sign in, open **Domains**, and check that your domains are verified.
3. Send an email to yourself, and trigger a workflow for a test subscriber.
4. Open each workflow that sends email. It needs an email integration with the provider `smtp` and a `from` address on a verified domain.
5. Point alerts at `flare-server:4000/internal/metrics`. The targets of the worker and the relay are gone; see [alerting](monitoring/alerting.md).

### 5. Go back if you must

Nothing deletes the old volumes, but the migrations have changed the database, and the old version was not made for it. To go back, stop the new version and restore the backup from step 2 with the old checkout. Mail that the new version has sent is not known to the restored one, so compare the two before you start its worker.

When you are sure, delete what is left of the old services. This cannot be undone:

```sh
docker volume rm flare_redis-data flare_novu-mongo-data flare_novu-redis-data
```

The names start with the name of your Compose project.

## Backup and restore

`scripts/operations/backup.mjs` stops the installation, copies its volumes and private files, and encrypts them. The [backup guide](recovery/backup-recovery.md) has the commands and explains how to restore without sending anything.

A copy of PostgreSQL alone is `docker compose exec -T postgres pg_dump -U flare -Fc flare`. It is not enough: MIME and attachments are in the object store, and stored secrets need `FLARE_ENCRYPTION_KEY`.

<a id="journaled-uploads-and-orphan-cleanup"></a>

## Files and their cleanup

Before Flare writes a file, it notes the name in the database. A file that no email or received message uses an hour later is deleted, and Flare tries again later in case a slow upload arrives after the first delete. Content also goes when the retention of an environment ends or when somebody erases it.

**The bucket must not keep old versions.** Flare deletes a file by its name and does not look at the versioning of the bucket. In a bucket with versioning, deleted content stays behind as an old version. Use a bucket without versioning, or add a lifecycle rule that expires old versions. The bucket that `make up` creates has no versioning.

Flare needs permission to read, write and delete objects. It does not need `s3:GetBucketVersioning`. When you move to another endpoint or bucket, files that were waiting for cleanup in the old one stay there.

## Troubleshooting

| Symptom                                      | Check first                                                                                                |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| The server does not start                    | `docker compose logs flare-server`. It names the setting that is missing or wrong                          |
| Nobody can sign in                           | `WEB_ORIGIN` must be the exact address in the browser. `curl http://localhost:4000/ready` must say `ready` |
| The API answers 429                          | The limit of the API key, in the `RateLimit-` headers                                                      |
| SMTP refuses the password                    | User `resend`, the API key as the password, STARTTLS on port 2587                                          |
| A domain stays pending                       | `flare domains dns example.com` shows each record and what is wrong with it                                |
| Emails are held                              | The reason is on the email. Usually the organization is not approved, or the limit is reached              |
| A workflow step fails                        | Open the run: every step shows its error. A missing variable is named                                      |
| An email failed with an unknown outcome      | The mail server may have accepted it. Look there before you send it again                                  |
| `/ready` says `unavailable`                  | The database or the object store does not answer                                                           |
| A migration has changed since it was applied | Put the original file back and write a new migration                                                       |
