use crate::emails::{self, send};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Principal, Result, Sender,
    db::Tx,
    v1::{Body, Id, bad_request},
};
use flare_delivery::{
    Submission,
    submit::{self, change_schedule},
};
use flare_mail::schedule;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

const MAX_BATCH: usize = 100;
const POLICY: &[&str] = &[
    "sending_not_approved",
    "credential_unavailable",
    "classification_required",
    "credential_class_mismatch",
    "marketing_not_approved",
    "route_required",
    "route_unavailable",
    "route_unverified_or_disabled",
    "route_purpose_mismatch",
    "route_snapshot_conflict",
    "route_duplicate_transport",
    "route_transport_unavailable",
    "route_configuration_changed",
    "required_tls_unavailable",
    "sender_not_ready",
];

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/emails", get(list).post(send))
        .route("/v1/emails/batch", post(batch))
        .route("/v1/emails/{id}", get(retrieve).patch(reschedule))
        .route("/v1/emails/{id}/source", get(source))
        .route("/v1/emails/{id}/cancel", post(cancel))
}

fn refused(mut error: ApiError) -> ApiError {
    if error.name == "invalid_idempotency_key" {
        error.status = StatusCode::UNPROCESSABLE_ENTITY;
    }
    if error.status == StatusCode::NOT_FOUND {
        error.status = StatusCode::UNPROCESSABLE_ENTITY;
    }
    if error.name == "daily_quota_exceeded" {
        return error.code("recipient_quota_exhausted");
    }
    if error.code.is_none() && POLICY.contains(&error.name) {
        error.code = Some(error.name);
    }
    error
}

#[derive(Serialize)]
struct Sent {
    id: Uuid,
}

#[derive(Serialize)]
struct Outcome {
    data: Vec<Sent>,
    errors: Vec<submit::ItemError>,
}

async fn deliver(
    app: &App,
    principal: &Principal,
    requests: Vec<Value>,
    submission: Submission,
) -> Result<Outcome> {
    let submission = Submission {
        strict: true,
        ..submission
    };
    let outcome = submit::submit(app, principal, requests, submission)
        .await
        .map_err(refused)?;
    Ok(Outcome {
        data: outcome
            .data
            .into_iter()
            .map(|sent| Sent { id: sent.id })
            .collect(),
        errors: outcome.errors,
    })
}

async fn send(
    State(app): State<App>,
    Sender(principal): Sender,
    headers: HeaderMap,
    Body(request): Body<Value>,
) -> Result<(StatusCode, Json<Sent>)> {
    let submission = send::submission(&headers)?;
    let outcome = deliver(&app, &principal, vec![request], submission).await?;
    let sent = outcome
        .data
        .into_iter()
        .next()
        .ok_or_else(|| ApiError::internal(anyhow::anyhow!("an accepted email has no id")))?;
    Ok((StatusCode::CREATED, Json(sent)))
}

#[derive(Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Validation {
    #[default]
    Strict,
    Permissive,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Batch {
    emails: Vec<Value>,
    #[serde(default)]
    validation: Validation,
}

async fn batch(
    State(app): State<App>,
    Sender(principal): Sender,
    headers: HeaderMap,
    Body(body): Body<Value>,
) -> Result<(StatusCode, Json<Outcome>)> {
    let batch = match body {
        Value::Array(emails) => Batch {
            emails,
            validation: Validation::Strict,
        },
        body => {
            let batch: Batch = flare_core::extract::parse_value(body).map_err(bad_request)?;
            if batch.emails.is_empty() || batch.emails.len() > MAX_BATCH {
                return Err(bad_request(ApiError::validation(format!(
                    "Send between 1 and {MAX_BATCH} emails per request."
                ))));
            }
            batch
        }
    };
    let submission = Submission {
        batch: true,
        permissive: batch.validation == Validation::Permissive,
        ..send::submission(&headers)?
    };
    let outcome = deliver(&app, &principal, batch.emails, submission).await?;
    Ok((StatusCode::CREATED, Json(outcome)))
}

#[derive(Serialize, sqlx::FromRow)]
struct Listed {
    id: Uuid,
    domain_id: Uuid,
    from: String,
    subject: Option<String>,
    status: String,
    scheduled_at: DateTime<Utc>,
    next_attempt_at: DateTime<Utc>,
    hold_reason: Option<String>,
    traffic_class: Option<String>,
    created_at: DateTime<Utc>,
}

async fn list(State(app): State<App>, principal: Principal) -> Result<Json<Vec<Listed>>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let rows = sqlx::query_as(
        "select id, domain_id, coalesce(request->>'from', envelope_from) as \"from\",
            coalesce(subject, request->>'subject') as subject, status, scheduled_at, next_attempt_at,
            hold_reason, traffic_class, created_at
         from messages where $1::uuid is null or domain_id = $1 order by created_at desc limit 100",
    )
    .bind(principal.domain_id)
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(rows))
}

#[derive(Serialize, sqlx::FromRow)]
struct Email {
    id: Uuid,
    domain_id: Uuid,
    request: Value,
    status: String,
    scheduled_at: DateTime<Utc>,
    next_attempt_at: DateTime<Utc>,
    delivery_started_at: Option<DateTime<Utc>>,
    hold_reason: Option<String>,
    traffic_class: Option<String>,
    route_snapshot: Option<Value>,
    error: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    #[sqlx(skip)]
    recipients: Vec<Recipient>,
    #[sqlx(skip)]
    events: Vec<Event>,
    #[sqlx(skip)]
    attempts: Vec<Attempt>,
}

#[derive(Serialize, sqlx::FromRow)]
struct Recipient {
    address: String,
    kind: String,
    status: String,
}

#[derive(Serialize, sqlx::FromRow)]
struct Event {
    r#type: String,
    recipient: Option<String>,
    data: Value,
    created_at: DateTime<Utc>,
}

#[derive(Serialize, sqlx::FromRow)]
struct Attempt {
    provider: String,
    instance_id: Option<String>,
    ordinal: i32,
    status: String,
    error: Option<String>,
    diagnostics: Option<Value>,
    started_at: DateTime<Utc>,
    finished_at: Option<DateTime<Utc>>,
}

async fn find(tx: &mut Tx, principal: &Principal, id: Uuid) -> Result<Email> {
    sqlx::query_as(
        "select id, domain_id, request, status, scheduled_at, next_attempt_at, delivery_started_at, hold_reason,
            traffic_class, route_snapshot, error, created_at, updated_at
         from messages where id = $1 and ($2::uuid is null or domain_id = $2)",
    )
    .bind(id)
    .bind(principal.domain_id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| ApiError::not_found("Email"))
}

async fn retrieve(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Email>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let mut email = find(&mut tx, &principal, id).await?;
    email.recipients = sqlx::query_as(
        "select address, kind, status from message_recipients where message_id = $1
         order by array_position(array['to', 'cc', 'bcc'], kind), address",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    email.events = sqlx::query_as(
        "select type, recipient, data, created_at from delivery_events where message_id = $1 order by created_at",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    email.attempts = sqlx::query_as(
        "select provider, instance_id, ordinal, status, error, diagnostics, started_at, finished_at
         from transport_attempts where message_id = $1 order by ordinal",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(email))
}

async fn source(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let email = emails::load(&mut tx, &principal, id).await?;
    tx.commit().await?;
    let key = email
        .mime_key
        .filter(|_| email.content_purged_at.is_none() && email.row.status != "suppressed")
        .ok_or_else(|| {
            ApiError::new(
                StatusCode::NOT_FOUND,
                "not_found",
                "This message has no MIME source",
            )
        })?;
    let raw = app.store.get(&key, app.config.mime_max_bytes).await?;
    Ok(Json(json!({"source": String::from_utf8_lossy(&raw)})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reschedule {
    scheduled_at: String,
}

fn finished(error: ApiError) -> ApiError {
    if error.status == StatusCode::UNPROCESSABLE_ENTITY {
        return ApiError::conflict("email_not_changeable", error.message);
    }
    error
}

async fn reschedule(
    State(app): State<App>,
    Sender(principal): Sender,
    Id(id): Id,
    Body(input): Body<Reschedule>,
) -> Result<Json<Value>> {
    if schedule::parse(&input.scheduled_at, Utc::now()).is_none() {
        return Err(ApiError::validation(schedule::REQUIREMENT));
    }
    change_schedule(&app, &principal, id, Some(&input.scheduled_at))
        .await
        .map_err(finished)?;
    Ok(Json(json!({"id": id, "status": "scheduled"})))
}

async fn cancel(
    State(app): State<App>,
    Sender(principal): Sender,
    Id(id): Id,
) -> Result<(StatusCode, Json<Value>)> {
    change_schedule(&app, &principal, id, None)
        .await
        .map_err(finished)?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"id": id, "status": "canceled"})),
    ))
}
