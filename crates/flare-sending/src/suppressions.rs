mod files;

use crate::audit;
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Body, Listing, Page, Params, Principal, Result,
    db::{Tx, advisory_lock},
    outbox,
    page::PageQuery,
};
use flare_mail::address::Mailbox;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::QueryBuilder;
use std::collections::BTreeMap;
use uuid::Uuid;

const MAX_BATCH: usize = 100;
const SELECT: &str = "select suppressions.id, suppressions.address, suppressions.reason, suppressions.protected, suppressions.created_at,
    case when suppressions.reason <> 'manual' then (
        select r.message_id from message_recipients r
        join messages m on m.id = r.message_id and m.org_id = r.org_id
        where r.org_id = suppressions.org_id and r.address = suppressions.address and r.status in ('bounced', 'complained')
        order by m.created_at desc limit 1
    ) end as source_id
 from suppressions where true";

pub fn router() -> Router<App> {
    Router::new()
        .route("/suppressions", post(create).get(list))
        .route("/suppressions/batch/add", post(batch_add))
        .route("/suppressions/batch/remove", post(batch_remove))
        .route("/suppressions/export", get(files::export))
        .route("/suppressions/import", post(files::import))
        .route("/suppressions/{suppression}", get(retrieve).delete(remove))
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Origin {
    Bounce,
    Complaint,
    Manual,
}

impl Origin {
    fn of(reason: &str) -> Self {
        match reason {
            "manual" => Self::Manual,
            "complaint" => Self::Complaint,
            _ => Self::Bounce,
        }
    }

    fn reasons(self) -> Vec<String> {
        let reasons: &[&str] = match self {
            Self::Manual => &["manual"],
            Self::Complaint => &["complaint"],
            Self::Bounce => &["hard_bounce", "soft_bounce", "unknown_bounce"],
        };
        reasons.iter().map(|reason| (*reason).to_owned()).collect()
    }
}

#[derive(Debug, sqlx::FromRow)]
struct Row {
    id: Uuid,
    address: String,
    reason: String,
    protected: bool,
    created_at: DateTime<Utc>,
    source_id: Option<Uuid>,
}

#[derive(Debug, Serialize)]
struct Suppression {
    object: &'static str,
    id: Uuid,
    email: String,
    origin: Origin,
    source_id: Option<Uuid>,
    created_at: DateTime<Utc>,
    reason: String,
    protected: bool,
}

impl From<Row> for Suppression {
    fn from(row: Row) -> Self {
        Self {
            object: "suppression",
            id: row.id,
            email: row.address,
            origin: Origin::of(&row.reason),
            source_id: row.source_id,
            created_at: row.created_at,
            reason: row.reason,
            protected: row.protected,
        }
    }
}

#[derive(Clone, Debug)]
pub enum Selector {
    Id(Uuid),
    Email(String),
}

impl Selector {
    fn parse(value: &str) -> Result<Self> {
        match value.parse() {
            Ok(id) => Ok(Self::Id(id)),
            Err(_) => address(value).map(Self::Email),
        }
    }
}

fn address(value: &str) -> Result<String> {
    Mailbox::parse(value)
        .map(|mailbox| mailbox.address)
        .map_err(|error| ApiError::validation(format!("Invalid `email` field. {error}")))
}

async fn find(tx: &mut Tx, selector: &Selector) -> Result<Option<Row>> {
    let mut query = QueryBuilder::new(SELECT);
    match selector {
        Selector::Id(id) => query.push(" and suppressions.id = ").push_bind(*id),
        Selector::Email(email) => query
            .push(" and suppressions.address = ")
            .push_bind(email.clone()),
    };
    Ok(query.build_query_as().fetch_optional(&mut **tx).await?)
}

pub async fn lock(tx: &mut Tx, principal: &Principal, address: &str) -> sqlx::Result<()> {
    advisory_lock(
        tx,
        &format!("{}/{address}/suppression", principal.tenant.org_id),
    )
    .await
}

pub async fn add(tx: &mut Tx, principal: &Principal, address: &str) -> Result<Uuid> {
    lock(tx, principal, address).await?;
    if let Some(existing) = find(tx, &Selector::Email(address.to_owned())).await? {
        return Ok(existing.id);
    }
    let (id, created_at): (Uuid, DateTime<Utc>) = sqlx::query_as(
        "insert into suppressions(org_id, address, reason) values ($1, $2, 'manual') returning id, created_at",
    )
    .bind(principal.tenant.org_id)
    .bind(address)
    .fetch_one(&mut **tx)
    .await?;
    let added = Suppression::from(Row {
        id,
        address: address.to_owned(),
        reason: "manual".into(),
        protected: false,
        created_at,
        source_id: None,
    });
    outbox::emit(
        tx,
        principal.tenant,
        "suppression.added",
        serde_json::to_value(&added)?,
    )
    .await?;
    audit::record(
        tx,
        principal,
        "suppression.created",
        Some(id),
        json!({"email": address}),
    )
    .await?;
    Ok(id)
}

pub async fn take(tx: &mut Tx, principal: &Principal, selector: &Selector) -> Result<Uuid> {
    let missing = || ApiError::not_found("Suppression");
    let found = find(tx, selector).await?.ok_or_else(missing)?;
    lock(tx, principal, &found.address).await?;
    let current = find(tx, selector).await?.ok_or_else(missing)?;
    if current.protected {
        return Err(ApiError::conflict(
            "suppression_protected",
            format!(
                "{} is suppressed because of a {} and cannot be removed through the API.",
                current.address,
                current.reason.replace('_', " "),
            ),
        )
        .hint("Sending to this address again would damage your reputation. If the mailbox works now, ask your operator to restore it."));
    }
    sqlx::query("delete from suppressions where id = $1")
        .bind(current.id)
        .execute(&mut **tx)
        .await?;
    let removed = Suppression::from(current);
    outbox::emit(
        tx,
        principal.tenant,
        "suppression.removed",
        serde_json::to_value(&removed)?,
    )
    .await?;
    audit::record(
        tx,
        principal,
        "suppression.removed",
        Some(removed.id),
        json!({"email": removed.email}),
    )
    .await?;
    Ok(removed.id)
}

#[derive(Deserialize)]
struct Create {
    email: String,
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(input): Body<Create>,
) -> Result<(StatusCode, Json<Value>)> {
    let email = address(&input.email)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let id = add(&mut tx, &principal, &email).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok((
        StatusCode::CREATED,
        Json(json!({"object": "suppression", "id": id})),
    ))
}

#[derive(Deserialize)]
struct Filter {
    origin: Option<Origin>,
    limit: Option<i64>,
    after: Option<Uuid>,
    before: Option<Uuid>,
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(filter): Params<Filter>,
) -> Result<Json<Listing<Suppression>>> {
    let page = Page::try_from(PageQuery {
        limit: filter.limit,
        after: filter.after,
        before: filter.before,
    })?;
    let mut query = QueryBuilder::new(SELECT);
    if let Some(origin) = filter.origin {
        query
            .push(" and suppressions.reason = any(")
            .push_bind(origin.reasons())
            .push(")");
    }
    page.push(&mut query, "suppressions");
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<Row> = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(page.finish(rows).map(Suppression::from)))
}

async fn retrieve(
    State(app): State<App>,
    principal: Principal,
    Path(selector): Path<String>,
) -> Result<Json<Suppression>> {
    let selector = Selector::parse(&selector)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let found = find(&mut tx, &selector)
        .await?
        .ok_or_else(|| ApiError::not_found("Suppression"))?;
    tx.commit().await?;
    Ok(Json(found.into()))
}

async fn remove(
    State(app): State<App>,
    principal: Principal,
    Path(selector): Path<String>,
) -> Result<Json<Value>> {
    let selector = Selector::parse(&selector)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let id = take(&mut tx, &principal, &selector).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok(Json(
        json!({"object": "suppression", "id": id, "deleted": true}),
    ))
}

fn check_batch(field: &str, values: &[String]) -> Result<()> {
    if values.is_empty() || values.len() > MAX_BATCH {
        return Err(ApiError::validation(format!(
            "The `{field}` field must contain between 1 and {MAX_BATCH} entries."
        )));
    }
    Ok(())
}

#[derive(Deserialize)]
struct BatchAdd {
    emails: Vec<String>,
}

async fn batch_add(
    State(app): State<App>,
    principal: Principal,
    Body(input): Body<BatchAdd>,
) -> Result<(StatusCode, Json<Value>)> {
    check_batch("emails", &input.emails)?;
    let emails = input
        .emails
        .iter()
        .map(|email| address(email))
        .collect::<Result<Vec<_>>>()?;
    let mut ids: BTreeMap<&str, Uuid> = emails
        .iter()
        .map(|email| (email.as_str(), Uuid::nil()))
        .collect();
    let mut tx = app.tenant(principal.tenant).await?;
    for (email, id) in &mut ids {
        *id = add(&mut tx, &principal, email).await?;
    }
    tx.commit().await?;
    app.events_ready.notify_waiters();
    let data: Vec<Value> = emails
        .iter()
        .map(|email| json!({"object": "suppression", "id": ids[email.as_str()]}))
        .collect();
    Ok((StatusCode::CREATED, Json(json!({ "data": data }))))
}

#[derive(Deserialize)]
struct BatchRemove {
    emails: Option<Vec<String>>,
    ids: Option<Vec<String>>,
}

async fn batch_remove(
    State(app): State<App>,
    principal: Principal,
    Body(input): Body<BatchRemove>,
) -> Result<Json<Value>> {
    let values = match (input.emails, input.ids) {
        (Some(emails), None) => emails,
        (None, Some(ids)) => ids,
        _ => {
            return Err(ApiError::validation(
                "Provide either `emails` or `ids`, but not both.",
            ));
        }
    };
    check_batch("emails` or `ids", &values)?;
    let mut selectors = values
        .iter()
        .map(|value| Selector::parse(value))
        .enumerate()
        .map(|(index, selector)| selector.map(|selector| (index, selector)))
        .collect::<Result<Vec<_>>>()?;
    selectors.sort_by_key(|(index, _)| values[*index].to_ascii_lowercase());
    let mut tx = app.tenant(principal.tenant).await?;
    let mut removed = BTreeMap::new();
    let mut errors = BTreeMap::new();
    for (index, selector) in selectors {
        match take(&mut tx, &principal, &selector).await {
            Ok(id) => {
                removed.insert(index, id);
            }
            Err(error) if error.is_internal() => return Err(error),
            Err(error) => {
                errors.insert(index, error.message);
            }
        }
    }
    tx.commit().await?;
    app.events_ready.notify_waiters();
    let data: Vec<Value> = removed
        .into_values()
        .map(|id| json!({"object": "suppression", "id": id, "deleted": true}))
        .collect();
    let mut body = json!({ "data": data });
    if !errors.is_empty() {
        body["errors"] = errors
            .into_iter()
            .map(|(index, message)| json!({"index": index, "message": message}))
            .collect();
    }
    Ok(Json(body))
}
