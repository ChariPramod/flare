use crate::{
    audit,
    deliver::RETRY_SECONDS,
    events::{Event, OutboxRow, check_filters, enrich, push_filters},
    fanout::{Subscription, queue},
    range,
    webhooks::{not_found, resolve_alert},
};
use axum::{
    Json, Router,
    extract::{FromRequestParts, Path, State},
    http::request::Parts,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Body, Id, Listing, Page, Params, Principal, Result, Tenant,
    db::Tx,
    page::{Cursor, PageQuery},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Postgres, QueryBuilder};
use uuid::Uuid;

const MAX_REPLAY: i64 = 10_000;
const SCAN: i64 = 500;
const LEAD: chrono::Duration = chrono::Duration::minutes(5);

pub fn router() -> Router<App> {
    Router::new()
        .route("/webhooks/{id}/events", get(list))
        .route("/webhooks/{id}/events/{event_id}", get(retrieve))
        .route("/webhooks/{id}/events/{event_id}/replay", post(replay))
        .route("/webhooks/{id}/events/{event_id}/attempts", get(attempts))
        .route("/webhooks/{id}/replay", post(replay_many))
        .route("/webhooks/{id}/resume", post(resume))
        .route("/webhooks/{id}/health", get(health))
}

struct EventPath {
    endpoint_id: Uuid,
    event_id: Uuid,
}

impl<S: Send + Sync> FromRequestParts<S> for EventPath {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self> {
        let Path((endpoint_id, event_id)) = Path::<(Uuid, Uuid)>::from_request_parts(parts, state)
            .await
            .map_err(|_| ApiError::validation("The webhook and event ids must be valid UUIDs."))?;
        Ok(Self {
            endpoint_id,
            event_id,
        })
    }
}

fn event_not_found() -> ApiError {
    ApiError::not_found("Webhook event")
}

async fn endpoint_enabled(tx: &mut Tx, id: Uuid) -> Result<bool> {
    sqlx::query_scalar("select enabled from webhook_endpoints where id = $1 for key share")
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(not_found)
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum EventStatus {
    Pending,
    Attempting,
    Success,
    Failed,
}

#[derive(Deserialize)]
struct EventQuery {
    limit: Option<i64>,
    after: Option<Uuid>,
    before: Option<Uuid>,
    status: Option<EventStatus>,
    #[serde(rename = "type")]
    kind: Option<String>,
}

#[derive(sqlx::FromRow)]
struct EventRow {
    id: Uuid,
    #[sqlx(rename = "type")]
    kind: String,
    created_at: DateTime<Utc>,
    status: String,
    attempts: i32,
    error: Option<String>,
    next_attempt_at: DateTime<Utc>,
}

#[derive(Serialize)]
struct EventSummary {
    id: Uuid,
    #[serde(rename = "type")]
    kind: String,
    created_at: DateTime<Utc>,
    status: &'static str,
    next_attempt_at: Option<DateTime<Utc>>,
    attempts: i32,
    error: Option<String>,
}

impl From<EventRow> for EventSummary {
    fn from(row: EventRow) -> Self {
        let (status, waiting) = match row.status.as_str() {
            "delivered" => ("success", false),
            "failed" => ("failed", false),
            "delivering" => ("attempting", false),
            _ if row.attempts > 0 => ("attempting", true),
            _ => ("pending", true),
        };
        Self {
            id: row.id,
            kind: row.kind,
            created_at: row.created_at,
            status,
            next_attempt_at: waiting.then_some(row.next_attempt_at),
            attempts: row.attempts,
            error: row.error,
        }
    }
}

const EVENTS: &str = "select event_outbox.id, event_outbox.type, event_outbox.created_at, d.status,
        d.attempts, d.error, d.next_attempt_at
     from event_outbox join webhook_deliveries d on d.event_id = event_outbox.id
     where d.endpoint_id = ";

async fn list(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Params(filter): Params<EventQuery>,
) -> Result<Json<Listing<EventSummary>>> {
    let page = Page::try_from(PageQuery {
        limit: filter.limit,
        after: filter.after,
        before: filter.before,
    })?;
    let mut query = QueryBuilder::<Postgres>::new(EVENTS);
    query.push_bind(id);
    match filter.status {
        Some(EventStatus::Pending) => query.push(" and d.status = 'pending' and d.attempts = 0"),
        Some(EventStatus::Attempting) => query
            .push(" and (d.status = 'delivering' or (d.status = 'pending' and d.attempts > 0))"),
        Some(EventStatus::Success) => query.push(" and d.status = 'delivered'"),
        Some(EventStatus::Failed) => query.push(" and d.status = 'failed'"),
        None => &mut query,
    };
    if let Some(kind) = filter.kind {
        let kinds = [kind];
        check_filters(&kinds)?;
        push_filters(&mut query, "event_outbox.type", &kinds);
    }
    page.push(&mut query, "event_outbox");
    let mut tx = app.tenant(principal.tenant).await?;
    endpoint_enabled(&mut tx, id).await?;
    let rows: Vec<EventRow> = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(page.finish(rows).map(EventSummary::from)))
}

async fn retrieve(
    State(app): State<App>,
    principal: Principal,
    path: EventPath,
) -> Result<Json<Value>> {
    let mut query = QueryBuilder::<Postgres>::new(EVENTS);
    query.push_bind(path.endpoint_id);
    query.push(" and d.event_id = ").push_bind(path.event_id);
    let mut tx = app.tenant(principal.tenant).await?;
    let row: EventRow = query
        .build_query_as()
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(event_not_found)?;
    let payload: String = sqlx::query_scalar(
        "select payload from webhook_deliveries where endpoint_id = $1 and event_id = $2",
    )
    .bind(path.endpoint_id)
    .bind(path.event_id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    let mut body = serde_json::to_value(EventSummary::from(row))?;
    body["object"] = "webhook_event".into();
    body["payload"] = serde_json::from_str(&payload).unwrap_or_else(|_| payload.into());
    Ok(Json(body))
}

fn disabled() -> ApiError {
    ApiError::validation("The webhook is disabled, so nothing can be replayed to it.")
        .hint("Turn it on first with POST /webhooks/{id}/resume.")
}

async fn replay(
    State(app): State<App>,
    principal: Principal,
    path: EventPath,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let delivery: Option<(Uuid, String)> = sqlx::query_as(
        "select id, status from webhook_deliveries where endpoint_id = $1 and event_id = $2 for update",
    )
    .bind(path.endpoint_id)
    .bind(path.event_id)
    .fetch_optional(&mut *tx)
    .await?;
    let (id, status) = delivery.ok_or_else(event_not_found)?;
    if !endpoint_enabled(&mut tx, path.endpoint_id).await? {
        return Err(disabled());
    }
    if status == "delivering" {
        return Err(ApiError::conflict(
            "concurrent_delivery",
            "The event is being delivered right now.",
        )
        .hint("Wait a few seconds, then check its status before replaying it."));
    }
    sqlx::query(
        "update webhook_deliveries set status = 'pending', replaying = true, replays = replays + 1,
            resume_at = case when replaying then resume_at when status = 'pending' then next_attempt_at end,
            next_attempt_at = now()
         where id = $1",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    audit::record(&mut tx, &principal, "webhook.replayed", path.event_id).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok(Json(
        json!({"object": "webhook_event", "id": path.event_id}),
    ))
}

#[derive(Deserialize)]
struct AttemptQuery {
    limit: Option<i64>,
    after: Option<Uuid>,
    before: Option<Uuid>,
}

#[derive(Serialize, sqlx::FromRow)]
struct AttemptRow {
    id: Uuid,
    http_status_code: Option<i32>,
    response: Option<String>,
    sent_at: DateTime<Utc>,
    number: i32,
    endpoint: String,
    latency_ms: Option<i32>,
    error: Option<String>,
}

async fn attempts(
    State(app): State<App>,
    principal: Principal,
    path: EventPath,
    Params(filter): Params<AttemptQuery>,
) -> Result<Json<Listing<AttemptRow>>> {
    let page = Page::try_from(PageQuery {
        limit: filter.limit,
        after: filter.after,
        before: filter.before,
    })?;
    let mut query = QueryBuilder::<Postgres>::new(
        "select id, status_code as http_status_code, response_excerpt as response,
            started_at as sent_at, ordinal as number, url as endpoint, latency_ms, error
         from webhook_attempts where delivery_id = ",
    );
    let mut tx = app.tenant(principal.tenant).await?;
    let delivery_id: Uuid = sqlx::query_scalar(
        "select id from webhook_deliveries where endpoint_id = $1 and event_id = $2",
    )
    .bind(path.endpoint_id)
    .bind(path.event_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(event_not_found)?;
    query.push_bind(delivery_id);
    let (comparison, direction, cursor) = match page.cursor {
        Cursor::Start => ("", "desc", None),
        Cursor::After(id) => ("<", "desc", Some(id)),
        Cursor::Before(id) => (">", "asc", Some(id)),
    };
    if let Some(id) = cursor {
        query
            .push(" and ordinal ")
            .push(comparison)
            .push(" (select c.ordinal from webhook_attempts c where c.id = ")
            .push_bind(id)
            .push(")");
    }
    query
        .push(" order by ordinal ")
        .push(direction)
        .push(" limit ")
        .push_bind(page.limit + 1);
    let rows: Vec<AttemptRow> = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(page.finish(rows)))
}

#[derive(Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Replayed {
    #[default]
    Failed,
    Success,
    Missed,
    All,
}

#[derive(Deserialize)]
struct ReplayMany {
    #[serde(default)]
    status: Replayed,
    from: Option<String>,
    to: Option<String>,
    #[serde(default)]
    events: Vec<String>,
}

struct Range {
    from: Option<DateTime<Utc>>,
    to: Option<DateTime<Utc>>,
    events: Vec<String>,
}

impl Range {
    fn push(&self, query: &mut QueryBuilder<Postgres>) {
        if let Some(from) = self.from {
            query.push(" and o.created_at >= ").push_bind(from);
        }
        if let Some(to) = self.to {
            query.push(" and o.created_at < ").push_bind(to);
        }
        push_filters(query, "o.type", &self.events);
    }
}

async fn replay_many(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(input): Body<ReplayMany>,
) -> Result<Json<Value>> {
    let (from, to) = range::window(input.from.as_deref(), input.to.as_deref())?;
    if !input.events.is_empty() {
        check_filters(&input.events)?;
    }
    if input.status != Replayed::Failed && from.is_none() {
        return Err(ApiError::missing_field("from")
            .hint("Only failed deliveries can be replayed without a time range."));
    }
    let range = Range {
        from,
        to,
        events: input.events,
    };
    let mut tx = app.tenant(principal.tenant).await?;
    if !endpoint_enabled(&mut tx, id).await? {
        return Err(disabled());
    }
    let (queued, next_from) = if input.status == Replayed::Missed {
        queue_missed(&mut tx, principal.tenant, id, &range).await?
    } else {
        restart(&mut tx, id, input.status, &range).await?
    };
    audit::record(&mut tx, &principal, "webhook.replayed", id).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok(Json(json!({
        "object": "webhook_replay",
        "webhook_id": id,
        "queued": queued,
        "has_more": next_from.is_some(),
        "next_from": next_from,
    })))
}

#[derive(Deserialize)]
struct Resume {
    #[serde(default)]
    replay_missed: bool,
}

async fn resume(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(input): Body<Resume>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let enabled: bool =
        sqlx::query_scalar("select enabled from webhook_endpoints where id = $1 for update")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(not_found)?;
    let failing_since: Option<DateTime<Utc>> = sqlx::query_scalar(
        "select coalesce((details->>'failing_since')::timestamptz, created_at) from operation_alerts
         where resource_id = $1 and kind = 'webhook.disabled' and resolved_at is null
         order by created_at desc limit 1",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let from = failing_since.map(|at| at - LEAD);
    if input.replay_missed && from.is_none() {
        return Err(ApiError::validation(match enabled {
            true => "The webhook is not paused, so it has not missed anything.",
            false => "A person turned this webhook off, so Flare does not know what to replay.",
        })
        .hint("Resume it without `replay_missed`, then call POST /webhooks/{id}/replay with `\"status\": \"missed\"` and a `from` date."));
    }
    sqlx::query(
        "update webhook_endpoints set enabled = true, disabled_reason = null, failing_since = null,
            updated_at = now() where id = $1",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    resolve_alert(&mut tx, id).await?;
    let mut queued = 0;
    let mut next_from = None;
    if input.replay_missed {
        let range = Range {
            from,
            to: None,
            events: Vec::new(),
        };
        let (failed, failed_next) = restart(&mut tx, id, Replayed::Failed, &range).await?;
        let (missed, missed_next) = queue_missed(&mut tx, principal.tenant, id, &range).await?;
        queued = failed + missed;
        next_from = failed_next.into_iter().chain(missed_next).min();
    }
    audit::record(&mut tx, &principal, "webhook.resumed", id).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok(Json(json!({
        "object": "webhook",
        "id": id,
        "status": "enabled",
        "queued": queued,
        "has_more": next_from.is_some(),
        "next_from": next_from,
    })))
}

async fn restart(
    tx: &mut Tx,
    endpoint_id: Uuid,
    status: Replayed,
    range: &Range,
) -> Result<(u64, Option<DateTime<Utc>>)> {
    let mut query = QueryBuilder::<Postgres>::new(
        "with old as materialized (select d.id, o.created_at
            from webhook_deliveries d join event_outbox o on o.id = d.event_id where d.endpoint_id = ",
    );
    query.push_bind(endpoint_id).push(match status {
        Replayed::Success => " and d.status = 'delivered'",
        Replayed::All => " and d.status in ('delivered', 'failed')",
        Replayed::Failed | Replayed::Missed => " and d.status = 'failed'",
    });
    range.push(&mut query);
    query
        .push(" order by o.created_at limit ")
        .push_bind(MAX_REPLAY)
        .push(
            " for update of d skip locked)
             update webhook_deliveries d set status = 'pending', cycle_attempts = 0, replaying = false,
                resume_at = null, replays = replays + 1, next_attempt_at = now()
             from old where d.id = old.id returning old.created_at",
        );
    let replayed: Vec<DateTime<Utc>> = query.build_query_scalar().fetch_all(&mut **tx).await?;
    let next_from = (replayed.len() as i64 == MAX_REPLAY)
        .then(|| replayed.iter().max().copied())
        .flatten();
    Ok((replayed.len() as u64, next_from))
}

async fn queue_missed(
    tx: &mut Tx,
    tenant: Tenant,
    endpoint_id: Uuid,
    range: &Range,
) -> Result<(u64, Option<DateTime<Utc>>)> {
    let subscription: Subscription = sqlx::query_as(
        "select id, events, domain_ids, tags, created_at from webhook_endpoints where id = $1",
    )
    .bind(endpoint_id)
    .fetch_one(&mut **tx)
    .await?;
    let mut queued = 0;
    let mut cursor: Option<(DateTime<Utc>, Uuid)> = None;
    for _ in 0..MAX_REPLAY / SCAN {
        let mut query = QueryBuilder::<Postgres>::new(
            "select o.id, o.type, o.data, o.created_at, o.target_endpoint_id from event_outbox o
             where o.dispatched_at is not null and not o.test and o.target_endpoint_id is null
                and not exists(select 1 from webhook_deliveries d
                    where d.event_id = o.id and d.endpoint_id = ",
        );
        query.push_bind(endpoint_id).push(")");
        range.push(&mut query);
        push_filters(&mut query, "o.type", &subscription.events);
        if let Some((at, id)) = cursor {
            query
                .push(" and (o.created_at, o.id) > (")
                .push_bind(at)
                .push(", ")
                .push_bind(id)
                .push(")");
        }
        query
            .push(" order by o.created_at, o.id limit ")
            .push_bind(SCAN);
        let rows: Vec<OutboxRow> = query.build_query_as().fetch_all(&mut **tx).await?;
        let full = rows.len() as i64 == SCAN;
        cursor = rows.last().map(|row| (row.created_at, row.id));
        let events = enrich(tx, rows).await?;
        let wanted: Vec<(Uuid, &Event)> = events
            .iter()
            .filter(|event| subscription.covers(event))
            .map(|event| (endpoint_id, event))
            .collect();
        queued += queue(tx, tenant, &wanted).await?;
        if !full {
            return Ok((queued, None));
        }
    }
    Ok((queued, cursor.map(|(at, _)| at)))
}

#[derive(sqlx::FromRow)]
struct Health {
    attempts: i64,
    succeeded: i64,
    p50: Option<f64>,
    p95: Option<f64>,
}

#[derive(Serialize, sqlx::FromRow)]
struct LastError {
    at: DateTime<Utc>,
    http_status_code: Option<i32>,
    error: Option<String>,
    response: Option<String>,
}

async fn health(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let (enabled, disabled_reason, failing_since): (bool, Option<String>, Option<DateTime<Utc>>) =
        sqlx::query_as(
            "select enabled, disabled_reason, failing_since from webhook_endpoints where id = $1",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(not_found)?;
    let recent: Health = sqlx::query_as(
        "select count(*) as attempts, count(*) filter (where a.error is null) as succeeded,
            percentile_cont(0.5) within group (order by a.latency_ms) as p50,
            percentile_cont(0.95) within group (order by a.latency_ms) as p95
         from webhook_attempts a join webhook_deliveries d on d.id = a.delivery_id
         where d.endpoint_id = $1 and a.finished_at is not null and a.started_at > now() - interval '24 hours'",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    let last_error: Option<LastError> = sqlx::query_as(
        "select a.started_at as at, a.status_code as http_status_code, a.error, a.response_excerpt as response
         from webhook_attempts a join webhook_deliveries d on d.id = a.delivery_id
         where d.endpoint_id = $1 and a.error is not null order by a.started_at desc limit 1",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let (last_success, waiting, failed, oldest): (
        Option<DateTime<Utc>>,
        i64,
        i64,
        Option<DateTime<Utc>>,
    ) = sqlx::query_as(
        "select max(delivered_at), count(*) filter (where status in ('pending', 'delivering')),
            count(*) filter (where status = 'failed'),
            min(created_at) filter (where status in ('pending', 'delivering'))
         from webhook_deliveries where endpoint_id = $1",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    let rate = (recent.attempts > 0)
        .then(|| (recent.succeeded as f64 / recent.attempts as f64 * 10_000.0).round() / 100.0);
    let status = match rate {
        _ if !enabled => "disabled",
        None => "idle",
        Some(rate) if rate >= 99.0 => "healthy",
        Some(rate) if rate >= 50.0 => "degraded",
        Some(_) => "failing",
    };
    Ok(Json(json!({
        "object": "webhook_health",
        "webhook_id": id,
        "status": status,
        "disabled_reason": disabled_reason,
        "failing_since": failing_since,
        "window_hours": 24,
        "attempts": recent.attempts,
        "success_rate": rate,
        "latency_ms": {"p50": recent.p50.map(f64::round), "p95": recent.p95.map(f64::round)},
        "last_success_at": last_success,
        "last_error": last_error,
        "waiting": waiting,
        "failed": failed,
        "oldest_waiting_at": oldest,
        "retry_schedule_seconds": RETRY_SECONDS,
    })))
}
