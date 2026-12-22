use super::refused;
use crate::{
    audit,
    events::check_filters,
    headers::Headers,
    webhooks::{Change, New, apply, check_name, check_url, insert, not_found, rotate_secret},
};
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, patch, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    App, Principal, Result,
    auth::Action,
    input::given,
    v1::{Body, Id, bad_request},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::types::Json as Jsonb;
use std::collections::BTreeMap;
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/webhooks", get(list).post(create))
        .route("/v1/webhooks/{id}", patch(update))
        .route("/v1/webhooks/{id}/rotate", post(rotate))
        .route("/v1/webhooks/{id}/test", post(test))
}

#[derive(Serialize, sqlx::FromRow)]
struct Listed {
    id: Uuid,
    name: String,
    url: String,
    events: Jsonb<Vec<String>>,
    enabled: bool,
    disabled_reason: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

#[derive(Serialize)]
struct Saved {
    id: Uuid,
    name: String,
    url: String,
    events: Vec<String>,
    enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    secret: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    name: String,
    url: String,
    #[serde(default = "everything")]
    events: Vec<String>,
    #[serde(default = "on")]
    enabled: bool,
}

fn everything() -> Vec<String> {
    vec!["*".into()]
}

fn on() -> bool {
    true
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Update {
    #[serde(default, deserialize_with = "given")]
    name: Option<String>,
    #[serde(default, deserialize_with = "given")]
    url: Option<String>,
    #[serde(default, deserialize_with = "given")]
    events: Option<Vec<String>>,
    #[serde(default, deserialize_with = "given")]
    enabled: Option<bool>,
}

fn named(name: &str) -> Result<String> {
    let name = name.trim();
    check_name(name).map_err(bad_request)?;
    Ok(name.to_owned())
}

async fn list(State(app): State<App>, principal: Principal) -> Result<Json<Vec<Listed>>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let endpoints = sqlx::query_as(
        "select id, name, url, events, enabled, disabled_reason, created_at, updated_at
         from webhook_endpoints order by created_at desc",
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(endpoints))
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(input): Body<Create>,
) -> Result<(StatusCode, Json<Saved>)> {
    principal.require(Action::ManageIntegrations)?;
    let name = named(&input.name)?;
    check_url(&app, "url", &input.url).map_err(bad_request)?;
    check_filters(&input.events).map_err(bad_request)?;
    let endpoint = New {
        name,
        url: input.url,
        events: input.events,
        enabled: input.enabled,
        domain_ids: Vec::new(),
        tags: BTreeMap::new(),
        headers: Headers::default(),
    };
    let (id, secret) = insert(&app, &principal, &endpoint)
        .await
        .map_err(bad_request)?;
    let saved = Saved {
        id,
        name: endpoint.name,
        url: endpoint.url,
        events: endpoint.events,
        enabled: endpoint.enabled,
        secret: Some(secret),
    };
    Ok((StatusCode::CREATED, Json(saved)))
}

async fn update(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(input): Body<Update>,
) -> Result<Json<Saved>> {
    principal.require(Action::ManageIntegrations)?;
    if let Some(url) = &input.url {
        check_url(&app, "url", url).map_err(bad_request)?;
    }
    if let Some(events) = &input.events {
        check_filters(events).map_err(bad_request)?;
    }
    let change = Change {
        name: input.name.as_deref().map(named).transpose()?,
        url: input.url,
        events: input.events,
        enabled: input.enabled,
        ..Change::default()
    };
    let saved = apply(&app, &principal, id, change)
        .await
        .map_err(bad_request)?;
    Ok(Json(Saved {
        id,
        name: saved.name,
        url: saved.url,
        events: saved.events.0,
        enabled: saved.enabled,
        secret: None,
    }))
}

async fn rotate(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<(StatusCode, Json<Value>)> {
    principal.require(Action::ManageIntegrations)?;
    let (secret, _) = rotate_secret(&app, &principal, id).await?;
    let body = json!({"id": id, "secret": secret, "previous_secret_grace_hours": 24});
    Ok((StatusCode::CREATED, Json(body)))
}

async fn test(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<(StatusCode, Json<Value>)> {
    principal.require(Action::ManageIntegrations)?;
    let tenant = principal.tenant;
    let mut tx = app.tenant(tenant).await?;
    let enabled: bool =
        sqlx::query_scalar("select enabled from webhook_endpoints where id = $1 for key share")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(not_found)?;
    if !enabled {
        return Err(refused("Enable the endpoint before sending a test."));
    }
    let event_id: Uuid = sqlx::query_scalar(
        "insert into event_outbox(org_id, environment_id, type, data, target_endpoint_id)
         values ($1, $2, 'webhook.test', $3, $4) returning id",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(json!({"message": "Flare webhook connection test"}))
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    audit::record(&mut tx, &principal, "webhook.test_requested", id).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok((StatusCode::CREATED, Json(json!({"id": event_id}))))
}
