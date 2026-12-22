mod domains;
mod emails;
mod policy;
mod suppressions;

use axum::Router;
use flare_core::App;
use serde::{Deserialize, Deserializer};

pub fn router() -> Router<App> {
    Router::new()
        .merge(domains::router())
        .merge(emails::router())
        .merge(policy::router())
        .merge(suppressions::router())
}

fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}
