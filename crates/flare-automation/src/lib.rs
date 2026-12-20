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
mod webhook;

use axum::Router;
use flare_core::{App, Job};
use std::time::Duration;

const POLL: Duration = Duration::from_secs(1);
const RUN_JOBS: [&str; 4] = [
    "automation-runs-1",
    "automation-runs-2",
    "automation-runs-3",
    "automation-runs-4",
];

pub fn router() -> Router<App> {
    Router::new()
        .merge(events::router())
        .merge(automations::router())
        .merge(runs::router())
        .merge(simulate::router())
        .merge(stats::router())
}

pub fn public_router() -> Router<App> {
    Router::new()
}

pub fn jobs(app: &App) -> Vec<Job> {
    let ready = || app.events_ready.clone();
    let mut jobs = vec![
        Job::new(
            "automation-platform-events",
            POLL,
            dispatch::copy_platform_events,
        )
        .woken_by(ready()),
        Job::new("automation-events", POLL, dispatch::dispatch_events).woken_by(ready()),
    ];
    jobs.extend(
        RUN_JOBS
            .into_iter()
            .map(|name| Job::new(name, POLL, engine::advance_one).woken_by(ready())),
    );
    jobs
}
