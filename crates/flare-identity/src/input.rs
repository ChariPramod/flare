use axum::http::StatusCode;
use flare_core::{ApiError, Principal, Result, auth::Actor, v1::bad_request};
use regex::Regex;
use serde::{Deserialize, Deserializer};
use std::{ops::RangeInclusive, sync::LazyLock};
use uuid::Uuid;

pub const TOKEN: RangeInclusive<usize> = 32..=256;
pub const PASSWORD: RangeInclusive<usize> = 12..=256;

pub fn given<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

pub fn bad(message: impl Into<String>) -> ApiError {
    ApiError::new(StatusCode::BAD_REQUEST, "validation_error", message)
}

pub fn unauthorized(name: &'static str, message: &str) -> ApiError {
    ApiError::new(StatusCode::UNAUTHORIZED, name, message)
}

pub fn unavailable(message: &str) -> ApiError {
    ApiError {
        retry_after: Some(1),
        ..ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "service_unavailable",
            message,
        )
    }
}

pub fn length(field: &str, value: &str, allowed: RangeInclusive<usize>) -> Result<()> {
    check_length(field, value, allowed).map_err(bad_request)
}

pub fn check_length(field: &str, value: &str, allowed: RangeInclusive<usize>) -> Result<()> {
    if value.contains('\0') {
        return Err(ApiError::validation(format!(
            "The `{field}` cannot contain null characters."
        )));
    }
    if allowed.contains(&value.encode_utf16().count()) {
        return Ok(());
    }
    let (least, most) = allowed.into_inner();
    Err(ApiError::validation(format!(
        "The `{field}` must have between {least} and {most} characters."
    )))
}

pub fn email(value: &str) -> Result<String> {
    static SHAPE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^[a-z0-9_'+\-.]*[a-z0-9_+\-]@([a-z0-9][a-z0-9\-]*\.)+[a-z]{2,}$")
            .expect("the pattern is valid")
    });
    if value.starts_with('.') || value.contains("..") || !SHAPE.is_match(value) {
        return Err(bad(
            "The `email` must be a valid address such as `ada@example.com`.",
        ));
    }
    Ok(value.to_lowercase())
}

#[derive(Clone, Copy, Debug)]
pub struct Person {
    pub user_id: Uuid,
    pub session_id: Uuid,
}

pub fn person(principal: &Principal) -> Result<Person> {
    match principal.actor {
        Actor::Session {
            user_id,
            session_id,
        } => Ok(Person {
            user_id,
            session_id,
        }),
        Actor::ApiKey { .. } => Err(ApiError::forbidden(
            "session_required",
            "A user session is required",
        )
        .hint("API keys cannot do this. Sign in to the dashboard.")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_follow_the_rules_of_the_dashboard() {
        assert_eq!(email("Ada+x@Example.COM").unwrap(), "ada+x@example.com");
        for value in [
            "",
            "ada",
            "ada@example",
            ".ada@example.com",
            "a..da@example.com",
            "ada.@example.com",
            "Ada <ada@example.com>",
            "ada@example.com\n",
        ] {
            assert!(email(value).is_err(), "{value:?}");
        }
    }
}
