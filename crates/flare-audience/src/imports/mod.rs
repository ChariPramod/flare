mod process;
pub mod rows;
pub mod store;
pub mod table;
mod upload;
mod workbook;

pub use process::run;

use crate::{audit, input, properties::Kind};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State},
    http::header,
    response::IntoResponse,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{ApiError, App, Id, Listing, Params, Principal, Result, db::Tx, page::PageQuery};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::QueryBuilder;
use std::collections::BTreeMap;
use uuid::Uuid;

const STATUSES: &[&str] = &["queued", "in_progress", "completed", "failed", "canceled"];

pub fn router() -> Router<App> {
    Router::new()
        .route(
            "/contacts/imports",
            get(list)
                .post(upload::create)
                .layer(DefaultBodyLimit::disable()),
        )
        .route("/contacts/imports/{id}", get(retrieve))
        .route("/contacts/imports/{id}/errors", get(errors))
        .route("/contacts/imports/{id}/cancel", post(cancel))
}

#[derive(Debug, Default, Deserialize, Serialize)]
pub struct Plan {
    pub delimiter: u8,
    pub columns: Vec<Column>,
    pub skip_existing: bool,
    pub segments: Vec<Uuid>,
    pub topics: BTreeMap<Uuid, bool>,
    #[serde(default)]
    pub width: Option<usize>,
    #[serde(default)]
    pub exact: bool,
    #[serde(default)]
    pub actor: Option<String>,
}

impl Plan {
    fn maps(&self, target: &Target) -> bool {
        self.columns.iter().any(|column| column.target == *target)
    }
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Column {
    pub index: usize,
    pub target: Target,
}

#[derive(Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Target {
    Email,
    FirstName,
    LastName,
    Unsubscribed,
    Property { key: String, kind: Kind },
}

#[derive(sqlx::FromRow)]
struct Import {
    id: Uuid,
    status: String,
    total: i32,
    created: i32,
    updated: i32,
    skipped: i32,
    failed: i32,
    error: Option<String>,
    created_at: DateTime<Utc>,
    completed_at: Option<DateTime<Utc>>,
}

impl Import {
    fn json(self) -> Value {
        let mut value = json!({
            "object": "contact_import",
            "id": self.id,
            "status": self.status,
            "created_at": self.created_at,
            "completed_at": self.completed_at,
            "counts": {
                "total": self.total,
                "created": self.created,
                "updated": self.updated,
                "skipped": self.skipped,
                "failed": self.failed,
            },
        });
        if let Some(error) = self.error {
            value["error"] = error.into();
        }
        value
    }
}

#[derive(Deserialize)]
struct Filter {
    status: Option<String>,
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(page): Params<PageQuery>,
    Params(filter): Params<Filter>,
) -> Result<Json<Listing<Value>>> {
    let page = input::page(page, 10)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let mut query = QueryBuilder::new(
        "select id, status, total, created, updated, skipped, failed, error, created_at, completed_at
         from contact_imports where status <> 'uploading'",
    );
    if let Some(status) = filter.status {
        if !STATUSES.contains(&status.as_str()) {
            return Err(ApiError::validation(format!(
                "The `status` must be one of {}.",
                STATUSES.join(", ")
            )));
        }
        query.push(" and status = ");
        query.push_bind(status);
    }
    page.push(&mut query, "contact_imports");
    let rows: Vec<Import> = query.build_query_as().fetch_all(&mut *tx).await?;
    Ok(Json(page.finish(rows).map(Import::json)))
}

async fn find(tx: &mut Tx, id: Uuid) -> Result<Import> {
    sqlx::query_as(
        "select id, status, total, created, updated, skipped, failed, error, created_at, completed_at
         from contact_imports where id = $1 and status <> 'uploading'",
    )
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| ApiError::not_found("Contact import"))
}

async fn retrieve(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    find(&mut tx, id).await.map(|import| Json(import.json()))
}

async fn cancel(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    sqlx::query("select id from contact_imports where id = $1 for update")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let import = find(&mut tx, id).await?;
    match import.status.as_str() {
        "canceled" => return Ok(Json(import.json())),
        "queued" | "in_progress" => {}
        status => {
            return Err(ApiError::conflict(
                "validation_error",
                format!("This import is already {status}."),
            ));
        }
    }
    sqlx::query(
        "update contact_imports set status = 'canceled', completed_at = now() where id = $1",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("delete from contact_import_parts where import_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    audit::record(
        &mut tx,
        &principal,
        "contact_import.canceled",
        id,
        json!({}),
    )
    .await?;
    let import = find(&mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(import.json()))
}

fn inert(cell: &str) -> String {
    if cell.starts_with(['=', '+', '-', '@', '\t', '\r']) {
        format!("'{cell}")
    } else {
        cell.to_owned()
    }
}

async fn errors(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<impl IntoResponse> {
    let mut tx = app.tenant(principal.tenant).await?;
    find(&mut tx, id).await?;
    let rows: Vec<(i64, Option<String>, String)> = sqlx::query_as(
        "select line, email, message from contact_import_errors where import_id = $1 order by line",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let mut writer = csv::Writer::from_writer(Vec::new());
    writer
        .write_record(["line", "email", "error"])
        .map_err(anyhow::Error::from)?;
    for (line, email, message) in rows {
        writer
            .write_record([
                line.to_string(),
                inert(&email.unwrap_or_default()),
                inert(&message),
            ])
            .map_err(anyhow::Error::from)?;
    }
    let body = writer
        .into_inner()
        .map_err(|error| anyhow::anyhow!("could not write the error report: {error}"))?;
    Ok((
        [
            (header::CONTENT_TYPE, "text/csv; charset=utf-8".to_owned()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"import-errors-{id}.csv\""),
            ),
        ],
        body,
    ))
}
