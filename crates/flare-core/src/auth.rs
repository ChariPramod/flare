use crate::{
    app::App,
    cause, client,
    crypto::sha256_hex,
    error::{ApiError, Result},
    limiter::Decision,
    transfer,
};
use axum::{
    extract::{FromRequestParts, Request, State},
    http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header, request::Parts},
    middleware::Next,
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Utc};
use ipnet::IpNet;
use jsonwebtoken::{Algorithm, DecodingKey, Validation};
use serde::{Deserialize, Serialize};
use std::net::IpAddr;
use uuid::Uuid;

const ENDED: &str = "session_ended";
const RESTRICTED_HASH: &str = "restricted:";

pub fn stored_key_hash(hash: &str, restricted: bool) -> String {
    let plain = hash.strip_prefix(RESTRICTED_HASH).unwrap_or(hash);
    match restricted {
        true => format!("{RESTRICTED_HASH}{plain}"),
        false => plain.to_owned(),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize)]
pub struct Tenant {
    pub org_id: Uuid,
    pub environment_id: Uuid,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Owner,
    Admin,
    Developer,
    Viewer,
}

impl Role {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Owner => "owner",
            Self::Admin => "admin",
            Self::Developer => "developer",
            Self::Viewer => "viewer",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "owner" => Some(Self::Owner),
            "admin" => Some(Self::Admin),
            "developer" => Some(Self::Developer),
            "viewer" => Some(Self::Viewer),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Actor {
    Session { user_id: Uuid, session_id: Uuid },
    ApiKey { key_id: Uuid },
}

#[derive(Clone, Debug)]
pub struct Principal {
    pub tenant: Tenant,
    pub actor: Actor,
    pub role: Role,
    pub sending_only: bool,
    pub domain_id: Option<Uuid>,
    pub can_manage_keys: bool,
    pub allow_publish: bool,
    pub production: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    Read,
    Write,
    ManageKeys,
    ManageTeam,
    ManageIntegrations,
    Publish,
}

impl Principal {
    pub fn can(&self, action: Action) -> bool {
        if self.sending_only {
            return false;
        }
        if matches!(self.actor, Actor::ApiKey { .. }) {
            match action {
                Action::Publish => return self.allow_publish && self.domain_id.is_none(),
                Action::ManageKeys | Action::ManageTeam => return false,
                Action::Read | Action::Write | Action::ManageIntegrations => {}
            }
        }
        match self.role {
            Role::Owner | Role::Admin => true,
            Role::Developer => !matches!(action, Action::ManageTeam | Action::Publish),
            Role::Viewer => action == Action::Read,
        }
    }

    pub fn require(&self, action: Action) -> Result<()> {
        if self.can(action) {
            return Ok(());
        }
        Err(self.refusal(action))
    }

    pub fn permission(&self) -> Option<&'static str> {
        match self.actor {
            Actor::Session { .. } => None,
            Actor::ApiKey { .. } if self.sending_only => Some("sending_access"),
            Actor::ApiKey { .. } if self.role == Role::Viewer => Some("read_only"),
            Actor::ApiKey { .. } => Some("full_access"),
        }
    }

    fn refusal(&self, action: Action) -> ApiError {
        let message = match (self.permission(), action) {
            (None, Action::Write) => "Viewers have read-only access.".to_owned(),
            (None, _) => format!(
                "Your role is `{}`. This request needs {}.",
                self.role.as_str(),
                match action {
                    Action::ManageTeam | Action::Publish => "`admin` or `owner`",
                    _ => "`developer`, `admin` or `owner`",
                }
            ),
            (Some(_), Action::ManageKeys | Action::ManageTeam) => {
                "API keys cannot do this. Sign in to the dashboard.".to_owned()
            }
            (Some("full_access"), _) => {
                "This API key was not given the right to publish.".to_owned()
            }
            (Some("sending_access"), Action::Read) => {
                needs("sending_access", "`read_only` or `full_access`")
            }
            (Some(permission), _) => needs(permission, "`full_access`"),
        };
        ApiError::forbidden("invalid_permission", message)
    }

    pub fn require_session(&self) -> Result<Uuid> {
        match self.actor {
            Actor::Session { user_id, .. } => Ok(user_id),
            Actor::ApiKey { .. } => Err(ApiError::forbidden(
                "invalid_permission",
                "Sign in to the dashboard to do this.",
            )),
        }
    }

    pub fn actor_id(&self) -> Uuid {
        match self.actor {
            Actor::Session { user_id, .. } => user_id,
            Actor::ApiKey { key_id } => key_id,
        }
    }

    pub fn key_id(&self) -> Option<Uuid> {
        match self.actor {
            Actor::ApiKey { key_id } => Some(key_id),
            Actor::Session { .. } => None,
        }
    }

    pub fn can_send_from(&self, domain_id: Uuid) -> bool {
        self.role != Role::Viewer && self.domain_id.is_none_or(|scoped| scoped == domain_id)
    }

    pub fn require_send(&self, domain_id: Uuid) -> Result<()> {
        self.require_sender()?;
        if self.can_send_from(domain_id) {
            return Ok(());
        }
        Err(ApiError::forbidden(
            "restricted_api_key",
            "This API key is scoped to another domain.",
        ))
    }

    pub fn require_sender(&self) -> Result<()> {
        if self.role != Role::Viewer {
            return Ok(());
        }
        Err(match self.permission() {
            Some(permission) => ApiError::forbidden(
                "invalid_permission",
                needs(permission, "`sending_access` or `full_access`"),
            ),
            None => self.refusal(Action::Write),
        })
    }

    pub fn require_write(&self) -> Result<()> {
        if self.role == Role::Viewer {
            return Err(self.refusal(Action::Write));
        }
        self.require_full()
    }

    pub fn require_full(&self) -> Result<()> {
        if self.sending_only {
            return Err(ApiError::new(
                StatusCode::UNAUTHORIZED,
                "restricted_api_key",
                "This API key is restricted to only send emails.",
            )
            .hint("This request needs a key with the `read_only` or `full_access` permission."));
        }
        Ok(())
    }

    pub fn require_key_management(&self) -> Result<()> {
        self.require_write()?;
        if matches!(self.actor, Actor::ApiKey { .. }) && !self.can_manage_keys {
            return Err(ApiError::forbidden(
                "invalid_permission",
                "This API key cannot manage API keys.",
            )
            .hint("Create keys from the dashboard, or create a key with `can_manage_keys` there and use it here."));
        }
        Ok(())
    }
}

fn needs(permission: &str, wanted: &str) -> String {
    format!("This API key has the `{permission}` permission. This request needs {wanted}.")
}

#[derive(Clone, Debug)]
pub struct Sender(pub Principal);

#[derive(Clone, Copy, Debug)]
pub struct Staff(pub Uuid);

fn is_v1(path: &str) -> bool {
    path.starts_with("/v1/")
}

fn as_v1(mut error: ApiError) -> ApiError {
    error.status = match error.status {
        StatusCode::UNPROCESSABLE_ENTITY => StatusCode::BAD_REQUEST,
        StatusCode::UNAUTHORIZED if matches!(error.name, ENDED | "restricted_api_key") => {
            StatusCode::FORBIDDEN
        }
        status => status,
    };
    error
}

impl<S: Send + Sync> FromRequestParts<S> for Principal {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self> {
        let principal = current(parts)?;
        let allowed = match parts.method {
            Method::GET | Method::HEAD | Method::OPTIONS => principal.require_full(),
            _ => principal.require_write(),
        };
        match allowed {
            Ok(()) => Ok(principal),
            Err(error) if is_v1(parts.uri.path()) => Err(as_v1(error)),
            Err(error) => Err(error),
        }
    }
}

impl<S: Send + Sync> FromRequestParts<S> for Sender {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self> {
        let principal = current(parts)?;
        principal.require_sender()?;
        Ok(Self(principal))
    }
}

fn current(parts: &Parts) -> Result<Principal> {
    parts
        .extensions
        .get::<Principal>()
        .cloned()
        .ok_or_else(missing_key)
}

fn missing_key() -> ApiError {
    ApiError::new(
        StatusCode::UNAUTHORIZED,
        "missing_api_key",
        "Missing API Key",
    )
    .hint("Include the header `Authorization: Bearer YOUR_API_KEY`.")
}

fn invalid_key() -> ApiError {
    ApiError::new(
        StatusCode::UNAUTHORIZED,
        "validation_error",
        "API key is invalid",
    )
}

fn invalid_session() -> ApiError {
    ApiError::new(
        StatusCode::UNAUTHORIZED,
        "invalid_session",
        "The session is invalid or has expired.",
    )
    .hint("Sign in again.")
}

fn session_ended() -> ApiError {
    ApiError::new(
        StatusCode::UNAUTHORIZED,
        ENDED,
        "The session has ended, or it has no access to this organization or environment.",
    )
    .hint("Sign in again, or choose another organization.")
}

#[derive(sqlx::FromRow)]
struct KeyRow {
    id: Uuid,
    org_id: Uuid,
    environment_id: Uuid,
    permission: String,
    domain_id: Option<Uuid>,
    can_manage_keys: bool,
    allow_publish: bool,
    production: bool,
    rate_limit: Option<i32>,
    rate_burst: Option<i32>,
    allowed_ips: Vec<String>,
}

#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Claims {
    pub sub: Uuid,
    pub jti: Uuid,
}

pub fn session_claims(app: &App, token: &str) -> Result<Option<Claims>> {
    let mut validation = Validation::new(Algorithm::HS256);
    validation.set_issuer(&["flare"]);
    validation.set_audience(&["flare-dashboard"]);
    validation.set_required_spec_claims(&["exp", "iss", "aud", "sub"]);
    let key =
        DecodingKey::from_secret(app.config.jwt_secret.as_bytes()).map_err(ApiError::internal)?;
    Ok(jsonwebtoken::decode::<Claims>(token, &key, &validation)
        .ok()
        .map(|decoded| decoded.claims))
}

pub struct Authenticated {
    pub principal: Principal,
    pub rate_limit: u32,
    pub rate_burst: u32,
    allowed_ips: Vec<IpNet>,
}

impl Authenticated {
    fn check_address(&self, address: Option<IpAddr>) -> Result<()> {
        if self.allowed_ips.is_empty()
            || address.is_some_and(|ip| client::contains(&self.allowed_ips, ip))
        {
            return Ok(());
        }
        let from = address.map_or("an unknown address".to_owned(), |ip| ip.to_string());
        Err(ApiError::forbidden(
            "ip_not_allowed",
            format!("This API key cannot be used from {from}."),
        )
        .hint("Add the address to `allowed_ips` of the key, or call from an allowed address."))
    }
}

pub async fn authenticate_token(
    app: &App,
    token: &str,
    headers: &HeaderMap,
    address: Option<IpAddr>,
) -> Result<Authenticated> {
    let authenticated = identify(app, token, headers, address).await?;
    authenticated.check_address(address)?;
    Ok(authenticated)
}

async fn identify(
    app: &App,
    token: &str,
    headers: &HeaderMap,
    address: Option<IpAddr>,
) -> Result<Authenticated> {
    if token.starts_with("fl_") {
        authenticate_key(app, token, headers, address).await
    } else {
        authenticate_session(app, token, headers, address).await
    }
}

async fn authenticate_key(
    app: &App,
    token: &str,
    headers: &HeaderMap,
    address: Option<IpAddr>,
) -> Result<Authenticated> {
    let hash = sha256_hex(token);
    let row: KeyRow = sqlx::query_as(
        "select k.id, k.org_id, k.environment_id, k.permission, k.domain_id, k.can_manage_keys,
            k.allow_publish, e.name = 'Production' as production, k.rate_limit, k.rate_burst, k.allowed_ips
         from api_keys k join environments e on e.id = k.environment_id and e.org_id = k.org_id
         where k.token_hash in ($1, $2) and k.revoked_at is null
            and (k.expires_at is null or k.expires_at > now())",
    )
    .bind(stored_key_hash(&hash, false))
    .bind(stored_key_hash(&hash, true))
    .fetch_optional(&app.db)
    .await?
    .ok_or_else(invalid_key)?;
    let tenant = Tenant {
        org_id: row.org_id,
        environment_id: row.environment_id,
    };
    refuse_other_tenant(headers, tenant)?;
    let allowed_ips = row
        .allowed_ips
        .iter()
        .map(|value| {
            client::network(value)
                .ok_or_else(|| ApiError::internal(anyhow::anyhow!("stored address is invalid")))
        })
        .collect::<Result<Vec<_>>>()?;
    let authenticated = Authenticated {
        principal: Principal {
            tenant,
            actor: Actor::ApiKey { key_id: row.id },
            role: match row.permission.as_str() {
                "read_only" => Role::Viewer,
                _ => Role::Developer,
            },
            sending_only: !matches!(row.permission.as_str(), "full_access" | "read_only"),
            domain_id: row.domain_id,
            can_manage_keys: row.can_manage_keys,
            allow_publish: row.allow_publish,
            production: row.production,
        },
        rate_limit: row
            .rate_limit
            .map_or(app.config.rate_limit, |value| value as u32),
        rate_burst: row
            .rate_burst
            .map_or(app.config.rate_burst, |value| value as u32),
        allowed_ips,
    };
    if authenticated.check_address(address).is_ok() {
        sqlx::query(
            "update api_keys set last_used_at = now(), last_used_ip = coalesce($2, last_used_ip)
             where id = $1 and (last_used_at is null or last_used_at < now() - interval '1 minute')",
        )
        .bind(row.id)
        .bind(address.map(|ip| ip.to_string()))
        .execute(&app.db)
        .await?;
    }
    Ok(authenticated)
}

fn refuse_other_tenant(headers: &HeaderMap, tenant: Tenant) -> Result<()> {
    for (name, own) in [
        ("x-org-id", tenant.org_id),
        ("x-environment-id", tenant.environment_id),
    ] {
        if headers.contains_key(name) && header_uuid(headers, name).ok() != Some(own) {
            return Err(ApiError::forbidden(
                "tenant_mismatch",
                format!("The `{name}` header names something this credential does not belong to."),
            )
            .hint("API keys belong to one environment. Leave the header out."));
        }
    }
    Ok(())
}

fn header_uuid(headers: &HeaderMap, name: &str) -> Result<Uuid> {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse().ok())
        .ok_or_else(|| {
            ApiError::validation(format!("Dashboard sessions require the `{name}` header."))
        })
}

#[derive(Clone, Copy, Debug)]
pub struct SessionIdentity {
    pub user_id: Uuid,
    pub session_id: Uuid,
    pub tenant: Tenant,
}

pub struct LiveSession {
    pub principal: Principal,
    pub expires_at: DateTime<Utc>,
    pub stale: bool,
}

pub async fn live_session(app: &App, identity: SessionIdentity) -> Result<Option<LiveSession>> {
    let SessionIdentity {
        user_id,
        session_id,
        tenant,
    } = identity;
    let row: Option<(String, bool, DateTime<Utc>, bool)> = sqlx::query_as(
        "select m.role, e.name = 'Production', s.expires_at,
            s.last_used_at is null or s.last_used_at < now() - interval '1 minute'
         from sessions s
         join memberships m on m.user_id = s.user_id and m.org_id = $3
         join environments e on e.org_id = m.org_id and e.id = $4
         where s.id = $1 and s.user_id = $2 and s.revoked_at is null and s.expires_at > now()",
    )
    .bind(session_id)
    .bind(user_id)
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .fetch_optional(&app.db)
    .await?;
    Ok(row.and_then(|(role, production, expires_at, stale)| {
        let role = Role::parse(&role)?;
        Some(LiveSession {
            principal: Principal {
                tenant,
                actor: Actor::Session {
                    user_id,
                    session_id,
                },
                role,
                sending_only: false,
                domain_id: None,
                can_manage_keys: role != Role::Viewer,
                allow_publish: matches!(role, Role::Owner | Role::Admin),
                production,
            },
            expires_at,
            stale,
        })
    }))
}

async fn authenticate_session(
    app: &App,
    token: &str,
    headers: &HeaderMap,
    address: Option<IpAddr>,
) -> Result<Authenticated> {
    let claims = session_claims(app, token)?.ok_or_else(invalid_session)?;
    let identity = SessionIdentity {
        user_id: claims.sub,
        session_id: claims.jti,
        tenant: Tenant {
            org_id: header_uuid(headers, "x-org-id")?,
            environment_id: header_uuid(headers, "x-environment-id")?,
        },
    };
    let session = live_session(app, identity)
        .await?
        .ok_or_else(session_ended)?;
    if session.stale {
        sqlx::query(
            "update sessions set last_used_at = now(), last_used_ip = coalesce($2, last_used_ip) where id = $1",
        )
        .bind(claims.jti)
        .bind(address.map(|ip| ip.to_string()))
        .execute(&app.db)
        .await?;
    }
    Ok(with_session_limits(app, session.principal))
}

fn with_session_limits(app: &App, principal: Principal) -> Authenticated {
    Authenticated {
        principal,
        rate_limit: app.config.rate_limit.max(50),
        rate_burst: app.config.rate_burst.max(100),
        allowed_ips: Vec::new(),
    }
}

fn bearer(headers: &HeaderMap) -> Result<&str> {
    let value = headers
        .get(header::AUTHORIZATION)
        .ok_or_else(missing_key)?
        .to_str()
        .map_err(|_| invalid_key())?;
    value
        .strip_prefix("Bearer ")
        .or_else(|| value.strip_prefix("bearer "))
        .map(str::trim)
        .filter(|token| !token.is_empty())
        .ok_or_else(invalid_key)
}

fn limit_headers(headers: &mut HeaderMap, decision: &Decision) {
    for (name, value) in [
        ("ratelimit-limit", u64::from(decision.limit)),
        ("ratelimit-remaining", u64::from(decision.remaining)),
        ("ratelimit-reset", decision.reset_seconds),
    ] {
        headers.insert(HeaderName::from_static(name), HeaderValue::from(value));
    }
}

async fn admit(app: &App, request: Request) -> Result<(Authenticated, Request)> {
    let token = bearer(request.headers())?.to_owned();
    if token.starts_with(transfer::PREFIX) {
        let (principal, request) = transfer::redeem(app, &token, request).await?;
        refuse_other_tenant(request.headers(), principal.tenant)?;
        return Ok((with_session_limits(app, principal), request));
    }
    let address = client::address(&app.config, request.extensions(), request.headers());
    let authenticated = identify(app, &token, request.headers(), address).await?;
    Ok((authenticated, request))
}

pub async fn middleware(State(app): State<App>, request: Request, next: Next) -> Response {
    let v1 = is_v1(request.uri().path());
    let transferred =
        bearer(request.headers()).is_ok_and(|token| token.starts_with(transfer::PREFIX));
    let address = client::address(&app.config, request.extensions(), request.headers());
    let (authenticated, mut request) = match admit(&app, request).await {
        Ok(admitted) => admitted,
        Err(error) if v1 => return as_v1(error).into_response(),
        Err(error) => return error.into_response(),
    };
    let principal = authenticated.principal.clone();
    if let Err(error) = authenticated.check_address(address) {
        let mut response = error.into_response();
        response.extensions_mut().insert(principal);
        return response;
    }
    let decision = app.limiter.take(
        principal.actor_id(),
        authenticated.rate_limit,
        authenticated.rate_burst,
    );
    request.extensions_mut().insert(principal.clone());
    request.extensions_mut().insert(decision);
    let mut response = if decision.allowed {
        cause::caused_by(cause::of(&principal), next.run(request)).await
    } else {
        let rate_limit = authenticated.rate_limit;
        ApiError::too_many(
            "rate_limit_exceeded",
            format!("Too many requests. You can make {rate_limit} requests per second."),
            decision.reset_seconds,
        )
        .into_response()
    };
    limit_headers(response.headers_mut(), &decision);
    if transferred {
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    response.extensions_mut().insert(principal);
    response
}
