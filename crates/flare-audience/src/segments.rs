use crate::{
    audit,
    filter::Filter,
    input,
    properties::Definitions,
    search::{self, BLOCKED_REASON, Include, Search},
    shared::{Resource, retire},
};
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Body, Id, Listing, Params, Principal, Result, db::Tx, error::violates,
    page::PageQuery,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::{Postgres, QueryBuilder, types::Json as Stored};
use std::collections::HashMap;
use uuid::Uuid;

const DEFAULT_LIMIT: i64 = 100;
pub const MAX_NAME: usize = 120;

pub fn router() -> Router<App> {
    Router::new()
        .route("/segments", get(list_segments).post(create_segment))
        .route(
            "/segments/{id}",
            get(retrieve_segment).patch(update).delete(remove_segment),
        )
        .route("/segments/preview", post(preview))
        .route("/segments/{id}/contacts", get(list_contacts))
        .route("/audiences", get(list_audiences).post(create_audience))
        .route(
            "/audiences/{id}",
            get(retrieve_audience).patch(update).delete(remove_audience),
        )
}

#[derive(sqlx::FromRow)]
pub struct Segment {
    pub id: Uuid,
    pub name: String,
    pub created_at: DateTime<Utc>,
    filter: Option<Value>,
}

impl Segment {
    pub fn is_static(&self) -> bool {
        self.filter.is_none()
    }

    pub fn summary(&self) -> Value {
        json!({"id": self.id, "name": self.name, "created_at": self.created_at})
    }

    fn json(&self, object: &str) -> Value {
        let mut value = self.summary();
        value["object"] = object.into();
        if let Some(filter) = &self.filter {
            value["filter"] = filter.clone();
        }
        value
    }

    pub fn push(&self, query: &mut QueryBuilder<Postgres>) -> Result<()> {
        match &self.filter {
            Some(filter) => serde_json::from_value::<Filter>(filter.clone())?.push(query),
            None => {
                query.push("exists (select 1 from contact_list_members m where m.org_id = contacts.org_id and m.environment_id = contacts.environment_id and m.contact_id = contacts.id and m.list_id = ");
                query.push_bind(self.id);
                query.push(")");
            }
        }
        Ok(())
    }
}

pub async fn find(tx: &mut Tx, id: Uuid) -> Result<Segment> {
    lookup(tx, id)
        .await?
        .ok_or_else(|| ApiError::not_found("Segment"))
}

pub async fn lookup(tx: &mut Tx, id: Uuid) -> Result<Option<Segment>> {
    Ok(lookup_all(tx, &[id]).await?.remove(&id))
}

pub async fn lookup_all(tx: &mut Tx, ids: &[Uuid]) -> Result<HashMap<Uuid, Segment>> {
    let segments: Vec<Segment> = sqlx::query_as(
        "select id, name, created_at, null::jsonb as filter from contact_lists where id = any($1)
         union all
         select id, name, created_at, definition from audience_segments where id = any($1)",
    )
    .bind(ids)
    .fetch_all(&mut **tx)
    .await?;
    Ok(segments
        .into_iter()
        .map(|segment| (segment.id, segment))
        .collect())
}

pub async fn require_static(tx: &mut Tx, ids: &[Uuid]) -> Result<()> {
    for id in ids {
        let segment = lookup(tx, *id).await?.ok_or_else(|| {
            ApiError::new(
                StatusCode::NOT_FOUND,
                "not_found",
                format!("Segment {id} not found"),
            )
        })?;
        if !segment.is_static() {
            return Err(ApiError::validation(format!(
                "The segment `{}` is filled by its filter, so contacts cannot be added or removed by hand.",
                segment.name
            )));
        }
    }
    Ok(())
}

pub async fn join(tx: &mut Tx, contacts: &[Uuid], segments: &[Uuid]) -> sqlx::Result<Vec<Uuid>> {
    sqlx::query_scalar(
        "insert into contact_list_members(org_id, environment_id, list_id, contact_id)
         select c.org_id, c.environment_id, segment, c.id
         from contacts c cross join unnest($2::uuid[]) as segment
         where c.id = any($1) and c.deleted_at is null on conflict do nothing returning contact_id",
    )
    .bind(contacts)
    .bind(segments)
    .fetch_all(&mut **tx)
    .await
}

pub async fn leave(tx: &mut Tx, segment: Uuid, contacts: &[Uuid]) -> sqlx::Result<Vec<Uuid>> {
    sqlx::query_scalar(
        "delete from contact_list_members where list_id = $1 and contact_id = any($2) returning contact_id",
    )
    .bind(segment)
    .bind(contacts)
    .fetch_all(&mut **tx)
    .await
}

fn duplicate(error: sqlx::Error) -> ApiError {
    if violates(&error, "contact_lists_org_id_environment_id_name_key") {
        ApiError::conflict(
            "validation_error",
            "A segment with this name already exists.",
        )
    } else {
        error.into()
    }
}

#[derive(Deserialize)]
struct Create {
    name: String,
    #[serde(default)]
    filter: Option<Map<String, Value>>,
}

async fn parse_filter(tx: &mut Tx, filter: Map<String, Value>) -> Result<Filter> {
    let filter: Filter = flare_core::extract::parse_value(Value::Object(filter)).map_err(|mut error| {
        error.message = format!(
            "{} A filter looks like {{\"mode\":\"all\",\"rules\":[{{\"field\":\"properties.plan\",\"op\":\"eq\",\"value\":\"pro\"}}]}}.",
            error.message
        );
        error
    })?;
    if filter.is_empty() {
        return Err(ApiError::validation(
            "A segment filter needs between 1 and 20 rules.",
        ));
    }
    filter.validate(&Definitions::load(tx).await?)?;
    Ok(filter)
}

pub async fn insert(
    tx: &mut Tx,
    principal: &Principal,
    name: &str,
    filter: Option<&Filter>,
) -> Result<Uuid> {
    let id: Uuid = match filter {
        Some(filter) => {
            sqlx::query_scalar(
                "insert into audience_segments(org_id, environment_id, name, definition)
                 values ($1, $2, $3, $4) returning id",
            )
            .bind(principal.tenant.org_id)
            .bind(principal.tenant.environment_id)
            .bind(name)
            .bind(Stored(filter))
            .fetch_one(&mut **tx)
            .await?
        }
        None => sqlx::query_scalar(
            "insert into contact_lists(org_id, environment_id, name) values ($1, $2, $3) returning id",
        )
        .bind(principal.tenant.org_id)
        .bind(principal.tenant.environment_id)
        .bind(name)
        .fetch_one(&mut **tx)
        .await
        .map_err(duplicate)?,
    };
    audit::record(
        tx,
        principal,
        "segment.created",
        id,
        json!({"name": name, "dynamic": filter.is_some()}),
    )
    .await?;
    Ok(id)
}

pub async fn rename(tx: &mut Tx, id: Uuid, name: &str) -> Result<()> {
    sqlx::query("update contact_lists set name = $2, updated_at = now() where id = $1")
        .bind(id)
        .bind(name)
        .execute(&mut **tx)
        .await
        .map_err(duplicate)?;
    Ok(())
}

pub async fn redefine(
    tx: &mut Tx,
    id: Uuid,
    name: Option<&str>,
    filter: Option<&Filter>,
) -> Result<()> {
    sqlx::query(
        "update audience_segments set name = coalesce($2, name), definition = coalesce($3, definition),
            updated_at = now() where id = $1",
    )
    .bind(id)
    .bind(name)
    .bind(filter.map(Stored))
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn create(app: &App, principal: &Principal, body: Create) -> Result<(Uuid, String)> {
    let name = input::required_text("name", &body.name, MAX_NAME)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let filter = match body.filter {
        Some(filter) => Some(parse_filter(&mut tx, filter).await?),
        None => None,
    };
    let id = insert(&mut tx, principal, &name, filter.as_ref()).await?;
    tx.commit().await?;
    Ok((id, name))
}

async fn create_segment(
    State(app): State<App>,
    principal: Principal,
    Body(body): Body<Create>,
) -> Result<(StatusCode, Json<Value>)> {
    let (id, name) = create(&app, &principal, body).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"object": "segment", "id": id, "name": name})),
    ))
}

async fn create_audience(
    State(app): State<App>,
    principal: Principal,
    Body(body): Body<Create>,
) -> Result<(StatusCode, Json<Value>)> {
    let (id, name) = create(&app, &principal, body).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"object": "audience", "id": id, "name": name})),
    ))
}

async fn count(tx: &mut Tx, segments: &[Segment]) -> Result<HashMap<Uuid, i64>> {
    let (by_hand, filtered): (Vec<&Segment>, Vec<&Segment>) =
        segments.iter().partition(|segment| segment.is_static());
    let ids: Vec<Uuid> = by_hand.iter().map(|segment| segment.id).collect();
    let mut counts: HashMap<Uuid, i64> = sqlx::query_as(
        "select m.list_id, count(*) from contact_list_members m
         join contacts c on c.id = m.contact_id and c.deleted_at is null
         where m.list_id = any($1) group by m.list_id",
    )
    .bind(ids)
    .fetch_all(&mut **tx)
    .await?
    .into_iter()
    .collect();
    if filtered.is_empty() {
        return Ok(counts);
    }
    let mut query = QueryBuilder::new("select array[");
    for (index, segment) in filtered.iter().enumerate() {
        query.push(if index == 0 { "" } else { ", " });
        query.push("count(*) filter (where ");
        segment.push(&mut query)?;
        query.push(")");
    }
    query.push("] from contacts where contacts.deleted_at is null");
    let found: Vec<i64> = query.build_query_scalar().fetch_one(&mut **tx).await?;
    counts.extend(filtered.iter().map(|segment| segment.id).zip(found));
    Ok(counts)
}

async fn list(tx: &mut Tx, query: PageQuery) -> Result<Listing<Segment>> {
    let page = input::page(query, DEFAULT_LIMIT)?;
    let mut query = QueryBuilder::new(
        "with segments as (
            select id, name, created_at, null::jsonb as filter from contact_lists
            union all
            select id, name, created_at, definition from audience_segments)
         select id, name, created_at, filter from segments where true",
    );
    page.push(&mut query, "segments");
    let rows = query.build_query_as().fetch_all(&mut **tx).await?;
    Ok(page.finish(rows))
}

async fn list_segments(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<PageQuery>,
) -> Result<Json<Listing<Value>>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let segments = list(&mut tx, query).await?;
    let counts = count(&mut tx, &segments.data).await?;
    Ok(Json(segments.map(|segment| {
        let mut value = segment.summary();
        value["contact_count"] = counts.get(&segment.id).copied().unwrap_or_default().into();
        value
    })))
}

async fn list_audiences(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<PageQuery>,
) -> Result<Json<Listing<Value>>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let audiences = list(&mut tx, query).await?;
    Ok(Json(audiences.map(|audience| audience.summary())))
}

async fn retrieve(app: &App, principal: &Principal, id: Uuid, object: &str) -> Result<Value> {
    let mut tx = app.tenant(principal.tenant).await?;
    Ok(find(&mut tx, id).await?.json(object))
}

async fn retrieve_segment(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Value>> {
    retrieve(&app, &principal, id, "segment").await.map(Json)
}

async fn retrieve_audience(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Value>> {
    retrieve(&app, &principal, id, "audience").await.map(Json)
}

#[derive(Deserialize)]
struct Update {
    name: Option<String>,
    #[serde(default)]
    filter: Option<Map<String, Value>>,
}

async fn update(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(body): Body<Update>,
) -> Result<Json<Value>> {
    if body.name.is_none() && body.filter.is_none() {
        return Err(ApiError::missing_field("name"));
    }
    let name = body
        .name
        .map(|name| input::required_text("name", &name, MAX_NAME))
        .transpose()?;
    let mut tx = app.tenant(principal.tenant).await?;
    let segment = find(&mut tx, id).await?;
    if segment.is_static() {
        if body.filter.is_some() {
            return Err(ApiError::validation(
                "This segment holds contacts added by hand. Create a new segment to use a filter.",
            ));
        }
        if let Some(name) = &name {
            rename(&mut tx, id, name).await?;
        }
    } else {
        let filter = match body.filter {
            Some(filter) => Some(parse_filter(&mut tx, filter).await?),
            None => None,
        };
        redefine(&mut tx, id, name.as_deref(), filter.as_ref()).await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"object": "segment", "id": id})))
}

#[derive(Serialize, sqlx::FromRow)]
pub struct Sample {
    id: Uuid,
    email: String,
}

#[derive(Serialize)]
pub struct Matches {
    pub total: i64,
    pub subscribed: i64,
    pub sample: Vec<Sample>,
}

pub async fn matches(tx: &mut Tx, filter: &Filter) -> Result<Matches> {
    let mut query =
        QueryBuilder::new("select count(*), count(*) filter (where not contacts.unsubscribed and ");
    query.push(BLOCKED_REASON);
    query.push(" is null) from contacts where contacts.deleted_at is null and ");
    filter.push(&mut query);
    let (total, subscribed) = query.build_query_as().fetch_one(&mut **tx).await?;
    let mut query =
        QueryBuilder::new("select id, email from contacts where contacts.deleted_at is null and ");
    filter.push(&mut query);
    query.push(" order by created_at desc, id desc limit 5");
    Ok(Matches {
        total,
        subscribed,
        sample: query.build_query_as().fetch_all(&mut **tx).await?,
    })
}

#[derive(Deserialize)]
struct Unsaved {
    filter: Map<String, Value>,
}

async fn preview(
    State(app): State<App>,
    principal: Principal,
    Body(body): Body<Unsaved>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let filter = parse_filter(&mut tx, body.filter).await?;
    let found = matches(&mut tx, &filter).await?;
    Ok(Json(json!({
        "object": "segment_preview", "contact_count": found.total,
        "subscribed_count": found.subscribed, "sample": found.sample,
    })))
}

async fn remove(app: &App, principal: &Principal, id: Uuid, object: &str) -> Result<Value> {
    let mut reading = app.tenant(principal.tenant).await?;
    let resource = if find(&mut reading, id).await?.is_static() {
        Resource::StaticSegment
    } else {
        Resource::DynamicSegment
    };
    reading.commit().await?;
    let (tx, _) = retire(app, principal, resource, id).await?;
    tx.commit().await?;
    Ok(json!({"object": object, "id": id, "deleted": true}))
}

async fn remove_segment(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Value>> {
    remove(&app, &principal, id, "segment").await.map(Json)
}

async fn remove_audience(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Value>> {
    remove(&app, &principal, id, "audience").await.map(Json)
}

async fn list_contacts(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Params(query): Params<PageQuery>,
) -> Result<Json<Listing<Value>>> {
    let search = Search::in_segment(id);
    search::run(
        &app,
        &principal,
        query,
        DEFAULT_LIMIT,
        search,
        Include::default(),
    )
    .await
    .map(|found| Json(found.listing))
}
