use crate::policy::Admission;
use flare_core::{ApiError, App, Result, Tenant, db::Tx};
use serde_json::Value;
use uuid::Uuid;

#[derive(Clone, Debug)]
pub struct PinnedRoute {
    pub id: Uuid,
    pub revision: i32,
    pub snapshot: Value,
}

pub async fn resolve(
    _app: &App,
    _tx: &mut Tx,
    _tenant: Tenant,
    _domain_id: Uuid,
    _admission: &Admission,
) -> Result<PinnedRoute> {
    Err(ApiError::forbidden(
        "route_required",
        "An approved sending route is required.",
    ))
}
