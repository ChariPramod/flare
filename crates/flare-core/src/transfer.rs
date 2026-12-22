use crate::{
    app::App,
    auth::{Principal, SessionIdentity, Tenant, live_session},
    config::Config,
    crypto::sha256_hex,
    error::{ApiError, Result},
};
use anyhow::Context;
use axum::{
    body::{Body, Bytes, to_bytes},
    extract::Request,
    http::{HeaderMap, HeaderName, Method, StatusCode, header, uri::PathAndQuery},
};
use chrono::{DateTime, SecondsFormat, Utc};
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize, de::Error};
use url::{Host, Url};
use uuid::Uuid;

pub const PREFIX: &str = "fbt_";
const ISSUER: &str = "flare";
const AUDIENCE: &str = "flare-browser-transfer";
const TOKEN_TYPE: &str = "flare-browser-transfer+jwt";
const MAX_TOKEN: usize = 8192;
const MAX_LIFETIME: i64 = 300;
const IDEMPOTENCY_KEY: HeaderName = HeaderName::from_static("idempotency-key");
const UNREPEATABLE: &[&str] = &[
    "authorization",
    "origin",
    "content-type",
    "content-length",
    "transfer-encoding",
    "content-encoding",
    "idempotency-key",
    "x-org-id",
    "x-environment-id",
];

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(tag = "operation", deny_unknown_fields)]
pub enum Input {
    #[serde(rename = "email.send")]
    EmailSend {
        body_sha256: String,
        body_bytes: u64,
        idempotency_key: String,
    },
    #[serde(rename = "email.detail")]
    EmailDetail {
        #[serde(deserialize_with = "dashed")]
        message_id: Uuid,
    },
    #[serde(rename = "email.source")]
    EmailSource {
        #[serde(deserialize_with = "dashed")]
        message_id: Uuid,
    },
    #[serde(rename = "inbound.body")]
    InboundBody {
        #[serde(deserialize_with = "dashed")]
        message_id: Uuid,
    },
    #[serde(rename = "inbound.raw")]
    InboundRaw {
        #[serde(deserialize_with = "dashed")]
        message_id: Uuid,
    },
    #[serde(rename = "inbound.attachment")]
    InboundAttachment {
        #[serde(deserialize_with = "dashed")]
        message_id: Uuid,
        #[serde(deserialize_with = "dashed")]
        attachment_id: Uuid,
    },
}

fn dashed<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Uuid, D::Error> {
    let value = String::deserialize(deserializer)?;
    parse_dashed(&value).ok_or_else(|| D::Error::custom("must be a UUID"))
}

fn parse_dashed(value: &str) -> Option<Uuid> {
    value.parse().ok().filter(|_| value.len() == 36)
}

impl Input {
    fn operation(&self) -> &'static str {
        match self {
            Self::EmailSend { .. } => "email.send",
            Self::EmailDetail { .. } => "email.detail",
            Self::EmailSource { .. } => "email.source",
            Self::InboundBody { .. } => "inbound.body",
            Self::InboundRaw { .. } => "inbound.raw",
            Self::InboundAttachment { .. } => "inbound.attachment",
        }
    }

    pub fn target(&self) -> (Method, String) {
        match self {
            Self::EmailSend { .. } => (Method::POST, "/v1/emails".into()),
            Self::EmailDetail { message_id } => (Method::GET, format!("/v1/emails/{message_id}")),
            Self::EmailSource { message_id } => {
                (Method::GET, format!("/v1/emails/{message_id}/source"))
            }
            Self::InboundBody { message_id } => {
                (Method::GET, format!("/v1/inbound/{message_id}/body"))
            }
            Self::InboundRaw { message_id } => (
                Method::GET,
                format!("/v1/inbound/{message_id}/raw?format=binary"),
            ),
            Self::InboundAttachment {
                message_id,
                attachment_id,
            } => (
                Method::GET,
                format!("/v1/inbound/{message_id}/attachments/{attachment_id}?format=binary"),
            ),
        }
    }

    pub fn check(&self) -> Result<(), &'static str> {
        let Self::EmailSend {
            body_sha256,
            body_bytes,
            idempotency_key,
        } = self
        else {
            return Ok(());
        };
        let hex = |byte: u8| matches!(byte, b'0'..=b'9' | b'a'..=b'f');
        if body_sha256.len() != 64 || !body_sha256.bytes().all(hex) {
            return Err("The `body_sha256` must be 64 lowercase hexadecimal characters.");
        }
        if *body_bytes < 2 {
            return Err("The `body_bytes` must be 2 or more.");
        }
        if !(1..=256).contains(&idempotency_key.len())
            || !idempotency_key.bytes().all(|byte| byte.is_ascii_graphic())
        {
            return Err("The `idempotency_key` must be 1 to 256 printable characters.");
        }
        Ok(())
    }
}

pub fn operation(method: &Method, path: &str) -> Option<&'static str> {
    let parts: Vec<&str> = path.split('/').collect();
    let id = |value: &str| parse_dashed(value).is_some();
    match (method.as_str(), parts.as_slice()) {
        ("POST", ["", "v1", "emails"]) => Some("email.send"),
        ("GET", ["", "v1", "emails", email]) if id(email) => Some("email.detail"),
        ("GET", ["", "v1", "emails", email, "source"]) if id(email) => Some("email.source"),
        ("GET", ["", "v1", "inbound", message, "body"]) if id(message) => Some("inbound.body"),
        ("GET", ["", "v1", "inbound", message, "raw"]) if id(message) => Some("inbound.raw"),
        ("GET", ["", "v1", "inbound", message, "attachments", file]) if id(message) && id(file) => {
            Some("inbound.attachment")
        }
        _ => None,
    }
}

pub struct Origins {
    pub web: String,
    pub api: String,
}

pub fn origins(config: &Config) -> Result<Origins> {
    let unconfigured = |message| {
        ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "service_unavailable",
            message,
        )
    };
    let exact = |value: &str| {
        Url::parse(value)
            .ok()
            .filter(|url| url.origin().ascii_serialization() == value)
            .ok_or_else(|| unconfigured("Browser transfer origins are not configured"))
    };
    let (web, api) = (exact(&config.web_origin)?, exact(&config.public_api_url)?);
    let secure = web.scheme() == "https" && api.scheme() == "https";
    let local = |url: &Url| {
        url.scheme() == "http"
            && match url.host() {
                Some(Host::Domain(name)) => name == "localhost",
                Some(Host::Ipv4(ip)) => ip == std::net::Ipv4Addr::LOCALHOST,
                Some(Host::Ipv6(ip)) => ip == std::net::Ipv6Addr::LOCALHOST,
                None => false,
            }
    };
    if !secure && !(local(&web) && local(&api)) {
        return Err(unconfigured("Browser transfers require HTTPS origins"));
    }
    Ok(Origins {
        web: config.web_origin.clone(),
        api: config.public_api_url.clone(),
    })
}

pub fn invalid() -> ApiError {
    ApiError::new(
        StatusCode::UNAUTHORIZED,
        "browser_transfer_invalid",
        "Invalid or expired browser transfer",
    )
    .code("browser_transfer_invalid")
}

pub fn forbidden(message: &str) -> ApiError {
    ApiError::forbidden("browser_transfer_forbidden", message).code("browser_transfer_forbidden")
}

fn unavailable() -> ApiError {
    forbidden("Browser transfer access is no longer available")
}

pub fn unique_headers(headers: &HeaderMap) -> Result<()> {
    let repeated = |name: &&str| headers.get_all(*name).iter().nth(1).is_some();
    if UNREPEATABLE.iter().any(repeated) {
        return Err(forbidden("Duplicate browser transfer headers"));
    }
    Ok(())
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Claims {
    iss: String,
    aud: String,
    sub: Uuid,
    jti: Uuid,
    iat: i64,
    exp: i64,
    session_id: Uuid,
    org_id: Uuid,
    environment_id: Uuid,
    input: Input,
    origin: String,
    method: String,
    target: String,
}

#[derive(Debug, Serialize)]
pub struct Grant {
    pub url: String,
    pub method: String,
    pub token: String,
    pub expires_at: String,
}

pub struct LiveTransfer {
    pub principal: Principal,
    identity: SessionIdentity,
    expires_at: DateTime<Utc>,
}

pub async fn live(app: &App, identity: SessionIdentity, input: &Input) -> Result<LiveTransfer> {
    let session = live_session(app, identity).await?.ok_or_else(unavailable)?;
    if matches!(input, Input::EmailSend { .. }) && session.principal.require_sender().is_err() {
        return Err(unavailable());
    }
    Ok(LiveTransfer {
        principal: session.principal,
        identity,
        expires_at: session.expires_at,
    })
}

pub fn grant(app: &App, live: &LiveTransfer, input: Input, now: DateTime<Utc>) -> Result<Grant> {
    let origins = origins(&app.config)?;
    let iat = now.timestamp();
    let exp = (iat + MAX_LIFETIME).min(live.expires_at.timestamp());
    if exp <= iat {
        return Err(unavailable());
    }
    let (method, target) = input.target();
    let url = format!("{}{target}", origins.api);
    let claims = Claims {
        iss: ISSUER.into(),
        aud: AUDIENCE.into(),
        sub: live.identity.user_id,
        jti: Uuid::new_v4(),
        iat,
        exp,
        session_id: live.identity.session_id,
        org_id: live.identity.tenant.org_id,
        environment_id: live.identity.tenant.environment_id,
        input,
        origin: origins.web,
        method: method.to_string(),
        target,
    };
    let header = Header {
        typ: Some(TOKEN_TYPE.into()),
        ..Header::new(Algorithm::HS256)
    };
    let key = EncodingKey::from_secret(app.config.jwt_secret.as_bytes());
    let token = jsonwebtoken::encode(&header, &claims, &key.map_err(ApiError::internal)?)
        .map_err(ApiError::internal)?;
    let expires_at = DateTime::from_timestamp(exp, 0).context("the expiry is out of range")?;
    Ok(Grant {
        url,
        method: claims.method,
        token: format!("{PREFIX}{token}"),
        expires_at: expires_at.to_rfc3339_opts(SecondsFormat::Millis, true),
    })
}

fn verified(secret: &str, token: &str, now: i64) -> Option<Claims> {
    let token = token
        .strip_prefix(PREFIX)
        .filter(|_| token.len() <= MAX_TOKEN)?;
    let mut validation = Validation::new(Algorithm::HS256);
    validation.set_issuer(&[ISSUER]);
    validation.set_audience(&[AUDIENCE]);
    validation.set_required_spec_claims(&["exp", "iss", "aud", "sub"]);
    validation.validate_exp = false;
    let key = DecodingKey::from_secret(secret.as_bytes()).ok()?;
    let decoded = jsonwebtoken::decode::<Claims>(token, &key, &validation).ok()?;
    let claims = decoded.claims;
    let usable = decoded.header.typ.as_deref() == Some(TOKEN_TYPE)
        && (0..=now).contains(&claims.iat)
        && claims.exp > now
        && (1..=MAX_LIFETIME).contains(&(claims.exp - claims.iat))
        && claims.input.check().is_ok();
    usable.then_some(claims)
}

fn header_text<'a>(headers: &'a HeaderMap, name: &HeaderName) -> Option<&'a [u8]> {
    headers.get(name).map(|value| value.as_bytes())
}

fn body_matches(input: &Input, headers: &HeaderMap, body: &Bytes) -> bool {
    let length = header_text(headers, &header::CONTENT_LENGTH);
    let framing = header_text(headers, &header::TRANSFER_ENCODING);
    let Input::EmailSend {
        body_sha256,
        body_bytes,
        idempotency_key,
    } = input
    else {
        return body.is_empty() && matches!(length, None | Some(b"0")) && framing.is_none();
    };
    let encoding = header_text(headers, &header::CONTENT_ENCODING);
    let actual = body.len().to_string();
    body.len() as u64 == *body_bytes
        && header_text(headers, &header::CONTENT_TYPE) == Some(b"application/json")
        && matches!(encoding, None | Some(b"identity"))
        && length.is_none_or(|length| length == actual.as_bytes())
        && framing.is_none_or(|framing| framing == b"chunked" && length.is_none())
        && header_text(headers, &IDEMPOTENCY_KEY) == Some(idempotency_key.as_bytes())
        && sha256_hex(body) == *body_sha256
}

pub async fn redeem(app: &App, token: &str, request: Request) -> Result<(Principal, Request)> {
    let requested = operation(request.method(), request.uri().path()).ok_or_else(invalid)?;
    let now = Utc::now().timestamp();
    let claims = verified(&app.config.jwt_secret, token, now).ok_or_else(invalid)?;
    unique_headers(request.headers())?;
    let web = origins(&app.config)?.web;
    let (method, target) = claims.input.target();
    let given = request
        .uri()
        .path_and_query()
        .map_or("", PathAndQuery::as_str);
    let origin = header_text(request.headers(), &header::ORIGIN);
    if claims.input.operation() != requested
        || claims.target != target
        || claims.method != method.as_str()
        || given != target
        || request.method() != method
        || claims.origin != web
        || origin != Some(web.as_bytes())
    {
        return Err(forbidden("Browser transfer does not match this request"));
    }
    let (parts, body) = request.into_parts();
    let mismatch = || forbidden("Browser transfer body or idempotency key does not match");
    let body = to_bytes(body, app.config.body_limit_bytes)
        .await
        .map_err(|_| mismatch())?;
    if !body_matches(&claims.input, &parts.headers, &body) {
        return Err(mismatch());
    }
    let identity = SessionIdentity {
        user_id: claims.sub,
        session_id: claims.session_id,
        tenant: Tenant {
            org_id: claims.org_id,
            environment_id: claims.environment_id,
        },
    };
    let live = live(app, identity, &claims.input).await?;
    Ok((live.principal, Request::from_parts(parts, Body::from(body))))
}
