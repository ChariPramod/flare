use axum::{Json, Router, extract::State, routing::get};
use chrono::{DateTime, Duration, Utc};
use flare_core::{ApiError, App, Listing, Params, Principal, Result, range};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

const DEFAULT_DAYS: i64 = 7;
const DEFAULT_LIMIT: i64 = 20;

pub fn router() -> Router<App> {
    Router::new().route("/logs/errors", get(list))
}

#[derive(Deserialize)]
struct Filter {
    from: Option<String>,
    to: Option<String>,
    limit: Option<i64>,
}

#[derive(sqlx::FromRow)]
struct Row {
    method: String,
    route: String,
    status: i32,
    name: String,
    count: i64,
    first_at: DateTime<Utc>,
    last_at: DateTime<Utc>,
    log_id: Uuid,
    message: Option<String>,
}

#[derive(Serialize)]
struct Group {
    method: String,
    endpoint: String,
    response_status: i32,
    name: String,
    count: i64,
    first_at: DateTime<Utc>,
    last_at: DateTime<Utc>,
    example: Value,
}

impl From<Row> for Group {
    fn from(row: Row) -> Self {
        Self {
            method: row.method,
            endpoint: row.route,
            response_status: row.status,
            name: row.name,
            count: row.count,
            first_at: row.first_at,
            last_at: row.last_at,
            example: json!({"log_id": row.log_id, "message": row.message}),
        }
    }
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(filter): Params<Filter>,
) -> Result<Json<Listing<Group>>> {
    let limit = filter.limit.unwrap_or(DEFAULT_LIMIT);
    if !(1..=100).contains(&limit) {
        return Err(ApiError::validation(
            "The `limit` must be between 1 and 100.",
        ));
    }
    let (from, to) = range::window(filter.from.as_deref(), filter.to.as_deref())?;
    let to = to.unwrap_or_else(Utc::now);
    let from = from.unwrap_or(to - Duration::days(DEFAULT_DAYS));
    let mut tx = app.tenant(principal.tenant).await?;
    let mut rows: Vec<Row> = sqlx::query_as(
        "with failed as (select id, method, coalesce(route, path) as route, status, created_at,
            coalesce(response_body->>'name', response_body->>'code', response_body->>'error',
                'http_' || status) as name, response_body->'message' as message
            from request_logs where status >= 400 and created_at >= $1 and created_at < $2)
         select method, route, status, name, count(*) as count, min(created_at) as first_at,
            max(created_at) as last_at, (array_agg(id order by created_at desc, id))[1] as log_id,
            (array_agg(case jsonb_typeof(message) when 'string' then message #>> '{}'
                when 'array' then message->>0 end order by created_at desc, id))[1] as message
         from failed group by method, route, status, name
         order by count desc, last_at desc, method, route, name limit $3",
    )
    .bind(from)
    .bind(to)
    .bind(limit + 1)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let has_more = rows.len() as i64 > limit;
    rows.truncate(limit as usize);
    Ok(Json(Listing {
        object: "list",
        has_more,
        data: rows.into_iter().map(Group::from).collect(),
    }))
}
