use super::{
    admission::mark_started,
    audience::{Audience, suppress},
    claim::Claim,
};
use crate::{
    events::{Change, EventKind, apply},
    feedback::bounce,
    request::is_test_address,
};
use anyhow::Result;
use chrono::Utc;
use flare_core::{App, db::Tx};
use flare_mail::bounce::classify;
use serde_json::{Value, json};
use sqlx::types::Json;
use std::time::Duration;
use uuid::Uuid;

const PROVIDER: &str = "capture";
const REJECTION: &str = "5.1.1 The email account does not exist (simulated).";

#[derive(sqlx::FromRow)]
struct Captured {
    redrives: i32,
    #[sqlx(flatten)]
    audience: Audience,
}

pub async fn deliver(app: &App, claim: &Claim) -> Result<()> {
    let mut tx = app.tenant(claim.tenant).await?;
    let captured: Option<Captured> = sqlx::query_as(
        "select redrives, contact_id, broadcast_id, automation_run_id, audience_topic_id
         from messages where id = $1 and claim_id = $2 and lease_until > now()
            and status not in ('canceled', 'failed', 'suppressed') for update",
    )
    .bind(claim.id)
    .bind(claim.claim_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(captured) = captured else {
        return Ok(());
    };
    let addresses = captured.audience.eligible(&mut tx, claim).await?;
    if !addresses.is_empty() {
        mark_started(&mut tx, claim).await?;
        simulate(app, &mut tx, claim, captured.redrives, &addresses).await?;
    }
    let settled = claim.settle(&mut tx, Duration::ZERO).await?;
    tx.commit().await?;
    settled.clean_up(app, claim.id).await;
    Ok(())
}

fn scenario(address: &str) -> &str {
    let local = address.split('@').next().unwrap_or_default();
    local.split('+').next().unwrap_or_default()
}

fn story(address: &str) -> Vec<(EventKind, Value)> {
    let sent = (EventKind::Sent, json!({"provider": PROVIDER}));
    let delivered = (EventKind::Delivered, json!({}));
    match scenario(address) {
        "bounced" => {
            let diagnostic = format!("smtp; 550 {REJECTION}");
            let found = classify(Some(550), None, REJECTION);
            let data = bounce(found, REJECTION, Some(&diagnostic));
            vec![sent, (EventKind::Bounced, data)]
        }
        "complained" => {
            let data = json!({"complaint": {"type": "abuse"}});
            vec![sent, delivered, (EventKind::Complained, data)]
        }
        "delayed" => {
            let data = json!({"delay": {"message": "4.2.0 The mailbox is busy (simulated)."}});
            vec![sent, (EventKind::DeliveryDelayed, data)]
        }
        "failed" => {
            let data =
                json!({"failed": {"reason": "The transport refused the email (simulated)."}});
            vec![(EventKind::Failed, data)]
        }
        _ => vec![sent, delivered],
    }
}

pub async fn simulate(
    app: &App,
    tx: &mut Tx,
    claim: &Claim,
    redrives: i32,
    addresses: &[String],
) -> Result<()> {
    let is_test = |address: &str| is_test_address(address, &app.config.test_domains);
    let (refused, addresses): (Vec<String>, Vec<String>) = addresses
        .iter()
        .cloned()
        .partition(|address| is_test(address) && scenario(address) == "suppressed");
    if !refused.is_empty() {
        let reason = "The address is on the suppression list (simulated).";
        suppress(tx, claim, &refused, reason).await?;
    }
    if addresses.is_empty() {
        return Ok(());
    }
    let attempt_id: Uuid = sqlx::query_scalar(
        "insert into transport_attempts(org_id, environment_id, message_id, provider, instance_id,
            ordinal, status, recipients, retry_cycle, finished_at)
         select $1, $2, $3, $4, $4, coalesce(max(ordinal), 0) + 1, 'accepted', $5, $6, now()
         from transport_attempts where message_id = $3 returning id",
    )
    .bind(claim.tenant.org_id)
    .bind(claim.tenant.environment_id)
    .bind(claim.id)
    .bind(PROVIDER)
    .bind(Json(&addresses))
    .bind(redrives)
    .fetch_one(&mut **tx)
    .await?;
    let mut changes = Vec::new();
    for address in &addresses {
        let events = if is_test(address) {
            story(address)
        } else {
            story("delivered")
        };
        changes.extend(events.into_iter().map(|(kind, data)| Change {
            recipient: Some(address.clone()),
            kind,
            source: PROVIDER.into(),
            source_id: format!("{attempt_id}/{address}/{}", kind.as_str()),
            occurred_at: Utc::now(),
            data,
            retrying: false,
        }));
    }
    apply(app, tx, claim.tenant, claim.id, changes).await?;
    Ok(())
}
