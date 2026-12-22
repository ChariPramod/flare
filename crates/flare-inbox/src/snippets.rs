use crate::{received, reply_text};
use flare_core::{App, Job, Tenant};
use serde_json::Value;
use std::time::Duration;
use uuid::Uuid;

const BATCH: i64 = 100;

#[derive(sqlx::FromRow)]
struct Missing {
    inbox_id: Uuid,
    id: Uuid,
    org_id: Uuid,
    environment_id: Uuid,
    direction: String,
}

pub fn job() -> Job {
    Job::new("inbox.snippets", Duration::from_secs(3600), run)
}

async fn run(app: App) -> anyhow::Result<u64> {
    let missing: Vec<Missing> = sqlx::query_as(
        "select inbox_id, id, org_id, environment_id, direction from inbox_emails
         where snippet is null limit $1",
    )
    .bind(BATCH)
    .fetch_all(&app.db)
    .await?;
    let mut filled = 0;
    for email in missing {
        match fill(&app, &email).await {
            Ok(()) => filled += 1,
            Err(error) => {
                tracing::warn!(email_id = %email.id, error = %format!("{error:#}"), "the first words of an email could not be read");
            }
        }
    }
    Ok(filled)
}

async fn fill(app: &App, email: &Missing) -> anyhow::Result<()> {
    let tenant = Tenant {
        org_id: email.org_id,
        environment_id: email.environment_id,
    };
    let content = if email.direction == "inbound" {
        let mut tx = app.tenant(tenant).await?;
        let key: Option<String> =
            sqlx::query_scalar("select body_key from inbound_messages where id = $1")
                .bind(email.id)
                .fetch_optional(&mut *tx)
                .await?
                .flatten();
        tx.commit().await?;
        received::content(app, key.as_deref())
            .await
            .map_err(|error| anyhow::anyhow!("{error:?}"))?
    } else {
        let mut tx = app.tenant(tenant).await?;
        let request: Option<Value> =
            sqlx::query_scalar("select request from messages where id = $1")
                .bind(email.id)
                .fetch_optional(&mut *tx)
                .await?;
        tx.commit().await?;
        let request = request.unwrap_or_default();
        let text = |field: &str| request[field].as_str().unwrap_or_default().to_owned();
        received::Content {
            html: text("html"),
            text: text("text"),
            reply_to: Vec::new(),
        }
    };
    let forwards = reply_text::is_forward(content.text(), content.html());
    let mut tx = app.tenant(tenant).await?;
    sqlx::query(
        "update inbox_emails e set snippet = $3,
            forwarded = forwarded or ($4 and direction = 'outbound' and subject ilike 'fwd:%'
                and exists(select 1 from inbox_emails o where o.thread_id = e.thread_id
                    and not o.forwarded and (o.received_at, o.id) < (e.received_at, e.id)))
         where inbox_id = $1 and id = $2 and snippet is null",
    )
    .bind(email.inbox_id)
    .bind(email.id)
    .bind(reply_text::snippet(content.text(), content.html()))
    .bind(forwards)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}
