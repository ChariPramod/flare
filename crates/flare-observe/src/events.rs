use crate::samples;
use chrono::{DateTime, SecondsFormat, Utc};
use flare_core::{ApiError, Result, db::Tx};
use flare_mail::address::Mailbox;
use serde_json::{Map, Value, json};
use sqlx::{Postgres, QueryBuilder};
use std::collections::HashMap;
use uuid::Uuid;

const SENT: &[&str] = &[
    "email.sent",
    "email.delivered",
    "email.delivery_delayed",
    "email.bounced",
    "email.complained",
    "email.opened",
    "email.clicked",
];
const MAX_FILTERS: usize = 100;

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct OutboxRow {
    pub id: Uuid,
    #[sqlx(rename = "type")]
    pub kind: String,
    pub data: Value,
    pub created_at: DateTime<Utc>,
    pub target_endpoint_id: Option<Uuid>,
    #[sqlx(default)]
    pub actor: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Event {
    pub id: Uuid,
    pub kind: String,
    pub data: Value,
    pub created_at: DateTime<Utc>,
    pub target_endpoint_id: Option<Uuid>,
    pub domain_id: Option<Uuid>,
    pub tags: Map<String, Value>,
    pub actor: Option<String>,
}

#[derive(sqlx::FromRow)]
struct Message {
    id: Uuid,
    domain_id: Uuid,
    created_at: DateTime<Utc>,
    sender: Option<String>,
    recipients: Option<Value>,
    subject: Option<String>,
    broadcast_id: Option<Uuid>,
    template_id: Option<Uuid>,
    tags: Option<Value>,
}

pub fn iso(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn matches(filters: &[String], kind: &str) -> bool {
    filters.iter().any(|filter| {
        filter == "*"
            || filter == kind
            || filter
                .strip_suffix('*')
                .is_some_and(|prefix| prefix.ends_with('.') && kind.starts_with(prefix))
    })
}

pub fn valid_filter(filter: &str) -> bool {
    let word = |part: &str| {
        !part.is_empty()
            && part
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte == b'_')
    };
    if filter == "*" {
        return true;
    }
    let parts: Vec<&str> = filter.split('.').collect();
    parts.len() >= 2
        && parts.iter().enumerate().all(|(index, part)| {
            word(part) || (index > 0 && index == parts.len() - 1 && *part == "*")
        })
}

pub fn check_filters(filters: &[String]) -> Result<()> {
    if filters.is_empty() || filters.len() > MAX_FILTERS {
        return Err(ApiError::validation(format!(
            "The `events` field needs between 1 and {MAX_FILTERS} event types."
        ))
        .hint("Use `email.delivered`, a group such as `email.*`, or `*` for everything."));
    }
    match filters.iter().find(|filter| !valid_filter(filter)) {
        Some(filter) => Err(
            ApiError::validation(format!("`{filter}` is not a valid event type."))
                .hint("Use `email.delivered`, a group such as `email.*`, or `*` for everything."),
        ),
        None => Ok(()),
    }
}

pub fn unknown_filters(filters: &[String]) -> Vec<String> {
    filters
        .iter()
        .filter(|filter| !samples::kinds().any(|kind| matches(std::slice::from_ref(filter), kind)))
        .map(|filter| {
            format!("Flare has no built-in event that matches `{filter}`. Check the spelling.")
        })
        .collect()
}

pub fn push_filters(query: &mut QueryBuilder<Postgres>, column: &'static str, filters: &[String]) {
    if filters.is_empty() || filters.iter().any(|filter| filter == "*") {
        return;
    }
    query.push(" and (false");
    for filter in filters {
        query.push(" or ");
        match filter.strip_suffix('*') {
            Some(prefix) => {
                query
                    .push("starts_with(")
                    .push(column)
                    .push(", ")
                    .push_bind(prefix.to_owned())
                    .push(")");
            }
            None => {
                query.push(column).push(" = ").push_bind(filter.clone());
            }
        }
    }
    query.push(")");
}

impl Event {
    pub fn payload(&self) -> Value {
        json!({
            "id": self.id,
            "type": self.kind,
            "created_at": iso(self.created_at),
            "data": self.data,
        })
    }
}

fn data_id(row: &OutboxRow, field: &str) -> Option<Uuid> {
    row.data.get(field)?.as_str()?.parse().ok()
}

fn is_outgoing(row: &OutboxRow) -> bool {
    row.kind.starts_with("email.") && row.kind != "email.received"
}

pub async fn enrich(tx: &mut Tx, rows: Vec<OutboxRow>) -> sqlx::Result<Vec<Event>> {
    let messages = messages(tx, &rows).await?;
    let received = received_domains(tx, &rows).await?;
    let reasons = suppression_reasons(tx, &rows).await?;
    Ok(rows
        .into_iter()
        .map(|row| {
            let message = data_id(&row, "email_id")
                .filter(|_| is_outgoing(&row))
                .and_then(|id| messages.get(&id));
            let domain_id = match message {
                Some(message) => Some(message.domain_id),
                None if row.kind.starts_with("domain.") => data_id(&row, "id"),
                None => data_id(&row, "domain_id").or_else(|| {
                    data_id(&row, "email_id").and_then(|id| received.get(&id).copied())
                }),
            };
            let tags = message
                .and_then(|message| message.tags.as_ref())
                .map(tag_map)
                .unwrap_or_default();
            let data = match message {
                Some(message) => email_data(&row, message, &tags, &reasons),
                None => row.data,
            };
            Event {
                id: row.id,
                kind: row.kind,
                data,
                created_at: row.created_at,
                target_endpoint_id: row.target_endpoint_id,
                domain_id,
                tags,
                actor: row.actor,
            }
        })
        .collect())
}

async fn messages(tx: &mut Tx, rows: &[OutboxRow]) -> sqlx::Result<HashMap<Uuid, Message>> {
    let ids: Vec<Uuid> = rows
        .iter()
        .filter(|row| is_outgoing(row))
        .filter_map(|row| data_id(row, "email_id"))
        .collect();
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let messages: Vec<Message> = sqlx::query_as(
        "select id, domain_id, created_at, request->>'from' as sender, request->'to' as recipients,
            coalesce(subject, request->>'subject') as subject, broadcast_id, template_id,
            request->'tags' as tags
         from messages where id = any($1)",
    )
    .bind(&ids)
    .fetch_all(&mut **tx)
    .await?;
    Ok(messages
        .into_iter()
        .map(|message| (message.id, message))
        .collect())
}

async fn received_domains(tx: &mut Tx, rows: &[OutboxRow]) -> sqlx::Result<HashMap<Uuid, Uuid>> {
    let ids: Vec<Uuid> = rows
        .iter()
        .filter(|row| !is_outgoing(row))
        .filter_map(|row| data_id(row, "email_id"))
        .collect();
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let domains: Vec<(Uuid, Uuid)> =
        sqlx::query_as("select id, domain_id from inbound_messages where id = any($1)")
            .bind(&ids)
            .fetch_all(&mut **tx)
            .await?;
    Ok(domains.into_iter().collect())
}

async fn suppression_reasons(
    tx: &mut Tx,
    rows: &[OutboxRow],
) -> sqlx::Result<HashMap<String, String>> {
    let addresses: Vec<&str> = rows
        .iter()
        .filter(|row| row.kind == "email.suppressed")
        .filter_map(|row| row.data.get("recipient")?.as_str())
        .collect();
    if addresses.is_empty() {
        return Ok(HashMap::new());
    }
    let reasons: Vec<(String, String)> =
        sqlx::query_as("select address, reason from suppressions where address = any($1)")
            .bind(&addresses)
            .fetch_all(&mut **tx)
            .await?;
    Ok(reasons.into_iter().collect())
}

fn tag_map(tags: &Value) -> Map<String, Value> {
    tags.as_array()
        .into_iter()
        .flatten()
        .filter_map(|tag| {
            Some((
                tag.get("name")?.as_str()?.to_owned(),
                tag.get("value")?.clone(),
            ))
        })
        .collect()
}

fn email_data(
    row: &OutboxRow,
    message: &Message,
    tags: &Map<String, Value>,
    reasons: &HashMap<String, String>,
) -> Value {
    let recipient = row.data.get("recipient").and_then(Value::as_str);
    let mut data = Map::new();
    data.insert("email_id".into(), json!(message.id));
    data.insert("created_at".into(), iso(message.created_at).into());
    data.insert("from".into(), json!(message.sender));
    data.insert(
        "to".into(),
        match recipient {
            Some(recipient) => json!([recipient]),
            None => message.recipients.clone().unwrap_or_else(|| json!([])),
        },
    );
    data.insert("subject".into(), json!(message.subject));
    if SENT.contains(&row.kind.as_str())
        && let Some(sender) = message.sender.as_deref()
        && let Ok(sender) = Mailbox::parse(sender)
    {
        let id = format!("<{}@{}>", message.id, sender.domain());
        data.insert("message_id".into(), id.into());
    }
    if let Some(id) = message.broadcast_id {
        data.insert("broadcast_id".into(), json!(id));
    }
    if let Some(id) = message.template_id {
        data.insert("template_id".into(), json!(id));
    }
    if !tags.is_empty() {
        data.insert("tags".into(), Value::Object(tags.clone()));
    }
    let reason = recipient
        .and_then(|recipient| reasons.get(recipient))
        .map(String::as_str);
    if let Some((name, detail)) = detail(row, reason) {
        data.insert(name.into(), detail);
    }
    Value::Object(data)
}

pub fn sample_email(kind: &str, data: Value) -> Value {
    let now = Utc::now();
    let row = OutboxRow {
        id: Uuid::new_v4(),
        kind: kind.to_owned(),
        data,
        created_at: now,
        target_endpoint_id: None,
        actor: None,
    };
    let message = Message {
        id: Uuid::new_v4(),
        domain_id: Uuid::new_v4(),
        created_at: now,
        sender: Some("Acme <onboarding@example.com>".into()),
        recipients: None,
        subject: Some("Sending this example".into()),
        broadcast_id: Some(Uuid::new_v4()),
        template_id: Some(Uuid::new_v4()),
        tags: None,
    };
    let tags = Map::from_iter([("category".to_owned(), "confirm_email".into())]);
    email_data(&row, &message, &tags, &HashMap::new())
}

struct Details<'a>(&'a Value, &'a Value);

impl Details<'_> {
    fn get(&self, names: &[&str]) -> Option<&Value> {
        [self.0, self.1]
            .into_iter()
            .flat_map(|source| names.iter().filter_map(move |name| source.get(name)))
            .find(|value| !value.is_null())
    }

    fn text(&self, names: &[&str]) -> Option<&str> {
        self.get(names).and_then(Value::as_str)
    }

    fn diagnostics(&self) -> Value {
        match self.get(&["diagnosticCode", "diagnostic"]) {
            Some(Value::Array(codes)) => json!(codes),
            Some(Value::String(code)) => json!([code]),
            _ => json!([]),
        }
    }
}

fn detail(row: &OutboxRow, suppression: Option<&str>) -> Option<(&'static str, Value)> {
    let name = match row.kind.as_str() {
        "email.bounced" => "bounce",
        "email.clicked" => "click",
        "email.opened" => "open",
        "email.failed" => "failed",
        "email.suppressed" => "suppressed",
        "email.delivery_delayed" => "delay",
        _ => return None,
    };
    let details = Details(row.data.get(name).unwrap_or(&Value::Null), &row.data);
    let value = match name {
        "bounce" => bounce(&details),
        "click" | "open" => visit(&details, name == "click", row.created_at),
        "failed" => json!({
            "reason": details.text(&["reason", "error", "diagnostic"]).unwrap_or("unknown"),
        }),
        "suppressed" => suppressed(&details, suppression),
        _ => json!({
            "message": details.text(&["message", "diagnostic", "error", "reason"])
                .unwrap_or("The receiving server asked us to try again later."),
            "diagnosticCode": details.diagnostics(),
        }),
    };
    Some((name, value))
}

pub fn bounce_type(classification: Option<&str>) -> &'static str {
    match classification {
        Some("hard_bounce" | "hard" | "Permanent") => "Permanent",
        Some("soft_bounce" | "soft" | "transient" | "Transient") => "Transient",
        _ => "Undetermined",
    }
}

fn bounce_subtype(details: &Details<'_>, kind: &str) -> String {
    let known = [
        "General",
        "NoEmail",
        "MailboxFull",
        "MessageTooLarge",
        "ContentRejected",
        "AttachmentRejected",
    ];
    if let Some(given) = details.text(&["subType", "sub_type", "reason"])
        && known.contains(&given)
    {
        return given.into();
    }
    let status = details.text(&["enhanced_status", "status"]).unwrap_or("");
    match status.split_once('.').map_or("", |(_, rest)| rest) {
        "2.2" => "MailboxFull",
        "2.3" | "3.4" => "MessageTooLarge",
        "6.0" | "7.1" => "ContentRejected",
        _ if kind == "Undetermined" => "Undetermined",
        _ => "General",
    }
    .into()
}

fn bounce(details: &Details<'_>) -> Value {
    let kind = bounce_type(details.text(&["type", "classification"]));
    json!({
        "type": kind,
        "subType": bounce_subtype(details, kind),
        "message": details.text(&["message", "diagnostic", "error"])
            .unwrap_or("The receiving server rejected the email."),
        "diagnosticCode": details.diagnostics(),
    })
}

fn visit(details: &Details<'_>, click: bool, created_at: DateTime<Utc>) -> Value {
    let mut visit = json!({
        "ipAddress": details.get(&["ipAddress", "ip_address", "ip"]),
        "userAgent": details.get(&["userAgent", "user_agent"]),
        "timestamp": details.text(&["timestamp"]).map_or_else(|| iso(created_at), str::to_owned),
    });
    if click {
        visit["link"] = json!(details.get(&["link", "url"]));
    }
    if let Some(automated) = details.get(&["automated", "machine", "likely_machine"]) {
        visit["automated"] = automated.clone();
    }
    visit
}

fn suppressed(details: &Details<'_>, stored: Option<&str>) -> Value {
    let mut suppressed = json!({
        "type": details.text(&["type"]).unwrap_or("OnAccountSuppressionList"),
        "message": details.text(&["message"]).unwrap_or(
            "Flare did not send to this address because it is on your suppression list or opted out. This does not count toward your bounce rate.",
        ),
        "diagnosticCode": details.diagnostics(),
    });
    let reason = match details.text(&["reason"]).or(stored) {
        Some("complaint" | "previous_complaint") => Some("previous_complaint"),
        Some("hard_bounce" | "soft_bounce" | "unknown_bounce" | "previous_bounce") => {
            Some("previous_bounce")
        }
        _ => None,
    };
    if let Some(reason) = reason {
        suppressed["reason"] = reason.into();
    }
    suppressed
}

#[cfg(test)]
mod tests {
    use super::*;

    fn filters(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_owned()).collect()
    }

    #[test]
    fn filters_match_exact_types_and_groups() {
        assert!(matches(&filters(&["*"]), "contact.created"));
        assert!(matches(&filters(&["email.*"]), "email.sent"));
        assert!(matches(
            &filters(&["inbox.thread.*"]),
            "inbox.thread.created"
        ));
        assert!(!matches(&filters(&["email.*"]), "emailing.sent"));
        assert!(!matches(&filters(&["email.sent"]), "email.sent_late"));
        for valid in [
            "*",
            "email.*",
            "contact.topics.updated",
            "email.delivery_delayed",
        ] {
            assert!(valid_filter(valid), "{valid}");
        }
        for invalid in [
            "",
            "email",
            "email.",
            "*.sent",
            "email.*.x",
            "Email.Sent",
            "email sent",
        ] {
            assert!(!valid_filter(invalid), "{invalid}");
        }
        assert_eq!(
            unknown_filters(&filters(&["email.delivered", "email.*"])).len(),
            0
        );
        assert_eq!(unknown_filters(&filters(&["email.delivred"])).len(), 1);
    }

    #[test]
    fn bounce_details_follow_the_resend_shape() {
        let row = OutboxRow {
            id: Uuid::new_v4(),
            kind: "email.bounced".into(),
            data: json!({"classification": "hard_bounce", "enhanced_status": "5.2.2",
                "diagnostic": "smtp; 552 5.2.2 mailbox full"}),
            created_at: Utc::now(),
            target_endpoint_id: None,
            actor: None,
        };
        let (name, bounce) = detail(&row, None).unwrap();
        assert_eq!(name, "bounce");
        assert_eq!(
            bounce,
            json!({"type": "Permanent", "subType": "MailboxFull",
                "message": "smtp; 552 5.2.2 mailbox full",
                "diagnosticCode": ["smtp; 552 5.2.2 mailbox full"]})
        );
    }
}
