use super::{Deleted, name};
use crate::{
    input,
    topics::{self, Fields, MAX_DESCRIPTION, MAX_NAME, Visibility},
};
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, patch},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Principal, Result,
    db::Tx,
    v1::{Body, Id, bad_request},
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/audience-topics", get(list).post(create))
        .route("/v1/audience-topics/{id}", patch(update).delete(remove))
}

#[derive(Serialize, sqlx::FromRow)]
struct Topic {
    id: Uuid,
    org_id: Uuid,
    environment_id: Uuid,
    name: String,
    description: String,
    default_opt_in: bool,
    created_at: DateTime<Utc>,
    deleted_at: Option<DateTime<Utc>>,
    updated_at: DateTime<Utc>,
    visibility: String,
}

async fn find(tx: &mut Tx, id: Uuid) -> Result<Topic> {
    sqlx::query_as("select * from audience_topics where id = $1")
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Topic"))
}

async fn list(State(app): State<App>, principal: Principal) -> Result<Json<Vec<Topic>>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let topics = sqlx::query_as("select * from audience_topics order by name, id")
        .fetch_all(&mut *tx)
        .await?;
    Ok(Json(topics))
}

fn opted_in() -> bool {
    true
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Described {
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default = "opted_in")]
    default_opt_in: bool,
}

impl Described {
    fn check(self, current: Option<&Topic>) -> Result<Fields> {
        let mut name = name(&self.name)?;
        if current.is_none_or(|topic| topic.name != name) {
            name = input::text("name", &name, MAX_NAME).map_err(bad_request)?;
        }
        let mut description = self.description;
        if current.is_none_or(|topic| topic.description != description) {
            description =
                input::text("description", &description, MAX_DESCRIPTION).map_err(bad_request)?;
        }
        Ok(Fields {
            name: Some(name),
            description: Some(description),
            default_opt_in: Some(self.default_opt_in),
            visibility: None,
        })
    }
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(body): Body<Described>,
) -> Result<(StatusCode, Json<Topic>)> {
    let fields = Fields {
        visibility: Some(Visibility::Public),
        ..body.check(None)?
    };
    let mut tx = app.tenant(principal.tenant).await?;
    let id = topics::insert(&mut tx, &principal, fields).await?;
    let topic = find(&mut tx, id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(topic)))
}

async fn update(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(body): Body<Described>,
) -> Result<Json<Topic>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let current = find(&mut tx, id).await?;
    let fields = body.check(Some(&current))?;
    topics::change(&mut tx, principal.tenant, id, fields).await?;
    let topic = find(&mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(topic))
}

async fn remove(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Deleted>> {
    topics::delete(&app, &principal, id).await?;
    Ok(Json(Deleted::new(id)))
}
