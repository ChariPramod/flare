use super::{claim::Claim, outcome};
use crate::policy::lock_policy;
use anyhow::Result;
use flare_core::{App, Tenant};
use sqlx::types::Json;
use std::time::Duration;
use uuid::Uuid;

const BATCH: i64 = 100;

pub(crate) async fn recover(app: &App) -> Result<u64> {
    let stale: Vec<(Uuid, Uuid, Uuid)> = sqlx::query_as(
        "select id, org_id, environment_id from messages
         where claim_id is not null and lease_until < now() order by lease_until limit $1",
    )
    .bind(BATCH)
    .fetch_all(&app.db)
    .await?;
    let mut recovered = 0;
    for (id, org_id, environment_id) in stale {
        let tenant = Tenant {
            org_id,
            environment_id,
        };
        recovered += u64::from(recover_one(app, tenant, id).await?);
    }
    if recovered > 0 {
        app.mail_ready.notify_waiters();
        app.events_ready.notify_waiters();
    }
    Ok(recovered)
}

async fn recover_one(app: &App, tenant: Tenant, id: Uuid) -> Result<bool> {
    let mut tx = app.tenant(tenant).await?;
    lock_policy(&mut tx, tenant).await?;
    let stale: Option<(Uuid, bool, i32)> = sqlx::query_as(
        "select claim_id, sandbox, redrives from messages
         where id = $1 and claim_id is not null and lease_until < now() for update skip locked",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((claim_id, sandbox, redrives)) = stale else {
        return Ok(false);
    };
    let claim = Claim {
        id,
        claim_id,
        tenant,
        sandbox,
    };
    let interrupted: Vec<Json<Vec<String>>> = sqlx::query_scalar(
        "update transport_attempts set status = 'ambiguous', finished_at = now(),
            error = 'Flare stopped during this attempt, so its outcome is unknown.'
         where message_id = $1 and status = 'started' returning recipients",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let addresses: Vec<String> = interrupted.into_iter().flat_map(|row| row.0).collect();
    let uncertain: Vec<String> = sqlx::query_scalar(
        "select address from message_recipients
         where message_id = $1 and status = 'queued' and address = any($2)",
    )
    .bind(id)
    .bind(addresses)
    .fetch_all(&mut *tx)
    .await?;
    if !uncertain.is_empty() {
        let reason = outcome::AMBIGUOUS;
        outcome::fail(app, &mut tx, &claim, redrives, &uncertain, reason, true).await?;
    }
    let settled = claim.settle(&mut tx, Duration::ZERO).await?;
    tx.commit().await?;
    settled.clean_up(app, id).await;
    tracing::warn!(message_id = %id, uncertain = uncertain.len(), "recovered an interrupted delivery");
    Ok(true)
}
