use super::bare_address;
use crate::{
    accept::{count, has_room},
    limits::Limits,
};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use bytes::Bytes;
use chrono::{DateTime, Duration, Utc};
use flare_core::{
    ApiError, App, Result, Tenant,
    crypto::sha256_hex,
    db::{Tx, advisory_lock},
    extract::{parse_json, parse_value},
    v1::{Id, bad_request},
};
use flare_delivery::callbacks::postal;
use flare_mail::address::domain_of;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

const MAX_ID: usize = 200;
const FRESH_HOURS: i64 = 24;
const RETRY_AFTER: u64 = 3600;

#[derive(Deserialize)]
#[serde(untagged)]
enum MessageId {
    Text(String),
    Number(u64),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawMessage {
    id: MessageId,
    rcpt_to: String,
    mail_from: String,
    message: String,
    base64: bool,
    size: usize,
}

struct Incoming {
    postal_id: String,
    rcpt_to: String,
    mail_from: String,
    raw: Bytes,
    hash: String,
}

#[derive(Serialize)]
pub struct Receipt {
    id: Uuid,
    status: String,
    duplicate: bool,
}

fn unreadable() -> ApiError {
    ApiError::validation("Invalid or oversized Postal RawMessage")
}

impl Incoming {
    fn parse(body: Value, limit: usize) -> Result<Self> {
        let message: RawMessage = parse_value(body).map_err(|_| unreadable())?;
        let postal_id = match message.id {
            MessageId::Text(id) => id,
            MessageId::Number(id) => id.to_string(),
        };
        let encoded: String = message
            .message
            .chars()
            .filter(|character| !matches!(character, '\r' | '\n'))
            .collect();
        let accepted = (1..=MAX_ID).contains(&postal_id.chars().count())
            && message.base64
            && message.size <= limit
            && (message.mail_from.is_empty() || bare_address(&message.mail_from).is_some());
        let rcpt_to = bare_address(&message.rcpt_to).filter(|_| accepted);
        let rcpt_to = rcpt_to.ok_or_else(unreadable)?;
        let raw = STANDARD
            .decode(&encoded)
            .map_err(|_| ApiError::validation("Invalid MIME base64"))?;
        if raw.is_empty() || raw.len() != message.size {
            return Err(ApiError::validation("MIME size mismatch"));
        }
        let identity = json!({"mime": encoded, "from": message.mail_from, "to": rcpt_to});
        Ok(Self {
            postal_id,
            rcpt_to,
            mail_from: message.mail_from,
            raw: raw.into(),
            hash: sha256_hex(identity.to_string()),
        })
    }
}

fn not_receiving() -> ApiError {
    ApiError::forbidden("validation_error", "Verified receiving domain required")
}

fn full() -> ApiError {
    ApiError {
        retry_after: Some(RETRY_AFTER),
        ..ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "daily_quota_exceeded",
            "The daily limit of received mail is reached; try again later",
        )
    }
}

pub async fn receive(
    State(app): State<App>,
    Id(domain_id): Id,
    headers: HeaderMap,
    body: Bytes,
) -> Result<(StatusCode, Json<Receipt>)> {
    let parsed = parse_json(&body).map_err(bad_request)?;
    postal::verify(&app, None, &headers, &body).await?;
    let incoming = Incoming::parse(parsed, Limits::load(&app.config).message_bytes)?;
    let receipt = accept(&app, domain_id, &incoming).await?;
    Ok((StatusCode::CREATED, Json(receipt)))
}

async fn accept(app: &App, domain_id: Uuid, incoming: &Incoming) -> Result<Receipt> {
    let owner: Option<(Uuid, Uuid)> = sqlx::query_as(
        "select org_id, environment_id from domains where id = $1 and deleted_at is null",
    )
    .bind(domain_id)
    .fetch_optional(&app.db)
    .await?;
    let (org_id, environment_id) = owner.ok_or_else(not_receiving)?;
    let tenant = Tenant {
        org_id,
        environment_id,
    };
    let mut tx = app.tenant(tenant).await?;
    let known = admit(app, &mut tx, tenant, domain_id, incoming).await?;
    tx.commit().await?;
    if let Some(known) = known {
        return Ok(known);
    }
    let id = Uuid::new_v4();
    let key = format!("{org_id}/{environment_id}/inbound/{id}/raw.eml");
    let content = incoming.raw.clone();
    let upload = app
        .store
        .upload(&app.db, tenant, &key, content, "message/rfc822")
        .await?;
    let mut tx = app.tenant(tenant).await?;
    if let Some(known) = admit(app, &mut tx, tenant, domain_id, incoming).await? {
        return Ok(known);
    }
    app.store.adopt(&mut tx, &upload).await?;
    sqlx::query(
        "insert into inbound_messages(id, org_id, environment_id, domain_id, postal_id, content_hash, mail_from,
            rcpt_to, raw_key, size) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
    )
    .bind(id)
    .bind(org_id)
    .bind(environment_id)
    .bind(domain_id)
    .bind(&incoming.postal_id)
    .bind(&incoming.hash)
    .bind(&incoming.mail_from)
    .bind(&incoming.rcpt_to)
    .bind(&key)
    .bind(i32::try_from(incoming.raw.len()).map_err(ApiError::internal)?)
    .execute(&mut *tx)
    .await?;
    if !count(app, &mut tx, tenant, 1, incoming.raw.len()).await? {
        return Err(full());
    }
    tx.commit().await?;
    Ok(Receipt {
        id,
        status: "pending".into(),
        duplicate: false,
    })
}

async fn admit(
    app: &App,
    tx: &mut Tx,
    tenant: Tenant,
    domain_id: Uuid,
    incoming: &Incoming,
) -> Result<Option<Receipt>> {
    let postal_id = &incoming.postal_id;
    advisory_lock(tx, &format!("{domain_id}/inbound/{postal_id}")).await?;
    let known: Option<(Uuid, String, String)> = sqlx::query_as(
        "select id, content_hash, status from inbound_messages where domain_id = $1 and postal_id = $2",
    )
    .bind(domain_id)
    .bind(postal_id)
    .fetch_optional(&mut **tx)
    .await?;
    if let Some((id, hash, status)) = known {
        if hash != incoming.hash {
            return Err(ApiError::conflict(
                "content_conflict",
                "Postal message ID conflicts with accepted content",
            ));
        }
        return Ok(Some(Receipt {
            id,
            status,
            duplicate: true,
        }));
    }
    if !is_receiving(tx, domain_id, domain_of(&incoming.rcpt_to)).await? {
        return Err(not_receiving());
    }
    if !has_room(app, tx, tenant, incoming.raw.len()).await? {
        return Err(full());
    }
    Ok(None)
}

async fn is_receiving(tx: &mut Tx, domain_id: Uuid, recipient_domain: &str) -> Result<bool> {
    let domain: Option<(String, Value, Option<DateTime<Utc>>)> = sqlx::query_as(
        "select name, records, checked_at from domains where id = $1 and status = 'verified' and receiving for share",
    )
    .bind(domain_id)
    .fetch_optional(&mut **tx)
    .await?;
    let Some((name, records, checked_at)) = domain else {
        return Ok(false);
    };
    let now = Utc::now();
    let is_fresh =
        checked_at.is_some_and(|at| at <= now && now - at < Duration::hours(FRESH_HOURS));
    let has_record = records.as_array().is_some_and(|records| {
        records.iter().any(|record| {
            record["purpose"] == "receiving"
                && record["type"] == "MX"
                && record["name"] == name.as_str()
                && record["status"] == "verified"
        })
    });
    Ok(is_fresh && has_record && name == recipient_domain)
}
