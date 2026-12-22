use crate::emails::{self, Stored};
use bytes::Bytes;
use flare_core::{ApiError, App, Principal, Result};
use flare_delivery::{Submission, commit, prepare};
use serde::Serialize;
use serde_json::Value;

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Recipient {
    address: String,
    kind: String,
    status: String,
}

pub struct Simulation {
    pub email: Stored,
    pub recipients: Vec<Recipient>,
    pub warnings: Vec<String>,
    pub raw: Bytes,
}

pub async fn run(app: &App, principal: &Principal, request: Value) -> Result<Simulation> {
    let submission = Submission {
        defaults: true,
        ..Submission::default()
    };
    let prepared = prepare(app, principal, vec![request], submission).await?;
    let mut tx = app.tenant(principal.tenant).await?;
    let outcome = commit(app, &mut tx, principal, prepared).await?;
    let missing = || ApiError::internal(anyhow::anyhow!("the simulated email was not stored"));
    let accepted = outcome.data.into_iter().next().ok_or_else(missing)?;
    let email = emails::find(&mut *tx, accepted.id)
        .await?
        .ok_or_else(missing)?;
    let recipients = sqlx::query_as(
        "select address, kind, status from message_recipients where message_id = $1
         order by array_position(array['to', 'cc', 'bcc'], kind), address",
    )
    .bind(accepted.id)
    .fetch_all(&mut *tx)
    .await?;
    tx.rollback().await?;
    let key = email.mime_key.as_deref().ok_or_else(missing)?;
    let raw = app.store.get(key, app.config.mime_max_bytes).await?;
    Ok(Simulation {
        email,
        recipients,
        warnings: accepted.warnings,
        raw,
    })
}
