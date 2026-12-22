use chrono::{DateTime, Utc};
use flare_core::{App, Job};
use std::time::Duration;
use uuid::Uuid;

const BATCH: i64 = 1000;

pub fn job() -> Job {
    Job::new(
        "observe-retention",
        Duration::from_secs(60),
        |app| async move {
            Ok(expire_logs(&app).await?
                + expire_idempotency(&app).await?
                + expire_events(&app).await?)
        },
    )
}

fn cutoff(app: &App) -> DateTime<Utc> {
    let days = i64::from(app.config.log_retention_days.max(1));
    Utc::now() - chrono::Duration::days(days)
}

async fn expire_logs(app: &App) -> sqlx::Result<u64> {
    let own = sqlx::query(
        "with old as materialized (
            select due.id from environment_settings s
            cross join lateral (
                select l.id from request_logs l
                where l.org_id = s.org_id and l.environment_id = s.environment_id
                    and l.created_at < now() - s.log_retention_days * interval '1 day'
                order by l.created_at limit $1 for update skip locked
            ) due
            where s.log_retention_days is not null limit $1
         )
         delete from request_logs l using old where l.id = old.id",
    )
    .bind(BATCH)
    .execute(&app.db)
    .await?
    .rows_affected();
    let deleted = sqlx::query(
        "with old as materialized (select id from request_logs where created_at < $1
            order by created_at limit $2 for update skip locked)
         delete from request_logs l using old where l.id = old.id",
    )
    .bind(cutoff(app))
    .bind(BATCH)
    .execute(&app.db)
    .await?;
    Ok(own + deleted.rows_affected())
}

async fn expire_idempotency(app: &App) -> sqlx::Result<u64> {
    let deleted = sqlx::query(
        "with old as materialized (select org_id, environment_id, operation, key from idempotency
            where expires_at < now() order by expires_at limit $1 for update skip locked)
         delete from idempotency i using old where (i.org_id, i.environment_id, i.operation, i.key)
            = (old.org_id, old.environment_id, old.operation, old.key)",
    )
    .bind(BATCH)
    .execute(&app.db)
    .await?;
    Ok(deleted.rows_affected())
}

async fn expire_events(app: &App) -> sqlx::Result<u64> {
    let mut tx = app.db.begin().await?;
    let events: Vec<Uuid> = sqlx::query_scalar(
        "select o.id from event_outbox o
         where o.dispatched_at is not null and o.automation_dispatched_at is not null and o.created_at < $1
            and not exists(select 1 from webhook_deliveries d join webhook_endpoints e on e.id = d.endpoint_id
                where d.org_id = o.org_id and d.environment_id = o.environment_id and d.event_id = o.id
                    and d.status in ('pending', 'delivering') and e.enabled)
         order by o.created_at limit $2 for update of o skip locked",
    )
    .bind(cutoff(app))
    .bind(BATCH)
    .fetch_all(&mut *tx)
    .await?;
    if events.is_empty() {
        return Ok(0);
    }
    for statement in [
        "delete from webhook_attempts a using webhook_deliveries d, event_outbox o
         where o.id = any($1) and d.org_id = o.org_id and d.environment_id = o.environment_id
            and d.event_id = o.id and a.delivery_id = d.id",
        "delete from webhook_deliveries d using event_outbox o
         where o.id = any($1) and d.org_id = o.org_id and d.environment_id = o.environment_id
            and d.event_id = o.id",
        "delete from event_outbox where id = any($1)",
    ] {
        sqlx::query(statement)
            .bind(&events)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(events.len() as u64)
}
