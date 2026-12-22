use crate::{
    audit,
    cancel::cancel_runs,
    checks, flare_format,
    graph::{Connection, Graph, StepInput},
    settings::Settings,
    step::{Action, Step},
    store::{self, Automation, COLUMNS, Status},
    uses::Uses,
    webhook,
};
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Body, Id, Listing, Page, Params, Principal, Result, auth::Role,
    crypto::random_bytes, db::Tx, page::PageQuery,
};
use flare_delivery::policy::lock_policy;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::QueryBuilder;
use uuid::Uuid;

const MAX_NAME: usize = 255;

pub fn router() -> Router<App> {
    Router::new()
        .route("/automations", post(create).get(list))
        .route(
            "/automations/{id}",
            get(retrieve).patch(update).delete(remove),
        )
        .route("/automations/{id}/duplicate", post(duplicate))
        .route("/automations/{id}/stop", post(stop))
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Switch {
    Enabled,
    Disabled,
}

#[derive(Deserialize)]
struct CreateInput {
    name: String,
    status: Option<Switch>,
    steps: Vec<StepInput>,
    connections: Vec<Connection>,
    #[serde(default)]
    settings: Settings,
}

#[derive(Deserialize)]
struct UpdateInput {
    name: Option<String>,
    status: Option<Switch>,
    steps: Option<Vec<StepInput>>,
    connections: Option<Vec<Connection>>,
    settings: Option<Settings>,
}

fn check_name(name: &str) -> Result<()> {
    let length = name.trim().chars().count();
    if (1..=MAX_NAME).contains(&length) && !name.contains(char::is_control) {
        return Ok(());
    }
    Err(ApiError::validation(format!(
        "The `name` must have between 1 and {MAX_NAME} printable characters."
    )))
}

fn identifier(name: &str) -> String {
    let slug: String = name
        .to_ascii_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    let slug = slug.trim_start_matches(|c: char| !c.is_ascii_lowercase());
    let slug: String = slug.chars().take(60).collect();
    let unique: String = random_bytes::<5>()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    match slug.trim_end_matches('-') {
        "" => format!("automation-{unique}"),
        slug => format!("{slug}-{unique}"),
    }
}

fn calls_webhooks(graph: &Graph) -> bool {
    graph
        .steps
        .iter()
        .any(|step| matches!(step.action, Action::Webhook(_)))
}

fn named(id: Uuid) -> Value {
    json!({"object": "automation", "id": id})
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(input): Body<CreateInput>,
) -> Result<Response> {
    check_name(&input.name)?;
    input.settings.check()?;
    let graph = Graph::parse(input.steps, input.connections)?;
    checks::webhook_urls(&app, &graph).await?;
    let enabled = input.status == Some(Switch::Enabled);
    let mut tx = app.tenant(principal.tenant).await?;
    let pins = checks::resources(&mut tx, &graph).await?;
    if enabled {
        checks::ready(&app, &mut tx, &principal, &graph).await?;
    }
    let id: Uuid = sqlx::query_scalar(
        "insert into automations(org_id, environment_id, identifier, name, definition, graph, settings, enabled)
         values ($1, $2, $3, $4, $5, $6, $7, $8) returning id",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(identifier(&input.name))
    .bind(&input.name)
    .bind(flare_format::write(&graph, &pins))
    .bind(store::write_graph(&graph, 1))
    .bind(json!(input.settings))
    .bind(enabled)
    .fetch_one(&mut *tx)
    .await?;
    audit::record(&mut tx, &principal, "automation.created", id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(named(id))).into_response())
}

#[derive(Serialize)]
struct Summary {
    id: Uuid,
    name: String,
    status: Status,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl From<Automation> for Summary {
    fn from(row: Automation) -> Self {
        Self {
            id: row.id,
            name: row.name,
            status: row.status,
            created_at: row.created_at,
            updated_at: row.updated_at,
        }
    }
}

#[derive(Serialize)]
struct Detail {
    object: &'static str,
    #[serde(flatten)]
    summary: Summary,
    steps: Vec<Step>,
    connections: Vec<Connection>,
    settings: Settings,
    revision: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    signing_secret: Option<String>,
}

#[derive(Deserialize)]
struct Filter {
    status: Option<Status>,
    limit: Option<i64>,
    after: Option<Uuid>,
    before: Option<Uuid>,
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(filter): Params<Filter>,
    Params(uses): Params<Uses>,
) -> Result<Json<Listing<Summary>>> {
    let page = Page::try_from(PageQuery {
        limit: filter.limit,
        after: filter.after,
        before: filter.before,
    })?;
    let mut query = QueryBuilder::new("select * from (");
    query.push(COLUMNS).push(") automations where true");
    if let Some(status) = filter.status {
        query.push(" and automations.status = ").push_bind(status);
    }
    uses.push(&mut query);
    page.push(&mut query, "automations");
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<Automation> = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(page.finish(rows).map(Summary::from)))
}

async fn retrieve(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Detail>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let automation = store::find(&mut tx, id).await?;
    tx.commit().await?;
    let graph = automation.graph()?;
    let signing_secret = (principal.role != Role::Viewer && calls_webhooks(&graph))
        .then(|| webhook::signing_secret(&app, id));
    Ok(Json(Detail {
        object: "automation",
        steps: graph.steps,
        connections: graph.connections,
        settings: automation.settings()?,
        revision: automation.revision,
        signing_secret,
        summary: automation.into(),
    }))
}

async fn update(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(input): Body<UpdateInput>,
) -> Result<Json<Value>> {
    let UpdateInput {
        name,
        status,
        steps,
        connections,
        settings,
    } = input;
    let graph = match (steps, connections) {
        (Some(steps), Some(connections)) => Some(Graph::parse(steps, connections)?),
        (None, None) => None,
        _ => {
            return Err(ApiError::validation(
                "The `steps` and `connections` must be provided together.",
            ));
        }
    };
    if name.is_none() && status.is_none() && settings.is_none() && graph.is_none() {
        return Err(ApiError::validation(
            "Provide at least one of `name`, `status`, `settings`, or `steps` and `connections`.",
        ));
    }
    if let Some(name) = &name {
        check_name(name)?;
    }
    if let Some(settings) = &settings {
        settings.check()?;
    }
    if let Some(graph) = &graph {
        checks::webhook_urls(&app, graph).await?;
    }
    let mut tx = app.tenant(principal.tenant).await?;
    lock_policy(&mut tx, principal.tenant).await?;
    let automation = store::find_for_update(&mut tx, id).await?;
    if graph.is_some() && automation.status == Status::Enabled {
        return Err(ApiError::validation(
            "The steps of an enabled automation can't be changed.",
        )
        .hint("Disable it first, which cancels its runs in progress, or duplicate it and edit the copy."));
    }
    sqlx::query(
        "update automations set name = coalesce($2, name), settings = coalesce($3, settings),
            revision = revision + ($3 is not null)::integer, updated_at = now() where id = $1",
    )
    .bind(id)
    .bind(name)
    .bind(settings.map(|settings| json!(settings)))
    .execute(&mut *tx)
    .await?;
    if let Some(graph) = &graph {
        save_graph(&mut tx, id, graph, true).await?;
    }
    match status {
        Some(Switch::Enabled) if automation.status != Status::Enabled => {
            let graph = graph.map_or_else(|| automation.graph(), Ok)?;
            enable(&app, &mut tx, &principal, id, &graph).await?;
        }
        Some(Switch::Disabled) => disable(&mut tx, &principal, id, false).await?,
        _ => {}
    }
    audit::record(&mut tx, &principal, "automation.updated", id).await?;
    tx.commit().await?;
    Ok(Json(named(id)))
}

async fn enable(
    app: &App,
    tx: &mut Tx,
    principal: &Principal,
    id: Uuid,
    graph: &Graph,
) -> Result<()> {
    save_graph(tx, id, graph, false).await?;
    checks::ready(app, tx, principal, graph).await?;
    sqlx::query("update automations set enabled = true, draining = false where id = $1")
        .bind(id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

async fn save_graph(tx: &mut Tx, id: Uuid, graph: &Graph, changed: bool) -> Result<()> {
    let pins = checks::resources(tx, graph).await?;
    let revision: i32 = sqlx::query_scalar(
        "update automations set revision = revision + $2 where id = $1 returning revision",
    )
    .bind(id)
    .bind(i32::from(changed))
    .fetch_one(&mut **tx)
    .await?;
    sqlx::query("update automations set graph = null where id = $1")
        .bind(id)
        .execute(&mut **tx)
        .await?;
    sqlx::query(
        "update automations set definition = $2, graph = $3, updated_at = now() where id = $1",
    )
    .bind(id)
    .bind(flare_format::write(graph, &pins))
    .bind(store::write_graph(graph, revision))
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn disable(tx: &mut Tx, principal: &Principal, id: Uuid, drain: bool) -> Result<()> {
    sqlx::query(
        "update automations set draining = $2 and (draining or enabled), enabled = false, updated_at = now() where id = $1",
    )
    .bind(id)
    .bind(drain)
    .execute(&mut **tx)
    .await?;
    if !drain {
        let runs = active_runs(tx, id).await?;
        cancel_runs(tx, principal.tenant, &runs).await?;
    }
    Ok(())
}

async fn active_runs(tx: &mut Tx, id: Uuid) -> sqlx::Result<Vec<Uuid>> {
    sqlx::query_scalar(
        "select id from automation_runs where automation_id = $1 and status in ('queued', 'waiting')",
    )
    .bind(id)
    .fetch_all(&mut **tx)
    .await
}

async fn stop(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(input): Body<Map<String, Value>>,
) -> Result<Json<Value>> {
    let drain = match input.get("drain") {
        None => false,
        Some(Value::Bool(drain)) => *drain,
        Some(_) => {
            return Err(ApiError::validation(
                "The `drain` field must be a `boolean`.",
            ));
        }
    };
    let mut tx = app.tenant(principal.tenant).await?;
    lock_policy(&mut tx, principal.tenant).await?;
    let before = store::find_for_update(&mut tx, id).await?;
    if !drain || before.status == Status::Enabled {
        disable(&mut tx, &principal, id, drain).await?;
        audit::record(&mut tx, &principal, "automation.stopped", id).await?;
    }
    let status = store::find(&mut tx, id).await?.status;
    tx.commit().await?;
    Ok(Json(
        json!({"object": "automation", "id": id, "status": status}),
    ))
}

async fn duplicate(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Response> {
    let mut tx = app.tenant(principal.tenant).await?;
    let original = store::find(&mut tx, id).await?;
    let name: String = original.name.chars().take(MAX_NAME - 7).collect();
    let name = format!("{name} (Copy)");
    let copy: Uuid = sqlx::query_scalar(
        "insert into automations(org_id, environment_id, identifier, name, definition, graph, settings)
         select org_id, environment_id, $2, $3, definition, graph, settings from automations where id = $1
         returning id",
    )
    .bind(id)
    .bind(identifier(&name))
    .bind(&name)
    .fetch_one(&mut *tx)
    .await?;
    audit::record(&mut tx, &principal, "automation.duplicated", copy).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(named(copy))).into_response())
}

async fn remove(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    lock_policy(&mut tx, principal.tenant).await?;
    store::find_for_update(&mut tx, id).await?;
    disable(&mut tx, &principal, id, false).await?;
    for statement in [
        "update messages set automation_run_id = null where automation_run_id in (select id from automation_runs where automation_id = $1)",
        "delete from automation_steps where run_id in (select id from automation_runs where automation_id = $1)",
        "delete from automation_runs where automation_id = $1",
        "delete from automations where id = $1",
    ] {
        sqlx::query(statement).bind(id).execute(&mut *tx).await?;
    }
    audit::record(&mut tx, &principal, "automation.deleted", id).await?;
    tx.commit().await?;
    let mut body = named(id);
    body["deleted"] = true.into();
    Ok(Json(body))
}
