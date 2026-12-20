mod accept;
mod authentication;
mod limits;
mod message;
pub mod receive;
mod reply_text;
mod resolver;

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
