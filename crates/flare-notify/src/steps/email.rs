use super::{wants, wrong_step};
use crate::{
    engine::system,
    execution::{self, Claim, Done, Execution, Outcome},
    failure::Failure,
    integrations,
    model::{Channel, Controls, Step},
    scope::Scope,
};
use flare_core::{App, Tenant, db::Tx};
use flare_delivery::{Submission, policy::lock_policy};
use serde_json::{Value, json};
use uuid::Uuid;

pub enum Plan {
    Settle(Outcome),
    Send(Value, Option<Uuid>),
}

fn addresses(value: &Value) -> Vec<String> {
    match value {
        Value::String(address) if !address.trim().is_empty() => vec![address.trim().to_owned()],
        Value::Array(items) => items.iter().flat_map(addresses).collect(),
        _ => Vec::new(),
    }
}

pub async fn plan(
    app: &App,
    tx: &mut Tx,
    tenant: Tenant,
    workflow_id: &str,
    controls: &Controls,
    scope: &Scope,
) -> Result<Plan, Failure> {
    let to = controls
        .get("to")
        .map(addresses)
        .filter(|to| !to.is_empty())
        .or_else(|| scope.read("subscriber.email").map(addresses))
        .unwrap_or_default();
    if to.is_empty() {
        return Ok(Plan::Settle(Outcome::skip("no_email_address")));
    }
    let sender = match wants(controls, "from") {
        Some(from) => Some((from, None)),
        None => integrations::pick(app, tx, tenant, Channel::Email, scope)
            .await?
            .and_then(|found| {
                let from = found.credentials.get("from")?;
                (!from.trim().is_empty()).then(|| (from.clone(), Some(found.id)))
            }),
    };
    let (from, integration) = sender.ok_or_else(|| {
        Failure::fatal(
            "sender_missing",
            "This environment has no sender for workflow emails. Add an email integration with a `from` address on a verified domain.",
        )
    })?;
    let subject = wants(controls, "subject")
        .ok_or_else(|| wrong_step("An email step needs a `subject` that is not empty."))?;
    let html = wants(controls, "body")
        .ok_or_else(|| wrong_step("An email step needs a `body` that is not empty."))?;
    let mut request = json!({
        "from": from,
        "to": to,
        "subject": subject,
        "html": html,
        "tags": [{"name": "workflow", "value": workflow_id}],
    });
    for (field, names) in [
        ("reply_to", ["replyTo", "reply_to"]),
        ("cc", ["cc", "cc"]),
        ("bcc", ["bcc", "bcc"]),
    ] {
        let found = names.iter().find_map(|name| controls.get(*name));
        let found = found.map(addresses).unwrap_or_default();
        if !found.is_empty() {
            request[field] = json!(found);
        }
    }
    if let Some(text) = wants(controls, "text") {
        request["text"] = json!(text);
    }
    Ok(Plan::Send(request, integration))
}

pub async fn deliver(
    app: &App,
    claim: &Claim,
    execution: &Execution,
    step: &Step,
    request: Value,
) -> Result<bool, Failure> {
    let principal = system(claim.tenant);
    let output = json!({"to": request["to"], "from": request["from"], "subject": request["subject"], "provider": "flare"});
    let submission = Submission {
        idempotency_key: Some(format!("workflow/{}/{}", execution.id, step.step_id)),
        ..Submission::default()
    };
    let prepared = flare_delivery::prepare(app, &principal, vec![request], submission)
        .await
        .map_err(Failure::of_sending)?;
    let mut tx = app.tenant(claim.tenant).await?;
    lock_policy(&mut tx, claim.tenant).await?;
    let Some(execution) = execution::lock_step(&mut tx, claim, execution.step_index).await? else {
        return Ok(true);
    };
    let accepted = flare_delivery::commit(app, &mut tx, &principal, prepared)
        .await
        .map_err(Failure::of_sending)?;
    let id = accepted
        .data
        .first()
        .map(|accepted| accepted.id)
        .ok_or_else(|| Failure::retry("internal_error", "The email was not accepted."))?;
    let done = Done {
        output: Some(output),
        message_id: Some(id),
    };
    let more = execution::settle(&mut tx, &execution, step, Outcome::Done(done)).await?;
    tx.commit().await?;
    app.mail_ready.notify_waiters();
    app.events_ready.notify_waiters();
    Ok(more)
}
