mod audit;
mod broadcasts;
mod contacts;
mod filter;
mod imports;
mod input;
mod preferences;
mod properties;
mod segments;
mod shared;
mod templates;
mod token;
mod topics;

use axum::Router;
use flare_core::{App, Job};
use std::time::Duration;

pub fn router() -> Router<App> {
    Router::new()
        .merge(broadcasts::router())
        .merge(contacts::router())
        .merge(imports::router())
        .merge(properties::router())
        .merge(segments::router())
        .merge(templates::router())
        .merge(topics::router())
}

pub fn public_router() -> Router<App> {
    preferences::router()
}

pub fn jobs(_app: &App) -> Vec<Job> {
    let broadcasts = Job::new("broadcasts", Duration::from_millis(250), |app| async move {
        broadcasts::run(&app).await
    });
    let imports = Job::new(
        "contact-imports",
        Duration::from_secs(1),
        |app| async move { imports::run(&app).await },
    );
    vec![broadcasts, imports]
}
