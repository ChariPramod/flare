mod audience;
mod audit;
mod content;
mod engine;
mod execution;
mod failure;
mod inbox;
mod integrations;
mod logic;
mod model;
mod named;
mod people;
mod preferences;
mod providers;
mod publication;
mod render;
mod runs;
mod scope;
mod simulate;
mod steps;
mod subscribers;
mod topics;
mod trigger;
mod v1;
mod workflows;

pub use crate::content::{BASE_LOCALE, Entries, compile, dictionary};
pub use crate::inbox::cors as inbox_cors;
pub use crate::model::Workflow;
pub use crate::runs::{RETRY_DAYS, requeue as requeue_run};
use crate::steps::throttle;
use axum::Router;
use flare_core::{App, Job, config::Config};
use std::time::Duration;

const ENDED_WINDOWS: Duration = Duration::from_secs(600);

pub fn is_native(config: &Config) -> bool {
    config
        .env
        .get("FLARE_NOTIFY_ENGINE")
        .is_none_or(|engine| engine != "novu")
}

pub fn router(config: &Config) -> Router<App> {
    if !is_native(config) {
        return Router::new();
    }
    Router::new()
        .merge(v1::router())
        .merge(runs::router())
        .merge(people::router())
        .merge(topics::router())
        .merge(integrations::router())
        .merge(simulate::router())
}

pub fn public_router(config: &Config) -> Router<App> {
    if !is_native(config) {
        return Router::new();
    }
    inbox::router()
}

pub fn jobs(app: &App) -> Vec<Job> {
    if !is_native(&app.config) {
        return Vec::new();
    }
    let ready = || app.events_ready.clone();
    vec![
        Job::until_stopped("workflow-runs", engine::POLL, engine::advance_executions)
            .woken_by(ready()),
        Job::new("publications", engine::POLL, publication::advance).woken_by(ready()),
        Job::new("ended-throttles", ENDED_WINDOWS, throttle::forget_ended),
    ]
}
