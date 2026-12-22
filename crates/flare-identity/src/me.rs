use crate::{input::person, sessions};
use axum::{Extension, Json, Router, extract::State, routing::get};
use flare_core::{App, Principal, Result, auth::Actor, limiter::Decision};
use flare_delivery::policy::recipients_used;
use serde_json::{Value, json};
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new().route("/me", get(me))
}

async fn person_detail(app: &App, principal: &Principal) -> Result<Value> {
    let person = person(principal)?;
    let user = sessions::user(&app.db, person.user_id).await?;
    Ok(json!({
        "id": user.id,
        "name": user.name,
        "email": user.email,
        "mfa_enabled": user.mfa_enabled,
        "session_id": person.session_id,
    }))
}

async fn me(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
    Extension(rate): Extension<Decision>,
) -> Result<Json<Value>> {
    let tenant = principal.tenant;
    let organization: String = sqlx::query_scalar("select name from organizations where id = $1")
        .bind(tenant.org_id)
        .fetch_one(&app.db)
        .await?;
    let mut tx = app.tenant(tenant).await?;
    let environment: String =
        sqlx::query_scalar("select coalesce(label, name) from environments where id = $1")
            .bind(tenant.environment_id)
            .fetch_one(&mut *tx)
            .await?;
    let (daily_limit, per_minute, state): (i32, i32, String) = sqlx::query_as(
        "select daily_limit, per_minute_limit, state from sending_policies where org_id = $1",
    )
    .bind(tenant.org_id)
    .fetch_one(&mut *tx)
    .await?;
    let used = recipients_used(&mut tx, tenant).await?;
    let key = match principal.actor {
        Actor::ApiKey { key_id } => Some(key_detail(&mut tx, key_id).await?),
        Actor::Session { .. } => None,
    };
    tx.commit().await?;
    let person = match key {
        Some(_) => None,
        None => Some(person_detail(&app, &principal).await?),
    };
    Ok(Json(json!({
        "object": "identity",
        "api_url": app.config.public_api_url,
        "type": if key.is_some() { "api_key" } else { "person" },
        "api_key": key,
        "person": person,
        "organization": {"id": tenant.org_id, "name": organization},
        "environment": {"id": tenant.environment_id, "name": environment, "production": principal.production},
        "permission": principal.permission().unwrap_or(principal.role.as_str()),
        "limits": {
            "requests": {
                "per_second": rate.limit,
                "remaining": rate.remaining,
                "resets_in_seconds": rate.reset_seconds,
            },
            "emails": {
                "state": state,
                "daily_limit": daily_limit,
                "used": used,
                "remaining": (i64::from(daily_limit) - used).max(0),
                "per_minute_limit": per_minute,
                "window": "rolling_24_hours",
            },
        },
    })))
}

async fn key_detail(tx: &mut flare_core::db::Tx, id: Uuid) -> Result<Value> {
    Ok(sqlx::query_scalar(
        "select json_build_object('id', id, 'name', name, 'prefix', prefix, 'domain_id', domain_id,
            'can_manage_keys', can_manage_keys, 'allowed_ips', allowed_ips, 'expires_at', expires_at)
         from api_keys where id = $1",
    )
    .bind(id)
    .fetch_one(&mut **tx)
    .await?)
}
