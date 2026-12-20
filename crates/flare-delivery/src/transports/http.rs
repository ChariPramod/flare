use super::{Envelope, Report};
use chrono::{DateTime, Utc};
use flare_mail::smtp::Verdict;
use reqwest::{StatusCode, header};
use serde_json::{Value, json};

const MAX_RETRY_AFTER: i64 = 86_400;
const MAX_ERROR_BODY: usize = 64 * 1024;

pub struct Answer {
    pub status: StatusCode,
    pub retry_after: Option<u64>,
    pub body: Value,
}

pub async fn exchange(request: reqwest::RequestBuilder) -> Result<Answer, (Verdict, String)> {
    let response = request.send().await.map_err(|error| {
        if error.is_connect() {
            (
                Verdict::Transient,
                "The provider could not be reached.".to_owned(),
            )
        } else {
            (
                Verdict::Ambiguous,
                "The connection was lost before the provider answered.".to_owned(),
            )
        }
    })?;
    let status = response.status();
    let retry_after = response
        .headers()
        .get(header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| retry_after_seconds(value, Utc::now()));
    let body = response.bytes().await.unwrap_or_default();
    let body = if body.len() <= MAX_ERROR_BODY {
        serde_json::from_slice(&body).unwrap_or_default()
    } else {
        Value::Null
    };
    Ok(Answer {
        status,
        retry_after,
        body,
    })
}

pub fn retry_after_seconds(value: &str, now: DateTime<Utc>) -> Option<u64> {
    let seconds = value.trim().parse::<i64>().ok().or_else(|| {
        DateTime::parse_from_rfc2822(value.trim())
            .ok()
            .map(|at| (at.with_timezone(&Utc) - now).num_seconds())
    })?;
    u64::try_from(seconds.clamp(0, MAX_RETRY_AFTER)).ok()
}

pub fn verdict(status: StatusCode, throttled: bool) -> Verdict {
    match status.as_u16() {
        _ if throttled => Verdict::Transient,
        200..=299 => Verdict::Accepted,
        401 | 403 | 429 => Verdict::Transient,
        408 | 409 => Verdict::Ambiguous,
        400..=499 => Verdict::Permanent,
        _ => Verdict::Ambiguous,
    }
}

pub fn refused(envelope: &Envelope<'_>, answer: &Answer, verdict: Verdict, reply: &str) -> Report {
    Report {
        diagnostics: json!({"http_status": answer.status.as_u16()}),
        retry_after: answer.retry_after,
        ..Report::uniform(envelope.to, verdict, reply)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_definite_refusals_are_retried() {
        let of = |status: u16| verdict(StatusCode::from_u16(status).unwrap(), false);
        assert_eq!(of(200), Verdict::Accepted);
        assert_eq!(of(429), Verdict::Transient);
        assert_eq!(of(403), Verdict::Transient);
        assert_eq!(of(422), Verdict::Permanent);
        for uncertain in [302, 408, 409, 500, 502, 504] {
            assert_eq!(of(uncertain), Verdict::Ambiguous, "{uncertain}");
        }
        assert_eq!(verdict(StatusCode::BAD_REQUEST, true), Verdict::Transient);
    }

    #[test]
    fn retry_after_accepts_seconds_and_dates() {
        let now = DateTime::from_timestamp(1_800_000_000, 0).unwrap();
        let date = (now + chrono::Duration::seconds(90)).to_rfc2822();
        assert_eq!(retry_after_seconds("120", now), Some(120));
        assert_eq!(retry_after_seconds(&date, now), Some(90));
        assert_eq!(retry_after_seconds("999999999", now), Some(86_400));
        assert_eq!(retry_after_seconds("soon", now), None);
    }
}
