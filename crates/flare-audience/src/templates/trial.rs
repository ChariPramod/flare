use super::{content_of, find, inspect::missing};
use crate::{audit, input};
use anyhow::Context;
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use flare_core::{
    ApiError, App, Body, Principal, Result,
    extract::parse_value,
    idempotency::{self, Request},
};
use flare_delivery::{Submission, commit, prepare, submit::render_parts};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use tokio::task::spawn_blocking;

const MAX_ADDRESSES: usize = 3;

#[derive(Deserialize)]
struct Input {
    #[serde(default, deserialize_with = "input::addresses")]
    to: Option<Vec<String>>,
    from: Option<String>,
    #[serde(default)]
    variables: Map<String, Value>,
    version: Option<i32>,
}

pub async fn send(
    State(app): State<App>,
    principal: Principal,
    Path(template): Path<String>,
    headers: HeaderMap,
    Body(body): Body<Value>,
) -> Result<Response> {
    let input: Input = parse_value(body.clone())?;
    let to = input.to.unwrap_or_default();
    if to.is_empty() {
        return Err(ApiError::missing_field("to"));
    }
    if to.len() > MAX_ADDRESSES {
        return Err(ApiError::validation(format!(
            "Send a test to at most {MAX_ADDRESSES} addresses."
        )));
    }
    let to: Vec<String> = to
        .iter()
        .map(|address| input::email(address))
        .collect::<Result<_>>()?;
    if !headers.contains_key("idempotency-key") {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "invalid_idempotency_key",
            "Send an `Idempotency-Key` header with every test.",
        )
        .hint("Use a new key for each test, and the same key to retry one. A retry never sends twice."));
    }
    let request = json!({"template": template, "body": body});
    let operation = "templates.test";
    let claim = match idempotency::begin(&app, &principal, &headers, operation, &request).await? {
        Request::Replayed(response) => return Ok(response),
        Request::Fresh(claim) => claim,
    };
    let mut tx = app.tenant(principal.tenant).await?;
    let template = find(&mut tx, &template).await?;
    let content = content_of(&mut tx, &template, input.version).await?;
    tx.commit().await?;
    let from = input
        .from
        .or_else(|| content.from.clone())
        .ok_or_else(|| ApiError::missing_field("from"))?;
    let reply_to = content.reply_to.clone();
    let mut values = content.fallbacks();
    values.extend(input.variables);
    let missing = missing(content.parts(), &values)?;
    let (subject, html, text) = spawn_blocking(move || {
        render_parts(
            content.subject.as_deref().unwrap_or_default(),
            &content.html,
            content.text.as_deref(),
            &values,
        )
    })
    .await
    .context("rendering stopped")??;
    let mut email = json!({"from": from, "subject": format!("[TEST] {subject}"), "html": html});
    if let Some(text) = text {
        email["text"] = text.into();
    }
    if !reply_to.is_empty() {
        email["reply_to"] = reply_to.into();
    }
    let emails = to
        .iter()
        .map(|address| {
            let mut email = email.clone();
            email["to"] = json!([address]);
            email
        })
        .collect();
    let submission = Submission {
        batch: true,
        ..Submission::default()
    };
    let prepared = prepare(&app, &principal, emails, submission).await?;
    let mut tx = app.tenant(principal.tenant).await?;
    let outcome = commit(&app, &mut tx, &principal, prepared).await?;
    let sent = json!({"addresses": to.len(), "version": input.version});
    audit::record(&mut tx, &principal, "template.tested", template.id, sent).await?;
    let body = json!({
        "object": "template_test",
        "data": outcome.data,
        "missing_variables": missing,
    });
    idempotency::finish(&mut tx, &principal, claim, StatusCode::OK, &body).await?;
    tx.commit().await?;
    app.mail_ready.notify_waiters();
    app.events_ready.notify_waiters();
    Ok(Json(body).into_response())
}
