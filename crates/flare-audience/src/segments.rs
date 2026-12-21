use crate::{
    audit, contacts,
    filter::Filter,
    input,
    properties::Definitions,
    shared::{Resource, retire},
};
use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Body, Id, Listing, Params, Principal, Result, db::Tx, error::violates,
    page::PageQuery,
};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::{Postgres, QueryBuilder};
use uuid::Uuid;

const DEFAULT_LIMIT: i64 = 100;

pub fn router() -> Router<App> {
    Router::new()
        .route("/segments", get(list_segments).post(create_segment))
        .route(
            "/segments/{id}",
            get(retrieve_segment).patch(update).delete(remove_segment),
        )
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
    Ok(sqlx::query_as(
        "select id, name, created_at, null::jsonb as filter from contact_lists where id = $1
         union all
         select id, name, created_at, definition from audience_segments where id = $1",
    )
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?)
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

async fn parse_filter(tx: &mut Tx, filter: Map<String, Value>) -> Result<Value> {
    let filter: Filter = flare_core::extract::parse_value(Value::Object(filter)).map_err(|mut error| {
        error.message = format!(
            "{} A filter looks like {{\"mode\":\"all\",\"rules\":[{{\"field\":\"properties.plan\",\"op\":\"eq\",\"value\":\"pro\"}}]}}.",
            error.message
        );
        error
    })?;
    filter.validate(&Definitions::load(tx).await?)?;
    Ok(serde_json::to_value(filter)?)
}

async fn create(app: &App, principal: &Principal, body: Create) -> Result<(Uuid, String)> {
    let name = input::required_text("name", &body.name, 120)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let dynamic = body.filter.is_some();
    let id: Uuid = match body.filter {
        Some(filter) => {
            let filter = parse_filter(&mut tx, filter).await?;
            sqlx::query_scalar(
                "insert into audience_segments(org_id, environment_id, name, definition)
                 values ($1, $2, $3, $4) returning id",
            )
            .bind(principal.tenant.org_id)
            .bind(principal.tenant.environment_id)
            .bind(&name)
            .bind(filter)
            .fetch_one(&mut *tx)
            .await?
        }
        None => sqlx::query_scalar(
            "insert into contact_lists(org_id, environment_id, name) values ($1, $2, $3) returning id",
        )
        .bind(principal.tenant.org_id)
        .bind(principal.tenant.environment_id)
        .bind(&name)
        .fetch_one(&mut *tx)
        .await
        .map_err(duplicate)?,
    };
    audit::record(
        &mut tx,
        principal,
        "segment.created",
        id,
        json!({"name": name, "dynamic": dynamic}),
    )
    .await?;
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

async fn list(app: &App, principal: &Principal, query: PageQuery) -> Result<Listing<Value>> {
    let page = input::page(query, DEFAULT_LIMIT)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let mut query = QueryBuilder::new(
        "with segments as (
            select id, name, created_at, null::jsonb as filter from contact_lists
            union all
            select id, name, created_at, definition from audience_segments)
         select id, name, created_at, filter from segments where true",
    );
    page.push(&mut query, "segments");
    let rows: Vec<Segment> = query.build_query_as().fetch_all(&mut *tx).await?;
    Ok(page.finish(rows).map(|segment| segment.summary()))
}

async fn list_segments(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<PageQuery>,
) -> Result<Json<Listing<Value>>> {
    list(&app, &principal, query).await.map(Json)
}

async fn list_audiences(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<PageQuery>,
) -> Result<Json<Listing<Value>>> {
    list(&app, &principal, query).await.map(Json)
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
        .map(|name| input::required_text("name", &name, 120))
        .transpose()?;
    let mut tx = app.tenant(principal.tenant).await?;
    let segment = find(&mut tx, id).await?;
    if segment.is_static() {
        if body.filter.is_some() {
            return Err(ApiError::validation(
                "This segment holds contacts added by hand. Create a new segment to use a filter.",
            ));
        }
        sqlx::query(
            "update contact_lists set name = coalesce($2, name), updated_at = now() where id = $1",
        )
        .bind(id)
        .bind(name)
        .execute(&mut *tx)
        .await
        .map_err(duplicate)?;
    } else {
        let filter = match body.filter {
            Some(filter) => Some(parse_filter(&mut tx, filter).await?),
            None => None,
        };
        sqlx::query(
            "update audience_segments set name = coalesce($2, name), definition = coalesce($3, definition),
                updated_at = now() where id = $1",
        )
        .bind(id)
        .bind(name)
        .bind(filter)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"object": "segment", "id": id})))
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
    let search = contacts::Search::in_segment(id);
    contacts::search(&app, &principal, query, DEFAULT_LIMIT, search)
        .await
        .map(Json)
}
