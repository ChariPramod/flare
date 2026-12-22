use crate::{
    audit,
    input::{self, Reference},
    properties::Definitions,
    search::{self, Found, Include, Search},
    segments,
    topics::{self, Choice, Subscription},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Body, Listing, Params, Principal, Result, Tenant, consent, db::Tx,
    error::violates, opt_outs, page::PageQuery,
};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::QueryBuilder;
use uuid::Uuid;

const MAX_NAME: usize = 200;

pub fn router() -> Router<App> {
    Router::new()
        .route("/contacts", get(list).post(create))
        .route(
            "/contacts/{contact}",
            get(retrieve).patch(update).delete(remove),
        )
        .route("/contacts/{contact}/segments", get(list_segments))
        .route(
            "/contacts/{contact}/segments/{segment}",
            post(join_segment).delete(leave_segment),
        )
        .route(
            "/contacts/{contact}/topics",
            get(list_topics).patch(update_topics),
        )
        .route(
            "/audiences/{audience}/contacts",
            get(list_in_audience).post(create_in_audience),
        )
        .route(
            "/audiences/{audience}/contacts/{contact}",
            get(retrieve_in_audience)
                .patch(update_in_audience)
                .delete(remove_in_audience),
        )
}

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct Contact {
    pub id: Uuid,
    pub email: String,
    pub first_name: String,
    pub last_name: String,
    pub properties: Value,
    pub unsubscribed: bool,
    pub created_at: DateTime<Utc>,
}

fn present(text: &str) -> Option<&str> {
    Some(text).filter(|text| !text.is_empty())
}

impl Contact {
    pub fn summary(&self) -> Value {
        json!({
            "id": self.id,
            "email": self.email,
            "first_name": present(&self.first_name),
            "last_name": present(&self.last_name),
            "created_at": self.created_at,
            "unsubscribed": self.unsubscribed,
        })
    }

    pub async fn emit(&self, tx: &mut Tx, tenant: Tenant, kind: &str) -> Result<()> {
        emit(tx, tenant, kind, &[self.id]).await?;
        Ok(())
    }
}

pub async fn emit(tx: &mut Tx, tenant: Tenant, kind: &str, contacts: &[Uuid]) -> sqlx::Result<()> {
    sqlx::query(
        "insert into event_outbox(org_id, environment_id, type, data)
         select $1, $2, $3, jsonb_build_object(
            'id', c.id, 'audience_id', s.ids -> 0, 'segment_ids', s.ids,
            'created_at', c.created_at, 'updated_at', c.updated_at, 'email', c.email,
            'first_name', nullif(c.first_name, ''), 'last_name', nullif(c.last_name, ''),
            'unsubscribed', c.unsubscribed)
         from contacts c cross join lateral (
            select coalesce(jsonb_agg(m.list_id order by m.created_at, m.list_id), '[]') as ids
            from contact_list_members m join contact_lists l on l.id = m.list_id where m.contact_id = c.id) s
         where c.id = any($4)",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(kind)
    .bind(contacts)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn find(tx: &mut Tx, contact: &Reference) -> Result<Contact> {
    let found = match contact {
        Reference::Id(id) => {
            sqlx::query_as(
                "select id, email, first_name, last_name, properties, unsubscribed, created_at
                 from contacts where id = $1 and deleted_at is null",
            )
            .bind(id)
            .fetch_optional(&mut **tx)
            .await?
        }
        Reference::Email(email) => {
            sqlx::query_as(
                "select id, email, first_name, last_name, properties, unsubscribed, created_at
                 from contacts where email = $1 and deleted_at is null",
            )
            .bind(email)
            .fetch_optional(&mut **tx)
            .await?
        }
    };
    found.ok_or_else(|| ApiError::not_found("Contact"))
}

#[derive(Deserialize)]
struct SegmentRef {
    id: Uuid,
}

#[derive(Deserialize)]
pub struct Create {
    email: String,
    #[serde(default)]
    first_name: Option<String>,
    #[serde(default)]
    last_name: Option<String>,
    #[serde(default)]
    unsubscribed: Option<bool>,
    #[serde(default)]
    properties: Option<Map<String, Value>>,
    #[serde(default)]
    segments: Option<Vec<SegmentRef>>,
    #[serde(default)]
    topics: Option<Vec<Choice>>,
    #[serde(default)]
    audience_id: Option<Uuid>,
}

fn name(field: &str, value: Option<String>) -> Result<Option<String>> {
    value
        .map(|value| input::text(field, &value, MAX_NAME))
        .transpose()
}

#[derive(Default)]
pub struct Fields {
    pub first_name: Option<String>,
    pub last_name: Option<String>,
    pub properties: Map<String, Value>,
    pub unsubscribed: Option<bool>,
    pub in_bulk: bool,
}

pub struct Saved {
    pub contact: Contact,
    pub created: bool,
}

async fn decide(
    app: &App,
    tx: &mut Tx,
    tenant: Tenant,
    email: &str,
    fields: &Fields,
) -> Result<Option<bool>> {
    if fields.unsubscribed == Some(false) && !fields.in_bulk {
        opt_outs::forget(app, tx, tenant, email).await?;
        return Ok(Some(false));
    }
    let opted_out = opt_outs::is_remembered(app, tx, tenant, email).await?;
    Ok(if opted_out {
        Some(true)
    } else {
        fields.unsubscribed
    })
}

pub async fn upsert(
    app: &App,
    tx: &mut Tx,
    tenant: Tenant,
    email: &str,
    fields: Fields,
) -> Result<Saved> {
    let revived: Option<bool> = sqlx::query_scalar(
        "select deleted_at is not null from contacts where email = $1 for update",
    )
    .bind(email)
    .fetch_optional(&mut **tx)
    .await?;
    let unsubscribed = decide(app, tx, tenant, email, &fields).await?;
    let contact: Contact = sqlx::query_as(
        "insert into contacts as c (org_id, environment_id, email, first_name, last_name, properties, unsubscribed)
         values ($1, $2, $3, coalesce($4, ''), coalesce($5, ''), jsonb_strip_nulls($6), coalesce($7, false))
         on conflict (org_id, environment_id, email) do update set
            first_name = coalesce($4, case when c.deleted_at is null then c.first_name else '' end),
            last_name = coalesce($5, case when c.deleted_at is null then c.last_name else '' end),
            properties = jsonb_strip_nulls(case when c.deleted_at is null then c.properties else '{}' end || $6),
            unsubscribed = coalesce($7, c.unsubscribed),
            created_at = case when c.deleted_at is null then c.created_at else now() end,
            deleted_at = null, updated_at = now()
         returning id, email, first_name, last_name, properties, unsubscribed, created_at",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(email)
    .bind(fields.first_name)
    .bind(fields.last_name)
    .bind(Value::Object(fields.properties))
    .bind(unsubscribed)
    .fetch_one(&mut **tx)
    .await?;
    Ok(Saved {
        contact,
        created: revived.unwrap_or(true),
    })
}

pub async fn change(
    app: &App,
    tx: &mut Tx,
    tenant: Tenant,
    id: Uuid,
    email: Option<String>,
    fields: Fields,
) -> Result<Contact> {
    let unsubscribed = match &email {
        Some(email) => decide(app, tx, tenant, email, &fields).await?,
        None => fields.unsubscribed,
    };
    let contact: Contact = sqlx::query_as(
        "update contacts set email = coalesce($2, email), first_name = coalesce($3, first_name),
            last_name = coalesce($4, last_name), unsubscribed = coalesce($5, unsubscribed),
            properties = jsonb_strip_nulls(properties || $6), updated_at = now()
         where id = $1 and deleted_at is null
         returning id, email, first_name, last_name, properties, unsubscribed, created_at",
    )
    .bind(id)
    .bind(email)
    .bind(fields.first_name)
    .bind(fields.last_name)
    .bind(unsubscribed)
    .bind(Value::Object(fields.properties))
    .fetch_optional(&mut **tx)
    .await
    .map_err(|error| {
        if violates(&error, "contacts_org_id_environment_id_email_key") {
            ApiError::conflict(
                "validation_error",
                "Another contact already uses this email.",
            )
        } else {
            error.into()
        }
    })?
    .ok_or_else(|| ApiError::not_found("Contact"))?;
    if unsubscribed == Some(false) {
        opt_outs::forget(app, tx, tenant, &contact.email).await?;
    }
    contact.emit(tx, tenant, "contact.updated").await?;
    Ok(contact)
}

pub async fn unsubscribe(tx: &mut Tx, contacts: &[Uuid]) -> sqlx::Result<Vec<Uuid>> {
    sqlx::query_scalar(
        "update contacts set unsubscribed = true, updated_at = now()
         where id = any($1) and deleted_at is null and not unsubscribed returning id",
    )
    .bind(contacts)
    .fetch_all(&mut **tx)
    .await
}

pub async fn delete(
    tx: &mut Tx,
    principal: &Principal,
    contacts: &[Uuid],
    unsubscribe: bool,
) -> Result<Vec<Uuid>> {
    let deleted: Vec<Uuid> = sqlx::query_scalar(
        "update contacts set deleted_at = now(), unsubscribed = unsubscribed or $2, updated_at = now()
         where id = any($1) and deleted_at is null returning id",
    )
    .bind(contacts)
    .bind(unsubscribe)
    .fetch_all(&mut **tx)
    .await?;
    emit(tx, principal.tenant, "contact.deleted", &deleted).await?;
    sqlx::query("delete from contact_list_members where contact_id = any($1)")
        .bind(&deleted)
        .execute(&mut **tx)
        .await?;
    audit::record_all(tx, principal, "contact.deleted", &deleted, json!({})).await?;
    Ok(deleted)
}

pub struct Ready {
    pub email: String,
    pub fields: Fields,
    segments: Vec<Uuid>,
    topics: Vec<Choice>,
}

impl Create {
    pub fn check(self) -> Result<Ready> {
        let mut segments: Vec<Uuid> = self
            .segments
            .unwrap_or_default()
            .iter()
            .map(|segment| segment.id)
            .chain(self.audience_id)
            .collect();
        segments.sort_unstable();
        segments.dedup();
        Ok(Ready {
            email: input::email(&self.email)?,
            fields: Fields {
                first_name: name("first_name", self.first_name)?,
                last_name: name("last_name", self.last_name)?,
                properties: self.properties.unwrap_or_default(),
                unsubscribed: self.unsubscribed,
                in_bulk: false,
            },
            segments,
            topics: self.topics.unwrap_or_default(),
        })
    }
}

pub async fn save(
    app: &App,
    tx: &mut Tx,
    tenant: Tenant,
    definitions: &Definitions,
    ready: Ready,
) -> Result<Saved> {
    definitions.check(&ready.fields.properties)?;
    segments::require_static(tx, &ready.segments).await?;
    let topics = topics::require_all(tx, &ready.topics).await?;
    let saved = upsert(app, tx, tenant, &ready.email, ready.fields).await?;
    let id = saved.contact.id;
    if !ready.segments.is_empty() {
        segments::join(tx, &[id], &ready.segments).await?;
    }
    topics::choose(tx, tenant, id, &ready.email, &topics).await?;
    Ok(saved)
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(body): Body<Create>,
) -> Result<(StatusCode, Json<Value>)> {
    let ready = body.check()?;
    let mut tx = app.tenant(principal.tenant).await?;
    consent::given_by(&mut tx, &principal).await?;
    let definitions = Definitions::load(&mut tx).await?;
    let Saved { contact, created } =
        save(&app, &mut tx, principal.tenant, &definitions, ready).await?;
    let kind = if created {
        "contact.created"
    } else {
        "contact.updated"
    };
    contact.emit(&mut tx, principal.tenant, kind).await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"object": "contact", "id": contact.id})),
    ))
}

async fn create_in_audience(
    State(app): State<App>,
    principal: Principal,
    Path(audience): Path<Uuid>,
    Body(mut body): Body<Create>,
) -> Result<(StatusCode, Json<Value>)> {
    body.audience_id = Some(audience);
    create(State(app), principal, Body(body)).await
}

#[derive(Deserialize)]
struct Wanted {
    include: Option<String>,
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(page): Params<PageQuery>,
    Params(wanted): Params<Wanted>,
    Params(params): Params<Vec<(String, String)>>,
) -> Result<Json<Found>> {
    let names = input::included(wanted.include.as_deref(), &["total", "properties"])?;
    let include = Include {
        total: names.contains(&"total"),
        properties: names.contains(&"properties"),
    };
    let (filters, _) = Search::parse(params)?;
    search::run(&app, &principal, page, 20, filters, include)
        .await
        .map(Json)
}

async fn list_in_audience(
    State(app): State<App>,
    principal: Principal,
    Path(audience): Path<Uuid>,
    Params(page): Params<PageQuery>,
    Params(params): Params<Vec<(String, String)>>,
) -> Result<Json<Listing<Value>>> {
    let (mut filters, _) = Search::parse(params)?;
    filters.segments.push(audience);
    let found = search::run(&app, &principal, page, 100, filters, Include::default()).await?;
    Ok(Json(found.listing))
}

async fn retrieve(
    State(app): State<App>,
    principal: Principal,
    Path(contact): Path<String>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let id = find(&mut tx, &Reference::parse(&contact)?).await?.id;
    let detailed = search::describe(&mut tx, id).await?;
    let mut value = detailed.summary();
    value["object"] = "contact".into();
    value["properties"] = Definitions::load(&mut tx)
        .await?
        .describe(&detailed.contact.properties);
    Ok(Json(value))
}

async fn retrieve_in_audience(
    State(app): State<App>,
    principal: Principal,
    Path((_, contact)): Path<(Uuid, String)>,
) -> Result<Json<Value>> {
    retrieve(State(app), principal, Path(contact)).await
}

#[derive(Deserialize)]
struct Update {
    email: Option<String>,
    #[serde(default, deserialize_with = "input::nullable")]
    first_name: Option<Option<String>>,
    #[serde(default, deserialize_with = "input::nullable")]
    last_name: Option<Option<String>>,
    unsubscribed: Option<bool>,
    properties: Option<Map<String, Value>>,
}

async fn update(
    State(app): State<App>,
    principal: Principal,
    Path(contact): Path<String>,
    Body(body): Body<Update>,
) -> Result<Json<Value>> {
    let contact = Reference::parse(&contact)?;
    let email = body.email.as_deref().map(input::email).transpose()?;
    let fields = Fields {
        first_name: name("first_name", body.first_name.map(Option::unwrap_or_default))?,
        last_name: name("last_name", body.last_name.map(Option::unwrap_or_default))?,
        properties: body.properties.unwrap_or_default(),
        unsubscribed: body.unsubscribed,
        in_bulk: false,
    };
    let mut tx = app.tenant(principal.tenant).await?;
    consent::given_by(&mut tx, &principal).await?;
    Definitions::load(&mut tx)
        .await?
        .check(&fields.properties)?;
    let id = find(&mut tx, &contact).await?.id;
    change(&app, &mut tx, principal.tenant, id, email, fields).await?;
    tx.commit().await?;
    Ok(Json(json!({"object": "contact", "id": id})))
}

async fn update_in_audience(
    State(app): State<App>,
    principal: Principal,
    Path((_, contact)): Path<(Uuid, String)>,
    body: Body<Update>,
) -> Result<Json<Value>> {
    update(State(app), principal, Path(contact), body).await
}

async fn remove(
    State(app): State<App>,
    principal: Principal,
    Path(contact): Path<String>,
) -> Result<Json<Value>> {
    let reference = Reference::parse(&contact)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let contact = find(&mut tx, &reference).await?;
    if delete(&mut tx, &principal, &[contact.id], false)
        .await?
        .is_empty()
    {
        return Err(ApiError::not_found("Contact"));
    }
    tx.commit().await?;
    Ok(Json(
        json!({"object": "contact", "contact": contact.id, "deleted": true}),
    ))
}

async fn remove_in_audience(
    State(app): State<App>,
    principal: Principal,
    Path((_, contact)): Path<(Uuid, String)>,
) -> Result<Json<Value>> {
    remove(State(app), principal, Path(contact)).await
}

async fn list_segments(
    State(app): State<App>,
    principal: Principal,
    Path(contact): Path<String>,
    Params(page): Params<PageQuery>,
) -> Result<Json<Listing<Value>>> {
    let page = input::page(page, 20)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let contact = find(&mut tx, &Reference::parse(&contact)?).await?;
    let mut query = QueryBuilder::new(
        "select id, name, created_at, null::jsonb as filter from contact_lists
         where exists (select 1 from contact_list_members m where m.list_id = contact_lists.id and m.contact_id = ",
    );
    query.push_bind(contact.id);
    query.push(")");
    page.push(&mut query, "contact_lists");
    let rows: Vec<segments::Segment> = query.build_query_as().fetch_all(&mut *tx).await?;
    Ok(Json(page.finish(rows).map(|segment| segment.summary())))
}

async fn join_segment(
    State(app): State<App>,
    principal: Principal,
    Path((contact, segment)): Path<(String, Uuid)>,
) -> Result<(StatusCode, Json<Value>)> {
    let mut tx = app.tenant(principal.tenant).await?;
    let contact = find(&mut tx, &Reference::parse(&contact)?).await?;
    segments::require_static(&mut tx, &[segment]).await?;
    let joined = segments::join(&mut tx, &[contact.id], &[segment]).await?;
    emit(&mut tx, principal.tenant, "contact.updated", &joined).await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"id": segment, "audienceId": segment})),
    ))
}

async fn leave_segment(
    State(app): State<App>,
    principal: Principal,
    Path((contact, segment)): Path<(String, Uuid)>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let contact = find(&mut tx, &Reference::parse(&contact)?).await?;
    segments::require_static(&mut tx, &[segment]).await?;
    let left = segments::leave(&mut tx, segment, &[contact.id]).await?;
    emit(&mut tx, principal.tenant, "contact.updated", &left).await?;
    tx.commit().await?;
    Ok(Json(json!({
        "object": "contact_segment", "id": segment, "audienceId": segment, "deleted": !left.is_empty(),
    })))
}

#[derive(sqlx::FromRow)]
struct TopicChoice {
    id: Uuid,
    name: String,
    description: String,
    enabled: bool,
    created_at: DateTime<Utc>,
}

async fn list_topics(
    State(app): State<App>,
    principal: Principal,
    Path(contact): Path<String>,
    Params(page): Params<PageQuery>,
) -> Result<Json<Listing<Value>>> {
    let page = input::page(page, 20)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let contact = find(&mut tx, &Reference::parse(&contact)?).await?;
    let mut query = QueryBuilder::new(
        "select id, name, description, created_at,
            coalesce((select p.enabled from contact_topic_preferences p where p.topic_id = audience_topics.id and p.contact_id = ",
    );
    query.push_bind(contact.id);
    query.push("), default_opt_in) as enabled from audience_topics where true");
    page.push(&mut query, "audience_topics");
    let rows: Vec<TopicChoice> = query.build_query_as().fetch_all(&mut *tx).await?;
    Ok(Json(page.finish(rows).map(|topic| {
        json!({
            "id": topic.id,
            "name": topic.name,
            "description": present(&topic.description),
            "subscription": Subscription::from(topic.enabled),
            "created_at": topic.created_at,
        })
    })))
}

async fn update_topics(
    State(app): State<App>,
    principal: Principal,
    Path(contact): Path<String>,
    Body(choices): Body<Vec<Choice>>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let contact = find(&mut tx, &Reference::parse(&contact)?).await?;
    let choices = topics::require_all(&mut tx, &choices).await?;
    topics::choose(
        &mut tx,
        principal.tenant,
        contact.id,
        &contact.email,
        &choices,
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"object": "contact_topics", "id": contact.id})))
}
