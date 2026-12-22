mod evidence;
pub mod postal;
mod ses;
mod signature;
pub mod sns;

use crate::events::{self, DeliveryEvent, EventKind};
use axum::{
    Json, Router,
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use chrono::{DateTime, Duration, Utc};
use flare_core::{ApiError, App, Result, Tenant, extract::parse_json, v1::bad_request};
use flare_mail::address::Mailbox;
use serde_json::{Value, json};
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/events/postal", post(shared_postal))
        .route("/v1/events/postal/{instance_id}", post(named_postal))
        .route("/v1/events/sns", post(shared_sns))
        .route("/v1/events/sns/{instance_id}", post(named_sns))
}

type Answer = Result<(StatusCode, Json<Value>)>;

async fn shared_postal(State(app): State<App>, headers: HeaderMap, body: Bytes) -> Answer {
    from_postal(&app, None, &headers, &body).await
}

async fn named_postal(
    State(app): State<App>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Answer {
    from_postal(&app, Some(&id), &headers, &body).await
}

async fn from_postal(app: &App, id: Option<&str>, headers: &HeaderMap, raw: &[u8]) -> Answer {
    let body: Value = parse_json(raw).map_err(bad_request)?;
    postal::verify(app, id, headers, raw).await?;
    created(postal::receive(app, id, body).await?)
}

async fn shared_sns(State(app): State<App>, body: Bytes) -> Answer {
    created(sns::receive(&app, None, &body, |url| sns::fetch(&app, url)).await?)
}

async fn named_sns(State(app): State<App>, Path(id): Path<String>, body: Bytes) -> Answer {
    created(sns::receive(&app, Some(&id), &body, |url| sns::fetch(&app, url)).await?)
}

fn created(body: Value) -> Answer {
    Ok((StatusCode::CREATED, Json(body)))
}

fn refused(message: &str) -> ApiError {
    ApiError::new(StatusCode::UNAUTHORIZED, "invalid_signature", message)
}

fn unavailable(message: &str, source: Option<anyhow::Error>) -> ApiError {
    if let Some(error) = source {
        tracing::warn!(error = %format!("{error:#}"), "{message}");
    }
    ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "service_unavailable",
        message,
    )
}

fn recipient_address(value: &str) -> Option<String> {
    Mailbox::parse(value)
        .ok()
        .filter(|mailbox| mailbox.name.is_none() && !value.contains('<'))
        .map(|mailbox| mailbox.address)
}

#[derive(Clone, Copy)]
struct Origin<'a> {
    provider: &'static str,
    source: &'static str,
    instance_id: Option<&'a str>,
}

struct Email {
    id: Uuid,
    tenant: Tenant,
}

async fn correlate(
    app: &App,
    origin: Origin<'_>,
    recipient: &str,
    provider_id: Option<&str>,
    message_id: Option<Uuid>,
) -> Result<Option<Email>> {
    let found: Option<(Uuid, Uuid, Uuid)> = sqlx::query_as(
        "select a.message_id, a.org_id, a.environment_id from transport_attempts a
         where a.provider = $1 and a.instance_id = $2 and a.recipients ? $3
            and a.id in (select id from transport_attempts where provider_ids @> $4
                union all select id from transport_attempts where message_id = $5)
         order by a.started_at desc limit 1",
    )
    .bind(origin.provider)
    .bind(origin.instance_id.unwrap_or(origin.provider))
    .bind(recipient)
    .bind(provider_id.map(|id| json!({recipient: id})))
    .bind(message_id)
    .fetch_optional(&app.db)
    .await?;
    Ok(found.map(|(id, org_id, environment_id)| Email {
        id,
        tenant: Tenant {
            org_id,
            environment_id,
        },
    }))
}

struct Receipt {
    recipient: String,
    kind: EventKind,
    source_id: String,
    reported_at: Option<DateTime<Utc>>,
    data: Value,
}

async fn record(app: &App, origin: Origin<'_>, email: Email, receipt: Receipt) -> Result<bool> {
    let source = match origin.instance_id {
        Some(id) => format!("{}:{id}", origin.source),
        None => origin.source.to_owned(),
    };
    let event = DeliveryEvent {
        tenant: email.tenant,
        message_id: email.id,
        recipient: Some(receipt.recipient),
        kind: receipt.kind,
        source,
        source_id: receipt.source_id,
        occurred_at: plausible(receipt.reported_at),
        data: receipt.data,
    };
    events::record(app, event).await
}

fn plausible(reported_at: Option<DateTime<Utc>>) -> DateTime<Utc> {
    let now = Utc::now();
    reported_at
        .filter(|at| *at <= now && now - *at < Duration::days(30))
        .unwrap_or(now)
}
