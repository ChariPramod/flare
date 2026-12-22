mod activity;
mod audit;
mod authors;
mod batch;
mod broadcasts;
mod bulk;
mod contacts;
mod erase;
mod export;
mod filter;
mod growth;
mod images;
mod imports;
mod input;
mod layouts;
mod members;
mod preferences;
mod properties;
mod search;
mod segments;
mod shared;
mod templates;
mod token;
mod topics;
mod translations;
mod v1;

pub use members::{count_members, count_opted_in, segments_of};

use axum::Router;
use flare_core::{App, Job};
use std::time::Duration;

pub fn router() -> Router<App> {
    Router::new()
        .merge(activity::router())
        .merge(batch::router())
        .merge(broadcasts::router())
        .merge(bulk::router())
        .merge(contacts::router())
        .merge(erase::router())
        .merge(export::router())
        .merge(growth::router())
        .merge(images::router())
        .merge(imports::router())
        .merge(layouts::router())
        .merge(properties::router())
        .merge(segments::router())
        .merge(templates::router())
        .merge(topics::router())
        .merge(translations::router())
        .merge(v1::router())
}

pub fn public_router() -> Router<App> {
    preferences::router().merge(images::public_router())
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
