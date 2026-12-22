use super::{call_off, copy, delete_draft};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use flare_core::{
    ApiError, App, Body, Principal, Result,
    db::Tx,
    extract::parse_value,
    idempotency::{self, Request},
};
use flare_delivery::policy::lock_policy;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;
use uuid::Uuid;

const MAX: usize = 100;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Action {
    Delete,
    Cancel,
    Duplicate,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    action: Action,
    ids: Vec<Uuid>,
}

async fn apply(tx: &mut Tx, principal: &Principal, action: Action, id: Uuid) -> Result<Value> {
    let mut value = json!({"object": "broadcast", "id": id});
    match action {
        Action::Delete => {
            delete_draft(tx, principal, id).await?;
            value["deleted"] = true.into();
        }
        Action::Cancel => {
            call_off(tx, principal, id).await?;
            value["canceled"] = true.into();
        }
        Action::Duplicate => value["new_id"] = json!(copy(tx, principal, id).await?),
    }
    Ok(value)
}

pub async fn run(
    State(app): State<App>,
    principal: Principal,
    headers: HeaderMap,
    Body(body): Body<Value>,
) -> Result<Response> {
    let Input { action, ids } = parse_value(body.clone())?;
    if !(1..=MAX).contains(&ids.len()) {
        return Err(ApiError::validation(format!(
            "Send between 1 and {MAX} `ids`."
        )));
    }
    if ids.iter().collect::<HashSet<_>>().len() != ids.len() {
        return Err(ApiError::validation("The `ids` name a broadcast twice."));
    }
    let claim =
        match idempotency::begin(&app, &principal, &headers, "broadcasts.bulk", &body).await? {
            Request::Replayed(response) => return Ok(response),
            Request::Fresh(claim) => claim,
        };
    let mut tx = app.tenant(principal.tenant).await?;
    lock_policy(&mut tx, principal.tenant).await?;
    sqlx::query("select id from broadcasts where id = any($1) order by id for no key update")
        .bind(&ids)
        .execute(&mut *tx)
        .await?;
    let mut data = Vec::with_capacity(ids.len());
    for id in ids {
        sqlx::query("savepoint broadcast").execute(&mut *tx).await?;
        match apply(&mut tx, &principal, action, id).await {
            Ok(value) => data.push(value),
            Err(error) if error.is_internal() => return Err(error),
            Err(error) => {
                sqlx::query("rollback to savepoint broadcast")
                    .execute(&mut *tx)
                    .await?;
                data.push(json!({
                    "object": "broadcast",
                    "id": id,
                    "error": {"name": error.name, "message": error.message},
                }));
            }
        }
    }
    let body = json!({"object": "broadcast_bulk", "data": data});
    idempotency::finish(&mut tx, &principal, claim, StatusCode::OK, &body).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok(Json(body).into_response())
}
