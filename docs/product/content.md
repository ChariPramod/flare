# Layouts and translations

Both belong to workflow emails. They are edited in Development and [published](publication.md) to Production. Every save makes a new version; old versions stay as they were.

## Layouts

A layout is the HTML around the content of an email. It contains `{{{body}}}` exactly once. Variables of the payload or the subscriber are not allowed in it. With `translations` turned on, it can use `{{t.key}}`.

`POST /v1/layouts` creates a layout from `{identifier, name, html, translations}`, `PUT /v1/layouts/{identifier}` adds a version, and `GET /v1/layouts/{identifier}` returns all versions. The identifier never changes.

An email step chooses a layout with `layoutIdentifier` and, if you want, `layoutVersion`. Without a version, saving the workflow takes the current one. A workflow does not change when its layout gets a new version; save the workflow again to use it.

## Translations

Each workflow has one dictionary for each language. A dictionary is a JSON object of keys and plain text. Languages are written like `fr_FR`. `en_US` is the default and must contain every key that the workflow uses.

`PUT /v1/translations/{workflow}/{locale}` saves a dictionary, and `GET /v1/translations/{workflow}` returns all of them. Create the workflow first, then its dictionaries, then use the keys.

Write `{{t.key}}` in a subject, title or text. Flare uses the language of the subscriber. A key that is missing there comes from `en_US`. A key that is missing in `en_US` too stops the workflow from being saved or started.

| Limit          | Value                                                   |
| -------------- | ------------------------------------------------------- |
| Keys           | 1,000, in lowercase letters, digits and underscores     |
| One text       | 10,000 characters, without line breaks or template code |
| One dictionary | 256 KiB                                                 |

A run keeps the texts it started with, so a later change does not reach it. In HTML emails the texts are escaped.

`POST /v1/content/preview` with `{workflow, locale}` returns the finished content. The dashboard shows the same preview, without scripts and remote images.

A workflow has two forms in the API: `source_definition` is what you edit, and `definition` is the form with everything filled in. Edit the first.
