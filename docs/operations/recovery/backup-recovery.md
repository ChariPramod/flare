# Encrypted deployment backups and isolated recovery

`scripts/operations/backup.mjs` stops an installation, copies its volumes and private files, and encrypts them. It restores them into a new, separate Docker project that cannot reach the network. It never starts the source again, never uploads anything and never sends mail.

## Scope and prerequisites

A backup holds:

- the volumes of PostgreSQL and MinIO;
- with Postal, the volumes of its database and configuration;
- on staging, the two volumes of Caddy, with the certificates;
- `.env`, the Compose files, `ops/certs`, `ops/postal/config` and the Caddy file.

DNS, firewall rules, cloud accounts and the settings of a Vercel project are not in it. Write those down somewhere else.

The tool runs on the host itself, with Node 22 and a local Docker. It refuses a remote Docker, a Compose file it does not know, and a container whose settings differ from `.env`; it then names the service and the settings. Run `docker compose up -d` for that service first. Services that only set things up, such as `flare-migrate`, may have run with older settings. Name the files you run with by profile:

| Profile                  | Compose files, in this order                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `local`                  | `docker-compose.yml`                                                                                               |
| `staging`                | `docker-compose.yml`, `docker-compose.staging.yml`                                                                 |
| `staging-smtp`           | `docker-compose.yml`, `docker-compose.staging.yml`, `ops/staging/smtp.yml`                                         |
| `staging-split-web`      | `docker-compose.yml`, `docker-compose.staging.yml`, `docker-compose.staging-split-web.yml`                         |
| `staging-split-web-smtp` | `docker-compose.yml`, `docker-compose.staging.yml`, `docker-compose.staging-split-web.yml`, `ops/staging/smtp.yml` |

Postal is included when `COMPOSE_PROFILES=postal` is in `.env`.

## Key custody and preparation

The key is a file with 32 random bytes that only you can read:

```sh
umask 077
openssl rand 32 > /srv/recovery-keys/flare-backup.key
```

Keep a copy away from the host. Without it nobody can open the backup, and without the `FLARE_ENCRYPTION_KEY` in the backup nobody can read the stored secrets.

First look at what would be copied. This changes nothing:

```sh
node scripts/operations/backup.mjs plan \
  --root /srv/flare --project flare-staging --profile staging
```

Then make the backup. Flare is down from here until you start it again:

```sh
node scripts/operations/backup.mjs backup \
  --root /srv/flare --project flare-staging --profile staging \
  --output /srv/private-backups/flare-2026-12-22 \
  --key-file /srv/recovery-keys/flare-backup.key --maintenance
```

The folder must not exist yet. All paths are absolute. Start Flare again with the Compose files you always use.

You need free space for the backup and for the largest volume in plain form. The plain copy is deleted at the end; when the host loses power in between, look for it in the temporary folder.

## Off-host transfer and retention

Copy the whole folder to another provider, with an account that can only add files. Then fetch it again and restore it once: a finished upload is not yet a backup. Decide how often you back up, how long you keep a copy, and who looks at its age.

## Restore without delivery

The host needs the same images as the source, with the same versions, already downloaded. Then:

```sh
node scripts/operations/backup.mjs restore \
  --archive /srv/private-backups/flare-2026-12-22 \
  --key-file /srv/recovery-keys/flare-backup.key \
  --target-root /srv/recovery/flare-2026-12-22 \
  --target-project flare-recovery-20261222 --isolated
```

The tool checks every file before it creates anything. A wrong key or a changed file ends it there. It then starts only PostgreSQL, MinIO and, when it is in the backup, the database of Postal, in a network without a way out. Look at the data and at `/srv/recovery/flare-2026-12-22/private`, which holds the private files.

To work with restored data, stop the restored project and start the same release with its name as the Compose project and the restored `.env`: Compose finds volumes by that name. Practise this before you need it, and check these first:

- The source must stay stopped. Two servers on copies of the same data send the same mail twice.
- Emails that left after the backup are still waiting in it, and would be sent again. Scheduled emails and broadcasts start as soon as the jobs run.
- `flare-server serve --no-worker` answers the API and the dashboard and runs no jobs, so it sends nothing. Use it to look at the data and to cancel what must not go out. `MAIL_SANDBOX=true` is not enough: it only catches mail that is accepted after it was set.

## Backups of the TypeScript version

A backup made before the change to `flare-server` contains Redis and MongoDB. This tool cannot open it. Restore it with the release that made it.

## Executed evidence

The [acceptance run](../../development/acceptance.md) on GitHub makes an encrypted backup of a filled installation, restores it into a separate project and compares the number of emails, contacts and migrations. Before that it restores a dump of PostgreSQL into a second database, starts a server on it and reads the data through the API. Unit tests cover a wrong key, a changed file and unsafe archives. None of this shows that your copy reached another host, or that you can find the key.
