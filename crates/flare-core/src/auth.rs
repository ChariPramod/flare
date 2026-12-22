use crate::{
    app::App,
    crypto::sha256_hex,
    error::{ApiError, Result},
    limiter::Decision,
};
use axum::{
    extract::{FromRequestParts, Request, State},
    http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header, request::Parts},
    middleware::Next,
    response::{IntoResponse, Response},
};
use jsonwebtoken::{Algorithm, DecodingKey, Validation};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize)]
pub struct Tenant {
    pub org_id: Uuid,
    pub environment_id: Uuid,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Owner,
    Admin,
    Developer,
    Viewer,
}

impl Role {
    fn parse(value: &str) -> Option<Self> {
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
        Err(ApiError::forbidden(
            "invalid_permission",
            "Your role or API key does not allow this action.",
        ))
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
        if self.can_send_from(domain_id) {
            return Ok(());
        }
        Err(ApiError::forbidden(
            "restricted_api_key",
            "This API key is scoped to another domain.",
        ))
    }

    pub fn require_write(&self) -> Result<()> {
        if self.role == Role::Viewer {
            return Err(ApiError::forbidden(
                "invalid_permission",
                "Viewers have read-only access.",
            ));
        }
        self.require_full()
    }

    pub fn require_full(&self) -> Result<()> {
        if self.sending_only {
            return Err(ApiError::new(
                StatusCode::UNAUTHORIZED,
                "restricted_api_key",
                "This API key is restricted to only send emails.",
            ));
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

#[derive(Clone, Debug)]
pub struct Sender(pub Principal);

impl<S: Send + Sync> FromRequestParts<S> for Principal {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self> {
        let principal = current(parts)?;
        match parts.method {
            Method::GET | Method::HEAD | Method::OPTIONS => principal.require_full()?,
            _ => principal.require_write()?,
        }
        Ok(principal)
    }
}

impl<S: Send + Sync> FromRequestParts<S> for Sender {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self> {
        let principal = current(parts)?;
        if principal.role == Role::Viewer {
            return Err(ApiError::forbidden(
                "invalid_permission",
                "Viewers have read-only access.",
            ));
        }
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
}

#[derive(Deserialize)]
struct Claims {
    sub: Uuid,
    jti: Uuid,
}

pub struct Authenticated {
    pub principal: Principal,
    pub rate_limit: u32,
    pub rate_burst: u32,
}

pub async fn authenticate_token(
    app: &App,
    token: &str,
    headers: &HeaderMap,
) -> Result<Authenticated> {
    if token.starts_with("fl_") {
        authenticate_key(app, token).await
    } else {
        authenticate_session(app, token, headers).await
    }
}

async fn authenticate_key(app: &App, token: &str) -> Result<Authenticated> {
    let row: KeyRow = sqlx::query_as(
        "select k.id, k.org_id, k.environment_id, k.permission, k.domain_id, k.can_manage_keys,
            k.allow_publish, e.name = 'Production' as production, k.rate_limit, k.rate_burst
         from api_keys k join environments e on e.id = k.environment_id and e.org_id = k.org_id
         where k.token_hash = $1 and k.revoked_at is null
            and (k.expires_at is null or k.expires_at > now())",
    )
    .bind(sha256_hex(token))
    .fetch_optional(&app.db)
    .await?
    .ok_or_else(invalid_key)?;
    sqlx::query(
        "update api_keys set last_used_at = now()
         where id = $1 and (last_used_at is null or last_used_at < now() - interval '1 minute')",
    )
    .bind(row.id)
    .execute(&app.db)
    .await?;
    Ok(Authenticated {
        principal: Principal {
            tenant: Tenant {
                org_id: row.org_id,
                environment_id: row.environment_id,
            },
            actor: Actor::ApiKey { key_id: row.id },
            role: Role::Developer,
            sending_only: row.permission != "full_access",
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
    })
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

async fn authenticate_session(
    app: &App,
    token: &str,
    headers: &HeaderMap,
) -> Result<Authenticated> {
    let mut validation = Validation::new(Algorithm::HS256);
    validation.set_issuer(&["flare"]);
    validation.set_audience(&["flare-dashboard"]);
    let key =
        DecodingKey::from_secret(app.config.jwt_secret.as_bytes()).map_err(ApiError::internal)?;
    let claims = jsonwebtoken::decode::<Claims>(token, &key, &validation)
        .map_err(|_| invalid_key())?
        .claims;
    let org_id = header_uuid(headers, "x-org-id")?;
    let environment_id = header_uuid(headers, "x-environment-id")?;
    let (role, production): (String, bool) = sqlx::query_as(
        "select m.role, e.name = 'Production'
         from sessions s
         join memberships m on m.user_id = s.user_id and m.org_id = $3
         join environments e on e.org_id = m.org_id and e.id = $4
         where s.id = $1 and s.user_id = $2 and s.revoked_at is null and s.expires_at > now()",
    )
    .bind(claims.jti)
    .bind(claims.sub)
    .bind(org_id)
    .bind(environment_id)
    .fetch_optional(&app.db)
    .await?
    .ok_or_else(invalid_key)?;
    let role = Role::parse(&role).ok_or_else(invalid_key)?;
    Ok(Authenticated {
        principal: Principal {
            tenant: Tenant {
                org_id,
                environment_id,
            },
            actor: Actor::Session {
                user_id: claims.sub,
                session_id: claims.jti,
            },
            role,
            sending_only: false,
            domain_id: None,
            can_manage_keys: role != Role::Viewer,
            allow_publish: matches!(role, Role::Owner | Role::Admin),
            production,
        },
        rate_limit: app.config.rate_limit.max(50),
        rate_burst: app.config.rate_burst.max(100),
    })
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

pub async fn middleware(State(app): State<App>, mut request: Request, next: Next) -> Response {
    let authenticated = match bearer(request.headers()).map(str::to_owned) {
        Ok(token) => authenticate_token(&app, &token, request.headers()).await,
        Err(error) => Err(error),
    };
    let Authenticated {
        principal,
        rate_limit,
        rate_burst,
    } = match authenticated {
        Ok(authenticated) => authenticated,
        Err(error) => return error.into_response(),
    };
    let decision = app
        .limiter
        .take(principal.actor_id(), rate_limit, rate_burst);
    request.extensions_mut().insert(principal.clone());
    let mut response = if decision.allowed {
        next.run(request).await
    } else {
        ApiError::too_many(
            "rate_limit_exceeded",
            format!("Too many requests. You can make {rate_limit} requests per second."),
            decision.reset_seconds,
        )
        .into_response()
    };
    limit_headers(response.headers_mut(), &decision);
    response.extensions_mut().insert(principal);
    response
}
