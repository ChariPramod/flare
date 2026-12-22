use anyhow::{Context, ensure};
use chrono::{DateTime, TimeDelta, Utc};
use flare_core::{App, Job};
use flare_notify::RETRY_DAYS;
use std::time::Duration;
use uuid::Uuid;

const SETTING: &str = "HISTORY_RETENTION_DAYS";
const DEFAULT_DAYS: i64 = 90;
const MAX_DAYS: i64 = 3650;
const BATCH: i64 = 1000;

const EXPIRED: [&str; 2] = [
    "with old as materialized (select id from inbox_items where created_at < $1
        order by created_at limit $2 for update skip locked)
     delete from inbox_items i using old where i.id = old.id",
    "with old as materialized (select id from contact_events
        where type in ('segment_added', 'segment_removed') and created_at < $1
        order by created_at limit $2 for update skip locked)
     delete from contact_events e using old where e.id = old.id",
];

pub fn job() -> Job {
    Job::new(
        "history-retention",
        Duration::from_secs(600),
        |app| async move {
            let cutoff = Utc::now() - TimeDelta::days(days(&app)?);
            let mut removed = expire_runs(&app, cutoff).await?;
            for statement in EXPIRED {
                let done = sqlx::query(statement)
                    .bind(cutoff)
                    .bind(BATCH)
                    .execute(&app.db)
                    .await?;
                removed += done.rows_affected();
            }
            Ok(removed)
        },
    )
}

fn days(app: &App) -> anyhow::Result<i64> {
    let given = app.config.env.get(SETTING).map(|value| value.trim());
    let Some(value) = given.filter(|value| !value.is_empty()) else {
        return Ok(DEFAULT_DAYS);
    };
    let days: i64 = value
        .parse()
        .with_context(|| format!("{SETTING} is invalid"))?;
    ensure!(
        (RETRY_DAYS + 1..=MAX_DAYS).contains(&days),
        "{SETTING} must be between {} and {MAX_DAYS}",
        RETRY_DAYS + 1
    );
    Ok(days)
}

async fn expire_runs(app: &App, cutoff: DateTime<Utc>) -> sqlx::Result<u64> {
    let mut tx = app.db.begin().await?;
    let runs: Vec<Uuid> = sqlx::query_scalar(
        "select r.id from workflow_runs r
         where r.status in ('accepted', 'failed', 'canceled') and r.cancellation_status <> 'pending'
            and r.created_at < $1
            and not exists(select 1 from workflow_executions e where e.run_id = r.id
                and (e.status in ('queued', 'waiting') or e.finished_at >= $1))
         order by r.created_at limit $2 for update of r skip locked",
    )
    .bind(cutoff)
    .bind(BATCH)
    .fetch_all(&mut *tx)
    .await?;
    if runs.is_empty() {
        return Ok(0);
    }
    for statement in [
        "delete from workflow_attempts where run_id = any($1)",
        "delete from workflow_runs where id = any($1)",
    ] {
        sqlx::query(statement).bind(&runs).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(runs.len() as u64)
}
