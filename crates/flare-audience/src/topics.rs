use crate::{
    audit, input,
    shared::{Resource, retire},
};
use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Body, Id, Listing, Params, Principal, Result, Tenant, db::Tx, outbox,
    page::PageQuery,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::QueryBuilder;
use std::collections::BTreeMap;
use uuid::Uuid;

pub const MAX_NAME: usize = 50;
pub const MAX_DESCRIPTION: usize = 200;

pub fn router() -> Router<App> {
    Router::new()
        .route("/topics", get(list).post(create))
        .route("/topics/{id}", get(retrieve).patch(update).delete(remove))
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Subscription {
    OptIn,
    OptOut,
}

impl From<bool> for Subscription {
    fn from(enabled: bool) -> Self {
        if enabled { Self::OptIn } else { Self::OptOut }
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "text", rename_all = "lowercase")]
pub enum Visibility {
    Public,
    #[default]
    Private,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Choice {
    pub id: Uuid,
    pub subscription: Subscription,
}

pub async fn require_all(tx: &mut Tx, choices: &[Choice]) -> Result<BTreeMap<Uuid, bool>> {
    let choices: BTreeMap<Uuid, bool> = choices
        .iter()
        .map(|choice| (choice.id, choice.subscription == Subscription::OptIn))
        .collect();
    if choices.is_empty() {
        return Ok(choices);
    }
    let ids: Vec<Uuid> = choices.keys().copied().collect();
    let known: Vec<Uuid> = sqlx::query_scalar("select id from audience_topics where id = any($1)")
        .bind(&ids)
        .fetch_all(&mut **tx)
        .await?;
    if let Some(missing) = ids.iter().find(|id| !known.contains(id)) {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "not_found",
            format!("Topic {missing} not found"),
        ));
    }
    Ok(choices)
}

pub async fn choose(
    tx: &mut Tx,
    tenant: Tenant,
    contact_id: Uuid,
    email: &str,
    choices: &BTreeMap<Uuid, bool>,
) -> Result<()> {
    if choices.is_empty() {
        return Ok(());
    }
    let (ids, enabled): (Vec<Uuid>, Vec<bool>) = choices.iter().unzip();
    let changed = sqlx::query(
        "insert into contact_topic_preferences as p (org_id, environment_id, contact_id, topic_id, enabled)
         select $1, $2, $3, choice.id, choice.enabled from unnest($4::uuid[], $5::boolean[]) as choice(id, enabled)
         on conflict (org_id, environment_id, contact_id, topic_id) do update set enabled = excluded.enabled
         where p.enabled <> excluded.enabled",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(contact_id)
    .bind(&ids)
    .bind(&enabled)
    .execute(&mut **tx)
    .await?;
    if changed.rows_affected() > 0 {
        let topics: Vec<Value> = choices
            .iter()
            .map(|(id, enabled)| json!({"id": id, "subscription": Subscription::from(*enabled)}))
            .collect();
        outbox::emit(
            tx,
            tenant,
            "contact.topics.updated",
            json!({"id": contact_id, "email": email, "topics": topics}),
        )
        .await?;
    }
    Ok(())
}

#[derive(sqlx::FromRow)]
pub struct Topic {
    id: Uuid,
    name: String,
    description: String,
    pub default_opt_in: bool,
    visibility: Visibility,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl Topic {
    fn json(self) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "description": Some(self.description).filter(|text| !text.is_empty()),
            "default_subscription": Subscription::from(self.default_opt_in),
            "visibility": self.visibility,
            "created_at": self.created_at,
        })
    }

    async fn emit(&self, tx: &mut Tx, tenant: Tenant, kind: &str) -> Result<()> {
        outbox::emit(
            tx,
            tenant,
            kind,
            json!({
                "id": self.id,
                "name": self.name,
                "description": Some(&self.description).filter(|text| !text.is_empty()),
                "default_subscription": Subscription::from(self.default_opt_in),
                "deleted": kind == "topic.deleted",
                "created_at": self.created_at,
                "updated_at": self.updated_at,
            }),
        )
        .await?;
        Ok(())
    }
}

pub async fn find(tx: &mut Tx, id: Uuid) -> Result<Topic> {
    sqlx::query_as(
        "select id, name, description, default_opt_in, visibility, created_at, updated_at
         from audience_topics where id = $1",
    )
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| ApiError::not_found("Topic"))
}

#[derive(Deserialize)]
struct Create {
    name: String,
    default_subscription: Subscription,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    visibility: Visibility,
}

#[derive(Default)]
pub struct Fields {
    pub name: Option<String>,
    pub description: Option<String>,
    pub default_opt_in: Option<bool>,
    pub visibility: Option<Visibility>,
}

pub async fn insert(tx: &mut Tx, principal: &Principal, fields: Fields) -> Result<Uuid> {
    let topic: Topic = sqlx::query_as(
        "insert into audience_topics(org_id, environment_id, name, description, default_opt_in, visibility)
         values ($1, $2, $3, coalesce($4, ''), coalesce($5, true), coalesce($6, 'public'))
         returning id, name, description, default_opt_in, visibility, created_at, updated_at",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(fields.name)
    .bind(fields.description)
    .bind(fields.default_opt_in)
    .bind(fields.visibility)
    .fetch_one(&mut **tx)
    .await?;
    audit::record(
        tx,
        principal,
        "topic.created",
        topic.id,
        json!({"name": topic.name}),
    )
    .await?;
    topic.emit(tx, principal.tenant, "topic.created").await?;
    Ok(topic.id)
}

pub async fn change(tx: &mut Tx, tenant: Tenant, id: Uuid, fields: Fields) -> Result<()> {
    let topic: Topic = sqlx::query_as(
        "update audience_topics set name = coalesce($2, name), description = coalesce($3, description),
            default_opt_in = coalesce($4, default_opt_in), visibility = coalesce($5, visibility),
            updated_at = now()
         where id = $1
         returning id, name, description, default_opt_in, visibility, created_at, updated_at",
    )
    .bind(id)
    .bind(fields.name)
    .bind(fields.description)
    .bind(fields.default_opt_in)
    .bind(fields.visibility)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| ApiError::not_found("Topic"))?;
    topic.emit(tx, tenant, "topic.updated").await?;
    Ok(())
}

pub async fn delete(app: &App, principal: &Principal, id: Uuid) -> Result<()> {
    let mut reading = app.tenant(principal.tenant).await?;
    let mut topic = find(&mut reading, id).await?;
    reading.commit().await?;
    let (mut tx, at) = retire(app, principal, Resource::Topic, id).await?;
    topic.updated_at = at;
    topic
        .emit(&mut tx, principal.tenant, "topic.deleted")
        .await?;
    tx.commit().await?;
    Ok(())
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(body): Body<Create>,
) -> Result<(StatusCode, Json<Value>)> {
    let topic = Fields {
        name: Some(input::required_text("name", &body.name, MAX_NAME)?),
        description: Some(input::text(
            "description",
            &body.description.unwrap_or_default(),
            MAX_DESCRIPTION,
        )?),
        default_opt_in: Some(body.default_subscription == Subscription::OptIn),
        visibility: Some(body.visibility),
    };
    let mut tx = app.tenant(principal.tenant).await?;
    let id = insert(&mut tx, &principal, topic).await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"object": "topic", "id": id})),
    ))
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<PageQuery>,
) -> Result<Json<Listing<Value>>> {
    let page = input::page(query, 20)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let mut query = QueryBuilder::new(
        "select id, name, description, default_opt_in, visibility, created_at, updated_at
         from audience_topics where true",
    );
    page.push(&mut query, "audience_topics");
    let rows: Vec<Topic> = query.build_query_as().fetch_all(&mut *tx).await?;
    Ok(Json(page.finish(rows).map(Topic::json)))
}

async fn retrieve(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let mut value = find(&mut tx, id).await?.json();
    value["object"] = "topic".into();
    Ok(Json(value))
}

#[derive(Deserialize)]
struct Update {
    name: Option<String>,
    #[serde(default, deserialize_with = "input::nullable")]
    description: Option<Option<String>>,
    visibility: Option<Visibility>,
}

async fn update(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(body): Body<Update>,
) -> Result<Json<Value>> {
    let fields = Fields {
        name: body
            .name
            .map(|name| input::required_text("name", &name, MAX_NAME))
            .transpose()?,
        description: body
            .description
            .map(|text| input::text("description", &text.unwrap_or_default(), MAX_DESCRIPTION))
            .transpose()?,
        default_opt_in: None,
        visibility: body.visibility,
    };
    let mut tx = app.tenant(principal.tenant).await?;
    change(&mut tx, principal.tenant, id, fields).await?;
    tx.commit().await?;
    Ok(Json(json!({"object": "topic", "id": id})))
}

async fn remove(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    delete(&app, &principal, id).await?;
    Ok(Json(json!({"object": "topic", "id": id, "deleted": true})))
}
