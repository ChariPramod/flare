use crate::{
    contacts, duration, run,
    settings::{ReEntry, ReEntryRule, Settings},
    store::{read_graph, write_graph},
};
use anyhow::Context;
use chrono::{DateTime, Utc};
use flare_core::{
    App, Tenant,
    consent::Source,
    db::{Tx, advisory_lock},
};
use flare_mail::address::Mailbox;
use serde::Deserialize;
use serde_json::Value;
use std::time::{Duration, Instant};
use uuid::Uuid;

const EVENTS_PER_TURN: i64 = 50;
const TURN: Duration = Duration::from_millis(250);
const RUNS_PER_HOUR: i64 = 100;
const LOOP_REASON: &str = "loop_detected";

#[derive(sqlx::FromRow)]
struct OutboxRow {
    id: Uuid,
    #[sqlx(rename = "type")]
    kind: String,
    data: Value,
    internal: bool,
}

impl OutboxRow {
    fn id_at(&self, field: &str) -> Option<Uuid> {
        self.data[field].as_str()?.parse().ok()
    }

    fn can_trigger(&self) -> bool {
        let by_machine = self.data["automated"] == true
            && matches!(self.kind.as_str(), "email.opened" | "email.clicked");
        !self.internal
            && !by_machine
            && (self.kind.starts_with("contact.") || self.kind.starts_with("email."))
    }
}

fn tenant((org_id, environment_id): (Uuid, Uuid)) -> Tenant {
    Tenant {
        org_id,
        environment_id,
    }
}

pub async fn copy_platform_events(app: App) -> anyhow::Result<u64> {
    let tenants: Vec<(Uuid, Uuid)> = sqlx::query_as(
        "with recursive tenants as (
            (select org_id, environment_id from event_outbox where automation_dispatched_at is null
             order by org_id, environment_id limit 1)
            union all
            select next.org_id, next.environment_id from tenants cross join lateral (
                select o.org_id, o.environment_id from event_outbox o where o.automation_dispatched_at is null
                    and (o.org_id, o.environment_id) > (tenants.org_id, tenants.environment_id)
                order by o.org_id, o.environment_id limit 1
            ) next
         ) select org_id, environment_id from tenants",
    )
    .fetch_all(&app.db)
    .await?;
    let mut copied = 0;
    for tenant in tenants.into_iter().map(tenant) {
        match copy_batch(&app, tenant).await {
            Ok(done) => copied += done,
            Err(error) => {
                tracing::error!(org = %tenant.org_id, error = %format!("{error:#}"), "events could not be copied");
            }
        }
    }
    if copied > 0 {
        app.events_ready.notify_waiters();
    }
    Ok(copied)
}

async fn copy_batch(app: &App, tenant: Tenant) -> anyhow::Result<u64> {
    let mut tx = app.tenant(tenant).await?;
    let rows: Vec<OutboxRow> = sqlx::query_as(
        "select id, type, data, target_endpoint_id is not null or test as internal from event_outbox
         where automation_dispatched_at is null order by created_at, id limit $1 for update skip locked",
    )
    .bind(EVENTS_PER_TURN)
    .fetch_all(&mut *tx)
    .await?;
    let triggers: Vec<String> =
        sqlx::query_scalar("select distinct definition->>'trigger' from automations where enabled")
            .fetch_all(&mut *tx)
            .await?;
    for row in rows.iter().filter(|row| row.can_trigger()) {
        let wanted = triggers.contains(&row.kind);
        let Some((contact_id, caused_by)) = subject_of(app, &mut tx, tenant, row, wanted).await?
        else {
            continue;
        };
        sqlx::query(
            "insert into automation_events(org_id, environment_id, contact_id, name, external_id, data, created_at, caused_by_run_id)
             select o.org_id, o.environment_id, $2, o.type, 'outbox:' || o.id, o.data, o.created_at, $3
             from event_outbox o where o.id = $1 and ($4 or exists(select 1 from automation_runs r
                where r.contact_id = $2 and r.status in ('queued', 'waiting')))
             on conflict (org_id, environment_id, external_id) do nothing",
        )
        .bind(row.id)
        .bind(contact_id)
        .bind(caused_by)
        .bind(wanted)
        .execute(&mut *tx)
        .await?;
    }
    let ids: Vec<Uuid> = rows.iter().map(|row| row.id).collect();
    sqlx::query("update event_outbox set automation_dispatched_at = now() where id = any($1)")
        .bind(&ids)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(ids.len() as u64)
}

async fn subject_of(
    app: &App,
    tx: &mut Tx,
    tenant: Tenant,
    row: &OutboxRow,
    wanted: bool,
) -> anyhow::Result<Option<(Uuid, Option<Uuid>)>> {
    if row.kind == "email.received" {
        return Ok(sender_of(app, tx, tenant, row, wanted)
            .await?
            .map(|id| (id, None)));
    }
    if row.kind.starts_with("contact.") {
        let Some(id) = row.id_at("id") else {
            return Ok(None);
        };
        let known: Option<Uuid> = sqlx::query_scalar("select id from contacts where id = $1")
            .bind(id)
            .fetch_optional(&mut **tx)
            .await?;
        return Ok(known.map(|id| (id, row.id_at("automation_run_id"))));
    }
    let Some(email_id) = row.id_at("email_id") else {
        return Ok(None);
    };
    let found: Option<(Option<Uuid>, Option<Uuid>)> = sqlx::query_as(
        "select coalesce(m.contact_id, (select id from contacts where email = lower($2) and deleted_at is null)),
            m.automation_run_id from messages m where m.id = $1",
    )
    .bind(email_id)
    .bind(row.data["recipient"].as_str())
    .fetch_optional(&mut **tx)
    .await?;
    Ok(found.and_then(|(contact_id, run_id)| Some((contact_id?, run_id))))
}

async fn sender_of(
    app: &App,
    tx: &mut Tx,
    tenant: Tenant,
    row: &OutboxRow,
    wanted: bool,
) -> anyhow::Result<Option<Uuid>> {
    let sender = row.data["from"]
        .as_str()
        .and_then(|from| Mailbox::parse(from).ok());
    let Some(sender) = sender else {
        return Ok(None);
    };
    let automated: Option<bool> =
        sqlx::query_scalar("select automated from inbound_messages where id = $1")
            .bind(row.id_at("inbound_id").or_else(|| row.id_at("email_id")))
            .fetch_optional(&mut **tx)
            .await?;
    if automated == Some(true) {
        return Ok(None);
    }
    let email = sender.address.to_lowercase();
    if wanted {
        return Ok(Some(
            contacts::find_or_create(app, tx, tenant, &email, Source::Automation).await?,
        ));
    }
    Ok(contacts::load_by_email(tx, &email)
        .await?
        .map(|contact| contact.id))
}

#[derive(sqlx::FromRow)]
struct Event {
    id: Uuid,
    contact_id: Uuid,
    name: String,
    created_at: DateTime<Utc>,
    caused_by_run_id: Option<Uuid>,
}

pub async fn dispatch_events(app: App) -> anyhow::Result<u64> {
    let tenants: Vec<(Uuid, Uuid)> = sqlx::query_as(
        "with recursive tenants as (
            (select org_id, environment_id from automation_events where dispatched_at is null
             order by org_id, environment_id limit 1)
            union all
            select next.org_id, next.environment_id from tenants cross join lateral (
                select e.org_id, e.environment_id from automation_events e where e.dispatched_at is null
                    and (e.org_id, e.environment_id) > (tenants.org_id, tenants.environment_id)
                order by e.org_id, e.environment_id limit 1
            ) next
         ) select org_id, environment_id from tenants",
    )
    .fetch_all(&app.db)
    .await?;
    let mut dispatched = 0;
    for tenant in tenants.into_iter().map(tenant) {
        let done = dispatch_batch(&app, tenant).await?;
        if done > 0 {
            app.events_ready.notify_waiters();
        }
        dispatched += done;
    }
    Ok(dispatched)
}

async fn dispatch_batch(app: &App, tenant: Tenant) -> sqlx::Result<u64> {
    let started = Instant::now();
    let first_of_each_contact: Vec<Uuid> = sqlx::query_scalar(
        "select id from (
            select distinct on (contact_id) id, created_at from (
                select id, contact_id, created_at from automation_events
                where org_id = $1 and environment_id = $2 and dispatched_at is null order by created_at, id limit $3
            ) oldest order by contact_id, created_at, id
         ) first order by created_at, id",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(EVENTS_PER_TURN)
    .fetch_all(&app.db)
    .await?;
    let mut dispatched = 0;
    for id in first_of_each_contact {
        match dispatch(app, tenant, id).await {
            Ok(done) => dispatched += u64::from(done),
            Err(error) => {
                tracing::error!(event = %id, error = %format!("{error:#}"), "event dispatch failed");
            }
        }
        if started.elapsed() > TURN {
            break;
        }
    }
    Ok(dispatched)
}

async fn dispatch(app: &App, tenant: Tenant, id: Uuid) -> anyhow::Result<bool> {
    let mut tx = app.tenant(tenant).await?;
    let event: Option<Event> = sqlx::query_as(
        "select id, contact_id, name, created_at, caused_by_run_id from automation_events
         where id = $1 and dispatched_at is null for update skip locked",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(event) = event else {
        return Ok(false);
    };
    advisory_lock(&mut tx, &format!("{}/automation-contact", event.contact_id)).await?;
    let automations = triggered(&mut tx, &event).await?;
    notify_runs(&mut tx, tenant, &event).await?;
    for automation in automations {
        start_run(&mut tx, tenant, &event, &automation).await?;
    }
    sqlx::query("update automation_events set dispatched_at = now() where id = $1")
        .bind(event.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(true)
}

#[derive(sqlx::FromRow)]
struct Triggered {
    id: Uuid,
    definition: Value,
    graph: Option<Value>,
    settings: Value,
    revision: i32,
}

async fn triggered(tx: &mut Tx, event: &Event) -> sqlx::Result<Vec<Triggered>> {
    sqlx::query_as(
        "select id, definition, graph, settings, revision from automations
         where enabled and definition->>'trigger' = $1 and created_at <= $2 order by id for share",
    )
    .bind(&event.name)
    .bind(event.created_at)
    .fetch_all(&mut **tx)
    .await
}

async fn notify_runs(tx: &mut Tx, tenant: Tenant, event: &Event) -> anyhow::Result<()> {
    let runs: Vec<(Uuid, Value)> = sqlx::query_as(
        "select r.id, r.settings from automation_runs r
         join automation_events t on t.id = r.event_id and t.created_at <= $2
         where r.contact_id = $1 and r.status in ('queued', 'waiting') and r.event_id <> $3
         order by r.id for update of r",
    )
    .bind(event.contact_id)
    .bind(event.created_at)
    .bind(event.id)
    .fetch_all(&mut **tx)
    .await?;
    for (run_id, settings) in runs {
        let settings = Settings::deserialize(settings).context("unreadable run settings")?;
        let ends = [
            (settings.goal_events, "goal_reached"),
            (settings.exit_events, "exit_event"),
        ]
        .into_iter()
        .find(|(events, _)| events.contains(&event.name));
        if let Some((_, reason)) = ends {
            run::finish(tx, tenant, run_id, "completed", Some(reason)).await?;
        }
    }
    sqlx::query(
        "update automation_runs set next_step_at = now() where contact_id = $1 and status = 'waiting'
            and (waiting_for = $2 or graph is null)",
    )
    .bind(event.contact_id)
    .bind(&event.name)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn start_run(
    tx: &mut Tx,
    tenant: Tenant,
    event: &Event,
    automation: &Triggered,
) -> anyhow::Result<()> {
    let settings =
        Settings::deserialize(&automation.settings).context("unreadable automation settings")?;
    if !may_enter(tx, event, automation.id, &settings.re_entry).await? {
        return Ok(());
    }
    let graph = match read_graph(automation.graph.as_ref(), &automation.definition) {
        Ok(graph) => graph,
        Err(error) => {
            tracing::error!(automation = %automation.id, error = %error, "unreadable automation");
            return Ok(());
        }
    };
    let stopped = match loop_error(tx, event, automation.id).await? {
        Some(error) => Some(error),
        None => rate_error(tx, event, automation.id).await?,
    };
    sqlx::query(
        "insert into automation_runs(org_id, environment_id, automation_id, contact_id, event_id, definition, graph,
            settings, revision, current_step, status, status_reason, error, finished_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, case when $11::text is null then 'queued' else 'skipped' end,
            case when $11::text is null then null else $12 end, $11, case when $11::text is null then null else now() end)
         on conflict (automation_id, event_id) do nothing",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(automation.id)
    .bind(event.contact_id)
    .bind(event.id)
    .bind(&automation.definition)
    .bind(write_graph(&graph, automation.revision))
    .bind(&automation.settings)
    .bind(automation.revision)
    .bind(graph.first_step())
    .bind(stopped)
    .bind(LOOP_REASON)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn may_enter(
    tx: &mut Tx,
    event: &Event,
    automation_id: Uuid,
    re_entry: &ReEntry,
) -> sqlx::Result<bool> {
    let window = match re_entry.rule {
        ReEntryRule::Always => return Ok(true),
        ReEntryRule::Once => None,
        ReEntryRule::OncePerInterval => re_entry.interval.as_deref().and_then(duration::parse),
    };
    let entered: bool = sqlx::query_scalar(
        "select exists(select 1 from automation_runs where automation_id = $1 and contact_id = $2 and event_id <> $3
            and ($4::bigint is null or created_at > now() - $4 * interval '1 second'))",
    )
    .bind(automation_id)
    .bind(event.contact_id)
    .bind(event.id)
    .bind(window)
    .fetch_one(&mut **tx)
    .await?;
    Ok(!entered)
}

async fn loop_error(
    tx: &mut Tx,
    event: &Event,
    automation_id: Uuid,
) -> sqlx::Result<Option<String>> {
    let Some(cause) = event.caused_by_run_id else {
        return Ok(None);
    };
    let repeated: bool = sqlx::query_scalar(
        "with recursive chain(run_id, automation_id, depth) as (
            select id, automation_id, 1 from automation_runs where id = $1
            union all
            select parent.id, parent.automation_id, chain.depth + 1 from chain
            join automation_runs child on child.id = chain.run_id
            join automation_events cause on cause.id = child.event_id
            join automation_runs parent on parent.id = cause.caused_by_run_id
            where chain.depth < 50
         ) select exists(select 1 from chain where automation_id = $2)",
    )
    .bind(cause)
    .bind(automation_id)
    .fetch_one(&mut **tx)
    .await?;
    Ok(repeated.then(|| {
        format!(
            "Stopped to prevent a loop: run {cause} of this automation, or of one it started, caused the \"{}\" event that triggers it again.",
            event.name
        )
    }))
}

async fn rate_error(
    tx: &mut Tx,
    event: &Event,
    automation_id: Uuid,
) -> sqlx::Result<Option<String>> {
    let recent: i64 = sqlx::query_scalar(
        "select count(*) from automation_runs where automation_id = $1 and contact_id = $2
            and created_at > now() - interval '1 hour' and status <> 'skipped'",
    )
    .bind(automation_id)
    .bind(event.contact_id)
    .fetch_one(&mut **tx)
    .await?;
    Ok((recent >= RUNS_PER_HOUR).then(|| {
        format!("Stopped to prevent a loop: this contact started {RUNS_PER_HOUR} runs of this automation within an hour.")
    }))
}
