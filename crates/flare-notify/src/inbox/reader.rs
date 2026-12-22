use super::token::Identity;
use crate::audience;
use axum::{
    extract::FromRequestParts,
    http::{Method, StatusCode, header, request::Parts},
};
use chrono::Utc;
use flare_core::{ApiError, App, Result, Tenant, crypto::sha256_hex, db::Tx};
use uuid::Uuid;

const PER_SECOND: u32 = 10;
const BURST: u32 = 60;
pub const STREAM: &str = "/inbox/stream";

pub struct Reader {
    pub tenant: Tenant,
    pub id: String,
    pub identity: Identity,
}

impl Reader {
    pub async fn exists(&self, tx: &mut Tx) -> sqlx::Result<bool> {
        let found = audience::find(tx, &self.id).await?;
        Ok(found.is_some_and(|subscriber| self.identity.belongs_to(subscriber.id)))
    }
}

fn unauthorized() -> ApiError {
    ApiError::new(
        StatusCode::UNAUTHORIZED,
        "invalid_inbox_token",
        "The inbox token is missing, wrong or expired.",
    )
    .hint("Get a new one on your server with `GET /v1/subscribers/{id}/inbox-token`, and send it as `Authorization: Bearer TOKEN`.")
}

fn given(parts: &Parts) -> Option<String> {
    let header = parts
        .headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split_once(' '))
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"))
        .map(|(_, token)| token.trim().to_owned());
    header.or_else(|| {
        let query = parts.uri.query().filter(|_| parts.uri.path() == STREAM)?;
        url::form_urlencoded::parse(query.as_bytes())
            .find(|(name, _)| name == "token")
            .map(|(_, token)| token.into_owned())
    })
}

fn bucket(tenant: Tenant, id: &str) -> Uuid {
    let digest = sha256_hex(format!("inbox/{}/{id}", tenant.environment_id));
    Uuid::parse_str(&digest[..32]).unwrap_or(tenant.environment_id)
}

impl FromRequestParts<App> for Reader {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, app: &App) -> Result<Self> {
        let identity = given(parts)
            .and_then(|token| Identity::read(&token, &app.config.jwt_secret, Utc::now()))
            .ok_or_else(unauthorized)?;
        if identity.is_read_only() && parts.method != Method::GET {
            return Err(ApiError::forbidden(
                "restricted_inbox_token",
                "This inbox token can only read.",
            )
            .hint("It was made by someone who can only view this workspace. Make one with an API key or as a developer."));
        }
        let tenant = identity.tenant();
        let id = identity.subscriber_id().to_owned();
        let decision = app.limiter.take(bucket(tenant, &id), PER_SECOND, BURST);
        if !decision.allowed {
            return Err(ApiError::too_many(
                "rate_limit_exceeded",
                "Too many inbox requests for this subscriber.",
                1,
            ));
        }
        let reader = Self {
            tenant,
            id,
            identity,
        };
        let mut tx = app.tenant(tenant).await?;
        if !reader.exists(&mut tx).await? {
            return Err(unauthorized());
        }
        Ok(reader)
    }
}
