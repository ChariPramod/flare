use crate::{
    received,
    retry::{self, MAX_ATTEMPTS},
};
use axum::http::StatusCode;
use base64::{Engine, engine::general_purpose::STANDARD};
use flare_core::{
    ApiError, App, Job, Principal, Result, Tenant,
    auth::{Actor, Role},
};
use flare_delivery::{Submission, commit, prepare};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::time::Duration;
use uuid::Uuid;

const BATCH: i64 = 4;
const DISABLED: &str = "Forwarding rule disabled";

#[derive(Clone, Debug, Deserialize)]
struct Rule {
    sender: String,
    destinations: Vec<String>,
}

#[derive(Debug, sqlx::FromRow)]
struct Waiting {
    id: Uuid,
    org_id: Uuid,
    environment_id: Uuid,
    inbound_id: Uuid,
    rule_id: Uuid,
    rule: sqlx::types::Json<Rule>,
    attempts: i32,
}

#[derive(sqlx::FromRow)]
struct Message {
    subject: Option<String>,
    body_key: Option<String>,
    reply_to_addresses: Vec<String>,
}

impl Waiting {
    fn tenant(&self) -> Tenant {
        Tenant {
            org_id: self.org_id,
            environment_id: self.environment_id,
        }
    }

    fn principal(&self) -> Principal {
        Principal {
            tenant: self.tenant(),
            actor: Actor::Session {
                user_id: self.id,
                session_id: self.id,
            },
            role: Role::Developer,
            sending_only: false,
            domain_id: None,
            can_manage_keys: false,
            allow_publish: false,
            production: false,
        }
    }
}

pub fn job() -> Job {
    Job::new("inbox.forward", Duration::from_secs(1), run)
}

async fn run(app: App) -> anyhow::Result<u64> {
    let rows: Vec<Waiting> = sqlx::query_as(
        "with due as materialized (select id from inbound_forwards
            where status = 'pending' and next_attempt_at <= now()
            order by next_attempt_at limit $1 for update skip locked)
         update inbound_forwards set next_attempt_at = now() + interval '5 minutes'
         where id in (select id from due)
         returning id, org_id, environment_id, inbound_id, rule_id, rule, attempts",
    )
    .bind(BATCH)
    .fetch_all(&app.db)
    .await?;
    for row in &rows {
        match forward(&app, row).await {
            Ok(()) => {
                app.mail_ready.notify_waiters();
                app.events_ready.notify_waiters();
            }
            Err(error) => {
                tracing::warn!(forward_id = %row.id, error = %format!("{error:?}"), "forwarding failed");
                record_failure(&app, row, &error).await?;
            }
        }
    }
    Ok(rows.len() as u64)
}

async fn forward(app: &App, row: &Waiting) -> Result<()> {
    let Some(request) = request(app, row).await? else {
        return Ok(());
    };
    let principal = row.principal();
    let submission = Submission {
        forwarded_id: Some(row.id),
        ..Submission::default()
    };
    let prepared = prepare(app, &principal, vec![request], submission).await?;
    let mut tx = app.tenant(row.tenant()).await?;
    let pending: Option<Uuid> = sqlx::query_scalar(
        "select id from inbound_forwards where id = $1 and status = 'pending' for update",
    )
    .bind(row.id)
    .fetch_optional(&mut *tx)
    .await?;
    if pending.is_none() {
        return Ok(());
    }
    let outcome = commit(app, &mut tx, &principal, prepared).await?;
    let sent = outcome.data.first().map(|accepted| accepted.id);
    sqlx::query(
        "update inbound_forwards set status = 'submitted', message_id = $2, attempts = attempts + 1, error = null
         where id = $1",
    )
    .bind(row.id)
    .bind(sent)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

async fn request(app: &App, row: &Waiting) -> Result<Option<Value>> {
    let mut tx = app.tenant(row.tenant()).await?;
    let disabled = sqlx::query(
        "update inbound_forwards set status = 'skipped', error = $3 where id = $1
            and not exists(select 1 from forwarding_rules where id = $2 and enabled)",
    )
    .bind(row.id)
    .bind(row.rule_id)
    .bind(DISABLED)
    .execute(&mut *tx)
    .await?;
    if disabled.rows_affected() > 0 {
        tx.commit().await?;
        return Ok(None);
    }
    let message: Message = sqlx::query_as(
        "select subject, body_key, reply_to_addresses from inbound_messages where id = $1",
    )
    .bind(row.inbound_id)
    .fetch_one(&mut *tx)
    .await?;
    let files = received::attachments(&mut tx, &[row.inbound_id]).await?;
    tx.commit().await?;
    let body = received::content(app, message.body_key.as_deref()).await?;
    let reply_to = if message.reply_to_addresses.is_empty() {
        body.reply_to.clone()
    } else {
        message.reply_to_addresses
    };
    let mut attachments = Vec::with_capacity(files.len());
    for file in files {
        let content = app.store.get(&file.object_key, file.size as usize).await?;
        let mut attachment = json!({
            "filename": file.filename,
            "content_type": file.content_type,
            "content": STANDARD.encode(content),
        });
        if let Some(id) = file.content_id.filter(|id| id.len() <= 255) {
            attachment["content_id"] = id.into();
        }
        attachments.push(attachment);
    }
    let subject = message.subject.filter(|subject| !subject.trim().is_empty());
    let mut request = json!({
        "from": row.rule.sender,
        "to": row.rule.destinations,
        "subject": subject.unwrap_or_else(|| "(no subject)".to_owned()),
        "attachments": attachments,
        "headers": {"Auto-Submitted": "auto-generated"},
    });
    if let Some(fields) = request.as_object_mut() {
        fields.extend(bodies(&body));
        if !reply_to.is_empty() {
            fields.insert("reply_to".into(), json!(reply_to));
        }
    }
    Ok(Some(request))
}

fn bodies(body: &received::Content) -> Map<String, Value> {
    let mut fields = Map::new();
    if let Some(html) = body.html() {
        fields.insert("html".into(), html.into());
    }
    if let Some(text) = body.text() {
        fields.insert("text".into(), text.into());
    }
    if fields.is_empty() {
        fields.insert("text".into(), " ".into());
    }
    fields
}

fn pause(error: &ApiError) -> Option<u64> {
    let paused = matches!(error.name, "sending_not_approved" | "route_required")
        || error.status == StatusCode::TOO_MANY_REQUESTS;
    let default = if error.status == StatusCode::TOO_MANY_REQUESTS {
        60
    } else {
        300
    };
    paused.then(|| error.retry_after.unwrap_or(default).clamp(60, 3600))
}

async fn record_failure(app: &App, row: &Waiting, error: &ApiError) -> anyhow::Result<()> {
    let pause = pause(error);
    let reason: String = if error.is_internal() {
        "Forwarding submission failed".into()
    } else {
        error.message.chars().take(500).collect()
    };
    let spent = i32::from(pause.is_none());
    let last = !error.is_internal() || row.attempts + 1 >= MAX_ATTEMPTS;
    let mut tx = app.tenant(row.tenant()).await?;
    sqlx::query(
        "update inbound_forwards set attempts = attempts + $2, error = $3,
            status = case when $4 then 'failed' else 'pending' end,
            next_attempt_at = now() + make_interval(secs => $5)
         where id = $1 and status = 'pending'",
    )
    .bind(row.id)
    .bind(spent)
    .bind(reason)
    .bind(last && pause.is_none())
    .bind(pause.map_or_else(|| retry::pause(row.attempts + 1), |seconds| seconds as f64))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}
