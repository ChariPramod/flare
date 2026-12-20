use super::{attachments, model};
use axum::{Json, extract::State};
use flare_core::{App, Id, Principal, Result};
use serde_json::{Value, json};

pub async fn content(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let email = model::load(&mut tx, &principal, id).await?;
    tx.commit().await?;
    if email.content_purged_at.is_some() {
        return Err(attachments::purged());
    }
    let raw = match &email.mime_key {
        Some(key) => {
            let raw = app.store.get(key, app.config.mime_max_bytes).await?;
            Some(String::from_utf8_lossy(&raw).into_owned())
        }
        None => None,
    };
    Ok(Json(json!({
        "object": "email_content",
        "id": id,
        "subject": email.row.subject,
        "html": email.row.request["html"],
        "text": email.row.request["text"],
        "raw": raw,
    })))
}
