# Rust email platform

Flare has a Rust server, `flare-server`, for sending, receiving and watching email. It answers the same HTTP API as Resend, so Resend's SDKs work with it: change the base URL and the API key. It uses Flare's own database, organizations, API keys, sending approval and suppressions, and it passes every other path to the existing Flare API.

## Start in two minutes

You need Rust and a PostgreSQL database. `scripts/rust-db.sh start` runs a private one when PostgreSQL 17 is installed; otherwise set `DATABASE_URL`.

```sh
scripts/rust-db.sh start
cargo run -p flare-server -- dev
```

`dev` creates its secrets in `.data`, applies the migrations, and prints an API key and the addresses it listens on. No mail leaves the machine: every email goes to the test inbox.

```js
import { Resend } from 'resend';

const resend = new Resend(process.env.FLARE_API_KEY, { baseUrl: 'http://localhost:4000' });
await resend.emails.send({
  from: 'Acme <hello@example.com>',
  to: 'delivered@resend.dev',
  subject: 'Hello',
  html: '<p>It works.</p>',
});
```

The same email over SMTP: host `localhost`, port `2587`, user `resend`, and the API key as the password.

## What you can do

| Area        | Endpoints                                         | Beyond Resend                                                                                                                                            |
| ----------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Emails      | `/emails`, `/emails/batch`                        | `/emails/check` scores a message without sending it. `/emails/{id}/timeline` shows each attempt with the server's answer. `/emails/{id}/resend` repeats. |
| Test inbox  | `/test-inbox`                                     | Read captured mail. `/test-inbox/wait` holds the request until a matching email arrives and returns its links and codes, for end-to-end tests.           |
| Delivery    | `/settings`                                       | Each environment is `live`, `capture` (nothing leaves) or `redirect` (everything goes to your own addresses).                                            |
| Domains     | `/domains`                                        | `/domains/{id}/dns` compares what DNS should say with what it says. `/domains/{id}/dkim/rotate` changes the key without a gap.                           |
| Monitoring  | `/metrics`, `/logs`, `/activity`, `/health`       | Latency, bounce reasons, breakdowns by domain, provider, tag, template or broadcast, and deliverability advice per domain.                               |
| Live events | `/stream`, `/webhooks`                            | Server-sent events, webhook filters by domain and tag, a test button, every attempt, replay of one event or a period.                                    |
| Alerts      | `/alerts`, `/alerts/rules`                        | Rules on bounce rate, complaints, failures and webhook health, sent by email or webhook.                                                                 |
| Receiving   | `/emails/receiving`, `/inboxes`                   | An SMTP server for incoming mail, forwarding rules, `/emails/receiving/simulate`, shared inboxes with threads, labels, drafts and agent access.          |
| Audience    | `/contacts`, `/segments`, `/topics`, `/templates` | Imports from CSV, template versions with restore, and a preview with your own data.                                                                      |
| Broadcasts  | `/broadcasts`                                     | A preflight check, a test send, and the list of recipients with each result.                                                                             |
| Automations | `/automations`, `/events`                         | `/automations/{id}/simulate` runs the steps without sending. Failed runs can be retried.                                                                 |

A running server describes every endpoint at `/openapi.json` and shows them at `/reference`.

## In the dashboard

With the Rust server behind it, the dashboard gains these pages. Without it, they say that the engine is not running and the other pages stay as they were.

- **Monitoring**: totals and charts, deliverability per domain with next steps, live activity, bounce reasons, delivery speed by mailbox provider, top links and usage.
- **Test inbox**: captured mail with a safe preview, its headers, and the codes and links to copy.
- **Alerts**: open alerts, and the rules that raise them.
- **Emails**: a timeline with each attempt and the conversation with the receiving server.
- **Domains**: what is wrong with each DNS record, a health score with fixes, and DKIM key rotation.
- **Settings**: the delivery mode of the environment, changed only after a confirmation.

## Addresses for testing

These work in every environment and never leave the server. A label after `+` is kept, as in `delivered+signup@resend.dev`.

| Address                 | Result                                |
| ----------------------- | ------------------------------------- |
| `delivered@resend.dev`  | Delivered                             |
| `bounced@resend.dev`    | Hard bounce                           |
| `complained@resend.dev` | Delivered, then a spam complaint      |
| `suppressed@resend.dev` | Refused because the address is listed |

## Command line

`cargo install --path crates/flare-cli` installs `flare`. Set `FLARE_API_URL` and `FLARE_API_KEY`, or run `flare login`.

```sh
flare send --from hello@example.com --to delivered@resend.dev --subject Hello --text Hi
flare emails timeline <id>
flare listen --forward-to http://localhost:3000/webhooks
flare check welcome.html
flare domains dns example.com
flare metrics --by domain
flare logs tail
```

`flare listen` signs the events like a real webhook, so the code that verifies them runs unchanged on your machine. It prints the secret to use.

## Send real mail

1. Name the ways mail can leave in `MAIL_TRANSPORTS`, a JSON array. `direct` delivers to the recipient's mail server without a provider; `smtp`, `ses` and `postal` use one. The [sender guide](sender-reputation.md) lists the fields.

   ```json
   [
     {
       "id": "direct-main",
       "kind": "direct",
       "server_id": "mail-1",
       "pool_id": "transactional",
       "credential_version": "v1",
       "helo_name": "mail.example.com",
       "source_ips": ["203.0.113.10"]
     }
   ]
   ```

2. Approve the organization on the server. This creates the route, sets the limits and leaves an audit entry.

   ```sh
   flare-server approve --org acme --evidence "PTR set, port 25 open, not on blocklists" --daily-limit 50000
   ```

   Marketing mail needs its own addresses and pool: repeat with `--traffic marketing`, `--transport` and `--ip`.

3. Add a domain, publish its records, and wait for `verified`. `flare domains dns example.com` shows what is missing.

4. Set the environment to live: `PATCH /settings` with `{"delivery_mode": "live"}`. New servers started with `serve` are live by default.

Direct delivery needs port 25 open towards the internet and reverse DNS for each source address. Most cloud providers block port 25 until you ask. New addresses have no reputation, so raise the volume slowly. With SES, SMTP or Postal, the Production environment also needs the evidence for each domain that the sender guide describes.

## Run it with the rest of Flare

`flare-server serve` takes the place of the Flare API's public address and forwards what it does not handle to `FLARE_UPSTREAM_URL`. Set `FLARE_MAIL_ENGINE=rust` for the existing worker: it stops its email, webhook, inbound, broadcast and automation work, and keeps workflows and publication. Both APIs then show the same mail.

```sh
docker compose -f docker-compose.yml -f docker-compose.rust.yml up -d --build
```

Only one engine does email work at a time. Each one holds the work for 30 seconds and renews it every 10 seconds. While the TypeScript worker holds it, `flare-server` serves the API, logs a warning every 10 seconds and waits. When you set `FLARE_MAIL_ENGINE=rust` and restart the worker, the Rust server takes over within 30 seconds. To go back, stop `flare-server`, set the value back, and restart the worker. An engine that finds the other one holding the work after it started stops, so a mistake costs a restart instead of mail sent twice.

| Setting                                         | Meaning                                                                                                                                                                           |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FLARE_UPSTREAM_URL`                            | The existing Flare API. Without it, the server answers alone.                                                                                                                     |
| `FLARE_NOTIFY_ENGINE`                           | `native` (the default): Flare runs workflows itself, without Novu. `novu`: the server forwards workflows to the existing API.                                                     |
| `FLARE_STORAGE_DIR`                             | Keeps files in a directory instead of S3.                                                                                                                                         |
| `MAIL_DEFAULT_DELIVERY_MODE`                    | `live`, `capture` or `redirect` for environments without their own setting.                                                                                                       |
| `MAIL_DISPATCH_CONCURRENCY`                     | Emails sent at the same time.                                                                                                                                                     |
| `API_RATE_MAX`                                  | The highest rate a team can give one of its own API keys.                                                                                                                         |
| `SUBMISSION_SMTP_PORT`, `INBOUND_SMTP_PORT`     | Turn on the SMTP servers for sending and receiving.                                                                                                                               |
| `INBOUND_DAILY_MESSAGES`, `INBOUND_DAILY_BYTES` | Received mail per organization and day. Above it, the server asks senders to try again later.                                                                                     |
| `IMAGE_MAX_COUNT`, `IMAGE_MAX_TOTAL_BYTES`      | Images for emails that one organization can keep: 1,000 and 1 GiB unless you change them.                                                                                         |
| `SMTP_TLS_CERT`, `SMTP_TLS_KEY`                 | Certificate for both SMTP servers.                                                                                                                                                |
| `MAIL_HELO_NAME`, `MAIL_RECEIVING_HOST`         | The name this server gives itself, and the MX host that domains should point to.                                                                                                  |
| `MAIL_SPF_INCLUDE`, `MAIL_RETURN_PATH_TARGET`   | What the DNS records of new domains should say.                                                                                                                                   |
| `WORKER_PORT`                                   | Health and metrics of a server that runs only the jobs.                                                                                                                           |
| `SHUTDOWN_TIMEOUT_MS`                           | How long a stopping server waits for answers about mail it has already handed over. A mail server may take five minutes, so keep 330000; give your process manager a little more. |

## Workflows without Novu

`flare-server` runs workflows itself: triggers, delays, digests, throttles, conditions, topics, preferences, the in-app inbox, and messages by email, SMS (Twilio, Plivo), push (Apple) and chat (Slack, Discord). The `/v1` calls stay the same. Three things are new for developers:

- `GET /workflows/{id}/runs` lists what happened to each person, with every step, its output and the reason it was skipped or failed. A run can be cancelled or retried.
- `POST /workflows/{id}/simulate` shows what a run would do for one person and one payload, and sends nothing.
- `/inbox/*` serves the in-app inbox of your product. Your server gets a token with `GET /v1/subscribers/{id}/inbox-token`; the browser sends it as `Authorization: Bearer TOKEN` and can listen to `/inbox/stream` for new notifications.

When you move from Novu, note that:

- Runs that Novu had already started finish there. Let them end before you switch it off.
- A variable that the payload does not contain fails the step, with the name of the variable. Write `{{ payload.name|default('there') }}` where it can be missing.
- Phone numbers come from the subscriber's `phone`; device tokens and chat addresses from `data.<provider>`, for example `data.apns.deviceTokens`.
- SMS, push and chat are sent at most once. When the provider's answer is lost, the run says so and waits for you to retry it.

## Limits to know

- The request limit counts per server process. Two servers allow twice the rate.
- Webhook events can arrive out of order. Use their `created_at`.
- An environment can have 25 webhooks. One is turned off only when an event runs out of attempts and nothing has succeeded for five days.
- A webhook whose last answer took more than 3 seconds shares 8 delivery workers with every other slow webhook, so slow endpoints never hold up fast ones. It leaves that group as soon as it answers in time.
- An A/B test without opens or clicks waits a second time, then sends its first variant and reports no winner.
- Webhooks filtered by domain or tag do not receive broadcast events, which have neither.
- If the server is killed while a mail server is answering, Flare cannot know whether the email arrived. It marks the email as failed, says so, and never repeats it on its own.
- Bounces and complaints that arrive by email can be forged, so they never suspend an organization, and the suppressions they create can be removed. When one email went to several people at the same domain, its late bounces are ignored.
- Mail without a `Message-ID` and a `Date` can be stored twice when its sender repeats it after a lost answer.
- Captured mail does not count towards sending limits. Its content is erased after 30 days, or after the retention period of the environment when one is set.
- `DELETE /test-inbox` hides captured mail; it does not erase it. Retention does.
- Keep the old DKIM record for a few days after a rotation, until mail signed with it has arrived.
- Settings that only the Rust API has for an automation are lost when someone publishes it from the dashboard.
- OAuth apps, domain setup links and hosted DNS changes of Resend are not available.
