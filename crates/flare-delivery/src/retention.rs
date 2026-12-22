use crate::dmarc;
use anyhow::Result;
use flare_core::{App, db::Tx};
use uuid::Uuid;

const PURGE_BATCH: i64 = 200;
const SWEEP_BATCH: i64 = 100;
const CAPTURED_DAYS: i32 = 30;

pub async fn purge(app: &App, ids: &[Uuid]) -> Result<u64> {
    let mut tx = app.db.begin().await?;
    let purged: Vec<(Option<String>, Vec<String>)> = sqlx::query_as(
        "with doomed as (
            select id, org_id, environment_id, envelope_from, mime_key, array(select file->>'key' from jsonb_array_elements(
                case jsonb_typeof(request->'attachments') when 'array' then request->'attachments' else '[]' end
             ) as file where file ? 'key') as files
            from messages where id = any($1) and content_purged_at is null and delivery_finished_at is not null
            for update skip locked
         ), emptied as (
            update inbox_emails e set snippet = '' from doomed d
            join inboxes i on i.org_id = d.org_id and i.environment_id = d.environment_id
                and i.email_address = d.envelope_from
            where e.inbox_id = i.id and e.id = d.id
         )
         update messages m set mime_key = null, content_purged_at = now(),
            request = m.request || '{\"html\": null, \"text\": null, \"attachments\": []}'
         from doomed where m.id = doomed.id returning doomed.mime_key, doomed.files",
    )
    .bind(ids)
    .fetch_all(&mut *tx)
    .await?;
    let count = purged.len() as u64;
    let keys: Vec<String> = purged
        .into_iter()
        .flat_map(|(mime_key, files)| mime_key.into_iter().chain(files))
        .collect();
    tombstone_files(app, &mut tx, &keys).await?;
    tx.commit().await?;
    remove_files(app, &keys).await?;
    Ok(count)
}

pub async fn tombstone_files(app: &App, tx: &mut Tx, keys: &[String]) -> sqlx::Result<()> {
    sqlx::query(
        "update object_uploads set state = 'tombstoned', tombstoned_at = coalesce(tombstoned_at, now()),
            next_check_at = now() + interval '1 hour'
         where storage_identity = $1 and object_key = any($2)",
    )
    .bind(app.store.identity())
    .bind(keys)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn remove_files(app: &App, keys: &[String]) -> Result<()> {
    for key in keys {
        app.store.remove(key).await?;
    }
    sqlx::query(
        "update object_uploads set delete_attempts = delete_attempts + 1, last_deleted_at = now()
         where storage_identity = $1 and object_key = any($2) and state = 'tombstoned'",
    )
    .bind(app.store.identity())
    .bind(keys)
    .execute(&app.db)
    .await?;
    Ok(())
}

pub(crate) async fn purge_expired(app: &App) -> Result<u64> {
    let expired: Vec<Uuid> = sqlx::query_scalar(
        "select due.id from environment_settings s
         cross join lateral (
            select m.id from messages m
            where m.org_id = s.org_id and m.environment_id = s.environment_id
                and m.content_purged_at is null and m.delivery_finished_at is not null
                and m.created_at < now() - s.content_retention_days * interval '1 day'
            order by m.created_at limit $1
         ) due
         where s.content_retention_days is not null
         union
         select due.id from environment_settings s
         cross join lateral (
            select m.id from messages m
            where m.org_id = s.org_id and m.environment_id = s.environment_id
                and m.content_purged_at is null and m.delivery_finished_at is not null
                and m.created_at > now() - interval '7 days'
                and m.request->>'html' is null and m.request->>'text' is null
            order by m.created_at limit $1
         ) due
         where not s.store_content
         union
         select due.id from environments e
         left join environment_settings s on s.org_id = e.org_id and s.environment_id = e.id
         cross join lateral (
            select m.id from messages m
            where m.org_id = e.org_id and m.environment_id = e.id and m.sandbox
                and m.content_purged_at is null and m.delivery_finished_at is not null
                and m.created_at < now() - $2 * interval '1 day'
            order by m.created_at limit $1
         ) due
         where s.content_retention_days is null
         limit $1",
    )
    .bind(PURGE_BATCH)
    .bind(CAPTURED_DAYS)
    .fetch_all(&app.db)
    .await?;
    if expired.is_empty() {
        return Ok(0);
    }
    purge(app, &expired).await
}

pub(crate) async fn sweep_uploads(app: &App) -> Result<u64> {
    let Some(identity) = app.store.identity() else {
        return Ok(0);
    };
    let abandoned: Vec<String> = sqlx::query_scalar(
        "with due as (
            select id, exists(select 1 from messages where mime_key = object_key)
                or exists(select 1 from messages where request->'attachments'
                    @> jsonb_build_array(jsonb_build_object('key', object_key)))
                or exists(select 1 from inbound_messages where raw_key = object_key or body_key = object_key)
                or exists(select 1 from inbound_attachments a where a.object_key = object_uploads.object_key) as used
            from object_uploads
            where storage_identity = $1 and next_check_at <= now() and state in ('prepared', 'tombstoned')
            order by next_check_at limit $2 for update skip locked
         ), checked as (
            update object_uploads u set
                state = case when due.used then u.state else 'tombstoned' end,
                tombstoned_at = case when due.used then u.tombstoned_at else coalesce(u.tombstoned_at, now()) end,
                next_check_at = now() + least(interval '30 days', interval '1 hour' * power(2, least(u.delete_attempts, 12)))
            from due where u.id = due.id returning u.object_key, due.used
         )
         select object_key from checked where not used",
    )
    .bind(identity)
    .bind(SWEEP_BATCH)
    .fetch_all(&app.db)
    .await?;
    remove_files(app, &abandoned).await?;
    Ok(abandoned.len() as u64)
}

pub(crate) async fn forget_old_usage(app: &App) -> Result<u64> {
    dmarc::forget_old(app).await?;
    sqlx::query("delete from sending_usage where minute < now() - interval '2 days'")
        .execute(&app.db)
        .await?;
    sqlx::query("delete from sending_dispatches where created_at < now() - interval '1 day'")
        .execute(&app.db)
        .await?;
    Ok(0)
}
