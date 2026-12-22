# Audience, templates and campaigns

Contacts, lists, segments, topics, templates and campaigns belong to one environment. Suppressions belong to the whole organization. Contacts are the people you send campaigns to. They are not the subscribers of your notification workflows, and the topics here are not the topics of workflows.

How the pages work is in the [campaign console](campaign-console.md). The API has these resources twice: `/contacts`, `/segments`, `/topics`, `/templates` and `/broadcasts` work like Resend, and the ones under `/v1` are used by the dashboard.

## Contacts

A contact has an email address, a name, a subscription state and custom fields. Define a field with its type and a fallback value before you import values for it. A segment is a rule, such as "city is Abidjan and not unsubscribed", and always contains the contacts that match now. A list contains the contacts that you put there.

### Import

**Contacts → Import contacts** reads CSV, TSV, JSON and Excel `.xlsx` files of up to 2 MiB, 5,000 rows, 100 columns and 4,000 characters in a cell. Choose which column is which, look at the errors, and choose a list. Nothing is stored before you confirm.

- An import never subscribes a person again who has left.
- Contacts that were deleted earlier are skipped.
- When an address appears twice, the last row counts, but an opt-out in either row is kept.

`POST /contacts/imports` takes larger CSV files of up to 100 MiB and works in the background. A row with an error is skipped and counted.

An import does not prove that you may write to these people.

### Preferences and unsubscribing

`{{{FLARE_UNSUBSCRIBE_URL}}}` in an email becomes the personal preference link of the contact. It needs no sign-in, works for a year, and lets anybody who has it change the preferences, so it belongs only in that person's email.

Campaigns and automation emails also have the `List-Unsubscribe` headers, so mail programs can show a button of their own. This follows [RFC 8058](https://www.rfc-editor.org/rfc/rfc8058.html) and needs HTTPS addresses in `PUBLIC_API_URL` and `WEB_ORIGIN`. Leaving everything overrides each topic.

## Templates

Every save makes a version that never changes. An email or a campaign uses the version it was created with. Write `{{name}}` for a variable; its value is escaped in HTML. Templates cannot run code.

A workflow email can take its subject and content from a template, with `templateId` and `templateVersion`. Save the workflow again to use a newer version. Publishing a workflow or an automation brings its templates.

## Campaigns

A campaign, called broadcast in the API, goes to all contacts, a list or a segment, and optionally only to people who did not leave a topic. It is marketing mail, so the organization needs [approval for marketing](sender-reputation.md).

1. Write the content or choose a template. It must contain the unsubscribe link.
2. Look at the checks: how many people receive it, who is left out and why, and whether sender, limits and content are fine.
3. Send a test to up to three addresses.
4. Send now or choose a time.

The recipients are fixed when you schedule. A later import does not add people. Whether a person left or is suppressed is checked again just before each email.

Emails leave at the rate you chose, between 1 and 50 a second, and never faster than the organization may send. Canceling stops everything that has not started. The status `sent` means that all emails were handed over, not that all arrived; the report shows the results.

If a server stops in the middle, another one continues with the next recipients, and nobody receives the campaign twice. When sending is not possible for a while, for example because the domain lost its DNS records, the campaign waits and continues later.
