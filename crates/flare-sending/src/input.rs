use axum::{
    extract::{FromRequestParts, Path},
    http::request::Parts,
};
use chrono::Duration;
use flare_core::{ApiError, Result};
use serde::{Deserialize, Deserializer};
use uuid::Uuid;

pub struct Ids(pub Uuid, pub Uuid);

impl<S: Send + Sync> FromRequestParts<S> for Ids {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self> {
        Path::<(Uuid, Uuid)>::from_request_parts(parts, state)
            .await
            .map(|Path((first, second))| Self(first, second))
            .map_err(|_| ApiError::validation("Every `id` in the path must be a valid UUID."))
    }
}

pub fn nullable<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::deserialize(deserializer).map(Some)
}

pub fn duration(value: &str) -> Option<Duration> {
    let value = value.trim().to_ascii_lowercase();
    let split = value.find(|c: char| !c.is_ascii_digit())?;
    let amount: i64 = value[..split].parse().ok()?;
    let seconds = match value[split..].trim() {
        "s" | "sec" | "secs" | "second" | "seconds" => 1,
        "m" | "min" | "mins" | "minute" | "minutes" => 60,
        "h" | "hr" | "hrs" | "hour" | "hours" => 3600,
        "d" | "day" | "days" => 86_400,
        _ => return None,
    };
    Duration::try_seconds(amount.checked_mul(seconds)?)
}

pub fn pattern(value: &str) -> String {
    let escaped = value
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{escaped}%")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn durations_read_like_resend() {
        for (value, seconds) in [
            ("10m", 600),
            ("2 hours", 7200),
            ("1 day", 86_400),
            ("48h", 172_800),
            ("0s", 0),
        ] {
            assert_eq!(duration(value), Duration::try_seconds(seconds), "{value}");
        }
        for value in ["", "10", "h", "-1h", "1 week", "99999999999999999999d"] {
            assert_eq!(duration(value), None, "{value}");
        }
    }

    #[test]
    fn patterns_match_literally() {
        assert_eq!(pattern("50%_a\\"), "%50\\%\\_a\\\\%");
    }
}
