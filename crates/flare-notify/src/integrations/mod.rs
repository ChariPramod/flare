mod change;
mod results;
mod trial;

use self::{change::Update, results::Results, trial::Trial};
use crate::{
    failure::Failure,
    logic,
    model::{Channel, within},
    providers,
    scope::Scope,
    steps::http::without_nul,
};
use axum::{
    Json, Router,
    extract::State,
    routing::{patch, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Body, Id, Principal, Result, Tenant,
    auth::Action,
    crypto::new_api_key,
    db::{Tx, advisory_lock},
    error::violates,
    extract::parse_value,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use uuid::Uuid;

pub type Credentials = BTreeMap<String, String>;

pub fn router() -> Router<App> {
    Router::new()
        .route("/integrations/{id}", patch(update))
        .route("/integrations/{id}/test", post(test))
}

async fn update(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(body): Body<Value>,
) -> Result<Json<Value>> {
    principal.require(Action::ManageIntegrations)?;
    let update: Update = parse_value(without_nul(body))?;
    update.save(&app, &principal, id).await.map(Json)
}

async fn test(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(trial): Body<Trial>,
) -> Result<Json<Value>> {
    principal.require(Action::ManageIntegrations)?;
    trial.run(&app, &principal, id).await.map(Json)
}

#[derive(Clone, Debug)]
pub struct Integration {
    pub id: Uuid,
    pub identifier: String,
    pub provider: String,
    pub channel: Channel,
    pub credentials: Credentials,
}

#[derive(sqlx::FromRow)]
struct Stored {
    id: Uuid,
    identifier: String,
    provider: String,
    credential_cipher: String,
    conditions: Option<Value>,
}

fn secret_scope(tenant: Tenant) -> String {
    format!("{}/{}", tenant.org_id, tenant.environment_id)
}

fn open(app: &App, tenant: Tenant, cipher: &str) -> anyhow::Result<Credentials> {
    let plain = app.cipher.decrypt(cipher, &secret_scope(tenant))?;
    let fields: BTreeMap<String, Value> = serde_json::from_str(&plain)?;
    Ok(fields
        .into_iter()
        .map(|(name, value)| match value {
            Value::String(text) => (name, text),
            other => (name, other.to_string()),
        })
        .collect())
}

pub async fn pick(
    app: &App,
    tx: &mut Tx,
    tenant: Tenant,
    channel: Channel,
    scope: &Scope,
) -> Result<Option<Integration>, Failure> {
    let rows: Vec<Stored> = sqlx::query_as(
        "select id, identifier, provider, credential_cipher, conditions from integrations
         where channel = $1 and active order by is_primary desc, priority, created_at, id",
    )
    .bind(channel.as_str())
    .fetch_all(&mut **tx)
    .await?;
    for row in rows {
        let condition = row.conditions.as_ref().unwrap_or(&Value::Null);
        let fits = is_empty(condition)
            || logic::holds(condition, &scope.0).map_err(|error| {
                Failure::fatal(
                    "invalid_condition",
                    format!(
                        "The integration \"{}\" has a wrong condition: {error}.",
                        row.identifier
                    ),
                )
            })?;
        if fits {
            return Ok(Some(Integration {
                id: row.id,
                credentials: open(app, tenant, &row.credential_cipher)?,
                identifier: row.identifier,
                provider: row.provider,
                channel,
            }));
        }
    }
    Ok(None)
}

pub fn is_empty(condition: &Value) -> bool {
    condition.is_null() || condition.as_object().is_some_and(serde_json::Map::is_empty)
}

fn active() -> bool {
    true
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewIntegration {
    identifier: String,
    name: String,
    provider: String,
    channel: Channel,
    #[serde(default)]
    credentials: Credentials,
    #[serde(default = "active")]
    active: bool,
    #[serde(default)]
    primary: bool,
    #[serde(default)]
    priority: i32,
    #[serde(default)]
    conditions: Option<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Change {
    active: bool,
    #[serde(default)]
    primary: bool,
    #[serde(default)]
    priority: i32,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Row {
    pub id: Uuid,
    pub identifier: String,
    pub name: String,
    pub provider: String,
    pub channel: String,
    pub active: bool,
    pub is_primary: bool,
    pub priority: i32,
}

#[derive(sqlx::FromRow)]
struct Kept {
    #[sqlx(flatten)]
    row: Row,
    credential_cipher: String,
    conditions: Option<Value>,
    created_at: DateTime<Utc>,
    #[sqlx(flatten)]
    results: Results,
}

#[derive(Debug, Serialize)]
pub struct Listed {
    #[serde(flatten)]
    row: Row,
    conditions: Option<Value>,
    credentials: Option<Vec<&'static str>>,
    created_at: DateTime<Utc>,
    #[serde(flatten)]
    results: Results,
}

impl Kept {
    fn names_set(&self, app: &App, tenant: Tenant) -> anyhow::Result<Vec<&'static str>> {
        let channel = serde_json::from_value(json!(self.row.channel))?;
        let credentials = open(app, tenant, &self.credential_cipher)?;
        Ok(change::names_set(channel, &self.row.provider, &credentials))
    }

    fn listed(self, app: &App, tenant: Tenant) -> Listed {
        let credentials = self
            .names_set(app, tenant)
            .inspect_err(|_| tracing::warn!(integration_id = %self.row.id, "could not read the credentials of an integration"))
            .ok();
        Listed {
            row: self.row,
            conditions: self.conditions,
            credentials,
            created_at: self.created_at,
            results: self.results,
        }
    }
}

pub fn catalog() -> Value {
    let offered = |channel: Channel| -> Vec<Value> {
        providers::PROVIDERS
            .iter()
            .filter(|provider| provider.channel == channel)
            .map(|provider| json!({"id": provider.id, "name": provider.name, "credentials": provider.credentials,
                "optional": provider.optional}))
            .collect()
    };
    json!({
        "email": [{"id": "smtp", "name": "Flare email",
            "description": "All workflow email enters the Flare email pipeline."}],
        "sms": offered(Channel::Sms),
        "push": offered(Channel::Push),
        "chat": offered(Channel::Chat),
        "in_app": [{"id": "flare", "name": "Flare Inbox"}],
    })
}

fn has_primary(channel: Channel) -> bool {
    matches!(channel, Channel::Email | Channel::Sms)
}

fn check_priority(priority: i32) -> Result<()> {
    if (0..=100).contains(&priority) {
        return Ok(());
    }
    Err(ApiError::validation(
        "The `priority` must be between 0 and 100.",
    ))
}

fn check_condition(field: &str, condition: &Value) -> Result<()> {
    logic::check(condition)
        .map_err(|error| ApiError::validation(format!("The `{field}` is wrong: {error}.")))
}

const PRIMARY_INACTIVE: &str = "A primary integration must be active";

impl NewIntegration {
    fn check(&self) -> Result<()> {
        crate::model::check_identifier("identifier", &self.identifier)
            .and_then(|()| within("name", &self.name, 1, 120))
            .and_then(|()| within("provider", &self.provider, 1, 80))
            .map_err(ApiError::validation)?;
        check_priority(self.priority)?;
        if let Some(condition) = self
            .conditions
            .as_ref()
            .filter(|condition| !is_empty(condition))
        {
            logic::check(condition).map_err(|error| {
                ApiError::validation(format!("The `conditions` are wrong: {error}."))
            })?;
        }
        if self.primary && !self.active && has_primary(self.channel) {
            return Err(ApiError::validation(PRIMARY_INACTIVE));
        }
        match self.channel {
            Channel::Email if self.provider != "smtp" => Err(ApiError::validation(
                "Flare sends workflow email itself: `provider` must be `smtp`.",
            )),
            Channel::Email => Ok(()),
            Channel::InApp if self.provider == "flare" => Ok(()),
            channel => self.check_provider(channel),
        }
    }

    fn check_provider(&self, channel: Channel) -> Result<()> {
        let Some(provider) = providers::find(channel, &self.provider) else {
            let names: Vec<_> = providers::PROVIDERS
                .iter()
                .filter(|provider| provider.channel == channel)
                .map(|provider| provider.id)
                .collect();
            return Err(ApiError::validation(format!(
                "Flare can't send {} messages through `{}`.",
                channel.as_str(),
                self.provider
            ))
            .hint(match names.is_empty() {
                true => "The in-app channel uses the provider `flare`.".to_owned(),
                false => format!("Use one of: {}.", names.join(", ")),
            }));
        };
        let missing = provider
            .credentials
            .iter()
            .find(|name| self.credentials.get(**name).is_none_or(String::is_empty));
        match missing {
            None => Ok(()),
            Some(name) => Err(ApiError::validation(format!(
                "The {} integration needs the credential `{name}`.",
                provider.name
            ))
            .hint(format!("Send {}.", provider.credentials.join(", ")))),
        }
    }

    fn relay_credentials(&self, password: &str) -> Credentials {
        let from = self.credentials.get("from").cloned().unwrap_or_default();
        [
            ("host", "flare-smtp-relay"),
            ("port", "2525"),
            ("user", "flare"),
            ("password", password),
            ("from", &from),
            ("senderName", "Flare"),
        ]
        .into_iter()
        .map(|(name, value)| (name.to_owned(), value.to_owned()))
        .collect()
    }
}

fn configured() -> ApiError {
    ApiError::conflict("integration_exists", "Integration is already configured")
}

pub async fn list(app: &App, tenant: Tenant) -> Result<Vec<Listed>> {
    let mut tx = app.tenant(tenant).await?;
    let rows: Vec<Kept> = sqlx::query_as(results::LISTED).fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(rows
        .into_iter()
        .map(|row| row.listed(app, tenant))
        .collect())
}

async fn lock(tx: &mut Tx, tenant: Tenant) -> sqlx::Result<()> {
    advisory_lock(tx, &format!("{}/integrations", tenant.environment_id)).await
}

async fn leave_primary(tx: &mut Tx, channel: &str) -> sqlx::Result<()> {
    sqlx::query("update integrations set is_primary = false where channel = $1 and is_primary")
        .bind(channel)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub async fn create(app: &App, principal: &Principal, input: NewIntegration) -> Result<Row> {
    input.check()?;
    let tenant = principal.tenant;
    let mut tx = app.tenant(tenant).await?;
    lock(&mut tx, tenant).await?;
    let taken: bool = sqlx::query_scalar(
        "select exists(select 1 from integrations where identifier = $1 or (channel = 'in_app' and $2 = 'in_app'))",
    )
    .bind(&input.identifier)
    .bind(input.channel.as_str())
    .fetch_one(&mut *tx)
    .await?;
    if taken {
        return Err(configured());
    }
    let relay = (input.channel == Channel::Email).then(new_api_key);
    let mut relay_id: Option<Uuid> = None;
    if let Some(key) = &relay {
        relay_id = sqlx::query_scalar(
            "insert into api_keys(org_id, environment_id, name, token_hash, prefix, permission)
             values ($1, $2, $3, $4, $5, 'sending_access') returning id",
        )
        .bind(tenant.org_id)
        .bind(tenant.environment_id)
        .bind(format!("SMTP {}", input.name))
        .bind(&key.hash)
        .bind(&key.prefix)
        .fetch_one(&mut *tx)
        .await?;
    }
    let credentials = match &relay {
        Some(key) => input.relay_credentials(&key.token),
        None => input.credentials.clone(),
    };
    let primary = input.primary && has_primary(input.channel);
    if primary {
        leave_primary(&mut tx, input.channel.as_str()).await?;
    }
    let cipher = app
        .cipher
        .encrypt(&serde_json::to_string(&credentials)?, &secret_scope(tenant))?;
    let row: Row = sqlx::query_as(
        "insert into integrations(org_id, environment_id, identifier, provider, channel, name, credential_cipher,
            active, is_primary, priority, conditions, relay_key_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         returning id, identifier, name, provider, channel, active, is_primary, priority",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(&input.identifier)
    .bind(&input.provider)
    .bind(input.channel.as_str())
    .bind(&input.name)
    .bind(cipher)
    .bind(input.active)
    .bind(primary)
    .bind(input.priority)
    .bind(&input.conditions)
    .bind(relay_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|error| {
        let clash = ["integrations_org_id_environment_id_identifier_key", "integrations_primary"];
        match clash.iter().any(|name| violates(&error, name)) {
            true => configured(),
            false => error.into(),
        }
    })?;
    crate::audit::record(
        &mut tx,
        principal,
        "integration.created",
        &row.id.to_string(),
    )
    .await?;
    tx.commit().await?;
    Ok(row)
}

pub async fn change(app: &App, principal: &Principal, id: Uuid, change: &Change) -> Result<Value> {
    check_priority(change.priority)?;
    let mut tx = app.tenant(principal.tenant).await?;
    lock(&mut tx, principal.tenant).await?;
    let channel: String =
        sqlx::query_scalar("select channel from integrations where id = $1 for update")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| ApiError::not_found("Integration"))?;
    let can_lead = matches!(channel.as_str(), "email" | "sms");
    if change.primary && !change.active && can_lead {
        return Err(ApiError::validation(PRIMARY_INACTIVE));
    }
    let primary = change.primary && can_lead;
    if primary {
        leave_primary(&mut tx, &channel).await?;
    }
    sqlx::query(
        "update integrations set active = $2, is_primary = $3, priority = $4 where id = $1",
    )
    .bind(id)
    .bind(change.active)
    .bind(primary)
    .bind(change.priority)
    .execute(&mut *tx)
    .await?;
    crate::audit::record(&mut tx, principal, "integration.updated", &id.to_string()).await?;
    tx.commit().await?;
    Ok(json!({
        "id": id, "active": change.active, "primary": primary, "priority": change.priority
    }))
}

pub async fn remove(app: &App, principal: &Principal, id: Uuid) -> Result<()> {
    let mut tx = app.tenant(principal.tenant).await?;
    let relay: Option<Uuid> =
        sqlx::query_scalar("delete from integrations where id = $1 returning relay_key_id")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| ApiError::not_found("Integration"))?;
    if let Some(key) = relay {
        sqlx::query("update api_keys set revoked_at = now() where id = $1")
            .bind(key)
            .execute(&mut *tx)
            .await?;
    }
    crate::audit::record(&mut tx, principal, "integration.deleted", &id.to_string()).await?;
    tx.commit().await?;
    Ok(())
}
