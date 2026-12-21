mod alerting;
mod alerts;
mod audit;
mod deliver;
mod deliverability;
mod events;
mod fanout;
mod fields;
mod insights;
mod logs;
mod metrics;
mod prometheus;
mod range;
mod request_log;
mod retention;
mod samples;
mod scope;
mod stream;
mod usage;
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
        .merge(metrics::router())
        .merge(insights::router())
        .merge(usage::router())
        .merge(deliverability::router())
        .merge(alerts::router())
}

pub fn public_router() -> Router<App> {
    prometheus::router()
}

pub fn jobs(app: &App) -> Vec<Job> {
    [deliver::jobs(app), alerting::jobs(), vec![retention::job()]].concat()
}
