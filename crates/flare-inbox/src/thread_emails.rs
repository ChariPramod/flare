use crate::{
    inboxes,
    input::Segments,
    received::{self, Content},
    threads::unknown_thread,
};
use axum::{Json, extract::State, http::StatusCode};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Listing, Page, Params, Principal, Result,
    db::Tx,
    page::{Cursor, PageQuery},
};
use flare_delivery::events::public_event;
use futures::{StreamExt, TryStreamExt, stream};
use serde::Serialize;
use serde_json::{Value, json};
use sqlx::QueryBuilder;
use uuid::Uuid;

const PARALLEL_READS: usize = 8;
const MAX_PAGE_BYTES: i64 = 10 * 1024 * 1024;

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct Email {
    pub inbox_id: Uuid,
    pub id: Uuid,
    pub thread_id: Uuid,
    pub direction: String,
    pub sender: String,
    pub to_addresses: Vec<String>,
    pub cc_addresses: Vec<String>,
    pub bcc_addresses: Vec<String>,
    pub reply_to_addresses: Vec<String>,
    pub subject: Option<String>,
    pub message_id: Option<String>,
    pub read: bool,
    pub received_at: DateTime<Utc>,
}

const COLUMNS: &str = "select inbox_id, id, thread_id, direction, sender, to_addresses, cc_addresses,
    bcc_addresses, reply_to_addresses, subject, message_id, read, received_at from inbox_emails where true";

#[derive(Clone, Debug, Serialize)]
pub struct File {
    id: Uuid,
    filename: Option<String>,
    size: Option<i64>,
}

pub struct Source {
    pub content: Body,
    pub files: Vec<File>,
    pub last_event: Option<String>,
}

pub enum Body {
    Received(Option<String>),
    Sent(Content),
}

impl Email {
    pub fn is_inbound(&self) -> bool {
        self.direction == "inbound"
    }

    pub fn view(&self, files: &[File]) -> Value {
        json!({
            "id": self.id,
            "direction": self.direction,
            "from": self.sender,
            "to": self.to_addresses,
            "cc": self.cc_addresses,
            "bcc": self.bcc_addresses,
            "reply_to": self.reply_to_addresses,
            "subject": self.subject,
            "message_id": self.message_id,
            "attachments": files,
            "read": self.read,
            "received_at": self.received_at,
        })
    }
}

fn attachment_id(email: Uuid, index: usize) -> Uuid {
    let mut bytes = *email.as_bytes();
    for (byte, offset) in bytes[8..].iter_mut().zip((index as u64 + 1).to_be_bytes()) {
        *byte = byte.wrapping_add(offset);
    }
    Uuid::from_bytes(bytes)
}

pub async fn source(tx: &mut Tx, email: &Email) -> sqlx::Result<Source> {
    if email.is_inbound() {
        let body_key: Option<String> =
            sqlx::query_scalar("select body_key from inbound_messages where id = $1")
                .bind(email.id)
                .fetch_optional(&mut **tx)
                .await?
                .flatten();
        let files = received::attachments(tx, &[email.id]).await?;
        return Ok(Source {
            content: Body::Received(body_key),
            files: files
                .into_iter()
                .map(|file| File {
                    id: file.id,
                    filename: Some(file.filename),
                    size: Some(i64::from(file.size)),
                })
                .collect(),
            last_event: None,
        });
    }
    let sent: Option<(Value, String, Option<String>)> =
        sqlx::query_as("select request, status, last_event from messages where id = $1")
            .bind(email.id)
            .fetch_optional(&mut **tx)
            .await?;
    let last_event = sent
        .as_ref()
        .map(|(_, status, last_event)| public_event(status, last_event.as_deref()).to_owned());
    let request = sent.map(|(request, ..)| request).unwrap_or_default();
    let text = |field: &str| request[field].as_str().unwrap_or_default().to_owned();
    Ok(Source {
        content: Body::Sent(Content {
            html: text("html"),
            text: text("text"),
            reply_to: Vec::new(),
        }),
        files: request["attachments"]
            .as_array()
            .into_iter()
            .flatten()
            .enumerate()
            .map(|(index, file)| File {
                id: attachment_id(email.id, index),
                filename: file["filename"].as_str().map(str::to_owned),
                size: file["size"].as_i64(),
            })
            .collect(),
        last_event,
    })
}

pub async fn describe(tx: &mut Tx, email: &Email) -> sqlx::Result<Value> {
    Ok(email.view(&source(tx, email).await?.files))
}

pub async fn content(app: &App, body: Body) -> Result<Content> {
    match body {
        Body::Received(key) => received::content(app, key.as_deref()).await,
        Body::Sent(content) => Ok(content),
    }
}

pub async fn full(app: &App, email: Email, source: Source) -> Result<Value> {
    let content = content(app, source.content).await?;
    let mut view = email.view(&source.files);
    view["email_id"] = json!(source.last_event.as_ref().map(|_| email.id));
    view["last_event"] = source.last_event.into();
    view["html"] = content.html().into();
    view["text"] = content.text().into();
    view["reply_text"] = content.reply_text().into();
    Ok(view)
}

pub async fn find(tx: &mut Tx, inbox_id: Uuid, thread_id: Uuid, id: Uuid) -> Result<Email> {
    let mut query = QueryBuilder::new(COLUMNS);
    query.push(" and inbox_id = ").push_bind(inbox_id);
    query.push(" and thread_id = ").push_bind(thread_id);
    query.push(" and id = ").push_bind(id);
    query
        .build_query_as()
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(unknown_email)
}

pub fn unknown_email() -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, "not_found", "Email not found.")
}

pub async fn list(
    State(app): State<App>,
    principal: Principal,
    Segments((inbox, thread)): Segments<(String, Uuid)>,
    Params(query): Params<PageQuery>,
) -> Result<Json<Listing<Value>>> {
    let page = Page::try_from(query)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    let known: bool = sqlx::query_scalar(
        "select exists(select 1 from inbox_threads where id = $1 and inbox_id = $2)",
    )
    .bind(thread)
    .bind(inbox.id)
    .fetch_one(&mut *tx)
    .await?;
    if !known {
        return Err(unknown_thread());
    }
    let mut query = QueryBuilder::new(COLUMNS);
    query.push(" and thread_id = ").push_bind(thread);
    let (comparison, direction, cursor) = match page.cursor {
        Cursor::Start => (">", "asc", None),
        Cursor::After(id) => (">", "asc", Some(id)),
        Cursor::Before(id) => ("<", "desc", Some(id)),
    };
    if let Some(id) = cursor {
        let at = find(&mut tx, inbox.id, thread, id).await?.received_at;
        query.push(" and (received_at, id) ").push(comparison);
        query.push(" (").push_bind(at).push(", ").push_bind(id);
        query.push(")");
    }
    query.push(" order by received_at ").push(direction);
    query.push(", id ").push(direction);
    query.push(" limit ").push_bind(page.limit + 1);
    let mut rows: Vec<Email> = query.build_query_as().fetch_all(&mut *tx).await?;
    let fitting = fitting(&mut tx, &rows).await?;
    let cut = fitting < rows.len();
    rows.truncate(fitting);
    let Listing {
        object,
        has_more,
        data,
    } = page.finish(rows);
    let has_more = has_more || cut;
    let mut emails = Vec::with_capacity(data.len());
    for email in data {
        let source = source(&mut tx, &email).await?;
        emails.push((email, source));
    }
    tx.commit().await?;
    let data = stream::iter(emails)
        .map(|(email, source)| full(&app, email, source))
        .buffered(PARALLEL_READS)
        .try_collect()
        .await?;
    Ok(Json(Listing {
        object,
        has_more,
        data,
    }))
}

async fn fitting(tx: &mut Tx, emails: &[Email]) -> sqlx::Result<usize> {
    let ids: Vec<Uuid> = emails.iter().map(|email| email.id).collect();
    let count: i64 = sqlx::query_scalar(
        "select count(*) from (
            select sum(coalesce(received.size - (select coalesce(sum(a.size), 0) from inbound_attachments a
                        where a.inbound_id = received.id),
                    coalesce(octet_length(sent.request->>'html'), 0)
                        + coalesce(octet_length(sent.request->>'text'), 0)))
                    over (order by page.position) as total, page.position
            from unnest($1::uuid[]) with ordinality as page(id, position)
            left join inbound_messages received on received.id = page.id
            left join messages sent on sent.id = page.id
         ) sizes where total <= $2 or position = 1",
    )
    .bind(&ids)
    .bind(MAX_PAGE_BYTES)
    .fetch_one(&mut **tx)
    .await?;
    Ok(count as usize)
}

pub async fn get(
    State(app): State<App>,
    principal: Principal,
    Segments((inbox, thread, id)): Segments<(String, Uuid, Uuid)>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    let email = find(&mut tx, inbox.id, thread, id).await?;
    let source = source(&mut tx, &email).await?;
    tx.commit().await?;
    Ok(Json(full(&app, email, source).await?))
}
