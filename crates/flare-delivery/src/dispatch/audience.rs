use super::claim::Claim;
use crate::{
    events::emit_all, policy::release_unused_quota, submit::suppressed_recipients,
    suppression::suppressed_event,
};
use anyhow::Result;
use flare_core::db::Tx;
use uuid::Uuid;

const SUPPRESSED: &str = "The address is on the suppression list or opted out of this topic.";
const NO_LONGER_WANTED: &str = "The contact unsubscribed or the campaign was canceled.";

#[derive(sqlx::FromRow)]
pub struct Audience {
    contact_id: Option<Uuid>,
    broadcast_id: Option<Uuid>,
    automation_run_id: Option<Uuid>,
    audience_topic_id: Option<Uuid>,
}

impl Audience {
    pub async fn eligible(&self, tx: &mut Tx, claim: &Claim) -> Result<Vec<String>> {
        let queued: Vec<String> = sqlx::query_scalar(
            "select address from message_recipients where message_id = $1 and status = 'queued'
             order by address for update",
        )
        .bind(claim.id)
        .fetch_all(&mut **tx)
        .await?;
        if queued.is_empty() {
            return Ok(queued);
        }
        if self.is_ineligible(tx).await? {
            suppress(tx, claim, &queued, NO_LONGER_WANTED).await?;
            return Ok(Vec::new());
        }
        if !claim.sandbox {
            lock_addresses(tx, claim, &queued).await?;
        }
        let refused = suppressed_recipients(tx, &queued, self.audience_topic_id).await?;
        let (refused, eligible): (Vec<String>, Vec<String>) = queued
            .into_iter()
            .partition(|address| refused.contains(address));
        if !refused.is_empty() {
            suppress(tx, claim, &refused, SUPPRESSED).await?;
        }
        Ok(eligible)
    }

    async fn is_ineligible(&self, tx: &mut Tx) -> Result<bool> {
        let Some(contact_id) = self.contact_id else {
            return Ok(false);
        };
        let eligible: Option<bool> = sqlx::query_scalar(
            "select not c.unsubscribed and c.deleted_at is null
                and coalesce((select status <> 'canceled' from broadcasts where id = $2), true)
                and coalesce((select status <> 'canceled' from automation_runs where id = $3), true)
                and coalesce((select coalesce(p.enabled, t.default_opt_in) from audience_topics t
                    left join contact_topic_preferences p on p.topic_id = t.id and p.contact_id = c.id
                    where t.id = $4), true)
             from contacts c where c.id = $1 for share of c",
        )
        .bind(contact_id)
        .bind(self.broadcast_id)
        .bind(self.automation_run_id)
        .bind(self.audience_topic_id)
        .fetch_optional(&mut **tx)
        .await?;
        Ok(eligible != Some(true))
    }
}

async fn lock_addresses(tx: &mut Tx, claim: &Claim, addresses: &[String]) -> Result<()> {
    sqlx::query(
        "select pg_advisory_xact_lock(hashtextextended($1 || '/' || address || '/suppression', 0))
         from (select address from unnest($2::text[]) as a(address) order by address) sorted",
    )
    .bind(claim.tenant.org_id.to_string())
    .bind(addresses)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn suppress(
    tx: &mut Tx,
    claim: &Claim,
    addresses: &[String],
    reason: &str,
) -> Result<()> {
    sqlx::query(
        "update message_recipients set status = 'suppressed', error = $3
         where message_id = $1 and address = any($2) and status = 'queued'",
    )
    .bind(claim.id)
    .bind(addresses)
    .bind(reason)
    .execute(&mut **tx)
    .await?;
    let events = addresses
        .iter()
        .map(|address| suppressed_event(claim.id, address, reason))
        .collect();
    emit_all(tx, claim.tenant, events).await?;
    if !claim.sandbox {
        release_unused_quota(tx, claim.tenant, claim.id).await?;
    }
    Ok(())
}
