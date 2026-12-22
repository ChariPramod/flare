use super::refused;
use crate::cancel::cancel_runs;
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Principal, Result,
    v1::{Id, Params},
};
use flare_delivery::policy::lock_policy;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/automation-runs", get(list))
        .route("/v1/automation-runs/{id}", get(retrieve))
        .route("/v1/automation-runs/{id}/cancel", post(cancel))
}

#[derive(Serialize, sqlx::FromRow)]
struct Listed {
    id: Uuid,
    automation_id: Uuid,
    contact_id: Uuid,
    status: String,
    current_step: Option<String>,
    revision: i32,
    next_step_at: DateTime<Utc>,
    error: Option<String>,
    created_at: DateTime<Utc>,
    email: String,
}

#[derive(Serialize, sqlx::FromRow)]
struct Run {
    id: Uuid,
    org_id: Uuid,
    environment_id: Uuid,
    automation_id: Uuid,
    contact_id: Uuid,
    event_id: Uuid,
    definition: Value,
    revision: i32,
    current_step: Option<String>,
    status: String,
    next_step_at: DateTime<Utc>,
    attempts: i32,
    error: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    finished_at: Option<DateTime<Utc>>,
    graph: Option<Value>,
    settings: Value,
    claim_id: Option<Uuid>,
    lease_until: Option<DateTime<Utc>>,
    waiting_for: Option<String>,
    status_reason: Option<String>,
    retry_of: Option<Uuid>,
}

#[derive(Serialize, sqlx::FromRow)]
struct Step {
    org_id: Uuid,
    environment_id: Uuid,
    run_id: Uuid,
    step_id: String,
    #[serde(rename = "type")]
    #[sqlx(rename = "type")]
    kind: String,
    status: String,
    started_at: DateTime<Utc>,
    finished_at: Option<DateTime<Utc>>,
    wake_at: Option<DateTime<Utc>>,
    message_id: Option<Uuid>,
    matched_event_id: Option<Uuid>,
    error: Option<String>,
    output: Option<Value>,
    error_code: Option<String>,
}

#[derive(Serialize)]
struct Detail {
    #[serde(flatten)]
    run: Run,
    steps: Vec<Step>,
}

#[derive(Deserialize)]
struct Filter {
    automation_id: Option<String>,
    contact_id: Option<Uuid>,
    status: Option<String>,
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(filter): Params<Filter>,
) -> Result<Json<Vec<Listed>>> {
    let automation: Option<Uuid> = filter
        .automation_id
        .filter(|id| !id.is_empty())
        .map(|id| id.parse())
        .transpose()
        .map_err(|_| refused("The `automation_id` must be a valid UUID."))?;
    let mut tx = app.tenant(principal.tenant).await?;
    let runs = sqlx::query_as(
        "select r.id, r.automation_id, r.contact_id, r.status, r.current_step, r.revision, r.next_step_at,
            r.error, r.created_at, c.email
         from automation_runs r
         join contacts c on c.id = r.contact_id and c.org_id = r.org_id and c.environment_id = r.environment_id
         where ($1::uuid is null or r.automation_id = $1) and ($2::uuid is null or r.contact_id = $2)
            and ($3::text is null or r.status = $3)
         order by r.created_at desc limit 100",
    )
    .bind(automation)
    .bind(filter.contact_id)
    .bind(filter.status)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(runs))
}

fn not_found() -> ApiError {
    ApiError::not_found("Automation run")
}

async fn retrieve(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Detail>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let run: Run = sqlx::query_as("select * from automation_runs where id = $1")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(not_found)?;
    let steps = sqlx::query_as(
        "select * from automation_steps where run_id = $1 order by started_at, step_id",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(Detail { run, steps }))
}

async fn cancel(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<(StatusCode, Json<Value>)> {
    let mut tx = app.tenant(principal.tenant).await?;
    lock_policy(&mut tx, principal.tenant).await?;
    let status: String =
        sqlx::query_scalar("select status from automation_runs where id = $1 for update")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(not_found)?;
    if !matches!(status.as_str(), "queued" | "waiting" | "canceled") {
        return Err(ApiError::conflict(
            "conflict",
            "This run has already ended.",
        ));
    }
    cancel_runs(&mut tx, principal.tenant, &[id]).await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"id": id, "status": "canceled"})),
    ))
}
