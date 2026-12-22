# Tests

Use the smallest suite that can show the behavior.

| What you want to check                                                    | Where                               | Command                                      |
| ------------------------------------------------------------------------- | ----------------------------------- | -------------------------------------------- |
| A rule or a calculation in the backend                                    | Next to the code, in `crates/*/src` | `cargo test -p flare-mail --lib`             |
| Routes, the database, jobs, SMTP                                          | `crates/*/tests`                    | `cargo test -p flare-delivery --test engine` |
| The whole server in one process                                           | `crates/flare-server/tests/server`  | `cargo test -p flare-server --test server`   |
| Logic of the dashboard                                                    | `apps/web/**/*.test.ts`             | `pnpm test`                                  |
| The TypeScript SDK, Compose files, staging checks, backup tool, documents | `tests/unit`                        | `pnpm exec vitest run tests/unit`            |
| Pages of the dashboard with a made-up API                                 | `tests/e2e`                         | `pnpm test:e2e`                              |
| Pages of the dashboard with a real server                                 | `tests/live`                        | [The acceptance run](acceptance.md)          |
| The built images together: upgrade, crash, backup                         | `scripts/acceptance`                | `bash scripts/acceptance.sh`                 |
| A server that is already deployed                                         | `tests/python`                      | [Python tests](testing-python.md)            |

## Backend

The tests need a PostgreSQL 17 on port 55440. This starts one that is only for tests and development:

```sh
bash scripts/rust-db.sh start
```

It keeps its data in `.tools/pgdata`. `TEST_DATABASE_URL` names another server. Each test creates its own database, called `flare_t_…`, and removes it afterwards, so the tests run at the same time without touching each other. After an interrupted run, `bash scripts/rust-db.sh clean` removes what is left.

```sh
cargo test --workspace
cargo test -p flare-delivery --test engine dispatch
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
```

The second command runs only the tests with `dispatch` in their name.

The tests use real PostgreSQL and real SMTP connections on this machine. Providers and DNS are small servers inside the tests. When you change how work is claimed or repeated, add a test where two workers compete, or where one stops in the middle: `crates/flare-delivery/tests/engine/restart.rs` is an example. `throughput.rs` next to it watches the speed of sending.

## Dashboard and repository

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm openapi:check
pnpm docs:check
```

`openapi:check` fails when the generated files of the TypeScript SDK do not match `docs/api/openapi.json`. `docs:check` checks the links and anchors in all documents. After moving a document, add its old path to `docs/redirects.json` and run `pnpm docs:generate`.

The browser tests build the dashboard and start it with a made-up API:

```sh
pnpm exec playwright install chromium
pnpm test:e2e
```

`E2E_BROWSER_CHANNEL=chrome` uses the Chrome that is installed instead. Some tests compare pictures; those run only on Linux, because fonts look different elsewhere. `ops/Dockerfile.browser-tests` builds that environment. Look at a changed picture before you accept it with `--update-snapshots`. Do not run two builds of the dashboard in one checkout at the same time.

## Staging files and the backup tool

```sh
bash scripts/staging/check-config.sh --model-only
bash scripts/staging/check-config.sh
bash scripts/staging/check-alerts.sh
```

The first needs only the `docker compose` command and checks every combination of Compose files. The second also starts Caddy with made-up servers behind it and checks which addresses are closed. The third checks the alert rules with Prometheus and Alertmanager. The last two need Docker.

## Everything before a commit

```sh
bash scripts/checkpoint.sh
```

This runs the document, code, API, unit and backend checks, builds the packages, and looks for secrets with gitleaks. It does not run the browser tests or the acceptance run.

## On GitHub

`.github/workflows/ci.yml` runs for each pull request and each change of `main`:

| Job              | What it runs                                                                      |
| ---------------- | --------------------------------------------------------------------------------- |
| `check`          | Documents, lint, types, SDK, unit tests, build, browser tests, search for secrets |
| `rust`           | Format, Clippy and all backend tests                                              |
| `python`         | The Python checks that need no server                                             |
| `staging-config` | Compose, Caddy and alert checks                                                   |
| `acceptance`     | Builds both images and runs the [acceptance run](acceptance.md)                   |

## Good habits

- Write the requirement as one sentence, then the smallest test for it. For a bug, see the test fail before you fix the code.
- Do not make a test pass by changing what it expects, unless the requirement changed.
- Use `example.com`, `example.net` and `example.org` for addresses. Do not print keys or codes in a failing test.
- Tests with a login keep traces, pictures and videos off, because those can contain secrets.
