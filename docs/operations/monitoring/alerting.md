# Staging alerts and operational evidence

The repository has alert rules for Prometheus and an example for Alertmanager. It does not install them, and the example sends nothing until you add a receiver.

## Validate without hosting

```sh
bash scripts/staging/check-alerts.sh
```

This needs Docker. It checks the rules, the scrape settings and the Alertmanager example, and it runs the tests in `ops/alerts/flare.rules.test.yml`, which let each alert fire and recover. The containers have no network. CI runs the same script.

## Private deployment

1. Give Prometheus `ops/alerts/prometheus.example.yml` and `ops/alerts/flare.rules.yml`, on the same private network as `flare-server`.
2. Write the value of `METRICS_TOKEN` to a file and mount it at `/run/secrets/flare_metrics_token`.
3. Copy `ops/alerts/alertmanager.example.yml` and replace the receiver `owner-not-configured` with your own.
4. If you run `flare-server worker` on its own, add `flare-server-worker:4001`, or its real name, as a second target. Change the address in the rule `FlareTargetMissing` when your server has another name.

Prometheus, Alertmanager and `/internal/metrics` must stay private.

The figures about work come from the database when Prometheus asks for them. One read-only query with a limit of 2.5 seconds answers all of them. A count stops at 10,001, which means "at least that many".

| Figure                                           | Meaning                                                                                                                         |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `flare_due_operations{kind}`                     | Work that could be done now: workflows, email, webhooks, received mail, forwards, automations, publications, broadcasts, events |
| `flare_oldest_due_operation_seconds{kind}`       | How long the oldest of them has been due                                                                                        |
| `flare_pending_operations{kind}`                 | Workflows, emails and webhooks that are not finished, with those that are scheduled for later                                   |
| `flare_dead_letters{kind}`                       | Work that Flare has given up                                                                                                    |
| `flare_sending_safety_issues{kind}`              | Held emails, emails with an unknown outcome, suspended organizations, old DNS checks and old transport evidence                 |
| `flare_operational_collection_success`           | 1 when the last query worked. After a failure the old counts stay and this is 0                                                 |
| `flare_operational_collection_timestamp_seconds` | When the last query worked                                                                                                      |
| `flare_dependency_ready{dependency}`             | 1 when `database` and `objects` answer                                                                                          |
| `flare_http_seconds`                             | Time of requests by route, method and status                                                                                    |
| `flare_provider_attempts_total`                  | Attempts to hand over mail, by transport and result                                                                             |
| `flare_request_logs_dropped_total`               | Request logs that could not be stored                                                                                           |

No label contains an organization, a domain or an address.

## Respond to alerts

| Alert                                      | First steps                                                                                                             |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `FlareTargetDown`, `FlareTargetMissing`    | Is the server running, and does the token match? Look at `docker compose ps` and the logs                               |
| `FlareOperationalMetricsStale`             | The query fails or takes too long. Look at the database. Until it works, the other counts are old                       |
| `FlareDependencyUnavailable`               | The database or the object store does not answer                                                                        |
| `FlareDurableBacklogOld`                   | Work has been due for more than five minutes. Is a process with jobs running? Do the logs show errors?                  |
| `FlareDeadLettersPresent`                  | Open **Dead letters**, correct the cause and retry. Old failures keep the alert active                                  |
| `FlareAmbiguousAcceptance`                 | An email has an unknown outcome. Look at the mail server; do not send it again blindly                                  |
| `FlareSendingHeld`, `FlareSenderSuspended` | Read the reason on the email or on the operator page. Resuming a sender needs a platform operator                       |
| `FlareSenderEvidenceStale`                 | Check the DNS and the evidence of the domain again, as [the sender guide](../../product/sender-reputation.md) describes |

A backup stops the server on purpose. Create a silence in Alertmanager for that time, with an end.

## Required external monitoring gates

Flare does not measure these, and each has failed somebody before. Add them yourself:

- free disk space and free inodes on the volume of the database and of the object store;
- the age of the last backup that has reached another host, and of the last restore that worked;
- a check from outside the host, because Prometheus cannot report that its own host is down;
- the public HTTPS address and its certificate;
- Postal, when you run it.

## Live notification and recovery drill

Before you rely on the alerts, send one test alert through Alertmanager and see it arrive, then see it resolve. Stop `flare-server` for a few minutes: `FlareTargetDown` must arrive, and after the start it must go away. Write down the date and who received it.
