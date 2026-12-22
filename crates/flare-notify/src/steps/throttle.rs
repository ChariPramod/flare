use super::{digest::group, window_end, wrong_step};
use crate::{
    execution::{Execution, Outcome},
    failure::Failure,
    model::{Controls, Step},
    scope::Scope,
};
use flare_core::{App, db::Tx};
use serde_json::{Value, json};

pub fn threshold(controls: &Controls) -> Result<i64, Failure> {
    match controls.get("type").and_then(Value::as_str) {
        None | Some("fixed") => {}
        Some(other) => {
            return Err(wrong_step(format!(
                "The throttle type `{other}` is not available. Use `fixed` with `amount`, `unit` and `threshold`."
            )));
        }
    }
    match controls.get("threshold") {
        None => Ok(1),
        Some(value) => value
            .as_i64()
            .filter(|threshold| *threshold > 0)
            .ok_or_else(|| wrong_step("The `threshold` must be a whole number above 0.")),
    }
}

pub async fn run(
    tx: &mut Tx,
    execution: &Execution,
    step: &Step,
    controls: &Controls,
    scope: &Scope,
) -> Result<Outcome, Failure> {
    let threshold = threshold(controls)?;
    let ends_at = window_end(controls, execution.now)?;
    let (count, ends_at): (i32, chrono::DateTime<chrono::Utc>) = sqlx::query_as(
        "insert into workflow_throttles(org_id, environment_id, key, count, ends_at) values ($1, $2, $3, 1, $4)
         on conflict (org_id, environment_id, key) do update set
            count = case when workflow_throttles.ends_at <= clock_timestamp() then 1 else workflow_throttles.count + 1 end,
            ends_at = case when workflow_throttles.ends_at <= clock_timestamp() then excluded.ends_at else workflow_throttles.ends_at end
         returning count, ends_at",
    )
    .bind(execution.tenant.org_id)
    .bind(execution.tenant.environment_id)
    .bind(group(execution, step, controls, "throttleKey", scope))
    .bind(ends_at)
    .fetch_one(&mut **tx)
    .await?;
    Ok(if i64::from(count) > threshold {
        Outcome::Stop {
            reason: "throttled",
        }
    } else {
        Outcome::done(json!({"count": count, "threshold": threshold, "window_ends_at": ends_at}))
    })
}

pub async fn forget_ended(app: App) -> anyhow::Result<u64> {
    let ended = sqlx::query("delete from workflow_throttles where ends_at <= now()")
        .execute(&app.db)
        .await?;
    Ok(ended.rows_affected())
}
