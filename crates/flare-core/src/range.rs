use crate::error::{ApiError, Result};
use chrono::{DateTime, Duration, NaiveDate, Utc};

pub fn invalid(field: &str) -> ApiError {
    ApiError::validation(format!(
        "The `{field}` must be an ISO 8601 date or datetime."
    ))
    .hint("Use `2026-07-01` or `2026-07-01T09:30:00Z`.")
}

pub fn instant(field: &str, value: &str) -> Result<DateTime<Utc>> {
    if let Ok(at) = DateTime::parse_from_rfc3339(&value.replace(' ', "+")) {
        return Ok(at.to_utc());
    }
    let date: NaiveDate = value.parse().map_err(|_| invalid(field))?;
    Ok(date.and_time(chrono::NaiveTime::MIN).and_utc())
}

type Bounds = (Option<DateTime<Utc>>, Option<DateTime<Utc>>);

pub fn window(from: Option<&str>, to: Option<&str>) -> Result<Bounds> {
    let from = from.map(|value| instant("from", value)).transpose()?;
    let to = to
        .map(|value| {
            let at = instant("to", value)?;
            let whole_day = value.parse::<NaiveDate>().is_ok();
            Ok::<_, ApiError>(if whole_day {
                at + Duration::days(1)
            } else {
                at
            })
        })
        .transpose()?;
    if let (Some(from), Some(to)) = (from, to)
        && from >= to
    {
        return Err(ApiError::validation("The `from` must be before `to`."));
    }
    Ok((from, to))
}
