# Webhooks, request logs and metrics

These pages show a team what happened to its own work. How to run a server is in [operations](../operations/README.md).

## Webhooks

A webhook is an HTTPS address of yours that Flare calls when something happens. It belongs to one environment, so Development events never reach a Production address. Create it on the **Webhooks** page, with `POST /webhooks` like in Resend, or with `POST /v1/webhooks`. The secret, which starts with `whsec_`, is shown once.

### Check the signature

Each call has the headers `svix-id`, `svix-timestamp` and `svix-signature`. The signature is an HMAC-SHA256 over `id.timestamp.body`, with the exact bytes of the body, so the libraries of [Svix](https://docs.svix.com/receiving/verifying-payloads/how) and Resend can check it. Refuse a timestamp that is more than five minutes away.

`POST /v1/webhooks/{id}/rotate` makes a new secret. For 24 hours the calls are signed with both.

### Retries

Any answer except 2xx is a failure. Flare tries at once and then after 5 seconds, 5 minutes, 30 minutes, 2 hours, 5 hours, 10 hours and 10 hours. An answer has to arrive within 15 seconds. Flare keeps the first 4 KiB of it.

A webhook is turned off when an event has used up all attempts and nothing has succeeded for five days. The dashboard then shows an alert. Turning it on again closes the alert; failed events can be sent again one by one or for a period.

An event can arrive **more than once**, for example when your answer was lost, and events can arrive out of order. Use `svix-id` to recognize a repetition: it stays the same.

### Private addresses

Flare calls only public addresses and follows no redirects. `WEBHOOK_ALLOWED_ORIGINS` names exact origins that are exceptions, such as `http://internal-receiver:8080`. Every organization can then use them and read the start of their answers, so name only receivers that may be called by all.

To develop on your own machine, use `flare listen --forward-to http://localhost:3000/webhooks` instead.

## Request logs

Flare records each API call: the time, the route, the status, the duration, who called, and the request and response without secrets. The answer has the header `x-request-id`; search for it on the **Logs** page.

- Keys, tokens, cookies, codes and passwords are removed.
- Content is not stored for emails, workflows, templates, automations, campaigns, received mail and contact imports. The reason of a refusal is kept.
- Bodies are cut at 32 KiB.
- Calls that belong to no organization are not visible to anybody in the dashboard.

`GET /v1/logs/export` returns up to 10,000 rows as CSV. Logs are deleted after `LOG_RETENTION_DAYS`, 30 unless changed. They are written in the background: when a server is killed or the database is too slow, some can be missing. `/internal/metrics` counts the ones that were dropped.

## Metrics

`GET /v1/metrics` counts the emails that were created in a period of up to 366 days. Filter by domain, tag, workflow or channel.

- **Sent** means that a mail server or a provider accepted the email.
- **Delivered, bounced, complained** are shares of the accepted recipients.
- **Opened, clicked** are shares of the accepted emails. Known automatic visitors are left out. Both are estimates.
- A rate without any emails is empty, not zero.

The page warns above 4% bounces or 0.08% complaints. The **Monitoring** page shows the same figures over time, with reasons and advice for each domain; its API is `GET /metrics`.
