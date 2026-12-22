# Website and backend guide

This guide shows every page of the dashboard, common tasks, and where the code behind them is.

- To use the website: [opening Flare](#opening-flare), the [page map](#sidebar-map) and [common tasks](#guided-journeys).
- To change it: [what runs behind it](#what-runs-on-the-backend) and [where the code is](#where-to-change-things).

## Opening Flare

The [README](../../README.md#run-it) says how to start Flare on your machine. Then open `http://localhost:3000`. Sign in with `SEED_OWNER_EMAIL` and `SEED_OWNER_PASSWORD` from `.env`, or with the account you were invited to. If you turned on two-factor sign-in, you also need a code. There is no public registration.

At the side you choose the **organization** and the **environment**. Development is for building and testing; Production is what your customers see. Everything on a page belongs to the chosen environment, except the team and the suppressions.

The switch between **Campaigns** and **Developer** changes the menu, not what you may do. `Ctrl K` or `⌘K` finds any page.

At the first sign-in Flare offers a tour: it opens each page, says what it is for and what to do there, and blurs all but the part it talks about. Go forward and back inside the tour, or press Exit to return to the homepage. The **?** at the top of every page explains that page, continues the tour or starts it again.

| Role   | May                                                       |
| ------ | --------------------------------------------------------- |
| Owner  | Everything, including who else is an owner                |
| Admin  | Everything an editor can do, manage the team, and publish |
| Editor | Create campaigns, manage contacts, send email             |
| Viewer | See everything, change nothing                            |

<a id="sidebar-map"></a>

## Page map

The address is the part after the host. **View** says in which menu the page is.

| Page           | Address         | View      | What you do there                                                                                           |
| -------------- | --------------- | --------- | ----------------------------------------------------------------------------------------------------------- |
| Home           | `/home`         | Campaigns | First steps, recent campaigns, whether sending works                                                        |
| Overview       | `/overview`     | Developer | Sending approval, limits, domains and what needs attention                                                  |
| Campaigns      | `/broadcasts`   | Both      | Write, test, schedule and send campaigns; see their reports                                                 |
| Contacts       | `/audience`     | Both      | Contacts, imports, lists, segments, topics and custom fields                                                |
| Templates      | `/templates`    | Both      | Reusable emails with versions                                                                               |
| Images         | `/images`       | Both      | Pictures for your emails                                                                                    |
| Automations    | `/automations`  | Both      | Sequences of emails and waits, and their runs                                                               |
| Results        | `/metrics`      | Both      | Figures for a period. Called **Metrics** in the Developer view                                              |
| Sent emails    | `/emails`       | Both      | Send an email; see each attempt, its content and its events. Called **Emails** in the Developer view        |
| Domains        | `/domains`      | Both      | DNS records, what is wrong with them, tracking, receiving                                                   |
| Inboxes        | `/inboxes`      | Both      | Shared inboxes: conversations, labels, drafts                                                               |
| Suppressions   | `/suppressions` | Both      | Addresses that get no mail, and why                                                                         |
| Test inbox     | `/test-inbox`   | Both      | Emails that were kept instead of sent                                                                       |
| Workflows      | `/workflows`    | Developer | Notifications with several steps and channels                                                               |
| Subscribers    | `/subscribers`  | Developer | The people your product notifies, their preferences and their in-app inbox                                  |
| Topics         | `/topics`       | Developer | Groups of subscribers                                                                                       |
| Activity feed  | `/activity`     | Developer | Every workflow run with its steps                                                                           |
| Integrations   | `/integrations` | Developer | Providers for email, SMS, push and chat in workflows                                                        |
| Layouts        | `/layouts`      | Developer | The frame around workflow emails                                                                            |
| Translations   | `/translations` | Developer | Texts of workflows in several languages                                                                     |
| Received email | `/inbound`      | Developer | Mail to your domains, its files, and forwarding rules                                                       |
| Monitoring     | `/monitoring`   | Developer | Figures over time, bounce reasons, live events                                                              |
| Alerts         | `/alerts`       | Developer | Rules that warn you, and open warnings                                                                      |
| Logs           | `/logs`         | Developer | API requests without secrets                                                                                |
| Dead letters   | `/dead-letters` | Developer | Work that failed for good; try it again                                                                     |
| Webhooks       | `/webhooks`     | Developer | Addresses that Flare calls, every call, and sending again                                                   |
| API keys       | `/api-keys`     | Developer | Keys with their rights and limits                                                                           |
| Environments   | `/environments` | Developer | The ID of each environment, how it delivers, its verified domains and its active API keys                   |
| Team           | `/team`         | Both      | Invite people and choose their roles                                                                        |
| Settings       | `/settings`     | Both      | Your account, how the environment sends and what it keeps, the API console, settings as JSON, the audit log |

Outside the menu: `/operator` is for the [people who run the server](sender-reputation.md#platform-console). `/preferences/<token>` is the page where a contact chooses what to receive. `/invite` and `/reset` are the links in account emails.

<a id="guided-journeys"></a>

## Common tasks

### Notify people from your product

1. Choose **Development**. For email, SMS, push or chat, add a provider under **Integrations**. The in-app inbox needs none.
2. Under **Workflows**, create a workflow and add steps: in-app, email, SMS, push, chat, wait, digest, throttle or HTTP request.
3. Save, then **Test workflow** with a subscriber and a payload.
4. Open the run in the **Activity feed**, and the in-app inbox on the page of the subscriber.
5. [Publish](publication.md) the workflow, and call it with `POST /v1/events/trigger` and a Production key.

The in-app inbox shows messages inside your product. **Received email** is mail that arrived at your domain. **Inboxes** are for a team that answers such mail.

### Send an email

1. Add a domain, publish its DNS records and wait until it is verified.
2. Send from the **Emails** page or with the [API](rust-email-platform.md). In the delivery mode `capture` the email appears in the **Test inbox**.
3. For real mail, an operator has to [approve the organization](sender-reputation.md).
4. Open the email to see each attempt and the answer of the other server.

### Send a campaign

Import contacts, create a campaign, look at the checks, send yourself a test, then send or schedule. The [campaign console](campaign-console.md) and [audience](audience.md) describe it.

### Follow what belongs together

The page of a domain, email, contact, campaign, template, key, webhook, workflow and of most other objects has a card **Connected to**. It names what belongs to the object, counts the rest, and each entry opens the page or the filtered list. **Not yet** names what is missing. Filters are part of the address, so you can share them. The same answer is at [`GET /v1/connections/{kind}/{id}`](../api/README.md).

### Set up an environment for your code

| Part of Settings | What you do there                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------- |
| Sending          | Choose live, redirect or capture; set the sender used when a request names none; see your limits              |
| Data and privacy | Say if content and request bodies are kept, and for how many days                                             |
| API and SMTP     | Copy addresses, ports and limits, download a `.env` file, and take a first request in seven languages         |
| API console      | Send any request of the API as yourself, see the answer, and open its log. It asks before it sends or deletes |
| As code          | Edit the settings as JSON, see the differences, apply them, or copy them from another environment             |

**API request** on a page shows the request behind what you see, as cURL, Node or Python.

### Find out what went wrong

| You see                 | It means                                                                                 |
| ----------------------- | ---------------------------------------------------------------------------------------- |
| Sent                    | A mail server or a provider accepted the email. It has not reported the delivery         |
| Delivered               | The receiving server confirmed it. It can still be in the spam folder                    |
| Held                    | The email waits: approval, limits, DNS records or evidence. The reason is on its page    |
| Failed, outcome unknown | The connection ended before the answer. Look at the provider before you send another one |
| Campaign sent           | All emails were handed over. The report shows what became of them                        |

For an API call, look in **Logs** with the `x-request-id` of the answer. For a webhook, look at its calls. For something that was given up, look in **Dead letters**, correct the cause and try again.

## What runs on the backend

`flare-server` does everything: the API, the jobs, and SMTP for sending and receiving. It keeps its records and its queues in PostgreSQL and its files in an object store. [Architecture](../architecture/README.md) has the picture and the list of crates.

- **A click in the dashboard** goes to the dashboard's own server, which passes it to the API with the session. The API checks the session, the role, the organization and the environment. PostgreSQL also separates organizations with row-level security.
- **An email** is stored, signed and answered with an id. A job sends it; see [how an email is sent](email-pipeline.md).
- **A workflow** starts with a trigger. Each person gets a run, and a job does one step after another. Waits are times in the database.
- **Received mail** arrives over SMTP or from Postal. The original is stored before it is confirmed; see [received email](inbound.md).
- **The in-app inbox** reads `/inbox/*` with a token for one subscriber, and hears about new messages over an open connection.

If a server stops, another one continues where it was; see [reliability](../operations/reliability.md).

## Where to change things

| Change                                           | Start here                                                                                                             |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| The menu                                         | [navigation.ts](../../apps/web/components/navigation.ts)                                                               |
| A page of the dashboard                          | [apps/web/components](../../apps/web/components); most files are named after the page                                  |
| Buttons, tables, dialogs                         | [components/ds](../../apps/web/components/ds) and the [design system](../development/design-system.md)                 |
| How the dashboard reaches the API                | [dashboard-backend.ts](../../apps/web/lib/dashboard-backend.ts)                                                        |
| Sign-in, team, keys                              | [flare-identity](../../crates/flare-identity/src)                                                                      |
| Accepting mail, domains, test inbox              | [flare-sending](../../crates/flare-sending/src)                                                                        |
| Attempts, limits, routes, provider reports       | [flare-delivery](../../crates/flare-delivery/src)                                                                      |
| Received mail and shared inboxes                 | [flare-inbox](../../crates/flare-inbox/src)                                                                            |
| Contacts, templates, campaigns                   | [flare-audience](../../crates/flare-audience/src)                                                                      |
| Automations                                      | [flare-automation](../../crates/flare-automation/src)                                                                  |
| Workflows, subscribers, in-app inbox, publishing | [flare-notify](../../crates/flare-notify/src)                                                                          |
| Webhooks, logs, metrics, alerts, dead letters    | [flare-observe](../../crates/flare-observe/src)                                                                        |
| The operator pages                               | [flare-operator](../../crates/flare-operator/src) and [operator-page.tsx](../../apps/web/components/operator-page.tsx) |
| Settings and permissions                         | [flare-core](../../crates/flare-core/src)                                                                              |
| The database                                     | [migrations](../../migrations); add a file, never change an old one                                                    |
| Containers and staging                           | [docker-compose.yml](../../docker-compose.yml) and [ops](../../ops)                                                    |

<a id="where-to-write-tests-pytest-lint-and-evals"></a>

Where the tests belong is in the [test guide](../development/testing.md).

<a id="what-is-built-and-what-is-verified"></a>
<a id="what-remains-before-the-first-pilot"></a>

## What is not proven yet

The automatic run uses test servers for mail, DNS and sign-in. No public host, no real mailbox and no real provider has been tested. [Acceptance](../development/acceptance.md) says what has been run, and the [staging plan](../planning/staging-execution-plan.md) what comes next.
