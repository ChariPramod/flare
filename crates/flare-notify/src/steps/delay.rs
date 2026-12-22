use super::{Span, window_end, wrong_step};
use crate::{
    execution::{Execution, Outcome, StepRow},
    failure::Failure,
    model::Controls,
    scope::Scope,
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::Value;

pub fn resumes_at(
    controls: &Controls,
    scope: &Scope,
    now: DateTime<Utc>,
) -> Result<DateTime<Utc>, Failure> {
    match controls.get("type").and_then(Value::as_str) {
        None | Some("regular") => window_end(controls, now),
        Some("dynamic") => {
            let path = controls
                .get("dynamicKey")
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    wrong_step("A dynamic delay needs a `dynamicKey` such as `payload.sendAt`.")
                })?;
            let value = scope.read(path);
            let until = match value {
                Some(Value::String(text)) => DateTime::parse_from_rfc3339(text)
                    .ok()
                    .map(|until| until.to_utc()),
                Some(value) => Span::deserialize(value)
                    .ok()
                    .and_then(|span| span.after(now)),
                None => None,
            };
            until.ok_or_else(|| {
                wrong_step(format!(
                    "The `{path}` must be an ISO 8601 time, or an object with `amount` and `unit`."
                ))
            })
        }
        Some(other) => Err(wrong_step(format!(
            "The delay type `{other}` is not available. Use `regular` or `dynamic`."
        ))),
    }
}

pub fn run(
    execution: &Execution,
    row: Option<&StepRow>,
    controls: &Controls,
    scope: &Scope,
) -> Result<Outcome, Failure> {
    let waited = row
        .and_then(|row| row.output.as_ref())
        .is_some_and(|output| !output["resumes_at"].is_null());
    if waited {
        return Ok(Outcome::Done(Default::default()));
    }
    let until = resumes_at(controls, scope, execution.now)?;
    Ok(if until <= execution.now {
        Outcome::Done(Default::default())
    } else {
        Outcome::Wait { until }
    })
}
