# Changelog

## Unreleased

- A guided tour. At the first sign-in Flare offers to walk through every page of the chosen view: what it is for, what to do there, and a closer look at its parts, with that part visible and the rest of the screen blurred. Exit, Escape and Back in the browser lead to the homepage. It works with the keyboard and on a phone, remembers where you stopped, and the **?** at the top of every page explains that page again.
- Objects name what they are connected to. The page of an email, contact, domain, key, webhook, template, campaign, automation, workflow, subscriber, topic, layout, integration, image, inbox, received email, suppression, segment, list and log has a card that links to everything tied to it. `GET /v1/connections/{kind}/{id}` answers the same. Lists take the matching filters, such as `?domain_id=`, `?template_id=`, `?api_key_id=` and `?log_id=`, and show them as named chips.
- Settings for developers, in nine parts with their own addresses. New: a default sender and reply address, for the API and SMTP; whether request logs keep bodies, and for how many days; an API console that sends real requests and asks before it sends mail or deletes; the settings as JSON with a comparison, also between environments; SMTP samples and a `.env` file; renaming the organization and Development (migration 0087).
- For developers: every page shows the request behind it as cURL, Node or Python. Environments can be compared object by object. A key shows the endpoints it called. Dead letters are grouped by cause and can be tried again by group. Workflow runs can be filtered across workflows, topics and integrations, with the health of each workflow (migrations 0086, 0088 and 0089). `GET /events/received` lists the events your code sent to automations.
- Campaigns can be compared side by side and saved as a template. The people behind a clicked link or a reason are one click away.
- **Breaking:** Flare's backend is now one Rust program, `flare-server`. The TypeScript API, worker and SMTP relay, Novu, MongoDB and Redis are removed. PostgreSQL is the only database and also the queue. Postal is optional and off by default. SMTP with an API key moved from port 2525 to 2587; port 2525 now receives mail from the internet. A missing template variable now fails the workflow step. Follow [the upgrade steps](docs/operations/deployment.md#upgrade-from-the-typescript-version).
- `FLARE_REGION` says where an installation is. New domains show that place, and a request for another region is refused with 422. Without it nothing changes for the API. The dashboard no longer offers regions that made no difference to where mail was sent from.
- The code samples in the dashboard run as they are pasted: plain `fetch`, cURL and Python against `/emails`, with the command to run them, instead of a package that is not published. A test runs them. They no longer share one idempotency key, which made the first send of a second teammate fail.
- A logged `/v1` request no longer shows a query that nobody sent.
- `GET /v1/environments` and the Environments page say how each environment delivers, and how many verified domains and active API keys it has. The page to connect a Novu Bridge is gone.
- Workflows, automations, people, the in-app inbox viewer and all other pages of the dashboard use the design system. The old components and their styles are removed.
- New pages: an image library, team inboxes with replies, labels, teammates and an assistant, the people your workflows reach, and workflow topics with their members. The staff console gains a lookup for API keys, the clients a mail route serves before you disable it, and platform health.
- Emails: check an email before you send it, share a read-only link, resend or cancel many at once, export the list, and read DMARC reports by domain.
- Campaigns: sort, filter and count on the server, see results next to each campaign, send a follow-up, and choose link tags. Results count only the people a campaign reached, and compare with your average after the first day.
- Templates: versions with notes, a comparison of two versions, where a template is used and how its mail did, and translations side by side.
- For developers: webhooks with a sample of every event, resume and replay; logs with failed requests grouped by mistake, a request as curl and a safe replay; keys with an expiry and allowed addresses; and code samples in the dashboard that run as they are.
- The email editor keeps the block you chose when the link box closes, and switching between template versions no longer asks to leave the editor.
- `GET /v1/contacts`, lists, segments, topics, custom fields, imports and preference pages are answered by Rust. New at the root: a contact's activity, export and erase, and a preview of who a segment matches. Someone who opted out stays opted out after their data is erased.
- Flare runs workflows itself, in Rust, without Novu: triggers, delays, digests, throttles, conditions, topics, preferences, email, SMS, push, chat and the in-app inbox. New for developers: the runs of a workflow with every step and reason, cancel and retry for one run, `simulate` to see a run without sending, adding up to 500 subscribers at once, and `/inbox/*` with a live stream.
- Sign-in, two-factor codes, single sign-on, invitations, password resets, teams, environments, API keys, audit logs and browser transfers are answered by Rust. API keys can be read-only, limited to a list of addresses and given an expiry. People can change their own name and password, and get new recovery codes without turning two-factor off. An open invitation can be revoked or sent again, and a new link ends the earlier ones. Guessing a two-factor code or a password in the account settings is limited per account.
- Emails, domains, suppressions, sending policy, received emails, forwarding rules and the callbacks of Postal and Amazon SES are answered by Rust. New for developers: cancel up to 1,000 emails or resend up to 100 in one request, with a dry run; export emails and suppressions as CSV or JSON lines, and import suppressions; a zone file to load into your DNS provider, and for a wrong DNS record the value expected and what to change; DMARC reports, received by email or uploaded, shown as the servers that send for your domain; a test of a forwarding rule against a real or pasted message; the email client and device of opens and clicks. The list of emails says why a held email waits.
- Stricter than before in `/v1`: tags take ASCII letters, digits, `_` and `-`; the tracking subdomain may not be the return path; a public suffix such as `co.uk` is refused as a domain; a domain takes up to 100 forwarding rules. An idempotency key first used before the move answers 409 once, instead of the stored answer. The event for a new suppression is `suppression.added`.
- The pages of the platform staff are answered by Rust: organizations, onboarding, health, mail routes, sending policies, evidence for a domain and the audit history. New for staff: organizations sorted by name, age, volume, bounce rate or complaint rate on the server; the API keys of an organization as a list; and the organizations that use a mail route, to read before it is disabled. Every request of staff is in the request log with the person who made it, and guessing a staff code is limited per account.
- Campaigns, templates, layouts and translations are answered by Rust. New for developers: render a template with its missing variables, compare two versions, results over time, by device and against your average, follow-ups, link tags, bulk actions with a dry run, contact growth, and imports that can be stopped. `POST /broadcasts/{id}/send` answers 409 `campaign_not_ready` when a check blocks it, unless `allow_blocked` is true. A held-back campaign has the status `waiting` at the root API.
- Webhooks, request logs, metrics, alerts, failed work and automations are answered by Rust, and so are `/health`, `/ready` and `/internal/metrics` on both ports. New for developers: every webhook event with a sample; your own encrypted headers on a webhook; resume a paused webhook and send what it missed; failures grouped by route and error; a logged request as curl, and a safe replay of one that failed; metrics compared with the period before; the busiest hours; results by destination; a test of an alert rule over the last seven days; and who caused each entry of the activity. Ended workflow runs, inbox items and segment history are deleted after `HISTORY_RETENTION_DAYS` (90 unless set).
- The Prometheus metrics on the API port moved from `/metrics` to `/internal/metrics`, because `GET /metrics` answers customers. An environment can have 25 webhooks. An email whose content was deleted cannot be restarted from the failed work.
- People, workflow topics and integrations have root routes. New for developers: search the people your workflows reach, see their unread messages, runs and topics, change one field, delete someone with their personal data; the members of a workflow topic, added or removed up to 500 at once, and renaming or deleting a topic at `/workflow-topics/{key}`; changing the credentials or the condition of an integration, and sending one test message through it to read what the provider answers. An inbox token no longer works after its subscriber is deleted, even when the same id is created again.
- The `flare` command line, the MCP server and the Rust SDK cover the whole API, and replace the Node tools. New for developers: `flare templates pull` and `push` to edit templates as files; `flare doctor`, which says what is wrong with a key, a domain or a webhook and what to do; bulk cancel, resend and export of emails with a dry run; suppression lists as files; the DNS changes a domain needs; following, stopping and retrying workflow runs; and shell completions. `flare mcp` is read-only unless started with `--allow-changes`. The command `workflow` is now `workflows`, and an API key alone chooses the environment.
- The backup no longer refuses after a setting in `.env` changed since the last migration ran. When a running service has older settings, it names the service and the settings.
- `flare-server setup` writes `.env` with new secrets and completes one that exists without replacing values. `flare-server seed` creates the first organization with two starter templates.
- Templates, layouts, translations and images have more at the root. New for developers: search and sort templates, leave a note on a published version and see who published it, bring a deleted template back, see which campaigns, automations and workflows use one and how its mail did, and send a test email that names the variables without a value; layouts and translations with history and restore, and the keys each language is missing; images for emails, uploaded to Flare, with a public address. A template that an active campaign, automation or workflow uses can't be deleted. A test email needs an `Idempotency-Key`.
- Previews and checks of campaigns and templates in the dashboard use the renderer that sends the email, so filters, conditions and loops work there too. Simulating a workflow says when an email would be refused.
- One request does more. New for developers: create a publishing key with its expiry and addresses in one call, and see ended keys in the list; the reason of a refused request in the request log; blocked contacts, totals and custom fields in the contact list; results next to each campaign in the list; link tags in `/v1/broadcasts`; and the campaign behind each entry of a contact. An unknown field on an API key is refused. `/v1/broadcasts/{id}/schedule` answers 409 when a check blocks the campaign, unless `allow_blocked` is true.
- `GET /workflow-topics` lists topics with search and the number of people. An integration names the credentials that are set and those that are optional, and a test to an address that cannot be right is refused before the provider is called. Failed requests are grouped by mistake, whatever id or address the message contains. Every event names who caused it, also for a deleted domain, a contact import and a person who opted out.
- `GET /broadcasts` takes several statuses, including `failed`, an audience, and `sort` by name, date, recipients, delivery, open or click rate; `include=total,statuses` counts them. Sorts that count results answer 503 `sort_unavailable` after two seconds instead of making everybody wait. A deleted draft takes the email written only for it with it (migration 0084). Automation runs show the current step, the next time and the error, and can be searched by address. Ended API keys can still be read; an expired key can no longer be changed, rotated or revoked.
- Team inboxes: conversations have a `snippet`, an `assignee` (`?assignee=<email>` or `none` finds them) and `has_attachment` for every email; search finds the beginning of a word; sent replies have `last_event` and the `email_id` in the log; `include=unread_total` counts all inboxes; files of a draft are added, read and removed one by one. An assistant hands in labels, an assignee or a folder with its answer. Flare answers 403 `agent_action_disabled` for what the team did not tick, and 409 `thread_changed` when a person was faster. `claim` returns the instructions, and `include_read` also hands over mail that was read and not answered (migration 0085).
- The whole dashboard is rebuilt on one design system, with a dark and a light theme designed together: a side panel with live numbers per section, tables that keep their search and page in the address, charts, forms, dialogs and drawers. Every component can be seen in every state at `/design-system`. See [the guide](docs/development/design-system.md).
- The Emails page searches every email by subject, sender, recipient or id, filters by status and date, and shows who each email went to. It used to hold the latest 100 without recipients. It reads from `flare-server`.
- Sign-in, password reset, invitation and two-factor forms can no longer put a password in the address when they are submitted before the page has loaded its scripts.
- The dashboard opens as a campaign tool. A sidebar switch chooses between a short **Campaigns** menu and the full **Developer** console; no address changed, and page search finds every page from both. A new Home page shows a getting-started checklist driven by real state, whether mail can go out, a banner in `capture` or `redirect` mode, and recent campaigns.
- Add a visual email editor for templates and campaigns: blocks, email-wide styles, contact details with fallbacks, desktop, phone and dark previews, and undo. It produces table-based HTML with inline styles and a plain-text version, stores its design as JSON in a new `design` field on template versions and broadcasts, and reopens it unchanged. HTML mode stays.
- Campaign results: the list shows recipients, delivered, opened and clicked; a report page adds rates, progress, reasons for unsent mail, activity over time, most clicked links, and a recipient table with filter, search and CSV export. A/B tests can be set up in the dashboard and report each version within the test group. "Delivered" now means handed over and not bounced, in one database function used everywhere a campaign is counted. Unsubscribe links no longer count as clicks.
- Contacts: filters by subscription, list and segment, bulk add to list, unsubscribe and delete, CSV export, a page per contact with what they received and why they get no mail, and lists, segments, topics and custom fields without JSON. An import that skips rows with problems still applies their opt-outs.
- Add a platform console at `/operator` for the hosting team: a searchable list of client organizations with usage and bounce and complaint rates, onboarding with an emailed owner invitation, suspend and resume with a reason the client can read, platform health, and the audit trail. Access rules are unchanged. Clients no longer receive `operator.*` entries from `GET /v1/audit-logs`.
- Add password reset by email, and email team invitations. Both are sent from `FLARE_ACCOUNT_EMAIL_FROM`, outside any client's mail pipeline. Team invitations are limited per organization.
- Saving a campaign draft that someone else changed is refused with 409 when the request carries the `updated_at` it read. A `PATCH` without `variants` keeps the A/B test.
- Update Next.js to 16.4.6, which fixes the published advisories in 16.4.1.
- Add a Rust email platform, `flare-server`. It answers Resend's HTTP API, so Resend's SDKs work after changing the base URL and key. See [the guide](docs/product/rust-email-platform.md).
- Sending: direct delivery to mail servers, SES, SMTP or Postal, SMTP submission, batches, scheduling, idempotency, a check before sending, a timeline with the answer of each server, and DKIM rotation without a gap.
- For development: one command starts everything with a test inbox. `capture` and `redirect` modes keep test mail away from real people, and `/test-inbox/wait` returns the links and codes of the next email for end-to-end tests. Add the `flare` command-line tool, a Rust SDK, and an API reference at `/reference`.
- Monitoring: metrics by domain, provider, tag, template and broadcast, live events, request logs, alert rules, deliverability advice and Prometheus metrics. The dashboard gains Monitoring, Test inbox and Alerts pages and a delivery mode setting.
- Receiving, shared inboxes, contacts, segments, topics, templates, broadcasts with A/B tests, and automations at the root API.
- Upgrades no longer block a busy database: each migration is its own transaction with a short lock wait, and indexes on large tables are built while writes continue. An upgrade that fails now keeps the files applied before the failure.
- While a TypeScript worker of an earlier version still runs, `flare-server` waits before it does email work, so an upgrade cannot send mail twice.
- Received mail from Postal counts toward the daily limit, which Postal is told to retry later. Mail that cannot be processed is tried again for about five days before `email.receiving_failed` is reported.
- A slow webhook endpoint can no longer hold up others: endpoints whose last answer took more than 3 seconds share 8 of the 32 delivery workers. Batch sends render and sign on blocking threads.

- Freeze the first controlled-staging release candidate with pinned deployment and rollback guidance. Upgrade affected mail/ORM/sanitizer/request-processing dependencies and backport bounded Zod 3 collection rejection with ESM/CommonJS regressions. Keep feature scope and existing HTTP/database contracts intact.

- Add a campaign pre-send checklist and controlled tests to up to three explicit recipients. Share sender admission with delivery, preserve marketing policy/quota/suppression, keep tests outside campaign results, and reject stale content or sandbox-mode changes. Retain 24-hour exact retry identity, safe sample personalization and inactive preference links; expose generated API/SDK contracts and redacted diagnostics.

- Add original campaign starters, caret-aware personalization, real-contact previews with dispatch-matched defaults and missing-field warnings, responsive/text preview modes, and safe duplication into a new unscheduled draft. Save the source-backed email-product roadmap. Update Next.js to the 16.4.1 security patch discovered during verification.

- Wait for dependency readiness before signed-forwarding acceptance probes, retaining strict single-use proof assertions and adding credential-safe failure classification. Scope the failed-login browser assertion to its actual error so Next.js's accessibility route announcer cannot make it ambiguous.

- Prevent abandoned Inbox renders from starting duplicate native sessions with a pinned React provider lifecycle patch. Initialize after commit, retain configuration boundaries, and clean up pending or retired clients without changing authentication or reconnect permissions.

- Add CSV, TSV, JSON and Excel contact imports with bounded parsing, field mapping, validation, atomic writes and named lists. Preserve opt-outs and deleted-contact restrictions. Add campaign composition, pinned templates, list/segment targeting, recipient eligibility previews, draft editing, send-now/scheduling controls and idempotent draft creation. Keep campaign/import content out of logs and retain the shared sending-policy pipeline. Exercise maximum-size import boundaries and accept valid 100,000-cell workbooks without weakening raw/expanded/cell limits. Verification is tracked in `PROGRESS.md`.

- Complete the editorial UI review with Linux x64 visual references for both themes, responsive and interaction regressions, themed canvas controls and clearer insertion labels. Preserve accepted editor saves when a later refresh fails after an intervening server read. Keep native Inbox read-persistence checks usable with longer notification feeds, and retain bounded, credential-free failure diagnostics in CI. Update the navigation and testing guides.

- Preserve raw workflow, layout, translation and template drafts in memory through failed saves and navigation, protect concurrent saves and environment switches, and preserve historical versions. Make table search/loading/error states explicit, use one server-backed Contacts search, distinguish delivery outcomes, and improve linked validation, authentication/preferences recovery and pending dialog feedback.

- Align shared page/section typography and panel spacing, restore saved themes before paint, simplify Overview, and keep navigation and editor actions reachable on narrow/short screens. Bound the native Inbox popup to the available viewport without restarting its session; preserve actual read-state persistence checks.

- Redesign the frontend with locally served Source Serif 4 and DM Sans, an ivory/indigo palette, editorial page hierarchy and restrained panels. Apply the system to navigation, Overview, authentication, public preferences, shared module tables/forms, charts and workflow/automation editors; make Monaco follow live theme changes. Preserve API-backed behavior and add browser coverage for every sidebar route, font loading, narrow forms, responsive editors, contrast and reduced motion.

- Refine the dashboard visual system, actionable Overview, grouped keyboard page search, responsive table search/pagination and expired-session recovery. Preserve honest delivery status, environment boundaries and remote pagination; add browser regressions for navigation, table history, overview recovery and confirmed session expiry. Verification is tracked in `PROGRESS.md`.

- Organize documentation into architecture, product, development, operations, planning and archive groups with task-based indexes and the website/backend tour. Preserve legacy document paths and section links through generated compatibility pages, archive prior progress without losing evidence, and add local link/anchor validation. Application source, generated contracts and runtime configuration are unchanged.

- Add an explicit Vercel/backend staging overlay with private-path guards, a live-session-bound Inbox WebSocket gateway, strict event/backpressure limits and bounded reconnects. Add exact split-web encrypted backup profiles and a populated nine-volume restore rehearsal. Support externally hosted dashboard DNS in the public verifier while pinning every checked TLS connection. Remove WebSocket credentials from ingress/runtime/request logs, preserve the dashboard Metrics route, and type Inbox socket options in OpenAPI/SDK. Verification and remaining deployment gates are recorded in `PROGRESS.md`.

- Added session-bound direct transfers for large email and inbound content, exact-byte/idempotent retries, safe binary downloads, and a signed private Inbox gateway for Vercel. Gateway requests retain live session/subscriber authorization and bounded native access; credentials/content stay out of logs. Fixed stack overflow in large base64 validation, bounded inbound preview rendering, and redacted transfer grants embedded in arbitrary log text. Accept the pinned Inbox SDK’s automatic timezone without modifying subscriber profiles, and support its default schedule time format; actual SDK browser acceptance covers these boundaries. Added real-service and browser regressions, SDK binary download types, and updated deployment guidance. Final acceptance and push status are tracked in `PROGRESS.md`; actual split-host deployment remains a separate gate.

- Add the signed-forwarding foundation for a Vercel dashboard: explicit HTTPS origins, disabled previews by default, validated platform client IPs, exact request signatures and atomic Redis replay protection. Preserve session/tenant/operator authorization and valid sessions across forwarding outages. Bound Vercel proxy payloads to 4 MiB and keep native Inbox explicitly unavailable there until its private gateway exists. Add real HTTP/Redis and actual Nest acceptance coverage; direct transfers and the complete split-host deployment remain pending.

- Give integration MinIO builds separate image names so they cannot replace the deployment/acceptance images during backup validation. Preserve strict backup image-drift checks and add precise, credential-safe encrypted-rehearsal failure phases.

- Redact reusable Inbox subscriber credentials from request logs and sanitize historical log bodies on reads. Keep Inbox-token and log API payloads metadata-only, including nested serialized copies, while preserving tenant filtering, correlation, timestamps and normal Inbox authentication. Add reproducing HTTP/controller regressions and full-stack checks for persisted and historical records; existing stored bytes and backups are not rewritten.

- Add a live API-backed Overview landing page, responsive keyboard-accessible navigation and mobile publication access. Separate received email from the in-app Inbox, fix independent Inbound/forwarding pagination and shrinking table pages, and preserve drafts and idempotency after send failures. Expose authenticated runtime email limits for bounded attachment prechecks; keep approval/limits unavailable after refresh failures and uncertain acceptance visible after partial recipient feedback. Save the Vercel implementation plan while retaining PostgreSQL and the existing deployment. Verification is recorded in `PROGRESS.md`; split-host Vercel support is a subsequent checkpoint.

- Pin disposable acceptance browsers and their generated dashboard/Inbox origins to IPv4 loopback, matching Compose port bindings. Reject conflicting browser targets and incomplete fixtures before launching, so a separate IPv6 localhost app cannot receive test credentials. Preserve explicit external targets for ordinary live-deployment tests.

- Compare the encrypted backup roundtrip's full 1 MiB result using native exact byte equality, avoiding a costly per-property assertion that exceeded the CI deadline. Preserve the fixture and cryptographic checks; no production behavior changes.

- Add maintenance-only encrypted cold deployment backups and fresh, isolated store recovery with exact image identities, runtime/configuration drift checks, authenticated manifests, strict archive validation and owner-held keys. Preserve source volumes and keep delivery stopped for review. Add a real disposable encrypted recovery rehearsal, bounded worker operational metrics, ten alert rules with firing/recovery fixtures, and recovery/alert runbooks. Keep off-host custody, real notifications and provider reconciliation as explicit staging gates; verification details are recorded in `PROGRESS.md`.

- Keep broadcast batch rollback and failure/backoff under the original policy/broadcast locks; remove the worker's delayed failure writer and use completion-time pacing. Add PostgreSQL contention/cancellation/disconnect regressions. Add an explicit read-only staging public DNS/PTR/HTTPS verifier with bounded requests, pinned addresses and certificate checks, plus the staged deployment/operations/pilot plan. Keep real provider, backup and pilot gates separate from local evidence. Local verification passed 479 unit/database tests, 25 evals, 63 integration tests, 23 browser contracts, nine live flows, Caddy boundary checks and full Compose/load/upgrade/restore.

- Persist publication failure/backoff under the original operation lock after savepoint rollback; retain remote-update reconciliation, preserve SQL deadline precision and fence disconnected callbacks. Start mail pacing and logical consumption accounting after lock waits. Recheck operator session/MFA expiry after authorization locks and before protected mutations commit, rolling back expired changes and audit entries. Add deterministic regressions and independent PostgreSQL contention/disconnect tests. Verified with 440 unit/database tests, 25 evals, 59 integration tests, 23 browser contracts, nine live browser flows and full local Compose/load/upgrade/restore; detailed evidence and external limits are in `PROGRESS.md`.

- Start automation wait windows after policy/contact lock contention using a single precise database wall-clock instant; keep the run deadline identical to the step deadline. Add PostgreSQL regressions for both wait types and both locks, including exclusion of events before actual entry. Save the staging purchase proposal, current price references and provider support message; no infrastructure is purchased.

- Record automation failure, pause and retry state under the original run lock after rolling back partial step effects. Remove the delayed failure callback that could corrupt a newer step or redrive; preserve backoff after slow work, repair wait recovery and clear stale errors after successful recovery. Pin a database-driver patch that rejects queries from closed transactions, including callbacks returning after connection reuse. Cover concurrent advancement, cancellation, redrive, queued-query rejection and connection loss. Implementation `b3d67f3` passed full local acceptance and all five CI jobs: 423 unit/database tests, 25 evals, 43 integration tests, 23 browser contracts and nine live flows, with load/upgrade/restore evidence recorded in `PROGRESS.md`.

- Harden MFA/session transaction boundaries and authentication route rate limits; reject ambiguous mailbox strings; release bounded S3 response streams; cap cancellation recovery retries; preserve database timestamp precision in webhook/automation eligibility and wait matching. Add focused regression, PostgreSQL concurrency and real HTTP checks. Local checks passed: 417 unit/database tests, 25 evals, 33 real-service tests, 23 browser contracts, nine live Chrome flows, full Compose/load/upgrade/restore, Python and installable packages. Implementation `acdab64` also passed all five CI jobs, including 33 integration tests, nine live flows, the three-minute mixed load and a 45-second isolated restore. Detailed evidence is in `PROGRESS.md`; external delivery gates remain open.

- Add durable upload journaling and bounded MinIO cleanup that skips active transactions, preserves committed references and retains tombstones for late PUTs. Refuse deletion for versioned/suspended/unknown buckets and changed namespaces; leave legacy untracked objects untouched. Add metadata-only native-job inspection/inventory and bounded GET-only SDK/CLI reconciliation without claiming queue membership or permitting replay. Implementation `2080fce` passed all five CI jobs and the full local Compose suite: 391 unit/database tests, 25 evals, 29 integration tests, 23 browser contracts and nine live flows. Local/CI restore drills passed in 29s/47s; detailed evidence and cleanup boundaries are recorded in `PROGRESS.md`.

- Added inbound parsing/forwarding SIGKILL scenarios around real MinIO writes, PostgreSQL rollback, Redis-loss recovery and independently observed Mailpit delivery. Pinned the child database connection to the validated disposable URL, preventing ambient PostgreSQL fallback. Documented unreferenced upload residue and the missing general orphan collector; logical recovery does not establish automatic object cleanup. Local standard checks, 372 unit/database tests, 25 evals and all 24 real-service integration tests passed. All five CI jobs passed on `982ec8e`, including 24 integration tests, 23 browser contracts, nine live flows, populated upgrades, mixed load and a 46-second isolated restore. Exact evidence and the reviewed next-work scope are saved in `PROGRESS.md`.

- Added configurable sustained mixed load with fresh email/inbound/Inbox work, a controlled worker pause, independent Mailpit receipts, latency/memory/backlog limits and idempotency checks. Added populated four-environment upgrade, real pre-upgrade snapshot restoration, migration rerun checks and restored tenant write/isolation probes. Disposable launcher cleanup failures now fail the run. Local verification passed: 372 unit/database tests, 25 evals, 23 integration tests, nine live flows and a ten-minute mixed workload (600 unique emails, 60 inbound messages, 30 Inbox deliveries). Populated snapshot recovery and expanded multi-store restore passed (Mac 27s). All five CI jobs passed independently on `953a0b5`, including a three-minute mixed workload (180 emails, 18 inbound, nine Inbox), the same upgrade scenarios and a 41-second multi-store restore. Exact measurements and external boundaries are recorded in `PROGRESS.md` and `docs/acceptance.md`.

- Docker Desktop 4.95.0 is operational on the Mac. Local acceptance on `a7ed844` passed all 23 integration tests, nine live browser flows, native restart/cancellation and dispatcher quarantine, private DNS/Postal callbacks, queue-loss characterization, load recovery and a 23-second isolated restore. Staging ingress passed; added fresh-shell Docker CLI discovery and the owner hosting/domain/DNS checklist. All five CI jobs passed independently on `a7ed844` (365 unit/database tests, 25 evals, 45 Python tests, 23 browser contracts, 23 integration tests and nine live flows). CI restore took 46 seconds. Real staging/provider gates remain open.

- Acknowledge identical durable inbound receipts after DNS drift or receiving disablement while keeping new admission serialized with domain updates. Reject named callback keys that do not match bundled Postal. Isolate local integration cleanup by project and refuse remote Docker/custom store targets before destructive tests. Explicitly select the pinned AMD64-only Postal image for Apple Silicon emulation. Added regression and PostgreSQL race coverage; candidate execution is tracked in `PROGRESS.md`.

- Sender-safety checkpoint `c307e1f` and forwarding checkpoint `a70140e` each passed all five CI jobs. Latest evidence: 351 unit/database tests, 25 evals, 45 Python tests (four external skips), 23 browser contracts, 22 real-service tests and nine live browser flows. Load recovered all 54 accepted sends without lost/duplicate submissions; isolated restore passed in 46 seconds. Local Mac containers and real staging/provider checks remain open.

- Inbound forwarding now preserves accepted work through approval/suspension, quota exhaustion and recoverable sender-readiness blocks. Retry deadlines persist without consuming the failure budget; recovery submits one outbound message using the original receipt and rule. Unknown senders and malformed content retain permanent-failure behavior.

- Preserved campaign recipients and automation retries during known-sender DNS/TLS blocks, with retryable SMTP responses for temporary TLS capability outages. Fixed operator suspension with unchanged disabled routes, legacy complaint replay after restoration, and SES readiness invalidation racing with attempt admission. Content-bearing API routes, including publication diffs and mixed-case URLs, now omit bodies and queries from logs. Added reproducing database/SMTP/browser regressions and an independent-PostgreSQL readiness race test; candidate execution is tracked in `PROGRESS.md`.

- P0 implementation checkpoint `54743f0` passed all five CI jobs: 318 unit/database tests, 21 real-service tests, 22 browser contracts, nine live browser flows, 25 evals and 45 Python tests (four external skips). Shared quotas, scheduled pacing, operator MFA and actual email SIGKILL/lease recovery passed. Full-stack load recovered 54 sends without duplicates; isolated restore passed in 41 seconds. Local Mac Docker and external provider evidence remain pending.

- Added real-service acceptance for cross-domain/environment quota contention, simultaneous scheduled dispatch pacing, and outbound-email SIGKILL after SMTP acceptance with actual lease expiry. The crash scenario verifies retained usage, ambiguity quarantine and no replay across worker restarts; execution evidence is recorded in the acceptance ledger.

- Fixed DNS and SES poll completion against native PostgreSQL timestamp precision. Explicit text binding preserves microseconds in guarded claim updates; regressions force sub-millisecond values that the embedded test clock does not normally produce.

- Hardened the P0 follow-up: retain accepted messages during final TLS capability-probe outages, bound SES capability requests, and retain provider receipt history without replaying complaint/bounce restrictions after audited operator restoration. Added database regressions for fresh callback IDs and classification upgrades.

- Added P0 operator approval, recent MFA and audited policy changes; shared recipient quotas/pacing, durable holds and campaign admission pauses; authenticated feedback suspension with reviewed-evidence replay protection; immutable named routes and safe failover boundaries; separate ownership/Production readiness with DMARC, hourly checks and evidence expiry; operator/tenant UI, SDK/CLI status and additive migration coverage. External delivery evidence remains unverified.
- Added API/SMTP shared-quota and Redis-loss real-service scenarios, private real-browser operator MFA acceptance, upgrade preservation assertions and stricter offline staging configuration checks. Execution evidence is tracked per candidate in `PROGRESS.md`.

- Sender-reputation P0 checkpoint 1: recipient-correct SES feedback, protected provider suppressions, explicit unknown bounce classification, conservative failure/failover rules, persisted retry deadlines with bounded Retry-After, typed retry/attempt metadata and content-free email request logs. Operator approval, quotas and transport readiness are implemented in the subsequent integrated checkpoint.

- All five CI jobs passed independently on `82729e7`, `d65420c`, `ef54d28` and latest implementation `e178006` (run `38629040758`). Latest evidence: 169 unit/database tests, 25 evals, 45 Python tests, 14 browser contracts, 12 integration tests and eight live flows. Native worker SIGKILL, complete native queue-loss characterization and Flare's interrupted-acceptance quarantine all passed. Load recovered 54 sends without duplicates; restore passed in 42 seconds. Mac Docker and external deployment/provider verification remain open.

- Added a real Flare dispatcher SIGKILL scenario after native acceptance but before local persistence. A disposable internal proxy creates the uncertainty window; actual lease expiry must quarantine the attempt without replay or duplicate delivery.

- Added disposable native worker SIGKILL and complete native queue-loss acceptance. The latter observes pending delay/digest work beyond its deadlines, rejects unsafe redrive and verifies explicit cancellation; it does not claim automatic delivery recovery after destroyed queues.

- Added real-browser MFA/account-recovery and viewer restrictions acceptance. Revoked sessions now return users to login and clear cached protected data without treating normal role denials as logout; test diagnostics suppress private authentication values.

- Added bounded native job progress and timestamps to Activity, with explicit partial/missing observations and parent-trigger cancellation for observed pending delay/digest work. Preserved local dispatch status, read-only access and compatibility; expanded typed API and regression/browser acceptance coverage.

- All five CI jobs passed on `1a743b5` in run `38619875142`: 158 unit/database tests, 25 evals, 45 Python tests, 12 integration tests, 13 browser contracts and six live flows. Local TLS OIDC, native Postal, restart/cancellation, API-outage visibility and shutdown checks passed. Load recovered 54 sends without duplicates; isolated restore passed in 41 seconds. Local Mac Docker and external deployment/provider checks remain pending.

- Preserved tenant-isolated workflow activity during Novu outages, with explicit engine observation availability and unchanged dispatch state. Fixed queued fan-out cancellation to address its parent trigger and display cancellation compensation. Added nine database regression tests, a browser flow, typed API responses and a real native API-outage acceptance phase.

- Added a disposable native-engine restart scenario: preserve Novu Redis AOF, cancel delayed work through Flare while the native worker is stopped, then verify one surviving Inbox delivery and no canceled or duplicate delivery across two worker restarts. Runtime verification is tracked separately in the acceptance ledger.

- Added hosting-independent OIDC and native Postal callback acceptance scenarios, drained worker polling before shutdown, and tested HTTP-log flush/aborted request behavior. OIDC explicitly verifies issuer JWKS signatures, retries discovery after transient failure and sanitizes invalid-grant errors. MFA UI clears obsolete setup/recovery data and sensitive form values after account-security changes; a browser regression covers enrollment, recovery login and re-enrollment.
- CI `38613630116` is fully green on `82ec8c9`: 144 unit/database tests, 25 evals, 45 Python tests, 12 integration tests, 11 browser contracts, six live flows and isolated Caddy routing/header checks. Hosting, budget, region and domain decisions are deferred by the user; no real deployment is claimed.
- Fixed Python smoke-test loopback policy across Python 3.9/3.12, added persistent-store restart policies and bootstrap API-key validation for staging, and added an isolated runtime test for Caddy private routes and client-IP spoof rejection.
- Prepared the Postal + Inbox/password-MFA staging pilot with pinned Caddy HTTPS ingress, private administration, explicit optional inbound SMTP exposure, internal relay CA trust, and redacted offline configuration checks. Deployment and external-provider verification remain pending infrastructure.
- Preserved per-client authentication limits through the staging dashboard proxy by forwarding only a validated ingress-owned client address through exact trusted container addresses.
- Added optional pytest API smoke checks with explicit staging opt-in, Python linting, and 25 deterministic product evals for content, schedules and email input. Added CI gates and a guide to writing tests, lint rules and eval criteria.
- Expanded pinned-stack acceptance with native Inbox delivery/read-state and subscriber isolation, native action timing/failure checks, real HTTP MFA replay protection, and an isolated multi-store restore drill. Runtime results are tracked in `PROGRESS.md`.
- Corrected workflow failure guidance to account for the HTTP action's explicit `continueOnFailure` setting and legacy channel halt controls.
- Pinned native throttle acceptance now checks its 30-second retention buffer and eventual renewal; independent acceptance groups report combined failures. Restore diagnostics expose only allowlisted phases/error categories, with a regression against secret-bearing markers.
- CI `38538818077` passed the expanded checkpoint on `7d91b54`: 137 tests, 11 browser contracts, 12 real-service tests, six live browser flows, native Inbox/actions, local MFA, queue-loss recovery and a 44-second isolated restore. Local Docker and real deployment/provider gates remain pending; `PROGRESS.md` records the staging-to-pilot roadmap.
- Initial Flare workspace, service scaffold, CI and self-hosting configuration.
- Password/OIDC sessions, TOTP with recovery codes, RBAC, invitations, tenant policies, encrypted credentials, API keys and identity seed.
- Novu workflow control plane, durable trigger queue, subscriber/preferences APIs, Flare-managed topic fan-out, integration metadata and workflow publication.
- Shared email pipeline, durable submission and delivery claims, batch/idempotency/scheduling APIs, sender DNS verification, encrypted DKIM, secure attachments, transport retries/failover, authenticated STARTTLS relay, tracking, Postal/SNS events, org-wide suppression and transactional event outbox.
- Fixed JSON/date serialization for all raw PostgreSQL service queries; added migration startup, demo mail seed, SMTP/database regression tests and a disposable container integration harness.

## Dashboard checkpoint — 2026-10-12

- Added the authenticated responsive dashboard, workflow canvas, subscriber preferences and self-hosted Inbox, activity, domains and email composer/timelines/source, integrations, publishing, and account/team/key settings.
- Added password/SSO/invitation flows using HttpOnly cookies and server-validated tenant switching. Monaco assets stay local.
- Added browser contract tests and a separate live acceptance suite; container acceptance remains pending.

## Operations checkpoint — 2026-10-12

- Added durable webhook fanout/delivery, retry exhaustion alerts, replay, secret rotation, targeted test events, DNS-pinned HTTP dispatch and official Svix signature compatibility.
- Added tenant request logs with bounded credential redaction, search/status filters, CSV export and retention, plus recipient delivery and human engagement metrics.
- Added dashboard endpoint/attempt/log/metric screens, authenticated engine-event ingestion and workflow lifecycle outbox events.
- Expanded database, HTTP and browser coverage; real Redis/PostgreSQL recovery coverage awaits Docker.

## Audience checkpoint — 2026-10-12

- Added contacts, typed properties with fallbacks, atomic CSV import/deduplication, segments, topics and signed public preference pages.
- Added immutable HTML template versions, safe variable rendering/previews, direct-email template references and saved workflow email expansion.
- Added durable throttled broadcasts with frozen audiences, pinned content, sender scope checks, preference/suppression rechecks, cancellation, statistics and signed one-click unsubscribe headers.
- Added audience/template/broadcast screens and database/browser regressions; real queue-loss recovery tests remain pending Docker.

## Automations checkpoint — 2026-10-12

- Added durable event-triggered contact sequences with immutable run snapshots, pinned email templates, wait/event/condition steps, retry history and cancellation.
- Added a sequence canvas, per-step settings, real test-event submission and run/email timelines.
- Added database and browser regressions plus a container recovery test; inbound, layouts, translations and publication remain in progress.

## Inbound checkpoint — 2026-10-12

- Added native signed Postal receipt, raw MIME storage, bounded asynchronous parsing, attachment retrieval, tenant/domain isolation and metadata-only received events.
- Added durable forwarding through the existing mail pipeline, Reply-To preservation, suppression and loop prevention, plus sandboxed message previews and downloads.
- Added database/signature/browser regressions and real concurrent receipt/queue-loss recovery coverage; Docker and live Postal verification remain pending.

## Content checkpoint — 2026-10-12

- Added immutable layout wrappers and workflow locale dictionaries with source preservation, pinned dependencies, per-key default fallback and durable translated trigger payloads.
- Added content editing/import/export, workflow layout/version selection and locale previews.
- Hardened inbound/layout previews by rebuilding resource-free HTML before sandboxing; fixed dynamic iframe rendering and dictionary draft refresh behavior.

## Publication checkpoint — 2026-10-12

- Added resumable workflow/layout/translation promotion, automatic pinned dependencies, stale-diff detection and immutable-version conflict handling.
- Added durable operation history and retry/replacement controls; Production triggers pause while an existing workflow is being reconciled with Novu.
- Added publication recovery and browser coverage; actual pinned Novu interoperability remains a live acceptance requirement.

## Reliability checkpoint — 2026-10-12

- Added configurable atomic API-key/auth token buckets, standard response headers and fail-closed Redis handling.
- Replaced queue-callback workflow retries with durable atomic claims, attempt history, recovery and cancellation compensation; uncertain engine acceptance is quarantined.
- Added tenant-scoped dead letters and audited redrive, preserving operation identity and refusing ambiguous sends.
- Added sanitized request/job tracing, Prometheus metrics, Grafana panels, storage readiness, shutdown deadlines and bounded cleanup. Fixed SSO MFA exchange-token consumption on invalid codes.
- Added recovery/rate-limit/browser tests and the first PostgreSQL/Redis/MinIO/Mailpit CI job. Local Docker and real provider checks remain pending.

## Developer tooling checkpoint — 2026-10-12

- Added a generated OpenAPI contract with drift checks, typed TypeScript SDK, environment-explicit CLI and stdio MCP with validated read-only/mutating tools.
- Added local package installation/consumer checks, webhook verification, typed errors, pagination and credential redaction. No registry packages were published.
- Added immutable publication delegation for owner/admin-created keys, with a dashboard control; ordinary API keys remain unable to publish.
- Replaced unavailable official MinIO binary images with builds from pinned official source commits, including the server security release. Actual container verification remains pending.

### Acceptance harness and deployment operations

- Added a separate pinned Compose CI job, disposable secrets/volumes, upgrade-from-62aaa57 and repeatable seed checks, local authoritative DNS verification, real Novu/SMTP/API scenarios, live browser flows and rate/burst/queue-loss load verification.
- Fixed integration startup waiting on the completed MinIO initializer, relay private-key UID/GID access, and seed reconciliation of editable workflow source and the Novu demo subscriber.
- Added deployment, consistent backup/restore, upgrade, recovery and evidence-ledger documentation. Container acceptance and external provider checks remain pending until their runs pass.

### Automation publication

- Added selected automation promotion to the existing durable publication operation, with stable template identifiers, immutable version snapshots, Production sender validation, atomic activation and preservation of existing runs.
- Added migration, typed contract updates, snapshot/remapping/rollback tests and browser selection coverage. Automation execution remains in Flare; notification workflow publication still verifies Novu.

### CI acceptance capacity

- Real-service integration now passes all 11 PostgreSQL/Redis/MinIO/Mailpit tests in GitHub Actions.
- Full-stack CI exhausted runner disk; free unused hosted-runner toolchains and remove only ephemeral CI build cache after images are created. Local Docker caches remain untouched.

### Container startup and acceptance diagnostics

- Confirmed Flare API/web/worker and the pinned Novu API reach healthy status in CI after the disk repair; both standard and 11 real-service integration checks pass.
- Provision Postal's private config volume for its actual UID 999 and launch Flare services directly with Node, avoiding runtime package-manager cache permissions under the relay's mounted-key owner.
- Stage only Git-visible source, exclude generated browser/cache artifacts from Docker contexts, add bounded redacted failure diagnostics, and cover promoted automation execution and SDK consumer types in acceptance.

## Novu integration compatibility — 2026-10-12

- Reuse the current environment’s preinstalled Novu Inbox instead of creating an invalid second provider; enforce unique engine mappings.
- Use the native primary-selection endpoint for email/SMS and persist actual provider state.
- CI now confirms healthy full-stack startup, baseline migration upgrade, login/bootstrap and local DNS verification. Further end-to-end scenarios remain pending.

- Compile Flare email bodies as explicit HTML and avoid applying an engine layout over an already pinned Flare wrapper. Preserve source definitions and explicit native block content.

- Fix workflow and subscriber preference contracts against the pinned Novu API; compare publication preferences using Novu’s native response field names.

- Omit empty native trigger context without mutating accepted request snapshots or logical transaction identity; improve metadata-only acceptance failure diagnostics.

- Allow only Flare’s internal relay in Novu’s outbound policy and explicitly require STARTTLS in generated SMTP credentials.

- Map Flare’s public SMTP provider name to Novu’s native `nodemailer` handler.

- Run browser contract tests against the production build and assert SMTP authentication failures using protocol error codes. Live CI now verifies translated relay delivery and content/automation publication.

## Acceptance recovery — 2026-10-13

- Ignore selection of the already active organization/environment so a delayed session refresh cannot interrupt workflow creation. Added a delayed-response browser regression and explicit live workflow HTTP assertions.
- Wait for worker readiness before checking recovery after Redis loss.
- Verified signed inbound receipt, SMTP authentication/Bcc handling, suppression and four live dashboard flows against the full stack in CI. The final workflow browser and load stages remain under verification.
- Made the GitHub repository public at the owner's request and updated access instructions.
- Added real-service coverage for four SMTP 421 rejections followed by one Mailpit submission, with ordered persisted attempts and provider acceptance kept separate from delivery.
- All five live browser flows pass against the pinned stack. Use Compose's compatible `up --wait` restart path for the final queue-loss stage; the earlier `start --wait` flag was unsupported on the CI runner.

## CI acceptance verified — 2026-10-13

- CI `38442762577` passed all three jobs on `63c655d`: 136 unit/database tests, 11 browser contract flows, 12 real-service integration tests, package installation, build/types/lint/secrets and the full pinned Compose acceptance run.
- All five live browser flows passed. All 54 accepted load messages recovered after Redis loss with one provider attempt each; 29 burst requests were correctly throttled and peak sampled API RSS was 184,688,640 bytes.
- Updated the completion ledger and deployment handoff. Mac Docker, external providers/public DNS/OIDC, remaining native channel/action behavior and a restore drill are still separate acceptance gates.
