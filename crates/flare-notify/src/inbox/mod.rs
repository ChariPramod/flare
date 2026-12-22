mod cors;
pub mod items;
pub mod live;
mod reader;
pub mod token;

pub use cors::cors;

use self::{
    items::{Action, Marks, Notification, Status},
    reader::{Reader, STREAM},
};
use crate::subscribers::{self, Choice};
use axum::{
    Json, Router,
    extract::{Path, State},
    routing::{get, patch, post},
};
use flare_core::{ApiError, App, Body, Id, Listing, Page, Params, Result, page::PageQuery};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new()
        .route("/inbox/notifications", get(list))
        .route("/inbox/notifications/read", post(read_all))
        .route("/inbox/notifications/{id}", patch(mark))
        .route("/inbox/notifications/{id}/actions/{action}", post(act))
        .route("/inbox/unread-count", get(unread))
        .route(
            "/inbox/preferences",
            get(preferences).patch(set_preferences),
        )
        .route(STREAM, get(live::stream))
}

#[derive(Deserialize)]
struct Filter {
    #[serde(default)]
    status: Status,
    limit: Option<i64>,
    after: Option<Uuid>,
    before: Option<Uuid>,
}

async fn list(
    State(app): State<App>,
    reader: Reader,
    Params(filter): Params<Filter>,
) -> Result<Json<Listing<Notification>>> {
    let page = Page::try_from(PageQuery {
        limit: filter.limit,
        after: filter.after,
        before: filter.before,
    })?;
    let mut tx = app.tenant(reader.tenant).await?;
    items::list(&mut tx, &reader.id, filter.status, page)
        .await
        .map(Json)
}

async fn unread(State(app): State<App>, reader: Reader) -> Result<Json<Value>> {
    let mut tx = app.tenant(reader.tenant).await?;
    let unread = items::unread(&mut tx, &reader.id).await?;
    Ok(Json(
        json!({"object": "inbox_unread_count", "unread": unread}),
    ))
}

async fn mark(
    State(app): State<App>,
    reader: Reader,
    Id(id): Id,
    Body(marks): Body<Marks>,
) -> Result<Json<Notification>> {
    if marks.read.is_none() && marks.archived.is_none() {
        return Err(ApiError::validation("Send `read`, `archived` or both."));
    }
    let mut tx = app.tenant(reader.tenant).await?;
    let item = items::mark(&mut tx, &reader.id, id, marks).await?;
    tx.commit().await?;
    live::announce(reader.tenant, &reader.id);
    Ok(Json(item.into()))
}

async fn read_all(State(app): State<App>, reader: Reader) -> Result<Json<Value>> {
    let mut tx = app.tenant(reader.tenant).await?;
    let updated = items::mark_all_read(&mut tx, &reader.id).await?;
    tx.commit().await?;
    live::announce(reader.tenant, &reader.id);
    Ok(Json(
        json!({"object": "inbox_unread_count", "unread": 0, "updated": updated}),
    ))
}

async fn act(
    State(app): State<App>,
    reader: Reader,
    Path((id, action)): Path<(String, String)>,
) -> Result<Json<Notification>> {
    let id: Uuid = id
        .parse()
        .map_err(|_| ApiError::validation("The `id` must be a valid UUID."))?;
    let action: Action = serde_json::from_value(json!(action))
        .map_err(|_| ApiError::validation("The action must be `primary` or `secondary`."))?;
    let mut tx = app.tenant(reader.tenant).await?;
    let item = items::act(&mut tx, &reader.id, id, action).await?;
    tx.commit().await?;
    live::announce(reader.tenant, &reader.id);
    Ok(Json(item.into()))
}

async fn preferences(State(app): State<App>, reader: Reader) -> Result<Json<Value>> {
    let mut tx = app.tenant(reader.tenant).await?;
    subscribers::inbox_preferences(&mut tx, &reader.id)
        .await
        .map(Json)
}

async fn set_preferences(
    State(app): State<App>,
    reader: Reader,
    Body(choice): Body<Choice>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(reader.tenant).await?;
    subscribers::merge_preferences(&mut tx, &reader.id, choice).await?;
    let current = subscribers::inbox_preferences(&mut tx, &reader.id).await?;
    tx.commit().await?;
    Ok(Json(current))
}
