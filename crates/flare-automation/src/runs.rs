use crate::{
    audit,
    cancel::cancel_runs,
    graph::Graph,
    step::Action,
    store::{self, Status, read_graph},
};
use axum::{
    Json, Router,
    extract::{FromRequestParts, Path, State},
    http::request::Parts,
    routing::{get, post},
};
use chrono::{DateTime, TimeDelta, Utc};
use flare_core::{
    ApiError, App, Id, Listing, Page, Params, Principal, Result, db::Tx, input::pattern,
    page::PageQuery,
};
use flare_delivery::policy::lock_policy;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::QueryBuilder;
use std::collections::HashMap;
use uuid::Uuid;

const RETRY_DAYS: i64 = 30;
const SELECT: &str = "select automation_runs.id, automation_runs.status, automation_runs.status_reason,
    automation_runs.created_at, automation_runs.finished_at, automation_runs.contact_id, contacts.email,
    automation_runs.current_step, automation_runs.next_step_at, automation_runs.error
    from automation_runs join contacts on contacts.id = automation_runs.contact_id
    where automation_runs.automation_id = ";

pub fn router() -> Router<App> {
    Router::new()
        .route("/automations/{id}/runs", get(list))
        .route("/automations/{id}/runs/{run_id}", get(retrieve))
        .route("/automations/{id}/runs/{run_id}/cancel", post(cancel))
        .route("/automations/{id}/runs/{run_id}/retry", post(retry))
}

fn public_status(status: &str) -> &str {
    match status {
        "queued" | "waiting" => "running",
        "canceled" => "cancelled",
        other => other,
    }
}

fn stored_statuses(filter: &str) -> Result<Vec<String>> {
    let mut found = Vec::new();
    for status in filter.split(',').map(str::trim) {
        let stored: &[&str] = match status {
            "running" => &["queued", "waiting"],
            "completed" => &["completed"],
            "failed" => &["failed"],
            "cancelled" => &["canceled"],
            "skipped" => &["skipped"],
            "quota_exceeded" => &[],
            _ => {
                return Err(ApiError::validation(
                    "The `status` must be a comma-separated list of `running`, `completed`, `failed`, `cancelled`, `quota_exceeded` and `skipped`.",
                ));
            }
        };
        found.extend(stored.iter().map(|status| (*status).to_owned()));
    }
    Ok(found)
}

#[derive(sqlx::FromRow)]
struct Row {
    id: Uuid,
    status: String,
    status_reason: Option<String>,
    created_at: DateTime<Utc>,
    finished_at: Option<DateTime<Utc>>,
    contact_id: Uuid,
    email: String,
    current_step: Option<String>,
    next_step_at: DateTime<Utc>,
    error: Option<String>,
}

impl Row {
    fn is_active(&self) -> bool {
        matches!(self.status.as_str(), "queued" | "waiting")
    }
}

#[derive(Serialize)]
struct Contact {
    id: Uuid,
    email: String,
}

#[derive(Serialize)]
struct Summary {
    id: Uuid,
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    status_reason: Option<String>,
    started_at: DateTime<Utc>,
    completed_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
    contact: Contact,
    current_step: Option<String>,
    next_step_at: Option<DateTime<Utc>>,
    error: Option<String>,
}

impl From<Row> for Summary {
    fn from(row: Row) -> Self {
        let explained = matches!(row.status.as_str(), "failed" | "skipped");
        Self {
            next_step_at: row.is_active().then_some(row.next_step_at),
            id: row.id,
            status: public_status(&row.status).to_owned(),
            status_reason: row
                .status_reason
                .or_else(|| explained.then(|| "unknown".to_owned())),
            started_at: row.created_at,
            completed_at: row.finished_at,
            created_at: row.created_at,
            contact: Contact {
                id: row.contact_id,
                email: row.email,
            },
            current_step: row.current_step,
            error: row.error,
        }
    }
}

#[derive(Deserialize)]
struct Filter {
    status: Option<String>,
    q: Option<String>,
    contact_id: Option<Uuid>,
    limit: Option<i64>,
    after: Option<Uuid>,
    before: Option<Uuid>,
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Params(filter): Params<Filter>,
) -> Result<Json<Listing<Summary>>> {
    let page = Page::try_from(PageQuery {
        limit: filter.limit,
        after: filter.after,
        before: filter.before,
    })?;
    let mut query = QueryBuilder::new(SELECT);
    query.push_bind(id);
    if let Some(status) = &filter.status {
        query
            .push(" and automation_runs.status = any(")
            .push_bind(stored_statuses(status)?)
            .push(")");
    }
    if let Some(text) = filter.q.as_deref().map(str::trim).filter(|q| !q.is_empty()) {
        query
            .push(" and contacts.email ilike ")
            .push_bind(pattern(text));
    }
    if let Some(contact) = filter.contact_id {
        query
            .push(" and automation_runs.contact_id = ")
            .push_bind(contact);
    }
    page.push(&mut query, "automation_runs");
    let mut tx = app.tenant(principal.tenant).await?;
    store::find(&mut tx, id).await?;
    let rows: Vec<Row> = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(page.finish(rows).map(Summary::from)))
}

#[derive(sqlx::FromRow)]
struct Detail {
    event_id: Uuid,
    event_name: String,
    payload: Value,
    definition: Value,
    graph: Option<Value>,
    revision: i32,
    retry_of: Option<Uuid>,
    #[sqlx(flatten)]
    row: Row,
}

struct RunPath(Uuid, Uuid);

impl<S: Send + Sync> FromRequestParts<S> for RunPath {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self> {
        Path::<(Uuid, Uuid)>::from_request_parts(parts, state)
            .await
            .map(|Path((id, run_id))| Self(id, run_id))
            .map_err(|_| ApiError::validation("The automation and run ids must be valid UUIDs."))
    }
}

async fn find(tx: &mut Tx, id: Uuid, run_id: Uuid) -> Result<Detail> {
    store::find(tx, id).await?;
    sqlx::query_as(
        "select r.id, r.status, r.status_reason, r.created_at, r.finished_at, r.contact_id, c.email, r.event_id,
            e.name as event_name, e.data as payload, r.definition, r.graph, r.revision, r.current_step, r.error,
            r.retry_of, r.next_step_at
         from automation_runs r join contacts c on c.id = r.contact_id join automation_events e on e.id = r.event_id
         where r.automation_id = $1 and r.id = $2",
    )
    .bind(id)
    .bind(run_id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| ApiError::not_found("Automation run"))
}

#[derive(sqlx::FromRow)]
struct StepRow {
    step_id: String,
    status: String,
    started_at: DateTime<Utc>,
    finished_at: Option<DateTime<Utc>>,
    wake_at: Option<DateTime<Utc>>,
    message_id: Option<Uuid>,
    output: Option<Value>,
    error: Option<String>,
    error_code: Option<String>,
}

async fn retrieve(
    State(app): State<App>,
    principal: Principal,
    RunPath(id, run_id): RunPath,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let run = find(&mut tx, id, run_id).await?;
    let rows: Vec<StepRow> = sqlx::query_as(
        "select step_id, status, started_at, finished_at, wake_at, message_id, output, error, error_code
         from automation_steps where run_id = $1",
    )
    .bind(run_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let graph = read_graph(run.graph.as_ref(), &run.definition)?;
    let steps = describe_steps(&graph, &run, rows);
    let mut body = json!({
        "object": "automation_run",
        "event": {"id": run.event_id, "name": run.event_name, "payload": run.payload},
        "revision": run.revision,
        "retry_of": run.retry_of,
        "steps": steps,
    });
    let summary = serde_json::to_value(Summary::from(run.row))?;
    if let (Some(body), Value::Object(summary)) = (body.as_object_mut(), summary) {
        body.extend(summary);
    }
    Ok(Json(body))
}

fn describe_steps(graph: &Graph, run: &Detail, rows: Vec<StepRow>) -> Vec<Value> {
    let mut rows: HashMap<String, StepRow> = rows
        .into_iter()
        .map(|row| (row.step_id.clone(), row))
        .collect();
    let active = run.row.is_active();
    let current = run.row.current_step.as_deref().filter(|_| active);
    let ahead = current.map(|key| graph.reachable(key)).unwrap_or_default();
    graph
        .in_order()
        .into_iter()
        .map(|step| {
            let mut body = json!({"key": step.key, "type": step.action.kind()});
            if let Some(name) = &step.name {
                body["name"] = json!(name);
            }
            let detail = match rows.remove(&step.key) {
                _ if matches!(step.action, Action::Trigger(_)) => json!({
                    "status": "completed", "started_at": run.row.created_at, "completed_at": run.row.created_at,
                    "output": null, "error": null, "created_at": run.row.created_at,
                }),
                Some(row) => describe_row(row),
                None => {
                    let status = if current == Some(step.key.as_str()) {
                        "running"
                    } else if ahead.contains(step.key.as_str()) {
                        "pending"
                    } else {
                        "skipped"
                    };
                    json!({
                        "status": status, "started_at": null, "completed_at": null,
                        "output": null, "error": null, "created_at": run.row.created_at,
                    })
                }
            };
            if let (Some(body), Value::Object(detail)) = (body.as_object_mut(), detail) {
                body.extend(detail);
            }
            body
        })
        .collect()
}

fn describe_row(row: StepRow) -> Value {
    let status = match row.status.as_str() {
        "canceled" => "skipped",
        status => status,
    };
    let error = row.error.map(|message| {
        json!({"code": row.error_code.as_deref().unwrap_or("unknown"), "message": message})
    });
    let output = row
        .output
        .or_else(|| row.message_id.map(|id| json!({"email_id": id})));
    let mut body = json!({
        "status": status,
        "started_at": row.started_at,
        "completed_at": row.finished_at,
        "output": output,
        "error": error,
        "created_at": row.started_at,
    });
    if status == "waiting" {
        body["resumes_at"] = json!(row.wake_at);
    }
    body
}

async fn cancel(
    State(app): State<App>,
    principal: Principal,
    RunPath(id, run_id): RunPath,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    lock_policy(&mut tx, principal.tenant).await?;
    find(&mut tx, id, run_id).await?;
    if cancel_runs(&mut tx, principal.tenant, &[run_id]).await? > 0 {
        audit::record(&mut tx, &principal, "automation_run.canceled", run_id).await?;
    }
    let status = find(&mut tx, id, run_id).await?.row.status;
    if status != "canceled" {
        return Err(ApiError::validation(format!(
            "This run is already {} and can't be cancelled.",
            public_status(&status)
        )));
    }
    tx.commit().await?;
    Ok(Json(
        json!({"object": "automation_run", "id": run_id, "status": "cancelled"}),
    ))
}

fn check_retry(run: &Detail, retried: bool, sent: bool) -> Result<()> {
    let refuse = |message: &str| Err(ApiError::validation(message));
    match (run.row.status.as_str(), run.row.status_reason.as_deref()) {
        ("queued" | "waiting", _) => return refuse("This run is already running."),
        ("failed", Some("internal_error" | "webhook_failed")) => {}
        ("failed", Some(_)) => {
            return refuse("Only runs that failed because of a temporary problem can be retried.");
        }
        _ => return refuse("This run can't be retried."),
    }
    let oldest = Utc::now() - TimeDelta::days(RETRY_DAYS);
    if run.row.finished_at.is_none_or(|finished| finished < oldest) {
        return refuse("Runs that failed more than 30 days ago can't be retried.");
    }
    if retried {
        return refuse("This run was already retried.");
    }
    if sent {
        return refuse("This run already sent an email, so it can't be retried.");
    }
    Ok(())
}

async fn retry(
    State(app): State<App>,
    principal: Principal,
    RunPath(id, run_id): RunPath,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let automation = store::find_for_update(&mut tx, id).await?;
    let run = find(&mut tx, id, run_id).await?;
    let (retried, sent): (bool, bool) = sqlx::query_as(
        "select exists(select 1 from automation_runs where retry_of = $1),
            exists(select 1 from messages where automation_run_id = $1)",
    )
    .bind(run_id)
    .fetch_one(&mut *tx)
    .await?;
    check_retry(&run, retried, sent)?;
    if automation.status != Status::Enabled {
        return Err(ApiError::validation(
            "Enable the automation to retry this run.",
        ));
    }
    let graph = automation.graph()?;
    if graph
        .trigger()
        .is_none_or(|(_, name)| name != run.event_name)
    {
        return Err(ApiError::validation(
            "The automation's trigger changed since this run, so it can't be retried.",
        ));
    }
    let new_id: Uuid = sqlx::query_scalar(
        "with event as (
            insert into automation_events(org_id, environment_id, contact_id, name, external_id, data, created_at,
                dispatched_at, caused_by_run_id)
            select org_id, environment_id, contact_id, name, 'retry:' || $1::uuid::text, data, created_at, now(), caused_by_run_id
            from automation_events where id = $2 returning id, contact_id
         )
         insert into automation_runs(org_id, environment_id, automation_id, contact_id, event_id, definition, graph,
            settings, revision, current_step, retry_of)
         select a.org_id, a.environment_id, a.id, event.contact_id, event.id, a.definition, $4, a.settings, a.revision, $5, $1::uuid
         from automations a, event where a.id = $3 returning id",
    )
    .bind(run_id)
    .bind(run.event_id)
    .bind(id)
    .bind(store::write_graph(&graph, automation.revision))
    .bind(graph.first_step())
    .fetch_one(&mut *tx)
    .await?;
    audit::record(&mut tx, &principal, "automation_run.retried", run_id).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok(Json(json!({"object": "automation_run", "id": new_id})))
}
