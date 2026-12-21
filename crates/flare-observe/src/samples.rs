use crate::events::iso;
use chrono::Utc;
use serde_json::{Value, json};
use uuid::Uuid;

const KINDS: &[&str] = &[
    "email.queued",
    "email.scheduled",
    "email.sent",
    "email.delivered",
    "email.delivery_delayed",
    "email.bounced",
    "email.complained",
    "email.opened",
    "email.clicked",
    "email.failed",
    "email.suppressed",
    "email.canceled",
    "email.held",
    "email.received",
    "email.receiving_failed",
    "domain.created",
    "domain.updated",
    "domain.deleted",
    "contact.created",
    "contact.updated",
    "contact.deleted",
    "contact.topics.updated",
    "suppression.added",
    "suppression.updated",
    "suppression.removed",
    "broadcast.created",
    "broadcast.scheduled",
    "broadcast.started",
    "broadcast.winner_chosen",
    "broadcast.sent",
    "broadcast.canceled",
    "automation.completed",
    "automation.failed",
    "automation.canceled",
    "topic.created",
    "topic.updated",
    "topic.deleted",
    "inbox.created",
    "inbox.updated",
    "inbox.deleted",
    "inbox.thread.created",
    "inbox.thread.folder.updated",
    "inbox.thread.assigned",
    "inbox.thread.unassigned",
    "inbox.thread.labels.updated",
    "inbox.email.received",
    "inbox.email.sent",
    "inbox.draft.created",
    "inbox.draft.updated",
    "inbox.draft.sent",
    "inbox.draft.deleted",
    "webhook.disabled",
    "webhook.test",
    "alert.triggered",
    "alert.resolved",
];

pub fn kinds() -> impl Iterator<Item = &'static str> {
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
    let base = json!({
        "email_id": email_id,
        "created_at": now,
        "from": "Acme <onboarding@example.com>",
        "to": ["delivered@resend.dev"],
        "subject": "Sending this example",
        "broadcast_id": id(),
        "template_id": id(),
        "tags": {"category": "confirm_email"},
    });
    let sent = with(
        base.clone(),
        json!({"message_id": format!("<{email_id}@example.com>")}),
    );
    let agent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.1 Safari/605.1.15";
    Some(match action {
        "queued" | "scheduled" | "canceled" | "held" => base,
        "sent" | "delivered" | "complained" => sent,
        "delivery_delayed" => with(
            sent,
            json!({"delay": {
                "message": "smtp; 452 4.2.2 The recipient's mailbox is full",
                "diagnosticCode": ["smtp; 452 4.2.2 The recipient's mailbox is full"],
            }}),
        ),
        "bounced" => with(
            sent,
            json!({"bounce": {
                "type": "Permanent",
                "subType": "General",
                "message": "smtp; 550 5.1.1 The email account does not exist",
                "diagnosticCode": ["smtp; 550 5.1.1 The email account does not exist"],
            }}),
        ),
        "opened" => with(
            sent,
            json!({"open": {"ipAddress": "203.0.113.10", "timestamp": now, "userAgent": agent}}),
        ),
        "clicked" => with(
            sent,
            json!({"click": {"ipAddress": "203.0.113.10", "link": "https://example.com",
                "timestamp": now, "userAgent": agent}}),
        ),
        "failed" => with(base, json!({"failed": {"reason": "reached_daily_quota"}})),
        "suppressed" => with(
            base,
            json!({"suppressed": {
                "type": "OnAccountSuppressionList",
                "reason": "previous_bounce",
                "message": "Flare did not send to this address because it is on your suppression list.",
                "diagnosticCode": [],
            }}),
        ),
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
        "capabilities": {"sending": "enabled", "receiving": "disabled"},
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
        "id": id(),
        "email": "ada@example.org",
        "origin": "bounce",
        "source_id": id(),
        "created_at": iso(Utc::now()),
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

    #[test]
    fn every_known_event_has_a_sample() {
        for kind in kinds() {
            assert!(sample(kind).is_some_and(|data| data.is_object()), "{kind}");
        }
        assert!(sample("email.unknown").is_none());
        assert!(sample("nothing").is_none());
    }
}
