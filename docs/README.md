# Flare documentation

New here? The [website and backend guide](product/website-and-backend-guide.md) shows every page of the dashboard and where its code is.

| I want to…                         | Read                                                                                                                              |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Use the dashboard                  | [Dashboard tour](product/website-and-backend-guide.md), then the [product guides](product/README.md)                              |
| Understand how it is built         | [Architecture](architecture/README.md)                                                                                            |
| Change code or add tests           | [Development](development/README.md), then [where tests belong](development/testing.md)                                           |
| Call the API                       | [API contract](api/README.md), then [command line, MCP server and SDK](development/developer-tools.md)                            |
| Send and test email as a developer | [Email platform](product/rust-email-platform.md)                                                                                  |
| Put Flare on a server              | [Deploy](../DEPLOY.md), then the [staging runbook](operations/staging/staging.md)                                                 |
| Arrange accounts and a domain      | [Owner checklist](operations/staging/staging-owner-checklist.md) and [shopping list](operations/staging/staging-shopping-list.md) |
| Send real mail safely              | [Sending approval and reputation](product/sender-reputation.md)                                                                   |
| Upgrade, back up or restore        | [Deployment and upgrades](operations/deployment.md) and [backup and recovery](operations/recovery/backup-recovery.md)             |
| Find out why something is stuck    | [Reliability](operations/reliability.md) and [alerts](operations/monitoring/alerting.md)                                          |

## The folders

- [Architecture](architecture/README.md): the parts of the system and the decisions behind them.
- [Product](product/README.md): what Flare does for its users.
- [Development](development/README.md): tests, tools and the design system.
- [Operations](operations/README.md): deployment, staging, monitoring and recovery.
- [Planning](planning/README.md): work that is not done yet.
- [Archive](archive/README.md): old plans and records.
- [API](api/README.md): the generated description of the HTTP API.
- [Learning memory](memory/README.md): stories about how the project was built.

## Keeping it true

[Progress](../PROGRESS.md) says what is finished. [Acceptance](development/acceptance.md) says what the automatic run proves and what it does not. A test on a developer's machine does not prove that mail reaches a real mailbox.

Describe behavior in the product guide and commands in the runbook, and link instead of repeating. The short pages directly in `docs/` only forward old links; `pnpm docs:generate` writes them.
