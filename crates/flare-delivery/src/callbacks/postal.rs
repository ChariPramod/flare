use super::{
    Origin, Receipt, correlate,
    evidence::{BounceClass, Evidence, bounce},
    recipient_address, record, refused,
    signature::{Hash, is_signed},
    unavailable,
};
use crate::{
    events::EventKind,
    transports::config::{Settings, Transports},
};
use axum::http::{HeaderMap, StatusCode};
use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::{DateTime, Utc};
use flare_core::{ApiError, App, Result, extract::parse_value, v1::bad_request};
use regex::Regex;
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::LazyLock;
use uuid::Uuid;

const MAX_EVENT_ID: usize = 256;

static OWN_MESSAGE_ID: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^<?([0-9a-f-]{36})@[^<>]+>?$").expect("valid pattern"));

#[derive(Debug, Deserialize)]
struct Event {
    event: String,
    uuid: String,
    payload: Payload,
}

#[derive(Debug, Deserialize)]
struct Payload {
    message: Option<Message>,
    original_message: Option<Message>,
    #[serde(default)]
    output: Value,
    #[serde(default)]
    status: Value,
    #[serde(default)]
    timestamp: Value,
    #[serde(default)]
    sent_with_ssl: Value,
}

#[derive(Debug, Deserialize)]
struct Message {
    token: Option<String>,
    message_id: Option<String>,
    to: Option<String>,
}

fn not_configured() -> ApiError {
    unavailable("Postal verification is not configured", None)
}

async fn shared_key(app: &App) -> Result<String> {
    if let Some(path) = app.config.env.get("POSTAL_WEBHOOK_PUBLIC_KEY_FILE") {
        return Ok(tokio::fs::read_to_string(path)
            .await
            .map_err(anyhow::Error::from)?);
    }
    app.config
        .env
        .get("POSTAL_WEBHOOK_PUBLIC_KEY")
        .cloned()
        .ok_or_else(not_configured)
}

fn instance_key(app: &App, id: &str) -> Result<String> {
    let transports = Transports::from_config(&app.config)?;
    let instance = transports.find(id).ok_or_else(unknown_instance)?;
    let Settings::Postal(postal) = &instance.settings else {
        return Err(unknown_instance());
    };
    match instance.secret(&postal.webhook_public_key_env) {
        "" => Err(not_configured()),
        key => Ok(key.to_owned()),
    }
}

fn unknown_instance() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        "not_found",
        "Postal instance is not configured",
    )
}

pub async fn verify(
    app: &App,
    instance_id: Option<&str>,
    headers: &HeaderMap,
    body: &[u8],
) -> Result<()> {
    let header = |name: &str| headers.get(name).and_then(|value| value.to_str().ok());
    let key = match instance_id {
        Some(id) => instance_key(app, id)?,
        None => {
            let key = shared_key(app).await?;
            if let Some(expected) = app.config.env.get("POSTAL_WEBHOOK_KEY_ID")
                && header("x-postal-signature-kid") != Some(expected)
            {
                return Err(refused("Unknown Postal signing key"));
            }
            key
        }
    };
    let signature = header("x-postal-signature-256")
        .and_then(|signature| STANDARD.decode(signature.trim()).ok())
        .unwrap_or_default();
    if is_signed(&key, Hash::Sha256, body, &signature) {
        Ok(())
    } else {
        Err(refused("Invalid Postal signature"))
    }
}

pub async fn receive(app: &App, instance_id: Option<&str>, body: Value) -> Result<Value> {
    let event: Event = parse_value(body).map_err(bad_request)?;
    if event.uuid.is_empty() || event.uuid.chars().count() > MAX_EVENT_ID {
        return Err(bad_request(ApiError::validation(
            "The `uuid` must have between 1 and 256 characters.",
        )));
    }
    let (kind, classification) = match event.event.as_str() {
        "MessageSent" => (EventKind::Delivered, "delivered"),
        "MessageDelayed" => (EventKind::DeliveryDelayed, "transient"),
        "MessageDeliveryFailed" => (EventKind::Failed, "failed"),
        "MessageBounced" => (EventKind::Bounced, "unknown"),
        _ => return Ok(json!({"ignored": true})),
    };
    let payload = event.payload;
    let message = if kind == EventKind::Bounced {
        payload.original_message
    } else {
        payload.message
    };
    let message = message.ok_or_else(|| ApiError::validation("Missing Postal message"))?;
    let recipient = message
        .to
        .as_deref()
        .and_then(recipient_address)
        .ok_or_else(|| ApiError::validation("Missing or invalid Postal recipient"))?;
    let own_id = message
        .message_id
        .as_deref()
        .filter(|_| instance_id.is_none())
        .and_then(|id| Uuid::try_parse(&OWN_MESSAGE_ID.captures(id)?[1]).ok());
    let origin = Origin {
        provider: "postal",
        source: "postal",
        instance_id,
    };
    let token = message.token.as_deref().filter(|token| !token.is_empty());
    let email = correlate(app, origin, &recipient, token, own_id)
        .await?
        .ok_or_else(|| unavailable("Postal message correlation not available yet", None))?;
    let reported_at = moment(&payload.timestamp);
    let mut data = Evidence {
        classification,
        diagnostic: payload.output.as_str(),
        reason: payload.status.as_str(),
        reported_at,
        tls: payload.sent_with_ssl.as_bool(),
        ..Evidence::default()
    }
    .data();
    if kind == EventKind::Bounced {
        bounce(&mut data, BounceClass::Unknown);
    }
    let receipt = Receipt {
        recipient,
        kind,
        source_id: event.uuid,
        reported_at,
        data,
    };
    let recorded = record(app, origin, email, receipt).await?;
    Ok(json!({"duplicate": !recorded}))
}

fn moment(value: &Value) -> Option<DateTime<Utc>> {
    match value {
        Value::Number(seconds) => {
            DateTime::from_timestamp_millis((seconds.as_f64()? * 1000.0) as i64)
        }
        Value::String(text) => DateTime::parse_from_rfc3339(text)
            .ok()
            .map(|at| at.to_utc()),
        _ => None,
    }
}
