use crate::{
    audit,
    input::{PASSWORD, check_length, person},
    mfa, password,
    sessions::{self, User},
};
use axum::{
    Extension, Json, Router,
    extract::State,
    routing::{patch, post},
};
use flare_core::{ApiError, App, Body, Principal, Result};
use serde::Deserialize;
use serde_json::{Value, json};

pub fn router() -> Router<App> {
    Router::new()
        .route("/me", patch(rename))
        .route("/me/password", post(change_password))
        .route("/me/recovery-codes", post(replace_recovery_codes))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rename {
    name: String,
}

async fn rename(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
    Body(input): Body<Rename>,
) -> Result<Json<Value>> {
    let person = person(&principal)?;
    let name = input.name.trim();
    check_length("name", name, 1..=120)?;
    let mut tx = app.db.begin().await?;
    sqlx::query("update users set name = $2 where id = $1")
        .bind(person.user_id)
        .bind(name)
        .execute(&mut *tx)
        .await?;
    audit::record_everywhere(&mut tx, person.user_id, "member.renamed").await?;
    let user: User = sessions::user(&mut *tx, person.user_id).await?;
    tx.commit().await?;
    let mut body = serde_json::to_value(user)?;
    body["object"] = "person".into();
    Ok(Json(body))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChangePassword {
    current_password: String,
    new_password: String,
}

async fn change_password(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
    Body(input): Body<ChangePassword>,
) -> Result<Json<Value>> {
    let person = person(&principal)?;
    check_length("current_password", &input.current_password, 0..=256)?;
    check_length("new_password", &input.new_password, PASSWORD)?;
    let account = password::check(&app, person.user_id, &input.current_password).await?;
    let new = password::hash(&input.new_password).await?;
    let mut tx = app.db.begin().await?;
    let changed =
        sqlx::query("update users set password_hash = $3 where id = $1 and password_hash = $2")
            .bind(person.user_id)
            .bind(account.password_hash)
            .bind(new)
            .execute(&mut *tx)
            .await?;
    if changed.rows_affected() == 0 {
        return Err(ApiError::conflict(
            "password_changed",
            "Your password was changed by another request at the same time.",
        )
        .hint("Sign in with the password that was set last."));
    }
    sqlx::query("delete from password_resets where user_id = $1")
        .bind(person.user_id)
        .execute(&mut *tx)
        .await?;
    let ended = sessions::end_others(&mut tx, person).await?;
    audit::record_everywhere(&mut tx, person.user_id, "member.password_changed").await?;
    tx.commit().await?;
    Ok(Json(
        json!({"object": "person", "id": person.user_id, "sessions_revoked": ended}),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReplaceRecoveryCodes {
    password: String,
    code: String,
}

async fn replace_recovery_codes(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
    Body(input): Body<ReplaceRecoveryCodes>,
) -> Result<Json<Value>> {
    let person = person(&principal)?;
    check_length("password", &input.password, 0..=256)?;
    check_length("code", &input.code, 1..=128)?;
    password::check(&app, person.user_id, &input.password).await?;
    let (mut tx, codes) = mfa::replace_recovery_codes(&app, person.user_id, &input.code).await?;
    audit::record_everywhere(&mut tx, person.user_id, "member.recovery_codes_replaced").await?;
    tx.commit().await?;
    Ok(Json(
        json!({"object": "recovery_codes", "recovery_codes": codes}),
    ))
}
