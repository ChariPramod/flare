use super::{Key, refused};
use crate::trigger::{self, Trigger};
use axum::{
    Json, Router,
    body::to_bytes,
    extract::State,
    http::{HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, post},
};
use flare_core::{
    App, Principal, Result,
    idempotency::{self, Request},
    v1::Body,
};
use serde_json::{Value, json};

const MAX_EVENTS: usize = 100;
const MAX_BULK_KEY: usize = 240;
const IDEMPOTENCY_KEY: &str = "idempotency-key";

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/events/trigger", post(one))
        .route("/v1/events/trigger/bulk", post(bulk))
        .route("/v1/events/trigger/{transaction_id}", delete(cancel))
}

async fn accept(
    app: &App,
    principal: &Principal,
    headers: &HeaderMap,
    trigger: &Trigger,
) -> Result<Response> {
    trigger.check()?;
    let body = serde_json::to_value(trigger)?;
    let claim = match idempotency::begin(app, principal, headers, "trigger", &body).await? {
        Request::Replayed(response) => return Ok(response),
        Request::Fresh(claim) => claim,
    };
    let mut tx = app.tenant(principal.tenant).await?;
    let triggered = trigger::start(&mut tx, principal.tenant, headers, trigger).await?;
    let answer = serde_json::to_value(triggered)?;
    idempotency::finish(&mut tx, principal, claim, StatusCode::CREATED, &answer).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok((StatusCode::CREATED, Json(answer)).into_response())
}

async fn one(
    State(app): State<App>,
    principal: Principal,
    headers: HeaderMap,
    Body(trigger): Body<Trigger>,
) -> Result<Response> {
    accept(&app, &principal, &headers, &trigger).await
}

async fn bulk(
    State(app): State<App>,
    principal: Principal,
    mut headers: HeaderMap,
    Body(triggers): Body<Vec<Trigger>>,
) -> Result<(StatusCode, Json<Value>)> {
    if !(1..=MAX_EVENTS).contains(&triggers.len()) {
        return Err(refused(format!(
            "Send between 1 and {MAX_EVENTS} triggers."
        )));
    }
    let too_long = || refused("Bulk idempotency key must be at most 240 characters");
    let key = headers
        .remove(IDEMPOTENCY_KEY)
        .map(|key| match key.to_str() {
            Ok(key) if key.len() <= MAX_BULK_KEY => Ok(key.to_owned()),
            _ => Err(too_long()),
        })
        .transpose()?
        .filter(|key| !key.is_empty());
    for trigger in &triggers {
        trigger.check()?;
    }
    let mut answers = Vec::with_capacity(triggers.len());
    for (index, trigger) in triggers.iter().enumerate() {
        if let Some(key) = &key {
            let own = HeaderValue::from_str(&format!("{key}:{index}")).map_err(|_| too_long())?;
            headers.insert(IDEMPOTENCY_KEY, own);
        }
        let response = accept(&app, &principal, &headers, trigger).await?;
        let bytes = to_bytes(response.into_body(), usize::MAX)
            .await
            .map_err(anyhow::Error::from)?;
        answers.push(serde_json::from_slice(&bytes)?);
    }
    Ok((
        StatusCode::CREATED,
        Json(json!({"data": Value::Array(answers)})),
    ))
}

async fn cancel(State(app): State<App>, principal: Principal, Key(id): Key) -> Result<Json<Value>> {
    let canceled = trigger::cancel(&app, &principal, &id).await?;
    Ok(Json(json!({"transactionId": id, "canceled": canceled})))
}
