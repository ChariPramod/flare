use crate::{
    authentication::{self, Checked, Origin, SpamVerdict},
    limits::Limits,
    message::{self, Attached, Incoming, Unreadable},
    received::Content,
    routing,
};
use bytes::Bytes;
use chrono::{DateTime, Utc};
use flare_core::{App, Job, Tenant, db::Tx, outbox, store::Upload};
use futures::{StreamExt, stream};
use serde_json::{Value, json};
use sqlx::QueryBuilder;
use std::time::Duration;
use uuid::Uuid;

const PARALLEL: usize = 8;
const MAX_ATTEMPTS: i32 = 5;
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
    id: Uuid,
    file: Attached,
    upload: Upload,
}

struct Parsed {
    incoming: Incoming,
    checked: Checked,
    files: Vec<Stored>,
    body: Upload,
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

pub fn job() -> Job {
    Job::new("inbox.parse", Duration::from_secs(1), run)
}

async fn run(app: App) -> anyhow::Result<u64> {
    let rows = claim(&app, None).await?;
    let count = rows.len() as u64;
    stream::iter(rows)
        .for_each_concurrent(PARALLEL, |row| async {
            finish(&app, row).await;
        })
        .await;
    Ok(count)
}

pub async fn now(app: &App, id: Uuid) -> anyhow::Result<()> {
    for row in claim(app, Some(id)).await? {
        finish(app, row).await;
    }
    Ok(())
}

async fn claim(app: &App, id: Option<Uuid>) -> sqlx::Result<Vec<Waiting>> {
    let mut query = QueryBuilder::new(
        "with due as materialized (select id from inbound_messages where status = 'pending' and ",
    );
    match id {
        Some(id) => query.push("id = ").push_bind(id),
        None => query.push("(next_attempt_at <= now() or parse_at <= now())"),
    };
    query
        .push(" order by created_at limit ")
        .push_bind(PARALLEL as i64);
    query.push(
        " for update skip locked)
         update inbound_messages set attempts = attempts + 1, parse_at = now() + interval '5 minutes',
            next_attempt_at = '9999-12-31'
         where id in (select id from due)
         returning id, org_id, environment_id, domain_id, mail_from, rcpt_to, raw_key, size, attempts,
            remote_ip, helo, simulated, created_at",
    );
    query.build_query_as().fetch_all(&app.db).await
}

async fn finish(app: &App, row: Waiting) {
    let failure = match process(app, &row).await {
        Ok(()) => {
            app.events_ready.notify_waiters();
            return;
        }
        Err(failure) => failure,
    };
    if let Failure::Temporary(error) = &failure {
        tracing::warn!(inbound_id = %row.id, error = %format!("{error:#}"), "inbound parsing failed");
    }
    if let Err(error) = record_failure(app, &row, &failure).await {
        tracing::error!(inbound_id = %row.id, error = %error, "inbound failure could not be recorded");
    }
}

async fn process(app: &App, row: &Waiting) -> Result<(), Failure> {
    if row.attempts > MAX_ATTEMPTS {
        return Err(Failure::Permanent(FAILED));
    }
    let raw = app.store.get(&row.raw_key, row.size as usize).await?;
    let limits = Limits::load(&app.config);
    let copy = raw.clone();
    let incoming = tokio::task::spawn_blocking(move || message::parse(&copy, &limits))
        .await?
        .map_err(|Unreadable(reason)| Failure::Permanent(reason))?;
    let checked = check(app, row, &raw).await;
    let (files, body) = upload(app, row, &incoming).await?;
    let parsed = Parsed {
        incoming,
        checked,
        files,
        body,
    };
    Ok(save(app, row, &parsed).await?)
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
            id: Uuid::new_v4(),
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

async fn save(app: &App, row: &Waiting, parsed: &Parsed) -> anyhow::Result<()> {
    let mut tx = app.tenant(row.tenant()).await?;
    if !lock(&mut tx, row).await? {
        return Ok(());
    }
    for upload in parsed
        .files
        .iter()
        .map(|file| &file.upload)
        .chain([&parsed.body])
    {
        app.store.adopt(&mut tx, upload).await?;
    }
    insert_files(&mut tx, row, &parsed.files).await?;
    update(&mut tx, row, parsed).await?;
    record_attempt(&mut tx, row, "parsed", None).await?;
    let event = event(row, parsed);
    outbox::emit(&mut tx, row.tenant(), "email.received", event.clone()).await?;
    let spam = parsed.checked.spam.verdict == SpamVerdict::Spam;
    routing::route(&mut tx, row, &parsed.incoming, spam, &event).await?;
    tx.commit().await?;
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

async fn insert_files(tx: &mut Tx, row: &Waiting, files: &[Stored]) -> sqlx::Result<()> {
    for Stored { id, file, upload } in files {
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
    }
    Ok(())
}

async fn update(tx: &mut Tx, row: &Waiting, parsed: &Parsed) -> anyhow::Result<()> {
    let incoming = &parsed.incoming;
    let automated =
        row.mail_from.is_empty() || incoming.forwarded || incoming.automatic || incoming.bulk;
    sqlx::query(
        "update inbound_messages set status = 'parsed', error = null, parsed_at = now(), parse_at = null,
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

fn event(row: &Waiting, parsed: &Parsed) -> Value {
    let incoming = &parsed.incoming;
    let attachments: Vec<Value> = parsed
        .files
        .iter()
        .map(|Stored { id, file, .. }| {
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
    let delay = (5 * 2_i32.pow(row.attempts.clamp(0, 10) as u32)).min(3600);
    let mut tx = app.tenant(row.tenant()).await?;
    if !lock(&mut tx, row).await? {
        return Ok(());
    }
    record_attempt(&mut tx, row, "failed", Some(reason)).await?;
    sqlx::query(
        "update inbound_messages set error = $2, status = case when $3 then 'failed' else 'pending' end,
            parse_at = case when $3 then null else now() + make_interval(secs => $4) end
         where id = $1",
    )
    .bind(row.id)
    .bind(reason)
    .bind(last)
    .bind(f64::from(delay))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}
