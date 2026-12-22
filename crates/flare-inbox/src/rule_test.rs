use crate::{
    accept,
    limits::Limits,
    message::{self, Incoming, Unreadable},
    routing::matches,
    rules::{self, Rule},
};
use axum::{Json, extract::State};
use bytes::Bytes;
use flare_core::{ApiError, App, Body, Id, Principal, Result};
use flare_mail::address::{Mailbox, domain_of};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Input {
    email_id: Option<Uuid>,
    raw: Option<String>,
    from: Option<String>,
    to: Option<String>,
}

struct Sample {
    sender: String,
    recipient: String,
    incoming: Incoming,
}

fn mailbox(field: &str, value: &str) -> Result<String> {
    Mailbox::parse(value)
        .map(|mailbox| mailbox.address)
        .map_err(|error| ApiError::validation(format!("Invalid `{field}` field. {error}")))
}

async fn read(app: &App, raw: Bytes) -> Result<Incoming> {
    let limits = Limits::load(&app.config);
    tokio::task::spawn_blocking(move || message::parse(&raw, &limits))
        .await
        .map_err(ApiError::internal)?
        .map_err(|Unreadable(reason)| ApiError::validation(format!("{reason}.")))
}

async fn stored(app: &App, principal: &Principal, id: Uuid) -> Result<Sample> {
    let mut tx = app.tenant(principal.tenant).await?;
    let found: Option<(String, String, String, i32)> = sqlx::query_as(
        "select mail_from, rcpt_to, raw_key, size from inbound_messages
         where id = $1 and ($2::uuid is null or domain_id = $2)",
    )
    .bind(id)
    .bind(principal.domain_id)
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;
    let (sender, recipient, key, size) = found.ok_or_else(|| ApiError::not_found("Email"))?;
    let raw = app.store.get(&key, size as usize).await?;
    Ok(Sample {
        sender,
        recipient,
        incoming: read(app, raw).await?,
    })
}

async fn pasted(app: &App, rule: &Rule, raw: String, input: &Input) -> Result<Sample> {
    let raw = Bytes::from(raw);
    if raw.is_empty() || accept::oversized(app, &raw) {
        return Err(ApiError::validation(
            "The message is empty or larger than the limit for received emails.",
        ));
    }
    let incoming = read(app, raw).await?;
    let sender = match &input.from {
        Some(from) => mailbox("from", from)?,
        None => incoming.sender_address.clone().unwrap_or_default(),
    };
    let recipient = match &input.to {
        Some(to) => mailbox("to", to)?,
        None => {
            let named = || incoming.to.iter().chain(&incoming.cc);
            named()
                .find(|address| domain_of(address) == rule.domain)
                .or_else(|| named().next())
                .cloned()
                .ok_or_else(|| {
                    ApiError::validation("The message names no recipient.")
                        .hint("Add `to` with the address the message was sent to.")
                })?
        }
    };
    Ok(Sample {
        sender,
        recipient,
        incoming,
    })
}

fn origin(sample: &Sample) -> &'static str {
    if sample.incoming.forwarded {
        "already forwarded by Flare"
    } else if sample.incoming.automatic {
        "automatic message"
    } else if sample.sender.is_empty() {
        "no sender, as in a bounce"
    } else {
        "ordinary message"
    }
}

fn judge(rule: &Rule, sample: &Sample) -> Vec<Value> {
    let condition = |name: &str, expected: &str, found: &str, matched: bool| json!({"condition": name, "expected": expected, "found": found, "matched": matched});
    let recipient = domain_of(&sample.recipient) == rule.domain
        && matches(rule.recipient.as_deref(), &sample.recipient);
    let state = if rule.enabled { "enabled" } else { "disabled" };
    let mut conditions = vec![
        condition("recipient", &rule.pattern(), &sample.recipient, recipient),
        condition("rule", "enabled", state, rule.enabled),
    ];
    if rule.sender.is_some() {
        let found = origin(sample);
        let expected = "ordinary message";
        conditions.push(condition("message", expected, found, found == expected));
    }
    conditions
}

pub async fn test(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(mut input): Body<Input>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let rule = rules::find(&mut tx, &principal, id).await?;
    tx.commit().await?;
    let sample = match (input.email_id, input.raw.take()) {
        (Some(email), None) if input.from.is_none() && input.to.is_none() => {
            stored(&app, &principal, email).await?
        }
        (None, Some(raw)) => pasted(&app, &rule, raw, &input).await?,
        _ => {
            return Err(ApiError::validation(
                "Provide either `email_id`, or `raw` with an optional `from` and `to`.",
            ));
        }
    };
    let conditions = judge(&rule, &sample);
    let matched = conditions
        .iter()
        .all(|condition| condition["matched"] == true);
    Ok(Json(json!({
        "object": "receiving_rule_test",
        "rule_id": id,
        "matched": matched,
        "from": sample.sender,
        "to": sample.recipient,
        "subject": sample.incoming.subject,
        "conditions": conditions,
        "rule": rule.view(),
    })))
}
