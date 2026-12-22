use axum::{Json, extract::State};
use chrono::{DateTime, Utc};
use flare_core::{ApiError, App, Id, Principal, Result};
use flare_delivery::EnvironmentSettings;
use serde::Serialize;
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(sqlx::FromRow)]
struct Totals {
    name: String,
    expires_at: Option<DateTime<Utc>>,
    last_used_at: Option<DateTime<Utc>>,
    last_used_ip: Option<String>,
    requests: i64,
    errors: i64,
}

#[derive(sqlx::FromRow)]
struct Failure {
    id: Uuid,
    created_at: DateTime<Utc>,
    method: String,
    path: String,
    status: i32,
    name: Option<String>,
    message: Option<String>,
}

#[derive(Serialize, sqlx::FromRow)]
struct Endpoint {
    method: String,
    endpoint: String,
    requests: i64,
    errors: i64,
}

pub async fn usage(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Value>> {
    principal.require_key_management()?;
    let mut tx = app.tenant(principal.tenant).await?;
    let settings = EnvironmentSettings::load(&app, &mut tx, principal.tenant).await?;
    let days = settings
        .log_retention_days
        .unwrap_or(app.config.log_retention_days);
    let totals: Totals = sqlx::query_as(
        "select k.name, k.expires_at, k.last_used_at, k.last_used_ip, l.requests, l.errors
         from api_keys k cross join lateral (
            select count(*) as requests, count(*) filter (where r.status >= 400) as errors
            from request_logs r where r.org_id = k.org_id and r.environment_id = k.environment_id and r.key_id = k.id
         ) l where k.id = $1",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| ApiError::not_found("API key"))?;
    let failure: Option<Failure> = sqlx::query_as(
        "select id, created_at, method, path, status, response_body->>'name' as name,
            response_body->>'message' as message
         from request_logs where org_id = $1 and environment_id = $2 and key_id = $3 and status >= 400
         order by created_at desc limit 1",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let by_endpoint: Vec<Endpoint> = sqlx::query_as(
        "select method, coalesce(route, path) as endpoint, count(*) as requests,
            count(*) filter (where status >= 400) as errors
         from request_logs where org_id = $1 and environment_id = $2 and key_id = $3
         group by 1, 2 order by 3 desc, 1, 2 limit 5",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let last_error = failure.map(|failure| {
        json!({
            "log_id": failure.id,
            "created_at": failure.created_at,
            "method": failure.method,
            "endpoint": failure.path,
            "status": failure.status,
            "name": failure.name,
            "message": failure.message,
        })
    });
    Ok(Json(json!({
        "object": "api_key_usage",
        "api_key_id": id,
        "name": totals.name,
        "expires_at": totals.expires_at,
        "last_used_at": totals.last_used_at,
        "last_used_ip": totals.last_used_ip,
        "days": days,
        "requests": totals.requests,
        "errors": totals.errors,
        "last_error": last_error,
        "by_endpoint": by_endpoint,
    })))
}
