mod broadcasts;
mod contacts;
pub mod content;
mod imports;
mod lists;
mod plain;
mod preflight;
mod properties;
mod segments;
mod templates;
mod topics;

use crate::input;
use axum::Router;
use flare_core::{ApiError, App, Result, v1::bad_request};
use serde::Serialize;
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new()
        .merge(broadcasts::router())
        .merge(contacts::router())
        .merge(content::router())
        .merge(imports::router())
        .merge(lists::router())
        .merge(properties::router())
        .merge(segments::router())
        .merge(templates::router())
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

fn refuse<T>(message: impl Into<String>) -> Result<T> {
    Err(bad_request(ApiError::validation(message)))
}

fn is_identifier(text: &str) -> bool {
    (2..=100).contains(&text.len())
        && text.starts_with(|c: char| c.is_ascii_lowercase())
        && text
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || b"_-".contains(&byte))
}
