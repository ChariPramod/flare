use flare_core::{Principal, db::Tx};
use serde_json::Value;
use uuid::Uuid;

pub async fn record(
    tx: &mut Tx,
    principal: &Principal,
    action: &str,
    resource_id: Uuid,
    metadata: Value,
) -> sqlx::Result<()> {
    record_all(tx, principal, action, &[resource_id], metadata).await
}

pub async fn record_named(
    tx: &mut Tx,
    principal: &Principal,
    action: &str,
    resource: &str,
) -> sqlx::Result<()> {
    sqlx::query(
        "insert into audit_logs(org_id, environment_id, actor_id, action, resource_id) values ($1, $2, $3, $4, $5)",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(principal.actor_id().to_string())
    .bind(action)
    .bind(resource)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn record_all(
    tx: &mut Tx,
    principal: &Principal,
    action: &str,
    resources: &[Uuid],
    metadata: Value,
) -> sqlx::Result<()> {
    sqlx::query(
        "insert into audit_logs(org_id, environment_id, actor_id, action, resource_id, metadata)
         select $1, $2, $3, $4, id::text, $6 from unnest($5::uuid[]) as id",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(principal.actor_id().to_string())
    .bind(action)
    .bind(resources)
    .bind(metadata)
    .execute(&mut **tx)
    .await?;
    Ok(())
}
