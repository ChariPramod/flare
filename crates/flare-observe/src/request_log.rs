use crate::{privacy, prometheus};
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
use flare_core::{ApiError, App, Principal, auth::Staff, crypto::random_bytes, redact::redact};
use serde_json::{Map, Value, json};
use sqlx::types::Json;
use std::{
    sync::{Arc, LazyLock},
    time::Instant,
};
use tokio::sync::{mpsc, oneshot};
use uuid::Uuid;

const CLIENT_CLOSED: u16 = 499;
const REQUEST_ID: HeaderName = HeaderName::from_static("x-request-id");
const TRACE_PARENT: HeaderName = HeaderName::from_static("traceparent");
const MAX_BODY: usize = 256 * 1024;
const MAX_USER_AGENT: usize = 512;
const MAX_KEY: usize = 256;
const UNMATCHED: &str = "unmatched";
const QUEUE: usize = 4096;
const BATCH: usize = 100;
const CONTACT_BATCH: &str = "/contacts/batch";
const CONTACT_ERASE: &str = "/contacts/{contact}/erase";
const PRIVATE_IMPORT: &str = "[NOT STORED: contact import]";
const SWITCHED_OFF: &str = "[NOT STORED: switched off in the settings]";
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
    principal: Option<Principal>,
    actor_id: Option<Uuid>,
    trace_id: String,
    method: String,
    path: String,
    route: Option<String>,
    idempotency_key: Option<String>,
    status: u16,
    latency_ms: i32,
    user_agent: Option<String>,
    request_body: Value,
    response_body: Value,
    created_at: DateTime<Utc>,
}

struct Running {
    method: Method,
    route: String,
    started: Instant,
    status: u16,
}

impl Drop for Running {
    fn drop(&mut self) {
        let latency = self.started.elapsed();
        prometheus::count_request(self.method.as_str(), &self.route, self.status, latency);
    }
}

pub async fn log_requests(State(app): State<App>, mut request: Request, next: Next) -> Response {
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
    let trace = trace_parent(request.headers());
    let method = request.method().clone();
    let uri = request.uri().clone();
    let route = request
        .extensions()
        .get::<MatchedPath>()
        .map_or(UNMATCHED, MatchedPath::as_str)
        .to_owned();
    let user_agent = request
        .headers()
        .get(header::USER_AGENT)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.chars().take(MAX_USER_AGENT).collect());
    let idempotency_key = request
        .headers()
        .get("idempotency-key")
        .and_then(|value| value.to_str().ok())
        .filter(|value| value.len() <= MAX_KEY && clean(&(*value).into()) == **value)
        .map(str::to_owned);
    let private = route == CONTACT_BATCH;
    let (request, sent) = match capture_request(request).await {
        Ok((request, _)) if private => (request, Captured::Skipped(PRIVATE_IMPORT)),
        Ok(captured) => captured,
        Err(error) => return error.into_response(),
    };
    let mut running = Running {
        method: method.clone(),
        route: route.clone(),
        started,
        status: CLIENT_CLOSED,
    };
    let mut response = next.run(request).await;
    let status = response.status().as_u16();
    running.status = status;
    drop(running);
    let latency = started.elapsed();
    if let Some(value) = header {
        response.headers_mut().insert(REQUEST_ID, value);
    }
    if let Ok(value) = HeaderValue::from_str(&trace) {
        response.headers_mut().insert(TRACE_PARENT, value);
    }
    let compatible = route.starts_with("/v1/");
    let principal = response.extensions().get::<Principal>().cloned();
    let staff = response.extensions().get::<Staff>().map(|staff| staff.0);
    let reads_logs = method == Method::GET && route.starts_with("/logs");
    if !compatible && ((principal.is_none() && staff.is_none()) || reads_logs) {
        return response;
    }
    let (response, received) = match capture_response(response).await {
        (response, _) if private && !privacy::refused_unread(status) => {
            (response, Captured::Skipped(PRIVATE_IMPORT))
        }
        captured => captured,
    };
    let query: Map<String, Value> =
        url::form_urlencoded::parse(uri.query().unwrap_or("").as_bytes())
            .map(|(name, value)| (name.into_owned(), value.into_owned().into()))
            .collect();
    let (path, request_body, response_body) = if compatible {
        let request = json!({"body": sent.value(), "query": query});
        let (request, response) = privacy::bodies(
            uri.path(),
            status,
            &without_nul(&request),
            &without_nul(&received.value()),
        );
        (pattern(&route), request, response)
    } else {
        let path = match route.as_str() {
            CONTACT_ERASE => CONTACT_ERASE,
            _ => uri.path(),
        };
        let request = json!({"body": clean(&sent.value()), "query": clean(&query.into())});
        let path = clean(&path.into()).as_str().unwrap_or_default().to_owned();
        (path, request, clean(&received.value()))
    };
    let entry = Entry {
        id,
        actor_id: principal.as_ref().map(Principal::actor_id).or(staff),
        principal,
        trace_id: trace.split('-').nth(1).unwrap_or_default().to_owned(),
        method: method.to_string(),
        path,
        route: (!compatible && route != UNMATCHED).then_some(route),
        idempotency_key: idempotency_key.filter(|_| !compatible),
        status: response.status().as_u16(),
        latency_ms: i32::try_from(latency.as_millis()).unwrap_or(i32::MAX),
        user_agent,
        request_body,
        response_body,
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

fn pattern(route: &str) -> String {
    route
        .split('/')
        .map(|part| {
            match part
                .strip_prefix('{')
                .and_then(|part| part.strip_suffix('}'))
            {
                Some(name) => format!(":{}", name.trim_start_matches('*')),
                None => part.to_owned(),
            }
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn is_trace_parent(value: &str) -> bool {
    let hex = |part: &str, length: usize| {
        part.len() == length
            && part
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
            && part.bytes().any(|byte| byte != b'0')
    };
    match value.split('-').collect::<Vec<_>>().as_slice() {
        ["00", trace, span, "00" | "01"] => hex(trace, 32) && hex(span, 16),
        _ => false,
    }
}

fn trace_parent(headers: &HeaderMap) -> String {
    let given = headers
        .get(&TRACE_PARENT)
        .and_then(|value| value.to_str().ok())
        .filter(|value| is_trace_parent(value));
    match given {
        Some(value) => value.to_owned(),
        None => {
            let trace = u128::from_be_bytes(random_bytes()) | 1;
            let span = u64::from_be_bytes(random_bytes()) | 1;
            format!("00-{trace:032x}-{span:016x}-01")
        }
    }
}

enum Captured {
    Nothing,
    Skipped(&'static str),
    Json(Bytes),
}

impl Captured {
    fn value(&self) -> Value {
        match self {
            Self::Nothing => Value::Null,
            Self::Skipped(reason) => (*reason).into(),
            Self::Json(bytes) => serde_json::from_slice(bytes)
                .unwrap_or_else(|_| "[NOT STORED: not valid JSON]".into()),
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
        Err(error) => (ApiError::internal(error).into_response(), Captured::Nothing),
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

fn stored(value: &Value, conceals: fn(&str) -> bool) -> Value {
    match value {
        Value::String(text) => text.replace('\0', "").into(),
        Value::Array(items) => items.iter().map(|item| stored(item, conceals)).collect(),
        Value::Object(fields) => Value::Object(
            fields
                .iter()
                .map(|(name, value)| {
                    let value = match conceals(name) {
                        true => conceal(value),
                        false => stored(value, conceals),
                    };
                    (name.replace('\0', ""), value)
                })
                .collect(),
        ),
        other => other.clone(),
    }
}

fn without_nul(value: &Value) -> Value {
    stored(value, |_| false)
}

pub fn clean(value: &Value) -> Value {
    redact(&stored(value, hidden))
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
            latency_ms, user_agent, request_body, response_body, created_at, trace_id, route,
            idempotency_key)
         select l.id, l.org_id, l.environment_id, l.key_id, l.actor_id, l.method, l.path, l.status,
            l.latency_ms, l.user_agent,
            case when s.log_bodies is false and l.request_body ? 'body' and l.request_body->'body' <> 'null'
                then jsonb_set(l.request_body, '{body}', $17) else l.request_body end,
            case when s.log_bodies is false and l.response_body <> 'null' then $17 else l.response_body end,
            l.created_at, l.trace_id, l.route, l.idempotency_key
         from unnest($1::uuid[], $2::uuid[], $3::uuid[], $4::uuid[], $5::text[], $6::text[],
            $7::text[], $8::int[], $9::int[], $10::text[], $11::jsonb[], $12::jsonb[], $13::timestamptz[],
            $14::text[], $15::text[], $16::text[])
            as l(id, org_id, environment_id, key_id, actor_id, method, path, status, latency_ms, user_agent,
                request_body, response_body, created_at, trace_id, route, idempotency_key)
         left join environment_settings s on s.org_id = l.org_id and s.environment_id = l.environment_id
         on conflict (id) do nothing",
    )
    .bind(column(entries, |entry| entry.id))
    .bind(column(entries, |entry| Some(entry.principal.as_ref()?.tenant.org_id)))
    .bind(column(entries, |entry| {
        Some(entry.principal.as_ref()?.tenant.environment_id)
    }))
    .bind(column(entries, |entry| entry.principal.as_ref()?.key_id()))
    .bind(column(entries, |entry| {
        entry.actor_id.map(|id| id.to_string())
    }))
    .bind(column(entries, |entry| entry.method.clone()))
    .bind(column(entries, |entry| entry.path.clone()))
    .bind(column(entries, |entry| i32::from(entry.status)))
    .bind(column(entries, |entry| entry.latency_ms))
    .bind(column(entries, |entry| entry.user_agent.clone()))
    .bind(column(entries, |entry| Json(entry.request_body.clone())))
    .bind(column(entries, |entry| Json(entry.response_body.clone())))
    .bind(column(entries, |entry| entry.created_at))
    .bind(column(entries, |entry| entry.trace_id.clone()))
    .bind(column(entries, |entry| entry.route.clone()))
    .bind(column(entries, |entry| entry.idempotency_key.clone()))
    .bind(Json(SWITCHED_OFF))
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
    fn only_a_valid_trace_parent_is_kept() {
        let given = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
        let headers = |value: &str| HeaderMap::from_iter([(TRACE_PARENT, value.parse().unwrap())]);
        assert_eq!(trace_parent(&headers(given)), given);
        for wrong in [
            "00-00000000000000000000000000000000-00f067aa0ba902b7-01",
            "00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01",
            "00-4BF92F3577B34DA6A3CE929D0E0E4736-00f067aa0ba902b7-01",
            "01-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
            "x",
        ] {
            let made = trace_parent(&headers(wrong));
            assert!(made != wrong && is_trace_parent(&made), "{wrong}");
        }
        assert_eq!(pattern("/v1/a/{id}/b/{*rest}"), "/v1/a/:id/b/:rest");
    }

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
