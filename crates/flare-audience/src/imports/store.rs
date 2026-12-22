use super::{Plan, Target, rows::Row};
use crate::contacts;
use flare_core::{
    App, Tenant,
    consent::{self, Source},
    db::Tx,
    opt_outs,
};
use serde_json::Value;
use std::collections::HashSet;
use uuid::Uuid;

const BATCH: usize = 1000;

#[derive(Default)]
pub struct Counts {
    pub created: usize,
    pub updated: usize,
    pub skipped: usize,
}

pub async fn store(
    app: &App,
    tx: &mut Tx,
    tenant: Tenant,
    plan: &Plan,
    rows: &[(String, Row)],
) -> sqlx::Result<Counts> {
    consent::given_by(tx, Source::Import).await?;
    let mut counts = Counts::default();
    for batch in rows.chunks(BATCH) {
        store_batch(app, tx, tenant, plan, batch, &mut counts).await?;
    }
    Ok(counts)
}

async fn store_batch(
    app: &App,
    tx: &mut Tx,
    tenant: Tenant,
    plan: &Plan,
    batch: &[(String, Row)],
    counts: &mut Counts,
) -> sqlx::Result<()> {
    let emails: Vec<&str> = batch.iter().map(|(email, _)| email.as_str()).collect();
    let column = |pick: fn(&Row) -> &Option<String>| -> Vec<&str> {
        batch
            .iter()
            .map(|(_, row)| pick(row).as_deref().unwrap_or_default())
            .collect()
    };
    let properties: Vec<Value> = batch
        .iter()
        .map(|(_, row)| Value::Object(row.properties.clone()))
        .collect();
    let known: Vec<(Uuid, bool)> = sqlx::query_as(
        "select id, deleted_at is not null from contacts where email = any($1) order by email for update",
    )
    .bind(&emails)
    .fetch_all(&mut **tx)
    .await?;
    let deleted: HashSet<Uuid> = known
        .into_iter()
        .filter_map(|(id, deleted)| deleted.then_some(id))
        .collect();
    let opted_out = opt_outs::remembered(app, tx, tenant, &emails).await?;
    let unsubscribed: Vec<bool> = batch
        .iter()
        .zip(opted_out)
        .map(|((_, row), opted_out)| row.unsubscribed || opted_out)
        .collect();
    let saved: Vec<(Uuid, bool)> = sqlx::query_as(
        "insert into contacts as c (org_id, environment_id, email, first_name, last_name, unsubscribed, properties)
         select $1, $2, r.email, r.first_name, r.last_name, r.unsubscribed, jsonb_strip_nulls(r.properties)
         from unnest($3::text[], $4::text[], $5::text[], $6::boolean[], $7::jsonb[])
            as r(email, first_name, last_name, unsubscribed, properties)
         order by r.email
         on conflict (org_id, environment_id, email) do update set
            first_name = case when excluded.first_name = '' and c.deleted_at is null and not $9 then c.first_name else excluded.first_name end,
            last_name = case when excluded.last_name = '' and c.deleted_at is null and not $10 then c.last_name else excluded.last_name end,
            properties = jsonb_strip_nulls(case when c.deleted_at is null then c.properties else '{}' end
                || (select r.properties from unnest($3::text[], $7::jsonb[]) as r(email, properties) where r.email = c.email)),
            unsubscribed = c.unsubscribed or excluded.unsubscribed,
            created_at = case when c.deleted_at is null then c.created_at else now() end,
            deleted_at = null, updated_at = now()
         where case when c.deleted_at is null then not $8 else not $11 end
         returning id, xmax = 0",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(&emails)
    .bind(column(|row| &row.first_name))
    .bind(column(|row| &row.last_name))
    .bind(&unsubscribed)
    .bind(&properties)
    .bind(plan.skip_existing)
    .bind(plan.exact && plan.maps(&Target::FirstName))
    .bind(plan.exact && plan.maps(&Target::LastName))
    .bind(plan.exact)
    .fetch_all(&mut **tx)
    .await?;
    let members: Vec<Uuid> = if plan.skip_existing {
        sqlx::query_scalar("select id from contacts where email = any($1) and deleted_at is null")
            .bind(&emails)
            .fetch_all(&mut **tx)
            .await?
    } else {
        saved.iter().map(|(id, _)| *id).collect()
    };
    counts.skipped += batch.len() - saved.len();
    let (created, updated): (Vec<_>, Vec<_>) = saved
        .into_iter()
        .partition(|(id, inserted)| *inserted || deleted.contains(id));
    counts.created += created.len();
    counts.updated += updated.len();
    sqlx::query(
        "insert into contact_list_members(org_id, environment_id, list_id, contact_id)
         select $1, $2, l.id, c.id from contact_lists l cross join unnest($3::uuid[]) as c(id)
         where l.id = any($4) on conflict do nothing",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(&members)
    .bind(&plan.segments)
    .execute(&mut **tx)
    .await?;
    for (topic, enabled) in &plan.topics {
        sqlx::query(
            "insert into contact_topic_preferences as p (org_id, environment_id, contact_id, topic_id, enabled)
             select $1, $2, c.id, t.id, $5 from audience_topics t cross join unnest($3::uuid[]) as c(id)
             where t.id = $4
             on conflict (org_id, environment_id, contact_id, topic_id) do update set enabled = false
             where not excluded.enabled and p.enabled",
        )
        .bind(tenant.org_id)
        .bind(tenant.environment_id)
        .bind(&members)
        .bind(topic)
        .bind(enabled)
        .execute(&mut **tx)
        .await?;
    }
    for (kind, contacts) in [("contact.created", created), ("contact.updated", updated)] {
        let ids: Vec<Uuid> = contacts.into_iter().map(|(id, _)| id).collect();
        contacts::emit(tx, tenant, kind, &ids).await?;
    }
    Ok(())
}

pub async fn keep_opt_outs(tx: &mut Tx, tenant: Tenant, emails: &[String]) -> sqlx::Result<()> {
    let kept: Vec<(Uuid, bool, bool)> = sqlx::query_as(
        "insert into contacts as c (org_id, environment_id, email, unsubscribed)
         select $1, $2, email, true from unnest($3::text[]) as email order by email
         on conflict (org_id, environment_id, email) do update set unsubscribed = true, updated_at = now()
         where not c.unsubscribed
         returning id, xmax = 0, deleted_at is not null",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(emails)
    .fetch_all(&mut **tx)
    .await?;
    for (kind, inserted) in [("contact.created", true), ("contact.updated", false)] {
        let ids: Vec<Uuid> = kept
            .iter()
            .filter(|(_, created, deleted)| *created == inserted && !deleted)
            .map(|(id, _, _)| *id)
            .collect();
        contacts::emit(tx, tenant, kind, &ids).await?;
    }
    Ok(())
}
