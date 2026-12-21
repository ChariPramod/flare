use crate::{
    accept::{self, Arrival, Target},
    drafts::{FileInput, load_files},
    input::addresses,
    process,
    received::{self, HtmlFormat},
};
use axum::{Json, extract::State, http::StatusCode};
use bytes::Bytes;
use chrono::Utc;
use flare_core::{ApiError, App, Body, Principal, Result};
use flare_delivery::EmailRequest;
use flare_mail::{
    address::{Mailbox, domain_of},
    mime,
};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use uuid::Uuid;

#[derive(Debug, Deserialize)]
pub struct Simulation {
    from: String,
    #[serde(default, deserialize_with = "addresses")]
    to: Option<Vec<String>>,
    #[serde(default, deserialize_with = "addresses")]
    cc: Option<Vec<String>>,
    #[serde(default, deserialize_with = "addresses")]
    reply_to: Option<Vec<String>>,
    #[serde(default)]
    subject: Option<String>,
    #[serde(default)]
    html: Option<String>,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    headers: Option<Map<String, Value>>,
    #[serde(default)]
    attachments: Option<Vec<FileInput>>,
    #[serde(default)]
    raw: Option<String>,
}

fn mailbox(field: &str, value: &str) -> Result<Mailbox> {
    Mailbox::parse(value)
        .map_err(|error| ApiError::validation(format!("Invalid `{field}` field. {error}")))
}

fn mailboxes(values: &[String]) -> Result<Vec<Mailbox>> {
    values.iter().map(|value| mailbox("to", value)).collect()
}

pub async fn simulate(
    State(app): State<App>,
    principal: Principal,
    Body(mut body): Body<Simulation>,
) -> Result<(StatusCode, Json<Value>)> {
    let sender = mailbox("from", &body.from)?;
    let recipient = match body.to.as_deref() {
        Some([address]) => mailbox("to", address)?.address,
        _ => return Err(ApiError::validation("The `to` must be one address.")),
    };
    let domain_id = owning_domain(&app, &principal, &recipient).await?;
    let raw = match body.raw.take() {
        Some(raw) => raw.into_bytes(),
        None => build(&app, &sender, body).await?,
    };
    let raw = Bytes::from(raw);
    if raw.is_empty() || accept::oversized(&app, &raw) {
        return Err(ApiError::validation(
            "The message is empty or larger than the limit for received emails.",
        ));
    }
    let arrival = Arrival {
        mail_from: &sender.address,
        raw: &raw,
        remote_ip: None,
        helo: None,
        simulated: true,
    };
    let target = Target {
        domain_id,
        recipient,
    };
    let id = accept::store(&app, principal.tenant, arrival, &[target])
        .await?
        .ok_or_else(|| {
            ApiError::too_many(
                "daily_quota_exceeded",
                "Your organization has reached its daily limit of received emails.",
                3600,
            )
        })?;
    process::now(&app, id).await?;
    let email = received::describe(&app, &principal, id, HtmlFormat::DataUri).await?;
    Ok((StatusCode::CREATED, Json(email)))
}

async fn owning_domain(app: &App, principal: &Principal, recipient: &str) -> Result<Uuid> {
    let name = domain_of(recipient);
    let mut tx = app.tenant(principal.tenant).await?;
    let domain: Option<Uuid> = sqlx::query_scalar(
        "select id from domains where name = $1 and ($2::uuid is null or id = $2)",
    )
    .bind(name)
    .bind(principal.domain_id)
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;
    domain.ok_or_else(|| {
        ApiError::validation(format!("The `{name}` domain is not one of your domains."))
            .hint("Add it with POST /domains. It does not have to be verified for a simulation.")
    })
}

async fn build(app: &App, sender: &Mailbox, body: Simulation) -> Result<Vec<u8>> {
    let request = EmailRequest::parse(json!({
        "from": body.from,
        "to": body.to,
        "cc": body.cc.unwrap_or_default(),
        "reply_to": body.reply_to.unwrap_or_default(),
        "subject": body.subject,
        "html": body.html,
        "text": body.text,
        "headers": body.headers.unwrap_or_default(),
    }))?;
    let files = load_files(app, body.attachments.unwrap_or_default()).await?;
    let raw = mime::build(&mime::Message {
        message_id: &format!("{}@simulated.invalid", Uuid::new_v4()),
        date: Utc::now(),
        from: sender,
        to: &mailboxes(&request.to)?,
        cc: &mailboxes(&request.cc)?,
        reply_to: &mailboxes(&request.reply_to)?,
        subject: request.subject.as_deref().unwrap_or_default(),
        html: request.html.as_deref(),
        text: request.text.as_deref(),
        headers: &request.headers,
        files: &files,
    })?;
    Ok(raw)
}
