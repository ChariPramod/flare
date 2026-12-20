use crate::{
    POLL, actions,
    failure::Failure,
    graph::Branch,
    run::{self, Claim, Context, Outcome, Record, Run},
    send::{self, Plan},
    step::{Action, Step},
    webhook,
};
use flare_core::{App, Tenant, db::Tx};
use serde_json::json;
use std::collections::HashMap;
use tokio::task::{self, JoinSet};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const MAX_RUNNING: usize = 32;
const MAX_RUNNING_PER_ORG: usize = 4;

pub struct Engine {
    pub app: App,
}

fn at_limit(running: &HashMap<task::Id, Uuid>) -> Vec<Uuid> {
    let mut counts = HashMap::new();
    for org_id in running.values() {
        *counts.entry(*org_id).or_insert(0) += 1;
    }
    counts
        .into_iter()
        .filter(|(_, count)| *count >= MAX_RUNNING_PER_ORG)
        .map(|(org_id, _)| org_id)
        .collect()
}

async fn claim(app: &App, full: &[Uuid]) -> sqlx::Result<Option<Claim>> {
    let claim_id = Uuid::new_v4();
    let found: Option<(Uuid, Uuid, Uuid, i32)> = sqlx::query_as(
        "with due as materialized (
            select head.id from (select distinct org_id from automations) org
            cross join lateral (
                select id, next_step_at from automation_runs
                where org_id = org.org_id and status in ('queued', 'waiting') and next_step_at <= now()
                    and (lease_until is null or lease_until < clock_timestamp())
                order by next_step_at, id limit 1 for update skip locked
            ) head
            where org.org_id <> all($2) order by head.next_step_at, head.id limit 1
         )
         update automation_runs set claim_id = $1, attempts = attempts + 1,
            lease_until = clock_timestamp() + interval '2 minutes' + random() * interval '1 minute'
         where id in (select id from due) returning id, org_id, environment_id, attempts",
    )
    .bind(claim_id)
    .bind(full)
    .fetch_optional(&app.db)
    .await?;
    Ok(
        found.map(|(run_id, org_id, environment_id, attempts)| Claim {
            tenant: Tenant {
                org_id,
                environment_id,
            },
            run_id,
            claim_id,
            attempts,
        }),
    )
}

pub async fn advance_runs(app: App, stop: CancellationToken) -> anyhow::Result<u64> {
    let mut tasks = JoinSet::new();
    let mut running = HashMap::new();
    let mut advanced = 0;
    loop {
        let woken = app.events_ready.notified();
        let claimed = if running.len() < MAX_RUNNING && !stop.is_cancelled() {
            claim(&app, &at_limit(&running)).await
        } else {
            Ok(None)
        };
        match claimed {
            Ok(Some(claim)) => {
                let task = tasks.spawn(advance_run(app.clone(), claim));
                running.insert(task.id(), claim.tenant.org_id);
                advanced += 1;
                continue;
            }
            Ok(None) if running.is_empty() => return Ok(advanced),
            Ok(None) => {}
            Err(error) if running.is_empty() => return Err(error.into()),
            Err(error) => tracing::error!(error = %error, "could not claim an automation run"),
        }
        tokio::select! {
            Some(ended) = tasks.join_next_with_id() => {
                let id = match ended {
                    Ok((id, Ok(()))) => id,
                    Ok((id, Err(error))) => {
                        tracing::error!(error = %format!("{error:#}"), "an automation run stopped");
                        id
                    }
                    Err(error) => {
                        tracing::error!(error = %error, "an automation run stopped");
                        error.id()
                    }
                };
                running.remove(&id);
            }
            () = woken => {}
            () = tokio::time::sleep(POLL) => {}
        }
    }
}

async fn advance_run(app: App, claim: Claim) -> anyhow::Result<()> {
    let engine = Engine { app };
    if let Err(failure) = engine.advance_until_parked(&claim).await {
        let mut tx = engine.app.tenant(claim.tenant).await?;
        run::record_failure(&mut tx, &claim, failure).await?;
        tx.commit().await?;
    }
    Ok(())
}

impl Engine {
    async fn advance_until_parked(&self, claim: &Claim) -> Result<(), Failure> {
        if claim.attempts > run::MAX_ATTEMPTS {
            return Err(Failure::fatal(
                "internal_error",
                "The server stopped each time it ran this step.",
            ));
        }
        while self.advance(claim).await? {}
        Ok(())
    }

    async fn advance(&self, claim: &Claim) -> Result<bool, Failure> {
        let mut tx = self.app.tenant(claim.tenant).await?;
        let Some(run) = run::lock(&mut tx, claim).await? else {
            return Ok(false);
        };
        let Some(key) = run.current_step.as_deref() else {
            run::finish(&mut tx, run.tenant, run.id, "completed", None).await?;
            tx.commit().await?;
            return Ok(false);
        };
        let step = run.graph.step(key).ok_or_else(|| {
            Failure::fatal(
                "invalid_definition",
                format!("The step \"{key}\" is missing from the automation."),
            )
        })?;
        step.action.check_condition()?;
        let context = run::load_context(&mut tx, &run).await?;
        let gone = context.contact.deleted_at.is_some() && step.action.needs_contact();
        let outcome = match &step.action {
            _ if gone => Outcome::Skip {
                reason: "contact_deleted",
                output: None,
            },
            Action::SendEmail(config) => {
                match send::plan(&self.app, &mut tx, &run, config, &context).await? {
                    Plan::Settle(outcome) => outcome,
                    Plan::Send {
                        request,
                        campaign,
                        output,
                    } => {
                        tx.commit().await?;
                        return self.deliver(claim, step, request, campaign, output).await;
                    }
                }
            }
            Action::Webhook(config) => {
                let call = webhook::plan(&self.app, &run, step, config, &context);
                tx.commit().await?;
                return self.call_webhook(claim, step, call).await;
            }
            _ => perform(&mut tx, &run, step, &context).await?,
        };
        let more = run::settle(&mut tx, &run, step, outcome).await?;
        tx.commit().await?;
        self.app.events_ready.notify_waiters();
        Ok(more)
    }
}

async fn perform(
    tx: &mut Tx,
    run: &Run,
    step: &Step,
    context: &Context,
) -> Result<Outcome, Failure> {
    match &step.action {
        Action::Condition(condition) => {
            let met = condition.matches(&context.scope, &context.scope);
            let branch = if met {
                Branch::ConditionMet
            } else {
                Branch::ConditionNotMet
            };
            Ok(Outcome::Done(
                branch,
                Record {
                    output: Some(json!({"condition_met": met})),
                    ..Record::default()
                },
            ))
        }
        Action::Delay(config) => {
            let seconds = crate::duration::parse(&config.duration).unwrap_or(0);
            actions::delay(tx, run, step, seconds).await
        }
        Action::WaitForEvent(config) => {
            actions::wait_for_event(tx, run, step, config, context).await
        }
        Action::SkipRepeats(config) => actions::skip_repeats(tx, run, step, config).await,
        Action::AddToSegment(config) => actions::add_to_segment(tx, run, config).await,
        Action::TopicUpdate(config) => actions::topic_update(tx, run, config, context).await,
        Action::ContactUpdate(config) => actions::contact_update(tx, run, config, context).await,
        Action::ContactDelete(_) => actions::contact_delete(tx, run).await,
        Action::Trigger(_) | Action::SendEmail(_) | Action::Webhook(_) => Ok(Outcome::done(None)),
    }
}
