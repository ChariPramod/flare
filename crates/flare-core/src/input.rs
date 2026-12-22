use crate::{ApiError, Result as Answer};
use chrono::Duration;
use serde::{Deserialize, Deserializer};

pub fn nullable<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::deserialize(deserializer).map(Some)
}

pub fn given<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

pub fn included<'a>(value: Option<&'a str>, known: &[&str]) -> Answer<Vec<&'a str>> {
    let names: Vec<&str> = value
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .collect();
    match names.iter().find(|name| !known.contains(name)) {
        None => Ok(names),
        Some(name) => Err(ApiError::validation(format!(
            "The `include` does not know {name:?}. It can hold: {}.",
            known.join(", ")
        ))),
    }
}

pub fn pattern(value: &str) -> String {
    let escaped = value
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{escaped}%")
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn patterns_match_literally() {
        assert_eq!(pattern(r"50%_\"), r"%50\%\_\\%");
    }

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
}
