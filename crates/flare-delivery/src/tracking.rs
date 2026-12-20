use crate::events::{DeliveryEvent, EventKind, record};
use axum::{
    Router,
    extract::{ConnectInfo, Path, Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use chrono::{DateTime, Utc};
use flare_core::{ApiError, App, Result, Tenant, crypto::hmac_sha256};
use flare_mail::tracking::{Kind, Token, verify};
use regex::Regex;
use serde_json::{Value, json};
use std::{net::SocketAddr, sync::LazyLock};
use uuid::Uuid;

const PIXEL: &[u8] = b"GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x01D\x00;";
const REPEAT_WINDOW: i64 = 300;
const PREFETCH_SECONDS: i64 = 10;
const APPLE_PRIVACY_PROXY: &str = "Mozilla/5.0";

static AUTOMATED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)bot\b|bot/|crawl|spider|scan|prefetch|preview|monitor|headless|phantom|barracuda|mimecast|proofpoint|symantec|fortinet|sophos|trend ?micro|safelinks|urldefense|curl/|wget/|python|go-http-client|java/|okhttp|axios|node-fetch|libwww|apache-httpclient|facebookexternalhit",
    )
    .expect("valid pattern")
});

pub fn router() -> Router<App> {
    Router::new().route("/t/{token}", get(track))
}

struct Visit {
    ip: String,
    agent: String,
    speculative: bool,
}

impl Visit {
    fn read(app: &App, request: &Request) -> Self {
        let headers = request.headers();
        let text = |name: &str| {
            headers
                .get(name)
                .and_then(|value| value.to_str().ok())
                .unwrap_or_default()
        };
        let speculative = request.method() == Method::HEAD
            || ["purpose", "sec-purpose", "x-purpose", "x-moz"]
                .iter()
                .any(|name| text(name).contains("pre"));
        Self {
            ip: client_ip(app, request, headers),
            agent: text("user-agent").chars().take(500).collect(),
            speculative,
        }
    }

    fn is_automated(&self, kind: Kind, sent_at: Option<DateTime<Utc>>, now: DateTime<Utc>) -> bool {
        let agent = self.agent.trim();
        let just_sent = sent_at.is_some_and(|sent| (now - sent).num_seconds() < PREFETCH_SECONDS);
        self.speculative
            || agent.is_empty()
            || (agent == APPLE_PRIVACY_PROXY && kind == Kind::Open)
            || (agent.contains("GoogleImageProxy") && just_sent)
            || AUTOMATED.is_match(agent)
    }
}

fn client_ip(app: &App, request: &Request, headers: &HeaderMap) -> String {
    let forwarded = headers
        .get_all("x-forwarded-for")
        .iter()
        .next_back()
        .filter(|_| app.config.trust_forwarded_for)
        .and_then(|value| value.to_str().ok()?.rsplit(',').next())
        .and_then(|value| value.trim().parse::<std::net::IpAddr>().ok());
    let peer = request
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|ConnectInfo(peer)| peer.ip().to_canonical());
    forwarded
        .or(peer)
        .map(|ip| ip.to_string())
        .unwrap_or_default()
}

async fn track(
    State(app): State<App>,
    Path(value): Path<String>,
    request: Request,
) -> Result<Response> {
    let now = Utc::now();
    let token = verify(&value, &app.config.jwt_secret, now).ok_or_else(|| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "validation_error",
            "This tracking link is invalid or has expired.",
        )
    })?;
    let visit = Visit::read(&app, &request);
    if let Err(error) = save(&app, &value, &token, &visit, now).await {
        tracing::warn!(message_id = %token.id, error = %error.message, "could not record a tracking event");
    }
    Ok(answer(&token))
}

fn answer(token: &Token) -> Response {
    let target = token
        .url
        .as_deref()
        .filter(|_| token.kind == Kind::Click)
        .and_then(|url| {
            let encoded = || HeaderValue::from_str(url::Url::parse(url).ok()?.as_str()).ok();
            HeaderValue::from_str(url).ok().or_else(encoded)
        });
    let mut response = match target {
        Some(target) => (StatusCode::FOUND, [(header::LOCATION, target)]).into_response(),
        None => ([(header::CONTENT_TYPE, "image/gif")], PIXEL).into_response(),
    };
    let headers = response.headers_mut();
    let no_store = HeaderValue::from_static("no-store, no-cache, max-age=0");
    headers.insert(header::CACHE_CONTROL, no_store);
    let no_referrer = HeaderValue::from_static("no-referrer");
    headers.insert(header::REFERRER_POLICY, no_referrer);
    response
}

async fn save(
    app: &App,
    value: &str,
    token: &Token,
    visit: &Visit,
    now: DateTime<Utc>,
) -> Result<()> {
    let message: Option<(Uuid, Uuid, Option<DateTime<Utc>>)> =
        sqlx::query_as("select org_id, environment_id, sent_at from messages where id = $1")
            .bind(token.id)
            .fetch_optional(&app.db)
            .await?;
    let Some((org_id, environment_id, sent_at)) = message else {
        return Ok(());
    };
    let window = now.timestamp().div_euclid(REPEAT_WINDOW);
    let automated = visit.is_automated(token.kind, sent_at, now);
    let identity = format!("{value}/{}/{}/{window}/{automated}", visit.ip, visit.agent);
    let source_id = hmac_sha256(app.config.jwt_secret.as_bytes(), &[identity.as_bytes()]);
    let mut details = json!({"ipAddress": visit.ip, "userAgent": visit.agent, "timestamp": now});
    let (kind, name) = match token.kind {
        Kind::Open => (EventKind::Opened, "open"),
        Kind::Click => {
            details["link"] = json!(token.url);
            (EventKind::Clicked, "click")
        }
    };
    let mut data = Value::Object(serde_json::Map::from_iter([(name.to_owned(), details)]));
    if automated {
        data["automated"] = true.into();
    }
    record(
        app,
        DeliveryEvent {
            tenant: Tenant {
                org_id,
                environment_id,
            },
            message_id: token.id,
            recipient: None,
            kind,
            source: "tracking".into(),
            source_id: hex::encode(source_id),
            occurred_at: now,
            data,
        },
    )
    .await?;
    Ok(())
}
