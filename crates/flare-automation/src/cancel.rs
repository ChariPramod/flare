use flare_core::{Tenant, db::Tx, outbox};
use flare_delivery::policy::release_unused_quota;
use serde_json::json;
use uuid::Uuid;

pub async fn cancel_runs(tx: &mut Tx, tenant: Tenant, runs: &[Uuid]) -> sqlx::Result<usize> {
    let canceled: Vec<Uuid> = sqlx::query_scalar(
        "update automation_runs set status = 'canceled', finished_at = clock_timestamp(), updated_at = now(),
            waiting_for = null, claim_id = null, lease_until = null
         where id in (select id from automation_runs where id = any($1) and status in ('queued', 'waiting') order by id for update)
         returning id",
    )
    .bind(runs)
    .fetch_all(&mut **tx)
    .await?;
    sqlx::query(
        "update automation_steps set status = 'canceled', finished_at = clock_timestamp()
         where run_id = any($1) and status = 'waiting'",
    )
    .bind(&canceled)
    .execute(&mut **tx)
    .await?;
    cancel_messages(tx, tenant, &canceled).await?;
    for id in &canceled {
        outbox::emit(tx, tenant, "automation.canceled", json!({"id": id})).await?;
    }
    Ok(canceled.len())
}

async fn cancel_messages(tx: &mut Tx, tenant: Tenant, runs: &[Uuid]) -> sqlx::Result<()> {
    let messages: Vec<Uuid> = sqlx::query_scalar(
        "update messages set status = 'canceled', last_event = 'canceled', claim_id = null, lease_until = null,
            hold_reason = null, delivery_finished_at = now(), updated_at = now()
         where automation_run_id = any($1) and status in ('queued', 'scheduled', 'held') and delivery_started_at is null
         returning id",
    )
    .bind(runs)
    .fetch_all(&mut **tx)
    .await?;
    sqlx::query(
        "update message_recipients set status = 'canceled' where message_id = any($1) and status = 'queued'",
    )
    .bind(&messages)
    .execute(&mut **tx)
    .await?;
    for id in messages {
        release_unused_quota(tx, tenant, id).await?;
        outbox::emit(tx, tenant, "email.canceled", json!({"email_id": id})).await?;
    }
    Ok(())
}
