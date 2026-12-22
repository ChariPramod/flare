use chrono::{DateTime, Utc};
use flare_core::{ApiError, Principal, Result, db::Tx};
use flare_mail::address::domain_of;
use serde::Serialize;
use serde_json::Value;
use sqlx::QueryBuilder;
use uuid::Uuid;

pub const SUMMARY: &str = "select messages.id, messages.domain_id, messages.envelope_from, messages.status, messages.last_event,
    messages.hold_reason, messages.created_at, messages.scheduled_at,
    coalesce(messages.subject, messages.request->>'subject') as subject,
    messages.request - '{html,text,attachments}'::text[] as request from messages where true";

#[derive(Debug, sqlx::FromRow)]
pub struct Row {
    pub id: Uuid,
    pub domain_id: Uuid,
    pub envelope_from: String,
    pub status: String,
    pub last_event: Option<String>,
    pub hold_reason: Option<String>,
    pub created_at: DateTime<Utc>,
    pub scheduled_at: DateTime<Utc>,
    pub subject: Option<String>,
    pub request: Value,
}

#[derive(Debug, Serialize)]
pub struct Summary {
    pub id: Uuid,
    pub message_id: String,
    pub from: String,
    pub to: Vec<String>,
    pub cc: Option<Vec<String>>,
    pub bcc: Option<Vec<String>>,
    pub reply_to: Option<Vec<String>>,
    pub subject: Option<String>,
    pub created_at: DateTime<Utc>,
    pub scheduled_at: Option<DateTime<Utc>>,
    pub last_event: String,
    pub status: String,
    pub hold_reason: Option<String>,
    #[serde(skip_serializing_if = "is_empty")]
    pub tags: Value,
}

fn is_empty(tags: &Value) -> bool {
    tags.as_array().is_none_or(Vec::is_empty)
}

pub fn addresses(request: &Value, field: &str) -> Vec<String> {
    match &request[field] {
        Value::String(address) => vec![address.clone()],
        Value::Array(addresses) => addresses
            .iter()
            .filter_map(|address| address.as_str().map(str::to_owned))
            .collect(),
        _ => Vec::new(),
    }
}

fn optional(request: &Value, field: &str) -> Option<Vec<String>> {
    Some(addresses(request, field)).filter(|addresses| !addresses.is_empty())
}

pub fn message_id(id: Uuid, envelope_from: &str) -> String {
    format!("<{id}@{}>", domain_of(envelope_from))
}

pub fn public_event<'a>(status: &'a str, last_event: Option<&'a str>) -> &'a str {
    match status {
        "canceled" | "failed" | "suppressed" | "bounced" | "complained" => status,
        "held" => "queued",
        _ => match last_event.unwrap_or(status) {
            "held" => "queued",
            event => event,
        },
    }
}

impl From<Row> for Summary {
    fn from(row: Row) -> Self {
        Self {
            id: row.id,
            message_id: message_id(row.id, &row.envelope_from),
            from: row.request["from"]
                .as_str()
                .unwrap_or(&row.envelope_from)
                .to_owned(),
            to: addresses(&row.request, "to"),
            cc: optional(&row.request, "cc"),
            bcc: optional(&row.request, "bcc"),
            reply_to: optional(&row.request, "reply_to"),
            subject: row.subject,
            created_at: row.created_at,
            scheduled_at: Some(row.scheduled_at).filter(|at| *at != row.created_at),
            last_event: public_event(&row.status, row.last_event.as_deref()).to_owned(),
            status: row.status,
            hold_reason: row.hold_reason,
            tags: row.request["tags"].clone(),
        }
    }
}

#[derive(Debug, sqlx::FromRow)]
pub struct Stored {
    #[sqlx(flatten)]
    pub row: Row,
    pub mime_key: Option<String>,
    pub error: Option<String>,
    pub traffic_class: Option<String>,
    pub sandbox: bool,
    pub size_bytes: Option<i32>,
    pub broadcast_id: Option<Uuid>,
    pub template_id: Option<Uuid>,
    pub topic_id: Option<Uuid>,
    pub updated_at: DateTime<Utc>,
    pub content_purged_at: Option<DateTime<Utc>>,
}

const STORED: &str = "select messages.id, messages.domain_id, messages.envelope_from, messages.status, messages.last_event,
    messages.created_at, messages.scheduled_at, coalesce(messages.subject, messages.request->>'subject') as subject,
    messages.request, messages.mime_key, messages.error, messages.hold_reason, messages.traffic_class, messages.sandbox,
    messages.size_bytes, messages.broadcast_id, messages.template_id, messages.audience_topic_id as topic_id,
    messages.updated_at, messages.content_purged_at
 from messages where messages.id = ";

pub async fn find<'c, E>(connection: E, id: Uuid) -> sqlx::Result<Option<Stored>>
where
    E: sqlx::PgExecutor<'c>,
{
    QueryBuilder::new(STORED)
        .push_bind(id)
        .build_query_as()
        .fetch_optional(connection)
        .await
}

pub async fn load(tx: &mut Tx, principal: &Principal, id: Uuid) -> Result<Stored> {
    find(&mut **tx, id)
        .await?
        .filter(|email| {
            principal
                .domain_id
                .is_none_or(|scoped| scoped == email.row.domain_id)
        })
        .ok_or_else(|| ApiError::not_found("Email"))
}
