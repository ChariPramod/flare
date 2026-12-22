use crate::guard::{Operator, no_live_session};
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{ApiError, App, Result, v1::Body};
use flare_identity::{input::length, mfa};
use serde::Deserialize;
use serde_json::{Value, json};

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/operator/session", get(session))
        .route("/v1/operator/logout", post(logout))
}

pub fn proof_router() -> Router<App> {
    Router::new().route("/v1/operator/step-up", post(step_up))
}

async fn session(operator: Operator) -> Json<Value> {
    Json(json!({
        "user": {"id": operator.actor_id, "name": operator.name, "email": operator.email},
        "step_up_required": operator.verified_until.is_none(),
        "verified_until": operator.verified_until,
    }))
}

async fn logout(State(app): State<App>, operator: Operator) -> Result<(StatusCode, Json<Value>)> {
    sqlx::query(
        "update sessions set revoked_at = now(), operator_mfa_at = null
         where id = $1 and user_id = $2",
    )
    .bind(operator.session_id)
    .bind(operator.actor_id)
    .execute(&app.db)
    .await?;
    Ok((StatusCode::CREATED, Json(json!({"success": true}))))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StepUp {
    code: String,
}

fn wrong_code(error: ApiError) -> ApiError {
    if error.name != "mfa_required" {
        return error;
    }
    ApiError::forbidden(
        "invalid_mfa_code",
        "A fresh authenticator or recovery code is required",
    )
    .hint("Send the 6 digits your authenticator app shows now, or an unused recovery code.")
}

async fn step_up(
    State(app): State<App>,
    operator: Operator,
    Body(input): Body<StepUp>,
) -> Result<(StatusCode, Json<Value>)> {
    length("code", &input.code, 1..=128)?;
    let mut tx = mfa::proven(&app, operator.actor_id, &input.code)
        .await
        .map_err(wrong_code)?;
    operator.lock_session(&mut tx).await?;
    let verified_until: DateTime<Utc> = sqlx::query_scalar(
        "update sessions s set operator_mfa_at = clock_timestamp() from users u
         where s.id = $1 and s.user_id = $2 and u.id = s.user_id and u.mfa_secret is not null
            and s.revoked_at is null and s.expires_at > clock_timestamp()
         returning s.operator_mfa_at + interval '15 minutes'",
    )
    .bind(operator.session_id)
    .bind(operator.actor_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(no_live_session)?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"verified_until": verified_until})),
    ))
}
