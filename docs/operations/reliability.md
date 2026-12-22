# Reliability and operations

PostgreSQL is the queue. Every piece of work is a row with a due time. A server takes a row for a limited time, called a lease, does the work and writes the result. When a server stops or dies, the lease ends and another one continues. Nothing has to be rebuilt.

## Limits

Each API key may make 10 requests per second with a burst of 10. `API_RATE_LIMIT` and `API_RATE_BURST` change the default, a key can have its own values, and `API_RATE_MAX` is the highest that a team can choose. Every answer has the headers `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`. A refused request gets 429 with `Retry-After`.

Sign-in and the other public account calls have a separate limit per address: `AUTH_RATE_LIMIT` and `AUTH_RATE_BURST`. The address is the one of the connection, unless it belongs to a proxy in `TRUST_PROXY`; then Flare believes the last entry of `X-Forwarded-For`. Name only your own proxies there.

The counters are in the memory of each API process. Two processes allow twice the rate, and a restart starts them again.

## Email recovery

A temporary refusal is tried again after 1, 5 and 15 minutes, then with longer pauses for about two days. When a route has more than one transport, Flare changes to the next one after four attempts. A permanent refusal ends at once. All retries send the same signed bytes.

When a mail server got the message but its answer was lost, nobody can know whether it arrived. Flare marks the email as failed with an unknown outcome and never sends it again by itself. The same happens when Flare is killed during an attempt: the lease ends after two minutes, and the next server closes the attempt as unknown. Emails without a started attempt are simply sent.

## Workflow recovery

A run holds its position in PostgreSQL: which step is next and when. Delays and digests are due times, so they survive any restart. A step that fails for a temporary reason is tried again, at most five times. SMS, push and chat are sent at most once: when the provider's answer is lost, the run says so and waits for somebody to retry it. `GET /workflows/{id}/runs` lists every run with its steps and the reason for each.

## Automation recovery

One step is one transaction. Either the email, the use of the limit and the next step are all stored, or none is. A temporary failure is tried again up to five times, and a permanent one stops the run. A wait keeps its deadline when a step is retried.

## Dead letters

Work that Flare has given up is on the **Dead letters** page and at `GET /v1/dead-letters`: workflows, emails, webhooks, received mail, forwards, automations and publications. Correct the cause first, then use **Retry** or `POST /v1/dead-letters/{kind}/{id}/redrive`. Flare refuses to repeat an email whose outcome is unknown. Look for it at the mail server first.

## Observability and shutdown

Set `METRICS_TOKEN` to at least 32 random characters. `GET /internal/metrics` then answers to `Authorization: Bearer TOKEN` in the Prometheus format, on port 4000 for `serve` and on `WORKER_PORT` for `worker`. Without a token it does not exist. It must not be reachable from the internet. [Alerting](monitoring/alerting.md) lists the figures and `ops/grafana/flare.json` is a dashboard for Grafana.

`/health` says that the process runs. `/ready` says that the database and the object store answer; it returns 503 when one does not. `flare-server healthcheck` asks the same from inside the container.

On SIGTERM the server stops taking work, finishes what it holds, writes the remaining request logs and closes. A mail server may take five minutes to answer, so `SHUTDOWN_TIMEOUT_MS` is 330000. Give your process manager a little more; the Compose file gives 345 seconds. Logs are lines of JSON on standard error when `NODE_ENV` is `production`; `RUST_LOG` sets their level.

What Flare deletes by itself:

| Data                                                                 | When                                                                                                 |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Request logs                                                         | After `LOG_RETENTION_DAYS`, 30 unless changed                                                        |
| Ended workflow runs, inbox items and the segment history of contacts | After `HISTORY_RETENTION_DAYS`, 90 unless changed                                                    |
| The content of emails                                                | After the retention that an environment has set. Captured mail: after 30 days                        |
| Files that nothing uses                                              | About an hour after the upload; see [files and their cleanup](deployment.md#files-and-their-cleanup) |

Consent, suppressions and the audit log are never deleted by age.

## Verification boundaries

`cargo test --workspace` checks these rules against a real PostgreSQL, and the [acceptance run](../development/acceptance.md) kills a server in the middle of a campaign. Neither shows how your host, your provider or your network behaves. Try a restart, an alert and a restore on the real host before you depend on them.
