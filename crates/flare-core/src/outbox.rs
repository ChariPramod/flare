use crate::{auth::Tenant, cause, db::Tx};
use serde_json::Value;
use uuid::Uuid;

pub async fn emit(tx: &mut Tx, tenant: Tenant, kind: &str, data: Value) -> sqlx::Result<Uuid> {
    sqlx::query_scalar(
        "insert into event_outbox(org_id, environment_id, type, data, actor) values ($1, $2, $3, $4, $5) returning id",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(kind)
    .bind(data)
    .bind(cause::current())
    .fetch_one(&mut **tx)
    .await
}
