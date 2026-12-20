mod api_keys;
mod audit;
mod domains;
mod emails;
mod input;
mod inspect;
mod links;
mod settings;
mod simulation;
mod suppressions;
mod test_inbox;

use axum::Router;
use flare_core::{App, Job};
use std::time::Duration;

pub fn router() -> Router<App> {
    Router::new()
        .merge(emails::router())
        .merge(domains::router())
        .merge(api_keys::router())
        .merge(suppressions::router())
        .merge(settings::router())
        .merge(test_inbox::router())
}

pub fn public_router() -> Router<App> {
    emails::public_router()
}

pub fn jobs(_app: &App) -> Vec<Job> {
    vec![
        Job::new(
            "revoke-expired-keys",
            Duration::from_secs(30),
            api_keys::revoke_expired,
        ),
        Job::new(
            "check-domains",
            Duration::from_secs(5),
            domains::check_due,
        ),
    ]
}
