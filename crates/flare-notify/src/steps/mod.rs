pub mod delay;
pub mod digest;
pub mod email;
pub mod http;
pub mod in_app;
pub mod message;
pub mod throttle;

use crate::{failure::Failure, model::Controls};
use chrono::{DateTime, Months, Utc};
use serde::Deserialize;
use serde_json::Value;

const LONGEST_DAYS: i64 = 366;

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Unit {
    Seconds,
    Minutes,
    Hours,
    Days,
    Weeks,
    Months,
}

#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Span {
    amount: u32,
    unit: Unit,
}

impl Span {
    pub fn after(self, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
        let seconds = match self.unit {
            Unit::Seconds => 1,
            Unit::Minutes => 60,
            Unit::Hours => 3600,
            Unit::Days => 86_400,
            Unit::Weeks => 604_800,
            Unit::Months => {
                return now
                    .checked_add_months(Months::new(self.amount))
                    .filter(|until| within_a_year(now, *until));
            }
        };
        now.checked_add_signed(chrono::Duration::seconds(i64::from(self.amount) * seconds))
            .filter(|until| within_a_year(now, *until))
    }
}

fn within_a_year(now: DateTime<Utc>, until: DateTime<Utc>) -> bool {
    until - now <= chrono::Duration::days(LONGEST_DAYS)
}

pub fn wrong_step(message: impl Into<String>) -> Failure {
    Failure::fatal("invalid_step", message)
}

pub fn window_end(controls: &Controls, now: DateTime<Utc>) -> Result<DateTime<Utc>, Failure> {
    let given = Value::Object(controls.clone());
    Span::deserialize(&given)
        .ok()
        .and_then(|span| span.after(now))
        .ok_or_else(|| {
            wrong_step("This step needs a whole `amount` and a `unit` (seconds, minutes, hours, days, weeks or months), up to one year.")
        })
}

pub fn wants(controls: &Controls, field: &str) -> Option<String> {
    match controls.get(field)? {
        Value::String(text) if !text.trim().is_empty() => Some(text.clone()),
        Value::Number(number) => Some(number.to_string()),
        _ => None,
    }
}
