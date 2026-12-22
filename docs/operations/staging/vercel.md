# The dashboard on Vercel

The dashboard can run on Vercel while `flare-server`, PostgreSQL and the object store stay on your own host. This page lists what differs from the [staging runbook](staging.md). It has not been tried on a real Vercel project yet; the last section says what to check there.

## Project settings

Import the repository as one Next.js project:

| Setting                                         | Value                                                              |
| ----------------------------------------------- | ------------------------------------------------------------------ |
| Root directory                                  | `apps/web`                                                         |
| Include source files outside the root directory | On, because the dashboard uses `packages/shared` and the lock file |
| Node.js                                         | 22.x                                                               |
| Install command                                 | `pnpm install --frozen-lockfile`                                   |
| Build command                                   | `cd ../.. && pnpm exec turbo run build --filter=@flare/web...`     |
| Output directory                                | The default of Next.js                                             |

## Settings of the dashboard

Set these in the Vercel project. They are read on the server, so do not give them a `NEXT_PUBLIC_` name.

| Variable                       | Value                                                                |
| ------------------------------ | -------------------------------------------------------------------- |
| `WEB_ORIGIN`                   | The address of the dashboard, such as `https://flare.example.com`    |
| `FLARE_API_URL`                | The address of the API, such as `https://api.flare.example.com`      |
| `FLARE_DASHBOARD_PROXY_SECRET` | The secret described below, the same as on the server                |
| `FLARE_VERCEL_PREVIEW_BACKEND` | Leave it out. `true` lets preview deployments use the API; see below |

Both addresses are `https`, without a path or a slash at the end. If a value is missing or wrong, the dashboard says so instead of contacting an API.

A preview deployment gets no access to an API unless `FLARE_VERCEL_PREVIEW_BACKEND` is `true`. Do that only with a separate test server that has the address of the preview as its `WEB_ORIGIN`.

## Signed forwarding

The dashboard passes requests of the browser on to the API. On Vercel it signs each one, so that the API can believe the client address in it. Make the secret in a terminal:

```sh
node -e "process.stdout.write('fdp_' + require('node:crypto').randomBytes(32).toString('base64') + '\n')"
```

Put it into the Vercel project and into `.env` on the host. Use it for nothing else. To change it, change both sides at the same time: there is one active secret, and requests with another one are refused.

The signature covers the method, the path and query, the body, the headers that decide who is asking, the client address, the time and a number that is used once. The clocks may differ by up to 60 seconds. The signature gives nobody any rights: sessions, roles and two-factor checks work as always.

## Large content

A Vercel function accepts at most [4.5 MB](https://vercel.com/docs/functions/limitations), and the dashboard stops at 4 MiB. Sending an email, and reading a sent or received one with its files, therefore go directly from the browser to the API.

For each transfer the dashboard asks the API for a permission. It lasts at most five minutes and is good for one address, one method and, when sending, exactly one content. The API checks the session and the role again when it is used. The browser sends it only as a header, never in an address.

This needs `PUBLIC_API_URL` and `WEB_ORIGIN` on the server set to the two public addresses, and an API host that browsers can reach.

The in-app inbox on the **Subscribers** page also talks directly to the API, at `/inbox/*`, like the inbox in your own product.

## Settings of the host

1. Prepare `.env` as in the [staging runbook](staging.md#secrets-and-internal-relay-trust), then take over the settings from [`ops/staging/env.split-web.example`](../../../ops/staging/env.split-web.example).
2. Add `docker-compose.staging-split-web.yml` to the [Compose files](staging.md#choose-the-canonical-compose-profile), and use it for every command.
3. Give `--split-web` to `validate-model.mjs`.

With this file Caddy has no site for the dashboard, and the server believes client addresses only from Caddy and from signed requests. The dashboard container on the host still runs, without a public address, so that you can go back.

The dashboard's DNS record and certificate belong to Vercel. The API, tracking and mail names still point to your host.

For the [public check](staging.md#public-dns-and-https-verification), start from `ops/staging/public-manifest.split-web.example.json`. It accepts the addresses of Vercel for the dashboard and the address of your host for everything else.

## Backup and going back

Use the backup profile for the split dashboard; see [backup and recovery](../recovery/backup-recovery.md). A backup contains the host's settings and data. It does not contain the Vercel project, so write down its settings and keep the secret in your password manager.

To go back to the dashboard on the host, point the dashboard's DNS record to the host, leave out `docker-compose.staging-split-web.yml`, set `STAGING_WEB_MODE`, `TRUST_PROXY` and `FLARE_FORWARD_CLIENT_IP` as in `ops/staging/env.example`, and start again.

## Check on the real project

1. The build passes with the settings above, and a preview deployment cannot reach the API.
2. Sign-in with two-factor, a change of environment, a sign-out, and a viewer who cannot change anything.
3. Too many wrong passwords from one address do not lock out a person at another address. This shows that the API sees the real client addresses.
4. An email with a large attachment is sent, and a received one downloads.
5. The in-app inbox on the **Subscribers** page shows a new notification, also after the connection was lost.
6. The public check passes from another machine.
