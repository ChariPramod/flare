use super::{logs::instant, refused};
use crate::audit;
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Principal, Result, Tenant,
    auth::Action,
    v1::{Id, Numbered, NumberedQuery, Params, Rows},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Postgres, QueryBuilder};
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/webhook-deliveries", get(list))
        .route("/v1/webhook-deliveries/{id}", get(retrieve))
        .route("/v1/webhook-deliveries/{id}/replay", post(replay))
}

#[derive(Serialize, sqlx::FromRow)]
struct Delivery {
    id: Uuid,
    org_id: Uuid,
    environment_id: Uuid,
    endpoint_id: Uuid,
    event_id: Uuid,
    payload: String,
    status: String,
    cycle_attempts: i32,
    replays: i32,
    next_attempt_at: DateTime<Utc>,
    claim_id: Option<Uuid>,
    lease_until: Option<DateTime<Utc>>,
    error: Option<String>,
    created_at: DateTime<Utc>,
    delivered_at: Option<DateTime<Utc>>,
    replaying: bool,
    resume_at: Option<DateTime<Utc>>,
}

#[derive(Serialize, sqlx::FromRow)]
struct Listed {
    #[serde(flatten)]
    #[sqlx(flatten)]
    delivery: Delivery,
    attempts: i32,
    endpoint_name: String,
    #[serde(rename = "type")]
    #[sqlx(rename = "type")]
    kind: String,
}

#[derive(Serialize, sqlx::FromRow)]
struct Attempt {
    id: Uuid,
    org_id: Uuid,
    environment_id: Uuid,
    delivery_id: Uuid,
    ordinal: i32,
    url: String,
    status_code: Option<i32>,
    error: Option<String>,
    response_excerpt: Option<String>,
    latency_ms: Option<i32>,
    started_at: DateTime<Utc>,
    finished_at: Option<DateTime<Utc>>,
}

#[derive(Serialize, sqlx::FromRow)]
struct Described {
    #[serde(flatten)]
    #[sqlx(flatten)]
    delivery: Delivery,
    endpoint_name: String,
    #[serde(rename = "type")]
    #[sqlx(rename = "type")]
    kind: String,
}

#[derive(Serialize)]
struct Detail {
    #[serde(flatten)]
    delivery: Described,
    attempts: Vec<Attempt>,
}

const LISTED: &str = "select d.*, e.name as endpoint_name, o.type
     from webhook_deliveries d
     join webhook_endpoints e on e.id = d.endpoint_id
     join event_outbox o on o.id = d.event_id";

pub async fn events_of(app: &App, tenant: Tenant, email: Uuid) -> Result<Vec<Uuid>> {
    Ok(sqlx::query_scalar(
        "select id from event_outbox where org_id = $1 and environment_id = $2 and data ->> 'email_id' = $3
         order by created_at desc limit 1000",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(email.to_string())
    .fetch_all(&app.db)
    .await?)
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Pending,
    Delivering,
    Delivered,
    Failed,
}

impl Status {
    fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Delivering => "delivering",
            Self::Delivered => "delivered",
            Self::Failed => "failed",
        }
    }
}

#[derive(Deserialize)]
struct Filter {
    endpoint_id: Option<Uuid>,
    status: Option<Status>,
    #[serde(rename = "type")]
    kind: Option<String>,
    event_id: Option<Uuid>,
    email_id: Option<Uuid>,
    from: Option<String>,
    to: Option<String>,
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(page): Params<NumberedQuery>,
    Params(filter): Params<Filter>,
) -> Result<Json<Rows<Listed>>> {
    let page = Numbered::try_from(page)?;
    let mut query = QueryBuilder::<Postgres>::new(LISTED);
    query.push(" where true");
    if let Some(id) = filter.endpoint_id {
        query.push(" and d.endpoint_id = ").push_bind(id);
    }
    if let Some(status) = filter.status {
        query.push(" and d.status = ").push_bind(status.as_str());
    }
    if let Some(kind) = &filter.kind {
        match kind.strip_suffix('*') {
            Some(prefix) => query
                .push(" and starts_with(o.type, ")
                .push_bind(prefix)
                .push(")"),
            None => query.push(" and o.type = ").push_bind(kind),
        };
    }
    if let Some(id) = filter.event_id {
        query.push(" and d.event_id = ").push_bind(id);
    }
    if let Some(id) = filter.email_id {
        let events = events_of(&app, principal.tenant, id).await?;
        query
            .push(" and d.event_id = any(")
            .push_bind(events)
            .push(")");
    }
    if let Some(from) = instant("from", filter.from.as_deref())? {
        query.push(" and d.created_at >= ").push_bind(from);
    }
    if let Some(to) = instant("to", filter.to.as_deref())? {
        query.push(" and d.created_at <= ").push_bind(to);
    }
    query
        .push(" order by d.created_at desc, d.id desc limit ")
        .push_bind(page.limit)
        .push(" offset ")
        .push_bind(page.offset());
    let mut tx = app.tenant(principal.tenant).await?;
    let deliveries = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(page.rows(deliveries)))
}

async fn retrieve(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Detail>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let delivery = QueryBuilder::<Postgres>::new(LISTED)
        .push(" where d.id = ")
        .push_bind(id)
        .build_query_as()
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Delivery"))?;
    let attempts =
        sqlx::query_as("select * from webhook_attempts where delivery_id = $1 order by ordinal")
            .bind(id)
            .fetch_all(&mut *tx)
            .await?;
    tx.commit().await?;
    Ok(Json(Detail { delivery, attempts }))
}

async fn replay(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<(StatusCode, Json<Value>)> {
    principal.require(Action::ManageIntegrations)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let found: Option<(String, bool)> = sqlx::query_as(
        "select d.status, e.enabled from webhook_deliveries d
         join webhook_endpoints e on e.id = d.endpoint_id where d.id = $1 for update of d",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    match found {
        None => return Err(refused("The delivery was not found.")),
        Some((status, _)) if status == "delivering" => {
            return Err(refused("Wait for the active attempt to finish."));
        }
        Some((_, false)) => {
            return Err(refused("Enable the endpoint again before replaying."));
        }
        Some(_) => {}
    }
    sqlx::query(
        "update webhook_deliveries set status = 'pending', cycle_attempts = 0, replays = replays + 1,
            replaying = false, resume_at = null, next_attempt_at = now(), error = null, delivered_at = null
         where id = $1",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    audit::record(&mut tx, &principal, "webhook.replayed", id).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok((
        StatusCode::CREATED,
        Json(json!({"id": id, "replayed": true})),
    ))
}
