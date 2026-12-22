use crate::{
    account_email::{self, AccountEmail},
    audit,
    input::{PASSWORD, TOKEN, bad, email, length},
    invites::new_token,
    limits, password,
};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::post,
};
use flare_core::{App, Result, crypto::sha256_hex, v1::Body};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

const RATE: f64 = 1.0 / 600.0;
const BURST: i32 = 3;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/auth/password-reset", post(request))
        .route("/v1/auth/password-reset/confirm", post(confirm))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    email: String,
}

async fn request(
    State(app): State<App>,
    Body(input): Body<Request>,
) -> Result<(StatusCode, HeaderMap, Json<Value>)> {
    let address = email(&input.email)?;
    let key = format!("password-reset:{}", sha256_hex(&address));
    let mut headers = HeaderMap::new();
    limits::take(&app, &key, RATE, BURST)
        .await?
        .enforce()?
        .write(&mut headers);
    tokio::spawn(async move {
        if let Err(error) = send_link(&app, &address).await {
            tracing::error!(%error, "password reset request failed");
        }
    });
    Ok((
        StatusCode::ACCEPTED,
        headers,
        Json(json!({"success": true})),
    ))
}

pub async fn send_link(app: &App, address: &str) -> Result<()> {
    let token = new_token();
    let mut tx = app.db.begin().await?;
    let user: Option<Uuid> = sqlx::query_scalar("select id from users where email = $1 for update")
        .bind(address)
        .fetch_optional(&mut *tx)
        .await?;
    let Some(user) = user else {
        return Ok(());
    };
    sqlx::query("delete from password_resets where user_id = $1")
        .bind(user)
        .execute(&mut *tx)
        .await?;
    let id: Uuid = sqlx::query_scalar(
        "insert into password_resets(user_id, token_hash, expires_at)
         values ($1, $2, now() + interval '1 hour') returning id",
    )
    .bind(user)
    .bind(sha256_hex(&token))
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    let link = format!("{}/reset?token={token}", app.config.web_origin);
    let lines = [
        "Someone asked to reset the password of your Flare account.",
        "",
        "Open this link to choose a new password:",
        &link,
        "",
        "The link works once and stops working after one hour.",
        "If you did not ask for this, you can ignore this email. Your password stays the same.",
    ];
    let email = AccountEmail {
        id,
        to: address,
        subject: "Reset your Flare password".into(),
        lines: &lines,
    };
    if !account_email::send(app, &email).await {
        tracing::error!(reset_id = %id, "password reset email was not sent");
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Confirm {
    token: String,
    password: String,
}

async fn confirm(
    State(app): State<App>,
    Body(input): Body<Confirm>,
) -> Result<(StatusCode, Json<Value>)> {
    length("token", &input.token, TOKEN)?;
    length("password", &input.password, PASSWORD)?;
    let token = sha256_hex(&input.token);
    let password = password::hash(&input.password).await?;
    let mut tx = app.db.begin().await?;
    let user: Option<Uuid> = sqlx::query_scalar(
        "select id from users
         where id = (select user_id from password_resets where token_hash = $1) for update",
    )
    .bind(&token)
    .fetch_optional(&mut *tx)
    .await?;
    let reset: Option<Uuid> = sqlx::query_scalar(
        "select id from password_resets
         where token_hash = $1 and used_at is null and expires_at > now() for update",
    )
    .bind(&token)
    .fetch_optional(&mut *tx)
    .await?;
    let (Some(user), Some(reset)) = (user, reset) else {
        return Err(bad("This reset link is invalid or has expired")
            .hint("Ask for a new link on the sign-in page."));
    };
    sqlx::query("update users set password_hash = $2 where id = $1")
        .bind(user)
        .bind(password)
        .execute(&mut *tx)
        .await?;
    sqlx::query("update password_resets set used_at = now() where id = $1")
        .bind(reset)
        .execute(&mut *tx)
        .await?;
    sqlx::query("update sessions set revoked_at = now() where user_id = $1 and revoked_at is null")
        .bind(user)
        .execute(&mut *tx)
        .await?;
    audit::record_everywhere(&mut tx, user, "member.password_reset").await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({"success": true}))))
}
