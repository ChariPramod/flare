use crate::{
    failure::Failure,
    model::{ContextKeys, Step, StepKind, Workflow},
};
use chrono::{DateTime, Utc};
use flare_core::{App, Tenant, db::Tx, outbox};
use serde_json::{Map, Value, json};
use sqlx::types::Json;
use uuid::Uuid;

pub const MAX_ATTEMPTS: i32 = 5;
const BACKOFF_SECONDS: [i64; 4] = [5, 30, 120, 600];

#[derive(Clone, Copy, Debug)]
pub struct Claim {
    pub tenant: Tenant,
    pub id: Uuid,
    pub claim_id: Uuid,
}

#[derive(sqlx::FromRow)]
struct Row {
    run_id: Uuid,
    workflow_id: String,
    subscriber_id: String,
    step_index: i32,
    attempts: i32,
    digest_key: Option<String>,
    definition: Json<Workflow>,
    payload: Value,
    transaction_id: String,
    now: DateTime<Utc>,
}

#[derive(Clone, Debug)]
pub struct Execution {
    pub id: Uuid,
    pub tenant: Tenant,
    pub run_id: Uuid,
    pub subscriber_id: String,
    pub workflow: Workflow,
    pub step_index: usize,
    pub attempts: i32,
    pub digest_key: Option<String>,
    pub payload: Map<String, Value>,
    pub overrides: Map<String, Value>,
    pub context: ContextKeys,
    pub transaction_id: String,
    pub now: DateTime<Utc>,
}

impl Execution {
    pub fn step(&self) -> Option<&Step> {
        self.workflow.steps.get(self.step_index)
    }
}

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct StepRow {
    pub step_id: String,
    pub status: String,
    pub output: Option<Value>,
}

#[derive(Debug, Default)]
pub struct Done {
    pub output: Option<Value>,
    pub message_id: Option<Uuid>,
}

#[derive(Debug)]
pub enum Outcome {
    Done(Done),
    Skip { output: Value },
    Wait { until: DateTime<Utc> },
    Merge { leader: Uuid },
    Stop { reason: &'static str },
}

impl Outcome {
    pub fn done(output: Value) -> Self {
        Self::Done(Done {
            output: Some(output),
            message_id: None,
        })
    }

    pub fn skip(reason: &str) -> Self {
        Self::Skip {
            output: json!({"reason": reason}),
        }
    }
}

pub fn object(value: &Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap_or_default()
}

pub async fn lock(tx: &mut Tx, claim: &Claim) -> sqlx::Result<Option<Execution>> {
    let row: Option<Row> = sqlx::query_as(
        "select e.run_id, e.workflow_id, e.subscriber_id, e.step_index, e.attempts, e.digest_key, r.definition,
            r.payload - 'to' as payload, r.transaction_id, clock_timestamp() as now
         from workflow_executions e join workflow_runs r on r.id = e.run_id
         where e.id = $1 and e.claim_id = $2 and e.status in ('queued', 'waiting') for update of e",
    )
    .bind(claim.id)
    .bind(claim.claim_id)
    .fetch_optional(&mut **tx)
    .await?;
    Ok(row.map(|row| Execution {
        id: claim.id,
        tenant: claim.tenant,
        run_id: row.run_id,
        subscriber_id: row.subscriber_id,
        workflow: Workflow {
            workflow_id: row.workflow_id,
            ..row.definition.0
        },
        step_index: usize::try_from(row.step_index).unwrap_or(0),
        attempts: row.attempts,
        digest_key: row.digest_key,
        payload: object(&row.payload["payload"]),
        overrides: object(&row.payload["overrides"]),
        context: serde_json::from_value(row.payload["context"].clone()).unwrap_or_default(),
        transaction_id: row.transaction_id,
        now: row.now,
    }))
}

pub async fn lock_step(
    tx: &mut Tx,
    claim: &Claim,
    step_index: usize,
) -> sqlx::Result<Option<Execution>> {
    let execution = lock(tx, claim).await?;
    Ok(execution.filter(|execution| execution.step_index == step_index))
}

pub async fn history(tx: &mut Tx, id: Uuid) -> sqlx::Result<Vec<StepRow>> {
    sqlx::query_as(
        "select step_id, status, output from workflow_execution_steps where execution_id = $1 order by ordinal",
    )
    .bind(id)
    .fetch_all(&mut **tx)
    .await
}

struct Record<'a> {
    status: &'a str,
    wake_at: Option<DateTime<Utc>>,
    output: Option<Value>,
    message_id: Option<Uuid>,
    error: Option<(&'a str, &'a str)>,
}

impl<'a> Record<'a> {
    fn of(status: &'a str) -> Self {
        Self {
            status,
            wake_at: None,
            output: None,
            message_id: None,
            error: None,
        }
    }
}

async fn save(
    tx: &mut Tx,
    execution: &Execution,
    step: &Step,
    record: Record<'_>,
) -> sqlx::Result<()> {
    let ended = !matches!(record.status, "running" | "waiting");
    sqlx::query(
        "insert into workflow_execution_steps(org_id, environment_id, execution_id, step_id, ordinal, type, status,
            started_at, wake_at, finished_at, message_id, output, error, error_code)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, case when $10 then clock_timestamp() end, $11, $12, $13, $14)
         on conflict (org_id, environment_id, execution_id, step_id) do update set status = excluded.status,
            wake_at = excluded.wake_at, finished_at = excluded.finished_at, message_id = excluded.message_id,
            output = coalesce(excluded.output, workflow_execution_steps.output), error = excluded.error,
            error_code = excluded.error_code",
    )
    .bind(execution.tenant.org_id)
    .bind(execution.tenant.environment_id)
    .bind(execution.id)
    .bind(&step.step_id)
    .bind(execution.step_index as i32)
    .bind(step.kind.as_str())
    .bind(record.status)
    .bind(execution.now)
    .bind(record.wake_at)
    .bind(ended)
    .bind(record.message_id)
    .bind(record.output)
    .bind(record.error.map(|(_, message)| message))
    .bind(record.error.map(|(code, _)| code))
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn mark_running(tx: &mut Tx, execution: &Execution, step: &Step) -> sqlx::Result<()> {
    save(tx, execution, step, Record::of("running")).await
}

pub struct Carrier {
    pub step_id: String,
    pub integration_id: Uuid,
}

pub async fn note_carrier(app: &App, claim: &Claim, carrier: &Carrier) -> sqlx::Result<()> {
    let mut tx = app.tenant(claim.tenant).await?;
    sqlx::query(
        "update workflow_execution_steps set integration_id = $4
         where org_id = $1 and environment_id = $2 and execution_id = $3 and step_id = $5
            and integration_id is distinct from $4",
    )
    .bind(claim.tenant.org_id)
    .bind(claim.tenant.environment_id)
    .bind(claim.id)
    .bind(carrier.integration_id)
    .bind(&carrier.step_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await
}

pub async fn settle(
    tx: &mut Tx,
    execution: &Execution,
    step: &Step,
    outcome: Outcome,
) -> sqlx::Result<bool> {
    match outcome {
        Outcome::Done(done) => {
            let record = Record {
                output: done.output,
                message_id: done.message_id,
                ..Record::of("completed")
            };
            save(tx, execution, step, record).await?;
            proceed(tx, execution).await
        }
        Outcome::Skip { output } => {
            let record = Record {
                output: Some(output),
                ..Record::of("skipped")
            };
            save(tx, execution, step, record).await?;
            proceed(tx, execution).await
        }
        Outcome::Wait { until } => {
            let record = Record {
                wake_at: Some(until),
                output: Some(json!({"resumes_at": until})),
                ..Record::of("waiting")
            };
            save(tx, execution, step, record).await?;
            park(tx, execution, until).await?;
            Ok(false)
        }
        Outcome::Merge { leader } => {
            let record = Record {
                output: Some(json!({"merged_into": leader})),
                ..Record::of("merged")
            };
            save(tx, execution, step, record).await?;
            sqlx::query("update workflow_executions set merged_into = $2 where id = $1")
                .bind(execution.id)
                .bind(leader)
                .execute(&mut **tx)
                .await?;
            finish(tx, execution.id, "completed", Some("merged"), None).await?;
            Ok(false)
        }
        Outcome::Stop { reason } => {
            let record = Record {
                output: Some(json!({"reason": reason})),
                ..Record::of("skipped")
            };
            save(tx, execution, step, record).await?;
            finish(tx, execution.id, "completed", Some(reason), None).await?;
            Ok(false)
        }
    }
}

async fn park(tx: &mut Tx, execution: &Execution, until: DateTime<Utc>) -> sqlx::Result<()> {
    sqlx::query(
        "update workflow_executions set status = 'waiting', next_step_at = $2, attempts = 0, error = null,
            claim_id = null, lease_until = null, updated_at = now() where id = $1",
    )
    .bind(execution.id)
    .bind(until)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn proceed(tx: &mut Tx, execution: &Execution) -> sqlx::Result<bool> {
    let next = execution.step_index + 1;
    if next >= execution.workflow.steps.len() {
        complete(tx, execution).await?;
        return Ok(false);
    }
    sqlx::query(
        "update workflow_executions set status = 'queued', step_index = $2, next_step_at = now(), attempts = 1,
            error = null, updated_at = now(),
            lease_until = clock_timestamp() + interval '2 minutes' + random() * interval '1 minute'
         where id = $1",
    )
    .bind(execution.id)
    .bind(next as i32)
    .execute(&mut **tx)
    .await?;
    Ok(true)
}

pub async fn complete(tx: &mut Tx, execution: &Execution) -> sqlx::Result<()> {
    let failed: Option<(String, String)> = sqlx::query_as(
        "select coalesce(error_code, 'internal_error'), coalesce(error, '') from workflow_execution_steps
         where execution_id = $1 and status = 'failed' order by ordinal limit 1",
    )
    .bind(execution.id)
    .fetch_optional(&mut **tx)
    .await?;
    match failed {
        None => finish(tx, execution.id, "completed", None, None).await,
        Some((code, message)) => fail(tx, execution, &code, &message).await,
    }
}

async fn fail(tx: &mut Tx, execution: &Execution, code: &str, message: &str) -> sqlx::Result<()> {
    finish(tx, execution.id, "failed", Some(code), Some(message)).await?;
    let data = json!({
        "id": execution.run_id, "runId": execution.id, "workflowId": execution.workflow.workflow_id,
        "transactionId": execution.transaction_id, "subscriberId": execution.subscriber_id,
        "code": code, "error": message,
    });
    outbox::emit(tx, execution.tenant, "workflow.failed", data).await?;
    Ok(())
}

pub async fn finish(
    tx: &mut Tx,
    id: Uuid,
    status: &str,
    reason: Option<&str>,
    error: Option<&str>,
) -> sqlx::Result<()> {
    sqlx::query(
        "update workflow_executions set status = $2, status_reason = $3, error = $4, digest_key = null,
            finished_at = clock_timestamp(), updated_at = now(), claim_id = null, lease_until = null where id = $1",
    )
    .bind(id)
    .bind(status)
    .bind(reason)
    .bind(error)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

fn continues_after_failure(step: &Step) -> bool {
    match step.kind {
        StepKind::HttpRequest => step.control_values.get("continueOnFailure") == Some(&json!(true)),
        kind => kind.channel().is_some(),
    }
}

pub async fn record_failure(tx: &mut Tx, claim: &Claim, failure: Failure) -> sqlx::Result<bool> {
    let Some(execution) = lock(tx, claim).await? else {
        return Ok(false);
    };
    let Some(step) = execution.step().cloned() else {
        finish(tx, execution.id, "failed", Some("internal_error"), None).await?;
        return Ok(false);
    };
    let (delay, attempts, code, message, output) = match failure {
        Failure::Pause { seconds, message } => (
            i64::try_from(seconds).unwrap_or(0),
            execution.attempts - 1,
            "paused",
            message,
            None,
        ),
        Failure::Retry {
            code,
            message,
            output,
        } => {
            let delay = usize::try_from(execution.attempts - 1)
                .ok()
                .and_then(|retry| BACKOFF_SECONDS.get(retry));
            let Some(delay) = delay else {
                return fail_step(tx, &execution, &step, code, &message, output).await;
            };
            (*delay, execution.attempts, code, message, output)
        }
        Failure::Fatal {
            code,
            message,
            output,
        } => return fail_step(tx, &execution, &step, code, &message, output).await,
    };
    let until = execution.now + chrono::Duration::seconds(delay);
    let record = Record {
        wake_at: Some(until),
        output,
        error: Some((code, &message)),
        ..Record::of("waiting")
    };
    save(tx, &execution, &step, record).await?;
    sqlx::query(
        "update workflow_executions set attempts = $2, error = $3, claim_id = null, lease_until = null,
            next_step_at = $4, updated_at = now() where id = $1",
    )
    .bind(execution.id)
    .bind(attempts)
    .bind(&message)
    .bind(until)
    .execute(&mut **tx)
    .await?;
    Ok(false)
}

async fn fail_step(
    tx: &mut Tx,
    execution: &Execution,
    step: &Step,
    code: &str,
    message: &str,
    output: Option<Value>,
) -> sqlx::Result<bool> {
    let record = Record {
        output,
        error: Some((code, message)),
        ..Record::of("failed")
    };
    save(tx, execution, step, record).await?;
    if continues_after_failure(step) {
        return proceed(tx, execution).await;
    }
    fail(tx, execution, code, message).await?;
    Ok(false)
}

#[derive(sqlx::FromRow)]
struct Leader {
    id: Uuid,
    digest_key: String,
    next_step_at: DateTime<Utc>,
}

pub async fn cancel(tx: &mut Tx, ids: &[Uuid]) -> sqlx::Result<usize> {
    let leaders: Vec<Leader> = sqlx::query_as(
        "select id, digest_key, next_step_at from workflow_executions
         where id = any($1) and digest_key is not null order by digest_key for update",
    )
    .bind(ids)
    .fetch_all(&mut **tx)
    .await?;
    for leader in &leaders {
        crate::steps::digest::lock(tx, &leader.digest_key).await?;
    }
    let open: Vec<Uuid> = sqlx::query_scalar(
        "select id from workflow_executions where id = any($1) and (status in ('queued', 'waiting')
            or merged_into in (select id from workflow_executions where digest_key is not null))",
    )
    .bind(ids)
    .fetch_all(&mut **tx)
    .await?;
    sqlx::query(
        "update workflow_execution_steps set status = 'canceled', finished_at = clock_timestamp()
         where execution_id = any($1) and status in ('running', 'waiting', 'merged')",
    )
    .bind(&open)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        "update workflow_executions set status = 'canceled', status_reason = 'canceled', digest_key = null,
            merged_into = null, finished_at = clock_timestamp(), updated_at = now(), claim_id = null, lease_until = null
         where id = any($1)",
    )
    .bind(&open)
    .execute(&mut **tx)
    .await?;
    for leader in leaders {
        hand_over(tx, leader).await?;
    }
    Ok(open.len())
}

async fn hand_over(tx: &mut Tx, leader: Leader) -> sqlx::Result<()> {
    let heir: Option<Uuid> = sqlx::query_scalar(
        "update workflow_executions set status = 'waiting', status_reason = null, digest_key = $2, merged_into = null,
            next_step_at = $3, attempts = 0, finished_at = null, updated_at = now()
         where id = (select id from workflow_executions where merged_into = $1 order by created_at, id limit 1)
         returning id",
    )
    .bind(leader.id)
    .bind(&leader.digest_key)
    .bind(leader.next_step_at)
    .fetch_optional(&mut **tx)
    .await?;
    let Some(heir) = heir else { return Ok(()) };
    sqlx::query("update workflow_executions set merged_into = $2 where merged_into = $1")
        .bind(leader.id)
        .bind(heir)
        .execute(&mut **tx)
        .await?;
    sqlx::query(
        "update workflow_execution_steps set status = 'waiting', finished_at = null, wake_at = $2,
            output = jsonb_build_object('resumes_at', $2::timestamptz)
         where execution_id = $1 and status = 'merged'",
    )
    .bind(heir)
    .bind(leader.next_step_at)
    .execute(&mut **tx)
    .await?;
    Ok(())
}
