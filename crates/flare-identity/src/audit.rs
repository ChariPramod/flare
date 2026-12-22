use flare_core::{Principal, db::Tx};
use serde_json::{Value, json};
use uuid::Uuid;

pub async fn record(
    tx: &mut Tx,
    principal: &Principal,
    action: &str,
    resource_id: Uuid,
    metadata: Value,
) -> sqlx::Result<()> {
    sqlx::query(
        "insert into audit_logs(org_id, environment_id, actor_id, action, resource_id, metadata)
         values ($1, $2, $3, $4, $5, $6)",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(principal.actor_id().to_string())
    .bind(action)
    .bind(resource_id.to_string())
    .bind(metadata)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn record_everywhere(tx: &mut Tx, user_id: Uuid, action: &str) -> sqlx::Result<()> {
    sqlx::query(
        "insert into audit_logs(org_id, actor_id, action, resource_id)
         select org_id, user_id::text, $2, user_id::text from memberships where user_id = $1",
    )
    .bind(user_id)
    .bind(action)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn joined(tx: &mut Tx, org_id: Uuid, user_id: Uuid) -> sqlx::Result<()> {
    sqlx::query(
        "insert into audit_logs(org_id, actor_id, action, resource_id, metadata)
         values ($1, $2, 'member.joined', $2, $3)",
    )
    .bind(org_id)
    .bind(user_id.to_string())
    .bind(json!({}))
    .execute(&mut **tx)
    .await?;
    Ok(())
}
