use super::{
    Credentials, PRIMARY_INACTIVE, Row, check_condition, check_priority, has_primary, is_empty,
    leave_primary, lock, open, secret_scope,
};
use crate::{
    model::{Channel, within},
    providers,
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Principal, Result,
    db::Tx,
    input::{given, nullable},
};
use flare_mail::address::Mailbox;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Update {
    #[serde(default, deserialize_with = "given")]
    name: Option<String>,
    #[serde(default, deserialize_with = "given")]
    credentials: Option<BTreeMap<String, Option<String>>>,
    #[serde(default, deserialize_with = "nullable")]
    condition: Option<Option<Value>>,
    #[serde(default, deserialize_with = "given")]
    priority: Option<i32>,
    #[serde(default, deserialize_with = "given")]
    active: Option<bool>,
    #[serde(default, deserialize_with = "given")]
    primary: Option<bool>,
}

#[derive(sqlx::FromRow)]
pub struct Saved {
    #[sqlx(flatten)]
    pub row: Row,
    credential_cipher: String,
    conditions: Option<Value>,
    created_at: DateTime<Utc>,
}

impl Saved {
    pub async fn find(tx: &mut Tx, id: Uuid) -> Result<Self> {
        sqlx::query_as("select * from integrations where id = $1 for update")
            .bind(id)
            .fetch_optional(&mut **tx)
            .await?
            .ok_or_else(|| ApiError::not_found("Integration"))
    }

    pub fn channel(&self) -> Result<Channel> {
        Ok(serde_json::from_value(json!(self.row.channel))?)
    }

    pub fn credentials(&self, app: &App, principal: &Principal) -> Result<Credentials> {
        Ok(open(app, principal.tenant, &self.credential_cipher)?)
    }

    fn describe(&self, credentials: &Credentials) -> Result<Value> {
        Ok(json!({
            "object": "integration",
            "id": self.row.id,
            "identifier": self.row.identifier,
            "name": self.row.name,
            "provider": self.row.provider,
            "channel": self.row.channel,
            "active": self.row.active,
            "primary": self.row.is_primary,
            "priority": self.row.priority,
            "condition": self.conditions,
            "credentials": names_set(self.channel()?, &self.row.provider, credentials),
            "created_at": self.created_at,
        }))
    }
}

fn required(channel: Channel, provider: &str) -> &'static [&'static str] {
    match channel {
        Channel::Email => &["from"],
        _ => providers::find(channel, provider).map_or(&[], |provider| provider.credentials),
    }
}

fn accepted(channel: Channel, provider: &str) -> Vec<&'static str> {
    let optional = providers::find(channel, provider).map_or(&[][..], |found| found.optional);
    [required(channel, provider), optional].concat()
}

pub fn names_set(channel: Channel, provider: &str, credentials: &Credentials) -> Vec<&'static str> {
    accepted(channel, provider)
        .into_iter()
        .filter(|name| {
            credentials
                .get(*name)
                .is_some_and(|value| !value.is_empty())
        })
        .collect()
}

fn merge(
    saved: &Saved,
    credentials: &mut Credentials,
    changes: BTreeMap<String, Option<String>>,
) -> Result<()> {
    let channel = saved.channel()?;
    let names = accepted(channel, &saved.row.provider);
    for (name, value) in changes {
        if !names.contains(&name.as_str()) {
            let error = ApiError::validation(format!(
                "This integration has no credential named `{name}`."
            ));
            return Err(match names.is_empty() {
                true => error,
                false => error.hint(format!("Use one of: {}.", names.join(", "))),
            });
        }
        match value {
            Some(value) => credentials.insert(name, value),
            None => credentials.remove(&name),
        };
    }
    for name in required(channel, &saved.row.provider) {
        if credentials.get(*name).is_none_or(String::is_empty) {
            return Err(ApiError::validation(format!(
                "This integration needs the credential `{name}`."
            )));
        }
    }
    let sender = credentials
        .get("from")
        .filter(|_| channel == Channel::Email);
    if sender.is_some_and(|sender| Mailbox::parse(sender).is_err()) {
        return Err(ApiError::validation(
            "The credential `from` must be an email address such as `Acme <hello@example.com>`.",
        ));
    }
    Ok(())
}

impl Update {
    fn check(&mut self) -> Result<()> {
        if let Some(name) = &mut self.name {
            *name = name.trim().to_owned();
            within("name", name, 1, 120).map_err(ApiError::validation)?;
        }
        if let Some(priority) = self.priority {
            check_priority(priority)?;
        }
        match self.condition.as_ref().and_then(Option::as_ref) {
            Some(condition) if !is_empty(condition) => check_condition("condition", condition),
            _ => Ok(()),
        }
    }

    pub async fn save(mut self, app: &App, principal: &Principal, id: Uuid) -> Result<Value> {
        self.check()?;
        let mut tx = app.tenant(principal.tenant).await?;
        lock(&mut tx, principal.tenant).await?;
        let mut saved = Saved::find(&mut tx, id).await?;
        let mut credentials = saved.credentials(app, principal)?;
        if let Some(changes) = self.credentials {
            merge(&saved, &mut credentials, changes)?;
            saved.credential_cipher = app.cipher.encrypt(
                &serde_json::to_string(&credentials)?,
                &secret_scope(principal.tenant),
            )?;
        }
        if self.primary == Some(true) && !has_primary(saved.channel()?) {
            return Err(
                ApiError::validation("Only email and SMS integrations can be primary.")
                    .hint("Use `priority` to choose which integration is tried first."),
            );
        }
        let row = &mut saved.row;
        row.name = self.name.unwrap_or_else(|| row.name.clone());
        row.priority = self.priority.unwrap_or(row.priority);
        row.active = self.active.unwrap_or(row.active);
        row.is_primary = self.primary.unwrap_or(row.is_primary);
        if row.is_primary && !row.active {
            return Err(ApiError::validation(PRIMARY_INACTIVE)
                .hint("Send `primary: false` too, or make another integration primary first."));
        }
        if self.primary == Some(true) {
            leave_primary(&mut tx, &row.channel).await?;
        }
        if let Some(condition) = self.condition {
            saved.conditions = condition;
        }
        sqlx::query(
            "update integrations set name = $2, credential_cipher = $3, conditions = $4, priority = $5,
                active = $6, is_primary = $7 where id = $1",
        )
        .bind(id)
        .bind(&saved.row.name)
        .bind(&saved.credential_cipher)
        .bind(&saved.conditions)
        .bind(saved.row.priority)
        .bind(saved.row.active)
        .bind(saved.row.is_primary)
        .execute(&mut *tx)
        .await?;
        crate::audit::record(&mut tx, principal, "integration.updated", &id.to_string()).await?;
        tx.commit().await?;
        saved.describe(&credentials)
    }
}
