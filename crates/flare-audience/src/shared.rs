use crate::audit;
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Principal, Result,
    db::{Tx, enter_tenant},
};
use serde_json::json;
use uuid::Uuid;

#[derive(Clone, Copy)]
pub enum Resource {
    StaticSegment,
    DynamicSegment,
    Topic,
}

async fn require_unused(tx: &mut Tx, id: Uuid) -> Result<()> {
    let broadcasts: Vec<String> = sqlx::query_scalar(
        "select name from broadcasts
         where status in ('scheduled', 'sending') and $1 in (list_id, segment_id, topic_id) limit 5",
    )
    .bind(id)
    .fetch_all(&mut **tx)
    .await?;
    if broadcasts.is_empty() {
        return Ok(());
    }
    Err(ApiError::conflict(
        "resource_in_use",
        format!(
            "These broadcasts are being sent with it: {}.",
            broadcasts.join(", ")
        ),
    )
    .hint("Cancel the broadcasts or wait until they are sent."))
}

pub async fn retire(
    app: &App,
    principal: &Principal,
    resource: Resource,
    id: Uuid,
) -> Result<(Tx, DateTime<Utc>)> {
    let (sql, label, action) = match resource {
        Resource::StaticSegment => (
            "update contact_lists set deleted_at = now(), updated_at = now(), name = id::text
             where id = $1 and org_id = $2 and environment_id = $3 and deleted_at is null returning now()",
            "Segment",
            "segment.deleted",
        ),
        Resource::DynamicSegment => (
            "update audience_segments set deleted_at = now(), updated_at = now()
             where id = $1 and org_id = $2 and environment_id = $3 and deleted_at is null returning now()",
            "Segment",
            "segment.deleted",
        ),
        Resource::Topic => (
            "update audience_topics set deleted_at = now(), updated_at = now()
             where id = $1 and org_id = $2 and environment_id = $3 and deleted_at is null returning now()",
            "Topic",
            "topic.deleted",
        ),
    };
    let mut tx = app.db.begin().await?;
    let at: DateTime<Utc> = sqlx::query_scalar(sql)
        .bind(id)
        .bind(principal.tenant.org_id)
        .bind(principal.tenant.environment_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| ApiError::not_found(label))?;
    enter_tenant(&mut tx, principal.tenant).await?;
    require_unused(&mut tx, id).await?;
    audit::record(&mut tx, principal, action, id, json!({})).await?;
    Ok((tx, at))
}
