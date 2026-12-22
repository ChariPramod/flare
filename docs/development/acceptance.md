# Acceptance

The acceptance run builds the images, starts all of Flare, uses it like a customer, breaks it, and restores it. It needs Docker with Compose, Node 22, pnpm and OpenSSL:

```sh
bash scripts/acceptance.sh
```

It works in a temporary folder with its own secrets, project name and volumes, and removes them at the end. It does not read the `.env` of your checkout. Mail, DNS, the sign-in provider and the webhook receiver are test servers inside the run. On GitHub it is the job `acceptance`, with images that were built before; `ACCEPTANCE_PREBUILT=true` skips the build.

## What it checks

`scripts/acceptance/run.mjs` runs these in order:

| Scenario     | What must be true                                                                                                                                |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `account`    | An invited person turns on two-factor sign-in. A code works once, also when two people try it at the same moment                                 |
| `sso`        | Sign-in with OpenID Connect works for invited people. Six kinds of wrong tokens are refused                                                      |
| `domain`     | A domain is verified only after its records are in DNS                                                                                           |
| `sending`    | Three equal requests with one key make one email. It is signed, opens and clicks are counted, and webhooks arrive once although two calls failed |
| `submission` | An application sends over SMTP with its API key                                                                                                  |
| `campaign`   | Imported contacts receive a campaign, except those who left or are suppressed. One click unsubscribes                                            |
| `workflow`   | A trigger reaches the open inbox at once and the mailbox after a delay. Sending the trigger again changes nothing                                |
| `receiving`  | Mail with a file is received over SMTP once. Mail for other domains is refused                                                                   |
| `crash`      | The server is killed while it sends 400 emails and runs 60 workflows. Nothing is sent twice, and every missing email is marked as unknown        |
| `restore`    | A database dump opens in a second database with the same rows, and a server runs on it                                                           |
| `upgrade`    | A database of v0.1.0-rc.1 is upgraded in place and keeps every row, and its API key still works                                                  |

Then come the browser tests in `tests/live`: sign-in, a workflow, DNS and sending, received mail, publishing, large files, the inbox, canceling a run, two-factor sign-in and the operator page. The last step makes an encrypted backup of the running project with the [backup tool](../operations/recovery/backup-recovery.md), restores it into an isolated one and compares the number of rows.

One scenario can run alone: `node scripts/acceptance/run.mjs sending`. It needs the settings that `scripts/acceptance.sh` exports.

## What has been run

| Date       | Where                                                                  | Result                                           |
| ---------- | ---------------------------------------------------------------------- | ------------------------------------------------ |
| 2026-12-22 | On a Mac without Docker: a hand-started server, PostgreSQL and Mailpit | All 11 scenarios and the 10 browser tests passed |

The images, the Compose project and the backup step have not been run with the Rust server yet; the job on GitHub does that. Older results belong to the TypeScript version and are in the [archive](../archive/acceptance-through-2026-12.md).

## What it does not prove

- That mail reaches a real mailbox, or how other providers judge your address.
- DNS, certificates and firewall of a real host.
- A backup that is stored with another provider.
- The dashboard on a real Vercel project, and a real Postal.
- How many emails a server of a certain size can send.

The [pilot checks](../operations/staging/staging.md#real-pilot-and-recovery-gates) cover these.
