use crate::{
    events::{self, Source},
    inboxes,
    input::Segments,
    threads,
};
use axum::{Json, extract::State, http::StatusCode};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Body, Listing, Principal, Result, Tenant,
    crypto::random_bytes,
    db::{Tx, advisory_lock},
    error::violates,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use uuid::Uuid;

const MAX_LABELS: i64 = 100;
pub const MAX_ADDED: usize = 10;
const PALETTE: [&str; 10] = [
    "#E93D82", "#E5484D", "#F76B15", "#FFC53D", "#46A758", "#12A594", "#0090FF", "#3E63DD",
    "#8E4EC6", "#8D8D8D",
];

#[derive(Clone, Debug, PartialEq, Serialize, sqlx::FromRow)]
pub struct Label {
    id: Uuid,
    name: String,
    color: String,
    created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, PartialEq, Serialize, sqlx::FromRow)]
pub struct Applied {
    id: Uuid,
    name: String,
    color: String,
}

#[derive(Debug, Deserialize)]
pub struct Create {
    name: String,
    #[serde(default)]
    color: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct Update {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    color: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct Selection {
    labels: Vec<Uuid>,
}

fn unknown_label() -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, "not_found", "Label not found.")
}

fn label_name(value: &str) -> Result<String> {
    let name = value.trim();
    if name.is_empty() || name.chars().count() > 64 || name.contains(char::is_control) {
        return Err(ApiError::validation(
            "The label `name` must have between 1 and 64 characters.",
        ));
    }
    Ok(name.to_owned())
}

fn label_color(value: &str) -> Result<String> {
    let digits = value.strip_prefix('#').unwrap_or_default();
    if digits.len() != 6 || !digits.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(ApiError::validation(
            "The label `color` must look like `#E93D82`.",
        ));
    }
    Ok(value.to_ascii_uppercase())
}

fn taken(error: sqlx::Error) -> ApiError {
    if violates(&error, "inbox_labels_name") {
        ApiError::validation("A label with this name already exists in the inbox.")
    } else {
        error.into()
    }
}

pub async fn list(
    State(app): State<App>,
    principal: Principal,
    Segments(inbox): Segments<String>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    let labels: Vec<Label> = sqlx::query_as(
        "select id, name, color, created_at from inbox_labels where inbox_id = $1 order by created_at, id",
    )
    .bind(inbox.id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"object": "list", "data": labels})))
}

pub async fn create(
    State(app): State<App>,
    principal: Principal,
    Segments(inbox): Segments<String>,
    Body(body): Body<Create>,
) -> Result<(StatusCode, Json<Value>)> {
    let name = label_name(&body.name)?;
    let color = match &body.color {
        Some(color) => label_color(color)?,
        None => PALETTE[usize::from(random_bytes::<1>()[0]) % PALETTE.len()].to_owned(),
    };
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    advisory_lock(&mut tx, &format!("{}/inbox-labels", inbox.id)).await?;
    let count: i64 = sqlx::query_scalar("select count(*) from inbox_labels where inbox_id = $1")
        .bind(inbox.id)
        .fetch_one(&mut *tx)
        .await?;
    if count >= MAX_LABELS {
        return Err(ApiError::validation(
            "An inbox can have at most 100 labels.",
        ));
    }
    let id: Uuid = sqlx::query_scalar(
        "insert into inbox_labels(org_id, environment_id, inbox_id, name, color)
         values ($1, $2, $3, $4, $5) returning id",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(inbox.id)
    .bind(name)
    .bind(color)
    .fetch_one(&mut *tx)
    .await
    .map_err(taken)?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"object": "inbox_label", "id": id})),
    ))
}

pub async fn update(
    State(app): State<App>,
    principal: Principal,
    Segments((inbox, label)): Segments<(String, Uuid)>,
    Body(body): Body<Update>,
) -> Result<Json<Value>> {
    let name = body.name.as_deref().map(label_name).transpose()?;
    let color = body.color.as_deref().map(label_color).transpose()?;
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    let updated = sqlx::query(
        "update inbox_labels set name = coalesce($3, name), color = coalesce($4, color)
         where id = $1 and inbox_id = $2",
    )
    .bind(label)
    .bind(inbox.id)
    .bind(name)
    .bind(color)
    .execute(&mut *tx)
    .await
    .map_err(taken)?;
    if updated.rows_affected() == 0 {
        return Err(unknown_label());
    }
    tx.commit().await?;
    Ok(Json(json!({"object": "inbox_label", "id": label})))
}

pub async fn remove(
    State(app): State<App>,
    principal: Principal,
    Segments((inbox, label)): Segments<(String, Uuid)>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    let deleted = sqlx::query("delete from inbox_labels where id = $1 and inbox_id = $2")
        .bind(label)
        .bind(inbox.id)
        .execute(&mut *tx)
        .await?;
    if deleted.rows_affected() == 0 {
        return Err(unknown_label());
    }
    tx.commit().await?;
    Ok(Json(
        json!({"object": "inbox_label", "id": label, "deleted": true}),
    ))
}

pub async fn applied(tx: &mut Tx, thread_id: Uuid) -> sqlx::Result<Vec<Applied>> {
    sqlx::query_as(
        "select l.id, l.name, l.color from inbox_thread_labels a join inbox_labels l on l.id = a.label_id
         where a.thread_id = $1 order by l.created_at, l.id",
    )
    .bind(thread_id)
    .fetch_all(&mut **tx)
    .await
}

pub async fn check(tx: &mut Tx, inbox_id: Uuid, labels: &BTreeSet<Uuid>) -> Result<()> {
    let labels: Vec<Uuid> = labels.iter().copied().collect();
    let known: i64 = sqlx::query_scalar(
        "select count(*) from inbox_labels where inbox_id = $1 and id = any($2)",
    )
    .bind(inbox_id)
    .bind(&labels)
    .fetch_one(&mut **tx)
    .await?;
    if known != labels.len() as i64 {
        return Err(unknown_label());
    }
    Ok(())
}

pub enum Change {
    Add(BTreeSet<Uuid>),
    Set(BTreeSet<Uuid>),
    Remove(Uuid),
}

async fn change(
    app: &App,
    principal: &Principal,
    inbox: &str,
    thread_id: Uuid,
    change: Change,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, principal, inbox).await?;
    threads::lock(&mut tx, inbox.id, thread_id).await?;
    let source = Source::of(principal);
    let (labels, changed) = apply(
        &mut tx,
        principal.tenant,
        source,
        inbox.id,
        thread_id,
        change,
    )
    .await?;
    if changed {
        threads::touch(&mut tx, principal, thread_id).await?;
    }
    tx.commit().await?;
    app.events_ready.notify_waiters();
    let Listing { object, data, .. } = Listing::all(labels);
    Ok(Json(json!({"object": object, "data": data})))
}

pub async fn apply(
    tx: &mut Tx,
    tenant: Tenant,
    source: Source,
    inbox_id: Uuid,
    thread_id: Uuid,
    change: Change,
) -> Result<(Vec<Applied>, bool)> {
    let before = applied(tx, thread_id).await?;
    let current: BTreeSet<Uuid> = before.iter().map(|label| label.id).collect();
    let wanted: BTreeSet<Uuid> = match &change {
        Change::Add(labels) => {
            check(tx, inbox_id, labels).await?;
            current.union(labels).copied().collect()
        }
        Change::Set(labels) => {
            check(tx, inbox_id, labels).await?;
            labels.clone()
        }
        Change::Remove(label) => {
            check(tx, inbox_id, &BTreeSet::from([*label])).await?;
            current.iter().copied().filter(|id| id != label).collect()
        }
    };
    let removed: Vec<Uuid> = current.difference(&wanted).copied().collect();
    let added: Vec<Uuid> = wanted.difference(&current).copied().collect();
    sqlx::query("delete from inbox_thread_labels where thread_id = $1 and label_id = any($2)")
        .bind(thread_id)
        .bind(&removed)
        .execute(&mut **tx)
        .await?;
    sqlx::query(
        "insert into inbox_thread_labels(org_id, environment_id, thread_id, label_id)
         select $1, $2, $3, unnest($4::uuid[])",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(thread_id)
    .bind(&added)
    .execute(&mut **tx)
    .await?;
    let after = applied(tx, thread_id).await?;
    let changed = !added.is_empty() || !removed.is_empty();
    if changed {
        let pick = |labels: &[Applied], ids: &[Uuid]| -> Vec<Applied> {
            labels
                .iter()
                .filter(|label| ids.contains(&label.id))
                .cloned()
                .collect()
        };
        events::thread(
            tx,
            tenant,
            "inbox.thread.labels.updated",
            source,
            inbox_id,
            thread_id,
            json!({"added": pick(&after, &added), "removed": pick(&before, &removed)}),
        )
        .await?;
    }
    Ok((after, changed))
}

pub async fn add_to_thread(
    State(app): State<App>,
    principal: Principal,
    Segments((inbox, thread)): Segments<(String, Uuid)>,
    Body(body): Body<Selection>,
) -> Result<Json<Value>> {
    if body.labels.is_empty() || body.labels.len() > MAX_ADDED {
        return Err(ApiError::validation("Send between 1 and 10 `labels`."));
    }
    let labels = body.labels.into_iter().collect();
    change(&app, &principal, &inbox, thread, Change::Add(labels)).await
}

pub async fn set_on_thread(
    State(app): State<App>,
    principal: Principal,
    Segments((inbox, thread)): Segments<(String, Uuid)>,
    Body(body): Body<Selection>,
) -> Result<Json<Value>> {
    if body.labels.len() > MAX_LABELS as usize {
        return Err(ApiError::validation("Send at most 100 `labels`."));
    }
    let labels = body.labels.into_iter().collect();
    change(&app, &principal, &inbox, thread, Change::Set(labels)).await
}

pub async fn remove_from_thread(
    State(app): State<App>,
    principal: Principal,
    Segments((inbox, thread, label)): Segments<(String, Uuid, Uuid)>,
) -> Result<Json<Value>> {
    change(&app, &principal, &inbox, thread, Change::Remove(label)).await
}
