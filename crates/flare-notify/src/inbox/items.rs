use chrono::{DateTime, Utc};
use flare_core::{ApiError, Listing, Page, Result, db::Tx};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{Postgres, QueryBuilder};
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct Item {
    pub id: Uuid,
    workflow_id: String,
    subject: Option<String>,
    body: String,
    avatar: Option<String>,
    redirect: Option<Value>,
    primary_action: Option<Value>,
    secondary_action: Option<Value>,
    primary_action_at: Option<DateTime<Utc>>,
    secondary_action_at: Option<DateTime<Utc>>,
    tags: Vec<String>,
    severity: String,
    data: Value,
    read_at: Option<DateTime<Utc>>,
    archived_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Serialize)]
struct Button {
    label: Value,
    redirect: Value,
    completed_at: Option<DateTime<Utc>>,
}

impl Button {
    fn new(action: Value, completed_at: Option<DateTime<Utc>>) -> Self {
        Self {
            label: action["label"].clone(),
            redirect: action["redirect"].clone(),
            completed_at,
        }
    }
}

#[derive(Serialize)]
pub struct Notification {
    object: &'static str,
    id: Uuid,
    workflow_id: String,
    subject: Option<String>,
    body: String,
    avatar: Option<String>,
    redirect: Option<Value>,
    primary_action: Option<Button>,
    secondary_action: Option<Button>,
    tags: Vec<String>,
    severity: String,
    data: Value,
    read: bool,
    archived: bool,
    read_at: Option<DateTime<Utc>>,
    archived_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
}

impl From<Item> for Notification {
    fn from(item: Item) -> Self {
        Self {
            object: "inbox_notification",
            id: item.id,
            workflow_id: item.workflow_id,
            subject: item.subject,
            body: item.body,
            avatar: item.avatar,
            redirect: item.redirect,
            primary_action: item
                .primary_action
                .map(|action| Button::new(action, item.primary_action_at)),
            secondary_action: item
                .secondary_action
                .map(|action| Button::new(action, item.secondary_action_at)),
            tags: item.tags,
            severity: item.severity,
            data: item.data,
            read: item.read_at.is_some(),
            archived: item.archived_at.is_some(),
            read_at: item.read_at,
            archived_at: item.archived_at,
            created_at: item.created_at,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    #[default]
    Active,
    Unread,
    Read,
    Archived,
    All,
}

impl Status {
    fn condition(self) -> &'static str {
        match self {
            Self::Active => " and archived_at is null",
            Self::Unread => " and archived_at is null and read_at is null",
            Self::Read => " and archived_at is null and read_at is not null",
            Self::Archived => " and archived_at is not null",
            Self::All => "",
        }
    }
}

pub async fn list(
    tx: &mut Tx,
    subscriber_id: &str,
    status: Status,
    page: Page,
) -> Result<Listing<Notification>> {
    let mut query =
        QueryBuilder::<Postgres>::new("select * from inbox_items where subscriber_id = ");
    query.push_bind(subscriber_id).push(status.condition());
    page.push(&mut query, "inbox_items");
    let rows: Vec<Item> = query.build_query_as().fetch_all(&mut **tx).await?;
    Ok(page.finish(rows).map(Notification::from))
}

pub async fn changed(
    tx: &mut Tx,
    subscriber_id: &str,
    since: DateTime<Utc>,
    sent: &HashMap<Uuid, DateTime<Utc>>,
    limit: i64,
) -> sqlx::Result<Vec<Item>> {
    let (ids, times): (Vec<Uuid>, Vec<DateTime<Utc>>) = sent.iter().unzip();
    sqlx::query_as(
        "select * from inbox_items where subscriber_id = $1 and updated_at > $2
            and not exists (select 1 from unnest($3::uuid[], $4::timestamptz[]) as sent(id, at)
                where sent.id = inbox_items.id and sent.at = inbox_items.updated_at)
         order by updated_at, id limit $5",
    )
    .bind(subscriber_id)
    .bind(since)
    .bind(ids)
    .bind(times)
    .bind(limit)
    .fetch_all(&mut **tx)
    .await
}

pub async fn unread(tx: &mut Tx, subscriber_id: &str) -> sqlx::Result<i64> {
    sqlx::query_scalar(
        "select count(*) from inbox_items where subscriber_id = $1 and read_at is null and archived_at is null",
    )
    .bind(subscriber_id)
    .fetch_one(&mut **tx)
    .await
}

fn missing() -> ApiError {
    ApiError::not_found("Notification")
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Marks {
    pub read: Option<bool>,
    pub archived: Option<bool>,
}

pub async fn mark(tx: &mut Tx, subscriber_id: &str, id: Uuid, marks: Marks) -> Result<Item> {
    sqlx::query_as(
        "update inbox_items set
            read_at = case when $3 then coalesce(read_at, clock_timestamp()) when not $3 then null else read_at end,
            archived_at = case when $4 then coalesce(archived_at, clock_timestamp()) when not $4 then null else archived_at end,
            updated_at = clock_timestamp()
         where subscriber_id = $1 and id = $2 returning *",
    )
    .bind(subscriber_id)
    .bind(id)
    .bind(marks.read)
    .bind(marks.archived)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(missing)
}

pub async fn mark_all_read(tx: &mut Tx, subscriber_id: &str) -> sqlx::Result<u64> {
    sqlx::query(
        "update inbox_items set read_at = clock_timestamp(), updated_at = clock_timestamp()
         where subscriber_id = $1 and read_at is null and archived_at is null",
    )
    .bind(subscriber_id)
    .execute(&mut **tx)
    .await
    .map(|done| done.rows_affected())
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Primary,
    Secondary,
}

pub async fn act(tx: &mut Tx, subscriber_id: &str, id: Uuid, action: Action) -> Result<Item> {
    let primary = matches!(action, Action::Primary);
    let item: Item = sqlx::query_as(
        "update inbox_items set
            primary_action_at = case when $3 and primary_action is not null
                then coalesce(primary_action_at, clock_timestamp()) else primary_action_at end,
            secondary_action_at = case when not $3 and secondary_action is not null
                then coalesce(secondary_action_at, clock_timestamp()) else secondary_action_at end,
            read_at = coalesce(read_at, clock_timestamp()), updated_at = clock_timestamp()
         where subscriber_id = $1 and id = $2 returning *",
    )
    .bind(subscriber_id)
    .bind(id)
    .bind(primary)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(missing)?;
    let offered = match action {
        Action::Primary => &item.primary_action,
        Action::Secondary => &item.secondary_action,
    };
    if offered.is_none() {
        return Err(ApiError::validation(
            "This notification has no such action.",
        ));
    }
    Ok(item)
}
