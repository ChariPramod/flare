use crate::{
    authentication::{self, Checked, Origin, SpamVerdict},
    limits::Limits,
    message::{self, Attached, Incoming, Unreadable},
    received::Content,
    retry::{self, MAX_ATTEMPTS},
    routing,
};
use bytes::Bytes;
use chrono::{DateTime, Utc};
use flare_core::{App, Tenant, db::Tx, outbox, store::Upload};
use serde_json::{Value, json};
use sqlx::QueryBuilder;
use uuid::Uuid;

const MAX_INTERRUPTIONS: i32 = 5;
pub const CLAIM: &str = " update inbound_messages set attempts = attempts + 1,
    next_attempt_at = now() + interval '5 minutes' where ";
pub const CLAIMED: &str = " returning id, org_id, environment_id, domain_id, mail_from, rcpt_to, raw_key, size,
    attempts, remote_ip, helo, simulated, created_at, lower(split_part(mail_from, '@', 2)) as sender_domain,
    attempts - 1 - coalesce((select max(ordinal) from inbound_attempts
        where inbound_attempts.inbound_id = inbound_messages.id), 0) as interruptions";
const FAILED: &str = "Inbound parsing or storage failed";

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct Waiting {
    pub id: Uuid,
    pub org_id: Uuid,
    pub environment_id: Uuid,
    pub domain_id: Uuid,
    pub mail_from: String,
    pub rcpt_to: String,
    pub raw_key: String,
    pub size: i32,
    pub attempts: i32,
    pub remote_ip: Option<String>,
    pub helo: Option<String>,
    pub simulated: bool,
    pub created_at: DateTime<Utc>,
    pub sender_domain: String,
    pub interruptions: i32,
}

impl Waiting {
    pub fn tenant(&self) -> Tenant {
        Tenant {
            org_id: self.org_id,
            environment_id: self.environment_id,
        }
    }
}

struct Stored {
    file: Attached,
    upload: Upload,
}

struct Parsed {
    incoming: Incoming,
    checked: Checked,
    files: Vec<Stored>,
    body: Upload,
    adopted: bool,
}

enum Failure {
    Permanent(&'static str),
    Temporary(anyhow::Error),
}

impl<E: Into<anyhow::Error>> From<E> for Failure {
    fn from(error: E) -> Self {
        Self::Temporary(error.into())
    }
}

pub async fn now(app: &App, id: Uuid) -> anyhow::Result<()> {
    let mut query = QueryBuilder::new(CLAIM);
    query.push("status = 'pending' and id = ").push_bind(id);
    query.push(CLAIMED);
    let rows = query.build_query_as().fetch_all(&app.db).await?;
    finish(app, rows).await;
    Ok(())
}

pub async fn finish(app: &App, copies: Vec<Waiting>) {
    let (copies, interrupted): (Vec<Waiting>, Vec<Waiting>) = copies
        .into_iter()
        .partition(|row| row.interruptions < MAX_INTERRUPTIONS);
    for row in &interrupted {
        fail(app, row, &Failure::Permanent(FAILED)).await;
    }
    let Some(first) = copies.first() else {
        return;
    };
    match read(app, first).await {
        Ok(mut parsed) => {
            for row in &copies {
                if let Err(error) = save(app, row, &mut parsed).await {
                    fail(app, row, &Failure::Temporary(error)).await;
                }
            }
        }
        Err(failure) => {
            for row in &copies {
                fail(app, row, &failure).await;
            }
        }
    }
    app.events_ready.notify_waiters();
}

async fn fail(app: &App, row: &Waiting, failure: &Failure) {
    if let Failure::Temporary(error) = failure {
        tracing::warn!(inbound_id = %row.id, error = %format!("{error:#}"), "inbound parsing failed");
    }
    if let Err(error) = record_failure(app, row, failure).await {
        tracing::error!(inbound_id = %row.id, error = %error, "inbound failure could not be recorded");
    }
}

async fn read(app: &App, row: &Waiting) -> Result<Parsed, Failure> {
    let raw = app.store.get(&row.raw_key, row.size as usize).await?;
    let limits = Limits::load(&app.config);
    let copy = raw.clone();
    let incoming = tokio::task::spawn_blocking(move || message::parse(&copy, &limits))
        .await?
        .map_err(|Unreadable(reason)| Failure::Permanent(reason))?;
    let checked = check(app, row, &raw).await;
    let (files, body) = upload(app, row, &incoming).await?;
    Ok(Parsed {
        incoming,
        checked,
        files,
        body,
        adopted: false,
    })
}

async fn check(app: &App, row: &Waiting, raw: &Bytes) -> Checked {
    if row.simulated {
        return Checked::unknown();
    }
    let origin = Origin {
        ip: row.remote_ip.as_deref().and_then(|ip| ip.parse().ok()),
        helo: row.helo.as_deref().unwrap_or_default(),
        mail_from: &row.mail_from,
        host: &app.config.receiving_host,
    };
    authentication::check(app.dns.as_ref(), raw, &origin)
        .await
        .unwrap_or_else(|error| {
            tracing::warn!(inbound_id = %row.id, error = %format!("{error:#}"), "sender checks failed");
            Checked::unknown()
        })
}

async fn upload(
    app: &App,
    row: &Waiting,
    incoming: &Incoming,
) -> anyhow::Result<(Vec<Stored>, Upload)> {
    let tenant = row.tenant();
    let prefix = format!(
        "{}/{}/inbound/{}/{}",
        row.org_id,
        row.environment_id,
        row.id,
        Uuid::new_v4()
    );
    let mut files = Vec::with_capacity(incoming.attachments.len());
    for (index, file) in incoming.attachments.iter().enumerate() {
        let key = format!("{prefix}/{index}");
        let content = file.content.clone();
        let upload = app
            .store
            .upload(&app.db, tenant, &key, content, &file.content_type)
            .await?;
        files.push(Stored {
            file: file.clone(),
            upload,
        });
    }
    let content = Content {
        html: incoming.html.clone().unwrap_or_default(),
        text: incoming.text.clone().unwrap_or_default(),
        reply_to: incoming.sender_address.iter().cloned().collect(),
    };
    let key = format!("{prefix}/body.json");
    let content = serde_json::to_vec(&content)?;
    let body = app
        .store
        .upload(&app.db, tenant, &key, content, "application/json")
        .await?;
    Ok((files, body))
}

async fn save(app: &App, row: &Waiting, parsed: &mut Parsed) -> anyhow::Result<()> {
    let mut tx = app.tenant(row.tenant()).await?;
    if !lock(&mut tx, row).await? {
        return Ok(());
    }
    if !parsed.adopted {
        let files = parsed.files.iter().map(|file| &file.upload);
        for upload in files.chain([&parsed.body]) {
            app.store.adopt(&mut tx, upload).await?;
        }
    }
    let file_ids = insert_files(&mut tx, row, &parsed.files).await?;
    update(&mut tx, row, parsed).await?;
    record_attempt(&mut tx, row, "parsed", None).await?;
    let event = event(row, parsed, &file_ids);
    outbox::emit(&mut tx, row.tenant(), "email.received", event.clone()).await?;
    let spam = parsed.checked.spam.verdict == SpamVerdict::Spam;
    routing::route(&mut tx, row, &parsed.incoming, spam, &event).await?;
    tx.commit().await?;
    parsed.adopted = true;
    Ok(())
}

async fn lock(tx: &mut Tx, row: &Waiting) -> sqlx::Result<bool> {
    let found: Option<Uuid> = sqlx::query_scalar(
        "select id from inbound_messages where id = $1 and status = 'pending' and attempts = $2 for update",
    )
    .bind(row.id)
    .bind(row.attempts)
    .fetch_optional(&mut **tx)
    .await?;
    Ok(found.is_some())
}

async fn insert_files(tx: &mut Tx, row: &Waiting, files: &[Stored]) -> sqlx::Result<Vec<Uuid>> {
    let mut ids = Vec::with_capacity(files.len());
    for Stored { file, upload } in files {
        let id = Uuid::new_v4();
        sqlx::query(
            "insert into inbound_attachments(id, org_id, environment_id, inbound_id, filename, content_type,
                size, content_id, content_disposition, object_key)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
        )
        .bind(id)
        .bind(row.org_id)
        .bind(row.environment_id)
        .bind(row.id)
        .bind(&file.filename)
        .bind(&file.content_type)
        .bind(file.content.len() as i32)
        .bind(&file.content_id)
        .bind(file.disposition)
        .bind(&upload.key)
        .execute(&mut **tx)
        .await?;
        ids.push(id);
    }
    Ok(ids)
}

async fn update(tx: &mut Tx, row: &Waiting, parsed: &Parsed) -> anyhow::Result<()> {
    let incoming = &parsed.incoming;
    let automated =
        row.mail_from.is_empty() || incoming.forwarded || incoming.automatic || incoming.bulk;
    sqlx::query(
        "update inbound_messages set status = 'parsed', error = null, parsed_at = now(),
            subject = $2, headers = $3, body_key = $4, sender_address = $5, sender_name = $6,
            to_addresses = $7, cc_addresses = $8, reply_to_addresses = $9, received_for = $10,
            message_id = $11, reference_ids = $12, authentication = $13, spam = $14, automated = $15
         where id = $1",
    )
    .bind(row.id)
    .bind(&incoming.subject)
    .bind(&incoming.headers)
    .bind(&parsed.body.key)
    .bind(&incoming.sender_address)
    .bind(&incoming.sender_name)
    .bind(&incoming.to)
    .bind(&incoming.cc)
    .bind(&incoming.reply_to)
    .bind(&incoming.received_for)
    .bind(&incoming.message_id)
    .bind(&incoming.references)
    .bind(serde_json::to_value(parsed.checked.authentication)?)
    .bind(serde_json::to_value(&parsed.checked.spam)?)
    .bind(automated)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

fn event(row: &Waiting, parsed: &Parsed, file_ids: &[Uuid]) -> Value {
    let incoming = &parsed.incoming;
    let attachments: Vec<Value> = parsed
        .files
        .iter()
        .zip(file_ids)
        .map(|(Stored { file, .. }, id)| {
            json!({
                "id": id,
                "filename": file.filename,
                "content_type": file.content_type,
                "content_disposition": file.disposition,
                "content_id": file.content_id,
            })
        })
        .collect();
    json!({
        "email_id": row.id,
        "created_at": row.created_at,
        "from": incoming.sender_address.as_ref().unwrap_or(&row.mail_from),
        "to": [row.rcpt_to],
        "bcc": [],
        "cc": incoming.cc,
        "received_for": incoming.received_for,
        "message_id": incoming.message_id,
        "subject": incoming.subject,
        "attachments": attachments,
        "inbound_id": row.id,
        "domain_id": row.domain_id,
        "size": row.size,
        "attachment_count": parsed.files.len(),
        "authentication": parsed.checked.authentication,
        "spam": parsed.checked.spam,
        "simulated": row.simulated,
    })
}

async fn record_attempt(
    tx: &mut Tx,
    row: &Waiting,
    status: &str,
    error: Option<&str>,
) -> sqlx::Result<()> {
    sqlx::query(
        "insert into inbound_attempts(org_id, environment_id, inbound_id, ordinal, status, error)
         values ($1, $2, $3, $4, $5, $6)",
    )
    .bind(row.org_id)
    .bind(row.environment_id)
    .bind(row.id)
    .bind(row.attempts)
    .bind(status)
    .bind(error)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn record_failure(app: &App, row: &Waiting, failure: &Failure) -> anyhow::Result<()> {
    let (reason, last) = match failure {
        Failure::Permanent(reason) => (*reason, true),
        Failure::Temporary(_) => (FAILED, row.attempts >= MAX_ATTEMPTS),
    };
    let mut tx = app.tenant(row.tenant()).await?;
    if !lock(&mut tx, row).await? {
        return Ok(());
    }
    record_attempt(&mut tx, row, "failed", Some(reason)).await?;
    sqlx::query(
        "update inbound_messages set error = $2, status = case when $3 then 'failed' else 'pending' end,
            next_attempt_at = now() + make_interval(secs => $4)
         where id = $1",
    )
    .bind(row.id)
    .bind(reason)
    .bind(last)
    .bind(retry::pause(row.attempts))
    .execute(&mut *tx)
    .await?;
    if last {
        let event = json!({
            "email_id": row.id,
            "created_at": row.created_at,
            "from": row.mail_from,
            "to": [row.rcpt_to],
            "domain_id": row.domain_id,
            "size": row.size,
            "reason": reason,
            "simulated": row.simulated,
        });
        outbox::emit(&mut tx, row.tenant(), "email.receiving_failed", event).await?;
    }
    tx.commit().await?;
    if last {
        tracing::error!(inbound_id = %row.id, reason, "gave up on a received email");
    }
    Ok(())
}
