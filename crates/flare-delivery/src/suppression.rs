use crate::{
    events::{Change, EventKind, emit_all},
    request::is_test_address,
};
use chrono::{DateTime, Utc};
use flare_core::{
    App, Result, Tenant,
    db::{Tx, advisory_lock},
};
use serde_json::{Value, json};
use uuid::Uuid;

const SOFT_BOUNCE_LIMIT: i64 = 3;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Reason {
    Manual,
    SoftBounce,
    UnknownBounce,
    HardBounce,
    Complaint,
}

impl Reason {
    fn as_str(self) -> &'static str {
        match self {
            Self::Manual => "manual",
            Self::SoftBounce => "soft_bounce",
            Self::UnknownBounce => "unknown_bounce",
            Self::HardBounce => "hard_bounce",
            Self::Complaint => "complaint",
        }
    }

    fn parse(value: &str) -> Self {
        match value {
            "soft_bounce" => Self::SoftBounce,
            "unknown_bounce" => Self::UnknownBounce,
            "hard_bounce" => Self::HardBounce,
            "complaint" => Self::Complaint,
            _ => Self::Manual,
        }
    }

    fn origin(self) -> &'static str {
        match self {
            Self::Manual => "manual",
            Self::Complaint => "complaint",
            _ => "bounce",
        }
    }
}

pub(crate) fn classify(change: &Change) -> Option<&'static str> {
    match change.kind {
        EventKind::Complained => Some("complaint"),
        EventKind::Bounced => {
            let bounce = &change.data["bounce"];
            Some(
                match (bounce["category"].as_str(), bounce["type"].as_str()) {
                    (Some("block" | "policy"), _) => "blocked",
                    (Some("hard"), _) | (None, Some("Permanent")) => "hard_bounce",
                    (Some("soft"), _) | (None, Some("Transient" | "Temporary")) => "soft_bounce",
                    _ => "unknown",
                },
            )
        }
        _ => None,
    }
}

pub(crate) fn suppressed_event(message_id: Uuid, address: &str, reason: &str) -> (String, Value) {
    let data = json!({"email_id": message_id, "recipient": address,
        "suppressed": {"type": "OnAccountSuppressionList", "message": reason}});
    ("email.suppressed".into(), data)
}

pub(crate) async fn lock_address(tx: &mut Tx, tenant: Tenant, address: &str) -> sqlx::Result<()> {
    advisory_lock(tx, &format!("{}/{address}/suppression", tenant.org_id)).await
}

pub(crate) async fn react(
    app: &App,
    tx: &mut Tx,
    tenant: Tenant,
    message_id: Uuid,
    address: &str,
    change: &Change,
) -> Result<()> {
    if is_test_address(address, &app.config.test_domains) {
        return Ok(());
    }
    lock_address(tx, tenant, address).await?;
    let reason = match change.data["classification"].as_str() {
        Some("blocked") => return Ok(()),
        Some("complaint") => Reason::Complaint,
        Some("hard_bounce") => Reason::HardBounce,
        Some("soft_bounce") => {
            if soft_bounces(tx, tenant, message_id, address).await? < SOFT_BOUNCE_LIMIT {
                return Ok(());
            }
            Reason::SoftBounce
        }
        _ => Reason::UnknownBounce,
    };
    let source = Source {
        message_id,
        is_verified: change.is_verified(),
    };
    suppress(tx, tenant, address, reason, source).await
}

async fn soft_bounces(
    tx: &mut Tx,
    tenant: Tenant,
    message_id: Uuid,
    address: &str,
) -> sqlx::Result<i64> {
    sqlx::query(
        "insert into soft_bounces(org_id, address, message_id) values ($1, $2, $3) on conflict do nothing",
    )
    .bind(tenant.org_id)
    .bind(address)
    .bind(message_id)
    .execute(&mut **tx)
    .await?;
    sqlx::query_scalar(
        "select count(*) from soft_bounces
         where org_id = $1 and address = $2 and created_at > now() - interval '7 days'",
    )
    .bind(tenant.org_id)
    .bind(address)
    .fetch_one(&mut **tx)
    .await
}

struct Source {
    message_id: Uuid,
    is_verified: bool,
}

async fn suppress(
    tx: &mut Tx,
    tenant: Tenant,
    address: &str,
    reason: Reason,
    source: Source,
) -> Result<()> {
    let previous: Option<(String, bool)> = sqlx::query_as(
        "select reason, protected from suppressions where org_id = $1 and address = $2 for update",
    )
    .bind(tenant.org_id)
    .bind(address)
    .fetch_optional(&mut **tx)
    .await?;
    let mut next = reason;
    if let Some((current, protected)) = &previous {
        next = next.max(Reason::parse(current));
        let unchanged = *protected == source.is_verified && current == next.as_str();
        if unchanged || (*protected && !source.is_verified) {
            return Ok(());
        }
    }
    let (id, created_at): (Uuid, DateTime<Utc>) = sqlx::query_as(
        "insert into suppressions(org_id, address, reason, protected) values ($1, $2, $3, $4)
         on conflict (org_id, address) do update set reason = excluded.reason, protected = excluded.protected
         returning id, created_at",
    )
    .bind(tenant.org_id)
    .bind(address)
    .bind(next.as_str())
    .bind(source.is_verified)
    .fetch_one(&mut **tx)
    .await?;
    let kind = if previous.is_some() {
        "suppression.updated"
    } else {
        "suppression.added"
    };
    let data = json!({"id": id, "email": address, "origin": next.origin(), "source_id": source.message_id,
        "created_at": created_at, "reason": next.as_str(), "protected": source.is_verified});
    emit_all(tx, tenant, vec![(kind.to_owned(), data)]).await?;
    Ok(())
}
