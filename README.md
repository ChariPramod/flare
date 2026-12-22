# Flare

Flare is a self-hosted platform for email and notifications: transactional email, campaigns, workflows, an in-app inbox and received mail. Its backend is one Rust program, `flare-server`. It needs PostgreSQL and an object store. The dashboard is a Next.js application.

The API is compatible with Resend, so the Resend SDKs work when you give them the address of your server.

## Run it

You need Docker with Compose v2.

```sh
make setup
make up
make seed
```

`make setup` writes `.env` with new secrets, `make up` builds and starts everything, and `make seed` creates the first user and an API key.

| What               | Address                           |
| ------------------ | --------------------------------- |
| Dashboard          | `http://localhost:3000`           |
| API                | `http://localhost:4000`           |
| API reference      | `http://localhost:4000/reference` |
| SMTP for your apps | `localhost:2587`                  |

Sign in with `SEED_OWNER_EMAIL` and `SEED_OWNER_PASSWORD` from `.env`. Real mail waits until you set up a [transport and approve the organization](docs/product/sender-reputation.md). To try things without sending, choose the test inbox as the delivery mode in the settings of an environment.

To put Flare on the internet, read [DEPLOY.md](DEPLOY.md).

## Develop

You need Rust 1.90 or newer, Node 22, pnpm 10.32.1 and PostgreSQL 17.

```sh
bash scripts/rust-dev.sh
```

This starts a PostgreSQL for development, builds the server and runs `flare-server dev`: an API with a key of its own, files in `.data`, and mail that stays in the test inbox. It prints the address and the key. The dashboard runs with:

```sh
pnpm install --frozen-lockfile
pnpm --filter @flare/web dev
```

The most useful checks:

```sh
cargo test --workspace
pnpm test
pnpm typecheck
pnpm docs:check
```

`bash scripts/checkpoint.sh` runs everything that has to pass before a commit, except the browser tests. It needs [gitleaks](https://github.com/gitleaks/gitleaks). The [test guide](docs/development/testing.md) explains where each kind of test belongs.

## Where things are

| Folder        | Content                                                                         |
| ------------- | ------------------------------------------------------------------------------- |
| `crates/`     | The server, the `flare` command line tool with its MCP server, and the Rust SDK |
| `apps/web`    | The dashboard                                                                   |
| `packages/`   | The TypeScript SDK                                                              |
| `migrations/` | The database schema, one SQL file for each change                               |
| `ops/`        | Settings for staging, Postal, alerts and Grafana                                |
| `scripts/`    | Checks, the acceptance run, staging checks and the backup tool                  |
| `tests/`      | Browser, live, Python and repository tests                                      |
| `docs/`       | [The documentation](docs/README.md)                                             |

[Architecture](docs/architecture/README.md) explains how the parts work together, and [one Rust backend](docs/architecture/adr/0002-one-rust-backend.md) why it is built this way. [Progress](PROGRESS.md) says what is finished and what is not verified yet.
