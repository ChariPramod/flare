use flare_core::{Principal, db::Tx};

pub async fn record(
    tx: &mut Tx,
    principal: &Principal,
    action: &str,
    resource: &str,
) -> sqlx::Result<()> {
    sqlx::query(
        "insert into audit_logs(org_id, environment_id, actor_id, action, resource_id)
         values ($1, $2, $3, $4, $5)",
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
