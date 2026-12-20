use crate::prometheus;
use axum::{
    body::{Body, HttpBody, to_bytes},
    extract::{MatchedPath, Request, State},
    http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use bytes::Bytes;
use chrono::{DateTime, Utc};
use dashmap::DashMap;
use flare_core::{ApiError, App, Principal, redact::redact};
use serde_json::{Map, Value, json};
use sqlx::types::Json;
use std::{
    sync::{Arc, LazyLock},
    time::Instant,
};
use tokio::sync::{mpsc, oneshot};
use uuid::Uuid;

const REQUEST_ID: HeaderName = HeaderName::from_static("x-request-id");
const MAX_BODY: usize = 256 * 1024;
const MAX_USER_AGENT: usize = 512;
const QUEUE: usize = 4096;
const BATCH: usize = 100;
const HIDDEN: &[&str] = &[
    "html",
    "text",
    "react",
    "amp",
    "subject",
    "body",
    "raw",
    "headers",
    "variables",
    "path",
    "download_url",
    "snippet",
    "preview",
    "diff",
];

static WRITERS: LazyLock<DashMap<usize, mpsc::Sender<Message>>> = LazyLock::new(DashMap::new);

enum Message {
    Entry(Box<Entry>),
    Flush(oneshot::Sender<()>),
}

struct Entry {
    id: Uuid,
    principal: Principal,
    method: String,
    path: String,
    status: u16,
    latency_ms: i32,
    user_agent: Option<String>,
    request_body: Value,
    response_body: Value,
    created_at: DateTime<Utc>,
}

pub async fn log_requests(
    State(app): State<App>,
    mut request: Request,
    next: Next,
) -> Response {
    let started = Instant::now();
    let created_at = Utc::now();
    let id = request
        .headers()
        .get(&REQUEST_ID)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse().ok())
        .unwrap_or_else(Uuid::new_v4);
    let header = HeaderValue::from_str(&id.to_string()).ok();
    if let Some(value) = header.clone() {
        request.headers_mut().insert(REQUEST_ID, value);
    }
    let method = request.method().clone();
    let uri = request.uri().clone();
    let route = request
        .extensions()
        .get::<MatchedPath>()
        .map_or("unmatched", MatchedPath::as_str)
        .to_owned();
    let user_agent = request
        .headers()
        .get(header::USER_AGENT)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.chars().take(MAX_USER_AGENT).collect());
    let (request, sent) = match capture_request(request).await {
        Ok(captured) => captured,
        Err(error) => return error.into_response(),
    };
    let mut response = next.run(request).await;
    let latency = started.elapsed();
    prometheus::count_request(method.as_str(), &route, response.status().as_u16(), latency);
    if let Some(value) = header {
        response.headers_mut().insert(REQUEST_ID, value);
    }
    let principal = response.extensions().get::<Principal>().cloned();
    let Some(principal) = principal.filter(|_| !(method == Method::GET && route.starts_with("/logs")))
    else {
        return response;
    };
    let (response, received) = capture_response(response).await;
    let query: Map<String, Value> =
        url::form_urlencoded::parse(uri.query().unwrap_or("").as_bytes())
            .map(|(name, value)| (name.into_owned(), value.into_owned().into()))
            .collect();
    let entry = Entry {
        id,
        principal,
        method: method.to_string(),
        path: clean(&uri.path().into())
            .as_str()
            .unwrap_or_default()
            .to_owned(),
        status: response.status().as_u16(),
        latency_ms: i32::try_from(latency.as_millis()).unwrap_or(i32::MAX),
        user_agent,
        request_body: json!({"body": sent.stored(), "query": clean(&query.into())}),
        response_body: received.stored(),
        created_at,
    };
    if writer(&app)
        .try_send(Message::Entry(Box::new(entry)))
        .is_err()
    {
        prometheus::count_dropped_log();
    }
    response
}

enum Captured {
    Nothing,
    Skipped(&'static str),
    Json(Bytes),
}

impl Captured {
    fn stored(&self) -> Value {
        match self {
            Self::Nothing => Value::Null,
            Self::Skipped(reason) => (*reason).into(),
            Self::Json(bytes) => serde_json::from_slice(bytes)
                .map_or_else(|_| "[NOT STORED: not valid JSON]".into(), |value| clean(&value)),
        }
    }
}

fn is_json(headers: &HeaderMap) -> bool {
    headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.starts_with("application/json"))
}

async fn capture_request(request: Request) -> Result<(Request, Captured), ApiError> {
    let length = request.body().size_hint().exact();
    if length == Some(0) {
        return Ok((request, Captured::Nothing));
    }
    if !is_json(request.headers()) {
        return Ok((request, Captured::Skipped("[NOT STORED: not JSON]")));
    }
    if length.is_none_or(|length| length > MAX_BODY as u64) {
        return Ok((request, Captured::Skipped("[NOT STORED: too large]")));
    }
    let (parts, body) = request.into_parts();
    let bytes = to_bytes(body, MAX_BODY).await.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "validation_error",
            "The request body could not be read.",
        )
    })?;
    let request = Request::from_parts(parts, Body::from(bytes.clone()));
    Ok((request, Captured::Json(bytes)))
}

async fn capture_response(response: Response) -> (Response, Captured) {
    let length = response.body().size_hint().exact();
    if length == Some(0) {
        return (response, Captured::Nothing);
    }
    if !is_json(response.headers()) {
        return (response, Captured::Skipped("[NOT STORED: not JSON]"));
    }
    if length.is_none_or(|length| length > MAX_BODY as u64) {
        return (response, Captured::Skipped("[NOT STORED: too large]"));
    }
    let (parts, body) = response.into_parts();
    match to_bytes(body, MAX_BODY).await {
        Ok(bytes) => (
            Response::from_parts(parts, Body::from(bytes.clone())),
            Captured::Json(bytes),
        ),
        Err(error) => (
            ApiError::internal(error).into_response(),
            Captured::Nothing,
        ),
    }
}

fn hidden(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    HIDDEN.contains(&name.as_str())
        || ["_html", "_text", "_body"]
            .iter()
            .any(|ending| name.ends_with(ending))
}

fn conceal(value: &Value) -> Value {
    match value {
        Value::Null => Value::Null,
        Value::String(text) => format!("[NOT STORED: {} characters]", text.chars().count()).into(),
        _ => "[NOT STORED]".into(),
    }
}

fn without_content(value: &Value) -> Value {
    match value {
        Value::String(text) => text.replace('\0', "").into(),
        Value::Array(items) => items.iter().map(without_content).collect(),
        Value::Object(fields) => Value::Object(
            fields
                .iter()
                .map(|(name, value)| {
                    let value = match hidden(name) {
                        true => conceal(value),
                        false => without_content(value),
                    };
                    (name.replace('\0', ""), value)
                })
                .collect(),
        ),
        other => other.clone(),
    }
}

pub fn clean(value: &Value) -> Value {
    redact(&without_content(value))
}

fn writer(app: &App) -> mpsc::Sender<Message> {
    let key = Arc::as_ptr(&app.config) as usize;
    let mut writer = WRITERS.entry(key).or_insert_with(|| start(app));
    if writer.is_closed() {
        *writer = start(app);
    }
    writer.clone()
}

fn start(app: &App) -> mpsc::Sender<Message> {
    let (sender, receiver) = mpsc::channel(QUEUE);
    tokio::spawn(write(app.clone(), receiver));
    sender
}

async fn write(app: App, mut receiver: mpsc::Receiver<Message>) {
    let mut messages = Vec::with_capacity(BATCH);
    while receiver.recv_many(&mut messages, BATCH).await > 0 {
        let mut entries = Vec::new();
        let mut waiting = Vec::new();
        for message in messages.drain(..) {
            match message {
                Message::Entry(entry) => entries.push(*entry),
                Message::Flush(done) => waiting.push(done),
            }
        }
        if let Err(error) = store(&app, &entries).await {
            tracing::warn!(%error, count = entries.len(), "request logs were not stored");
            entries.iter().for_each(|_| prometheus::count_dropped_log());
        }
        for done in waiting {
            let _ = done.send(());
        }
    }
}

async fn store(app: &App, entries: &[Entry]) -> sqlx::Result<()> {
    if entries.is_empty() {
        return Ok(());
    }
    fn column<T>(entries: &[Entry], read: impl Fn(&Entry) -> T) -> Vec<T> {
        entries.iter().map(read).collect()
    }
    sqlx::query(
        "insert into request_logs(id, org_id, environment_id, key_id, actor_id, method, path, status,
            latency_ms, user_agent, request_body, response_body, created_at)
         select * from unnest($1::uuid[], $2::uuid[], $3::uuid[], $4::uuid[], $5::text[], $6::text[],
            $7::text[], $8::int[], $9::int[], $10::text[], $11::jsonb[], $12::jsonb[], $13::timestamptz[])
         on conflict (id) do nothing",
    )
    .bind(column(entries, |entry| entry.id))
    .bind(column(entries, |entry| entry.principal.tenant.org_id))
    .bind(column(entries, |entry| entry.principal.tenant.environment_id))
    .bind(column(entries, |entry| entry.principal.key_id()))
    .bind(column(entries, |entry| entry.principal.actor_id().to_string()))
    .bind(column(entries, |entry| entry.method.clone()))
    .bind(column(entries, |entry| entry.path.clone()))
    .bind(column(entries, |entry| i32::from(entry.status)))
    .bind(column(entries, |entry| entry.latency_ms))
    .bind(column(entries, |entry| entry.user_agent.clone()))
    .bind(column(entries, |entry| Json(entry.request_body.clone())))
    .bind(column(entries, |entry| Json(entry.response_body.clone())))
    .bind(column(entries, |entry| entry.created_at))
    .execute(&app.db)
    .await?;
    Ok(())
}

pub async fn flush_request_logs(app: &App) {
    let (sender, done) = oneshot::channel();
    if writer(app).send(Message::Flush(sender)).await.is_ok() {
        let _ = done.await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn email_content_and_secrets_are_removed() {
        let stored = clean(&json!({
            "from": "a@example.com",
            "html": "<p>private\u{0}</p>",
            "text": null,
            "attachments": [{"filename": "a.pdf", "content": "aGk=", "path": "https://x.test/?sig=1"}],
            "data": [{"extracted_text": "private", "id": "a\u{0}b"}],
            "signing_secret": "whsec_aaaaaaaaaaaaaaaaaaaa",
        }));
        assert_eq!(
            stored,
            json!({
                "from": "a@example.com",
                "html": "[NOT STORED: 15 characters]",
                "text": null,
                "attachments": [{"filename": "a.pdf", "content": "[REDACTED]",
                    "path": "[NOT STORED: 21 characters]"}],
                "data": [{"extracted_text": "[NOT STORED: 7 characters]", "id": "ab"}],
                "signing_secret": "[REDACTED]",
            })
        );
    }
}
