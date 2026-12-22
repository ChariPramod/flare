mod actions;
mod audit;
mod automations;
mod cancel;
mod checks;
mod condition;
mod contacts;
mod dispatch;
mod duration;
mod email;
mod engine;
mod events;
mod failure;
mod flare_format;
mod graph;
mod json_logic;
pub mod publication;
mod received;
mod run;
mod runs;
mod schema;
mod scope;
mod send;
mod settings;
mod simulate;
mod stats;
mod step;
mod store;
mod uses;
mod v1;
mod webhook;

use axum::Router;
use flare_core::{App, Job};
use std::time::Duration;

const POLL: Duration = Duration::from_secs(1);

pub fn router() -> Router<App> {
    Router::new()
        .merge(events::router())
        .merge(automations::router())
        .merge(runs::router())
        .merge(simulate::router())
        .merge(stats::router())
        .merge(v1::router())
}

pub fn public_router() -> Router<App> {
    Router::new()
}

pub fn jobs(app: &App) -> Vec<Job> {
    let ready = || app.events_ready.clone();
    vec![
        Job::new(
            "automation-platform-events",
            POLL,
            dispatch::copy_platform_events,
        )
        .woken_by(ready()),
        Job::new("automation-events", POLL, dispatch::dispatch_events).woken_by(ready()),
        Job::until_stopped("automation-runs", POLL, engine::advance_runs).woken_by(ready()),
    ]
}
