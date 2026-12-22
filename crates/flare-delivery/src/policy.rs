use crate::{feedback::EMAILED_SOURCES, request::TrafficClass};
use flare_core::{
    ApiError, App, Principal, Result, Tenant,
    db::{Tx, advisory_lock},
};
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct SendingPolicy {
    pub state: String,
    pub revision: i32,
    pub daily_limit: i32,
    pub per_minute_limit: i32,
    pub marketing_enabled: bool,
    pub default_traffic_class: Option<String>,
    pub trust_tier: String,
    pub route_bindings: Value,
}

#[derive(Clone, Debug)]
pub struct Admission {
    pub policy: SendingPolicy,
    pub traffic_class: TrafficClass,
    pub critical: bool,
}

pub async fn lock_policy(tx: &mut Tx, tenant: Tenant) -> sqlx::Result<()> {
    advisory_lock(tx, &format!("{}/sending-policy", tenant.org_id)).await
}

pub async fn load_policy(tx: &mut Tx, tenant: Tenant) -> sqlx::Result<Option<SendingPolicy>> {
    sqlx::query_as(
        "select state, revision, daily_limit, per_minute_limit, marketing_enabled,
            default_traffic_class, trust_tier, route_bindings
         from sending_policies where org_id = $1",
    )
    .bind(tenant.org_id)
    .fetch_optional(&mut **tx)
    .await
}

pub async fn admit(
    tx: &mut Tx,
    principal: &Principal,
    requested: Option<TrafficClass>,
    marketing_source: bool,
) -> Result<Admission> {
    let policy = load_policy(tx, principal.tenant).await?;
    let policy = match policy {
        Some(policy) if policy.state == "approved" => policy,
        Some(policy) if policy.state == "suspended" => {
            return Err(ApiError::forbidden(
                "sending_not_approved",
                "Sending is paused for this organization. Contact your platform operator to resume it.",
            ));
        }
        _ => {
            return Err(ApiError::forbidden(
                "sending_not_approved",
                "Sending requires operator approval.",
            ));
        }
    };
    let key: Option<(Option<String>, bool)> = match principal.key_id() {
        Some(id) => Some(
            sqlx::query_as(
                "select mail_traffic_class, critical_sending from api_keys
                 where id = $1 and revoked_at is null for share",
            )
            .bind(id)
            .fetch_optional(&mut **tx)
            .await?
            .ok_or_else(|| {
                ApiError::forbidden(
                    "credential_unavailable",
                    "The sending credential is no longer active.",
                )
            })?,
        ),
        None => None,
    };
    let (bound, critical_key) = key.unwrap_or((None, false));
    let bound = bound.as_deref().and_then(TrafficClass::parse);
    let default = policy
        .default_traffic_class
        .as_deref()
        .and_then(TrafficClass::parse);
    let traffic_class = if marketing_source {
        TrafficClass::Marketing
    } else {
        requested.or(bound).or(default).ok_or_else(|| {
            ApiError::forbidden(
                "classification_required",
                "An approved traffic classification is required.",
            )
            .hint("Set `traffic_class` to `transactional` or `marketing`.")
        })?
    };
    if bound.is_some_and(|bound| bound != traffic_class) {
        return Err(ApiError::forbidden(
            "credential_class_mismatch",
            "The traffic classification conflicts with the API key.",
        ));
    }
    if traffic_class == TrafficClass::Marketing && !policy.marketing_enabled {
        return Err(ApiError::forbidden(
            "marketing_not_approved",
            "Marketing sending requires operator approval.",
        ));
    }
    let critical = critical_key
        && policy.trust_tier == "pareto"
        && traffic_class == TrafficClass::Transactional;
    Ok(Admission {
        policy,
        traffic_class,
        critical,
    })
}

pub async fn recipients_used(tx: &mut Tx, tenant: Tenant) -> sqlx::Result<i64> {
    sqlx::query_scalar(
        "select coalesce((select sum(recipients) from sending_usage where org_id = $1
                and minute > date_trunc('minute', statement_timestamp() - interval '24 hours')), 0)
            + (select count(*) from sending_quota where org_id = $1 and state = 'consumed'
                and consumed_at > statement_timestamp() - interval '24 hours'
                and consumed_at < date_trunc('minute', statement_timestamp() - interval '24 hours') + interval '1 minute')",
    )
    .bind(tenant.org_id)
    .fetch_one(&mut **tx)
    .await
}

pub async fn reserve_quota(
    tx: &mut Tx,
    tenant: Tenant,
    message_id: Uuid,
    recipients: &[String],
    daily_limit: i32,
) -> Result<()> {
    sqlx::query(
        "insert into sending_quota(org_id, environment_id, message_id, recipient, state)
         select $1, $2, $3, address, 'reserved' from unnest($4::text[]) as wanted(address)
         on conflict (org_id, message_id, recipient) do update set state = 'reserved'
         where sending_quota.state = 'released'",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(message_id)
    .bind(recipients)
    .execute(&mut **tx)
    .await?;
    if recipients_used(tx, tenant).await? > i64::from(daily_limit) {
        return Err(ApiError::too_many(
            "daily_quota_exceeded",
            format!("You have reached your daily allowance of {daily_limit} recipients."),
            60,
        ));
    }
    Ok(())
}

pub async fn release_unused_quota(
    tx: &mut Tx,
    tenant: Tenant,
    message_id: Uuid,
) -> sqlx::Result<()> {
    sqlx::query(
        "update sending_quota q set state = 'released'
         where q.org_id = $1 and q.message_id = $2 and q.state = 'reserved'
            and exists (select 1 from message_recipients r where r.org_id = q.org_id
                and r.message_id = q.message_id and r.address = q.recipient
                and r.status in ('canceled', 'suppressed', 'failed'))",
    )
    .bind(tenant.org_id)
    .bind(message_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
struct Feedback {
    recipients: i64,
    hard_bounces: i64,
    new_hard_bounces: i64,
    new_complaints: i64,
}

async fn recent_feedback(tx: &mut Tx, org_id: Uuid, test_domains: &[String]) -> Result<Feedback> {
    Ok(sqlx::query_as(
        "with observed as (
            select e.message_id, e.recipient, e.type, min(e.created_at) as first_at
            from delivery_events e join messages m on m.id = e.message_id and not m.sandbox
            where e.org_id = $1 and e.type in ('bounced', 'complained')
                and (e.type = 'complained' or e.data->>'classification' = 'hard_bounce')
                and e.created_at > now() - interval '24 hours'
                and split_part(coalesce(e.recipient, ''), '@', 2) <> all($2) and e.source <> all($3)
                and not exists (select 1 from delivery_events old where old.org_id = e.org_id
                    and old.environment_id = e.environment_id and old.message_id = e.message_id and old.type = e.type
                    and old.recipient is not distinct from e.recipient and old.source <> all($3)
                    and (old.type = 'complained' or old.data->>'classification' = 'hard_bounce')
                    and old.created_at <= now() - interval '24 hours')
            group by e.message_id, e.recipient, e.type
         ), judged as (
            select o.type, o.first_at > coalesce(p.feedback_reviewed_at, '-infinity') as is_new,
                o.type = 'bounced' and exists (select 1 from sending_quota q where q.org_id = $1
                    and q.message_id = o.message_id and q.recipient = o.recipient
                    and q.consumed_at > now() - interval '24 hours') as is_hard_bounce
            from observed o join sending_policies p on p.org_id = $1
         )
         select (select coalesce(sum(recipients), 0) from sending_usage where org_id = $1
                and minute > now() - interval '24 hours' and minute < 'infinity') as recipients,
            count(*) filter (where is_hard_bounce) as hard_bounces,
            count(*) filter (where is_hard_bounce and is_new) as new_hard_bounces,
            count(*) filter (where type = 'complained' and is_new) as new_complaints
         from judged",
    )
    .bind(org_id)
    .bind(test_domains)
    .bind(&EMAILED_SOURCES[..])
    .fetch_one(&mut **tx)
    .await?)
}

pub(crate) async fn evaluate_feedback(app: &App, org_id: Uuid) -> Result<bool> {
    let mut tx = app.db.begin().await?;
    advisory_lock(&mut tx, &format!("{org_id}/sending-policy")).await?;
    let policy: Option<(i32, i32, f64, i32)> = sqlx::query_as(
        "select revision, complaint_threshold, hard_bounce_rate::float8, hard_bounce_min
         from sending_policies where org_id = $1 and state = 'approved' for update",
    )
    .bind(org_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((revision, complaint_threshold, bounce_rate, bounce_minimum)) = policy else {
        return Ok(false);
    };
    let feedback = recent_feedback(&mut tx, org_id, &app.config.test_domains).await?;
    let complained = feedback.new_complaints >= i64::from(complaint_threshold);
    let bounced = feedback.new_hard_bounces > 0
        && feedback.recipients >= i64::from(bounce_minimum)
        && feedback.hard_bounces as f64 / feedback.recipients as f64 >= bounce_rate;
    if !complained && !bounced {
        return Ok(false);
    }
    let reason = if complained {
        "complaint_threshold"
    } else {
        "hard_bounce_threshold"
    };
    sqlx::query(
        "update sending_policies set state = 'suspended', revision = revision + 1,
            suspension_reason = $2, updated_at = now() where org_id = $1",
    )
    .bind(org_id)
    .bind(reason)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "insert into audit_logs(org_id, actor_id, action, resource_id, metadata)
         values ($1, 'system', 'operator.sending_policy.auto_suspended', $2, $3)",
    )
    .bind(org_id)
    .bind(org_id.to_string())
    .bind(json!({"reason": reason, "previous_revision": revision, "feedback": {
        "recipients_24h": feedback.recipients, "hard_bounces": feedback.hard_bounces,
        "unreviewed_hard_bounces": feedback.new_hard_bounces, "unreviewed_complaints": feedback.new_complaints}}))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    tracing::warn!(%org_id, reason, "sending suspended automatically");
    Ok(true)
}

pub(crate) async fn sweep_feedback(app: &App) -> anyhow::Result<u64> {
    let organizations: Vec<Uuid> = sqlx::query_scalar(
        "select org_id from sending_policies p where state = 'approved' and exists (
            select 1 from delivery_events e where e.org_id = p.org_id and e.type in ('bounced', 'complained')
                and e.created_at > now() - interval '24 hours')",
    )
    .fetch_all(&app.db)
    .await?;
    for org_id in organizations {
        if let Err(error) = evaluate_feedback(app, org_id).await {
            tracing::error!(%org_id, error = %error.message, "could not evaluate feedback");
        }
    }
    Ok(0)
}
