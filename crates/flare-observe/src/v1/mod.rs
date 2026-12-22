mod alerts;
mod connections;
mod dead_letters;
mod deliveries;
mod logs;
mod metrics;
mod webhooks;

pub use logs::{Origin, Source};

use axum::Router;
use flare_core::{ApiError, App, v1::bad_request};

pub fn router() -> Router<App> {
    Router::new()
        .merge(alerts::router())
        .merge(connections::router())
        .merge(dead_letters::router())
        .merge(deliveries::router())
        .merge(logs::router())
        .merge(metrics::router())
        .merge(webhooks::router())
}

fn refused(message: impl Into<String>) -> ApiError {
    bad_request(ApiError::validation(message))
}
