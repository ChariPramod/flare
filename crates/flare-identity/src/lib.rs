use axum::Router;
use flare_core::{App, Job};

pub fn router() -> Router<App> {
    Router::new()
}

pub fn public_router() -> Router<App> {
    Router::new()
}

pub fn jobs(_: &App) -> Vec<Job> {
    Vec::new()
}
