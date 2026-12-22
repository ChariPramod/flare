use axum::{Json, extract::State};
use chrono::{DateTime, TimeDelta, Utc};
use flare_core::{ApiError, App, Params, Principal, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const DEFAULT_DAYS: i64 = 7;
const MOST_DAYS: i64 = 90;

#[derive(Deserialize)]
pub struct Window {
    days: Option<i64>,
}

#[derive(Serialize, sqlx::FromRow)]
struct Health {
    workflow_id: String,
    runs: i64,
    completed: i64,
    failed: i64,
    running: i64,
    last_run_at: DateTime<Utc>,
}

pub async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(window): Params<Window>,
) -> Result<Json<Value>> {
    let days = window.days.unwrap_or(DEFAULT_DAYS);
    if !(1..=MOST_DAYS).contains(&days) {
        return Err(ApiError::validation(format!(
            "The `days` must be between 1 and {MOST_DAYS}."
        )));
    }
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<Health> = sqlx::query_as(
        "select workflow_id, count(*) as runs, count(*) filter (where status = 'completed') as completed,
            count(*) filter (where status = 'failed') as failed,
            count(*) filter (where status in ('queued', 'waiting')) as running, max(created_at) as last_run_at
         from workflow_executions where created_at >= $1 group by workflow_id order by workflow_id",
    )
    .bind(Utc::now() - TimeDelta::days(days))
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(json!({"object": "list", "days": days, "data": rows})))
}
