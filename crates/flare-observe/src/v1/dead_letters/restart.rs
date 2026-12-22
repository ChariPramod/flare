use super::{Kind, conflict};
use flare_core::{ApiError, Result, db::Tx};
use flare_notify::requeue_run;
use uuid::Uuid;

pub async fn restart_one(tx: &mut Tx, kind: Kind, id: Uuid) -> Result<()> {
    let restarted = match kind {
        Kind::Workflow => requeue_run(tx, id).await?,
        Kind::Email => restart_email(tx, id).await?,
        Kind::Publication => {
            return Err(conflict(
                "Retry the publication, or publish a corrected version.",
            ));
        }
        other => restart(tx, other, id).await?,
    };
    match restarted {
        true => Ok(()),
        false => Err(conflict(
            "No failed work with this id can be restarted now.",
        )),
    }
}

async fn restart(tx: &mut Tx, kind: Kind, id: Uuid) -> Result<bool> {
    let statement = match kind {
        Kind::Webhook => {
            "update webhook_deliveries d set status = 'pending', cycle_attempts = 0, replays = replays + 1,
                replaying = false, resume_at = null, next_attempt_at = now(), error = null
             where id = $1 and status = 'failed' and claim_id is null
                and exists(select 1 from webhook_endpoints e where e.id = d.endpoint_id and e.enabled)"
        }
        Kind::Inbound => {
            "with restarted as (update inbound_messages set status = 'pending', attempts = 0,
                next_attempt_at = now(), error = null where id = $1 and status = 'failed' returning id),
             forgotten as (delete from inbound_attempts a using restarted where a.inbound_id = restarted.id)
             select id from restarted"
        }
        Kind::Forward => {
            "update inbound_forwards set status = 'pending', attempts = 0, next_attempt_at = now(), error = null
             where id = $1 and status = 'failed' and message_id is null"
        }
        Kind::Automation => {
            "update automation_runs r set status = 'queued', status_reason = null, attempts = 0, error = null,
                finished_at = null, next_step_at = now(), updated_at = now()
             where id = $1 and status = 'failed'
                and not exists(select 1 from automation_runs again where again.retry_of = r.id)"
        }
        Kind::Workflow | Kind::Email | Kind::Publication => return Ok(false),
    };
    let done = sqlx::query(statement).bind(id).execute(&mut **tx).await?;
    Ok(done.rows_affected() > 0)
}

async fn restart_email(tx: &mut Tx, id: Uuid) -> Result<bool> {
    let found: Option<(String, bool, bool)> = sqlx::query_as(
        "select status, claim_id is not null, content_purged_at is not null from messages where id = $1 for update",
    )
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?;
    let Some((status, claimed, purged)) = found else {
        return Err(ApiError::not_found("Dead letter"));
    };
    if status != "failed" || claimed {
        return Err(conflict(
            "Only a failed email that is not being sent can be restarted.",
        ));
    }
    if purged {
        return Err(conflict(
            "The content of this email was deleted, so it cannot be sent again.",
        ));
    }
    let uncertain: bool = sqlx::query_scalar(
        "select exists(select 1 from transport_attempts
            where message_id = $1 and status in ('started', 'ambiguous'))",
    )
    .bind(id)
    .fetch_one(&mut **tx)
    .await?;
    if uncertain {
        return Err(conflict(
            "A provider may already have accepted this email, so it is not sent again.",
        ));
    }
    let recipients = sqlx::query(
        "update message_recipients set status = 'queued', error = null where message_id = $1 and status = 'failed'",
    )
    .bind(id)
    .execute(&mut **tx)
    .await?;
    if recipients.rows_affected() == 0 {
        return Err(conflict("The email has no failed recipient."));
    }
    sqlx::query(
        "update messages set status = 'queued', last_event = 'queued', delivery_finished_at = null,
            delivery_started_at = null, lease_until = null, scheduled_at = now(), next_attempt_at = now(),
            redrives = redrives + 1, error = null, updated_at = now()
         where id = $1",
    )
    .bind(id)
    .execute(&mut **tx)
    .await?;
    Ok(true)
}
