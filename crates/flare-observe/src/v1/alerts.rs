use axum::{Json, Router, extract::State, routing::get};
use chrono::{DateTime, Utc};
use flare_core::{App, Principal, Result};
use serde::Serialize;
use serde_json::Value;
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new().route("/v1/operation-alerts", get(list))
}

#[derive(Serialize, sqlx::FromRow)]
struct Alert {
    id: Uuid,
    org_id: Uuid,
    environment_id: Uuid,
    kind: String,
    resource_id: Uuid,
    message: String,
    created_at: DateTime<Utc>,
    resolved_at: Option<DateTime<Utc>>,
    rule_id: Option<Uuid>,
    details: Option<Value>,
    email_pending: bool,
}

async fn list(State(app): State<App>, principal: Principal) -> Result<Json<Vec<Alert>>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let alerts = sqlx::query_as(
        "select * from operation_alerts where resolved_at is null order by created_at desc limit 100",
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(alerts))
}
