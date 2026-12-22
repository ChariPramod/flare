use crate::publication::{self, Selection};
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{ApiError, App, Body, Principal, Result, auth::Action, v1::Id};
use serde::Serialize;
use serde_json::{Value, json};
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/publish/diff", get(diff))
        .route("/v1/publish", post(create))
        .route("/v1/publications", get(list))
        .route("/v1/publications/{id}", get(detail))
        .route("/v1/publications/{id}/retry", post(retry))
}

const STATUS: &str = "case status when 'running' then 'pending' else status end as status";

async fn diff(State(app): State<App>, principal: Principal) -> Result<Json<Value>> {
    let diff = publication::diff(&app, principal.tenant).await?;
    Ok(Json(diff.describe()))
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(selection): Body<Selection>,
) -> Result<(StatusCode, Json<Value>)> {
    let accepted = publication::create(&app, &principal, &selection).await?;
    Ok((StatusCode::CREATED, Json(accepted)))
}

#[derive(Serialize, sqlx::FromRow)]
struct Summary {
    id: Uuid,
    status: String,
    error: Option<String>,
    created_at: DateTime<Utc>,
    completed_at: Option<DateTime<Utc>>,
    target_environment_id: Uuid,
}

async fn list(State(app): State<App>, principal: Principal) -> Result<Json<Vec<Summary>>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let rows = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "select id, {STATUS}, error, created_at, completed_at, target_environment_id
         from publication_operations order by created_at desc, id limit 100"
    )))
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(rows))
}

#[derive(Serialize, sqlx::FromRow)]
struct Detail {
    #[serde(flatten)]
    #[sqlx(flatten)]
    summary: Summary,
    org_id: Uuid,
    environment_id: Uuid,
    actor_id: Uuid,
    snapshot_hash: String,
    #[sqlx(skip)]
    items: Vec<ItemRow>,
}

#[derive(Serialize, sqlx::FromRow)]
struct ItemRow {
    id: Uuid,
    kind: String,
    identifier: String,
    status: String,
    attempts: i32,
    error: Option<String>,
    completed_at: Option<DateTime<Utc>>,
}

async fn detail(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Detail>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let mut detail: Detail = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "select id, {STATUS}, error, created_at, completed_at, target_environment_id, org_id, environment_id,
            actor_id, snapshot_hash from publication_operations where id = $1"
    )))
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| ApiError::not_found("Publication"))?;
    detail.items = sqlx::query_as(
        "select id, kind, identifier, status, attempts, error, completed_at from publication_items
         where operation_id = $1 order by ordinal",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(detail))
}

async fn retry(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<(StatusCode, Json<Value>)> {
    principal.require(Action::Publish)?;
    publication::retry(&app, &principal, id).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"id": id, "status": "pending"})),
    ))
}
