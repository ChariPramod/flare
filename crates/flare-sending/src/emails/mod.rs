mod attachments;
mod content;
mod model;
mod send;
mod share;
mod timeline;

use axum::{
    Json, Router,
    extract::State,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Body, Id, Listing, Page, Params, Principal, Result, page::PageQuery,
};
use flare_delivery::submit::change_schedule;
use flare_mail::address::Mailbox;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::QueryBuilder;
use uuid::Uuid;

pub use attachments::describe;
pub use model::{Row, SUMMARY, Stored, Summary, find};

pub fn router() -> Router<App> {
    Router::new()
        .route("/emails", post(send::send).get(list))
        .route("/emails/batch", post(send::batch))
        .route("/emails/check", post(send::check))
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

#[derive(Deserialize)]
struct Filter {
    limit: Option<i64>,
    after: Option<Uuid>,
    before: Option<Uuid>,
    status: Option<String>,
    to: Option<String>,
    from: Option<String>,
    subject: Option<String>,
    tag: Option<String>,
    domain_id: Option<Uuid>,
    created_after: Option<DateTime<Utc>>,
    created_before: Option<DateTime<Utc>>,
    q: Option<String>,
}

pub fn address(field: &str, value: &str) -> Result<String> {
    Mailbox::parse(value)
        .map(|mailbox| mailbox.address)
        .map_err(|error| ApiError::validation(format!("Invalid `{field}` filter. {error}")))
}

fn tag_filter(tag: &str) -> Value {
    match tag.split_once(':') {
        Some((name, value)) => json!([{"name": name, "value": value}]),
        None => json!([{"name": tag}]),
    }
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(filter): Params<Filter>,
) -> Result<Json<Listing<Summary>>> {
    let page = Page::try_from(PageQuery {
        limit: filter.limit,
        after: filter.after,
        before: filter.before,
    })?;
    let mut query = QueryBuilder::new(model::SUMMARY);
    for domain_id in [principal.domain_id, filter.domain_id]
        .into_iter()
        .flatten()
    {
        query
            .push(" and messages.domain_id = ")
            .push_bind(domain_id);
    }
    if let Some(status) = &filter.status {
        query
            .push(" and ")
            .push_bind(status.clone())
            .push(" in (messages.status, messages.last_event)");
    }
    if let Some(to) = &filter.to {
        query
            .push(" and exists (select 1 from message_recipients r where r.org_id = messages.org_id and r.environment_id = messages.environment_id and r.message_id = messages.id and r.address = ")
            .push_bind(address("to", to)?)
            .push(")");
    }
    if let Some(from) = &filter.from {
        query
            .push(" and messages.envelope_from = ")
            .push_bind(address("from", from)?);
    }
    if let Some(subject) = &filter.subject {
        query
            .push(" and coalesce(messages.subject, messages.request->>'subject') ilike ")
            .push_bind(crate::input::pattern(subject));
    }
    if let Some(tag) = &filter.tag {
        query
            .push(" and messages.request->'tags' @> ")
            .push_bind(tag_filter(tag));
    }
    if let Some(at) = filter.created_after {
        query.push(" and messages.created_at >= ").push_bind(at);
    }
    if let Some(at) = filter.created_before {
        query.push(" and messages.created_at < ").push_bind(at);
    }
    if let Some(text) = filter.q.as_deref().map(str::trim).filter(|q| !q.is_empty()) {
        let pattern = crate::input::pattern(text);
        query
            .push(" and (coalesce(messages.subject, messages.request->>'subject') ilike ")
            .push_bind(pattern.clone())
            .push(" or messages.request->>'from' ilike ")
            .push_bind(pattern.clone())
            .push(" or messages.id::text = ")
            .push_bind(text.to_ascii_lowercase())
            .push(" or exists (select 1 from message_recipients r where r.org_id = messages.org_id and r.environment_id = messages.environment_id and r.message_id = messages.id and r.address ilike ")
            .push_bind(pattern)
            .push("))");
    }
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
        "hold_reason": email.hold_reason,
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
