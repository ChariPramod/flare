use super::{
    insert,
    model::{Broadcast, Draft, FollowUp, When},
};
use crate::{
    input,
    templates::{MAX_SUBJECT, variables_in},
};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use flare_core::{
    ApiError, App, Body, Id, Principal, Result,
    extract::parse_value,
    idempotency::{self, Request},
};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    #[serde(default)]
    when: When,
    name: Option<String>,
    subject: Option<String>,
}

fn draft_after(original: &Broadcast, input: Input) -> Result<Draft> {
    let mut draft = Draft::from(original);
    let sent = original.winner.unwrap_or_default();
    if let Some(variant) = original.variants.get(sent as usize) {
        draft.content.subject = variant.subject.clone();
        if variant.html.is_some() || variant.text.is_some() {
            draft.content.html = variant.html.clone().unwrap_or_default();
            draft.content.text = variant.text.clone();
        }
    }
    draft.variants = Vec::new();
    draft.test_percent = None;
    draft.winner_metric = None;
    draft.decide_after_seconds = None;
    draft.follow_up = Some(FollowUp {
        broadcast_id: original.id,
        when: input.when,
    });
    draft.name = match input.name {
        Some(name) => input::required_text("name", &name, 200)?,
        None => {
            let name: String = draft.name.chars().take(180).collect();
            format!("{name} (follow-up)")
        }
    };
    if let Some(subject) = input.subject {
        draft.content.subject = input::required_text("subject", &subject, MAX_SUBJECT)?;
        variables_in("subject", &draft.content.subject)?;
    }
    Ok(draft)
}

pub async fn create(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    headers: HeaderMap,
    Body(body): Body<Value>,
) -> Result<Response> {
    let input: Input = parse_value(body.clone())?;
    let request = json!({"id": id, "body": body});
    let operation = "broadcasts.follow_up";
    let claim = match idempotency::begin(&app, &principal, &headers, operation, &request).await? {
        Request::Replayed(response) => return Ok(response),
        Request::Fresh(claim) => claim,
    };
    let mut tx = app.tenant(principal.tenant).await?;
    let original = Broadcast::find(&mut tx, id).await?;
    if original.started_at.is_none() {
        return Err(ApiError::validation(
            "This broadcast has not been sent yet, so there is nothing to follow up.",
        ));
    }
    let draft = draft_after(&original, input)?;
    let same_design = draft.content.html == original.html;
    let id = insert(&mut tx, &principal, &draft, None, same_design.then_some(id)).await?;
    let body = json!({"object": "broadcast", "id": id});
    idempotency::finish(&mut tx, &principal, claim, StatusCode::CREATED, &body).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok((StatusCode::CREATED, Json(body)).into_response())
}
