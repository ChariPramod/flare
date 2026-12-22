mod attachments;
mod bulk;
mod content;
mod export;
mod filter;
mod model;
pub mod send;
mod share;
mod timeline;

use axum::{
    Json, Router,
    extract::State,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{App, Body, Id, Listing, Page, Params, Principal, Result, page::PageQuery};
use flare_delivery::submit::change_schedule;
use serde::Deserialize;
use serde_json::{Value, json};

pub use attachments::describe;
use filter::Filter;
pub use filter::address;
pub use model::{Row, SUMMARY, Stored, Summary, find, load};

pub fn router() -> Router<App> {
    Router::new()
        .route("/emails", post(send::send).get(list))
        .route("/emails/batch", post(send::batch))
        .route("/emails/check", post(send::check))
        .route("/emails/cancel", post(bulk::cancel))
        .route("/emails/resend", post(bulk::resend))
        .route("/emails/export", get(export::export))
        .route("/emails/{id}", get(retrieve).patch(reschedule))
        .route("/emails/{id}/cancel", post(cancel))
        .route("/emails/{id}/resend", post(send::resend))
        .route("/emails/{id}/share", post(share::share))
        .route("/emails/{id}/content", get(content::content))
        .route("/emails/{id}/timeline", get(timeline::timeline))
        .route("/emails/{id}/attachments", get(attachments::list))
        .route(
            "/emails/{id}/attachments/{attachment_id}",
            get(attachments::retrieve),
        )
}

pub fn public_router() -> Router<App> {
    Router::new()
        .route("/attachments/{token}", get(attachments::download))
        .route("/shared/{token}", get(share::page))
        .route("/shared/{token}/content", get(share::body))
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(page): Params<PageQuery>,
    Params(filter): Params<Filter>,
) -> Result<Json<Listing<Summary>>> {
    let page = Page::try_from(page)?;
    let mut query = filter.select(&principal)?;
    page.push(&mut query, "messages");
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<Row> = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(page.finish(rows).map(Summary::from)))
}

#[derive(Debug, serde::Serialize, sqlx::FromRow)]
struct RecipientView {
    address: String,
    kind: String,
    status: String,
    delivered_at: Option<DateTime<Utc>>,
    opened_at: Option<DateTime<Utc>>,
    clicked_at: Option<DateTime<Utc>>,
    bounced_at: Option<DateTime<Utc>>,
    open_count: i32,
    click_count: i32,
    error: Option<String>,
}

async fn retrieve(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let email = model::load(&mut tx, &principal, id).await?;
    let recipients: Vec<RecipientView> = sqlx::query_as(
        "select address, kind, status, delivered_at, opened_at, clicked_at, bounced_at, open_count, click_count, error
         from message_recipients where message_id = $1
         order by array_position(array['to', 'cc', 'bcc'], kind), address",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let attachments = describe(&app, &email)?;
    let extra = json!({
        "object": "email",
        "html": email.row.request["html"],
        "text": email.row.request["text"],
        "headers": email.row.request["headers"],
        "domain_id": email.row.domain_id,
        "topic_id": email.topic_id,
        "broadcast_id": email.broadcast_id,
        "template_id": email.template_id,
        "traffic_class": email.traffic_class,
        "sandbox": email.sandbox,
        "size_bytes": email.size_bytes,
        "error": email.error,
        "updated_at": email.updated_at,
        "recipients": recipients,
        "attachments": attachments,
    });
    let mut body = serde_json::to_value(Summary::from(email.row))?;
    if let (Value::Object(body), Value::Object(extra)) = (&mut body, extra) {
        body.extend(extra);
    }
    Ok(Json(body))
}

#[derive(Deserialize)]
struct Reschedule {
    #[serde(alias = "scheduledAt")]
    scheduled_at: String,
}

async fn reschedule(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(input): Body<Reschedule>,
) -> Result<Json<Value>> {
    change_schedule(&app, &principal, id, Some(&input.scheduled_at)).await?;
    Ok(Json(json!({"object": "email", "id": id})))
}

async fn cancel(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    change_schedule(&app, &principal, id, None).await?;
    Ok(Json(json!({"object": "email", "id": id})))
}
