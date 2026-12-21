use crate::{auth::Tenant, db::Tx};
use serde_json::Value;
use uuid::Uuid;

pub async fn emit(tx: &mut Tx, tenant: Tenant, kind: &str, data: Value) -> sqlx::Result<Uuid> {
    sqlx::query_scalar(
        "insert into event_outbox(org_id, environment_id, type, data) values ($1, $2, $3, $4) returning id",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(kind)
    .bind(data)
    .fetch_one(&mut **tx)
    .await
}
