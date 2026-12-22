# Architecture

Flare is one server, one dashboard and two stores.

```mermaid
flowchart LR
    Browser[Browser] --> Web[Dashboard: Next.js]
    Web --> Server
    Clients[SDKs, flare, API clients] --> Server
    Apps[Your product: in-app inbox] --> Server
    Server[flare-server] --> Database[(PostgreSQL)]
    Server --> Files[(S3 bucket or directory)]
    Server --> Out[Mail servers, SES, SMTP or Postal]
    In[Incoming mail] --> Server
```

`flare-server serve` answers the API, runs the background jobs and listens for SMTP in one process. `serve --no-worker` and `worker` split the API from the jobs when one machine is not enough. PostgreSQL holds every record and every queue, so a server can stop at any moment and another one continues. The object store holds MIME and attachments.

## The crates

| Crate              | What it does                                                                                        |
| ------------------ | --------------------------------------------------------------------------------------------------- |
| `flare-server`     | The binary: commands, HTTP and SMTP listeners, start and stop, setup and seed, the OpenAPI document |
| `flare-core`       | Settings, database and migrations, jobs, permissions, rate limits, encryption, file storage         |
| `flare-identity`   | Sign-in, two-factor, single sign-on, invitations, teams, environments, API keys, the audit log      |
| `flare-sending`    | `/emails` and `/domains`: accepting mail, checking domains and DNS                                  |
| `flare-mail`       | Building, signing and reading MIME                                                                  |
| `flare-delivery`   | Sending: routes, limits, retries, suppressions, provider callbacks, tracking                        |
| `flare-inbox`      | Receiving mail, forwarding rules, shared inboxes                                                    |
| `flare-audience`   | Contacts, lists, segments, topics, templates, layouts, translations, images and broadcasts          |
| `flare-automation` | Automations: triggers, steps, waits and runs                                                        |
| `flare-notify`     | Notification workflows, subscribers, SMS, push and chat, the in-app inbox, publishing to Production |
| `flare-observe`    | Webhooks, request logs, metrics, alerts, failed work, `/internal/metrics`                           |
| `flare-operator`   | The pages of the platform staff                                                                     |
| `flare-sdk`        | The Rust client                                                                                     |
| `flare-cli`        | `flare`, the command line, and `flare mcp`, the MCP server                                          |

Migrations are in `migrations/`. The dashboard is in `apps/web`.

## Decisions

- [0002 — One backend, in Rust](adr/0002-one-rust-backend.md) is the current one. It replaces decision 0001.

Read next: the [website and backend guide](../product/website-and-backend-guide.md) follows a request through the system, and the [HTTP contract](../api/README.md) describes the API. Write a new decision here when it changes how the system is built or run.
