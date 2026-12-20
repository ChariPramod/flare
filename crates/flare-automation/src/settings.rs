use crate::{duration, schema::check_event_name};
use chrono::{DateTime, Days, NaiveTime, TimeDelta, Utc};
use chrono_tz::Tz;
use flare_core::{ApiError, Result};
use serde::{Deserialize, Serialize};

const MAX_EVENTS: usize = 20;

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    #[serde(default)]
    pub re_entry: ReEntry,
    #[serde(default)]
    pub quiet_hours: Option<QuietHours>,
    #[serde(default)]
    pub goal_events: Vec<String>,
    #[serde(default)]
    pub exit_events: Vec<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ReEntry {
    #[serde(default)]
    pub rule: ReEntryRule,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interval: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ReEntryRule {
    #[default]
    Always,
    Once,
    OncePerInterval,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct QuietHours {
    #[serde(with = "clock")]
    pub start: NaiveTime,
    #[serde(with = "clock")]
    pub end: NaiveTime,
    pub time_zone: Tz,
}

mod clock {
    use chrono::NaiveTime;
    use serde::{Deserialize, Deserializer, Serializer, de::Error};

    const FORMAT: &str = "%H:%M";

    pub fn serialize<S: Serializer>(time: &NaiveTime, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(&time.format(FORMAT))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<NaiveTime, D::Error> {
        let text = String::deserialize(deserializer)?;
        NaiveTime::parse_from_str(&text, FORMAT)
            .map_err(|_| D::Error::custom("expected a time such as 22:00"))
    }
}

impl Settings {
    pub fn check(&self) -> Result<()> {
        match (self.re_entry.rule, &self.re_entry.interval) {
            (ReEntryRule::OncePerInterval, interval) => {
                let valid = interval.as_deref().and_then(duration::parse);
                if valid.is_none_or(|seconds| seconds > duration::YEAR) {
                    return Err(ApiError::validation(
                        "`settings.re_entry.interval` must be a duration of at most 365 days, such as `7 days`.",
                    ));
                }
            }
            (_, Some(_)) => {
                return Err(ApiError::validation(
                    "`settings.re_entry.interval` is only allowed with the rule `once_per_interval`.",
                ));
            }
            (_, None) => {}
        }
        if self
            .quiet_hours
            .as_ref()
            .is_some_and(|quiet| quiet.start == quiet.end)
        {
            return Err(ApiError::validation(
                "`settings.quiet_hours` must start and end at different times.",
            ));
        }
        for (field, events) in [
            ("goal_events", &self.goal_events),
            ("exit_events", &self.exit_events),
        ] {
            if events.len() > MAX_EVENTS {
                return Err(ApiError::validation(format!(
                    "`settings.{field}` can have at most {MAX_EVENTS} events."
                )));
            }
            for event in events {
                check_event_name(event).map_err(|error| {
                    ApiError::validation(format!("`settings.{field}`: {error}"))
                })?;
            }
        }
        Ok(())
    }
}

impl QuietHours {
    pub fn ends_at(&self, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
        let local = now.with_timezone(&self.time_zone);
        let (day, time) = (local.date_naive(), local.time());
        let overnight = self.start > self.end;
        let quiet = if overnight {
            time >= self.start || time < self.end
        } else {
            time >= self.start && time < self.end
        };
        if !quiet {
            return None;
        }
        let day = if overnight && time >= self.start {
            day.checked_add_days(Days::new(1))?
        } else {
            day
        };
        (0..4)
            .map(|skipped| day.and_time(self.end) + TimeDelta::minutes(30 * skipped))
            .flat_map(|end| {
                let found = end.and_local_timezone(self.time_zone);
                [found.earliest(), found.latest()]
            })
            .flatten()
            .map(|end| end.to_utc())
            .find(|end| *end > now)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn quiet(start: &str, end: &str, zone: &str) -> QuietHours {
        serde_json::from_value(json!({"start": start, "end": end, "time_zone": zone})).unwrap()
    }

    fn at(text: &str) -> DateTime<Utc> {
        text.parse().unwrap()
    }

    #[test]
    fn quiet_hours_end_at_the_next_local_opening() {
        let night = quiet("22:00", "08:00", "America/New_York");
        assert_eq!(night.ends_at(at("2026-01-10T17:00:00Z")), None);
        assert_eq!(
            night.ends_at(at("2026-01-11T04:30:00Z")),
            Some(at("2026-01-11T13:00:00Z"))
        );
        assert_eq!(
            night.ends_at(at("2026-01-11T06:00:00Z")),
            Some(at("2026-01-11T13:00:00Z"))
        );
        assert_eq!(night.ends_at(at("2026-01-11T13:00:00Z")), None);
        let lunch = quiet("12:00", "14:00", "Africa/Abidjan");
        assert_eq!(
            lunch.ends_at(at("2026-01-11T12:00:00Z")),
            Some(at("2026-01-11T14:00:00Z"))
        );
        assert_eq!(lunch.ends_at(at("2026-01-11T11:59:00Z")), None);
    }

    #[test]
    fn clock_changes_do_not_trap_a_run() {
        let skipped = quiet("22:00", "02:30", "America/New_York");
        assert_eq!(
            skipped.ends_at(at("2026-03-08T05:00:00Z")),
            Some(at("2026-03-08T07:00:00Z"))
        );
        let repeated = quiet("22:00", "01:30", "America/New_York");
        assert_eq!(
            repeated.ends_at(at("2026-11-01T06:10:00Z")),
            Some(at("2026-11-01T06:30:00Z"))
        );
    }

    #[test]
    fn settings_are_checked() {
        let check = |value| {
            serde_json::from_value::<Settings>(value)
                .map_err(|e| e.to_string())
                .and_then(|settings| settings.check().map_err(|e| e.message))
        };
        check(json!({})).unwrap();
        check(json!({"re_entry": {"rule": "once_per_interval", "interval": "7 days"}, "goal_events": ["order.paid"]})).unwrap();
        for bad in [
            json!({"re_entry": {"rule": "once_per_interval"}}),
            json!({"re_entry": {"rule": "once", "interval": "1 day"}}),
            json!({"quiet_hours": {"start": "22:00", "end": "22:00", "time_zone": "UTC"}}),
            json!({"quiet_hours": {"start": "25:00", "end": "22:00", "time_zone": "UTC"}}),
            json!({"quiet_hours": {"start": "21:00", "end": "22:00", "time_zone": "Mars/Base"}}),
            json!({"exit_events": [""]}),
            json!({"unknown": 1}),
        ] {
            assert!(check(bad.clone()).is_err(), "{bad}");
        }
    }
}
