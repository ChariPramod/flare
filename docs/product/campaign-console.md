# Campaign console

The dashboard has two audiences. A client company signs in to send email campaigns to its contacts. The team that hosts Flare uses the [platform console](sender-reputation.md#platform-console) to onboard those clients and watch the platform. This guide covers the client side.

## Two views of one dashboard

The sidebar has a switch between **Campaigns** and **Developer**. Everyone starts in Campaigns. The choice is remembered per user in that browser.

| View      | Menu                                                                                                                                       |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Campaigns | Home, Campaigns, Contacts, Templates, Automations, Results; then Domains, Sent emails, Suppressions and Test inbox; then Team and Settings |
| Developer | Every page: workflows, subscribers, the email pages, monitoring, alerts, webhooks, logs, API keys, environments, bridge, team and settings |

The view is not a permission. No address changed, old links open in either view, and page search (`Ctrl K` or `⌘K`) finds every page from both. Roles decide what a person may change: a viewer can read everything and change nothing. The role stored as `developer` is shown as "Editor".

## Home

Home is the landing page of the Campaigns view. It reads the same APIs as the detailed pages.

- **Finish setting up** shows four steps and the next one to take: an API key, a test email, contacts, and a verified domain. It disappears once all four are done.
- Tiles show the emails sent, delivered, opened and clicked in the chosen period, next to the period before it.
- The last campaign shows its rates; below it are the recent campaigns and what the team did lately.
- **Sending** says in plain words whether mail can go out. When the platform team has paused sending, it shows the reason they gave.
- A banner appears when the environment's delivery mode is `capture` or `redirect`, because campaigns then reach no contact.
- Campaigns show the same status words and rates as the campaign list and report.

## Contacts

- Filter by subscription state, list and segment; the filters stay in the address, and **Export CSV** exports what is filtered, up to 50,000 contacts.
- Tick rows to add them to a list, unsubscribe them or delete them. Bulk actions cover the ticked rows only, at most 100 at a time, and there is no bulk re-subscribe because consent is personal.
- A contact's page shows why they receive no mail (unsubscribed, suppressed, a topic they left), their lists and topics, and what they were sent, opened and clicked.
- Lists, segments, topics and custom fields are made without JSON. The segment builder shows how many contacts match as the rule is edited.
- An import can turn a column into a new custom field. When rows with problems are skipped so the rest can be imported, a skipped row that carries an opt-out still unsubscribes that address: an import never loses an opt-out.

## Visual email editor

Templates and campaigns open in a block editor: heading, text, image, button, divider, spacer, two columns, and a footer with the unsubscribe link and postal address. **Whole email** sets the preview line, colours, font and width. **Insert contact detail** adds a field such as the first name with a fallback for contacts who have none.

- The editor produces table-based HTML with inline styles, a button that works in Outlook, and a plain-text version. Text and addresses typed by the user are escaped; `javascript:` and `data:` addresses are refused.
- The design is stored as JSON in `design` next to the HTML, on template versions and on campaigns, at most 256 KB. Reopening returns to the same design. Changing a campaign's HTML through the API clears its design, so the two cannot disagree.
- **Edit as HTML** is one way and says so first. HTML mode stays available for people who prefer it.
- Limits are enforced while typing: 2,000 characters for a heading or button, 20,000 for a text block, 200 blocks per email. A stored design above a limit opens with a choice to shorten it or continue in HTML.
- Previews run in a sandboxed frame that cannot run scripts. A designed email loads its remote images in the preview, which shows the viewer's IP address to the image host.

## Sending a campaign

A draft page has the pre-send checklist, a test send to up to three addresses, the audience count, and **Send now** or **Schedule**. A scheduled or sending campaign can be cancelled. A draft can be duplicated or deleted.

Saving a draft that a colleague changed in the meantime is refused with a message to reload, so nobody's work is overwritten silently. The API does the same check when a `PATCH /v1/broadcasts/{id}` carries the `updated_at` it read; without it the save is unconditional, as before.

### A/B tests

**Test different subjects and send the best one** sends each version to part of the audience, waits, then sends the winner to everyone else. Choose the share of the audience that takes part, whether opens or clicks decide, and how long to wait. A/B tests run on the Rust engine only: with `FLARE_MAIL_ENGINE=typescript` the option is hidden and scheduling one answers 409. A test is refused when tracking for its deciding metric is off on the sending domain.

A `PATCH` that leaves out `variants` keeps the test; `variants: []` removes it.

## Results

The campaign list shows recipients, delivered, opened and clicked for the 25 newest campaigns that left the draft state. A count that takes too long is shown as unavailable; the list still loads.

A campaign's report has:

- rate tiles and progress while it is sending;
- the reasons for emails that were not sent;
- activity over time, by minute, hour or day depending on how long the campaign has run;
- for an A/B test, each version's results **within the test group**, the winner, and a separate row for the rest of the audience;
- the most clicked links;
- a recipient table with a status filter and search, and **Export CSV** for what is filtered, up to 50,000 rows.

Two numbers need a word of caution, and the report says both next to them:

- **Delivered** means handed to the receiving server and not bounced. Relays that report no delivery events, such as plain SMTP, would otherwise show nothing as delivered. The tile, the recipient filter, the CSV, the list and Home use this one definition.
- **Opened** is an estimate. Mail privacy protection opens mail on the reader's behalf, and blocked images hide real opens.

A click on the unsubscribe link is not counted as a click.

## Forgotten passwords

**Forgot password?** on the sign-in page emails a link that is valid for one hour and works once. The page answers the same way for an unknown address. Setting a new password ends every session of that user and leaves two-factor settings alone, so a user with two-factor still needs their code. Each address can ask three times, then once every ten minutes.

Reset and invitation emails are sent from `FLARE_ACCOUNT_EMAIL_FROM`, straight through a configured transport and outside any client's mail pipeline, so no client can read them. When the setting is empty no email goes out: invitations fall back to a link to share by hand, and password reset cannot be used.

## Verification

Each area has a script that drives the real local stack in a browser (create, send, read the delivered mail, check the numbers), unit tests for its logic, and fixture browser tests in `tests/e2e`. The email the editor produces was read at desktop and phone widths in a local mail viewer only. Real Outlook, Gmail and Apple Mail were not tested.
