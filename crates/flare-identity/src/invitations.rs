use crate::{audit, invites};
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{delete, post},
};
use flare_core::{
    ApiError, App, Id, Principal, Result,
    auth::{Action, Role},
    db::Tx,
};
use serde_json::{Value, json};
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new()
        .route("/invitations/{id}", delete(revoke))
        .route("/invitations/{id}/resend", post(resend))
}

async fn find(tx: &mut Tx, principal: &Principal, id: Uuid) -> Result<(String, String)> {
    let (email, role): (String, String) = sqlx::query_as(
        "select email, role from invites where id = $1 and accepted_at is null for update",
    )
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| ApiError::not_found("Invitation"))?;
    if role == Role::Owner.as_str() && principal.role != Role::Owner {
        return Err(ApiError::forbidden(
            "invalid_permission",
            "Only an owner can change the invitation of an owner.",
        ));
    }
    Ok((email, role))
}

async fn resend(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<(StatusCode, Json<Value>)> {
    principal.require(Action::ManageTeam)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let (email, role) = find(&mut tx, &principal, id).await?;
    tx.commit().await?;
    let sent = invites::issue(&app, &principal, &email, &role).await?;
    let mut body = serde_json::to_value(sent)?;
    body["object"] = "invitation".into();
    Ok((StatusCode::CREATED, Json(body)))
}

async fn revoke(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    principal.require(Action::ManageTeam)?;
    let mut tx = app.tenant(principal.tenant).await?;
    find(&mut tx, &principal, id).await?;
    let ended =
        sqlx::query("update invites set expires_at = now() where id = $1 and expires_at > now()")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    if ended.rows_affected() == 0 {
        return Err(ApiError::not_found("Invitation"));
    }
    audit::record(
        &mut tx,
        &principal,
        "member.invitation_revoked",
        id,
        json!({}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(
        json!({"object": "invitation", "id": id, "deleted": true}),
    ))
}
