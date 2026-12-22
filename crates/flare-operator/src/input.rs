use axum::{
    extract::{FromRequestParts, Path},
    http::request::Parts,
};
use flare_core::{ApiError, Result};
use flare_identity::input::{self, bad, length};
use serde::{Deserialize, Deserializer, de::DeserializeOwned};
use std::ops::RangeInclusive;

const REASON: RangeInclusive<usize> = 10..=2000;
const EMAIL: RangeInclusive<usize> = 1..=254;

pub struct Place<T>(pub T);

impl<S: Send + Sync, T: DeserializeOwned + Send> FromRequestParts<S> for Place<T> {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self> {
        Path::<T>::from_request_parts(parts, state)
            .await
            .map(|Path(value)| Self(value))
            .map_err(|_| bad("The address of this request has an invalid id or revision."))
    }
}

pub fn trimmed(field: &str, value: &str, allowed: RangeInclusive<usize>) -> Result<String> {
    let value = value.trim();
    length(field, value, allowed)?;
    Ok(value.to_owned())
}

pub fn reason(value: &str) -> Result<String> {
    trimmed("reason", value, REASON)
}

pub fn email(field: &str, value: &str) -> Result<String> {
    input::email(&trimmed(field, value, EMAIL)?)
}

pub fn revision(value: i32) -> Result<i32> {
    match value {
        0.. => Ok(value),
        _ => Err(bad("The `expected_revision` must be 0 or more.")),
    }
}

pub fn within<T: PartialOrd + Copy + std::fmt::Display>(
    field: &str,
    value: Option<T>,
    allowed: RangeInclusive<T>,
) -> Result<()> {
    match value {
        Some(value) if !allowed.contains(&value) => Err(bad(format!(
            "The `{field}` must be between {} and {}.",
            allowed.start(),
            allowed.end()
        ))),
        _ => Ok(()),
    }
}

pub fn required<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::deserialize(deserializer)
}
