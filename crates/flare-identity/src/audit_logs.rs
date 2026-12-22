use axum::{
    Extension, Json, Router,
    extract::State,
    http::header,
    response::{IntoResponse, Response},
    routing::get,
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Listing, Page, Params, Principal, Result, auth::Action, db::Tx, page::PageQuery,
    range,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{Postgres, QueryBuilder};
use std::collections::HashMap;
use uuid::Uuid;

const MAX_EXPORT: i64 = 10_000;
const EXPORT_COLUMNS: [&str; 10] = [
    "id",
    "created_at",
    "action",
    "actor_type",
    "actor_id",
    "actor_name",
    "resource_type",
    "resource_id",
    "resource_name",
    "metadata",
];
const NAMES: &str = "select id::text, name from api_keys where id = any($1)
    union all select id::text, name from domains where id = any($1)
    union all select id::text, name from email_templates where id = any($1)
    union all select id::text, name from layouts where id = any($1)
    union all select id::text, name from broadcasts where id = any($1)
    union all select id::text, name from automations where id = any($1)
    union all select id::text, name from event_definitions where id = any($1)
    union all select id::text, name from audience_segments where id = any($1)
    union all select id::text, name from audience_topics where id = any($1)
    union all select id::text, name from contact_properties where id = any($1)
    union all select id::text, email from contacts where id = any($1)
    union all select id::text, name from webhook_endpoints where id = any($1)
    union all select id::text, name from alert_rules where id = any($1)
    union all select id::text, name from integrations where id = any($1)
    union all select id::text, name from inboxes where id = any($1)
    union all select id::text, identifier from workflows where id = any($1)
    union all select id::text, coalesce(label, name) from environments where id = any($1)
    union all select id::text, email from invites where id = any($1)";
const SELECT: &str =
    "select audit_logs.id, audit_logs.created_at, audit_logs.action, audit_logs.actor_id,
        audit_logs.resource_id, audit_logs.metadata, k.name as key_name
     from audit_logs left join api_keys k on k.id::text = audit_logs.actor_id
     where audit_logs.action not like 'operator.%'";

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/audit-logs", get(recent))
        .route("/audit-logs", get(list))
        .route("/audit-logs/export", get(export))
}

#[derive(Serialize, sqlx::FromRow)]
struct Recorded {
    id: Uuid,
    org_id: Uuid,
    environment_id: Option<Uuid>,
    actor_id: String,
    action: String,
    resource_id: Option<String>,
    metadata: Value,
    created_at: DateTime<Utc>,
}

async fn recent(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
) -> Result<Json<Vec<Recorded>>> {
    principal.require(Action::Read)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let rows = sqlx::query_as(
        "select id, org_id, environment_id, actor_id, action, resource_id, metadata, created_at
         from audit_logs where action not like 'operator.%' order by created_at desc limit 100",
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

#[derive(Deserialize)]
struct Filter {
    limit: Option<i64>,
    after: Option<Uuid>,
    before: Option<Uuid>,
    actor_id: Option<String>,
    action: Option<String>,
    resource_id: Option<String>,
    from: Option<String>,
    to: Option<String>,
}

#[derive(sqlx::FromRow)]
struct Row {
    id: Uuid,
    created_at: DateTime<Utc>,
    action: String,
    actor_id: String,
    resource_id: Option<String>,
    metadata: Value,
    key_name: Option<String>,
}

#[derive(Serialize)]
struct Actor {
    r#type: &'static str,
    id: String,
    name: Option<String>,
}

#[derive(Serialize)]
struct Resource {
    r#type: String,
    id: String,
    name: Option<String>,
}

#[derive(Serialize)]
struct AuditLog {
    object: &'static str,
    id: Uuid,
    created_at: DateTime<Utc>,
    action: String,
    actor: Actor,
    resource_id: Option<String>,
    resource: Option<Resource>,
    metadata: Value,
}

fn resource_type(action: &str) -> &str {
    match action {
        "member.invited" | "member.invitation_revoked" => "invitation",
        _ => action.split('.').next().unwrap_or(action),
    }
}

async fn resource_names(tx: &mut Tx, rows: &[Row]) -> sqlx::Result<HashMap<String, String>> {
    let ids: Vec<Uuid> = rows
        .iter()
        .filter_map(|row| row.resource_id.as_deref()?.parse().ok())
        .collect();
    let names: Vec<(String, Option<String>)> =
        sqlx::query_as(NAMES).bind(ids).fetch_all(&mut **tx).await?;
    Ok(names
        .into_iter()
        .filter_map(|(id, name)| Some((id, name?)))
        .collect())
}

fn filtered(filter: &Filter) -> Result<QueryBuilder<Postgres>> {
    let mut query = QueryBuilder::new(SELECT);
    if let Some(actor) = &filter.actor_id {
        query
            .push(" and audit_logs.actor_id = ")
            .push_bind(actor.clone());
    }
    if let Some(action) = &filter.action {
        match action.strip_suffix('*') {
            Some(prefix) => query
                .push(" and starts_with(audit_logs.action, ")
                .push_bind(prefix.to_owned())
                .push(")"),
            None => query
                .push(" and audit_logs.action = ")
                .push_bind(action.clone()),
        };
    }
    if let Some(resource) = &filter.resource_id {
        query
            .push(" and audit_logs.resource_id = ")
            .push_bind(resource.clone());
    }
    let (from, to) = range::window(filter.from.as_deref(), filter.to.as_deref())?;
    if let Some(from) = from {
        query.push(" and audit_logs.created_at >= ").push_bind(from);
    }
    if let Some(to) = to {
        query.push(" and audit_logs.created_at < ").push_bind(to);
    }
    Ok(query)
}

async fn load(
    app: &App,
    principal: &Principal,
    query: &mut QueryBuilder<Postgres>,
) -> Result<Vec<AuditLog>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<Row> = query.build_query_as().fetch_all(&mut *tx).await?;
    let resources = resource_names(&mut tx, &rows).await?;
    tx.commit().await?;
    let actors = rows
        .iter()
        .filter(|row| row.key_name.is_none())
        .map(|row| row.actor_id.as_str());
    let members = rows
        .iter()
        .filter(|row| resource_type(&row.action) == "member")
        .filter_map(|row| row.resource_id.as_deref());
    let people: Vec<Uuid> = actors
        .chain(members)
        .filter_map(|id| id.parse().ok())
        .collect();
    let names: HashMap<String, String> =
        sqlx::query_as("select id::text, name from users where id = any($1)")
            .bind(people)
            .fetch_all(&app.db)
            .await?
            .into_iter()
            .collect();
    Ok(rows
        .into_iter()
        .map(|row| {
            let person = names.get(&row.actor_id).cloned();
            let (kind, name) = match (row.key_name, person) {
                (Some(key), _) => ("api_key", Some(key)),
                (None, Some(person)) => ("person", Some(person)),
                (None, None) => ("system", None),
            };
            let resource = row.resource_id.clone().map(|id| {
                let name = resources.get(&id).or_else(|| names.get(&id)).cloned();
                let named = || row.metadata["name"].as_str().map(str::to_owned);
                Resource {
                    r#type: resource_type(&row.action).to_owned(),
                    name: name.or_else(named),
                    id,
                }
            });
            AuditLog {
                object: "audit_log",
                id: row.id,
                created_at: row.created_at,
                action: row.action,
                actor: Actor {
                    r#type: kind,
                    id: row.actor_id,
                    name,
                },
                resource_id: row.resource_id,
                resource,
                metadata: row.metadata,
            }
        })
        .collect())
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(filter): Params<Filter>,
) -> Result<Json<Listing<AuditLog>>> {
    let page = Page::try_from(PageQuery {
        limit: filter.limit,
        after: filter.after,
        before: filter.before,
    })?;
    let mut query = filtered(&filter)?;
    page.push(&mut query, "audit_logs");
    let rows = load(&app, &principal, &mut query).await?;
    Ok(Json(page.finish(rows)))
}

fn cell(value: String) -> String {
    if value.trim_start().starts_with(['=', '+', '-', '@']) {
        return format!("'{value}");
    }
    value
}

fn spreadsheet(logs: Vec<AuditLog>) -> anyhow::Result<Vec<u8>> {
    let mut writer = csv::Writer::from_writer(Vec::new());
    writer.write_record(EXPORT_COLUMNS)?;
    for log in logs {
        let (resource_type, resource_name) = log
            .resource
            .map(|resource| (resource.r#type, resource.name))
            .unwrap_or_default();
        let fields = [
            log.id.to_string(),
            log.created_at.to_rfc3339(),
            log.action,
            log.actor.r#type.to_owned(),
            log.actor.id,
            log.actor.name.unwrap_or_default(),
            resource_type,
            log.resource_id.unwrap_or_default(),
            resource_name.unwrap_or_default(),
            log.metadata.to_string(),
        ];
        writer.write_record(fields.map(cell))?;
    }
    Ok(writer.into_inner()?)
}

async fn export(
    State(app): State<App>,
    principal: Principal,
    Params(filter): Params<Filter>,
) -> Result<Response> {
    let mut query = filtered(&filter)?;
    query
        .push(" order by audit_logs.created_at desc, audit_logs.id desc limit ")
        .push_bind(MAX_EXPORT + 1);
    let logs = load(&app, &principal, &mut query).await?;
    if logs.len() as i64 > MAX_EXPORT {
        return Err(ApiError::validation(format!(
            "The export can hold at most {MAX_EXPORT} entries."
        ))
        .hint("Choose a shorter period with `from` and `to`."));
    }
    Ok((
        [
            (header::CONTENT_TYPE, "text/csv; charset=utf-8"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"audit-logs.csv\"",
            ),
        ],
        spreadsheet(logs)?,
    )
        .into_response())
}
