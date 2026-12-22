use super::refused;
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Principal, Result,
    db::Tx,
    v1::{Numbered, NumberedQuery, Params, Rows},
};
use flare_notify::{RETRY_DAYS, is_native, requeue_run};
use serde::{Deserialize, Serialize};
use sqlx::{Postgres, QueryBuilder};
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/dead-letters", get(list))
        .route("/v1/dead-letters/{kind}/{id}/redrive", post(redrive))
}

#[derive(Serialize, sqlx::FromRow)]
struct DeadLetter {
    kind: String,
    id: Uuid,
    status: String,
    error: Option<String>,
    attempts: i32,
    created_at: DateTime<Utc>,
    redrivable: bool,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Workflow,
    Email,
    Webhook,
    Inbound,
    Forward,
    Automation,
    Publication,
}

impl Kind {
    fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "workflow" => Self::Workflow,
            "email" => Self::Email,
            "webhook" => Self::Webhook,
            "inbound" => Self::Inbound,
            "forward" => Self::Forward,
            "automation" => Self::Automation,
            "publication" => Self::Publication,
            _ => return None,
        })
    }

    fn action(self) -> &'static str {
        match self {
            Self::Workflow => "dead_letter.workflow.redriven",
            Self::Email => "dead_letter.email.redriven",
            Self::Webhook => "dead_letter.webhook.redriven",
            Self::Inbound => "dead_letter.inbound.redriven",
            Self::Forward => "dead_letter.forward.redriven",
            Self::Automation => "dead_letter.automation.redriven",
            Self::Publication => "dead_letter.publication.redriven",
        }
    }
}

#[derive(Serialize)]
struct Redriven {
    id: Uuid,
    kind: Kind,
    status: &'static str,
}

const NOVU_RUNS: &str = "select 'workflow' as kind, id, status, error, attempts, created_at,
        status = 'failed' and claim_id is null and cancellation_status = 'none' as redrivable
     from workflow_runs where status in ('failed', 'ambiguous') or cancellation_status = 'failed'";

const OTHERS: &str = "
     union all select 'email', m.id, m.status, m.error,
        (select count(*)::int from transport_attempts a where a.message_id = m.id), m.created_at,
        m.claim_id is null and m.content_purged_at is null and not exists(select 1 from transport_attempts a
            where a.message_id = m.id and a.status in ('started', 'ambiguous'))
     from messages m where m.status = 'failed'
     union all select 'webhook', id, status, error, attempts, created_at, true
     from webhook_deliveries where status = 'failed'
     union all select 'inbound', id, status, error, attempts, created_at, true
     from inbound_messages where status = 'failed'
     union all select 'forward', id, status, error, attempts, created_at, true
     from inbound_forwards where status = 'failed'
     union all select 'automation', id, status, error, attempts, created_at, true
     from automation_runs where status = 'failed'
     union all select 'publication', id, status, error, 0, created_at, false
     from publication_operations where status = 'failed'";

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(page): Params<NumberedQuery>,
) -> Result<Json<Rows<DeadLetter>>> {
    let page = Numbered::try_from(page)?;
    let mut query = QueryBuilder::<Postgres>::new("select * from (");
    if is_native(&app.config) {
        query
            .push(
                "select 'workflow' as kind, id, status, error, attempts, created_at,
                    finished_at > now() - make_interval(days => ",
            )
            .push_bind(RETRY_DAYS as i32)
            .push(") as redrivable from workflow_executions where status = 'failed'");
    } else {
        query.push(NOVU_RUNS);
    }
    query
        .push(OTHERS)
        .push(") failures order by created_at desc, id limit ")
        .push_bind(page.limit)
        .push(" offset ")
        .push_bind(page.offset());
    let mut tx = app.tenant(principal.tenant).await?;
    let failures = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(page.rows(failures)))
}

fn conflict(message: &str) -> ApiError {
    ApiError::conflict("conflict", message)
}

async fn redrive(
    State(app): State<App>,
    principal: Principal,
    Path((kind, id)): Path<(String, String)>,
) -> Result<(StatusCode, Json<Redriven>)> {
    let kind = Kind::parse(&kind).ok_or_else(|| {
        refused(
            "The kind must be `workflow`, `email`, `webhook`, `inbound`, `forward`, `automation` or `publication`.",
        )
    })?;
    let id: Uuid = id
        .parse()
        .map_err(|_| refused("The `id` must be a valid UUID."))?;
    if principal.domain_id.is_some() {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "invalid_permission",
            "A key limited to one domain cannot restart failed work.",
        )
        .hint("Use a key without a domain limit."));
    }
    let mut tx = app.tenant(principal.tenant).await?;
    let restarted = match kind {
        Kind::Workflow if is_native(&app.config) => requeue_run(&mut tx, id).await?,
        Kind::Email => restart_email(&mut tx, id).await?,
        Kind::Publication => {
            return Err(conflict(
                "Retry the publication, or publish a corrected version.",
            ));
        }
        other => restart(&mut tx, other, id).await?,
    };
    if !restarted {
        return Err(conflict(
            "No failed work with this id can be restarted now.",
        ));
    }
    sqlx::query(
        "insert into audit_logs(org_id, environment_id, actor_id, action, resource_id)
         values ($1, $2, $3, $4, $5)",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(principal.actor_id().to_string())
    .bind(kind.action())
    .bind(id.to_string())
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    app.mail_ready.notify_waiters();
    let body = Redriven {
        id,
        kind,
        status: "pending",
    };
    Ok((StatusCode::CREATED, Json(body)))
}

async fn restart(tx: &mut Tx, kind: Kind, id: Uuid) -> Result<bool> {
    let statement = match kind {
        Kind::Workflow => {
            "update workflow_runs set status = 'queued', cycle_attempts = 0, redrives = redrives + 1,
                next_attempt_at = now(), error = null, updated_at = now()
             where id = $1 and status = 'failed' and claim_id is null and cancellation_status = 'none'"
        }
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
        Kind::Email | Kind::Publication => return Ok(false),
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
