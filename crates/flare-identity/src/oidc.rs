mod provider;

use crate::{
    input::{TOKEN, bad, given, length, unauthorized},
    invites::new_token,
    limits::Caller,
    mfa,
    one_time::{self, Purpose},
    sessions::{self, Issued},
};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use flare_core::{
    ApiError, App, Result,
    crypto::sha256_hex,
    v1::{Body, Params},
};
use provider::{Provider, SignIn};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use uuid::Uuid;

const COOKIE: &str = "flare_oidc_state";
const PATH: &str = "/v1/auth/oidc";
const STATE_SECONDS: i64 = 600;
const EXCHANGE_SECONDS: i64 = 60;

pub fn router() -> Router<App> {
    Router::new()
        .route(PATH, get(start))
        .route("/v1/auth/oidc/callback", get(callback))
        .route("/v1/auth/exchange", post(exchange))
}

#[derive(Deserialize, Serialize)]
struct Pending {
    nonce: String,
    verifier: String,
}

fn scope(state: &str) -> String {
    format!("oidc:{state}")
}

fn redirect_uri(app: &App) -> String {
    format!("{}{PATH}/callback", app.config.public_api_url)
}

fn redirect(location: &str, cookie: &str) -> Response {
    (
        StatusCode::FOUND,
        [(header::LOCATION, location), (header::SET_COOKIE, cookie)],
    )
        .into_response()
}

async fn start(State(app): State<App>) -> Result<Response> {
    let provider = Provider::discover(&app).await?;
    let state = new_token();
    let pending = Pending {
        nonce: new_token(),
        verifier: new_token(),
    };
    let hash = sha256_hex(&state);
    let payload = app
        .cipher
        .encrypt(&serde_json::to_string(&pending)?, &scope(&hash))?;
    one_time::claim(&app.db, Purpose::OidcState, &hash, &payload, STATE_SECONDS).await?;
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(&pending.verifier));
    let url = provider.authorization_url(&redirect_uri(&app), &state, &pending.nonce, &challenge);
    let secure = match app.config.public_api_url.starts_with("https:") {
        true => "; Secure",
        false => "",
    };
    let cookie = format!(
        "{COOKIE}={state}; Max-Age={STATE_SECONDS}; Path={PATH}; HttpOnly{secure}; SameSite=Lax"
    );
    Ok(redirect(url.as_str(), &cookie))
}

#[derive(Deserialize)]
struct Callback {
    state: Option<String>,
    code: Option<String>,
    iss: Option<String>,
}

fn state_cookie(headers: &HeaderMap) -> Option<&str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .find_map(|part| part.trim().strip_prefix(COOKIE)?.strip_prefix('='))
}

async fn callback(
    State(app): State<App>,
    headers: HeaderMap,
    Params(query): Params<Callback>,
) -> Result<Response> {
    let state = query
        .state
        .ok_or_else(|| bad("The `state` parameter is missing."))?;
    let same = |cookie: &str| bool::from(cookie.as_bytes().ct_eq(state.as_bytes()));
    if !state_cookie(&headers).is_some_and(same) {
        return Err(unauthorized(
            "invalid_oidc_state",
            "Invalid OIDC browser state",
        ));
    }
    let hash = sha256_hex(&state);
    let payload = one_time::spend(&app.db, Purpose::OidcState, &hash)
        .await?
        .ok_or_else(|| unauthorized("invalid_oidc_state", "OIDC state expired"))?;
    let pending: Pending = serde_json::from_str(&app.cipher.decrypt(&payload, &scope(&hash))?)?;
    let provider = Provider::discover(&app).await?;
    let person = provider
        .redeem(&SignIn {
            code: query.code.as_deref(),
            issuer: query.iss.as_deref(),
            redirect_uri: &redirect_uri(&app),
            verifier: &pending.verifier,
            nonce: &pending.nonce,
        })
        .await
        .map_err(|error| {
            tracing::warn!(%error, "single sign-on was refused");
            unauthorized(
                "invalid_oidc_response",
                "Invalid OIDC authorization response",
            )
        })?;
    let email = person
        .email
        .filter(|_| person.email_verified)
        .ok_or_else(|| unauthorized("unverified_email", "OIDC must return a verified email"))?;
    let user_id = linked_user(&app, &person.issuer, &person.subject, &email).await?;
    let code = new_token();
    one_time::claim(
        &app.db,
        Purpose::OidcExchange,
        &sha256_hex(&code),
        &user_id.to_string(),
        EXCHANGE_SECONDS,
    )
    .await?;
    let location = format!("{}/login?code={code}", app.config.web_origin);
    let cookie = format!("{COOKIE}=; Path={PATH}; Expires=Thu, 01 Jan 1970 00:00:00 GMT");
    Ok(redirect(&location, &cookie))
}

async fn linked_user(app: &App, issuer: &str, subject: &str, email: &str) -> Result<Uuid> {
    let known: Option<Uuid> = sqlx::query_scalar(
        "select user_id from oidc_identities where issuer = $1 and subject = $2",
    )
    .bind(issuer)
    .bind(subject)
    .fetch_optional(&app.db)
    .await?;
    if let Some(user_id) = known {
        return Ok(user_id);
    }
    sqlx::query_scalar(
        "insert into oidc_identities(issuer, subject, user_id)
         select $1, $2, id from users where email = $3
         on conflict (issuer, subject) do update set issuer = excluded.issuer returning user_id",
    )
    .bind(issuer)
    .bind(subject)
    .bind(email.to_lowercase())
    .fetch_optional(&app.db)
    .await?
    .ok_or_else(|| {
        ApiError::forbidden(
            "invitation_required",
            "Accept an organization invitation before using SSO",
        )
    })
}

#[derive(Deserialize)]
struct Exchange {
    code: String,
    #[serde(default, deserialize_with = "given")]
    mfa_code: Option<String>,
}

async fn exchange(
    State(app): State<App>,
    caller: Caller,
    Body(input): Body<Exchange>,
) -> Result<(StatusCode, Json<Issued>)> {
    length("code", &input.code, TOKEN)?;
    let mfa_code = input.mfa_code.unwrap_or_default();
    length("mfa_code", &mfa_code, 0..=128)?;
    let used = || {
        unauthorized(
            "invalid_exchange_code",
            "Exchange code expired or already used",
        )
    };
    let hash = sha256_hex(&input.code);
    let user_id: Uuid = one_time::peek(&app.db, Purpose::OidcExchange, &hash)
        .await?
        .and_then(|user| user.parse().ok())
        .ok_or_else(used)?;
    let mut tx = mfa::proven(&app, user_id, &mfa_code).await?;
    one_time::spend(&mut *tx, Purpose::OidcExchange, &hash)
        .await?
        .ok_or_else(used)?;
    let issued = sessions::issue(&mut tx, &app, user_id, &caller).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(issued)))
}
