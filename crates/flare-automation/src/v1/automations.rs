use super::{
    definition::{Checked, is_identifier, is_name},
    refused,
};
use crate::{audit, uses::Uses};
use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Principal, Result,
    extract::parse_value,
    v1::{Body, Id, Params, bad_request},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::QueryBuilder;
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/automations", get(list).post(create))
        .route("/v1/automations/{id}", get(retrieve).put(update))
}

#[derive(Serialize, sqlx::FromRow)]
struct Automation {
    id: Uuid,
    org_id: Uuid,
    environment_id: Uuid,
    identifier: String,
    name: String,
    definition: Value,
    revision: i32,
    enabled: bool,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    graph: Option<Value>,
    settings: Value,
    draining: bool,
}

#[derive(Serialize, sqlx::FromRow)]
struct Listed {
    #[serde(flatten)]
    #[sqlx(flatten)]
    automation: Automation,
    runs: i32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    identifier: String,
    name: String,
    #[serde(default)]
    enabled: bool,
    definition: Value,
}

struct Accepted {
    identifier: String,
    name: String,
    enabled: bool,
    definition: Checked,
}

fn accept(principal: &Principal, body: Value) -> Result<Accepted> {
    if principal.production {
        return Err(ApiError::forbidden(
            "forbidden",
            "Edit automations in Development and publish to Production.",
        ));
    }
    let input: Input = parse_value(body).map_err(bad_request)?;
    if !is_identifier(&input.identifier) {
        return Err(refused(
            "The `identifier` must start with a lowercase letter and have between 2 and 100 lowercase letters, digits, `_` or `-`.",
        ));
    }
    if !is_name(&input.name) {
        return Err(refused(
            "The `name` must have between 1 and 120 characters.",
        ));
    }
    Ok(Accepted {
        identifier: input.identifier,
        name: input.name,
        enabled: input.enabled,
        definition: Checked::parse(input.definition)?,
    })
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(uses): Params<Uses>,
) -> Result<Json<Vec<Listed>>> {
    let mut query = QueryBuilder::new(
        "select automations.*, (select count(*)::int from automation_runs r where r.org_id = automations.org_id
            and r.environment_id = automations.environment_id and r.automation_id = automations.id) as runs
         from automations where true",
    );
    uses.push(&mut query);
    query.push(" order by automations.updated_at desc limit 100");
    let mut tx = app.tenant(principal.tenant).await?;
    let rows = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(rows))
}

async fn retrieve(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Automation>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let row = sqlx::query_as("select * from automations where id = $1")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
    tx.commit().await?;
    row.map(Json)
        .ok_or_else(|| ApiError::not_found("Automation"))
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(body): Body<Value>,
) -> Result<(StatusCode, Json<Automation>)> {
    let input = accept(&principal, body)?;
    let mut tx = app.tenant(principal.tenant).await?;
    input.definition.check_emails(&mut tx, &principal).await?;
    let created: Option<Automation> = sqlx::query_as(
        "insert into automations(org_id, environment_id, identifier, name, definition, enabled)
         values ($1, $2, $3, $4, $5, $6) on conflict (org_id, environment_id, identifier) do nothing returning *",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(&input.identifier)
    .bind(&input.name)
    .bind(&input.definition.stored)
    .bind(input.enabled)
    .fetch_optional(&mut *tx)
    .await?;
    let created = created.ok_or_else(|| {
        ApiError::conflict(
            "conflict",
            format!(
                "An automation with the identifier \"{}\" already exists.",
                input.identifier
            ),
        )
    })?;
    audit::record(&mut tx, &principal, "automation.created", created.id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn update(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(body): Body<Value>,
) -> Result<Json<Automation>> {
    let input = accept(&principal, body)?;
    let mut tx = app.tenant(principal.tenant).await?;
    input.definition.check_emails(&mut tx, &principal).await?;
    let updated: Option<Automation> = sqlx::query_as(
        "update automations set name = $3, definition = $4, enabled = $5, revision = revision + 1, updated_at = now()
         where id = $1 and identifier = $2 returning *",
    )
    .bind(id)
    .bind(&input.identifier)
    .bind(&input.name)
    .bind(&input.definition.stored)
    .bind(input.enabled)
    .fetch_optional(&mut *tx)
    .await?;
    let updated = updated
        .ok_or_else(|| ApiError::not_found("Automation").hint("The `identifier` cannot change."))?;
    audit::record(&mut tx, &principal, "automation.updated", id).await?;
    tx.commit().await?;
    Ok(Json(updated))
}
