mod api_keys;
mod directory;
mod evidence;
mod guard;
mod health;
mod input;
mod onboarding;
mod organizations;
mod paging;
mod policy;
mod route_usage;
mod routes;
mod session;

use axum::Router;
use flare_core::{App, Job};
use guard::Gate;
use std::time::Duration;

pub fn router() -> Router<App> {
    Router::new()
}

pub fn public_router(app: &App) -> Router<App> {
    let recent = Router::new()
        .merge(organizations::router())
        .merge(onboarding::router())
        .merge(health::router())
        .merge(routes::router())
        .merge(policy::router())
        .merge(evidence::router())
        .merge(directory::router())
        .merge(api_keys::router())
        .merge(route_usage::router());
    guard::protect(app, session::router(), Gate::Session)
        .merge(guard::protect(app, session::proof_router(), Gate::Proof))
        .merge(guard::protect(app, recent, Gate::Recent))
}

pub fn jobs(_: &App) -> Vec<Job> {
    vec![Job::new(
        "ses-readiness",
        Duration::from_secs(60),
        evidence::refresh,
    )]
}
