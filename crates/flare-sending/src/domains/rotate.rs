use super::{generate_keys, model, records};
use crate::audit;
use axum::{Json, extract::State};
use flare_core::{App, Id, Principal, Result};
use serde_json::{Value, json};
use sqlx::types::Json as Jsonb;

pub async fn rotate(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Value>> {
    let current = model::get(&app, principal.tenant, id).await?;
    if current.next_dkim_selector.is_some() {
        return Ok(Json(current.details(&app.config)));
    }
    let keys = generate_keys(&app, principal.tenant).await?;
    let mut tx = app.tenant(principal.tenant).await?;
    let mut domain = model::load(&mut tx, id, true).await?;
    if domain.next_dkim_selector.is_none() {
        domain.next_dkim_selector = Some(keys.selector.clone());
        domain.next_dkim_public = Some(keys.public.clone());
        let known = domain.current_records(&app.config);
        sqlx::query(
            "update domains set next_dkim_selector = $2, next_dkim_public = $3, next_dkim_private_cipher = $4,
                records = $5, next_check_at = now() where id = $1",
        )
        .bind(id)
        .bind(&keys.selector)
        .bind(&keys.public)
        .bind(&keys.cipher)
        .bind(Jsonb(&known))
        .execute(&mut *tx)
        .await?;
        audit::record(
            &mut tx,
            &principal,
            "domain.dkim_rotation_started",
            Some(id),
            json!({"host": records::dkim_host(&keys.selector, &domain.name)}),
        )
        .await?;
    }
    let domain = model::load(&mut tx, id, false).await?;
    tx.commit().await?;
    Ok(Json(domain.details(&app.config)))
}
