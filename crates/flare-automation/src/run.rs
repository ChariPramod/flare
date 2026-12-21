use crate::{
    contacts::{self, Contact},
    failure::Failure,
    flare_format,
    graph::{Branch, Graph},
    scope::Scope,
    settings::Settings,
    step::{Action, Step},
    store::read_graph,
};
use chrono::{DateTime, Utc};
use flare_core::{Tenant, db::Tx, outbox};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use uuid::Uuid;

pub const MAX_ATTEMPTS: i32 = 5;
const MAX_STEP_DATA: usize = 512 * 1024;
const BACKOFF_SECONDS: [i64; 4] = [5, 30, 120, 600];

#[derive(Clone, Copy, Debug)]
pub struct Claim {
    pub tenant: Tenant,
    pub run_id: Uuid,
    pub claim_id: Uuid,
    pub attempts: i32,
}

#[derive(Clone, Debug, sqlx::FromRow)]
struct Row {
    automation_id: Uuid,
    contact_id: Uuid,
    event_id: Uuid,
    definition: Value,
    graph: Option<Value>,
    settings: Value,
    current_step: Option<String>,
    attempts: i32,
    now: DateTime<Utc>,
}

#[derive(Clone, Debug)]
pub struct Run {
    pub id: Uuid,
    pub tenant: Tenant,
    pub automation_id: Uuid,
    pub contact_id: Uuid,
    pub event_id: Uuid,
    pub graph: Graph,
    pub settings: Settings,
    pub current_step: Option<String>,
    pub now: DateTime<Utc>,
}

#[derive(Debug, Default)]
pub struct Record {
    pub skipped: bool,
    pub output: Option<Value>,
    pub message_id: Option<Uuid>,
    pub matched_event_id: Option<Uuid>,
}

#[derive(Debug)]
pub enum Outcome {
    Done(Branch, Record),
    Wait {
        until: DateTime<Utc>,
        waiting_for: Option<String>,
    },
    Skip {
        reason: &'static str,
        output: Option<Value>,
    },
}

impl Outcome {
    pub fn done(output: Option<Value>) -> Self {
        Self::Done(
            Branch::Default,
            Record {
                output,
                ..Record::default()
            },
        )
    }

    pub fn skipped_step(reason: &str) -> Self {
        Self::Done(
            Branch::Default,
            Record {
                skipped: true,
                output: Some(json!({"skipped": true, "reason": reason})),
                ..Record::default()
            },
        )
    }
}

async fn lock_row(tx: &mut Tx, claim: &Claim) -> sqlx::Result<Option<Row>> {
    sqlx::query_as(
        "select automation_id, contact_id, event_id, definition, graph, settings, current_step, attempts,
            clock_timestamp() as now
         from automation_runs where id = $1 and claim_id = $2 and status in ('queued', 'waiting') for update",
    )
    .bind(claim.run_id)
    .bind(claim.claim_id)
    .fetch_optional(&mut **tx)
    .await
}

pub async fn lock(tx: &mut Tx, claim: &Claim) -> Result<Option<Run>, Failure> {
    let Some(row) = lock_row(tx, claim).await? else {
        return Ok(None);
    };
    let unreadable = |_| {
        Failure::fatal(
            "invalid_definition",
            "The stored automation definition can't be read.",
        )
    };
    Ok(Some(Run {
        id: claim.run_id,
        tenant: claim.tenant,
        automation_id: row.automation_id,
        contact_id: row.contact_id,
        event_id: row.event_id,
        graph: read_graph(row.graph.as_ref(), &row.definition).map_err(unreadable)?,
        settings: Settings::deserialize(&row.settings).map_err(|error| unreadable(error.into()))?,
        current_step: row.current_step,
        now: row.now,
    }))
}

pub async fn lock_step(tx: &mut Tx, claim: &Claim, step: &Step) -> Result<Option<Run>, Failure> {
    let run = lock(tx, claim).await?;
    Ok(run.filter(|run| run.current_step.as_ref() == Some(&step.key)))
}

pub async fn settle(
    tx: &mut Tx,
    run: &Run,
    step: &Step,
    outcome: Outcome,
) -> Result<bool, Failure> {
    match outcome {
        Outcome::Wait { until, waiting_for } => {
            park(tx, run, step, until, waiting_for).await?;
            Ok(false)
        }
        Outcome::Done(branch, record) => {
            save_step(tx, run, step, &record).await?;
            match run.graph.next(&step.key, branch) {
                Some(next) => {
                    proceed(tx, run, next).await?;
                    Ok(true)
                }
                None => {
                    finish(tx, run.tenant, run.id, "completed", None).await?;
                    Ok(false)
                }
            }
        }
        Outcome::Skip { reason, output } => {
            let record = Record {
                skipped: true,
                output: output.or_else(|| Some(json!({"skipped": true, "reason": reason}))),
                ..Record::default()
            };
            save_step(tx, run, step, &record).await?;
            finish(tx, run.tenant, run.id, "skipped", Some(reason)).await?;
            Ok(false)
        }
    }
}

async fn park(
    tx: &mut Tx,
    run: &Run,
    step: &Step,
    until: DateTime<Utc>,
    waiting_for: Option<String>,
) -> sqlx::Result<()> {
    sqlx::query(
        "insert into automation_steps(org_id, environment_id, run_id, step_id, type, status, started_at, wake_at)
         values ($1, $2, $3, $4, $5, 'waiting', $6, $7)
         on conflict (org_id, environment_id, run_id, step_id) do update set status = 'waiting',
            wake_at = excluded.wake_at, finished_at = null, error = null, error_code = null,
            started_at = case when automation_steps.status = 'waiting' then automation_steps.started_at else excluded.started_at end",
    )
    .bind(run.tenant.org_id)
    .bind(run.tenant.environment_id)
    .bind(run.id)
    .bind(&step.key)
    .bind(flare_format::kind(&step.action))
    .bind(run.now)
    .bind(until)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        "update automation_runs set status = 'waiting', next_step_at = $2, waiting_for = $3, attempts = 0,
            error = null, status_reason = null, claim_id = null, lease_until = null, updated_at = now() where id = $1",
    )
    .bind(run.id)
    .bind(until)
    .bind(waiting_for)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn save_step(tx: &mut Tx, run: &Run, step: &Step, record: &Record) -> sqlx::Result<()> {
    sqlx::query(
        "insert into automation_steps(org_id, environment_id, run_id, step_id, type, status, started_at,
            finished_at, message_id, matched_event_id, output)
         values ($1, $2, $3, $4, $5, $6, $7, clock_timestamp(), $8, $9, $10)
         on conflict (org_id, environment_id, run_id, step_id) do update set status = excluded.status,
            finished_at = excluded.finished_at, message_id = excluded.message_id,
            matched_event_id = excluded.matched_event_id, output = excluded.output, error = null, error_code = null",
    )
    .bind(run.tenant.org_id)
    .bind(run.tenant.environment_id)
    .bind(run.id)
    .bind(&step.key)
    .bind(flare_format::kind(&step.action))
    .bind(if record.skipped { "skipped" } else { "completed" })
    .bind(run.now)
    .bind(record.message_id)
    .bind(record.matched_event_id)
    .bind(&record.output)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn proceed(tx: &mut Tx, run: &Run, next: &str) -> sqlx::Result<()> {
    sqlx::query(
        "update automation_runs set status = 'queued', current_step = $2, next_step_at = now(), attempts = 1,
            error = null, status_reason = null, waiting_for = null,
            lease_until = clock_timestamp() + interval '2 minutes' + random() * interval '1 minute', updated_at = now() where id = $1",
    )
    .bind(run.id)
    .bind(next)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn finish(
    tx: &mut Tx,
    tenant: Tenant,
    run_id: Uuid,
    status: &str,
    reason: Option<&str>,
) -> sqlx::Result<()> {
    sqlx::query(
        "update automation_runs set status = $2, status_reason = $3, finished_at = clock_timestamp(), updated_at = now(),
            current_step = case when $2 = 'completed' and $3 is null then null else current_step end,
            error = null, waiting_for = null, claim_id = null, lease_until = null where id = $1",
    )
    .bind(run_id)
    .bind(status)
    .bind(reason)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        "update automation_steps set status = 'skipped', finished_at = clock_timestamp() where run_id = $1 and status = 'waiting'",
    )
    .bind(run_id)
    .execute(&mut **tx)
    .await?;
    if status == "completed" {
        outbox::emit(tx, tenant, "automation.completed", json!({"id": run_id})).await?;
    }
    Ok(())
}

pub async fn record_failure(tx: &mut Tx, claim: &Claim, failure: Failure) -> sqlx::Result<()> {
    let Some(row) = lock_row(tx, claim).await? else {
        return Ok(());
    };
    let (delay, attempts, message) = match failure {
        Failure::Pause { seconds, message } => (
            i64::try_from(seconds).unwrap_or(0),
            row.attempts - 1,
            message,
        ),
        Failure::Retry { code, message } => {
            let delay = usize::try_from(row.attempts - 1)
                .ok()
                .and_then(|retry| BACKOFF_SECONDS.get(retry));
            let Some(delay) = delay else {
                return fail(tx, claim, &row, code, &message).await;
            };
            (*delay, row.attempts, message)
        }
        Failure::Fatal { code, message } => return fail(tx, claim, &row, code, &message).await,
    };
    sqlx::query(
        "update automation_runs set attempts = $2, error = $3, claim_id = null, lease_until = null, updated_at = now(),
            next_step_at = clock_timestamp() + $4 * interval '1 second' where id = $1",
    )
    .bind(claim.run_id)
    .bind(attempts)
    .bind(message)
    .bind(delay)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn fail(
    tx: &mut Tx,
    claim: &Claim,
    row: &Row,
    code: &str,
    message: &str,
) -> sqlx::Result<()> {
    let step = read_graph(row.graph.as_ref(), &row.definition)
        .ok()
        .and_then(|graph| graph.step(row.current_step.as_deref()?).cloned());
    if let Some(step) = step {
        sqlx::query(
            "insert into automation_steps(org_id, environment_id, run_id, step_id, type, status, started_at, finished_at, error, error_code)
             values ($1, $2, $3, $4, $5, 'failed', $6, clock_timestamp(), $7, $8)
             on conflict (org_id, environment_id, run_id, step_id) do update set status = 'failed',
                finished_at = excluded.finished_at, error = excluded.error, error_code = excluded.error_code",
        )
        .bind(claim.tenant.org_id)
        .bind(claim.tenant.environment_id)
        .bind(claim.run_id)
        .bind(&step.key)
        .bind(flare_format::kind(&step.action))
        .bind(row.now)
        .bind(message)
        .bind(code)
        .execute(&mut **tx)
        .await?;
    }
    sqlx::query(
        "update automation_runs set status = 'failed', status_reason = $2, error = $3,
            finished_at = clock_timestamp(), updated_at = now(), waiting_for = null, claim_id = null, lease_until = null
         where id = $1",
    )
    .bind(claim.run_id)
    .bind(code)
    .bind(message)
    .execute(&mut **tx)
    .await?;
    outbox::emit(
        tx,
        claim.tenant,
        "automation.failed",
        json!({"id": claim.run_id, "automation_id": row.automation_id, "error": message, "code": code}),
    )
    .await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
struct StepRow {
    step_id: String,
    output: Option<String>,
    event_name: Option<String>,
    event_data: Option<String>,
    facts: Option<Value>,
}

pub struct Context {
    pub contact: Contact,
    pub fallbacks: Map<String, Value>,
    pub scope: Scope,
}

pub fn no_email_facts() -> Value {
    json!({
        "email_id": null, "sent": false, "delivered": false, "opened": false, "clicked": false,
        "bounced": false, "complained": false, "open_count": 0, "click_count": 0,
    })
}

pub async fn load_context(tx: &mut Tx, run: &Run) -> Result<Context, Failure> {
    let contact = contacts::load(tx, run.contact_id)
        .await?
        .ok_or_else(|| Failure::fatal("contact_not_found", "The contact no longer exists."))?;
    let fallbacks = contacts::fallbacks(tx).await?;
    let event: Value = sqlx::query_scalar("select data from automation_events where id = $1")
        .bind(run.event_id)
        .fetch_one(&mut **tx)
        .await?;
    let rows: Vec<StepRow> = sqlx::query_as(
        "select s.step_id, s.output::text, e.name as event_name, e.data::text as event_data, f.facts
         from automation_steps s
         left join automation_events e on e.id = s.matched_event_id
         left join lateral (
            select jsonb_build_object('email_id', m.id,
                'sent', m.sent_at is not null or coalesce(bool_or(r.sent_at is not null), false),
                'delivered', coalesce(bool_or(r.delivered_at is not null), false),
                'opened', coalesce(bool_or(r.opened_at is not null or r.clicked_at is not null), false),
                'clicked', coalesce(bool_or(r.clicked_at is not null), false),
                'bounced', coalesce(bool_or(r.bounced_at is not null), false),
                'complained', coalesce(bool_or(r.complained_at is not null), false),
                'open_count', coalesce(sum(r.open_count), 0), 'click_count', coalesce(sum(r.click_count), 0)) as facts
            from messages m left join message_recipients r on r.message_id = m.id
            where m.id = s.message_id group by m.id
         ) f on true
         where s.run_id = $1 and s.status in ('completed', 'skipped')",
    )
    .bind(run.id)
    .fetch_all(&mut **tx)
    .await?;
    let size: usize = rows
        .iter()
        .flat_map(|row| [&row.output, &row.event_data])
        .flatten()
        .map(String::len)
        .sum();
    if size > MAX_STEP_DATA {
        return Err(Failure::fatal(
            "step_data_too_large",
            format!(
                "The answers and events that earlier steps received total more than {} KiB.",
                MAX_STEP_DATA / 1024
            ),
        ));
    }
    let parse = |text: String| serde_json::from_str::<Value>(&text).map_err(anyhow::Error::from);
    let mut wait_events = BTreeMap::new();
    let mut steps = BTreeMap::new();
    for row in rows {
        if let (Some(name), Some(data)) = (row.event_name, row.event_data) {
            wait_events.insert(name, parse(data)?);
        }
        let data = match run.graph.step(&row.step_id).map(|step| &step.action) {
            Some(Action::SendEmail(_)) => Some(row.facts.unwrap_or_else(no_email_facts)),
            Some(Action::Webhook(_)) => row.output.map(parse).transpose()?,
            _ => None,
        };
        steps.extend(data.map(|data| (row.step_id, data)));
    }
    Ok(Context {
        scope: Scope {
            contact: contact.describe(&fallbacks),
            event,
            wait_events,
            steps,
        },
        contact,
        fallbacks,
    })
}
