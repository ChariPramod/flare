use super::{
    audience::{assign_variants, drop_answered, plan_for_many, refusal, skip_refused, snapshot},
    compose::{Composer, Person, engine_principal},
    model::{Broadcast, Metric},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Principal, Result, Tenant,
    db::{Tx, advisory_lock},
    outbox,
};
use flare_delivery::{Prepared, commit, policy::lock_policy};
use futures::{StreamExt, future::ready, stream};
use serde_json::json;
use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant},
};
use uuid::Uuid;

const BROADCASTS: i64 = 8;
const CONCURRENT_BROADCASTS: usize = 4;
const CONCURRENT_RENDERS: usize = 4;
const CHUNK: usize = 25;
const TURN: Duration = Duration::from_secs(2);
const RETRY_SECONDS: i64 = 60;
const UNSENT_TEST_SECONDS: i32 = 10;
const NO_RESULT_SECONDS: i32 = 300;
const MAX_EXTRA_WAIT: i32 = 86_400;

#[derive(sqlx::FromRow)]
struct Due {
    id: Uuid,
    org_id: Uuid,
    environment_id: Uuid,
    claimed_at: DateTime<Utc>,
}

pub async fn run(app: &App) -> anyhow::Result<u64> {
    let due: Vec<Due> = sqlx::query_as(
        "with due as materialized (
            select id from broadcasts where status in ('scheduled', 'sending') and next_dispatch_at <= now()
            order by next_dispatch_at limit $1 for update skip locked)
         update broadcasts set next_dispatch_at = now() + interval '60 seconds'
         where id in (select id from due) returning id, org_id, environment_id, now() as claimed_at",
    )
    .bind(BROADCASTS)
    .fetch_all(&app.db)
    .await?;
    let count = due.len() as u64;
    stream::iter(due)
        .for_each_concurrent(CONCURRENT_BROADCASTS, |due| async move {
            let tenant = Tenant {
                org_id: due.org_id,
                environment_id: due.environment_id,
            };
            if let Err(error) = step(app, tenant, &due).await {
                tracing::error!(broadcast = %due.id, %error, "broadcast step failed");
                let pause = Pause::unexpected();
                if let Err(error) = pause.apply(app, tenant, due.id).await {
                    tracing::error!(broadcast = %due.id, %error, "broadcast could not be postponed");
                }
            }
        })
        .await;
    Ok(count)
}

struct Pause {
    seconds: i64,
    reason: String,
}

impl Pause {
    fn unexpected() -> Self {
        Self {
            seconds: RETRY_SECONDS,
            reason: "An unexpected error paused the broadcast. It continues by itself.".into(),
        }
    }

    async fn apply(&self, app: &App, tenant: Tenant, id: Uuid) -> Result<()> {
        let mut tx = app.tenant(tenant).await?;
        sqlx::query(
            "update broadcasts set error = $2, next_dispatch_at = now() + $3 * interval '1 second', updated_at = now()
             where id = $1 and status in ('scheduled', 'sending')",
        )
        .bind(id)
        .bind(&self.reason)
        .bind(self.seconds as f64)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(())
    }
}

enum Verdict {
    Pause(Pause),
    Fail(String),
}

fn judge(error: ApiError) -> Verdict {
    let status = error.status.as_u16();
    let reason = |error: &ApiError| {
        format!("{}: {}", error.name, error.message)
            .chars()
            .take(500)
            .collect()
    };
    match status {
        403 | 429 => {
            let wait = error
                .retry_after
                .unwrap_or(if status == 429 { 60 } else { 300 });
            Verdict::Pause(Pause {
                seconds: wait.clamp(60, 3600) as i64,
                reason: reason(&error),
            })
        }
        409 => Verdict::Pause(Pause {
            seconds: 5,
            reason: reason(&error),
        }),
        500.. => {
            tracing::error!(%error, "broadcast email could not be submitted");
            Verdict::Pause(Pause::unexpected())
        }
        _ => Verdict::Fail(error.message.chars().take(500).collect()),
    }
}

async fn start(app: &App, tenant: Tenant, due: &Due) -> Result<()> {
    let id = due.id;
    let mut tx = app.tenant(tenant).await?;
    advisory_lock(&mut tx, &format!("{id}/audience")).await?;
    let mut broadcast = Broadcast::find(&mut tx, id).await?;
    if broadcast.status != "scheduled" {
        return Ok(());
    }
    plan_for_many(&mut tx).await?;
    if broadcast.audience_pending {
        snapshot(&mut tx, tenant, &broadcast).await?;
    } else {
        broadcast = Broadcast::lock(&mut tx, id).await?;
        drop_answered(&mut tx, &broadcast).await?;
    }
    skip_refused(&mut tx, id).await?;
    assign_variants(&mut tx, &broadcast).await?;
    let current = Broadcast::lock(&mut tx, id).await?;
    let postponed = current.scheduled_at.is_some_and(|at| at > due.claimed_at);
    if current.status != "scheduled" || current.updated_at != broadcast.updated_at || postponed {
        return Ok(());
    }
    sqlx::query(
        "update broadcasts set status = 'sending', started_at = now(), audience_pending = false, error = null,
            updated_at = now() where id = $1",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    outbox::emit(
        &mut tx,
        tenant,
        "broadcast.started",
        json!({"id": id, "name": broadcast.name}),
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

async fn step(app: &App, tenant: Tenant, due: &Due) -> Result<()> {
    start(app, tenant, due).await?;
    let mut tx = app.tenant(tenant).await?;
    let broadcast = Broadcast::lock(&mut tx, due.id).await?;
    if broadcast.status != "sending" {
        return Ok(());
    }
    let people: Vec<Person> = sqlx::query_as(
        "select r.contact_id, c.email, c.first_name, c.last_name, c.properties, coalesce(r.variant, b.winner) as variant
         from broadcast_recipients r join broadcasts b on b.id = r.broadcast_id
            cross join lateral (select * from contacts where id = r.contact_id offset 0) c
         where r.broadcast_id = $1 and r.status = 'pending'
            and (b.variants = '[]' or r.variant is not null or b.winner is not null)
         order by r.contact_id limit $2",
    )
    .bind(due.id)
    .bind(broadcast.rate_per_second)
    .fetch_all(&mut *tx)
    .await?;
    if people.is_empty() {
        conclude(&mut tx, tenant, &broadcast).await?;
        tx.commit().await?;
        return Ok(());
    }
    let composer = Arc::new(Composer::load(&mut tx, broadcast).await?);
    tx.commit().await?;
    let principal = engine_principal(tenant);
    let (composer, principal) = (&composer, &principal);
    let started = Instant::now();
    let mut people = people.into_iter();
    loop {
        let group: Vec<Person> = people.by_ref().take(CHUNK).collect();
        let mut prepared: Vec<(Uuid, Result<Prepared>)> = stream::iter(group)
            .take_while(|_: &Person| ready(started.elapsed() < TURN))
            .map(|person| async move {
                let contact = person.contact_id;
                (contact, composer.compose(app, tenant, person).await)
            })
            .buffer_unordered(CONCURRENT_RENDERS)
            .map(|(contact, request)| async move {
                let prepared = match request {
                    Ok(request) => composer.prepare(app, principal, contact, request).await,
                    Err(error) => Err(error),
                };
                (contact, prepared)
            })
            .buffer_unordered(CHUNK)
            .collect()
            .await;
        if prepared.is_empty() {
            break;
        }
        prepared.sort_by_key(|(_, result)| result.is_err());
        match submit(app, principal, due.id, prepared).await? {
            Progress::Continue => {}
            Progress::Stopped => return Ok(()),
            Progress::Paused(pause) => return pause.apply(app, tenant, due.id).await,
        }
    }
    let mut tx = app.tenant(tenant).await?;
    sqlx::query(
        "update broadcasts set next_dispatch_at = greatest(now(), $2 + interval '1 second'), error = null
         where id = $1 and status = 'sending'",
    )
    .bind(due.id)
    .bind(due.claimed_at)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

enum Progress {
    Continue,
    Stopped,
    Paused(Pause),
}

async fn submit(
    app: &App,
    principal: &Principal,
    id: Uuid,
    batch: Vec<(Uuid, Result<Prepared>)>,
) -> Result<Progress> {
    let mut tx = app.tenant(principal.tenant).await?;
    lock_policy(&mut tx, principal.tenant).await?;
    let status: String =
        sqlx::query_scalar("select status from broadcasts where id = $1 for share")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    if status != "sending" {
        return Ok(Progress::Stopped);
    }
    let contacts: Vec<Uuid> = batch.iter().map(|(contact, _)| *contact).collect();
    let pending: HashMap<Uuid, Option<String>> = sqlx::query_as(concat!(
        "select r.contact_id, ",
        refusal!(),
        " from broadcast_recipients r join broadcasts b on b.id = r.broadcast_id
            cross join lateral (select * from contacts c where c.id = r.contact_id offset 0) contacts
         where r.broadcast_id = $1 and r.contact_id = any($2) and r.status = 'pending'
         order by r.contact_id for update of r"
    ))
    .bind(id)
    .bind(&contacts)
    .fetch_all(&mut *tx)
    .await?
    .into_iter()
    .collect();
    let mut progress = Progress::Continue;
    for (contact, prepared) in batch {
        let Some(refused) = pending.get(&contact) else {
            continue;
        };
        if let Some(reason) = refused {
            settle(&mut tx, id, contact, "skipped", None, Some(reason)).await?;
            continue;
        }
        sqlx::query("savepoint recipient").execute(&mut *tx).await?;
        let outcome = match prepared {
            Ok(prepared) => commit(app, &mut tx, principal, prepared).await,
            Err(error) => Err(error),
        };
        match outcome.map(|outcome| outcome.data.first().map(|accepted| accepted.id)) {
            Ok(message) => settle(&mut tx, id, contact, "queued", message, None).await?,
            Err(error) => {
                sqlx::query("rollback to savepoint recipient")
                    .execute(&mut *tx)
                    .await?;
                match judge(error) {
                    Verdict::Pause(pause) => {
                        progress = Progress::Paused(pause);
                        break;
                    }
                    Verdict::Fail(message) => {
                        settle(&mut tx, id, contact, "failed", None, Some(&message)).await?;
                    }
                }
            }
        }
    }
    tx.commit().await?;
    app.mail_ready.notify_waiters();
    app.events_ready.notify_waiters();
    Ok(progress)
}

async fn settle(
    tx: &mut Tx,
    broadcast: Uuid,
    contact: Uuid,
    status: &str,
    message: Option<Uuid>,
    error: Option<&str>,
) -> Result<()> {
    sqlx::query(
        "update broadcast_recipients set status = $3, message_id = $4, error = $5
         where broadcast_id = $1 and contact_id = $2",
    )
    .bind(broadcast)
    .bind(contact)
    .bind(status)
    .bind(message)
    .bind(error)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn conclude(tx: &mut Tx, tenant: Tenant, broadcast: &Broadcast) -> Result<()> {
    let waiting: bool = sqlx::query_scalar(
        "select exists(select 1 from broadcast_recipients where broadcast_id = $1 and status = 'pending')",
    )
    .bind(broadcast.id)
    .fetch_one(&mut **tx)
    .await?;
    if !waiting {
        sqlx::query(
            "update broadcasts set status = 'sent', finished_at = now(), next_dispatch_at = null, error = null,
                updated_at = now() where id = $1",
        )
        .bind(broadcast.id)
        .execute(&mut **tx)
        .await?;
        outbox::emit(
            tx,
            tenant,
            "broadcast.sent",
            json!({"id": broadcast.id, "name": broadcast.name}),
        )
        .await?;
        return Ok(());
    }
    let Some(after) = broadcast.decide_after_seconds else {
        return Ok(());
    };
    match broadcast.decide_at {
        None => {
            let unsent: bool = sqlx::query_scalar(
                "select exists(select 1 from messages
                 where broadcast_id = $1 and delivery_started_at is null and delivery_finished_at is null)",
            )
            .bind(broadcast.id)
            .fetch_one(&mut **tx)
            .await?;
            if unsent {
                return look_again(tx, broadcast.id, UNSENT_TEST_SECONDS).await;
            }
            sqlx::query(
                "update broadcasts set decide_at = now() + $2 * interval '1 second' where id = $1",
            )
            .bind(broadcast.id)
            .bind(f64::from(after))
            .execute(&mut **tx)
            .await?;
            look_again(tx, broadcast.id, after).await
        }
        Some(at) if at > Utc::now() => {
            sqlx::query("update broadcasts set next_dispatch_at = decide_at where id = $1")
                .bind(broadcast.id)
                .execute(&mut **tx)
                .await?;
            Ok(())
        }
        Some(at) => {
            let winner = winner(tx, broadcast).await?;
            let extra = chrono::Duration::seconds(after.min(MAX_EXTRA_WAIT).into());
            if winner.is_none() && Utc::now() < at + extra {
                return look_again(tx, broadcast.id, after.min(NO_RESULT_SECONDS)).await;
            }
            decide(tx, tenant, broadcast, winner).await
        }
    }
}

async fn look_again(tx: &mut Tx, id: Uuid, seconds: i32) -> Result<()> {
    sqlx::query(
        "update broadcasts set next_dispatch_at = now() + $2 * interval '1 second' where id = $1",
    )
    .bind(id)
    .bind(f64::from(seconds))
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn decide(
    tx: &mut Tx,
    tenant: Tenant,
    broadcast: &Broadcast,
    winner: Option<i16>,
) -> Result<()> {
    let sent = winner.unwrap_or(0);
    sqlx::query(
        "update broadcasts set winner = $2, next_dispatch_at = now(), updated_at = now() where id = $1",
    )
    .bind(broadcast.id)
    .bind(winner)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        "update broadcast_recipients set variant = $2
         where broadcast_id = $1 and status = 'pending' and variant is null",
    )
    .bind(broadcast.id)
    .bind(sent)
    .execute(&mut **tx)
    .await?;
    let name = |index: i16| broadcast.variants.get(index as usize).map(|v| &v.name);
    outbox::emit(
        tx,
        tenant,
        "broadcast.winner_chosen",
        json!({"id": broadcast.id, "name": broadcast.name, "winner": winner.and_then(name), "sent": name(sent)}),
    )
    .await?;
    Ok(())
}

async fn winner(tx: &mut Tx, broadcast: &Broadcast) -> Result<Option<i16>> {
    let clicks = broadcast.winner_metric == Some(Metric::Click);
    let winner: Option<i16> = sqlx::query_scalar(
        "select r.variant from broadcast_recipients r
         join message_recipients m on m.message_id = r.message_id
         where r.broadcast_id = $1 and r.variant is not null
         group by r.variant having count(case when $2 then m.clicked_at else m.opened_at end) > 0
         order by count(case when $2 then m.clicked_at else m.opened_at end)::float8 / count(*) desc, r.variant limit 1",
    )
    .bind(broadcast.id)
    .bind(clicks)
    .fetch_optional(&mut **tx)
    .await?;
    Ok(winner)
}
