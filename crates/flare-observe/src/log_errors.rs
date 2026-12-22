use crate::{
    mistakes::{EMAIL, LINK, LONG_ID, NUMBER, UUID},
    v1::{Origin, Source},
};
use axum::{Json, Router, extract::State, routing::get};
use chrono::{DateTime, Duration, Utc};
use flare_core::{ApiError, App, Listing, Params, Principal, Result, range};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

const DEFAULT_DAYS: i64 = 7;
const DEFAULT_LIMIT: i64 = 20;
const LONGEST_KEY: i32 = 200;
const GROUPED: &str = r"with failed as (
        select id, method, coalesce(route, path) as route, status, created_at,
            coalesce(response_body->>'name', response_body->>'code', response_body->>'error', 'http_' || status) as name,
            case jsonb_typeof(response_body->'message') when 'string' then response_body->>'message'
                when 'array' then response_body->'message'->>0 end as message
        from request_logs where status >= 400 and created_at >= $1 and created_at < $2
            and ($10::uuid is null or key_id = $10) and ($11::boolean is null or (key_id is not null) = $11)
            and ($12::text is null or $12 in (path, route)) and ($13::text is null or starts_with(path, $13))
    ), same_text as materialized (
        select method, route, status, name,
            case when length(message) > $4 then regexp_replace(left(message, $4), '\S*$', '') else message end as message,
            count(*) as count, min(created_at) as first_at, max(created_at) as last_at,
            (array_agg(id order by created_at desc, id))[1] as log_id
        from failed group by 1, 2, 3, 4, 5
    ), named as (
        select method, route, status, name, count, first_at, last_at, log_id,
            regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(message,
                $5, '{link}', 'gi'), $6, '{address}', 'g'), $7, '{id}', 'gi'), $8, '{id}', 'g'), $9, '{number}', 'g') as mistake
        from same_text
    ), grouped as (
        select method, route, status, name, mistake, sum(count)::bigint as count, min(first_at) as first_at,
            max(last_at) as last_at, (array_agg(log_id order by last_at desc, log_id))[1] as log_id
        from named group by method, route, status, name, mistake
        order by count desc, last_at desc, method, route, name, mistake limit $3
    )
    select g.method, g.route, g.status, g.name, g.count, g.first_at, g.last_at, g.log_id,
        case jsonb_typeof(l.response_body->'message') when 'string' then l.response_body->>'message'
            when 'array' then l.response_body->'message'->>0 end as message
    from grouped g join request_logs l on l.id = g.log_id
    order by g.count desc, g.last_at desc, g.method, g.route, g.name, g.mistake";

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
    Params(origin): Params<Origin>,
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
    let mut rows: Vec<Row> = sqlx::query_as(GROUPED)
        .bind(from)
        .bind(to)
        .bind(limit + 1)
        .bind(LONGEST_KEY)
        .bind(LINK)
        .bind(EMAIL)
        .bind(UUID)
        .bind(LONG_ID)
        .bind(NUMBER)
        .bind(origin.api_key_id)
        .bind(origin.source.map(|source| source == Source::Key))
        .bind(origin.path.as_deref().filter(|path| !path.ends_with('*')))
        .bind(
            origin
                .path
                .as_deref()
                .and_then(|path| path.strip_suffix('*')),
        )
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
