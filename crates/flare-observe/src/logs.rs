use crate::range;
use axum::{Json, Router, extract::State, routing::get};
use chrono::{DateTime, Utc};
use flare_core::{ApiError, App, Id, Listing, Page, Params, Principal, Result, page::PageQuery};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Postgres, QueryBuilder};
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new()
        .route("/logs", get(list))
        .route("/logs/{id}", get(retrieve))
}

#[derive(Deserialize)]
struct Filter {
    limit: Option<i64>,
    after: Option<Uuid>,
    before: Option<Uuid>,
    status: Option<String>,
    method: Option<String>,
    #[serde(alias = "path")]
    endpoint: Option<String>,
    #[serde(alias = "key_id")]
    api_key_id: Option<Uuid>,
    from: Option<String>,
    to: Option<String>,
}

#[derive(sqlx::FromRow)]
struct Row {
    id: Uuid,
    created_at: DateTime<Utc>,
    path: String,
    method: String,
    status: i32,
    user_agent: Option<String>,
    latency_ms: i32,
    key_id: Option<Uuid>,
    key_name: Option<String>,
}

#[derive(Serialize)]
struct Log {
    id: Uuid,
    created_at: DateTime<Utc>,
    endpoint: String,
    method: String,
    response_status: i32,
    user_agent: Option<String>,
    latency_ms: i32,
    api_key: Option<Value>,
}

impl From<Row> for Log {
    fn from(row: Row) -> Self {
        Self {
            id: row.id,
            created_at: row.created_at,
            endpoint: row.path,
            method: row.method,
            response_status: row.status,
            user_agent: row.user_agent,
            latency_ms: row.latency_ms,
            api_key: row.key_id.map(|id| json!({"id": id, "name": row.key_name})),
        }
    }
}

const LOGS: &str =
    "select request_logs.id, request_logs.created_at, request_logs.path, request_logs.method,
        request_logs.status, request_logs.user_agent, request_logs.latency_ms, request_logs.key_id,
        k.name as key_name
     from request_logs left join api_keys k on k.id = request_logs.key_id where true";

fn statuses(value: &str) -> Result<(i32, i32)> {
    let invalid = || {
        ApiError::validation(
            "The `status` must be an HTTP status such as `404` or a class such as `4xx`.",
        )
    };
    if let Some(class) = value.to_ascii_lowercase().strip_suffix("xx") {
        let class: i32 = class.parse().map_err(|_| invalid())?;
        return (1..=5)
            .contains(&class)
            .then_some((class * 100, class * 100 + 99))
            .ok_or_else(invalid);
    }
    let status: i32 = value.parse().map_err(|_| invalid())?;
    (100..=599)
        .contains(&status)
        .then_some((status, status))
        .ok_or_else(invalid)
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(filter): Params<Filter>,
) -> Result<Json<Listing<Log>>> {
    let page = Page::try_from(PageQuery {
        limit: filter.limit,
        after: filter.after,
        before: filter.before,
    })?;
    let mut query = QueryBuilder::<Postgres>::new(LOGS);
    if let Some(status) = &filter.status {
        let (low, high) = statuses(status)?;
        query
            .push(" and request_logs.status between ")
            .push_bind(low)
            .push(" and ")
            .push_bind(high);
    }
    if let Some(method) = filter.method {
        query
            .push(" and request_logs.method = ")
            .push_bind(method.to_ascii_uppercase());
    }
    if let Some(endpoint) = filter.endpoint {
        match endpoint.strip_suffix('*') {
            Some(prefix) => query
                .push(" and starts_with(request_logs.path, ")
                .push_bind(prefix.to_owned())
                .push(")"),
            None => query.push(" and request_logs.path = ").push_bind(endpoint),
        };
    }
    if let Some(id) = filter.api_key_id {
        query.push(" and request_logs.key_id = ").push_bind(id);
    }
    let (from, to) = range::window(filter.from.as_deref(), filter.to.as_deref())?;
    if let Some(from) = from {
        query
            .push(" and request_logs.created_at >= ")
            .push_bind(from);
    }
    if let Some(to) = to {
        query.push(" and request_logs.created_at < ").push_bind(to);
    }
    page.push(&mut query, "request_logs");
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<Row> = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(page.finish(rows).map(Log::from)))
}

async fn retrieve(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let mut query = QueryBuilder::<Postgres>::new(LOGS);
    query.push(" and request_logs.id = ").push_bind(id);
    let row: Row = query
        .build_query_as()
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Log"))?;
    let (request, response): (Option<Value>, Option<Value>) =
        sqlx::query_as("select request_body, response_body from request_logs where id = $1")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    tx.commit().await?;
    let request = request.unwrap_or_default();
    let mut body = serde_json::to_value(Log::from(row))?;
    body["object"] = "log".into();
    body["request_body"] = request["body"].clone();
    body["query"] = request["query"]
        .as_object()
        .cloned()
        .unwrap_or_default()
        .into();
    body["response_body"] = response.unwrap_or_default();
    Ok(Json(body))
}
