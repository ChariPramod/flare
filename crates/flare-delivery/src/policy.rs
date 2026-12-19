use crate::request::TrafficClass;
use flare_core::{
    ApiError, Principal, Result, Tenant,
    db::{Tx, advisory_lock},
};
use serde_json::Value;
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
    let policy = load_policy(tx, principal.tenant)
        .await?
        .filter(|policy| policy.state == "approved")
        .ok_or_else(|| {
            ApiError::forbidden(
                "sending_not_approved",
                "Sending requires operator approval.",
            )
        })?;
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

pub async fn reserve_quota(
    tx: &mut Tx,
    tenant: Tenant,
    message_id: Uuid,
    recipients: &[String],
    daily_limit: i32,
) -> Result<()> {
    let used: i64 = sqlx::query_scalar(
        "select count(*) from sending_quota where org_id = $1
            and (state = 'reserved' or (state = 'consumed' and consumed_at > statement_timestamp() - interval '24 hours'))",
    )
    .bind(tenant.org_id)
    .fetch_one(&mut **tx)
    .await?;
    let additional: i64 = sqlx::query_scalar(
        "select count(*) from unnest($3::text[]) as wanted(address)
         where not exists (select 1 from sending_quota q where q.org_id = $1 and q.message_id = $2
            and q.recipient = wanted.address and q.state <> 'released')",
    )
    .bind(tenant.org_id)
    .bind(message_id)
    .bind(recipients)
    .fetch_one(&mut **tx)
    .await?;
    if used + additional > i64::from(daily_limit) {
        return Err(ApiError::too_many(
            "daily_quota_exceeded",
            format!("You have reached your daily allowance of {daily_limit} recipients."),
            60,
        ));
    }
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
