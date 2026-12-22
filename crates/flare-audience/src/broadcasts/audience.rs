use super::model::{Broadcast, When};
use crate::segments::{self, Segment};
use flare_core::{Result, Tenant, db::Tx};
use sqlx::{Postgres, QueryBuilder};
use std::collections::HashMap;
use uuid::Uuid;

pub const DELETED: &str = "The contact was deleted.";
pub const UNSUBSCRIBED: &str = "The contact unsubscribed.";
pub const OPTED_OUT: &str = "The contact opted out of the topic.";
pub const SUPPRESSED: &str = "The address is suppressed.";

macro_rules! refusal {
    () => {
        "case when contacts.deleted_at is not null then 'The contact was deleted.'
            when contacts.unsubscribed then 'The contact unsubscribed.'
            when b.topic_id is not null and not coalesce((select coalesce(p.enabled, t.default_opt_in) from audience_topics t
                left join contact_topic_preferences p on p.topic_id = t.id and p.contact_id = contacts.id
                where t.id = b.topic_id), false) then 'The contact opted out of the topic.'
            when exists (select 1 from suppressions s where s.address = contacts.email) then 'The address is suppressed.' end"
    };
}
pub(super) use refusal;

pub async fn push(
    tx: &mut Tx,
    query: &mut QueryBuilder<Postgres>,
    broadcast: &Broadcast,
) -> Result<()> {
    let segment = match broadcast.audience() {
        Some(id) => segments::lookup(tx, id).await?,
        None => None,
    };
    push_segment(query, broadcast.audience(), segment.as_ref())?;
    push_follow_up(query, broadcast.follow_up_of, broadcast.follow_up_when);
    Ok(())
}

pub fn push_segment(
    query: &mut QueryBuilder<Postgres>,
    wanted: Option<Uuid>,
    segment: Option<&Segment>,
) -> Result<()> {
    match (wanted, segment) {
        (_, Some(segment)) => segment.push(query)?,
        (Some(_), None) => {
            query.push("false");
        }
        (None, None) => {
            query.push("true");
        }
    }
    Ok(())
}

pub fn push_follow_up(
    query: &mut QueryBuilder<Postgres>,
    original: Option<Uuid>,
    when: Option<When>,
) {
    let (Some(original), Some(when)) = (original, when) else {
        return;
    };
    query.push(
        " and exists (select 1 from broadcast_recipients f join message_recipients m on m.org_id = f.org_id
            and m.environment_id = f.environment_id and m.message_id = f.message_id
            where f.org_id = contacts.org_id and f.environment_id = contacts.environment_id
                and f.contact_id = contacts.id and mail_delivered(m.sent_at, m.delivered_at, m.bounced_at)
                and m.complained_at is null and f.unsubscribed_at is null and m.clicked_at is null",
    );
    if when == When::NotOpened {
        query.push(" and m.opened_at is null");
    }
    query.push(" and f.broadcast_id = ");
    query.push_bind(original);
    query.push(")");
}

pub async fn drop_answered(tx: &mut Tx, broadcast: &Broadcast) -> Result<()> {
    if broadcast.follow_up_of.is_none() {
        return Ok(());
    }
    let mut query = QueryBuilder::new("delete from broadcast_recipients r where r.broadcast_id = ");
    query.push_bind(broadcast.id);
    query.push(
        " and r.status = 'pending' and not exists (select 1 from contacts where contacts.id = r.contact_id",
    );
    push_follow_up(&mut query, broadcast.follow_up_of, broadcast.follow_up_when);
    query.push(")");
    query.build().execute(&mut **tx).await?;
    Ok(())
}

pub async fn deleted_choice(tx: &mut Tx, broadcast: &Broadcast) -> Result<Option<&'static str>> {
    if let Some(id) = broadcast.audience()
        && segments::lookup(tx, id).await?.is_none()
    {
        return Ok(Some(
            "The segment of this broadcast was deleted. Choose another `segment_id`.",
        ));
    }
    let topic_deleted: bool = sqlx::query_scalar(
        "select $1::uuid is not null and not exists(select 1 from audience_topics where id = $1)",
    )
    .bind(broadcast.topic_id)
    .fetch_one(&mut **tx)
    .await?;
    Ok(topic_deleted.then_some(
        "The topic of this broadcast was deleted. Choose another `topic_id`, or set it to null.",
    ))
}

pub async fn plan_for_many(tx: &mut Tx) -> Result<()> {
    sqlx::query("set local enable_nestloop = off")
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub async fn snapshot(tx: &mut Tx, tenant: Tenant, broadcast: &Broadcast) -> Result<()> {
    let mut query = QueryBuilder::new(
        "insert into broadcast_recipients(org_id, environment_id, broadcast_id, contact_id) select ",
    );
    query.push_bind(tenant.org_id);
    query.push(", ");
    query.push_bind(tenant.environment_id);
    query.push(", ");
    query.push_bind(broadcast.id);
    query.push(", contacts.id from contacts where contacts.deleted_at is null and ");
    push(tx, &mut query, broadcast).await?;
    query.push(" on conflict do nothing");
    query.build().execute(&mut **tx).await?;
    Ok(())
}

pub async fn skip_refused(tx: &mut Tx, id: Uuid) -> Result<()> {
    sqlx::query(concat!(
        "update broadcast_recipients r set status = 'skipped', error = checked.reason
         from (select r.contact_id, ",
        refusal!(),
        " as reason from broadcast_recipients r join broadcasts b on b.id = r.broadcast_id
            join contacts on contacts.id = r.contact_id
            where r.broadcast_id = $1 and r.status = 'pending') checked
         where r.broadcast_id = $1 and r.contact_id = checked.contact_id and checked.reason is not null"
    ))
    .bind(id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

macro_rules! shuffled {
    () => {
        "hashtextextended(contact_id::text || broadcast_id::text, 0)"
    };
}

pub async fn assign_variants(tx: &mut Tx, broadcast: &Broadcast) -> Result<()> {
    if broadcast.variants.is_empty() {
        return Ok(());
    }
    let pending: i64 = sqlx::query_scalar(
        "select count(*) from broadcast_recipients where broadcast_id = $1 and status = 'pending'",
    )
    .bind(broadcast.id)
    .fetch_one(&mut **tx)
    .await?;
    let share = |whole: i64, part: i64, parts: i64| (whole * part + parts - 1) / parts;
    let tested = share(pending, broadcast.test_percent.unwrap_or(100).into(), 100);
    let total: i64 = broadcast.variants.iter().map(|v| i64::from(v.weight)).sum();
    let mut weight = 0;
    let ends: Vec<i64> = broadcast
        .variants
        .iter()
        .map(|variant| {
            weight += i64::from(variant.weight);
            share(tested, weight, total)
        })
        .collect();
    let hashes: HashMap<i64, i64> = sqlx::query_as(concat!(
        "select position, hash from (
            select hash, row_number() over (order by hash) - 1 as position from (
                select ",
        shuffled!(),
        " as hash from broadcast_recipients where broadcast_id = $1 and status = 'pending') hashed) ranked
         where position = any($2)"
    ))
    .bind(broadcast.id)
    .bind(&ends)
    .fetch_all(&mut **tx)
    .await?
    .into_iter()
    .collect();
    let bounds: Vec<i64> = ends
        .iter()
        .map(|end| hashes.get(end).copied().unwrap_or(i64::MAX))
        .collect();
    sqlx::query(concat!(
        "update broadcast_recipients set variant = (
            select min(bound.position) - 1 from unnest($2::bigint[]) with ordinality as bound(hash, position)
            where ",
        shuffled!(),
        " < bound.hash)
         where broadcast_id = $1 and status = 'pending'"
    ))
    .bind(broadcast.id)
    .bind(&bounds)
    .execute(&mut **tx)
    .await?;
    Ok(())
}
