mod batch;
mod change;
pub mod list;
mod remove;

pub use batch::{Person, refused};

use self::{
    change::Change,
    list::{Filter, Found},
};
use crate::{
    audience::Subscriber,
    audit,
    inbox::{items, live::announce},
    named::Named,
    runs,
    steps::http::without_nul,
    subscribers, topics,
};
use axum::{
    Json, Router,
    extract::State,
    routing::{get, post},
};
use flare_core::{
    ApiError, App, Body, Listing, Page, Params, Principal, Result, extract::parse_value,
    page::PageQuery,
};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new()
        .route("/subscribers", get(find))
        .route("/subscribers/batch", post(batch::batch))
        .route(
            "/subscribers/{id}",
            get(retrieve).patch(update).delete(remove),
        )
        .route("/subscribers/{id}/runs", get(list_runs))
        .route("/subscribers/{id}/topics", get(list_topics))
}

pub fn describe(subscriber: &Subscriber) -> Value {
    let profile = &subscriber.profile;
    json!({
        "object": "subscriber",
        "id": subscriber.id,
        "subscriber_id": subscriber.subscriber_id,
        "first_name": profile["firstName"],
        "last_name": profile["lastName"],
        "email": profile["email"],
        "phone": profile["phone"],
        "avatar": profile["avatar"],
        "locale": profile["locale"],
        "timezone": profile["timezone"],
        "data": profile["data"].as_object().cloned().unwrap_or_default(),
        "preferences": subscriber.preferences,
        "created_at": subscriber.created_at,
        "updated_at": subscriber.updated_at,
    })
}

fn invalid(message: String) -> ApiError {
    let message = message
        .replace("subscriberId", "subscriber_id")
        .replace("firstName", "first_name")
        .replace("lastName", "last_name");
    ApiError::validation(message)
}

async fn find(
    State(app): State<App>,
    principal: Principal,
    Params(filter): Params<Filter>,
) -> Result<Json<Found>> {
    let page = filter.page()?;
    let mut tx = app.tenant(principal.tenant).await?;
    let topic = match &filter.topic {
        Some(key) => Some(topics::find(&mut tx, key).await?.id),
        None => None,
    };
    let (people, total) = list::matching(&mut tx, &filter, topic, page).await?;
    Ok(Json(Found {
        listing: people.map(|person| describe(&person)),
        total,
    }))
}

fn first(limit: i64) -> Result<Page> {
    Page::try_from(PageQuery {
        limit: Some(limit),
        ..PageQuery::default()
    })
}

async fn retrieve(
    State(app): State<App>,
    principal: Principal,
    Named(id): Named,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let subscriber = subscribers::find(&mut tx, &id).await?;
    let mut body = describe(&subscriber);
    body["unread_count"] = json!(items::unread(&mut tx, &id).await?);
    let last = runs::of_subscriber(&mut tx, &id, None, first(1)?).await?;
    body["last_run"] = json!(last.data.first());
    body["topics"] = json!(topics::of_subscriber(&mut tx, &id, first(20)?).await?);
    Ok(Json(body))
}

async fn update(
    State(app): State<App>,
    principal: Principal,
    Named(id): Named,
    Body(body): Body<Value>,
) -> Result<Json<Value>> {
    let change: Change = parse_value(without_nul(body))?;
    let mut tx = app.tenant(principal.tenant).await?;
    let subscriber = change.save(&mut tx, &id).await?;
    let row = subscriber.id.to_string();
    audit::record(&mut tx, &principal, "subscriber.updated", &row).await?;
    tx.commit().await?;
    Ok(Json(describe(&subscriber)))
}

async fn remove(
    State(app): State<App>,
    principal: Principal,
    Named(id): Named,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let row = remove::remove(&mut tx, &id).await?;
    audit::record(&mut tx, &principal, "subscriber.deleted", &row.to_string()).await?;
    tx.commit().await?;
    announce(principal.tenant, &id);
    Ok(Json(
        json!({"object": "subscriber", "id": row, "subscriber_id": id, "deleted": true}),
    ))
}

#[derive(Deserialize)]
struct RunFilter {
    status: Option<String>,
    limit: Option<i64>,
    after: Option<Uuid>,
    before: Option<Uuid>,
}

async fn list_runs(
    State(app): State<App>,
    principal: Principal,
    Named(id): Named,
    Params(filter): Params<RunFilter>,
) -> Result<Json<Listing<Value>>> {
    let page = Page::try_from(PageQuery {
        limit: filter.limit,
        after: filter.after,
        before: filter.before,
    })?;
    let mut tx = app.tenant(principal.tenant).await?;
    subscribers::find(&mut tx, &id).await?;
    runs::of_subscriber(&mut tx, &id, filter.status.as_deref(), page)
        .await
        .map(Json)
}

async fn list_topics(
    State(app): State<App>,
    principal: Principal,
    Named(id): Named,
    Params(query): Params<PageQuery>,
) -> Result<Json<Listing<Value>>> {
    let page = Page::try_from(query)?;
    let mut tx = app.tenant(principal.tenant).await?;
    subscribers::find(&mut tx, &id).await?;
    topics::of_subscriber(&mut tx, &id, page).await.map(Json)
}
