# Automations

An automation is a sequence of steps for one contact: send an email, wait, look at a condition, wait for an event. It starts when something happens to the contact. For notifications of your product with several channels, use workflows instead.

Automations are edited in Development and [published](publication.md) to Production. Turn one on to start new runs. Turning it off stops new runs only. A run keeps the version it started with.

## Two formats

The dashboard edits the format of `/v1/automations`, described here. `/automations` is compatible with Resend and has more kinds of steps; `/reference` on your server lists them. Edit an automation that uses them through that API: the dashboard's editor may not keep settings it does not know.

A `/v1` definition has a `trigger`, an `entry` and up to 50 steps:

| Step             | What it does                                                                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `send_email`     | Sends a version of a template from a verified sender. The template must contain the unsubscribe link                                                    |
| `wait`           | Waits between one second and 365 days                                                                                                                   |
| `wait_for_event` | Waits for an event of the same contact, up to a time limit. `next` and `on_timeout` say how it goes on. Events from before the step do not count        |
| `condition`      | Continues with `then` or `else`. The rule is [JSON Logic](https://jsonlogic.com) with comparisons, `and`, `or`, `!` and `in` over `contact` and `event` |

A step without a next one ends the run. Loops are not allowed.

## Events

`POST /v1/automation-events` with `contact_id`, `name`, `external_id` and up to 32 KiB of `data` reports that something happened. The same `external_id` with the same content is counted once; with other content it is refused. What happens to a contact in Flare, such as an opened email, is an event too.

**Send test event** in the dashboard is a real event. Every automation that waits for it in this environment reacts and can send mail.

`POST /automations/{id}/simulate` shows what would happen for a contact, and sends nothing.

## Stops and failures

A run ends early when the contact is deleted or unsubscribes. Each email is checked against suppressions and preferences again before it leaves. When sending is not possible for a while, the run waits at the same step.

A step that fails for a temporary reason is tried up to five times. After that, or at once when it can never work, the run fails and appears under **Dead letters**, where it can be continued after you corrected the cause.

`POST /v1/automation-runs/{id}/cancel` stops a run and the emails that have not left yet. A finished run means that its emails were handed over; look at each email to see whether it arrived.
