use crate::{
    events::Source,
    reply_text::plain_text,
    thread_emails::Email,
    threading::{self, Direction, NewEmail, Placement, own_message},
};
use chrono::{DateTime, Utc};
use flare_core::{App, Tenant, db::Tx};
use flare_mail::address::domain_of;
use serde_json::Value;
use uuid::Uuid;

const BATCH: i64 = 50;

#[derive(sqlx::FromRow)]
struct Sent {
    id: Uuid,
    envelope_from: String,
    request: Value,
    created_at: DateTime<Utc>,
}

pub async fn run(app: App) -> anyhow::Result<u64> {
    let waiting: Vec<(Uuid, Uuid, Uuid, Uuid)> = sqlx::query_as(
        "select org_id, environment_id, inbox_id, message_id from inbox_outgoing order by created_at limit $1",
    )
    .bind(BATCH)
    .fetch_all(&app.db)
    .await?;
    let mut filed = 0;
    for (org_id, environment_id, inbox_id, message_id) in waiting {
        let tenant = Tenant {
            org_id,
            environment_id,
        };
        match file_waiting(&app, tenant, inbox_id, message_id).await {
            Ok(done) => filed += u64::from(done),
            Err(error) => {
                tracing::error!(%message_id, error = %format!("{error:#}"), "sent email could not be added to its inbox");
            }
        }
    }
    if filed > 0 {
        app.events_ready.notify_waiters();
    }
    Ok(filed)
}

async fn file_waiting(
    app: &App,
    tenant: Tenant,
    inbox_id: Uuid,
    message_id: Uuid,
) -> anyhow::Result<bool> {
    let mut tx = app.tenant(tenant).await?;
    let claimed: Option<bool> = sqlx::query_scalar(
        "select exists(select 1 from inbound_forwards f where f.message_id = o.message_id)
         from inbox_outgoing o where inbox_id = $1 and message_id = $2 for update skip locked",
    )
    .bind(inbox_id)
    .bind(message_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(forwarded) = claimed else {
        return Ok(false);
    };
    if forwarded {
        forget(&mut tx, inbox_id, message_id).await?;
    } else {
        let placement = Placement::Matching;
        file(
            &mut tx,
            tenant,
            inbox_id,
            message_id,
            placement,
            Source::System,
        )
        .await?;
    }
    tx.commit().await?;
    Ok(true)
}

async fn forget(tx: &mut Tx, inbox_id: Uuid, message_id: Uuid) -> sqlx::Result<()> {
    sqlx::query("delete from inbox_outgoing where inbox_id = $1 and message_id = $2")
        .bind(inbox_id)
        .bind(message_id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub async fn file(
    tx: &mut Tx,
    tenant: Tenant,
    inbox_id: Uuid,
    message_id: Uuid,
    placement: Placement,
    source: Source,
) -> anyhow::Result<Option<Email>> {
    forget(tx, inbox_id, message_id).await?;
    let sent: Sent =
        sqlx::query_as("select id, envelope_from, request, created_at from messages where id = $1")
            .bind(message_id)
            .fetch_one(&mut **tx)
            .await?;
    Box::pin(threading::file(
        tx,
        tenant,
        inbox_id,
        placement,
        source,
        sent.into_email(),
    ))
    .await
}

pub async fn adopt(
    tx: &mut Tx,
    tenant: Tenant,
    inbox_id: Uuid,
    references: &[String],
) -> anyhow::Result<bool> {
    let ids: Vec<Uuid> = references.iter().filter_map(|id| own_message(id)).collect();
    let messages: Vec<Uuid> = sqlx::query_scalar(
        "select m.id from messages m join inboxes i on i.id = $2 and i.email_address = m.envelope_from
         where m.id = any($1) and m.broadcast_id is null and m.automation_run_id is null
         order by m.created_at",
    )
    .bind(&ids)
    .bind(inbox_id)
    .fetch_all(&mut **tx)
    .await?;
    for message_id in &messages {
        file(
            tx,
            tenant,
            inbox_id,
            *message_id,
            Placement::Matching,
            Source::System,
        )
        .await?;
    }
    Ok(!messages.is_empty())
}

fn strings(value: &Value) -> Vec<String> {
    match value {
        Value::String(value) => vec![value.clone()],
        Value::Array(values) => values
            .iter()
            .filter_map(|value| value.as_str().map(str::to_owned))
            .collect(),
        _ => Vec::new(),
    }
}

pub fn references(request: &Value) -> Vec<String> {
    let ids = |name: &str| -> Vec<String> {
        request["headers"]
            .as_object()
            .into_iter()
            .flatten()
            .filter(|(key, _)| key.eq_ignore_ascii_case(name))
            .flat_map(|(_, value)| value.as_str().unwrap_or_default().split_whitespace())
            .map(str::to_owned)
            .collect()
    };
    let mut references = ids("references");
    for id in ids("in-reply-to") {
        if !references.contains(&id) {
            references.push(id);
        }
    }
    references
}

impl Sent {
    fn into_email(self) -> NewEmail {
        let text = |field: &str| self.request[field].as_str().map(str::to_owned);
        NewEmail {
            id: self.id,
            direction: Direction::Outbound,
            sender: text("from").unwrap_or_else(|| self.envelope_from.clone()),
            to: strings(&self.request["to"]),
            cc: strings(&self.request["cc"]),
            bcc: strings(&self.request["bcc"]),
            reply_to: strings(&self.request["reply_to"]),
            subject: text("subject"),
            message_id: Some(format!("<{}@{}>", self.id, domain_of(&self.envelope_from))),
            references: references(&self.request),
            filenames: self.request["attachments"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|file| file["filename"].as_str().unwrap_or("attachment").to_owned())
                .collect(),
            text: plain_text(text("text").as_deref(), text("html").as_deref()).unwrap_or_default(),
            spam: false,
            at: self.created_at,
        }
    }
}
