use crate::{
    deliver::{RETRY_SECONDS, disable_if_failing},
    events::{Event, OutboxRow, enrich, matches},
    prometheus,
};
use chrono::{DateTime, Utc};
use flare_core::{App, Tenant, db::Tx};
use futures::{StreamExt, stream};
use serde_json::{Map, Value};
use sqlx::types::Json;
use std::collections::HashMap;
use uuid::Uuid;

const BATCH: i64 = 2000;
const ORGANIZATION_SHARE: i64 = 100;
const CONCURRENCY: usize = 4;
const RECOVER_BATCH: i64 = 100;

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct Subscription {
    pub id: Uuid,
    pub events: Json<Vec<String>>,
    pub domain_ids: Vec<Uuid>,
    pub tags: Json<Map<String, Value>>,
    pub created_at: DateTime<Utc>,
}

impl Subscription {
    pub fn covers(&self, event: &Event) -> bool {
        let domain = self.domain_ids.is_empty()
            || event
                .domain_id
                .is_some_and(|id| self.domain_ids.contains(&id));
        let tags = self
            .tags
            .iter()
            .all(|(name, value)| event.tags.get(name) == Some(value));
        matches(&self.events, &event.kind) && domain && tags
    }

    fn receives(&self, event: &Event) -> bool {
        match event.target_endpoint_id {
            Some(target) => target == self.id,
            None => self.created_at <= event.created_at && self.covers(event),
        }
    }
}

pub async fn fan_out(app: &App) -> anyhow::Result<u64> {
    let waiting: Vec<(Uuid, Uuid, Uuid)> = sqlx::query_as(
        "with recursive waiting(org_id) as (
            (select org_id from event_outbox where dispatched_at is null order by org_id, created_at limit 1)
            union all
            select (select o.org_id from event_outbox o
                where o.dispatched_at is null and o.org_id > w.org_id order by o.org_id, o.created_at limit 1)
            from waiting w where w.org_id is not null
         )
         select o.id, w.org_id, o.environment_id from waiting w
         cross join lateral (
            select id, environment_id, created_at, row_number() over (order by created_at) as place
            from event_outbox where org_id = w.org_id and dispatched_at is null
            order by created_at limit $1) o
         where w.org_id is not null
         order by o.place, o.created_at limit $2",
    )
    .bind(ORGANIZATION_SHARE)
    .bind(BATCH)
    .fetch_all(&app.db)
    .await?;
    let mut tenants: HashMap<Tenant, Vec<Uuid>> = HashMap::new();
    for (id, org_id, environment_id) in waiting {
        let tenant = Tenant {
            org_id,
            environment_id,
        };
        tenants.entry(tenant).or_default().push(id);
    }
    let dispatched = stream::iter(tenants)
        .map(|(tenant, ids)| async move {
            dispatch(app, tenant, &ids).await.unwrap_or_else(|error| {
                tracing::error!(org_id = %tenant.org_id, error = %error, "webhook fan-out failed");
                0
            })
        })
        .buffer_unordered(CONCURRENCY)
        .fold(0, async |total, count| total + count)
        .await;
    Ok(dispatched)
}

async fn dispatch(app: &App, tenant: Tenant, ids: &[Uuid]) -> sqlx::Result<u64> {
    let mut tx = app.tenant(tenant).await?;
    let rows: Vec<OutboxRow> = sqlx::query_as(
        "select id, type, data, created_at, target_endpoint_id from event_outbox
         where id = any($1) and dispatched_at is null
         order by created_at, id for update skip locked",
    )
    .bind(ids)
    .fetch_all(&mut *tx)
    .await?;
    if rows.is_empty() {
        return Ok(0);
    }
    let claimed: Vec<Uuid> = rows.iter().map(|row| row.id).collect();
    let kinds: Vec<String> = rows.iter().map(|row| row.kind.clone()).collect();
    let subscriptions: Vec<Subscription> = sqlx::query_as(
        "select id, events, domain_ids, tags, created_at from webhook_endpoints
         where enabled for key share",
    )
    .fetch_all(&mut *tx)
    .await?;
    if !subscriptions.is_empty() {
        let events = enrich(&mut tx, rows).await?;
        queue(&mut tx, tenant, &wanted(&subscriptions, &events)).await?;
    }
    sqlx::query("update event_outbox set dispatched_at = now() where id = any($1)")
        .bind(&claimed)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    prometheus::count_events(&kinds);
    Ok(claimed.len() as u64)
}

fn wanted<'a>(subscriptions: &[Subscription], events: &'a [Event]) -> Vec<(Uuid, &'a Event)> {
    events
        .iter()
        .flat_map(|event| {
            subscriptions
                .iter()
                .filter(move |subscription| subscription.receives(event))
                .map(move |subscription| (subscription.id, event))
        })
        .collect()
}

pub async fn queue(tx: &mut Tx, tenant: Tenant, wanted: &[(Uuid, &Event)]) -> sqlx::Result<u64> {
    if wanted.is_empty() {
        return Ok(0);
    }
    let (endpoints, targets): (Vec<Uuid>, Vec<Uuid>) = wanted
        .iter()
        .map(|(endpoint_id, event)| (*endpoint_id, event.id))
        .unzip();
    let once: HashMap<Uuid, &Event> = wanted.iter().map(|(_, event)| (event.id, *event)).collect();
    let (events, payloads): (Vec<Uuid>, Vec<String>) = once
        .into_values()
        .map(|event| (event.id, event.payload().to_string()))
        .unzip();
    let queued = sqlx::query(
        "insert into webhook_deliveries(org_id, environment_id, endpoint_id, event_id, payload)
         select $1, $2, d.endpoint_id, e.id, e.payload
         from unnest($3::uuid[], $4::uuid[]) as d(endpoint_id, event_id)
         join unnest($5::uuid[], $6::text[]) as e(id, payload) on e.id = d.event_id
         on conflict (endpoint_id, event_id) do nothing",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(&endpoints)
    .bind(&targets)
    .bind(&events)
    .bind(&payloads)
    .execute(&mut **tx)
    .await?;
    Ok(queued.rows_affected())
}

pub async fn recover(app: &App) -> anyhow::Result<u64> {
    let expired: Vec<(Uuid, Uuid, Uuid)> = sqlx::query_as(
        "select id, org_id, environment_id from webhook_deliveries
         where status = 'delivering' and lease_until < now() limit $1",
    )
    .bind(RECOVER_BATCH)
    .fetch_all(&app.db)
    .await?;
    let mut recovered = 0;
    for (id, org_id, environment_id) in expired {
        let tenant = Tenant {
            org_id,
            environment_id,
        };
        recovered += release(app, tenant, id).await?;
    }
    Ok(recovered)
}

async fn release(app: &App, tenant: Tenant, id: Uuid) -> sqlx::Result<u64> {
    let mut tx = app.tenant(tenant).await?;
    let released: Option<(Uuid, bool)> = sqlx::query_as(
        "update webhook_deliveries d set
            status = case when d.resume_at is null and (held.replaying or d.cycle_attempts >= $2)
                then 'failed' else 'pending' end,
            next_attempt_at = coalesce(d.resume_at, now()), replaying = false, resume_at = null,
            claim_id = null, lease_until = null,
            error = 'The worker stopped before the response was recorded; a retry may repeat the delivery.'
         from (select id, replaying from webhook_deliveries
            where id = $1 and status = 'delivering' and lease_until < now() for update skip locked) held
         where d.id = held.id
         returning d.endpoint_id, d.status = 'failed' and not held.replaying",
    )
    .bind(id)
    .bind(RETRY_SECONDS.len() as i32)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((endpoint_id, exhausted)) = released else {
        return Ok(0);
    };
    sqlx::query(
        "update webhook_attempts set finished_at = now(),
            error = 'The worker stopped before the response was recorded.'
         where delivery_id = $1 and finished_at is null",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    if exhausted {
        disable_if_failing(&mut tx, tenant, endpoint_id).await?;
    }
    tx.commit().await?;
    Ok(1)
}
