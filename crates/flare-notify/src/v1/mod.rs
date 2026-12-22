mod activity;
mod events;
mod integrations;
mod publication;
mod subscribers;
mod topics;
mod workflows;

use crate::model::{Check, within};
use axum::{
    Router,
    extract::{FromRequestParts, Path},
    http::{StatusCode, request::Parts},
};
use flare_core::{
    ApiError, App, Result,
    v1::{Numbered, NumberedQuery},
};
use serde::Deserialize;

pub fn router() -> Router<App> {
    Router::new()
        .merge(activity::router())
        .merge(events::router())
        .merge(integrations::router())
        .merge(publication::router())
        .merge(subscribers::router())
        .merge(topics::router())
        .merge(workflows::router())
}

fn refused(message: impl Into<String>) -> ApiError {
    ApiError::new(StatusCode::BAD_REQUEST, "validation_error", message)
}

fn valid(check: Check) -> Result<()> {
    check.map_err(refused)
}

struct Key(String);

impl<S: Send + Sync> FromRequestParts<S> for Key {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self> {
        let Path(key) = Path::<String>::from_request_parts(parts, state)
            .await
            .map_err(|error| refused(error.body_text()))?;
        valid(within("id", &key, 1, 128))?;
        Ok(Self(key))
    }
}

#[derive(Deserialize)]
struct Search {
    page: Option<i64>,
    limit: Option<i64>,
    #[serde(default)]
    q: String,
}

impl Search {
    fn numbered(&self) -> Result<Numbered> {
        valid(within("q", &self.q, 0, 100))?;
        Numbered::try_from(NumberedQuery {
            page: self.page,
            limit: self.limit,
        })
    }
}
