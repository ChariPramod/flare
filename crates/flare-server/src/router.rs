use crate::{
    health,
    proxy::{Proxy, serves},
    reference,
};
use anyhow::{Context, Result};
use axum::{
    Extension, Router,
    body::Body,
    extract::{DefaultBodyLimit, MatchedPath, Request, State},
    http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header},
    middleware::{Next, from_fn, from_fn_with_state},
    response::{IntoResponse, Response},
};
use flare_core::{ApiError, App, auth, config::Config};
use flare_identity::{
    forwarding::{self, Forwarding},
    transfers,
};
use futures::StreamExt;
use std::{
    any::Any,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;
use tower_http::{
    catch_panic::CatchPanicLayer,
    compression::CompressionLayer,
    cors::{AllowHeaders, CorsLayer},
};
use tracing::Instrument;
use uuid::Uuid;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
const SLOWEST_UPLOAD: u64 = 128 * 1024;
const LARGEST_UPLOAD: u64 = 128 * 1024 * 1024;
const PREFLIGHT_AGE: Duration = Duration::from_secs(600);
const LONG_LIVED: &[&str] = &["/stream", "/inbox/stream", "/test-inbox/wait"];
const MAX_REQUEST_ID: usize = 128;
const QUIET: &[&str] = &[
    "/livez",
    "/readyz",
    "/health",
    "/ready",
    "/internal/metrics",
];
const REQUEST_ID: HeaderName = HeaderName::from_static("x-request-id");

fn authenticated(config: &Config) -> Router<App> {
    flare_sending::router()
        .merge(flare_audience::router())
        .merge(flare_observe::router())
        .merge(flare_automation::router())
        .merge(flare_inbox::router())
        .merge(flare_identity::router())
        .merge(flare_operator::router())
        .merge(flare_notify::router(config))
}

fn public(app: &App) -> Router<App> {
    flare_delivery::public_router()
        .merge(flare_sending::public_router())
        .merge(flare_audience::public_router())
        .merge(flare_observe::public_router())
        .merge(flare_automation::public_router())
        .merge(flare_inbox::public_router())
        .merge(flare_identity::public_router(app))
        .merge(flare_operator::public_router(app))
        .merge(flare_notify::public_router(&app.config))
}

pub fn guarded(router: Router<App>, stop: &CancellationToken) -> Router<App> {
    router
        .layer(CatchPanicLayer::custom(panicked))
        .layer(from_fn_with_state(stop.clone(), bounded))
}

pub fn router(app: App, stop: CancellationToken) -> Result<Router> {
    let proxy = app
        .config
        .upstream_url
        .as_deref()
        .map(|upstream| Proxy::new(upstream, app.config.trust_forwarded_for))
        .transpose()?
        .map(Arc::new);
    let forwarding = Forwarding::new(app.clone())?;
    let api = guarded(authenticated(&app.config), &stop)
        .layer(from_fn_with_state(app.clone(), auth::middleware))
        .layer(from_fn_with_state(app.clone(), flare_observe::log_requests));
    let replay = flare_observe::Replay(api.clone().with_state(app.clone()));
    let api = api.layer(Extension(replay));
    let public = guarded(public(&app), &stop)
        .layer(from_fn_with_state(app.clone(), flare_observe::log_requests));
    let signed = api
        .merge(public)
        .layer(from_fn_with_state(forwarding, forwarding::middleware));
    Ok(signed
        .merge(health::router("api"))
        .merge(reference::router())
        .method_not_allowed_fallback(method_not_allowed)
        .layer(DefaultBodyLimit::max(app.config.body_limit_bytes))
        .layer(CompressionLayer::new())
        .layer(cors(&app.config)?)
        .fallback(move |request: Request| unmatched(proxy.clone(), request))
        .layer(from_fn_with_state(app.clone(), transfers::cors))
        .layer(from_fn(flare_notify::inbox_cors))
        .layer(CatchPanicLayer::custom(panicked))
        .layer(from_fn(traced))
        .with_state(app))
}

pub fn monitoring(app: App, stop: CancellationToken) -> Router {
    guarded(
        health::router("worker").merge(flare_observe::worker_router()),
        &stop,
    )
    .method_not_allowed_fallback(method_not_allowed)
    .fallback(not_found)
    .layer(from_fn(traced))
    .with_state(app)
}

fn cors(config: &Config) -> Result<CorsLayer> {
    let origin = config
        .web_origin
        .trim_end_matches('/')
        .parse::<HeaderValue>()
        .context("WEB_ORIGIN is invalid")?;
    Ok(CorsLayer::new()
        .allow_origin([origin])
        .allow_credentials(true)
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
        ])
        .allow_headers(AllowHeaders::mirror_request())
        .expose_headers([
            REQUEST_ID,
            header::RETRY_AFTER,
            header::CONTENT_DISPOSITION,
            HeaderName::from_static("ratelimit-limit"),
            HeaderName::from_static("ratelimit-remaining"),
            HeaderName::from_static("ratelimit-reset"),
        ])
        .max_age(PREFLIGHT_AGE))
}

async fn unmatched(proxy: Option<Arc<Proxy>>, request: Request) -> Response {
    match proxy.filter(|_| serves(request.uri().path())) {
        Some(proxy) => proxy.forward(request).await,
        None => not_found().await.into_response(),
    }
}

async fn not_found() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        "not_found",
        "The requested endpoint does not exist.",
    )
}

async fn method_not_allowed() -> ApiError {
    ApiError::new(
        StatusCode::METHOD_NOT_ALLOWED,
        "method_not_allowed",
        "Method is not allowed for the requested path.",
    )
}

fn panicked(panic: Box<dyn Any + Send + 'static>) -> Response {
    let reason = panic
        .downcast_ref::<String>()
        .map(String::as_str)
        .or_else(|| panic.downcast_ref::<&str>().copied())
        .unwrap_or("unknown panic");
    ApiError::internal(anyhow::anyhow!("handler panicked: {reason}")).into_response()
}

async fn bounded(State(stop): State<CancellationToken>, request: Request, next: Next) -> Response {
    if !LONG_LIVED.contains(&request.uri().path()) {
        return tokio::time::timeout(patience(request.headers()), next.run(request))
            .await
            .unwrap_or_else(|_| timed_out().into_response());
    }
    tokio::select! {
        response = next.run(request) => response.map(|body| until_stopped(body, stop)),
        () = stop.cancelled() => restarting().into_response(),
    }
}

fn patience(headers: &HeaderMap) -> Duration {
    let size: u64 = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok()?.parse().ok())
        .unwrap_or(0);
    REQUEST_TIMEOUT + Duration::from_secs(size.min(LARGEST_UPLOAD) / SLOWEST_UPLOAD)
}

fn until_stopped(body: Body, stop: CancellationToken) -> Body {
    Body::from_stream(body.into_data_stream().take_until(stop.cancelled_owned()))
}

fn timed_out() -> ApiError {
    ApiError::new(
        StatusCode::GATEWAY_TIMEOUT,
        "request_timeout",
        "The request took too long.",
    )
    .hint("Retry with the same `Idempotency-Key` so nothing is sent twice.")
}

fn restarting() -> ApiError {
    ApiError {
        retry_after: Some(1),
        ..ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "service_unavailable",
            "The server is restarting. Try again.",
        )
    }
}

fn given_request_id(headers: &HeaderMap) -> Option<HeaderValue> {
    let value = headers.get(&REQUEST_ID)?;
    let usable = (1..=MAX_REQUEST_ID).contains(&value.len())
        && value.as_bytes().iter().all(u8::is_ascii_graphic);
    usable.then(|| value.clone())
}

async fn traced(mut request: Request, next: Next) -> Response {
    let given = given_request_id(request.headers());
    let log_id = Uuid::new_v4().to_string();
    let value = HeaderValue::from_str(&log_id).unwrap_or_else(|_| HeaderValue::from_static(""));
    request.headers_mut().insert(REQUEST_ID, value.clone());
    let id = given
        .as_ref()
        .and_then(|given| given.to_str().ok())
        .unwrap_or(&log_id);
    let route = request
        .extensions()
        .get::<MatchedPath>()
        .map_or("unmatched", MatchedPath::as_str)
        .to_owned();
    let quiet = QUIET.contains(&route.as_str());
    let own_id = given.is_some().then_some(log_id.as_str());
    let span =
        tracing::info_span!("request", id, log_id = own_id, method = %request.method(), route);
    let started = Instant::now();
    let mut response = next.run(request).instrument(span.clone()).await;
    if !quiet {
        let latency_ms = started.elapsed().as_millis() as u64;
        span.in_scope(|| {
            tracing::info!(status = response.status().as_u16(), latency_ms, "answered")
        });
    }
    match given {
        Some(given) => {
            response.headers_mut().insert(REQUEST_ID, given);
        }
        None => {
            response.headers_mut().entry(REQUEST_ID).or_insert(value);
        }
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn large_uploads_get_more_time() {
        let seconds = |size: &'static str| {
            let headers =
                HeaderMap::from_iter([(header::CONTENT_LENGTH, HeaderValue::from_static(size))]);
            patience(&headers).as_secs()
        };
        assert_eq!(patience(&HeaderMap::new()), REQUEST_TIMEOUT);
        assert_eq!(seconds("2000"), 60);
        assert_eq!(seconds("41943040"), 380);
        assert_eq!(seconds("99999999999999"), 1084);
    }
}
