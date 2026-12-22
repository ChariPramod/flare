mod actors;
mod alert_test;
mod alerting;
mod alerts;
mod audit;
mod deliver;
mod deliverability;
mod destinations;
mod events;
mod fanout;
mod fields;
mod headers;
mod heatmap;
mod history;
mod insights;
mod log_errors;
mod log_replay;
mod logs;
mod metrics;
mod mistakes;
mod operational;
mod privacy;
mod prometheus;
mod request_log;
mod retention;
mod samples;
mod scope;
mod stream;
mod usage;
mod v1;
mod webhook_events;
mod webhooks;

pub use log_replay::Replay;
pub use prometheus::worker_router;
pub use request_log::{flush_request_logs, log_requests};

use axum::Router;
use flare_core::{App, Job, range};

pub fn router() -> Router<App> {
    webhooks::router()
        .merge(webhook_events::router())
        .merge(logs::router())
        .merge(log_errors::router())
        .merge(log_replay::router())
        .merge(stream::router())
        .merge(metrics::router())
        .merge(insights::router())
        .merge(heatmap::router())
        .merge(destinations::router())
        .merge(usage::router())
        .merge(deliverability::router())
        .merge(alerts::router())
        .merge(alert_test::router())
        .merge(v1::router())
}

pub fn public_router() -> Router<App> {
    prometheus::router()
}

pub fn jobs(app: &App) -> Vec<Job> {
    [
        deliver::jobs(app),
        alerting::jobs(),
        vec![retention::job(), history::job()],
    ]
    .concat()
}
