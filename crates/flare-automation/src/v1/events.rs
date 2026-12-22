use super::{definition::is_event_name, refused};
use crate::{contacts, events::record};
use axum::{Json, Router, extract::State, http::StatusCode, routing::post};
use flare_core::{ApiError, App, Principal, Result, db::advisory_lock, v1::Body};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use uuid::Uuid;

const MAX_DATA: usize = 32_768;

pub fn router() -> Router<App> {
    Router::new().route("/v1/automation-events", post(create))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    contact_id: Uuid,
    name: String,
    external_id: String,
    #[serde(default)]
    data: Map<String, Value>,
}

#[derive(Serialize)]
struct Recorded {
    id: Uuid,
    duplicate: bool,
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(input): Body<Input>,
) -> Result<(StatusCode, Json<Recorded>)> {
    if principal.domain_id.is_some() {
        return Err(ApiError::forbidden(
            "forbidden",
            "Automation events need a full-access key that is not scoped to a domain.",
        ));
    }
    if !is_event_name(&input.name) {
        return Err(refused("The `name` is not a valid event name."));
    }
    if !(1..=200).contains(&input.external_id.chars().count()) {
        return Err(refused(
            "The `external_id` must have between 1 and 200 characters.",
        ));
    }
    let data = Value::Object(input.data);
    if data.to_string().chars().count() > MAX_DATA {
        return Err(refused("The event `data` exceeds 32 KiB."));
    }
    let tenant = principal.tenant;
    let mut tx = app.tenant(tenant).await?;
    let lock = format!(
        "{}/{}/automation-event/{}",
        tenant.org_id, tenant.environment_id, input.external_id
    );
    advisory_lock(&mut tx, &lock).await?;
    let existing: Option<(Uuid, Uuid, String, Value)> = sqlx::query_as(
        "select id, contact_id, name, data from automation_events where external_id = $1",
    )
    .bind(&input.external_id)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some((id, contact_id, name, stored)) = existing {
        if (contact_id, &name, &stored) != (input.contact_id, &input.name, &data) {
            return Err(ApiError::conflict(
                "conflict",
                "This `external_id` is already used by an event with different content.",
            ));
        }
        let duplicate = true;
        return Ok((StatusCode::CREATED, Json(Recorded { id, duplicate })));
    }
    contacts::load(&mut tx, input.contact_id)
        .await?
        .filter(|contact| contact.deleted_at.is_none())
        .ok_or_else(|| ApiError::not_found("Contact"))?;
    let id = record(
        &mut tx,
        tenant,
        input.contact_id,
        &input.name,
        &input.external_id,
        data,
    )
    .await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    let duplicate = false;
    Ok((StatusCode::CREATED, Json(Recorded { id, duplicate })))
}
