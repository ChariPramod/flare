use crate::{
    input::{bad, length, person, unauthorized},
    limits::Proof,
    password, sessions, totp,
};
use axum::{Extension, Json, Router, extract::State, http::StatusCode, routing::post};
use chrono::Utc;
use flare_core::{
    ApiError, App, Principal, Result,
    crypto::{random_bytes, sha256_hex},
    db::Tx,
    v1::Body,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::types::Json as Stored;
use subtle::ConstantTimeEq;
use url::form_urlencoded;
use uuid::Uuid;

const RECOVERY_CODES: usize = 10;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/auth/mfa/setup", post(setup))
        .route("/v1/auth/mfa/enable", post(enable))
        .route("/v1/auth/mfa/disable", post(disable))
}

fn scope(user_id: Uuid) -> String {
    format!("mfa:{user_id}")
}

pub async fn proven(app: &App, user_id: Uuid, given: &str) -> Result<Tx> {
    let enrolled: bool = sqlx::query_scalar(
        "select exists(select 1 from users where id = $1 and mfa_secret is not null)",
    )
    .bind(user_id)
    .fetch_one(&app.db)
    .await?;
    if enrolled && !given.is_empty() {
        Proof::SecondFactor.attempt(app, user_id).await?;
    }
    let mut tx = app.db.begin().await?;
    prove(&mut tx, app, user_id, given).await?;
    Proof::SecondFactor.accept(&mut *tx, user_id).await?;
    Ok(tx)
}

async fn prove(tx: &mut Tx, app: &App, user_id: Uuid, given: &str) -> Result<()> {
    let (secret, last, mut recovery): (Option<String>, i64, Stored<Vec<String>>) = sqlx::query_as(
        "select mfa_secret, mfa_last_counter, recovery_hashes from users where id = $1 for update",
    )
    .bind(user_id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| unauthorized("invalid_credentials", "Invalid credentials"))?;
    let Some(secret) = secret else {
        return Ok(());
    };
    let secret = app.cipher.decrypt(&secret, &scope(user_id))?;
    if let Some(counter) = totp::accepted(&secret, given, last, Utc::now().timestamp())? {
        sqlx::query("update users set mfa_last_counter = $2 where id = $1")
            .bind(user_id)
            .bind(counter)
            .execute(&mut **tx)
            .await?;
        return Ok(());
    }
    let hash = sha256_hex(given);
    let known = recovery.len();
    recovery.retain(|stored| !bool::from(stored.as_bytes().ct_eq(hash.as_bytes())));
    if recovery.len() == known {
        return Err(
            unauthorized("mfa_required", "A valid MFA or recovery code is required")
                .hint("Send the 6 digits of your authenticator app, or an unused recovery code."),
        );
    }
    sqlx::query("update users set recovery_hashes = $2 where id = $1")
        .bind(user_id)
        .bind(recovery)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

fn new_recovery_codes() -> (Vec<String>, Stored<Vec<String>>) {
    let codes: Vec<String> = (0..RECOVERY_CODES)
        .map(|_| hex::encode(random_bytes::<12>()))
        .collect();
    let hashes = codes.iter().map(sha256_hex).collect();
    (codes, Stored(hashes))
}

pub async fn replace_recovery_codes(
    app: &App,
    user_id: Uuid,
    given: &str,
) -> Result<(Tx, Vec<String>)> {
    let mut tx = proven(app, user_id, given).await?;
    let (codes, hashes) = new_recovery_codes();
    let replaced = sqlx::query(
        "update users set recovery_hashes = $2 where id = $1 and mfa_secret is not null",
    )
    .bind(user_id)
    .bind(hashes)
    .execute(&mut *tx)
    .await?;
    if replaced.rows_affected() == 0 {
        return Err(ApiError::conflict(
            "mfa_not_enabled",
            "Two-factor sign-in is not on for your account.",
        )
        .hint("Turn it on in your account settings. You get recovery codes then."));
    }
    Ok((tx, codes))
}

async fn forget_staff_proof(tx: &mut Tx, user_id: Uuid) -> sqlx::Result<()> {
    sqlx::query("update sessions set operator_mfa_at = null where user_id = $1")
        .bind(user_id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

#[derive(Deserialize)]
struct Setup {
    password: String,
}

async fn setup(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
    Body(input): Body<Setup>,
) -> Result<(StatusCode, Json<Value>)> {
    let user_id = person(&principal)?.user_id;
    length("password", &input.password, 0..=256)?;
    let email = password::check(&app, user_id, &input.password).await?.email;
    let secret = totp::new_secret();
    let sealed = app.cipher.encrypt(&secret, &scope(user_id))?;
    let mut tx = app.db.begin().await?;
    let started =
        sqlx::query("update users set mfa_pending = $2 where id = $1 and mfa_secret is null")
            .bind(user_id)
            .bind(sealed)
            .execute(&mut *tx)
            .await?;
    if started.rows_affected() == 0 {
        return Err(bad("MFA is already enabled"));
    }
    forget_staff_proof(&mut tx, user_id).await?;
    tx.commit().await?;
    let account: String = form_urlencoded::byte_serialize(email.as_bytes()).collect();
    let uri = format!(
        "otpauth://totp/Flare:{account}?secret={secret}&issuer=Flare&algorithm=SHA1&digits=6&period=30"
    );
    Ok((
        StatusCode::CREATED,
        Json(json!({"secret": secret, "uri": uri})),
    ))
}

#[derive(Deserialize)]
struct Enable {
    code: String,
}

async fn enable(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
    Body(input): Body<Enable>,
) -> Result<(StatusCode, Json<Value>)> {
    let person = person(&principal)?;
    let mut tx = app.db.begin().await?;
    let pending: Option<String> = sqlx::query_scalar(
        "select mfa_pending from users where id = $1 and mfa_secret is null for update",
    )
    .bind(person.user_id)
    .fetch_optional(&mut *tx)
    .await?
    .flatten();
    let pending = pending.ok_or_else(|| bad("Start MFA setup first"))?;
    let secret = app.cipher.decrypt(&pending, &scope(person.user_id))?;
    let counter = totp::accepted(&secret, &input.code, -1, Utc::now().timestamp())?
        .ok_or_else(|| bad("Invalid MFA code"))?;
    let (codes, hashes) = new_recovery_codes();
    sqlx::query(
        "update users set mfa_secret = mfa_pending, mfa_pending = null, mfa_last_counter = $2,
            recovery_hashes = $3 where id = $1",
    )
    .bind(person.user_id)
    .bind(counter)
    .bind(hashes)
    .execute(&mut *tx)
    .await?;
    sessions::end_others(&mut tx, person).await?;
    forget_staff_proof(&mut tx, person.user_id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({"recovery_codes": codes}))))
}

#[derive(Deserialize)]
struct Disable {
    password: String,
    code: String,
}

async fn disable(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
    Body(input): Body<Disable>,
) -> Result<(StatusCode, Json<Value>)> {
    let user_id = person(&principal)?.user_id;
    length("password", &input.password, 0..=256)?;
    password::check(&app, user_id, &input.password).await?;
    let mut tx = proven(&app, user_id, &input.code).await?;
    sqlx::query(
        "update users set mfa_secret = null, mfa_pending = null, recovery_hashes = '[]',
            mfa_last_counter = -1 where id = $1",
    )
    .bind(user_id)
    .execute(&mut *tx)
    .await?;
    forget_staff_proof(&mut tx, user_id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({"success": true}))))
}
