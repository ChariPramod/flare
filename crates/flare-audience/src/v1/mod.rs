mod contacts;
mod imports;
mod lists;
mod properties;
mod segments;
mod topics;

use crate::input;
use axum::Router;
use flare_core::{App, Result, v1::bad_request};
use serde::Serialize;
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new()
        .merge(contacts::router())
        .merge(imports::router())
        .merge(lists::router())
        .merge(properties::router())
        .merge(segments::router())
        .merge(topics::router())
}

#[derive(Serialize)]
struct Deleted {
    id: Uuid,
    deleted: bool,
}

impl Deleted {
    fn new(id: Uuid) -> Self {
        Self { id, deleted: true }
    }
}

fn name(value: &str) -> Result<String> {
    input::required_text("name", value, crate::segments::MAX_NAME).map_err(bad_request)
}
