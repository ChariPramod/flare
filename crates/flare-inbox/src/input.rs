use axum::{
    extract::{FromRequestParts, Path},
    http::request::Parts,
};
use chrono::{DateTime, NaiveDate, NaiveTime, TimeDelta, Utc};
use flare_core::{ApiError, Result};
use flare_mail::address::Mailbox;
use serde::{Deserialize, Deserializer, de::DeserializeOwned, de::Error};
use serde_json::Value;

const MAX_VALUES: usize = 20;

pub struct Segments<T>(pub T);

impl<S: Send + Sync, T: DeserializeOwned + Send> FromRequestParts<S> for Segments<T> {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self> {
        Path::<T>::from_request_parts(parts, state)
            .await
            .map(|Path(segments)| Self(segments))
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

pub fn addresses<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Vec<String>>, D::Error> {
    let values = match Value::deserialize(deserializer)? {
        Value::Null => Vec::new(),
        Value::String(value) => vec![value],
        Value::Array(values) => values
            .into_iter()
            .map(|value| match value {
                Value::String(value) => Ok(value),
                _ => Err(D::Error::custom("expected email address strings")),
            })
            .collect::<Result<_, _>>()?,
        _ => return Err(D::Error::custom("expected a string or an array of strings")),
    };
    Ok(Some(values))
}

pub fn check_addresses(field: &str, values: &[String]) -> Result<()> {
    for value in values {
        Mailbox::parse(value)
            .map_err(|error| ApiError::validation(format!("Invalid `{field}` field. {error}")))?;
    }
    Ok(())
}

pub fn list(field: &str, value: Option<&str>) -> Result<Vec<String>> {
    let values: Vec<String> = value
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .collect();
    if values.len() > MAX_VALUES {
        return Err(ApiError::validation(format!(
            "The `{field}` parameter takes at most {MAX_VALUES} values."
        )));
    }
    Ok(values)
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Period {
    pub from: Option<DateTime<Utc>>,
    pub until: Option<DateTime<Utc>>,
}

pub fn period(start: Option<&str>, end: Option<&str>) -> Result<Period> {
    let from = start
        .map(|value| moment("start_date", value, NaiveTime::MIN))
        .transpose()?;
    let last_moment = NaiveTime::MIN - TimeDelta::microseconds(1);
    let until = end
        .map(|value| moment("end_date", value, last_moment))
        .transpose()?;
    if let (Some(from), Some(until)) = (from, until)
        && until < from
    {
        return Err(ApiError::validation(
            "The `end_date` must not be before the `start_date`.",
        ));
    }
    Ok(Period { from, until })
}

fn moment(field: &str, value: &str, time: NaiveTime) -> Result<DateTime<Utc>> {
    let date = value
        .parse::<NaiveDate>()
        .map(|date| date.and_time(time).and_utc());
    date.or_else(|_| DateTime::parse_from_rfc3339(value).map(|value| value.to_utc()))
        .or_else(|_| {
            value
                .parse::<chrono::NaiveDateTime>()
                .map(|at| at.and_utc())
        })
        .map_err(|_| {
            ApiError::validation(format!(
                "The `{field}` must be a date such as `2026-09-01` or an ISO 8601 timestamp."
            ))
        })
}

pub fn like(value: &str) -> String {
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
    fn periods_cover_whole_days() {
        let period = period(Some("2026-09-01"), Some("2026-09-30")).unwrap();
        assert_eq!(
            period.from.unwrap().to_rfc3339(),
            "2026-09-01T00:00:00+00:00"
        );
        assert_eq!(
            period.until.unwrap().to_rfc3339(),
            "2026-09-30T23:59:59.999999+00:00"
        );
        assert!(super::period(Some("2026-09-02"), Some("2026-09-01")).is_err());
        assert!(super::period(Some(""), None).is_err());
        assert!(super::period(Some("2026-09-01T10:00:00+02:00"), None).is_ok());
    }
}
