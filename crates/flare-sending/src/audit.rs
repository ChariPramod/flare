use flare_core::{Principal, Tenant, db::Tx};
use serde_json::Value;
use uuid::Uuid;

pub async fn record(
    tx: &mut Tx,
    principal: &Principal,
    action: &str,
    resource_id: Option<Uuid>,
    metadata: Value,
) -> sqlx::Result<()> {
    let actor = principal.actor_id().to_string();
    record_as(tx, principal.tenant, &actor, action, resource_id, metadata).await
}

pub async fn record_as(
    tx: &mut Tx,
    tenant: Tenant,
    actor: &str,
    action: &str,
    resource_id: Option<Uuid>,
    metadata: Value,
) -> sqlx::Result<()> {
    sqlx::query(
        "insert into audit_logs(org_id, environment_id, actor_id, action, resource_id, metadata)
         values ($1, $2, $3, $4, $5, $6)",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(actor)
    .bind(action)
    .bind(resource_id.map(|id| id.to_string()))
    .bind(metadata)
    .execute(&mut **tx)
    .await?;
    Ok(())
}
