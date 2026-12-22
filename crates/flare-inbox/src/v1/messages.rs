use crate::{
    input::{Segments, like},
    limits::Limits,
    received::{self, Content},
};
use axum::{
    Json,
    body::Body,
    extract::State,
    http::{HeaderValue, header},
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use bytes::Bytes;
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Principal, Result,
    db::Tx,
    v1::{Id, Numbered, NumberedQuery, Params, bad_request},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::QueryBuilder;
use uuid::Uuid;

const DEFAULT_LIMIT: i64 = 50;
const MAX_SEARCH: usize = 200;
const MAX_FILENAME: usize = 180;

#[derive(Serialize, sqlx::FromRow)]
pub struct Listed {
    id: Uuid,
    domain_id: Uuid,
    mail_from: String,
    rcpt_to: String,
    subject: Option<String>,
    status: String,
    size: i32,
    error: Option<String>,
    created_at: DateTime<Utc>,
}

#[derive(Deserialize)]
pub struct Filter {
    domain_id: Option<Uuid>,
    inbox_id: Option<Uuid>,
    q: Option<String>,
}

#[derive(Serialize)]
pub struct Listing {
    data: Vec<Listed>,
}

pub async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<NumberedQuery>,
    Params(filter): Params<Filter>,
) -> Result<Json<Listing>> {
    let page = Numbered::try_from(NumberedQuery {
        limit: query.limit.or(Some(DEFAULT_LIMIT)),
        ..query
    })?;
    let mut query = QueryBuilder::new(
        "select id, domain_id, mail_from, rcpt_to, subject, status, size, error, created_at
         from inbound_messages where true",
    );
    for domain_id in [principal.domain_id, filter.domain_id]
        .into_iter()
        .flatten()
    {
        query.push(" and domain_id = ").push_bind(domain_id);
    }
    if let Some(inbox_id) = filter.inbox_id {
        query
            .push(" and id in (select e.id from inbox_emails e where e.inbox_id = ")
            .push_bind(inbox_id)
            .push(")");
    }
    if let Some(text) = filter.q.as_deref().map(str::trim).filter(|q| !q.is_empty()) {
        if text.chars().count() > MAX_SEARCH {
            return Err(bad_request(ApiError::validation(format!(
                "The `q` can have at most {MAX_SEARCH} characters."
            ))));
        }
        query
            .push(" and concat_ws(E'\\n', subject, mail_from, sender_address, sender_name, rcpt_to) ilike ")
            .push_bind(like(text));
    }
    query
        .push(" order by created_at desc, id limit ")
        .push_bind(page.limit)
        .push(" offset ")
        .push_bind(page.offset());
    let mut tx = app.tenant(principal.tenant).await?;
    let data = query.build_query_as().fetch_all(&mut *tx).await?;
    Ok(Json(Listing { data }))
}

#[derive(sqlx::FromRow)]
struct Keys {
    raw_key: String,
    body_key: Option<String>,
}

fn unknown() -> ApiError {
    ApiError::not_found("Inbound message")
}

async fn keys(tx: &mut Tx, principal: &Principal, id: Uuid) -> Result<Keys> {
    sqlx::query_as(
        "select raw_key, body_key from inbound_messages where id = $1 and ($2::uuid is null or domain_id = $2)",
    )
    .bind(id)
    .bind(principal.domain_id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(unknown)
}

#[derive(Serialize, sqlx::FromRow)]
struct Attachment {
    id: Uuid,
    filename: String,
    content_type: String,
    size: i32,
    content_id: Option<String>,
}

#[derive(Serialize, sqlx::FromRow)]
struct Attempt {
    ordinal: i32,
    status: String,
    error: Option<String>,
    created_at: DateTime<Utc>,
}

#[derive(Serialize, sqlx::FromRow)]
struct Forward {
    id: Uuid,
    rule_id: Uuid,
    status: String,
    message_id: Option<Uuid>,
    error: Option<String>,
}

pub async fn retrieve(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let mut message: Value = sqlx::query_scalar(
        "select to_jsonb(shown) from (
            select id, org_id, environment_id, domain_id, postal_id, mail_from, rcpt_to, size, status, subject,
                headers, error, attempts, next_attempt_at, created_at, parsed_at, sender_address, sender_name,
                to_addresses, cc_addresses, reply_to_addresses, received_for, message_id, reference_ids, remote_ip,
                helo, authentication, spam, automated, simulated
            from inbound_messages where id = $1 and ($2::uuid is null or domain_id = $2)
         ) shown",
    )
    .bind(id)
    .bind(principal.domain_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(unknown)?;
    let attachments: Vec<Attachment> = sqlx::query_as(
        "select id, filename, content_type, size, content_id from inbound_attachments
         where inbound_id = $1 order by created_at, id",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let attempts: Vec<Attempt> = sqlx::query_as(
        "select ordinal, status, error, created_at from inbound_attempts where inbound_id = $1 order by ordinal",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let forwards: Vec<Forward> = sqlx::query_as(
        "select id, rule_id, status, message_id, error from inbound_forwards where inbound_id = $1 order by created_at, id",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    message["attachments"] = json!(attachments);
    message["attempts"] = json!(attempts);
    message["forwards"] = json!(forwards);
    Ok(Json(message))
}

pub async fn body(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Content>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let keys = keys(&mut tx, &principal, id).await?;
    tx.commit().await?;
    let Some(key) = keys.body_key else {
        return Err(ApiError::conflict(
            "not_parsed",
            "Inbound message has not been parsed",
        ));
    };
    Ok(Json(received::content(&app, Some(&key)).await?))
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Format {
    Binary,
    Json,
}

#[derive(Deserialize)]
pub struct Shape {
    format: Option<Format>,
}

struct File {
    filename: String,
    content_type: String,
    content: Bytes,
}

pub async fn raw(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Params(shape): Params<Shape>,
) -> Result<Response> {
    let mut tx = app.tenant(principal.tenant).await?;
    let keys = keys(&mut tx, &principal, id).await?;
    tx.commit().await?;
    let limit = Limits::load(&app.config).message_bytes;
    Ok(answer(
        File {
            filename: format!("{id}.eml"),
            content_type: "message/rfc822".into(),
            content: app.store.get(&keys.raw_key, limit).await?,
        },
        shape.format,
    ))
}

pub async fn attachment(
    State(app): State<App>,
    principal: Principal,
    segments: Result<Segments<(Uuid, Uuid)>>,
    Params(shape): Params<Shape>,
) -> Result<Response> {
    let Segments((id, attachment_id)) = segments.map_err(bad_request)?;
    let mut tx = app.tenant(principal.tenant).await?;
    keys(&mut tx, &principal, id).await?;
    let found: Option<(String, String, String)> = sqlx::query_as(
        "select filename, content_type, object_key from inbound_attachments where id = $1 and inbound_id = $2",
    )
    .bind(attachment_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;
    let (filename, content_type, key) = found.ok_or_else(|| ApiError::not_found("Attachment"))?;
    let limit = Limits::load(&app.config).attachment_bytes;
    Ok(answer(
        File {
            filename,
            content_type,
            content: app.store.get(&key, limit).await?,
        },
        shape.format,
    ))
}

fn answer(file: File, format: Option<Format>) -> Response {
    if format != Some(Format::Binary) {
        return Json(json!({
            "filename": file.filename,
            "content_type": file.content_type,
            "content": STANDARD.encode(&file.content),
        }))
        .into_response();
    }
    let mut response = Response::new(Body::from(file.content));
    let headers = response.headers_mut();
    let content_type = Some(file.content_type)
        .filter(|value| is_media_type(value))
        .and_then(|value| HeaderValue::from_str(&value).ok())
        .unwrap_or(HeaderValue::from_static("application/octet-stream"));
    headers.insert(header::CONTENT_TYPE, content_type);
    if let Ok(disposition) = HeaderValue::from_str(&disposition(&file.filename)) {
        headers.insert(header::CONTENT_DISPOSITION, disposition);
    }
    for (name, value) in [
        (header::CACHE_CONTROL, "no-store"),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    response
}

fn is_media_type(value: &str) -> bool {
    let token = |part: &str| {
        !part.is_empty()
            && part
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"!#$&^_.+-".contains(&byte))
    };
    value
        .split_once('/')
        .is_some_and(|(kind, subtype)| token(kind) && token(subtype))
}

fn is_invisible(character: char) -> bool {
    character.is_control()
        || matches!(character, '\u{ad}' | '\u{61c}' | '\u{180e}' | '\u{feff}' | '\u{200b}'..='\u{200f}'
            | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}')
}

fn disposition(filename: &str) -> String {
    let mut name: String = filename
        .chars()
        .take(MAX_FILENAME)
        .map(|character| match character {
            '\\' | '/' => '_',
            character if is_invisible(character) => '_',
            character => character,
        })
        .collect();
    if name.is_empty() {
        name.push_str("attachment");
    }
    let ascii: String = name
        .chars()
        .map(|character| match character {
            '"' | '\\' => '_',
            ' '..='~' => character,
            _ => '_',
        })
        .collect();
    let encoded: String = name
        .bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                char::from(byte).to_string()
            }
            byte => format!("%{byte:02X}"),
        })
        .collect();
    format!("attachment; filename=\"{ascii}\"; filename*=UTF-8''{encoded}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_cannot_break_out_of_the_header() {
        assert_eq!(
            disposition("../a\"b\r\n\u{202e}é.txt"),
            "attachment; filename=\".._a_b____.txt\"; filename*=UTF-8''.._a%22b___%C3%A9.txt"
        );
        assert_eq!(
            disposition(""),
            "attachment; filename=\"attachment\"; filename*=UTF-8''attachment"
        );
    }

    #[test]
    fn only_plain_media_types_are_repeated() {
        assert!(is_media_type("image/svg+xml"));
        for value in ["text/html; charset=utf-8", "text", "text/", "a/b/c", ""] {
            assert!(!is_media_type(value), "{value}");
        }
    }
}
