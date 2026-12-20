use axum::http::StatusCode;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Result,
    crypto::{hmac_matches, hmac_sha256},
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

const SCOPE: &[u8] = b"flare-sending-link-v1.";
const MAX_TOKEN: usize = 512;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Target {
    Attachment { email: Uuid, index: usize },
    Share { email: Uuid },
}

#[derive(Debug, Deserialize, Serialize)]
struct Link {
    #[serde(flatten)]
    target: Target,
    exp: i64,
}

pub fn sign(app: &App, target: Target, expires_at: DateTime<Utc>) -> Result<String> {
    let link = Link {
        target,
        exp: expires_at.timestamp(),
    };
    let body = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&link)?);
    let signature = hmac_sha256(
        app.config.jwt_secret.as_bytes(),
        &[SCOPE, body.as_bytes()],
    );
    Ok(format!("{body}.{}", URL_SAFE_NO_PAD.encode(signature)))
}

pub fn open(app: &App, token: &str, now: DateTime<Utc>) -> Result<Target> {
    read(app, token)
        .filter(|link| link.exp >= now.timestamp())
        .map(|link| link.target)
        .ok_or_else(|| {
            ApiError::new(
                StatusCode::NOT_FOUND,
                "not_found",
                "This link is invalid or has expired.",
            )
            .hint("Request the email or attachment again to get a new link.")
        })
}

fn read(app: &App, token: &str) -> Option<Link> {
    if token.len() > MAX_TOKEN {
        return None;
    }
    let (body, signature) = token.split_once('.')?;
    let signature = URL_SAFE_NO_PAD.decode(signature).ok()?;
    if !hmac_matches(
        app.config.jwt_secret.as_bytes(),
        &[SCOPE, body.as_bytes()],
        &signature,
    ) {
        return None;
    }
    serde_json::from_slice(&URL_SAFE_NO_PAD.decode(body).ok()?).ok()
}

pub fn url(app: &App, path: &str) -> String {
    format!("{}{path}", app.config.public_api_url.trim_end_matches('/'))
}
