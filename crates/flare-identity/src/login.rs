use crate::{
    audit,
    input::{PASSWORD, TOKEN, bad, email, given, length, unauthorized},
    limits::Caller,
    mfa, password,
    sessions::{self, Issued},
};
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{ApiError, App, Result, crypto::sha256_hex, v1::Body};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/auth/config", get(config))
        .route("/v1/auth/login", post(login))
        .route("/v1/auth/accept-invite", post(accept_invite))
        .route("/v1/auth/invitation", post(invitation))
}

async fn config(State(app): State<App>) -> Json<Value> {
    let env = &app.config.env;
    let enabled = env.contains_key("OIDC_ISSUER") && env.contains_key("OIDC_CLIENT_ID");
    let url = enabled.then(|| format!("{}/v1/auth/oidc", app.config.public_api_url));
    Json(json!({"oidc_url": url}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Login {
    email: String,
    password: String,
    #[serde(default, deserialize_with = "given")]
    code: Option<String>,
}

fn invalid() -> ApiError {
    unauthorized("invalid_credentials", "Invalid credentials")
}

async fn login(
    State(app): State<App>,
    caller: Caller,
    Body(input): Body<Login>,
) -> Result<(StatusCode, Json<Issued>)> {
    let address = email(&input.email)?;
    length("password", &input.password, 0..=256)?;
    let code = input.code.unwrap_or_default();
    length("code", &code, 0..=128)?;
    let user: Option<(Uuid, Option<String>)> =
        sqlx::query_as("select id, password_hash from users where email = $1")
            .bind(address)
            .fetch_optional(&app.db)
            .await?;
    let stored = user.as_ref().and_then(|(_, stored)| stored.as_deref());
    let correct = password::verify(&input.password, stored).await?;
    let (Some((user_id, stored)), true) = (user, correct) else {
        return Err(invalid());
    };
    let mut tx = mfa::proven(&app, user_id, &code).await?;
    let current: Option<String> =
        sqlx::query_scalar("select password_hash from users where id = $1")
            .bind(user_id)
            .fetch_one(&mut *tx)
            .await?;
    if current != stored {
        return Err(invalid());
    }
    let issued = sessions::issue(&mut tx, &app, user_id, &caller).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(issued)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct InviteToken {
    token: String,
}

#[derive(Serialize, sqlx::FromRow)]
struct Invitation {
    organization: String,
    email: String,
    role: String,
    expires_at: DateTime<Utc>,
    has_account: bool,
}

async fn invitation(
    State(app): State<App>,
    Body(input): Body<InviteToken>,
) -> Result<Json<Invitation>> {
    length("token", &input.token, TOKEN)?;
    let invitation = sqlx::query_as(
        "select o.name as organization, i.email, i.role, i.expires_at,
            exists(select 1 from users u where u.email = i.email) as has_account
         from invites i join organizations o on o.id = i.org_id
         where i.token_hash = $1 and i.expires_at > now() and i.accepted_at is null",
    )
    .bind(sha256_hex(&input.token))
    .fetch_optional(&app.db)
    .await?
    .ok_or_else(|| ApiError::not_found("Invitation"))?;
    Ok(Json(invitation))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AcceptInvite {
    token: String,
    name: String,
    password: String,
}

async fn accept_invite(
    State(app): State<App>,
    caller: Caller,
    Body(input): Body<AcceptInvite>,
) -> Result<(StatusCode, Json<Issued>)> {
    length("token", &input.token, TOKEN)?;
    length("name", &input.name, 1..=120)?;
    length("password", &input.password, PASSWORD)?;
    let password = password::hash(&input.password).await?;
    let mut tx = app.db.begin().await?;
    let invite: Option<(Uuid, Uuid, String, String)> = sqlx::query_as(
        "select id, org_id, email, role from invites
         where token_hash = $1 and expires_at > now() and accepted_at is null for update",
    )
    .bind(sha256_hex(&input.token))
    .fetch_optional(&mut *tx)
    .await?;
    let (invite, org_id, address, role) =
        invite.ok_or_else(|| bad("Invalid or expired invitation"))?;
    let user_id: Option<Uuid> = sqlx::query_scalar(
        "insert into users(email, name, password_hash) values ($1, $2, $3)
         on conflict (email) do nothing returning id",
    )
    .bind(address)
    .bind(&input.name)
    .bind(password)
    .fetch_optional(&mut *tx)
    .await?;
    let user_id = user_id.ok_or_else(|| {
        bad("Existing users must accept this invitation from their authenticated session")
    })?;
    sqlx::query("insert into memberships(org_id, user_id, role) values ($1, $2, $3)")
        .bind(org_id)
        .bind(user_id)
        .bind(role)
        .execute(&mut *tx)
        .await?;
    sqlx::query("update invites set accepted_at = now() where id = $1")
        .bind(invite)
        .execute(&mut *tx)
        .await?;
    audit::joined(&mut tx, org_id, user_id).await?;
    let issued = sessions::issue(&mut tx, &app, user_id, &caller).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(issued)))
}
