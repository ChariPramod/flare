use crate::input::addresses;
use axum::{Json, extract::State, http::StatusCode};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Body, Id, Listing, Principal, Result, db::Tx, db::advisory_lock, error::violates,
};
use flare_mail::address::{Mailbox, domain_of};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::QueryBuilder;
use uuid::Uuid;

const MAX_RULES: i64 = 100;
const MAX_DESTINATIONS: usize = 10;
const MAX_PATTERN: usize = 320;

#[derive(Debug, sqlx::FromRow)]
pub struct Rule {
    id: Uuid,
    pub domain: String,
    pub recipient: Option<String>,
    pub sender: Option<String>,
    destinations: Option<Value>,
    webhook_id: Option<Uuid>,
    inbox_id: Option<Uuid>,
    pub enabled: bool,
    created_at: DateTime<Utc>,
}

const RULES: &str = "select r.*, d.name as domain from (
        select id, domain_id, recipient, sender, destinations, null::uuid as webhook_id,
            null::uuid as inbox_id, enabled, created_at from forwarding_rules
        union all
        select id, domain_id, recipient, null, null, webhook_id, inbox_id, enabled, created_at
            from inbound_routes
    ) r join domains d on d.id = r.domain_id where true";

#[derive(Debug, Deserialize)]
pub struct Forward {
    pub from: String,
    #[serde(default, deserialize_with = "addresses")]
    pub to: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
pub struct Create {
    recipient: String,
    #[serde(default)]
    forward: Option<Forward>,
    #[serde(default)]
    webhook_id: Option<Uuid>,
    #[serde(default)]
    inbox_id: Option<Uuid>,
    #[serde(default)]
    enabled: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct Update {
    enabled: bool,
}

pub enum Target {
    Forward {
        sender: String,
        destinations: Vec<String>,
    },
    Webhook(Uuid),
    Inbox(Uuid),
}

impl Rule {
    pub fn pattern(&self) -> String {
        self.recipient
            .clone()
            .unwrap_or_else(|| format!("*@{}", self.domain))
    }

    pub fn view(self) -> Value {
        let recipient = self.pattern();
        let forward = self
            .sender
            .map(|sender| json!({"from": sender, "to": self.destinations}));
        json!({
            "object": "receiving_rule",
            "id": self.id,
            "recipient": recipient,
            "forward": forward,
            "webhook_id": self.webhook_id,
            "inbox_id": self.inbox_id,
            "enabled": self.enabled,
            "created_at": self.created_at,
        })
    }
}

fn unknown_rule() -> ApiError {
    ApiError::not_found("Rule")
}

fn pattern(value: &str) -> Result<(String, String)> {
    let value = value.trim().to_lowercase();
    let invalid = || {
        ApiError::validation(
            "The `recipient` must be an address such as `support@example.com`, `ticket-*@example.com` or `*@example.com`.",
        )
    };
    let (local, domain) = value.rsplit_once('@').ok_or_else(invalid)?;
    let plain = value.replacen(local, &local.replace('*', "x"), 1);
    if value.len() > MAX_PATTERN || domain.contains('*') || Mailbox::parse(&plain).is_err() {
        return Err(invalid());
    }
    Ok((value.clone(), domain.to_owned()))
}

pub async fn check_forward(
    tx: &mut Tx,
    principal: &Principal,
    receiving_domain: &str,
    forward: Forward,
) -> Result<Target> {
    let invalid = |error| ApiError::validation(format!("Invalid `forward.from` field. {error}"));
    let sender = Mailbox::parse(&forward.from).map_err(invalid)?;
    let sender_domain: Option<Uuid> = sqlx::query_scalar(
        "select id from domains where name = $1 and sending and status = 'verified'",
    )
    .bind(domain_of(&sender.address))
    .fetch_optional(&mut **tx)
    .await?;
    let sender_domain = sender_domain.ok_or_else(|| {
        ApiError::forbidden(
            "validation_error",
            "Forwarding needs a `forward.from` address on a domain you have verified for sending.",
        )
    })?;
    principal.require_send(sender_domain)?;
    let given = forward.to.unwrap_or_default();
    if given.is_empty() || given.len() > MAX_DESTINATIONS {
        return Err(ApiError::validation(
            "The `forward.to` takes between 1 and 10 addresses.",
        ));
    }
    let mut destinations = Vec::with_capacity(given.len());
    for address in given {
        let address = Mailbox::parse(&address)
            .map_err(|error| ApiError::validation(format!("Invalid `forward.to` field. {error}")))?
            .address;
        if domain_of(&address) == receiving_domain {
            return Err(ApiError::validation(
                "Forwarding to the receiving domain would create a loop.",
            ));
        }
        destinations.push(address);
    }
    Ok(Target::Forward {
        sender: forward.from,
        destinations,
    })
}

pub async fn find(tx: &mut Tx, principal: &Principal, id: Uuid) -> Result<Rule> {
    let mut query = QueryBuilder::new(RULES);
    query.push(" and r.id = ").push_bind(id);
    if let Some(domain_id) = principal.domain_id {
        query.push(" and r.domain_id = ").push_bind(domain_id);
    }
    query
        .build_query_as()
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(unknown_rule)
}

pub async fn list(State(app): State<App>, principal: Principal) -> Result<Json<Listing<Value>>> {
    let mut query = QueryBuilder::new(RULES);
    if let Some(domain_id) = principal.domain_id {
        query.push(" and r.domain_id = ").push_bind(domain_id);
    }
    query.push(" order by r.created_at desc, r.id desc");
    let mut tx = app.tenant(principal.tenant).await?;
    let rules: Vec<Rule> = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(Listing::all(
        rules.into_iter().map(Rule::view).collect(),
    )))
}

pub async fn get(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let rule = find(&mut tx, &principal, id).await?;
    tx.commit().await?;
    Ok(Json(rule.view()))
}

pub async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(body): Body<Create>,
) -> Result<(StatusCode, Json<Value>)> {
    let (recipient, domain) = pattern(&body.recipient)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let domain_id = receiving_domain(&mut tx, &principal, &domain).await?;
    let target = match (body.forward, body.webhook_id, body.inbox_id) {
        (Some(forward), None, None) => check_forward(&mut tx, &principal, &domain, forward).await?,
        (None, Some(id), None) => Target::Webhook(id),
        (None, None, Some(id)) => Target::Inbox(id),
        _ => {
            return Err(ApiError::validation(
                "Provide exactly one of `forward`, `webhook_id` and `inbox_id`.",
            ));
        }
    };
    let recipient = (recipient != format!("*@{domain}")).then_some(recipient);
    let enabled = body.enabled.unwrap_or(true);
    let id = insert(&mut tx, &principal, domain_id, recipient, target, enabled).await?;
    audit(&mut tx, &principal, "receiving_rule.created", id).await?;
    let rule = find(&mut tx, &principal, id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(rule.view())))
}

pub async fn receiving_domain(tx: &mut Tx, principal: &Principal, name: &str) -> Result<Uuid> {
    let id: Option<Uuid> = sqlx::query_scalar(
        "select id from domains where name = $1 and receiving and ($2::uuid is null or id = $2)",
    )
    .bind(name)
    .bind(principal.domain_id)
    .fetch_optional(&mut **tx)
    .await?;
    let id = id.ok_or_else(|| {
        ApiError::forbidden(
            "validation_error",
            format!("The `{name}` domain does not receive emails for this account or key."),
        )
        .hint("Enable receiving on the domain with PATCH /domains/{id}.")
    })?;
    advisory_lock(tx, &format!("{id}/receiving-rules")).await?;
    let count: i64 = sqlx::query_scalar(
        "select (select count(*) from forwarding_rules where domain_id = $1)
            + (select count(*) from inbound_routes where domain_id = $1)",
    )
    .bind(id)
    .fetch_one(&mut **tx)
    .await?;
    if count >= MAX_RULES {
        return Err(ApiError::validation("A domain can have at most 100 rules."));
    }
    Ok(id)
}

pub async fn insert(
    tx: &mut Tx,
    principal: &Principal,
    domain_id: Uuid,
    recipient: Option<String>,
    target: Target,
    enabled: bool,
) -> Result<Uuid> {
    let tenant = principal.tenant;
    let (webhook_id, inbox_id) = match target {
        Target::Forward {
            sender,
            destinations,
        } => {
            return Ok(sqlx::query_scalar(
                "insert into forwarding_rules(org_id, environment_id, domain_id, recipient, sender, destinations, enabled)
                 values ($1, $2, $3, $4, $5, $6, $7) returning id",
            )
            .bind(tenant.org_id)
            .bind(tenant.environment_id)
            .bind(domain_id)
            .bind(recipient)
            .bind(sender)
            .bind(json!(destinations))
            .bind(enabled)
            .fetch_one(&mut **tx)
            .await?);
        }
        Target::Webhook(id) => (Some(id), None),
        Target::Inbox(id) => {
            crate::inboxes::find(tx, principal, &id.to_string()).await?;
            (None, Some(id))
        }
    };
    let inserted: sqlx::Result<Uuid> = sqlx::query_scalar(
        "insert into inbound_routes(org_id, environment_id, domain_id, recipient, webhook_id, inbox_id, enabled)
         values ($1, $2, $3, $4, $5, $6, $7) returning id",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(domain_id)
    .bind(recipient)
    .bind(webhook_id)
    .bind(inbox_id)
    .bind(enabled)
    .fetch_one(&mut **tx)
    .await;
    inserted.map_err(|error| {
        if violates(
            &error,
            "inbound_routes_org_id_environment_id_webhook_id_fkey",
        ) {
            ApiError::not_found("Webhook")
        } else {
            error.into()
        }
    })
}

pub async fn update(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(body): Body<Update>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    find(&mut tx, &principal, id).await?;
    for statement in [
        "update forwarding_rules set enabled = $2 where id = $1",
        "update inbound_routes set enabled = $2 where id = $1",
    ] {
        sqlx::query(statement)
            .bind(id)
            .bind(body.enabled)
            .execute(&mut *tx)
            .await?;
    }
    audit(&mut tx, &principal, "receiving_rule.updated", id).await?;
    let rule = find(&mut tx, &principal, id).await?;
    tx.commit().await?;
    Ok(Json(rule.view()))
}

pub async fn remove(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    find(&mut tx, &principal, id).await?;
    for statement in [
        "delete from inbound_forwards where rule_id = $1",
        "delete from forwarding_rules where id = $1",
        "delete from inbound_routes where id = $1",
    ] {
        sqlx::query(statement).bind(id).execute(&mut *tx).await?;
    }
    audit(&mut tx, &principal, "receiving_rule.deleted", id).await?;
    tx.commit().await?;
    Ok(Json(
        json!({"object": "receiving_rule", "id": id, "deleted": true}),
    ))
}

pub async fn audit(tx: &mut Tx, principal: &Principal, action: &str, id: Uuid) -> sqlx::Result<()> {
    sqlx::query(
        "insert into audit_logs(org_id, environment_id, actor_id, action, resource_id)
         values ($1, $2, $3, $4, $5)",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(principal.actor_id().to_string())
    .bind(action)
    .bind(id.to_string())
    .execute(&mut **tx)
    .await?;
    Ok(())
}
