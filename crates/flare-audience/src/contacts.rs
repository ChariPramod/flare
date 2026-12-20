use crate::{
    audit,
    input::{self, Reference},
    properties::Definitions,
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
    ApiError, App, Body, Listing, Params, Principal, Result, Tenant, db::Tx, error::violates,
    page::PageQuery,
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
    fn summary(&self) -> Value {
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

pub async fn join(tx: &mut Tx, tenant: Tenant, contact: Uuid, segments: &[Uuid]) -> Result<u64> {
    Ok(sqlx::query(
        "insert into contact_list_members(org_id, environment_id, list_id, contact_id)
         select $1, $2, list, $3 from unnest($4::uuid[]) as list on conflict do nothing",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(contact)
    .bind(segments)
    .execute(&mut **tx)
    .await?
    .rows_affected())
}

#[derive(Deserialize)]
struct SegmentRef {
    id: Uuid,
}

#[derive(Deserialize)]
struct Create {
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

#[derive(sqlx::FromRow)]
struct Saved {
    #[sqlx(flatten)]
    contact: Contact,
    inserted: bool,
}

async fn save(app: &App, principal: &Principal, body: Create) -> Result<Uuid> {
    let tenant = principal.tenant;
    let email = input::email(&body.email)?;
    let first_name = name("first_name", body.first_name)?;
    let last_name = name("last_name", body.last_name)?;
    let properties = body.properties.unwrap_or_default();
    let mut segments: Vec<Uuid> = body
        .segments
        .unwrap_or_default()
        .iter()
        .map(|segment| segment.id)
        .chain(body.audience_id)
        .collect();
    segments.sort_unstable();
    segments.dedup();
    let mut tx = app.tenant(tenant).await?;
    Definitions::load(&mut tx).await?.check(&properties)?;
    segments::require_static(&mut tx, &segments).await?;
    let topics = topics::require_all(&mut tx, &body.topics.unwrap_or_default()).await?;
    let revived: bool = sqlx::query_scalar(
        "select deleted_at is not null from contacts where email = $1 for update",
    )
    .bind(&email)
    .fetch_optional(&mut *tx)
    .await?
    .unwrap_or(false);
    let saved: Saved = sqlx::query_as(
        "insert into contacts as c (org_id, environment_id, email, first_name, last_name, properties, unsubscribed)
         values ($1, $2, $3, coalesce($4, ''), coalesce($5, ''), jsonb_strip_nulls($6), coalesce($7, false))
         on conflict (org_id, environment_id, email) do update set
            first_name = coalesce($4, case when c.deleted_at is null then c.first_name else '' end),
            last_name = coalesce($5, case when c.deleted_at is null then c.last_name else '' end),
            properties = jsonb_strip_nulls(case when c.deleted_at is null then c.properties else '{}' end || $6),
            unsubscribed = coalesce($7, c.unsubscribed),
            created_at = case when c.deleted_at is null then c.created_at else now() end,
            deleted_at = null, updated_at = now()
         returning id, email, first_name, last_name, properties, unsubscribed, created_at, xmax = 0 as inserted",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(&email)
    .bind(first_name)
    .bind(last_name)
    .bind(Value::Object(properties))
    .bind(body.unsubscribed)
    .fetch_one(&mut *tx)
    .await?;
    let contact = saved.contact;
    join(&mut tx, tenant, contact.id, &segments).await?;
    let kind = if saved.inserted || revived {
        "contact.created"
    } else {
        "contact.updated"
    };
    contact.emit(&mut tx, tenant, kind).await?;
    topics::choose(&mut tx, tenant, contact.id, &contact.email, &topics).await?;
    tx.commit().await?;
    Ok(contact.id)
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(body): Body<Create>,
) -> Result<(StatusCode, Json<Value>)> {
    let id = save(&app, &principal, body).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"object": "contact", "id": id})),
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

#[derive(Default)]
pub struct Search {
    segment_id: Option<Uuid>,
    text: Option<String>,
    email: Option<String>,
    unsubscribed: Option<bool>,
    properties: Vec<(String, String)>,
}

impl Search {
    pub fn in_segment(id: Uuid) -> Self {
        Self {
            segment_id: Some(id),
            ..Self::default()
        }
    }

    fn parse(params: Vec<(String, String)>) -> Result<Self> {
        let mut search = Self::default();
        for (key, value) in params {
            match key.as_str() {
                "search" if !value.trim().is_empty() => {
                    search.text = Some(input::text("search", &value, 200)?);
                }
                "email" => search.email = Some(value.trim().to_lowercase()),
                "unsubscribed" => {
                    search.unsubscribed = Some(value.parse().map_err(|_| {
                        ApiError::validation("The `unsubscribed` filter must be true or false.")
                    })?);
                }
                "segment_id" | "audience_id" => {
                    search.segment_id = Some(value.parse().map_err(|_| {
                        ApiError::validation(format!("The `{key}` must be a valid UUID."))
                    })?);
                }
                _ => {
                    if let Some(name) = key.strip_prefix("properties.") {
                        search.properties.push((name.to_owned(), value));
                    }
                }
            }
        }
        Ok(search)
    }
}

pub async fn search(
    app: &App,
    principal: &Principal,
    page: PageQuery,
    default_limit: i64,
    search: Search,
) -> Result<Listing<Value>> {
    let page = input::page(page, default_limit)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let mut query = QueryBuilder::new(
        "select id, email, first_name, last_name, properties, unsubscribed, created_at
         from contacts where deleted_at is null",
    );
    if let Some(id) = search.segment_id {
        query.push(" and ");
        segments::find(&mut tx, id).await?.push(&mut query)?;
    }
    if let Some(text) = &search.text {
        let pattern = input::pattern(text);
        query.push(" and (email ilike ");
        query.push_bind(pattern.clone());
        query.push(" or first_name || ' ' || last_name ilike ");
        query.push_bind(pattern);
        query.push(")");
    }
    if let Some(email) = search.email {
        query.push(" and email = ");
        query.push_bind(email);
    }
    if let Some(unsubscribed) = search.unsubscribed {
        query.push(" and unsubscribed = ");
        query.push_bind(unsubscribed);
    }
    for (name, value) in search.properties {
        query.push(" and properties ->> ");
        query.push_bind(name);
        query.push(" = ");
        query.push_bind(value);
    }
    page.push(&mut query, "contacts");
    let rows: Vec<Contact> = query.build_query_as().fetch_all(&mut *tx).await?;
    Ok(page.finish(rows).map(|contact| contact.summary()))
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(page): Params<PageQuery>,
    Params(params): Params<Vec<(String, String)>>,
) -> Result<Json<Listing<Value>>> {
    let filters = Search::parse(params)?;
    search(&app, &principal, page, 20, filters).await.map(Json)
}

async fn list_in_audience(
    State(app): State<App>,
    principal: Principal,
    Path(audience): Path<Uuid>,
    Params(page): Params<PageQuery>,
    Params(params): Params<Vec<(String, String)>>,
) -> Result<Json<Listing<Value>>> {
    let mut filters = Search::parse(params)?;
    filters.segment_id = Some(audience);
    search(&app, &principal, page, 100, filters).await.map(Json)
}

async fn retrieve(
    State(app): State<App>,
    principal: Principal,
    Path(contact): Path<String>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let contact = find(&mut tx, &Reference::parse(&contact)?).await?;
    let mut value = contact.summary();
    value["object"] = "contact".into();
    value["properties"] = Definitions::load(&mut tx)
        .await?
        .describe(&contact.properties);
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
    let first_name = name("first_name", body.first_name.map(Option::unwrap_or_default))?;
    let last_name = name("last_name", body.last_name.map(Option::unwrap_or_default))?;
    let properties = body.properties.unwrap_or_default();
    let mut tx = app.tenant(principal.tenant).await?;
    Definitions::load(&mut tx).await?.check(&properties)?;
    let id = find(&mut tx, &contact).await?.id;
    let contact: Contact = sqlx::query_as(
        "update contacts set email = coalesce($2, email), first_name = coalesce($3, first_name),
            last_name = coalesce($4, last_name), unsubscribed = coalesce($5, unsubscribed),
            properties = jsonb_strip_nulls(properties || $6), updated_at = now()
         where id = $1 and deleted_at is null
         returning id, email, first_name, last_name, properties, unsubscribed, created_at",
    )
    .bind(id)
    .bind(email)
    .bind(first_name)
    .bind(last_name)
    .bind(body.unsubscribed)
    .bind(Value::Object(properties))
    .fetch_optional(&mut *tx)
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
    contact
        .emit(&mut tx, principal.tenant, "contact.updated")
        .await?;
    tx.commit().await?;
    Ok(Json(json!({"object": "contact", "id": contact.id})))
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
    let removed = sqlx::query(
        "update contacts set deleted_at = now(), updated_at = now() where id = $1 and deleted_at is null",
    )
    .bind(contact.id)
    .execute(&mut *tx)
    .await?;
    if removed.rows_affected() == 0 {
        return Err(ApiError::not_found("Contact"));
    }
    contact
        .emit(&mut tx, principal.tenant, "contact.deleted")
        .await?;
    sqlx::query("delete from contact_list_members where contact_id = $1")
        .bind(contact.id)
        .execute(&mut *tx)
        .await?;
    audit::record(
        &mut tx,
        &principal,
        "contact.deleted",
        contact.id,
        json!({}),
    )
    .await?;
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
    if join(&mut tx, principal.tenant, contact.id, &[segment]).await? > 0 {
        contact
            .emit(&mut tx, principal.tenant, "contact.updated")
            .await?;
    }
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
    let removed =
        sqlx::query("delete from contact_list_members where list_id = $1 and contact_id = $2")
            .bind(segment)
            .bind(contact.id)
            .execute(&mut *tx)
            .await?
            .rows_affected()
            > 0;
    if removed {
        contact
            .emit(&mut tx, principal.tenant, "contact.updated")
            .await?;
    }
    tx.commit().await?;
    Ok(Json(json!({
        "object": "contact_segment", "id": segment, "audienceId": segment, "deleted": removed,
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
