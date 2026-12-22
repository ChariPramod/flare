mod automations;
mod definition;
mod events;
mod runs;

use axum::Router;
use flare_core::{ApiError, App, v1::bad_request};

pub fn router() -> Router<App> {
    Router::new()
        .merge(automations::router())
        .merge(events::router())
        .merge(runs::router())
}

fn refused(message: impl Into<String>) -> ApiError {
    bad_request(ApiError::validation(message))
}
