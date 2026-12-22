use crate::input::unavailable;
use axum::{
    extract::{FromRequestParts, Request, State},
    http::{HeaderMap, HeaderName, header, request::Parts},
    middleware::Next,
    response::{IntoResponse, Response},
};
use flare_core::{ApiError, App, Result, client, crypto::sha256_hex};
use ipnet::Ipv6Net;
use sqlx::PgExecutor;
use std::{convert::Infallible, net::IpAddr, str::FromStr};
use uuid::Uuid;

const MAX_RATE: f64 = 10_000.0;
const MAX_USER_AGENT: usize = 400;
const AUTH_RATE: f64 = 0.166667;
const AUTH_BURST: i32 = 10;
const PROOF_RATE: f64 = 1.0 / 600.0;
const PROOF_BURST: i32 = 10;
const IPV6_CUSTOMER_PREFIX: u8 = 64;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Decision {
    pub limit: i32,
    pub remaining: i64,
    pub reset: i64,
    pub retry_after: Option<u64>,
}

impl Decision {
    pub fn enforce(self) -> Result<Self> {
        match self.retry_after {
            None => Ok(self),
            Some(seconds) => Err(ApiError::too_many(
                "rate_limit_exceeded",
                "Rate limit exceeded",
                seconds,
            )),
        }
    }

    pub fn write(&self, headers: &mut HeaderMap) {
        for (name, value) in [
            ("ratelimit-limit", i64::from(self.limit)),
            ("ratelimit-remaining", self.remaining),
            ("ratelimit-reset", self.reset),
        ] {
            headers.insert(HeaderName::from_static(name), value.into());
        }
    }
}

pub async fn take(app: &App, key: &str, rate: f64, burst: i32) -> Result<Decision> {
    let closed = || unavailable("Rate limiter unavailable");
    if !(rate > 0.0 && rate <= MAX_RATE) || !(1..=MAX_RATE as i32).contains(&burst) {
        tracing::error!("AUTH_RATE_LIMIT or AUTH_RATE_BURST is invalid");
        return Err(closed());
    }
    let (allowed, tokens): (bool, f64) = sqlx::query_as(
        "insert into rate_buckets as b (key, tokens, allowed, updated_at, full_at)
         values ($1, $3 - 1, true, clock_timestamp(), clock_timestamp() + make_interval(secs => 1 / $2))
         on conflict (key) do update set (tokens, allowed, updated_at, full_at) = (
            select filled - (filled >= 1)::int, filled >= 1, at,
                at + make_interval(secs => ($3 - filled + (filled >= 1)::int) / $2)
            from (select greatest(b.updated_at, excluded.updated_at) as at) clock,
                lateral (select least($3, b.tokens + extract(epoch from at - b.updated_at)::float8 * $2) as filled) bucket
         )
         returning allowed, tokens",
    )
    .bind(key)
    .bind(rate)
    .bind(f64::from(burst))
    .fetch_one(&app.db)
    .await
    .map_err(|error| ApiError {
        source: Some(error.into()),
        ..closed()
    })?;
    let seconds = |missing: f64| (missing / rate).ceil().max(1.0);
    Ok(Decision {
        limit: burst,
        remaining: tokens as i64,
        reset: seconds(f64::from(burst) - tokens) as i64,
        retry_after: (!allowed).then(|| seconds(1.0 - tokens) as u64),
    })
}

fn setting<T: FromStr>(app: &App, name: &str, default: T) -> Result<T> {
    match app.config.env.get(name) {
        None => Ok(default),
        Some(value) => value.trim().parse().map_err(|_| {
            tracing::error!(name, "the setting is not a number");
            unavailable("Rate limiter unavailable")
        }),
    }
}

#[derive(Clone, Copy, Debug)]
pub enum Proof {
    Password,
    SecondFactor,
}

impl Proof {
    fn key(self, user_id: Uuid) -> String {
        match self {
            Self::Password => format!("password:{user_id}"),
            Self::SecondFactor => format!("mfa:{user_id}"),
        }
    }

    pub async fn attempt(self, app: &App, user_id: Uuid) -> Result<()> {
        let decision = take(app, &self.key(user_id), PROOF_RATE, PROOF_BURST).await?;
        match decision.retry_after {
            None => Ok(()),
            Some(seconds) => Err(ApiError::too_many(
                "rate_limit_exceeded",
                "Too many wrong attempts for this account.",
                seconds,
            )
            .hint("Wait for the time in the `Retry-After` header, then try again.")),
        }
    }

    pub async fn accept(self, db: impl PgExecutor<'_>, user_id: Uuid) -> sqlx::Result<()> {
        sqlx::query("delete from rate_buckets where key = $1")
            .bind(self.key(user_id))
            .execute(db)
            .await?;
        Ok(())
    }
}

fn customer(address: IpAddr) -> String {
    match address {
        IpAddr::V4(ip) => ip.to_string(),
        IpAddr::V6(ip) => Ipv6Net::new(ip, IPV6_CUSTOMER_PREFIX)
            .map_or_else(|_| ip.to_string(), |network| network.trunc().to_string()),
    }
}

async fn sign_in_attempt(app: &App, address: Option<IpAddr>) -> Result<Decision> {
    let address = address.map_or("unknown".to_owned(), customer);
    let key = format!("auth:{}", sha256_hex(address));
    let rate = setting(app, "AUTH_RATE_LIMIT", AUTH_RATE)?;
    let burst = setting(app, "AUTH_RATE_BURST", AUTH_BURST)?;
    take(app, &key, rate, burst).await
}

pub async fn sign_in(State(app): State<App>, request: Request, next: Next) -> Response {
    let address = client::address(&app.config, request.extensions(), request.headers());
    let decision = match sign_in_attempt(&app, address).await {
        Ok(decision) => decision,
        Err(error) => return error.into_response(),
    };
    let mut response = match decision.enforce() {
        Ok(_) => next.run(request).await,
        Err(error) => error.into_response(),
    };
    if !response.headers().contains_key("ratelimit-limit") {
        decision.write(response.headers_mut());
    }
    response
}

#[derive(Clone, Debug, Default)]
pub struct Caller {
    pub address: Option<String>,
    pub user_agent: Option<String>,
}

impl FromRequestParts<App> for Caller {
    type Rejection = Infallible;

    async fn from_request_parts(parts: &mut Parts, app: &App) -> Result<Self, Infallible> {
        let user_agent = parts
            .headers
            .get(header::USER_AGENT)
            .and_then(|value| value.to_str().ok())
            .map(|value| value.chars().take(MAX_USER_AGENT).collect());
        Ok(Self {
            address: client::address(&app.config, &parts.extensions, &parts.headers)
                .map(|ip| ip.to_string()),
            user_agent,
        })
    }
}
