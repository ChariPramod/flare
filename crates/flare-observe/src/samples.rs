use crate::events::{iso, sample_email};
use chrono::Utc;
use serde_json::{Value, json};
use uuid::Uuid;

const KINDS: &[(&str, &str)] = &[
    (
        "email.queued",
        "Flare accepted the email and will send it now.",
    ),
    (
        "email.scheduled",
        "Flare accepted the email and will send it later, or its time was changed.",
    ),
    (
        "email.sent",
        "Flare handed the email to the receiving server.",
    ),
    (
        "email.delivered",
        "The receiving server accepted the email.",
    ),
    (
        "email.delivery_delayed",
        "The receiving server asked to try again later. Flare keeps trying.",
    ),
    (
        "email.bounced",
        "The receiving server refused the email for good.",
    ),
    (
        "email.complained",
        "The recipient marked the email as spam.",
    ),
    ("email.opened", "The recipient opened the email."),
    (
        "email.clicked",
        "The recipient clicked a link in the email.",
    ),
    ("email.failed", "Flare could not send the email."),
    (
        "email.suppressed",
        "Flare did not send the email because the address is on the suppression list.",
    ),
    (
        "email.canceled",
        "A scheduled email was canceled before it was sent.",
    ),
    (
        "email.held",
        "The email waits because a sending limit or a review stopped it.",
    ),
    (
        "email.received",
        "An email arrived at one of your receiving domains.",
    ),
    (
        "email.receiving_failed",
        "An email arrived but Flare could not read it.",
    ),
    ("domain.created", "A domain was added."),
    (
        "domain.updated",
        "The settings or the DNS status of a domain changed.",
    ),
    ("domain.deleted", "A domain was removed."),
    ("contact.created", "A contact was added."),
    (
        "contact.updated",
        "A contact, its segments or its subscription changed.",
    ),
    ("contact.deleted", "A contact was removed."),
    (
        "contact.topics.updated",
        "A contact subscribed to topics or left them.",
    ),
    (
        "suppression.added",
        "An address was added to the suppression list.",
    ),
    (
        "suppression.updated",
        "The reason of a suppressed address changed.",
    ),
    (
        "suppression.removed",
        "An address was taken off the suppression list.",
    ),
    ("broadcast.created", "A broadcast was created as a draft."),
    ("broadcast.scheduled", "A broadcast got a sending time."),
    ("broadcast.started", "A broadcast began to send."),
    (
        "broadcast.winner_chosen",
        "The test of a broadcast ended and one variant goes to the rest.",
    ),
    (
        "broadcast.sent",
        "A broadcast was sent to everyone in its audience.",
    ),
    ("broadcast.canceled", "A broadcast was canceled."),
    (
        "automation.completed",
        "A run of an automation reached its end.",
    ),
    (
        "automation.failed",
        "A run of an automation stopped with an error.",
    ),
    (
        "automation.canceled",
        "A run of an automation was canceled.",
    ),
    ("workflow.queued", "A notification workflow was triggered."),
    (
        "workflow.accepted",
        "The engine accepted a triggered workflow.",
    ),
    (
        "workflow.failed",
        "A workflow run failed for one subscriber.",
    ),
    ("workflow.canceled", "A workflow run was canceled."),
    ("topic.created", "A subscription topic was created."),
    ("topic.updated", "A subscription topic changed."),
    ("topic.deleted", "A subscription topic was removed."),
    ("inbox.created", "A shared inbox was created."),
    ("inbox.updated", "A shared inbox changed."),
    ("inbox.deleted", "A shared inbox was removed."),
    (
        "inbox.thread.created",
        "A new conversation started in an inbox.",
    ),
    (
        "inbox.thread.folder.updated",
        "A conversation moved to another folder.",
    ),
    (
        "inbox.thread.assigned",
        "A conversation was given to a teammate.",
    ),
    (
        "inbox.thread.unassigned",
        "A conversation has no owner any more.",
    ),
    (
        "inbox.thread.labels.updated",
        "Labels were added to a conversation or removed.",
    ),
    (
        "inbox.email.received",
        "An email arrived in a conversation.",
    ),
    (
        "inbox.email.sent",
        "A teammate or your code answered in a conversation.",
    ),
    ("inbox.draft.created", "A draft was started."),
    ("inbox.draft.updated", "A draft changed."),
    ("inbox.draft.sent", "A draft was sent."),
    ("inbox.draft.deleted", "A draft was removed."),
    (
        "webhook.disabled",
        "Flare paused a webhook because every delivery failed for five days.",
    ),
    ("webhook.test", "A connection test sent from the dashboard."),
    ("alert.triggered", "An alert rule went over its limit."),
    ("alert.resolved", "An alert is back to normal."),
];

pub fn kinds() -> impl Iterator<Item = &'static str> {
    KINDS.iter().map(|(kind, _)| *kind)
}

pub fn described() -> impl Iterator<Item = (&'static str, &'static str)> {
    KINDS.iter().copied()
}

fn id() -> Uuid {
    Uuid::new_v4()
}

fn with(mut base: Value, extra: Value) -> Value {
    if let (Some(base), Value::Object(extra)) = (base.as_object_mut(), extra) {
        base.extend(extra);
    }
    base
}

pub fn sample(kind: &str) -> Option<Value> {
    let (group, action) = kind.split_once('.')?;
    match group {
        "email" => email(action),
        "domain" => lifecycle(action, domain()),
        "contact" => contact(action),
        "suppression" => matches!(action, "added" | "updated" | "removed").then(suppression),
        "broadcast" => broadcast(action),
        "automation" => automation(action),
        "workflow" => workflow(action),
        "topic" => lifecycle(action, topic(action == "deleted")),
        "inbox" => inbox(action),
        "webhook" => match action {
            "disabled" => Some(json!({
                "endpoint_id": id(),
                "reason": "Flare turned this webhook off because every delivery has failed since 2026-01-01 09:00 UTC.",
            })),
            "test" => Some(json!({"message": "Flare webhook connection test"})),
            _ => None,
        },
        "alert" => alert(action),
        _ => None,
    }
}

fn lifecycle(action: &str, data: Value) -> Option<Value> {
    matches!(action, "created" | "updated" | "deleted").then_some(data)
}

fn email(action: &str) -> Option<Value> {
    let now = iso(Utc::now());
    let email_id = id();
    let agent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.1 Safari/605.1.15";
    let outgoing = |detail: Value| {
        let base = json!({"recipient": "delivered@resend.dev"});
        sample_email(&format!("email.{action}"), with(base, detail))
    };
    Some(match action {
        "queued" | "scheduled" | "canceled" | "held" | "sent" | "delivered" | "complained" => {
            outgoing(json!({}))
        }
        "delivery_delayed" => outgoing(json!({
            "diagnostic": "smtp; 452 4.2.2 The recipient's mailbox is full",
        })),
        "bounced" => outgoing(json!({
            "classification": "hard_bounce",
            "enhanced_status": "5.1.1",
            "diagnostic": "smtp; 550 5.1.1 The email account does not exist",
        })),
        "opened" => outgoing(json!({"ip": "203.0.113.10", "user_agent": agent})),
        "clicked" => outgoing(json!({
            "ip": "203.0.113.10",
            "user_agent": agent,
            "url": "https://example.com",
        })),
        "failed" => outgoing(json!({"reason": "reached_daily_quota"})),
        "suppressed" => outgoing(json!({"reason": "hard_bounce"})),
        "received" => json!({
            "email_id": email_id,
            "created_at": now,
            "from": "steve@example.org",
            "to": ["support@example.com"],
            "cc": [],
            "bcc": [],
            "received_for": ["support@example.com"],
            "message_id": "<111-222-333@mail.example.org>",
            "subject": "Sending this example",
            "attachments": [{
                "id": id(),
                "filename": "avatar.png",
                "content_type": "image/png",
                "content_disposition": "inline",
                "content_id": "img001",
            }],
            "inbound_id": email_id,
            "domain_id": id(),
            "size": 4210,
            "attachment_count": 1,
            "authentication": {"spf": "pass", "dkim": "pass", "dmarc": "pass"},
            "spam": {"verdict": "clean", "reasons": []},
            "simulated": false,
        }),
        "receiving_failed" => json!({
            "email_id": email_id,
            "created_at": now,
            "from": "steve@example.org",
            "to": ["support@example.com"],
            "domain_id": id(),
            "size": 4210,
            "reason": "The message could not be read.",
            "simulated": false,
        }),
        _ => return None,
    })
}

fn domain() -> Value {
    json!({
        "id": id(),
        "name": "example.com",
        "status": "not_started",
        "created_at": iso(Utc::now()),
        "region": "us-east-1",
        "records": [
            {"record": "SPF", "name": "send", "type": "TXT", "ttl": "Auto", "status": "not_started",
                "value": "v=spf1 include:spf.example.com ~all"},
            {"record": "DKIM", "name": "flare._domainkey", "type": "TXT", "ttl": "Auto",
                "status": "not_started", "value": "p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC"},
        ],
    })
}

fn contact(action: &str) -> Option<Value> {
    if action == "topics.updated" {
        return Some(json!({
            "id": id(),
            "email": "ada@example.org",
            "topics": [
                {"id": id(), "subscription": "opt_in"},
                {"id": id(), "subscription": "opt_out"},
            ],
        }));
    }
    let now = iso(Utc::now());
    let segment = id();
    lifecycle(
        action,
        json!({
            "id": id(),
            "audience_id": segment,
            "segment_ids": [segment],
            "created_at": now,
            "updated_at": now,
            "email": "ada@example.org",
            "first_name": "Ada",
            "last_name": "Lovelace",
            "unsubscribed": false,
        }),
    )
}

fn suppression() -> Value {
    json!({
        "object": "suppression",
        "id": id(),
        "email": "ada@example.org",
        "origin": "bounce",
        "source_id": id(),
        "created_at": iso(Utc::now()),
        "reason": "hard_bounce",
        "protected": false,
    })
}

fn broadcast(action: &str) -> Option<Value> {
    let named = json!({"id": id(), "name": "Monthly update"});
    match action {
        "created" | "started" | "sent" => Some(named),
        "winner_chosen" => Some(with(named, json!({"winner": "A", "sent": "A"}))),
        "scheduled" => Some(json!({"id": id(), "scheduled_at": iso(Utc::now())})),
        "canceled" => Some(json!({"id": id()})),
        _ => None,
    }
}

fn automation(action: &str) -> Option<Value> {
    match action {
        "completed" | "canceled" => Some(json!({"id": id()})),
        "failed" => Some(json!({
            "id": id(),
            "automation_id": id(),
            "error": "The topic no longer exists.",
            "code": "topic_not_found",
        })),
        _ => None,
    }
}

fn workflow(action: &str) -> Option<Value> {
    let run = json!({
        "id": id(),
        "workflowId": "order-shipped",
        "transactionId": "order-1042",
    });
    let one = json!({"runId": id(), "subscriberId": "customer-17"});
    match action {
        "queued" => Some(run),
        "accepted" => Some(with(run, json!({"error": null}))),
        "failed" => Some(with(
            with(run, one),
            json!({"code": "no_email_address", "error": "The subscriber has no email address."}),
        )),
        "canceled" => Some(with(with(run, one), json!({"compensation": "confirmed"}))),
        _ => None,
    }
}

fn topic(deleted: bool) -> Value {
    let now = iso(Utc::now());
    json!({
        "id": id(),
        "name": "Product Updates",
        "description": "New features and improvements",
        "default_subscription": "opt_in",
        "deleted": deleted,
        "created_at": now,
        "updated_at": now,
    })
}

fn inbox(action: &str) -> Option<Value> {
    let now = iso(Utc::now());
    let inbox_id = id();
    let base = json!({"source": "api", "inbox_id": inbox_id});
    match action {
        "deleted" => return Some(base),
        "created" | "updated" => {
            let inbox = json!({
                "object": "inbox",
                "id": inbox_id,
                "name": "Customer Support",
                "email_address": "support@example.com",
                "domain_id": id(),
                "receiving_address": null,
                "from_name": "Ada from Support",
                "unread": 0,
                "drafts": 0,
                "last_received": null,
                "created_at": now,
                "updated_at": now,
            });
            return Some(with(base, json!({"inbox": inbox})));
        }
        _ => {}
    }
    let thread_id = id();
    let thread = json!({
        "object": "inbox_thread",
        "id": thread_id,
        "subject": "Question about my invoice",
        "folder": "inbox",
        "labels": [],
        "read": false,
    });
    let base = with(base, json!({"thread_id": thread_id, "thread": thread}));
    let (email_id, draft_id) = (id(), id());
    let email = |inbound: bool| {
        let (from, to, subject) = if inbound {
            (
                "Steve <steve@example.org>",
                "support@example.com",
                "Question about my invoice",
            )
        } else {
            (
                "Ada from Support <support@example.com>",
                "steve@example.org",
                "Re: Question about my invoice",
            )
        };
        json!({"email_id": email_id, "email": {
            "id": email_id,
            "direction": if inbound { "inbound" } else { "outbound" },
            "from": from,
            "to": [to],
            "cc": [],
            "bcc": [],
            "reply_to": [],
            "subject": subject,
            "message_id": format!("<{email_id}@mail.example.org>"),
            "attachments": [],
            "read": !inbound,
            "received_at": now,
        }})
    };
    let draft = |sent: bool| {
        json!({"draft_id": draft_id, "draft": {
            "object": "inbox_draft",
            "id": draft_id,
            "type": "reply",
            "to": ["steve@example.org"],
            "cc": [],
            "bcc": [],
            "subject": "Re: Question about my invoice",
            "thread_id": thread_id,
            "reply_to_email_id": id(),
            "email_id": sent.then_some(email_id),
            "created_at": now,
            "updated_at": now,
            "attachments": [],
        }})
    };
    let extra = match action {
        "thread.created" | "email.received" => email(true),
        "email.sent" => email(false),
        "thread.folder.updated" => json!({"from": "archive", "to": "inbox"}),
        "thread.assigned" => json!({
            "assignee_email": "ada@example.com",
            "assigned_by_email": "grace@example.com",
            "previous_assignee_email": null,
        }),
        "thread.unassigned" => json!({"previous_assignee_email": "ada@example.com"}),
        "thread.labels.updated" => json!({
            "added": [{"id": id(), "name": "Billing", "color": "#F76B15"}],
            "removed": [],
        }),
        "draft.created" | "draft.updated" => draft(false),
        "draft.sent" => with(draft(true), json!({"email_id": email_id})),
        "draft.deleted" => json!({"draft_id": draft_id}),
        _ => return None,
    };
    Some(with(base, extra))
}

fn alert(action: &str) -> Option<Value> {
    let base = json!({
        "id": id(),
        "rule_id": id(),
        "name": "Bounce rate",
        "metric": "bounce_rate",
        "unit": "percent",
        "threshold": 5.0,
        "window_minutes": 60,
        "triggered_at": iso(Utc::now()),
    });
    match action {
        "triggered" => Some(with(
            base,
            json!({"value": 6.2, "message": "Bounce rate is 6.2% over the last hour, above your limit of 5%."}),
        )),
        "resolved" => Some(with(
            base,
            json!({"value": 1.1, "message": "Bounce rate is back to 1.1%, under your limit of 5%.",
                "resolved_at": iso(Utc::now())}),
        )),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{collections::BTreeSet, path::Path};

    #[test]
    fn every_known_event_has_a_sample() {
        for kind in kinds() {
            assert!(sample(kind).is_some_and(|data| data.is_object()), "{kind}");
        }
        assert!(sample("email.unknown").is_none());
        assert!(sample("nothing").is_none());
    }

    fn sources(folder: &Path, found: &mut Vec<String>) {
        for entry in std::fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                sources(&path, found);
            } else if path.extension().is_some_and(|kind| kind == "rs") {
                found.push(std::fs::read_to_string(path).unwrap());
            }
        }
    }

    fn call(text: &str) -> &str {
        let mut depth = 0;
        for (index, letter) in text.char_indices() {
            match letter {
                '(' => depth += 1,
                ')' if depth == 1 => return &text[..index],
                ')' => depth -= 1,
                _ => {}
            }
        }
        text
    }

    fn is_kind(text: &str) -> bool {
        kinds().any(|kind| kind.split('.').next() == text.split('.').next())
            && text.contains('.')
            && text
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || b"._".contains(&byte))
    }

    fn fields(call: &str) -> Vec<&str> {
        let Some((_, body)) = call.split_once("json!({") else {
            return Vec::new();
        };
        let mut depth = 0;
        let mut fields = Vec::new();
        let mut parts = body.split('"').enumerate().peekable();
        while let Some((index, part)) = parts.next() {
            if index % 2 == 0 {
                for letter in part.chars() {
                    match letter {
                        '{' | '[' | '(' => depth += 1,
                        '}' | ']' | ')' => depth -= 1,
                        _ => {}
                    }
                }
                if depth < 0 {
                    break;
                }
            } else if depth == 0 && parts.peek().is_some_and(|(_, next)| next.starts_with(": ")) {
                fields.push(part);
            }
        }
        fields
    }

    #[test]
    fn every_event_the_code_sends_is_listed_with_its_fields() {
        let crates = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        let mut files = Vec::new();
        for entry in std::fs::read_dir(crates).unwrap() {
            let source = entry.unwrap().path().join("src");
            if source.is_dir() {
                sources(&source, &mut files);
            }
        }
        let mut sent = BTreeSet::new();
        for text in &files {
            let code = text.split("#[cfg(test)]").next().unwrap_or_default();
            for (index, _) in code.match_indices("emit(") {
                let call = call(&code[index + 4..]);
                let Some(kind) = call
                    .split('"')
                    .skip(1)
                    .step_by(2)
                    .find(|part| is_kind(part))
                else {
                    continue;
                };
                sent.insert(kind.to_owned());
                let sample = sample(kind).unwrap_or_else(|| panic!("{kind} has no sample"));
                if kind.starts_with("email.") && kind != "email.receiving_failed" {
                    continue;
                }
                for field in fields(call) {
                    assert!(
                        field == "automation_run_id" || sample.get(field).is_some(),
                        "the sample of {kind} has no `{field}`"
                    );
                }
            }
        }
        assert!(sent.len() > 20, "only found {sent:?}");
    }
}
