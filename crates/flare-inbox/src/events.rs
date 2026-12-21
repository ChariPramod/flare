use crate::{drafts, inboxes, thread_emails, threads};
use flare_core::{Principal, Tenant, auth::Actor, db::Tx, outbox};
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    Api,
    Dashboard,
    Agent,
    System,
}

impl Source {
    pub fn of(principal: &Principal) -> Self {
        match principal.actor {
            Actor::ApiKey { .. } => Self::Api,
            Actor::Session { .. } => Self::Dashboard,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Api => "api",
            Self::Dashboard => "dashboard",
            Self::Agent => "agent",
            Self::System => "system",
        }
    }
}

async fn emit(tx: &mut Tx, tenant: Tenant, kind: &str, data: Value) -> sqlx::Result<()> {
    outbox::emit(tx, tenant, kind, data).await.map(|_| ())
}

pub async fn inbox(
    tx: &mut Tx,
    tenant: Tenant,
    kind: &str,
    source: Source,
    inbox_id: Uuid,
) -> sqlx::Result<()> {
    let mut data = json!({"source": source.as_str(), "inbox_id": inbox_id});
    if let Some(inbox) = inboxes::describe(tx, inbox_id).await? {
        data["inbox"] = inbox;
    }
    emit(tx, tenant, kind, data).await
}

pub async fn email(
    tx: &mut Tx,
    tenant: Tenant,
    kind: &str,
    source: Source,
    email: &thread_emails::Email,
) -> sqlx::Result<()> {
    let data = json!({
        "source": source.as_str(),
        "inbox_id": email.inbox_id,
        "thread_id": email.thread_id,
        "email_id": email.id,
        "thread": threads::summary(tx, email.thread_id).await?,
        "email": thread_emails::describe(tx, email).await?,
    });
    emit(tx, tenant, kind, data).await
}

pub async fn thread(
    tx: &mut Tx,
    tenant: Tenant,
    kind: &str,
    source: Source,
    inbox_id: Uuid,
    thread_id: Uuid,
    change: Value,
) -> sqlx::Result<()> {
    let mut data = change;
    data["source"] = source.as_str().into();
    data["inbox_id"] = json!(inbox_id);
    data["thread_id"] = json!(thread_id);
    data["thread"] = json!(threads::summary(tx, thread_id).await?);
    emit(tx, tenant, kind, data).await
}

pub async fn draft(
    tx: &mut Tx,
    tenant: Tenant,
    kind: &str,
    source: Source,
    draft: &drafts::Draft,
) -> sqlx::Result<()> {
    let mut data = json!({
        "source": source.as_str(),
        "inbox_id": draft.inbox_id,
        "draft_id": draft.id,
        "draft": drafts::describe(tx, draft).await?,
    });
    if let Some(thread_id) = draft.thread_id {
        data["thread_id"] = json!(thread_id);
        data["thread"] = json!(threads::summary(tx, thread_id).await?);
    }
    emit(tx, tenant, kind, data).await
}

pub async fn draft_sent(
    tx: &mut Tx,
    tenant: Tenant,
    source: Source,
    draft: &drafts::Draft,
    email: &thread_emails::Email,
) -> sqlx::Result<()> {
    let data = json!({
        "source": source.as_str(),
        "inbox_id": draft.inbox_id,
        "draft_id": draft.id,
        "thread_id": email.thread_id,
        "email_id": email.id,
        "thread": threads::summary(tx, email.thread_id).await?,
        "email": thread_emails::describe(tx, email).await?,
        "draft": drafts::describe(tx, draft).await?,
    });
    emit(tx, tenant, "inbox.draft.sent", data).await
}
