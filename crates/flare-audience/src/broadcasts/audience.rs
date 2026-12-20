use super::model::Broadcast;
use crate::segments;
use flare_core::{Result, Tenant, db::Tx};
use sqlx::{Postgres, QueryBuilder};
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
    match broadcast.audience() {
        Some(id) => match segments::lookup(tx, id).await? {
            Some(segment) => segment.push(query)?,
            None => {
                query.push("false");
            }
        },
        None => {
            query.push("true");
        }
    }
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

pub async fn assign_variants(tx: &mut Tx, broadcast: &Broadcast) -> Result<()> {
    if broadcast.variants.is_empty() {
        return Ok(());
    }
    let mut total = 0;
    let bounds: Vec<i32> = broadcast
        .variants
        .iter()
        .map(|variant| {
            total += variant.weight;
            total
        })
        .collect();
    sqlx::query(
        "with ranked as (
            select contact_id, row_number() over (order by md5(contact_id::text || broadcast_id::text)) - 1 as n,
                count(*) over () as size
            from broadcast_recipients where broadcast_id = $1 and status = 'pending')
         update broadcast_recipients r set variant = (
            select min(bound.position) - 1 from unnest($3::integer[]) with ordinality as bound(upto, position)
            where ranked.n % $4 < bound.upto)
         from ranked where r.broadcast_id = $1 and r.contact_id = ranked.contact_id
            and ranked.n < ceil(ranked.size * $2::integer / 100.0)",
    )
    .bind(broadcast.id)
    .bind(broadcast.test_percent.unwrap_or(100))
    .bind(&bounds)
    .bind(total)
    .execute(&mut **tx)
    .await?;
    Ok(())
}
