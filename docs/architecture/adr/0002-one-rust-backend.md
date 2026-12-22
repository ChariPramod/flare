# 0002 — One backend, in Rust

Status: accepted. Date: 2026-12-22. Replaces [0001 — Keep Novu unmodified](0001-wrap-novu.md).

## Context

Flare had grown into many parts: an API, a worker, an SMTP relay and command-line tools in TypeScript, Redis for queues and limits, and Novu with its own MongoDB and Redis for notification workflows. A run of a workflow crossed all of them. That had a price:

- A person who wanted to run Flare had to start more than ten containers and give them about 12 GB of memory.
- The same fact lived in two places. When a request to Novu got no answer, Flare could not know whether the run had started, and a lost Novu queue could not be rebuilt.
- What a step did, and why it was skipped or failed, was inside Novu. Flare could show little of it.
- By December 2026 a server in Rust, `flare-server`, already did all email work. Two engines had to agree on who worked, and every change had to be made or checked twice.

## Decision

- `flare-server` is the whole backend: the API, the background jobs, the SMTP servers for sending and receiving, the migrations, the setup and the operator commands. It is one binary and one image.
- PostgreSQL is the only database, and it is also the queue. A job is a row with a due time and a lease, so nothing has to be rebuilt after a crash. Redis is not used.
- Flare runs notification workflows itself. Novu, its MongoDB and its Redis are gone.
- Files go to an S3 bucket or a directory. Mail leaves directly, or through SMTP, SES or Postal. Postal is optional and off by default.
- The dashboard stays a Next.js application and talks only to the API.
- The public API does not change: the root is compatible with Resend, and `/v1` keeps the calls of the TypeScript API. `flare` and the SDKs use the same API as everybody else.

## Cost

- We keep the workflow engine working ourselves: delays, digests, throttles, preferences, the in-app inbox and each SMS, push and chat provider. Novu offers many more providers than Flare does, and new ones will not arrive for free.
- What only Novu knew is not carried over. The [upgrade steps](../../operations/deployment.md#upgrade-from-the-typescript-version) say exactly what that is.
- The request limits of API keys are counted in the memory of a server process, so two servers allow twice the rate.
- The code that runs on the server is in Rust and the dashboard is in TypeScript. A change to both needs both languages.

## How to upgrade

Stop the old services, back up with the old version, start the new version on the same database, and check. The steps, and the way back, are in [deployment](../../operations/deployment.md#upgrade-from-the-typescript-version).
