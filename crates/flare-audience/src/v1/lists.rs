use super::{Deleted, name};
use crate::{
    segments,
    shared::{Resource, retire},
};
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, patch},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Principal, Result,
    db::Tx,
    v1::{Body, Id},
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/contact-lists", get(list).post(create))
        .route("/v1/contact-lists/{id}", patch(rename).delete(remove))
}

#[derive(Serialize, sqlx::FromRow)]
struct List {
    id: Uuid,
    org_id: Uuid,
    environment_id: Uuid,
    name: String,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    deleted_at: Option<DateTime<Utc>>,
}

#[derive(Serialize, sqlx::FromRow)]
struct Counted {
    #[serde(flatten)]
    #[sqlx(flatten)]
    list: List,
    contact_count: i64,
}

pub async fn require(tx: &mut Tx, id: Uuid) -> Result<()> {
    segments::lookup(tx, id)
        .await?
        .filter(segments::Segment::is_static)
        .map(|_| ())
        .ok_or_else(|| ApiError::not_found("Contact list"))
}

async fn find(tx: &mut Tx, id: Uuid) -> Result<List> {
    sqlx::query_as("select * from contact_lists where id = $1")
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Contact list"))
}

async fn list(State(app): State<App>, principal: Principal) -> Result<Json<Vec<Counted>>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let lists = sqlx::query_as(
        "select l.*, (select count(*) from contact_list_members m join contacts c on c.id = m.contact_id
            where m.org_id = l.org_id and m.environment_id = l.environment_id and m.list_id = l.id
            and c.deleted_at is null) as contact_count
         from contact_lists l order by l.created_at desc, l.id desc",
    )
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(lists))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Named {
    name: String,
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(body): Body<Named>,
) -> Result<(StatusCode, Json<List>)> {
    let name = name(&body.name)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let id = segments::insert(&mut tx, &principal, &name, None).await?;
    let list = find(&mut tx, id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(list)))
}

async fn rename(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(body): Body<Named>,
) -> Result<Json<List>> {
    let name = name(&body.name)?;
    let mut tx = app.tenant(principal.tenant).await?;
    segments::rename(&mut tx, id, &name).await?;
    let list = find(&mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(list))
}

async fn remove(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Deleted>> {
    let (tx, _) = retire(&app, &principal, Resource::StaticSegment, id).await?;
    tx.commit().await?;
    Ok(Json(Deleted::new(id)))
}
