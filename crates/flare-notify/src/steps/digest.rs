use super::{wants, window_end, wrong_step};
use crate::{
    execution::{Execution, Outcome},
    failure::Failure,
    model::{Controls, Step},
    scope::Scope,
};
use chrono::{DateTime, Utc};
use flare_core::{
    crypto::sha256_hex,
    db::{Tx, advisory_lock},
};
use serde_json::{Value, json};
use uuid::Uuid;

const MAX_EVENTS: usize = 100;
const MAX_EVENT_BYTES: usize = 64 * 1024;

pub fn check(controls: &Controls) -> Result<(), Failure> {
    match controls.get("type").and_then(Value::as_str) {
        None | Some("regular") => Ok(()),
        Some(other) => Err(wrong_step(format!(
            "The digest type `{other}` is not available. Use `regular` with `amount` and `unit`."
        ))),
    }
}

pub fn group(
    execution: &Execution,
    step: &Step,
    controls: &Controls,
    field: &str,
    scope: &Scope,
) -> String {
    let own_key =
        wants(controls, field).map(|key| scope.read(&key).cloned().unwrap_or_else(|| json!(key)));
    let parts = json!([
        execution.tenant.environment_id,
        execution.workflow.workflow_id,
        step.step_id,
        execution.subscriber_id,
        own_key,
        execution.context
    ]);
    sha256_hex(parts.to_string())
}

pub async fn lock(tx: &mut Tx, key: &str) -> sqlx::Result<()> {
    advisory_lock(tx, &format!("digest/{key}")).await
}

pub fn describe(events: Vec<Value>, count: i64) -> Value {
    json!({"event_count": count, "events": events})
}

async fn close(tx: &mut Tx, execution: &Execution, key: &str) -> Result<Outcome, Failure> {
    lock(tx, key).await?;
    let count: i64 = sqlx::query_scalar(
        "select count(*) from workflow_executions where id = $1 or merged_into = $1",
    )
    .bind(execution.id)
    .fetch_one(&mut **tx)
    .await?;
    let rows: Vec<(String, DateTime<Utc>, Value)> = sqlx::query_as(
        "select r.transaction_id, e.created_at, r.payload->'payload' from workflow_executions e
         join workflow_runs r on r.id = e.run_id
         where e.id = $1 or e.merged_into = $1 order by e.created_at, e.id limit $2",
    )
    .bind(execution.id)
    .bind(MAX_EVENTS as i64)
    .fetch_all(&mut **tx)
    .await?;
    sqlx::query("update workflow_executions set digest_key = null where id = $1")
        .bind(execution.id)
        .execute(&mut **tx)
        .await?;
    let mut room = MAX_EVENT_BYTES;
    let events = rows
        .into_iter()
        .map(|(id, time, payload)| json!({"id": id, "time": time, "payload": payload}))
        .take_while(|event| {
            let size = event.to_string().len();
            let fits = size <= room;
            room = room.saturating_sub(size);
            fits
        })
        .collect();
    Ok(Outcome::done(describe(events, count)))
}

pub async fn run(
    tx: &mut Tx,
    execution: &Execution,
    step: &Step,
    controls: &Controls,
    scope: &Scope,
) -> Result<Outcome, Failure> {
    if let Some(key) = &execution.digest_key {
        return close(tx, execution, key).await;
    }
    check(controls)?;
    let until = window_end(controls, execution.now)?;
    let key = group(execution, step, controls, "digestKey", scope);
    lock(tx, &key).await?;
    let leader: Option<Uuid> =
        sqlx::query_scalar("select id from workflow_executions where digest_key = $1")
            .bind(&key)
            .fetch_optional(&mut **tx)
            .await?;
    if let Some(leader) = leader {
        return Ok(Outcome::Merge { leader });
    }
    sqlx::query("update workflow_executions set digest_key = $2 where id = $1")
        .bind(execution.id)
        .bind(&key)
        .execute(&mut **tx)
        .await?;
    Ok(Outcome::Wait { until })
}
