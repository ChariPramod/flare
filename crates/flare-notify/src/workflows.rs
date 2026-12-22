use crate::{
    audit,
    content::{BASE_LOCALE, Dependencies, compile, dictionary},
    model::Workflow,
    trigger::check_schema,
};
use axum::http::StatusCode;
use chrono::{DateTime, Utc};
use flare_core::{ApiError, App, Principal, Result, db::Tx, error::violates};
use serde::Serialize;
use serde_json::Value;
use sqlx::types::Json;
use uuid::Uuid;

#[derive(Serialize, sqlx::FromRow)]
pub struct Row {
    pub id: Uuid,
    pub org_id: Uuid,
    pub environment_id: Uuid,
    pub identifier: String,
    pub definition: Value,
    pub revision: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub source_definition: Option<Value>,
    pub content_dependencies: Value,
    pub publication_blocked: bool,
}

pub struct Current {
    pub definition: Workflow,
    pub dependencies: Dependencies,
}

pub async fn search(tx: &mut Tx, name: &str, limit: i64, offset: i64) -> sqlx::Result<Vec<Row>> {
    sqlx::query_as(
        "select * from workflows where definition->>'name' ilike $1 order by updated_at desc, id limit $2 offset $3",
    )
    .bind(format!("%{name}%"))
    .bind(limit)
    .bind(offset)
    .fetch_all(&mut **tx)
    .await
}

pub async fn find(tx: &mut Tx, id: &str) -> Result<Row> {
    sqlx::query_as("select * from workflows where identifier = $1")
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Workflow"))
}

pub async fn current(tx: &mut Tx, id: &str) -> Result<Current> {
    let row = find(tx, id).await?;
    Ok(Current {
        definition: serde_json::from_value(row.definition)?,
        dependencies: serde_json::from_value(row.content_dependencies)?,
    })
}

pub async fn definitions(tx: &mut Tx) -> sqlx::Result<Vec<Workflow>> {
    let rows: Vec<Json<Workflow>> =
        sqlx::query_scalar("select definition from workflows order by identifier")
            .fetch_all(&mut **tx)
            .await?;
    Ok(rows.into_iter().map(|row| row.0).collect())
}

fn require_development(principal: &Principal) -> Result<()> {
    if !principal.production {
        return Ok(());
    }
    Err(ApiError::forbidden(
        "production_read_only",
        "Production workflows are read-only. Publish from Development.",
    ))
}

pub async fn create(app: &App, principal: &Principal, workflow: Workflow) -> Result<Row> {
    require_development(principal)?;
    let tenant = principal.tenant;
    let mut tx = app.tenant(tenant).await?;
    let compiled = compile(&mut tx, workflow).await?;
    let id = compiled.definition.workflow_id.clone();
    dictionary(&mut tx, &id, &compiled.dependencies, BASE_LOCALE).await?;
    check_schema(&compiled.definition.payload_schema)?;
    let row = sqlx::query_as(
        "insert into workflows(org_id, environment_id, identifier, definition, source_definition, content_dependencies)
         values ($1, $2, $3, $4, $5, $6) returning *",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(&id)
    .bind(Json(&compiled.definition))
    .bind(Json(&compiled.source))
    .bind(Json(&compiled.dependencies))
    .fetch_one(&mut *tx)
    .await
    .map_err(|error| {
        match violates(&error, "workflows_org_id_environment_id_identifier_key") {
            true => ApiError::conflict(
                "workflow_exists",
                format!("A workflow with the identifier `{id}` already exists."),
            ),
            false => error.into(),
        }
    })?;
    audit::record(&mut tx, principal, "workflow.created", &id).await?;
    tx.commit().await?;
    Ok(row)
}

pub async fn change(app: &App, principal: &Principal, id: &str, workflow: Workflow) -> Result<Row> {
    require_development(principal)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let compiled = compile(&mut tx, workflow).await?;
    dictionary(&mut tx, id, &compiled.dependencies, BASE_LOCALE).await?;
    if compiled.definition.workflow_id != id {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "validation_error",
            "Workflow identifier is immutable",
        ));
    }
    check_schema(&compiled.definition.payload_schema)?;
    let row = sqlx::query_as(
        "update workflows set definition = $2, source_definition = $3, content_dependencies = $4,
            revision = revision + 1, updated_at = now() where identifier = $1 returning *",
    )
    .bind(id)
    .bind(Json(&compiled.definition))
    .bind(Json(&compiled.source))
    .bind(Json(&compiled.dependencies))
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| ApiError::not_found("Workflow"))?;
    audit::record(&mut tx, principal, "workflow.updated", id).await?;
    tx.commit().await?;
    Ok(row)
}

pub async fn remove(app: &App, principal: &Principal, id: &str) -> Result<()> {
    require_development(principal)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let removed = sqlx::query("delete from workflows where identifier = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    if removed.rows_affected() == 0 {
        return Err(ApiError::not_found("Workflow"));
    }
    audit::record(&mut tx, principal, "workflow.deleted", id).await?;
    tx.commit().await?;
    Ok(())
}
