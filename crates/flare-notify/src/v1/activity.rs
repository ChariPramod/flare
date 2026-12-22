use super::{Search, refused, valid};
use crate::{
    model::{StepKind, within},
    runs::{self, Run, StepRow, StepState},
};
use axum::{Json, Router, extract::State, routing::get};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, SecondsFormat, Utc};
use flare_core::{
    ApiError, App, Principal, Result, Tenant,
    db::Tx,
    v1::{Id, Params, Rows},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

const MAX_SHOWN: i64 = 10;
const MAX_INVENTORY: i64 = 20;
const STATUSES: [&str; 6] = [
    "queued",
    "dispatching",
    "accepted",
    "failed",
    "ambiguous",
    "canceled",
];

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/activity", get(list))
        .route("/v1/activity/reconciliation", get(reconciliation))
        .route("/v1/activity/{id}", get(detail))
        .route("/v1/activity/{id}/inspection", get(inspection))
}

#[derive(Serialize, sqlx::FromRow)]
struct Summary {
    id: Uuid,
    workflow_id: String,
    transaction_id: String,
    parent_transaction_id: String,
    status: String,
    attempts: i32,
    error: Option<String>,
    cancellation_status: String,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

#[derive(Deserialize)]
struct Filter {
    page: Option<i64>,
    limit: Option<i64>,
    #[serde(default)]
    q: String,
    workflow: Option<String>,
    status: Option<String>,
    subscriber: Option<String>,
    #[serde(rename = "transactionId")]
    transaction_id: Option<String>,
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(filter): Params<Filter>,
) -> Result<Json<Rows<Summary>>> {
    let numbered = Search {
        page: filter.page,
        limit: filter.limit,
        q: filter.q,
    }
    .numbered()?;
    if filter
        .status
        .as_deref()
        .is_some_and(|status| !STATUSES.contains(&status))
    {
        return Err(refused(format!(
            "The `status` must be one of: {}.",
            STATUSES.join(", ")
        )));
    }
    let mut tx = app.tenant(principal.tenant).await?;
    let rows = sqlx::query_as(
        "select id, workflow_id, transaction_id, parent_transaction_id, status, attempts, error, cancellation_status,
            created_at, updated_at from workflow_runs
         where ($1::text is null or workflow_id = $1) and ($2::text is null or status = $2)
            and ($3::text is null or parent_transaction_id = $3)
            and ($4::text is null or id in (select e.run_id from workflow_executions e where e.subscriber_id = $4))
         order by created_at desc, id limit $5 offset $6",
    )
    .bind(filter.workflow)
    .bind(filter.status)
    .bind(filter.transaction_id)
    .bind(filter.subscriber)
    .bind(numbered.limit)
    .bind(numbered.offset())
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(numbered.rows(rows)))
}

#[derive(Clone, Serialize, sqlx::FromRow)]
struct Stored {
    #[serde(flatten)]
    #[sqlx(flatten)]
    summary: Metadata,
    org_id: Uuid,
    environment_id: Uuid,
    payload: Value,
    response: Option<Value>,
    error: Option<String>,
    claim_id: Option<Uuid>,
    lease_until: Option<DateTime<Utc>>,
    next_attempt_at: DateTime<Utc>,
    cycle_attempts: i32,
    redrives: i32,
    cancellation_attempts: i32,
    request_id: Option<String>,
    traceparent: Option<String>,
    topics: Vec<String>,
}

#[derive(Clone, Serialize, sqlx::FromRow)]
struct Metadata {
    id: Uuid,
    workflow_id: String,
    transaction_id: String,
    parent_transaction_id: String,
    status: String,
    attempts: i32,
    cancellation_status: String,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

fn described(metadata: &Metadata) -> Result<Value> {
    let mut body = serde_json::to_value(metadata)?;
    body["queue_presence"] = json!("unknown");
    body["replay_allowed"] = json!(false);
    Ok(body)
}

struct Observed {
    stored: Stored,
    engine: Value,
    observation: Value,
    checked_at: Option<DateTime<Utc>>,
    partial: bool,
    active: bool,
}

fn job_status(kind: StepKind, state: StepState) -> &'static str {
    match state {
        StepState::Waiting if matches!(kind, StepKind::Delay | StepKind::Digest) => "delayed",
        StepState::Waiting => "queued",
        StepState::Pending => "pending",
        StepState::Running => "running",
        StepState::Completed => "completed",
        StepState::Failed => "failed",
        StepState::Merged => "merged",
        StepState::Skipped => "skipped",
        StepState::Canceled => "canceled",
    }
}

fn notification(run: &Run, rows: &[StepRow]) -> Value {
    let steps = run.steps(rows);
    let status = match run.status.as_str() {
        "queued" | "waiting" if steps.iter().any(|step| step.state == StepState::Running) => {
            "running"
        }
        "queued" | "waiting" => "pending",
        other => other,
    };
    let jobs: Vec<Value> = steps
        .iter()
        .map(|view| {
            let row = view.row.as_ref();
            json!({
                "id": view.step.step_id,
                "type": view.step.kind,
                "status": job_status(view.step.kind, view.state),
                "created_at": row.map_or(run.created_at, |row| row.started_at),
                "updated_at": row.map_or(run.updated_at, |row| row.finished_at.unwrap_or(row.started_at)),
            })
        })
        .collect();
    json!({
        "id": run.id, "status": status, "created_at": run.created_at, "updated_at": run.updated_at, "jobs": jobs,
    })
}

async fn observe(tx: &mut Tx, id: Uuid) -> Result<Observed> {
    let stored: Stored = sqlx::query_as("select * from workflow_runs where id = $1")
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Activity"))?;
    if stored.summary.status != "accepted" {
        return Ok(Observed {
            stored,
            engine: Value::Null,
            observation: json!({"status": "not_requested", "checked_at": null, "partial": false, "notifications": []}),
            checked_at: None,
            partial: false,
            active: false,
        });
    }
    let active = sqlx::query_scalar(
        "select exists(select 1 from workflow_executions where run_id = $1 and status in ('queued', 'waiting'))",
    )
    .bind(id)
    .fetch_one(&mut **tx)
    .await?;
    let mut runs = runs::of_trigger(tx, id, MAX_SHOWN + 1).await?;
    let partial = runs.len() as i64 > MAX_SHOWN;
    runs.truncate(MAX_SHOWN as usize);
    let ids: Vec<Uuid> = runs.iter().map(|run| run.id).collect();
    let rows = runs::step_rows(tx, &ids).await?;
    let notifications: Vec<Value> = runs.iter().map(|run| notification(run, &rows)).collect();
    let engine = runs
        .iter()
        .map(|run| json!({"id": run.id, "subscriberId": run.subscriber_id, "status": run.status, "error": run.error}))
        .collect();
    let checked_at = Utc::now();
    let status = if runs.is_empty() {
        "not_found"
    } else {
        "available"
    };
    Ok(Observed {
        stored,
        engine,
        observation: json!({
            "status": status, "checked_at": checked_at, "partial": partial, "notifications": notifications,
        }),
        checked_at: Some(checked_at),
        partial: partial || runs.is_empty(),
        active,
    })
}

impl Observed {
    fn cancellation(&self) -> Value {
        let run = &self.stored.summary;
        let reason = match run.status.as_str() {
            "queued" => "queued",
            "accepted" if self.active => "pending_action",
            "accepted" => "no_pending_action",
            _ => "local_state",
        };
        json!({
            "eligible": matches!(reason, "queued" | "pending_action"),
            "transaction_id": run.parent_transaction_id,
            "scope": "trigger",
            "reason": reason,
        })
    }
}

async fn detail(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let observed = observe(&mut tx, id).await?;
    let mut body = serde_json::to_value(&observed.stored)?;
    body["log_id"] = json!(runs::log_of(&mut tx, id).await?);
    body["cancellation"] = observed.cancellation();
    body["engine"] = observed.engine;
    body["engine_observation"] = observed.observation;
    Ok(Json(body))
}

async fn inspection(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let observed = observe(&mut tx, id).await?;
    let mut body = described(&observed.stored.summary)?;
    body["cancellation"] = observed.cancellation();
    body["observation_age_ms"] = json!(
        observed
            .checked_at
            .map(|at| (Utc::now() - at).num_milliseconds().max(0))
    );
    body["partial"] = json!(observed.partial);
    body["engine_observation"] = observed.observation;
    Ok(Json(body))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Inventory {
    before: String,
    cursor: Option<String>,
    limit: Option<i64>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Cursor {
    org: Uuid,
    environment: Uuid,
    before: String,
    created: DateTime<Utc>,
    id: Uuid,
}

impl Cursor {
    fn read(text: &str, tenant: Tenant, before: &str) -> Option<Self> {
        let cursor: Self = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(text).ok()?).ok()?;
        let fits = cursor.org == tenant.org_id
            && cursor.environment == tenant.environment_id
            && cursor.before == before;
        fits.then_some(cursor)
    }

    fn write(&self) -> serde_json::Result<String> {
        Ok(URL_SAFE_NO_PAD.encode(serde_json::to_vec(self)?))
    }
}

async fn reconciliation(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<Inventory>,
) -> Result<Json<Value>> {
    let tenant = principal.tenant;
    let limit = query.limit.unwrap_or(MAX_INVENTORY);
    if !(1..=MAX_INVENTORY).contains(&limit) {
        return Err(refused("The `limit` must be between 1 and 20."));
    }
    let at = DateTime::parse_from_rfc3339(&query.before)
        .map_err(|_| refused("The `before` must be an ISO 8601 time with a time zone."))?
        .to_utc();
    let before = at.to_rfc3339_opts(SecondsFormat::Millis, true);
    let cursor = query
        .cursor
        .map(|text| {
            valid(within("cursor", &text, 1, 2048))?;
            Cursor::read(&text, tenant, &before).ok_or_else(|| {
                refused("Invalid reconciliation cursor for this environment and before filter")
            })
        })
        .transpose()?;
    let mut tx = app.tenant(tenant).await?;
    let mut rows: Vec<Metadata> = sqlx::query_as(
        "select id, workflow_id, transaction_id, parent_transaction_id, status, attempts, cancellation_status,
            created_at, updated_at from workflow_runs
         where status = 'accepted' and created_at < $1::text::timestamptz
            and ($2::timestamptz is null or (created_at, id) > ($2, $3))
         order by created_at, id limit $4",
    )
    .bind(&before)
    .bind(cursor.as_ref().map(|cursor| cursor.created))
    .bind(cursor.as_ref().map(|cursor| cursor.id))
    .bind(limit + 1)
    .fetch_all(&mut *tx)
    .await?;
    let more = rows.len() as i64 > limit;
    rows.truncate(limit as usize);
    let next = rows
        .last()
        .filter(|_| more)
        .map(|last| {
            Cursor {
                org: tenant.org_id,
                environment: tenant.environment_id,
                before: before.clone(),
                created: last.created_at,
                id: last.id,
            }
            .write()
        })
        .transpose()?;
    let data = rows.iter().map(described).collect::<Result<Vec<_>>>()?;
    Ok(Json(
        json!({"data": data, "before": before, "next_cursor": next}),
    ))
}
