mod audit;
mod deliver;
mod events;
mod fanout;
mod fields;
mod logs;
mod prometheus;
mod range;
mod request_log;
mod samples;
mod stream;
mod webhook_events;
mod webhooks;

pub use request_log::{flush_request_logs, log_requests};

use axum::Router;
use flare_core::{App, Job};

pub fn router() -> Router<App> {
    webhooks::router()
        .merge(webhook_events::router())
        .merge(logs::router())
        .merge(stream::router())
}

pub fn public_router() -> Router<App> {
    prometheus::router()
}

pub fn jobs(app: &App) -> Vec<Job> {
    deliver::jobs(app)
}
