use chrono::{DateTime, Duration, Utc};
use interim::{Dialect, parse_date_string};

const HORIZON_DAYS: i64 = 30;
pub const REQUIREMENT: &str = "The `scheduled_at` must be in the next 30 days, as ISO 8601 with a timezone or natural language such as `in 1 hour`.";

pub fn parse(value: &str, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    let at = read(value.trim(), now)?;
    (at > now && at <= now + Duration::days(HORIZON_DAYS)).then_some(at)
}

fn read(value: &str, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    if let Ok(date) = DateTime::parse_from_rfc3339(value) {
        return Some(date.with_timezone(&Utc));
    }
    if value.starts_with(|c: char| c.is_ascii_digit()) && value.contains('-') {
        return None;
    }
    let lower = value.to_ascii_lowercase();
    let phrase = lower.strip_prefix("in ").unwrap_or(&lower);
    let phrase = phrase
        .replace(" at ", " ")
        .replace("an hour", "1 hour")
        .replace("a minute", "1 minute");
    let phrase = phrase
        .strip_prefix("a ")
        .map_or(phrase.clone(), |rest| format!("1 {rest}"));
    parse_date_string(&phrase, now, Dialect::Us).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn reads_iso_and_natural_language() {
        let now = Utc.with_ymd_and_hms(2026, 12, 16, 10, 0, 0).unwrap();
        let at = |value| parse(value, now);
        assert_eq!(at("in 1 hour"), Some(now + Duration::hours(1)));
        assert_eq!(at("in 5 min"), Some(now + Duration::minutes(5)));
        assert_eq!(at("in an hour"), Some(now + Duration::hours(1)));
        assert_eq!(
            at("tomorrow at 9am"),
            Some(Utc.with_ymd_and_hms(2026, 12, 17, 9, 0, 0).unwrap())
        );
        assert_eq!(
            at("2026-12-17T10:00:00+01:00"),
            Some(Utc.with_ymd_and_hms(2026, 12, 17, 9, 0, 0).unwrap())
        );
        for value in [
            "",
            "2026-12-17T10:00:00",
            "2026-12-01T10:00:00Z",
            "2027-12-01T10:00:00Z",
            "whenever",
            "1 hour ago",
        ] {
            assert_eq!(at(value), None, "{value}");
        }
    }
}
