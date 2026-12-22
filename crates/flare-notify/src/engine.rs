use crate::{
    audience,
    execution::{self, Carrier, Claim, Execution, Outcome},
    failure::Failure,
    inbox::live::announce,
    integrations::is_empty,
    logic,
    model::{Channel, Controls, Step, StepKind},
    preferences,
    providers::unknown_outcome,
    render::Renderer,
    scope::Scope,
    steps::{delay, digest, email, http, in_app, message, throttle},
};
use flare_core::{
    App, Principal, Tenant,
    auth::{Actor, Role},
    db::Tx,
    jobs::{Limits, work},
};
use serde_json::{Map, Value, json};
use std::time::Duration;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

pub const POLL: Duration = Duration::from_secs(1);
const LIMITS: Limits = Limits {
    total: 32,
    per_org: 4,
    poll: POLL,
};

pub fn system(tenant: Tenant) -> Principal {
    Principal {
        tenant,
        actor: Actor::Session {
            user_id: Uuid::nil(),
            session_id: Uuid::nil(),
        },
        role: Role::Owner,
        sending_only: false,
        domain_id: None,
        can_manage_keys: false,
        allow_publish: false,
        production: false,
    }
}

async fn claim(app: App, full: Vec<Uuid>) -> sqlx::Result<Option<(Uuid, Claim)>> {
    let claim_id = Uuid::new_v4();
    let found: Option<(Uuid, Uuid, Uuid)> = sqlx::query_as(
        "with due as materialized (
            select head.id from (select id as org_id from organizations) org
            cross join lateral (
                select id, next_step_at from workflow_executions
                where org_id = org.org_id and status in ('queued', 'waiting') and next_step_at <= now()
                    and (lease_until is null or lease_until < clock_timestamp())
                order by next_step_at, id limit 1 for update skip locked
            ) head
            where org.org_id <> all($2) order by head.next_step_at, head.id limit 1
         )
         update workflow_executions set claim_id = $1, attempts = attempts + 1,
            lease_until = clock_timestamp() + interval '2 minutes' + random() * interval '1 minute'
         where id in (select id from due) returning id, org_id, environment_id",
    )
    .bind(claim_id)
    .bind(full)
    .fetch_optional(&app.db)
    .await?;
    Ok(found.map(|(id, org_id, environment_id)| {
        let tenant = Tenant {
            org_id,
            environment_id,
        };
        let claim = Claim {
            tenant,
            id,
            claim_id,
        };
        (org_id, claim)
    }))
}

pub async fn advance_executions(app: App, stop: CancellationToken) -> anyhow::Result<u64> {
    let ready = app.events_ready.clone();
    work(app, stop, LIMITS, ready, claim, run).await
}

async fn run(app: App, claim: Claim) -> anyhow::Result<()> {
    loop {
        let mut carrier = None;
        let more = match advance(&app, &claim, &mut carrier).await {
            Ok(more) => more,
            Err(failure) => {
                let mut tx = app.tenant(claim.tenant).await?;
                let more = execution::record_failure(&mut tx, &claim, failure).await?;
                tx.commit().await?;
                more
            }
        };
        if let Some(carrier) = carrier {
            execution::note_carrier(&app, &claim, &carrier).await?;
        }
        if !more {
            app.events_ready.notify_waiters();
            return Ok(());
        }
    }
}

fn merged_controls(step: &Step, overrides: &Map<String, Value>) -> Controls {
    let mut controls = step.control_values.clone();
    let own = overrides
        .get("steps")
        .and_then(|steps| steps.get(&step.step_id));
    let layers = [overrides.get(step.kind.as_str()), own];
    for layer in layers.into_iter().flatten().filter_map(Value::as_object) {
        controls.extend(layer.clone());
    }
    controls
}

pub fn is_skipped(step: &Step, scope: &Scope) -> Result<bool, Failure> {
    let Some(condition) = step
        .control_values
        .get("skip")
        .filter(|condition| !is_empty(condition))
    else {
        return Ok(false);
    };
    logic::holds(condition, &scope.0).map_err(|error| {
        Failure::fatal(
            "invalid_condition",
            format!(
                "The `skip` condition of the step \"{}\" is wrong: {error}.",
                step.step_id
            ),
        )
    })
}

pub fn render(
    step: &Step,
    overrides: &Map<String, Value>,
    scope: &Scope,
) -> Result<Controls, Failure> {
    let renderer = Renderer {
        step: &step.step_id,
        scope: scope.fields(),
    };
    Ok(renderer.controls(step, &merged_controls(step, overrides))?)
}

enum Next {
    Settle(Outcome),
    Email(Value),
    Request(http::Call),
    Message(Box<message::Delivery>),
}

async fn decide(
    app: &App,
    tx: &mut Tx,
    execution: &Execution,
    step: &Step,
    carrier: &mut Option<Carrier>,
) -> Result<Next, Failure> {
    let rows = execution::history(tx, execution.id).await?;
    let row = rows.iter().find(|row| row.step_id == step.step_id);
    if row.is_some_and(|row| row.status == "running") {
        return Err(unknown_outcome("the provider"));
    }
    let Some(subscriber) = audience::find(tx, &execution.subscriber_id).await? else {
        return Ok(Next::Settle(Outcome::skip("subscriber_deleted")));
    };
    let scope = Scope::load(tx, execution, subscriber.profile, &rows).await?;
    let resumed = execution.digest_key.is_some() || row.is_some_and(|row| row.status == "waiting");
    if !resumed && is_skipped(step, &scope)? {
        return Ok(Next::Settle(Outcome::skip("condition")));
    }
    if let Some(channel) = step.kind.channel() {
        let choice = preferences::resolve(&execution.workflow, &subscriber.preferences.0, channel);
        if !choice.enabled {
            return Ok(Next::Settle(Outcome::Skip {
                output: json!({"reason": "preference", "preference": choice}),
            }));
        }
    }
    let controls = render(step, &execution.overrides, &scope)?;
    let carried_by = |integration_id| Carrier {
        step_id: step.step_id.clone(),
        integration_id,
    };
    let tenant = execution.tenant;
    let outcome = match step.kind {
        StepKind::Email => {
            let id = &execution.workflow.workflow_id;
            match email::plan(app, tx, tenant, id, &controls, &scope).await? {
                email::Plan::Settle(outcome) => outcome,
                email::Plan::Send(request, integration) => {
                    *carrier = integration.map(carried_by);
                    return Ok(Next::Email(request));
                }
            }
        }
        StepKind::HttpRequest => return http::plan(&controls).map(Next::Request),
        StepKind::Sms | StepKind::Push | StepKind::Chat => {
            let channel = step.kind.channel().unwrap_or(Channel::Chat);
            match message::plan(app, tx, tenant, channel, &controls, &scope).await? {
                message::Plan::Settle(outcome) => outcome,
                message::Plan::Send(delivery) => {
                    *carrier = Some(carried_by(delivery.integration.id));
                    execution::mark_running(tx, execution, step).await?;
                    return Ok(Next::Message(delivery));
                }
            }
        }
        StepKind::InApp => in_app::run(tx, execution, step, &controls).await?,
        StepKind::Delay => delay::run(execution, row, &controls, &scope)?,
        StepKind::Digest => digest::run(tx, execution, step, &controls, &scope).await?,
        StepKind::Throttle => throttle::run(tx, execution, step, &controls, &scope).await?,
    };
    Ok(Next::Settle(outcome))
}

async fn is_finished(tx: &mut Tx, execution: &Execution, step: &Step) -> sqlx::Result<bool> {
    sqlx::query_scalar(
        "select exists(select 1 from workflow_execution_steps
            where execution_id = $1 and step_id = $2 and status in ('completed', 'skipped'))",
    )
    .bind(execution.id)
    .bind(&step.step_id)
    .fetch_one(&mut **tx)
    .await
}

async fn advance(app: &App, claim: &Claim, carrier: &mut Option<Carrier>) -> Result<bool, Failure> {
    let mut tx = app.tenant(claim.tenant).await?;
    let Some(execution) = execution::lock(&mut tx, claim).await? else {
        return Ok(false);
    };
    if execution.attempts > execution::MAX_ATTEMPTS {
        return Err(Failure::fatal(
            "internal_error",
            "The server stopped each time it ran this step.",
        ));
    }
    let Some(step) = execution.step() else {
        execution::complete(&mut tx, &execution).await?;
        tx.commit().await?;
        return Ok(false);
    };
    if is_finished(&mut tx, &execution, step).await? {
        let more = execution::proceed(&mut tx, &execution).await?;
        tx.commit().await?;
        return Ok(more);
    }
    let answer = match decide(app, &mut tx, &execution, step, carrier).await? {
        Next::Settle(outcome) => {
            let more = execution::settle(&mut tx, &execution, step, outcome).await?;
            tx.commit().await?;
            app.events_ready.notify_waiters();
            if step.kind == StepKind::InApp {
                announce(claim.tenant, &execution.subscriber_id);
            }
            return Ok(more);
        }
        Next::Email(request) => {
            tx.commit().await?;
            return email::deliver(app, claim, &execution, step, request).await;
        }
        Next::Request(call) => {
            tx.commit().await?;
            Outcome::done(http::perform(app, &execution, step, call).await?)
        }
        Next::Message(delivery) => {
            tx.commit().await?;
            message::send(app, &execution, &delivery).await?
        }
    };
    let mut tx = app.tenant(claim.tenant).await?;
    let Some(current) = execution::lock_step(&mut tx, claim, execution.step_index).await? else {
        return Ok(false);
    };
    let more = execution::settle(&mut tx, &current, step, answer).await?;
    tx.commit().await?;
    Ok(more)
}
