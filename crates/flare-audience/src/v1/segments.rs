use super::{Deleted, name};
use crate::{
    filter::{Definition, Filter},
    properties::Definitions,
    segments::{self, Matches},
    shared::{Resource, retire},
};
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, patch, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Principal, Result,
    db::Tx,
    v1::{Body, Id, bad_request},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/audience-segments", get(list).post(create))
        .route("/v1/audience-segments/preview", post(preview))
        .route("/v1/audience-segments/{id}", patch(update).delete(remove))
}

#[derive(Serialize, sqlx::FromRow)]
struct Segment {
    id: Uuid,
    org_id: Uuid,
    environment_id: Uuid,
    name: String,
    definition: Value,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    deleted_at: Option<DateTime<Utc>>,
}

async fn find(tx: &mut Tx, id: Uuid) -> Result<Segment> {
    sqlx::query_as("select * from audience_segments where id = $1")
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Segment"))
}

async fn list(State(app): State<App>, principal: Principal) -> Result<Json<Vec<Segment>>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let segments = sqlx::query_as("select * from audience_segments order by name, id")
        .fetch_all(&mut *tx)
        .await?;
    Ok(Json(segments))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Defined {
    name: String,
    definition: Definition,
}

async fn checked(tx: &mut Tx, definition: Definition) -> Result<Filter> {
    let filter = Filter::from(definition);
    filter.check_shape().map_err(bad_request)?;
    filter.validate(&Definitions::load(tx).await?)?;
    Ok(filter)
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(body): Body<Defined>,
) -> Result<(StatusCode, Json<Segment>)> {
    let name = name(&body.name)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let filter = checked(&mut tx, body.definition).await?;
    let id = segments::insert(&mut tx, &principal, &name, Some(&filter)).await?;
    let segment = find(&mut tx, id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(segment)))
}

async fn update(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(body): Body<Defined>,
) -> Result<Json<Segment>> {
    let name = name(&body.name)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let filter = checked(&mut tx, body.definition).await?;
    segments::redefine(&mut tx, id, Some(&name), Some(&filter)).await?;
    let segment = find(&mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(segment))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Unsaved {
    definition: Definition,
}

async fn preview(
    State(app): State<App>,
    principal: Principal,
    Body(body): Body<Unsaved>,
) -> Result<(StatusCode, Json<Matches>)> {
    let mut tx = app.tenant(principal.tenant).await?;
    let filter = checked(&mut tx, body.definition).await?;
    let matches = segments::matches(&mut tx, &filter).await?;
    Ok((StatusCode::CREATED, Json(matches)))
}

async fn remove(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Deleted>> {
    let (tx, _) = retire(&app, &principal, Resource::DynamicSegment, id).await?;
    tx.commit().await?;
    Ok(Json(Deleted::new(id)))
}
