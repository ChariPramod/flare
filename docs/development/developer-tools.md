# Command line, MCP server and Rust SDK

<a id="sdk-cli-and-local-mcp"></a>

Three tools use the Flare API with an API key:

- `flare`, the command line tool (`crates/flare-cli`)
- `flare mcp`, a server that lets an AI assistant use Flare (part of the same program)
- `flare-sdk`, the Rust library (`crates/flare-sdk`)

A key belongs to one environment, so it also decides whether you work in development or production.

The examples below were run against a local server with test data. Long ids and values are shortened.

## Start a local server

`flare-server setup` writes `.env` with new secrets. Only you can read the file. Run it again after an update: it adds missing settings and never replaces a value you already have.

```console
$ flare-server setup --dev
Created .env with new secrets. They were not printed.
Created ./ops/certs/relay.crt, a certificate for this machine only. Use a real one before others connect.
```

With `--dev`, every email stays in the test inbox. Without it, the file is for a production server.

Set `DATABASE_URL` and the storage settings in `.env`, load the file into your shell, then create the tables and the first organization:

```console
$ flare-server migrate
$ flare-server seed
Created Pareto Labs, its owner, two environments and a development API key.
Added the domain notifications.example.com, the template "Welcome", the template "Password reset", the subscriber demo-subscriber, the workflow welcome.
Sign in as owner@paretolabs.local with SEED_OWNER_PASSWORD. Publish the DNS records of notifications.example.com before you send.
$ flare-server serve
```

You can run `seed` again. It adds only what is missing and does not change what is there. The `SEED_*` settings in `.env` choose the names, the owner, the key and the domain.

For a quick try without any settings, use `flare-server dev`.

## Command line

Build it with `cargo build --release -p flare-cli`. The program is `target/release/flare`.

### Sign in

```console
$ flare login
Signed in to http://localhost:7380. The key is saved in ~/.config/flare/config.json.
```

`flare login` asks for the key, so it does not end up in your shell history. The file must be yours and readable only by you; otherwise `flare` refuses to use it. In scripts, set `FLARE_API_KEY` and `FLARE_API_URL`. `FLARE_CONFIG` chooses another file.

Every command accepts `--json`, which prints the full answer, and `--help`.

### Find out what is wrong

```console
$ flare doctor
ok       address      http://localhost:7380 answers
ok       key          `Development seed key` works in the Development environment of Pareto Labs
ok       permission   full access
note     sending      your organization is not approved to send real mail yet
                      Do this: Test mode works now. Ask your operator to approve the organization.
problem  domain       notifications.example.com is not verified
                      Do this: Run `flare domains dns notifications.example.com` to see what to change in DNS.
note     mode         test: emails are kept in the test inbox and not delivered
                      Do this: Choose live delivery in the settings of the environment to send real mail.
ok       webhooks     you have none
error: 1 problem found
```

It ends with an error code when it finds a problem, so you can use it in CI.

### Send and read back

```console
$ flare send --from "Acme <hello@notifications.example.com>" --to ann@example.org --subject "Your code" --text "Your code is 493021"
Accepted 69b7b3bb-de02-46a7-b168-135959385cf7
See it with `flare emails timeline 69b7b3bb-de02-46a7-b168-135959385cf7`

$ flare test-inbox wait --to ann@example.org
69b7b3bb-de02-46a7-b168-135959385cf7  2026-12-22 10:01:15
Acme <hello@notifications.example.com> -> ann@example.org
Your code
code  493021
```

### Work on many emails

Cancel scheduled emails or send emails again, by id or with a filter. `--dry-run` only counts them.

```console
$ flare emails cancel --status scheduled --dry-run
1 email would be canceled. Nothing was changed.

$ flare emails cancel --status scheduled
1 email canceled.

$ flare emails resend --to ann@example.org
1 email sent again.

$ flare emails export --format jsonl --output emails.jsonl
Saved 786 bytes to emails.jsonl
```

### Suppressions

Flare does not send to suppressed addresses. The import needs a CSV file with an `email` column.

```console
$ flare suppressions import bounced.csv
Added 1, already on the list 0, refused 1
line 3: Invalid `email` field. The email address needs to follow the `email@example.com` or `Name <email@example.com>` format.

$ flare suppressions export --output blocked.csv
Saved 101 bytes to blocked.csv
```

### Domains and DNS

`flare domains dns` compares your DNS with what Flare needs and ends with the changes to make:

```console
$ flare domains dns notifications.example.com
...
What to change:
Add this TXT record at flare1d1f956f3018._domainkey.notifications.example.com: v=DKIM1; k=rsa; p=MIIB...
Add this MX record at send.notifications.example.com: localhost with priority 10
Add this TXT record at send.notifications.example.com: v=spf1 a:localhost ~all
```

`flare domains zone` prints the same records as a zone file, which many DNS providers can import. `flare domains dmarc` shows who sends mail in your name:

```console
$ flare domains dmarc notifications.example.com --days 30
0 messages in 0 reports: 0 passed, 0 failed
Flare receives no reports for this domain yet. Add this to its DMARC record: rua=mailto:dmarc@send.notifications.example.com
```

### Contacts

```console
$ flare contacts activity ann@example.org
TIME                 EVENT            ABOUT      ID
2026-12-22 10:01:31  email.delivered  Your code  208ac82c-5f81-4a7d-80d8-86fbbf3f6f47
2026-12-22 10:01:31  email.sent       Your code  16cd2121-c435-48ad-8f91-a72855881a56

$ flare contacts export --columns email,first_name
"email","first_name"
"ann@example.org","Ann"
```

### Templates as files

Keep your templates in Git and edit them in your own editor. `pull` writes one folder for each template, with `template.json`, `index.html` and, if the template has one, `index.txt`. The folder is `templates` unless you name another.

```console
$ flare templates pull
TEMPLATE        RESULT
password-reset  new
welcome         new
```

Edit a file, then look at the difference:

```console
$ flare templates push --dry-run
TEMPLATE        RESULT
password-reset  same
welcome         changed

--- welcome/index.html
+++ welcome/index.html
...
-                <h1 style="margin: 0 0 16px; font-size: 24px; line-height: 32px">Welcome, {{{name}}}</h1>
+                <h1 style="margin: 0 0 16px; font-size: 24px; line-height: 32px">Hello, {{{name}}}</h1>
...

Nothing was changed.

$ flare templates push --publish
TEMPLATE        RESULT
password-reset  same
welcome         changed, published
```

Without `--publish`, a push saves a draft and your emails keep the published version.

If somebody changed the template in Flare after your last pull, the push stops before it changes anything:

```console
$ flare templates push
error: welcome changed in Flare since your last pull. See the difference with `--dry-run`, then pull, or pass --force to replace it. Nothing was pushed
```

`pull` also refuses to replace files you edited, unless you pass `--force`. What you last pulled is remembered in `templates/.flare-templates.json`. In CI, where that file may be missing, use `push --force`.

### Workflows

```console
$ flare workflows trigger welcome --to demo-subscriber --payload '{"name":"Ann"}'
Started for 1 subscriber. Transaction fafb2996-2784-4fe9-95f7-7a2c588a391f
Follow it with `flare workflows inspect ff4eac28-1595-4c5d-81ce-eb252721ae1f`

$ flare workflows runs welcome
ID                                    SUBSCRIBER       STATUS     CREATED              ERROR
fca34566-58ae-4ccb-a16c-be75b1c19984  demo-subscriber  completed  2026-12-22 10:01:36

$ flare workflows run welcome fca34566-58ae-4ccb-a16c-be75b1c19984
```

`flare workflows cancel` stops a run before its next step. `flare workflows retry` continues a failed run from the step that failed. Both take the workflow and the run.

`flare workflows reconcile` compares many accepted triggers with what really ran. It changes nothing. It stops after `--max-runs` triggers (100 at most) or `--deadline-ms`, and says so when the report is not complete; continue with `--cursor`.

```console
$ flare workflows reconcile --before 2100-01-01T00:00:00Z
1 accepted trigger

TRIGGER ID                            WORKFLOW  STATUS    ENGINE     CREATED
ff4eac28-1595-4c5d-81ce-eb252721ae1f  welcome   accepted  available  2026-12-22 10:01:36
```

### Publish to production

You edit workflows, automations, layouts and translations in development, then copy them to production.

```console
$ flare publication diff
KIND      ID       STATE
workflow  welcome  new

Publish everything new or changed with `flare publication publish --all`.
Diff token: f4d48125c104314e...

$ flare publication publish --all --dry-run
This would publish 1 item. Nothing was changed.
workflows: welcome
```

Name single items with `--workflow`, `--automation`, `--layout` or `--translation`. With `--diff-token`, the command refuses if something changed since you looked. Follow the result with `flare publication status` and repeat a failed one with `flare publication retry`.

Publishing needs a development key that was created with **Allow publication** (`allow_publish: true`). You cannot add this right to an existing key. Without it:

```console
$ flare publication publish --all
error: An authorized Development publication credential is required
```

### Follow events

`flare listen` sends live events to your own machine, signed like real webhooks:

```console
$ flare listen --forward-to http://127.0.0.1:7381/hook
Forwarding events to http://127.0.0.1:7381/hook
Signing secret: whsec_...

email.queued              200         8 ms  ann@example.org  Event
email.sent                200         0 ms  ann@example.org  Event
email.delivered           200         0 ms  ann@example.org  Event
```

`flare logs tail` does the same for API requests.

### Everything else

`flare dead-letters list` shows work that failed for good, and `flare dead-letters redrive <kind> <id>` tries it again. `flare sending-policy` shows how much you may send.

`flare operations` searches the API, and `flare request` calls any path of it:

```console
$ flare operations dead letters
OPERATION                                  WHAT IT DOES          QUERY
GET /v1/dead-letters                       DeadLetters: list     limit, page
POST /v1/dead-letters/{kind}/{id}/redrive  DeadLetters: redrive

$ flare request GET /emails --query limit=1 --query status=delivered
$ flare request POST /contacts --file contact.json
```

`--file -` reads the body from the input. Files over 40 MiB are refused.

To complete commands with the Tab key in zsh, save the script in a folder of your `fpath`. Bash, fish, PowerShell and Elvish work too.

```console
$ flare completions zsh > _flare
```

### What you can rely on

- Output never shows a secret. A signing secret or key in an answer is printed as `[hidden]`, also with `flare request`. Create keys in the dashboard to see them once.
- A command that changes something is not repeated by itself. The exception is `flare send`: it sends a key along, so a repeat cannot send twice. For `flare workflows trigger` and `flare request`, pass `--idempotency-key` before you repeat one that failed.

## MCP server

`flare mcp` lets an assistant such as Claude Code look at one environment through the Model Context Protocol. It talks over standard input and output, and opens no port. It uses the key from `flare login`, or `FLARE_API_KEY`. Most assistants take a configuration like this:

```json
{
  "mcpServers": {
    "flare": { "command": "flare", "args": ["mcp"] }
  }
}
```

It only reads. Start it as `flare mcp --allow-changes` to also offer the three tools that send and change things.

| For                                  | Tools                                                                                              |
| ------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Emails                               | `list_emails`, `get_email`, `explain_delivery`, `check_email`                                      |
| Test inbox                           | `list_test_emails`, `read_test_email`, `wait_for_test_email`                                       |
| Domains                              | `list_domains`, `check_domain`                                                                     |
| Templates, contacts, campaigns       | `list_templates`, `get_template`, `find_contacts`, `get_contact`, `list_campaigns`, `get_campaign` |
| Webhooks, requests, metrics          | `list_webhooks`, `list_webhook_events`, `request_logs`, `get_metrics`                              |
| Workflows                            | `list_workflow_runs`, `get_workflow_run`                                                           |
| Any other read                       | `find_operations`, `call_operation`                                                                |
| Changes, only with `--allow-changes` | `send_email`, `trigger_workflow`, `replay_webhook_event`                                           |

`explain_delivery` answers the most common question. For an email sent in test mode it gives the timeline and this reason:

```text
The environment was in test mode, so Flare kept the email in the test inbox and did not deliver it.
```

What the server does to stay safe:

- There are no tools for keys, team members or signing in, and `call_operation` refuses everything that is not a read.
- Secrets are removed from results.
- Subjects, bodies and names are written by other people. Every result is put between two markers with a random id, with the note that it is data and not instructions. This lowers the risk that an assistant follows an instruction hidden in an email. It does not remove it, so think before you use `--allow-changes`.
- Long results are cut, and say so.

An assistant with a key that has fewer rights can do less: the API checks every call.

## Rust SDK

The crate is not on crates.io. Add it by path:

```toml
[dependencies]
flare-sdk = { path = "../Flare/crates/flare-sdk" }
tokio = { version = "1", features = ["macros", "rt-multi-thread"] }
```

This is `crates/flare-sdk/examples/manage.rs`. It cancels scheduled emails, exports all emails and starts a workflow:

```rust
use flare_sdk::{EmailFilter, ExportFormat, Flare, List, Selection, Trigger};

#[tokio::main]
async fn main() -> flare_sdk::Result<()> {
    let flare = Flare::from_env()?;

    let scheduled = EmailFilter {
        status: Some("scheduled".into()),
        ..EmailFilter::default()
    };
    let selection = Selection::matching(scheduled);
    let waiting = flare.emails().count_cancelable(selection.clone()).await?;
    println!("{waiting} scheduled emails");
    if waiting > 0 {
        let canceled = flare.emails().cancel_many(selection).await?;
        println!("{} canceled", canceled.data.len());
    }

    let everything = EmailFilter::default();
    let mut export = flare
        .emails()
        .export(ExportFormat::Csv, &everything)
        .await?;
    let mut size = 0;
    while let Some(part) = export.chunk().await? {
        size += part.len();
    }
    println!("{size} bytes of CSV");

    let trigger = Trigger::new("welcome", "demo-subscriber").value("name", "Ann");
    let started = flare.workflows().trigger(trigger).await?;
    println!("started {}", started.transaction_id);
    for run in flare.workflows().runs("welcome", List::new()).await?.data {
        println!("{} {}", run.id, run.status);
    }
    Ok(())
}
```

```console
$ cargo run -p flare-sdk --example manage
1 scheduled emails
1 canceled
1414 bytes of CSV
started 47811c02-8f1f-4fd3-ab61-ef661302e5a1
9d867443-f909-4b79-b880-40fa96d11878 running
fca34566-58ae-4ccb-a16c-be75b1c19984 completed
```

`Flare::from_env` reads `FLARE_API_KEY` and `FLARE_API_URL`. `crates/flare-sdk/examples/send.rs` shows the first email.

- Groups: `emails`, `suppressions`, `domains`, `contacts`, `segments`, `templates`, `broadcasts`, `workflows`, `webhooks`, `events`, `metrics`, `api_keys` and `test_inbox`.
- Exports arrive as a stream, so a large one does not fill the memory.
- For a path without its own method, use `flare.request(Method::GET, "/v1/dead-letters")`. Pass ids from outside through `flare_sdk::segment` first, so that they cannot change the path.
- A call that failed is tried again only when that cannot do something twice. Emails and workflow triggers carry a key for this. Any other `POST` is repeated only if the API refused it before doing anything. Change the number with `Flare::builder(key).retries(0)`.
- Check webhook signatures with `Verifier`.

## API contract

`docs/api/openapi.json` and `crates/flare-server/src/openapi.json` describe the API. `flare operations` and the MCP server have both built in, so rebuild `flare` after a change to one of them.

## Container source builds

The first CI integration run could not pull the old official MinIO client image. Compose now builds MinIO and its client from immutable commits in the official repositories using `ops/minio/Dockerfile`. The server uses [RELEASE.2025-10-15T17-29-55Z](https://github.com/minio/minio/releases/tag/RELEASE.2025-10-15T17-29-55Z), including its documented session-policy security fix; the client retains [RELEASE.2025-08-13T08-35-41Z](https://github.com/minio/mc/releases/tag/RELEASE.2025-08-13T08-35-41Z). Source licenses are included in the images. This retains MinIO storage and requires an initial Go build in CI/local Docker; it does not rely on a third-party binary mirror. Actual startup verification remains recorded separately from build configuration.
