use super::{Deleted, lists};
use crate::{
    contacts::{self, Fields, Saved},
    export, input,
    preferences::MAX_TOPICS,
    properties::{Definitions, is_key, is_scalar},
    search::{BLOCKED_REASON, Search, Status},
    segments,
    token::Identity,
    topics,
};
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    response::Response,
    routing::{get, patch, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Principal, Result, consent,
    db::Tx,
    v1::{Body, Id, Numbered, NumberedQuery, Params, bad_request},
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::QueryBuilder;
use std::collections::BTreeMap;
use uuid::Uuid;

const MAX_NAME: usize = 120;
const MAX_SEARCH: usize = 120;
const MAX_IDS: usize = 100;
const MAX_ACTIVITY: i64 = 50;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/contacts", get(list).post(create))
        .route("/v1/contacts/summary", get(summary))
        .route("/v1/contacts/export", get(download))
        .route("/v1/contacts/bulk", post(bulk))
        .route(
            "/v1/contacts/{id}",
            get(retrieve).patch(update).delete(remove),
        )
        .route("/v1/contacts/{id}/activity", get(activity))
        .route("/v1/contacts/{id}/preferences", patch(prefer))
        .route("/v1/contacts/{id}/preference-link", post(link))
}

#[derive(Serialize, sqlx::FromRow)]
struct Contact {
    id: Uuid,
    org_id: Uuid,
    environment_id: Uuid,
    email: String,
    first_name: String,
    last_name: String,
    properties: Value,
    unsubscribed: bool,
    deleted_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    unsubscribed_at: Option<DateTime<Utc>>,
}

#[derive(Serialize, sqlx::FromRow)]
struct Listed {
    #[serde(flatten)]
    #[sqlx(flatten)]
    contact: Contact,
    blocked_reason: Option<String>,
}

#[derive(Deserialize)]
struct Filters {
    #[serde(default)]
    q: String,
    segment_id: Option<Uuid>,
    list_id: Option<Uuid>,
    topic_id: Option<Uuid>,
    broadcast_id: Option<Uuid>,
    status: Option<Status>,
}

impl Filters {
    async fn resolve(self, tx: &mut Tx) -> Result<Search> {
        let text = self.q.trim().to_owned();
        if self.q.chars().count() > MAX_SEARCH {
            return Err(bad_request(ApiError::validation(format!(
                "The `q` can have at most {MAX_SEARCH} characters."
            ))));
        }
        if let Some(id) = self.segment_id
            && segments::find(tx, id).await?.is_static()
        {
            return Err(ApiError::not_found("Segment"));
        }
        if let Some(id) = self.list_id {
            lists::require(tx, id).await?;
        }
        let mut search = Search::default()
            .with_topic(self.topic_id)
            .with_broadcast(self.broadcast_id);
        search.segments = self.segment_id.into_iter().chain(self.list_id).collect();
        search.text = Some(text).filter(|text| !text.is_empty());
        search.status = self.status;
        Ok(search)
    }
}

#[derive(Serialize)]
struct Found {
    data: Vec<Listed>,
    total: i64,
    page: i64,
    limit: i64,
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(page): Params<NumberedQuery>,
    Params(filters): Params<Filters>,
) -> Result<Json<Found>> {
    let page = Numbered::try_from(page)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let search = filters.resolve(&mut tx).await?;
    let mut query = QueryBuilder::new("select count(*) from contacts where ");
    search.push(&mut tx, &mut query).await?;
    let total = query.build_query_scalar().fetch_one(&mut *tx).await?;
    let mut query = QueryBuilder::new("select contacts.*, ");
    query.push(BLOCKED_REASON);
    query.push(" as blocked_reason from contacts where ");
    search.push(&mut tx, &mut query).await?;
    query.push(" order by contacts.created_at desc, contacts.id desc limit ");
    query.push_bind(page.limit);
    query.push(" offset ");
    query.push_bind(page.offset());
    Ok(Json(Found {
        data: query.build_query_as().fetch_all(&mut *tx).await?,
        total,
        page: page.page,
        limit: page.limit,
    }))
}

#[derive(Serialize, sqlx::FromRow)]
struct Summary {
    total: i64,
    subscribed: i64,
    unsubscribed: i64,
    blocked: i64,
    added_30d: i64,
    unsubscribed_30d: i64,
}

async fn summary(State(app): State<App>, principal: Principal) -> Result<Json<Summary>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let summary = sqlx::query_as(
        "select count(*) as total,
            count(*) filter (where not unsubscribed and not blocked) as subscribed,
            count(*) filter (where unsubscribed) as unsubscribed,
            count(*) filter (where not unsubscribed and blocked) as blocked,
            count(*) filter (where created_at > now() - interval '30 days') as added_30d,
            count(*) filter (where unsubscribed_at > now() - interval '30 days' and unsubscribed_at > created_at) as unsubscribed_30d
         from (select c.unsubscribed, c.created_at, c.unsubscribed_at,
                exists (select 1 from suppressions s where s.org_id = c.org_id and s.address = c.email) as blocked
               from contacts c where c.deleted_at is null) as people",
    )
    .fetch_one(&mut *tx)
    .await?;
    Ok(Json(summary))
}

async fn download(
    State(app): State<App>,
    principal: Principal,
    Params(filters): Params<Filters>,
) -> Result<Response> {
    let mut tx = app.tenant(principal.tenant).await?;
    let search = filters.resolve(&mut tx).await?;
    export::legacy(&app, principal.tenant, tx, search).await
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Bulk {
    AddToList { ids: Vec<Uuid>, list_id: Uuid },
    RemoveFromList { ids: Vec<Uuid>, list_id: Uuid },
    Unsubscribe { ids: Vec<Uuid> },
    Delete { ids: Vec<Uuid> },
}

impl Bulk {
    fn ids(&self) -> &[Uuid] {
        match self {
            Self::AddToList { ids, .. }
            | Self::RemoveFromList { ids, .. }
            | Self::Unsubscribe { ids }
            | Self::Delete { ids } => ids,
        }
    }
}

async fn change_list(tx: &mut Tx, list: Uuid) -> Result<()> {
    lists::require(tx, list).await?;
    sqlx::query("update contact_lists set updated_at = now() where id = $1")
        .bind(list)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

async fn bulk(
    State(app): State<App>,
    principal: Principal,
    Body(body): Body<Bulk>,
) -> Result<(StatusCode, Json<Value>)> {
    let ids = body.ids();
    if ids.is_empty() || ids.len() > MAX_IDS {
        return Err(bad_request(ApiError::validation(format!(
            "The `ids` must hold between 1 and {MAX_IDS} contacts."
        ))));
    }
    let mut tx = app.tenant(principal.tenant).await?;
    consent::given_by(&mut tx, &principal).await?;
    let changed = match &body {
        Bulk::AddToList { ids, list_id } => {
            change_list(&mut tx, *list_id).await?;
            segments::join(&mut tx, ids, &[*list_id]).await?
        }
        Bulk::RemoveFromList { ids, list_id } => {
            change_list(&mut tx, *list_id).await?;
            segments::leave(&mut tx, *list_id, ids).await?
        }
        Bulk::Unsubscribe { ids } => contacts::unsubscribe(&mut tx, ids).await?,
        Bulk::Delete { ids } => contacts::delete(&mut tx, &principal, ids, true).await?,
    };
    if !matches!(body, Bulk::Delete { .. }) {
        contacts::emit(&mut tx, principal.tenant, "contact.updated", &changed).await?;
    }
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({"changed": changed.len()}))))
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    #[serde(default, deserialize_with = "input::given")]
    first_name: Option<String>,
    #[serde(default, deserialize_with = "input::given")]
    last_name: Option<String>,
    #[serde(default)]
    properties: Map<String, Value>,
    #[serde(default, deserialize_with = "input::given")]
    unsubscribed: Option<bool>,
}

impl Change {
    fn check(self) -> Result<Fields> {
        let name = |field: &str, value: Option<String>| {
            value
                .map(|value| input::text(field, &value, MAX_NAME).map_err(bad_request))
                .transpose()
        };
        for (key, value) in &self.properties {
            if !is_key(key) || !is_scalar(value) {
                return Err(bad_request(ApiError::validation(format!(
                    "Invalid `properties.{key:.80}`: use a property you defined, with a text of at most 4000 characters, a number, true, false or null."
                ))));
            }
        }
        Ok(Fields {
            first_name: name("first_name", self.first_name)?,
            last_name: name("last_name", self.last_name)?,
            properties: self.properties,
            unsubscribed: self.unsubscribed,
            in_bulk: false,
        })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    email: String,
    #[serde(default)]
    first_name: String,
    #[serde(default)]
    last_name: String,
    #[serde(default)]
    properties: Map<String, Value>,
    #[serde(default, deserialize_with = "input::given")]
    unsubscribed: Option<bool>,
}

async fn row(tx: &mut Tx, id: Uuid) -> Result<Contact> {
    Ok(sqlx::query_as("select * from contacts where id = $1")
        .bind(id)
        .fetch_one(&mut **tx)
        .await?)
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(body): Body<Create>,
) -> Result<(StatusCode, Json<Contact>)> {
    let email = input::strict_email(&body.email).map_err(bad_request)?;
    let fields = Change {
        first_name: Some(body.first_name),
        last_name: Some(body.last_name),
        properties: body.properties,
        unsubscribed: body.unsubscribed,
    }
    .check()?;
    let mut tx = app.tenant(principal.tenant).await?;
    consent::given_by(&mut tx, &principal).await?;
    Definitions::load(&mut tx)
        .await?
        .check(&fields.properties)?;
    let Saved { contact, created } =
        contacts::upsert(&app, &mut tx, principal.tenant, &email, fields).await?;
    let kind = if created {
        "contact.created"
    } else {
        "contact.updated"
    };
    contact.emit(&mut tx, principal.tenant, kind).await?;
    let contact = row(&mut tx, contact.id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(contact)))
}

async fn update(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(body): Body<Change>,
) -> Result<Json<Contact>> {
    let fields = body.check()?;
    let mut tx = app.tenant(principal.tenant).await?;
    consent::given_by(&mut tx, &principal).await?;
    contacts::find(&mut tx, &input::Reference::Id(id)).await?;
    Definitions::load(&mut tx)
        .await?
        .check(&fields.properties)?;
    contacts::change(&app, &mut tx, principal.tenant, id, None, fields).await?;
    let contact = row(&mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(contact))
}

async fn remove(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Deleted>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let known: bool = sqlx::query_scalar("select exists (select 1 from contacts where id = $1)")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    if !known {
        return Err(ApiError::not_found("Contact"));
    }
    contacts::delete(&mut tx, &principal, &[id], true).await?;
    tx.commit().await?;
    Ok(Json(Deleted::new(id)))
}

#[derive(Serialize, sqlx::FromRow)]
struct Choice {
    id: Uuid,
    name: String,
    enabled: bool,
}

#[derive(Serialize, sqlx::FromRow)]
struct Membership {
    id: Uuid,
    name: String,
}

#[derive(Serialize)]
struct Detail {
    #[serde(flatten)]
    contact: Listed,
    unsubscribed_from: Option<String>,
    topics: Vec<Choice>,
    lists: Vec<Membership>,
}

async fn retrieve(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Detail>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let mut query = QueryBuilder::new("select contacts.*, ");
    query.push(BLOCKED_REASON);
    query.push(
        " as blocked_reason from contacts where contacts.deleted_at is null and contacts.id = ",
    );
    query.push_bind(id);
    let contact: Listed = query
        .build_query_as()
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Contact"))?;
    let unsubscribed_from = if contact.contact.unsubscribed {
        sqlx::query_scalar(
            "select b.name from broadcast_recipients r join broadcasts b on b.id = r.broadcast_id
             where r.contact_id = $1 and r.unsubscribed_at is not null order by r.unsubscribed_at desc limit 1",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
    } else {
        None
    };
    let topics = sqlx::query_as(
        "select t.id, t.name, coalesce(p.enabled, t.default_opt_in) as enabled
         from audience_topics t left join contact_topic_preferences p on p.topic_id = t.id and p.contact_id = $1
         order by t.name, t.id",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let lists = sqlx::query_as(
        "select l.id, l.name from contact_lists l join contact_list_members m on m.list_id = l.id
         where m.contact_id = $1 order by l.name",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(Detail {
        contact,
        unsubscribed_from,
        topics,
        lists,
    }))
}

#[derive(Serialize, sqlx::FromRow)]
struct Email {
    id: Uuid,
    subject: String,
    created_at: DateTime<Utc>,
    broadcast_id: Option<Uuid>,
    campaign: Option<String>,
    automated: bool,
    status: String,
    sent_at: Option<DateTime<Utc>>,
    delivered_at: Option<DateTime<Utc>>,
    opened_at: Option<DateTime<Utc>>,
    clicked_at: Option<DateTime<Utc>>,
    bounced_at: Option<DateTime<Utc>>,
    complained_at: Option<DateTime<Utc>>,
}

async fn activity(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Vec<Email>>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let contact = contacts::find(&mut tx, &input::Reference::Id(id)).await?;
    let emails = sqlx::query_as(
        "select m.id, coalesce(m.subject, m.request ->> 'subject', '') as subject, m.created_at, m.broadcast_id,
            b.name as campaign, m.automation_run_id is not null as automated, coalesce(r.status, m.status) as status,
            r.sent_at, r.delivered_at, r.opened_at, r.clicked_at, r.bounced_at, r.complained_at
         from messages m
         left join message_recipients r on r.message_id = m.id and r.org_id = m.org_id
            and r.environment_id = m.environment_id and r.address = $2
         left join broadcasts b on b.id = m.broadcast_id
         where m.contact_id = $1 order by m.created_at desc, m.id desc limit $3",
    )
    .bind(id)
    .bind(contact.email)
    .bind(MAX_ACTIVITY)
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(emails))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Preferences {
    #[serde(default, deserialize_with = "input::given")]
    unsubscribed: Option<bool>,
    #[serde(default)]
    topics: BTreeMap<Uuid, bool>,
}

async fn prefer(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(body): Body<Preferences>,
) -> Result<Json<Value>> {
    if body.topics.len() > MAX_TOPICS {
        return Err(bad_request(ApiError::validation(format!(
            "Change at most {MAX_TOPICS} topics at a time."
        ))));
    }
    let mut tx = app.tenant(principal.tenant).await?;
    consent::given_by(&mut tx, &principal).await?;
    let contact = contacts::find(&mut tx, &input::Reference::Id(id)).await?;
    let choices: Vec<topics::Choice> = body
        .topics
        .iter()
        .map(|(id, enabled)| topics::Choice {
            id: *id,
            subscription: (*enabled).into(),
        })
        .collect();
    let topics = topics::require_all(&mut tx, &choices)
        .await
        .map_err(|error| match error.status {
            StatusCode::NOT_FOUND => ApiError::validation(error.message),
            _ => error,
        })?;
    if body
        .unsubscribed
        .is_some_and(|unsubscribed| unsubscribed != contact.unsubscribed)
    {
        let fields = Fields {
            unsubscribed: body.unsubscribed,
            ..Fields::default()
        };
        contacts::change(&app, &mut tx, principal.tenant, id, None, fields).await?;
    }
    topics::choose(&mut tx, principal.tenant, id, &contact.email, &topics).await?;
    tx.commit().await?;
    Ok(Json(json!({"success": true})))
}

async fn link(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<(StatusCode, Json<Value>)> {
    let mut tx = app.tenant(principal.tenant).await?;
    contacts::find(&mut tx, &input::Reference::Id(id)).await?;
    let token =
        Identity::new(principal.tenant, id, None, Utc::now()).sign(&app.config.jwt_secret)?;
    let origin = app.config.web_origin.trim_end_matches('/');
    Ok((
        StatusCode::CREATED,
        Json(json!({"url": format!("{origin}/preferences/{token}")})),
    ))
}
