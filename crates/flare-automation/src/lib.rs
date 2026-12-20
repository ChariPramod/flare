mod condition;
mod duration;
mod flare_format;
mod graph;
mod json_logic;
mod schema;
mod scope;
mod settings;
mod step;

use axum::Router;
use flare_core::{App, Job};

pub fn router() -> Router<App> {
    Router::new()
}

pub fn public_router() -> Router<App> {
    Router::new()
}

pub fn jobs(_app: &App) -> Vec<Job> {
    Vec::new()
}
