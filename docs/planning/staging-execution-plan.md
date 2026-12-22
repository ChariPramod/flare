# The first staging pilot

The goal is a small pilot on a real host: email, the in-app inbox and sign-in with two-factor, for a few people and mailboxes we control. No marketing, no customer lists, no SMS.

The server, the backup tool, the staging files, the checks and the alert rules exist and pass their local tests. What is missing is a host, a domain and accounts, and everything that can only be seen there.

## Steps

| Step                 | Who                   | Finished when                                                                                                                |
| -------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 1. Accounts and host | Owner                 | The [owner checklist](../operations/staging/staging-owner-checklist.md) is done and the provider has confirmed port 25       |
| 2. Installation      | Engineering           | The [runbook](../operations/staging/staging.md) is done, the preflight passes, and all services are healthy after a reboot   |
| 3. Public check      | Engineering           | `verify-public.mjs` passes from another machine                                                                              |
| 4. Real mail         | Engineering and owner | Mail arrives at two providers with SPF, DKIM and DMARC passing; a bounce and a received email are recorded                   |
| 5. Real use          | Engineering and owner | Sign-in with two-factor, a viewer who can change nothing, a published workflow and the in-app inbox work over HTTPS          |
| 6. Emergency         | Engineering and owner | A test alert arrives. A backup from the other provider is restored with a key that was not on the host. The time is measured |
| 7. Pilot             | Owner approves        | All steps above are done, somebody is responsible, and the limits are low                                                    |

The [pilot checks](../operations/staging/staging.md#real-pilot-and-recovery-gates) describe steps 4 to 6 in detail.

## Rules

- Never invent evidence or use the test mode to get past a check. For the first message, use a mailbox you control.
- Keep the limits of 100 recipients in 24 hours and 10 a minute until an operator writes down a reason to change them.
- Stop and look before you raise the volume when mail is lost or doubled, an outcome is unknown, a backup fails, or nobody answers an alert.
- Write down the date, the commit and the result of each check in [progress](../../PROGRESS.md). Keep addresses, headers, keys and the settings of the host out of Git.
