use crate::{
    audit,
    execution::{self, object},
    health,
    model::{Channel, Step, StepKind, Workflow},
    workflows,
};
use axum::{
    Json, Router,
    extract::{FromRequestParts, Path, State},
    http::request::Parts,
    routing::{get, post},
};
use chrono::{DateTime, TimeDelta, Utc};
use flare_core::{
    ApiError, App, Listing, Page, Params, Principal, Result, db::Tx, outbox, page::PageQuery,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{Postgres, QueryBuilder, types};
use std::collections::HashMap;
use uuid::Uuid;

pub const RETRY_DAYS: i64 = 30;
const SELECT: &str =
    "select workflow_executions.id, workflow_executions.run_id, workflow_executions.workflow_id,
        workflow_executions.subscriber_id, workflow_executions.status, workflow_executions.status_reason,
        workflow_executions.step_index, workflow_executions.next_step_at, workflow_executions.merged_into,
        workflow_executions.error, workflow_executions.created_at, workflow_executions.updated_at,
        workflow_executions.finished_at, r.transaction_id, r.parent_transaction_id, r.definition,
        r.payload - 'to' as payload
     from workflow_executions join workflow_runs r on r.id = workflow_executions.run_id where ";

pub fn router() -> Router<App> {
    Router::new()
        .route("/workflows/runs", get(list_all))
        .route("/workflows/health", get(health::list))
        .route("/workflows/{id}/runs", get(list))
        .route("/workflows/{id}/runs/{run_id}", get(retrieve))
        .route("/workflows/{id}/runs/{run_id}/cancel", post(cancel))
        .route("/workflows/{id}/runs/{run_id}/retry", post(retry))
}

#[derive(sqlx::FromRow)]
pub struct Run {
    pub id: Uuid,
    pub run_id: Uuid,
    pub workflow_id: String,
    pub subscriber_id: String,
    pub status: String,
    pub status_reason: Option<String>,
    pub step_index: i32,
    pub next_step_at: DateTime<Utc>,
    pub merged_into: Option<Uuid>,
    pub error: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub finished_at: Option<DateTime<Utc>>,
    pub transaction_id: String,
    pub parent_transaction_id: String,
    pub definition: types::Json<Workflow>,
    pub payload: Value,
}

#[derive(Clone, sqlx::FromRow)]
pub struct StepRow {
    execution_id: Uuid,
    step_id: String,
    pub status: String,
    pub started_at: DateTime<Utc>,
    pub wake_at: Option<DateTime<Utc>>,
    pub finished_at: Option<DateTime<Utc>>,
    pub message_id: Option<Uuid>,
    pub output: Option<Value>,
    pub error: Option<String>,
    pub error_code: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum StepState {
    Pending,
    Running,
    Waiting,
    Completed,
    Failed,
    Merged,
    Skipped,
    Canceled,
}

pub struct StepView<'a> {
    pub step: &'a Step,
    pub state: StepState,
    pub row: Option<StepRow>,
}

impl Run {
    pub fn is_active(&self) -> bool {
        matches!(self.status.as_str(), "queued" | "waiting")
    }

    pub fn steps(&self, rows: &[StepRow]) -> Vec<StepView<'_>> {
        let rows: HashMap<&str, &StepRow> = rows
            .iter()
            .filter(|row| row.execution_id == self.id)
            .map(|row| (row.step_id.as_str(), row))
            .collect();
        let active = self.is_active();
        let current = usize::try_from(self.step_index).unwrap_or(0);
        self.definition
            .steps
            .iter()
            .enumerate()
            .map(|(index, step)| {
                let row = rows.get(step.step_id.as_str()).map(|row| (*row).clone());
                let state = match row.as_ref().map(|row| row.status.as_str()) {
                    Some("running") => StepState::Running,
                    Some("waiting") => StepState::Waiting,
                    Some("completed") => StepState::Completed,
                    Some("failed") if active && index >= current => StepState::Pending,
                    Some("failed") => StepState::Failed,
                    Some("merged") => StepState::Merged,
                    Some("canceled") => StepState::Canceled,
                    Some(_) => StepState::Skipped,
                    None if active => StepState::Pending,
                    None if self.status == "canceled" => StepState::Canceled,
                    None => StepState::Skipped,
                };
                StepView { step, state, row }
            })
            .collect()
    }
}

pub async fn of_trigger(tx: &mut Tx, run_id: Uuid, limit: i64) -> sqlx::Result<Vec<Run>> {
    QueryBuilder::<Postgres>::new(SELECT)
        .push("workflow_executions.run_id = ")
        .push_bind(run_id)
        .push(" order by workflow_executions.created_at, workflow_executions.id limit ")
        .push_bind(limit)
        .build_query_as()
        .fetch_all(&mut **tx)
        .await
}

pub async fn step_rows(tx: &mut Tx, ids: &[Uuid]) -> sqlx::Result<Vec<StepRow>> {
    sqlx::query_as(
        "select execution_id, step_id, status, started_at, wake_at, finished_at, message_id, output, error, error_code
         from workflow_execution_steps where execution_id = any($1) order by ordinal",
    )
    .bind(ids)
    .fetch_all(&mut **tx)
    .await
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
            _ => {
                return Err(ApiError::validation(
                    "The `status` must be a comma-separated list of `running`, `completed`, `failed` and `cancelled`.",
                ));
            }
        };
        found.extend(stored.iter().map(|status| (*status).to_owned()));
    }
    Ok(found)
}

pub async fn of_subscriber(
    tx: &mut Tx,
    id: &str,
    status: Option<&str>,
    page: Page,
) -> Result<Listing<Value>> {
    let mut query = QueryBuilder::new(SELECT);
    query
        .push("workflow_executions.subscriber_id = ")
        .push_bind(id);
    if let Some(status) = status {
        query
            .push(" and workflow_executions.status = any(")
            .push_bind(stored_statuses(status)?)
            .push(")");
    }
    page.push(&mut query, "workflow_executions");
    let runs: Vec<Run> = query.build_query_as().fetch_all(&mut **tx).await?;
    Ok(page.finish(runs).map(|run| summary(&run)))
}

fn summary(run: &Run) -> Value {
    json!({
        "object": "workflow_run",
        "id": run.id,
        "workflow_id": run.workflow_id,
        "subscriber_id": run.subscriber_id,
        "transaction_id": run.parent_transaction_id,
        "status": public_status(&run.status),
        "status_reason": run.status_reason,
        "error": run.error,
        "next_step_at": run.is_active().then_some(run.next_step_at),
        "created_at": run.created_at,
        "completed_at": run.finished_at,
    })
}

fn describe_step(view: StepView<'_>) -> Value {
    let status = match view.state {
        StepState::Pending => "pending",
        StepState::Running => "running",
        StepState::Waiting => "waiting",
        StepState::Completed => "completed",
        StepState::Failed => "failed",
        StepState::Merged => "merged",
        StepState::Skipped => "skipped",
        StepState::Canceled => "cancelled",
    };
    let row = view.row.as_ref();
    let error = row.and_then(|row| {
        let message = row.error.as_ref()?;
        Some(json!({"code": row.error_code.as_deref().unwrap_or("unknown"), "message": message}))
    });
    let mut body = json!({
        "id": view.step.step_id,
        "name": view.step.name,
        "type": view.step.kind,
        "status": status,
        "started_at": row.map(|row| row.started_at),
        "completed_at": row.and_then(|row| row.finished_at),
        "output": row.and_then(|row| row.output.clone()),
        "error": error,
    });
    if view.step.kind == StepKind::Email {
        body["email_id"] = json!(row.and_then(|row| row.message_id));
    }
    if view.state == StepState::Waiting {
        body["resumes_at"] = json!(row.and_then(|row| row.wake_at));
    }
    body
}

#[derive(Deserialize)]
struct Filter {
    workflow_id: Option<String>,
    channel: Option<Channel>,
    status: Option<String>,
    subscriber_id: Option<String>,
    transaction_id: Option<String>,
    topic: Option<String>,
    integration: Option<String>,
    limit: Option<i64>,
    after: Option<Uuid>,
    before: Option<Uuid>,
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Path(id): Path<String>,
    Params(filter): Params<Filter>,
) -> Result<Json<Listing<Value>>> {
    let mut tx = app.tenant(principal.tenant).await?;
    workflows::find(&mut tx, &id).await?;
    let filter = Filter {
        workflow_id: Some(id),
        ..filter
    };
    matching(&mut tx, filter).await.map(Json)
}

async fn list_all(
    State(app): State<App>,
    principal: Principal,
    Params(filter): Params<Filter>,
) -> Result<Json<Listing<Value>>> {
    let mut tx = app.tenant(principal.tenant).await?;
    matching(&mut tx, filter).await.map(Json)
}

async fn matching(tx: &mut Tx, filter: Filter) -> Result<Listing<Value>> {
    let page = Page::try_from(PageQuery {
        limit: filter.limit,
        after: filter.after,
        before: filter.before,
    })?;
    let mut query = QueryBuilder::new(SELECT);
    query.push("true");
    if let Some(workflow) = &filter.workflow_id {
        query
            .push(" and workflow_executions.workflow_id = ")
            .push_bind(workflow);
    }
    if let Some(channel) = filter.channel {
        query
            .push(" and r.definition -> 'steps' @> ")
            .push_bind(json!([{"type": channel}]));
    }
    if let Some(status) = &filter.status {
        query
            .push(" and workflow_executions.status = any(")
            .push_bind(stored_statuses(status)?)
            .push(")");
    }
    if let Some(subscriber) = &filter.subscriber_id {
        query
            .push(" and workflow_executions.subscriber_id = ")
            .push_bind(subscriber);
    }
    if let Some(transaction) = &filter.transaction_id {
        query
            .push(" and r.parent_transaction_id = ")
            .push_bind(transaction);
    }
    if let Some(topic) = &filter.topic {
        query
            .push(" and r.topics <> '{}' and ")
            .push_bind(topic)
            .push(" = any(r.topics)");
    }
    if let Some(integration) = &filter.integration {
        query
            .push(
                " and workflow_executions.id in (select s.execution_id from workflow_execution_steps s
                    join integrations i on i.id = s.integration_id and i.org_id = s.org_id
                        and i.environment_id = s.environment_id
                    where i.identifier = ",
            )
            .push_bind(integration)
            .push(")");
    }
    page.push(&mut query, "workflow_executions");
    let runs: Vec<Run> = query.build_query_as().fetch_all(&mut **tx).await?;
    Ok(page.finish(runs).map(|run| summary(&run)))
}

struct RunPath(String, Uuid);

impl<S: Send + Sync> FromRequestParts<S> for RunPath {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self> {
        Path::<(String, Uuid)>::from_request_parts(parts, state)
            .await
            .map(|Path((id, run_id))| Self(id, run_id))
            .map_err(|_| ApiError::validation("The run id must be a valid UUID."))
    }
}

async fn find(tx: &mut Tx, id: &str, run_id: Uuid) -> Result<Run> {
    QueryBuilder::<Postgres>::new(SELECT)
        .push("workflow_executions.workflow_id = ")
        .push_bind(id)
        .push(" and workflow_executions.id = ")
        .push_bind(run_id)
        .build_query_as()
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Workflow run"))
}

pub async fn log_of(tx: &mut Tx, trigger: Uuid) -> sqlx::Result<Option<Uuid>> {
    let request: Option<String> =
        sqlx::query_scalar("select request_id from workflow_runs where id = $1")
            .bind(trigger)
            .fetch_optional(&mut **tx)
            .await?
            .flatten();
    let Some(request) = request.and_then(|id| id.parse::<Uuid>().ok()) else {
        return Ok(None);
    };
    sqlx::query_scalar("select id from request_logs where id = $1")
        .bind(request)
        .fetch_optional(&mut **tx)
        .await
}

async fn retrieve(
    State(app): State<App>,
    principal: Principal,
    RunPath(id, run_id): RunPath,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let run = find(&mut tx, &id, run_id).await?;
    let rows = step_rows(&mut tx, &[run.id]).await?;
    let mut payload = object(&run.payload["payload"]);
    payload.remove(crate::content::RESERVED);
    let mut body = summary(&run);
    body["payload"] = Value::Object(payload);
    body["overrides"] = Value::Object(object(&run.payload["overrides"]));
    body["context"] = Value::Object(object(&run.payload["context"]));
    body["merged_into"] = json!(run.merged_into);
    body["trigger_id"] = json!(run.run_id);
    body["log_id"] = json!(log_of(&mut tx, run.run_id).await?);
    body["steps"] = run.steps(&rows).into_iter().map(describe_step).collect();
    Ok(Json(body))
}

async fn cancel(
    State(app): State<App>,
    principal: Principal,
    RunPath(id, run_id): RunPath,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let run = find(&mut tx, &id, run_id).await?;
    if execution::cancel(&mut tx, &[run_id]).await? > 0 {
        audit::record(
            &mut tx,
            &principal,
            "workflow_run.canceled",
            &run_id.to_string(),
        )
        .await?;
        let data = json!({
            "id": run.run_id, "runId": run.id, "workflowId": run.workflow_id, "transactionId": run.transaction_id,
            "subscriberId": run.subscriber_id, "compensation": "confirmed",
        });
        outbox::emit(&mut tx, principal.tenant, "workflow.canceled", data).await?;
    }
    let status = find(&mut tx, &id, run_id).await?.status;
    if status != "canceled" {
        return Err(ApiError::validation(format!(
            "This run is already {} and can't be cancelled.",
            public_status(&status)
        )));
    }
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok(Json(
        json!({"object": "workflow_run", "id": run_id, "status": "cancelled"}),
    ))
}

pub async fn requeue(tx: &mut Tx, id: Uuid) -> sqlx::Result<bool> {
    let requeued = sqlx::query(
        "update workflow_executions e set status = 'queued', status_reason = null, error = null, attempts = 0,
            finished_at = null, next_step_at = now(), updated_at = now(), step_index = coalesce((
                select min(s.ordinal) from workflow_execution_steps s
                where s.execution_id = e.id and s.status = 'failed'), e.step_index)
         where e.id = $1 and e.status = 'failed' and e.finished_at > $2",
    )
    .bind(id)
    .bind(Utc::now() - TimeDelta::days(RETRY_DAYS))
    .execute(&mut **tx)
    .await?;
    Ok(requeued.rows_affected() > 0)
}

async fn retry(
    State(app): State<App>,
    principal: Principal,
    RunPath(id, run_id): RunPath,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    find(&mut tx, &id, run_id).await?;
    if !requeue(&mut tx, run_id).await? {
        return Err(ApiError::validation(
            "Only a run that failed in the last 30 days can be retried.",
        ));
    }
    audit::record(
        &mut tx,
        &principal,
        "workflow_run.retried",
        &run_id.to_string(),
    )
    .await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok(Json(
        json!({"object": "workflow_run", "id": run_id, "status": "running"}),
    ))
}
