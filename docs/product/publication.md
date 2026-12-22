# Publishing to Production

Workflows, layouts, translations and automations are edited in Development. Publishing copies the ones you choose to Production. Subscribers, contacts, topics, integrations and credentials are never copied.

Owners and admins can publish in the dashboard. An API key can publish only if an owner or admin created it with `allow_publish: true`; it then needs full access and no limit to one domain.

## From the API

1. `GET /v1/publish/diff` returns what differs and a `diff_token`.
2. `POST /v1/publish` takes `{workflows: [], layouts: [], translations: [], automations: [], diff_token}`. Translations are named by their workflow. With the token, the request is refused if something changed after you looked.
3. The answer has an `id` and the status `pending`. `GET /v1/publications/{id}` shows each item, its attempts and its error. The work is finished when the status is `completed`.

On the command line, `flare publication` does the same.

## What is copied with an item

- A workflow brings its layouts, the templates it uses and its translations, in exactly the versions it was saved with.
- Translations of a workflow that is not in Production yet bring the workflow.
- An automation brings its template versions and whether it is turned on. Its sending domain must already exist in Production.

Runs that have started keep the version they started with.

## When something fails

Items are published one after another, each in one transaction. If the database fails, an item is tried five times with growing pauses. Something that cannot work, such as a missing translation, fails at once.

Items that were finished before the failure stay published. You can then:

- correct the cause and call `POST /v1/publications/{id}/retry`, which continues with the same content, or
- publish again with new content. The new publication must include every item that the failed one left unfinished.

Only one publication for Production runs at a time.
