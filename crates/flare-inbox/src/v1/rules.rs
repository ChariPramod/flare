use super::bare_address;
use crate::rules::{self, Forward};
use axum::{Json, extract::State, http::StatusCode};
use chrono::{DateTime, Utc};
use flare_core::{ApiError, App, Body, Principal, Result, db::Tx, v1::Id};
use flare_mail::address::domain_of;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Serialize, sqlx::FromRow)]
pub struct Rule {
    id: Uuid,
    org_id: Uuid,
    environment_id: Uuid,
    domain_id: Uuid,
    recipient: Option<String>,
    sender: String,
    destinations: Value,
    enabled: bool,
    created_at: DateTime<Utc>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Wanted {
    domain_id: Uuid,
    #[serde(default)]
    recipient: Option<String>,
    sender: String,
    destinations: Vec<String>,
    #[serde(default = "enabled")]
    enabled: bool,
}

fn enabled() -> bool {
    true
}

struct Checked {
    domain_id: Uuid,
    recipient: Option<String>,
    target: rules::Target,
    enabled: bool,
}

async fn check(tx: &mut Tx, principal: &Principal, wanted: Wanted, adds: bool) -> Result<Checked> {
    let invalid = |field: &str| {
        ApiError::validation(format!(
            "The `{field}` field takes plain email addresses such as `person@example.com`."
        ))
    };
    let recipient = wanted
        .recipient
        .map(|value| bare_address(&value).ok_or_else(|| invalid("recipient")))
        .transpose()?;
    let to = wanted
        .destinations
        .iter()
        .map(|value| bare_address(value).ok_or_else(|| invalid("destinations")))
        .collect::<Result<Vec<_>>>()?;
    let domain: Option<String> = sqlx::query_scalar(
        "select name from domains where id = $1 and receiving and ($2::uuid is null or id = $2)",
    )
    .bind(wanted.domain_id)
    .bind(principal.domain_id)
    .fetch_optional(&mut **tx)
    .await?;
    let domain = domain.ok_or_else(|| {
        ApiError::forbidden("validation_error", "Receiving domain is unavailable")
    })?;
    if recipient
        .as_deref()
        .is_some_and(|address| domain_of(address) != domain)
    {
        return Err(ApiError::validation(
            "Recipient must belong to the receiving domain",
        ));
    }
    if adds {
        rules::receiving_domain(tx, principal, &domain).await?;
    }
    let forward = Forward {
        from: wanted.sender,
        to: Some(to),
    };
    Ok(Checked {
        domain_id: wanted.domain_id,
        recipient,
        target: rules::check_forward(tx, principal, &domain, forward).await?,
        enabled: wanted.enabled,
    })
}

async fn find(tx: &mut Tx, id: Uuid) -> sqlx::Result<Rule> {
    sqlx::query_as("select * from forwarding_rules where id = $1")
        .bind(id)
        .fetch_one(&mut **tx)
        .await
}

pub async fn list(State(app): State<App>, principal: Principal) -> Result<Json<Vec<Rule>>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let found = sqlx::query_as(
        "select * from forwarding_rules where $1::uuid is null or domain_id = $1 order by created_at",
    )
    .bind(principal.domain_id)
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(found))
}

pub async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(wanted): Body<Wanted>,
) -> Result<(StatusCode, Json<Rule>)> {
    let mut tx = app.tenant(principal.tenant).await?;
    let rule = check(&mut tx, &principal, wanted, true).await?;
    let id = rules::insert(
        &mut tx,
        &principal,
        rule.domain_id,
        rule.recipient,
        rule.target,
        rule.enabled,
    )
    .await?;
    rules::audit(&mut tx, &principal, "forwarding_rule.created", id).await?;
    let created = find(&mut tx, id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(created)))
}

pub async fn replace(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(wanted): Body<Wanted>,
) -> Result<Json<Rule>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let rule = check(&mut tx, &principal, wanted, false).await?;
    let missing = || ApiError::not_found("Forwarding rule");
    let rules::Target::Forward {
        sender,
        destinations,
    } = rule.target
    else {
        return Err(missing());
    };
    let changed = sqlx::query(
        "update forwarding_rules set recipient = $3, sender = $4, destinations = $5, enabled = $6
         where id = $1 and domain_id = $2",
    )
    .bind(id)
    .bind(rule.domain_id)
    .bind(rule.recipient)
    .bind(sender)
    .bind(json!(destinations))
    .bind(rule.enabled)
    .execute(&mut *tx)
    .await?;
    if changed.rows_affected() == 0 {
        return Err(missing());
    }
    rules::audit(&mut tx, &principal, "forwarding_rule.updated", id).await?;
    let updated = find(&mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(updated))
}
