use chrono::{DateTime, Datelike, Days, Duration, Months, NaiveDate, NaiveTime, Utc, Weekday};
use chrono_tz::{America, Asia, Australia, Etc, Tz};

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
    let spaced = value.replace(',', " ");
    let mut original: Vec<&str> = spaced.split_whitespace().collect();
    let zone = match original.last().and_then(|word| zone(word)) {
        Some(zone) => {
            original.pop();
            zone
        }
        None => Tz::UTC,
    };
    let lower: Vec<String> = original
        .iter()
        .map(|word| word.to_ascii_lowercase())
        .collect();
    let words: Vec<&str> = lower.iter().map(String::as_str).collect();
    let (wait, rest) = waiting(&words).unwrap_or((Duration::zero(), &words));
    let local = now.with_timezone(&zone);
    if rest.is_empty() {
        return now.checked_add_signed(wait);
    }
    let mut moment = Moment::new(local.date_naive());
    if !wait.is_zero() {
        if wait.num_seconds() % Duration::days(1).num_seconds() != 0 || rest[0] != "at" {
            return None;
        }
        moment.day = Some(Day::Exact(local.date_naive().checked_add_signed(wait)?));
    }
    moment.read(rest)?;
    let (date, time) = moment.resolve(local.time())?;
    let at = date.and_time(time).and_local_timezone(zone).earliest()?;
    Some(at.with_timezone(&Utc))
}

fn zone(word: &str) -> Option<Tz> {
    Some(match word.to_ascii_lowercase().as_str() {
        "utc" | "gmt" | "z" | "wet" => Tz::UTC,
        "et" => America::New_York,
        "ct" => America::Chicago,
        "mt" => America::Denver,
        "pt" => America::Los_Angeles,
        "edt" => Etc::GMTPlus4,
        "est" | "cdt" => Etc::GMTPlus5,
        "cst" | "mdt" => Etc::GMTPlus6,
        "mst" | "pdt" => Etc::GMTPlus7,
        "pst" => Etc::GMTPlus8,
        "bst" | "cet" | "wat" => Etc::GMTMinus1,
        "cest" | "eet" | "cat" | "sast" => Etc::GMTMinus2,
        "eest" | "eat" | "msk" => Etc::GMTMinus3,
        "sgt" => Asia::Singapore,
        "jst" => Asia::Tokyo,
        "aest" => Australia::Brisbane,
        "aedt" => Etc::GMTMinus11,
        _ if word.contains('/') => word.parse().ok()?,
        _ => return None,
    })
}

fn number(word: &str) -> Option<i64> {
    const NAMES: [&str; 13] = [
        "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
        "eleven", "twelve",
    ];
    match word {
        "a" | "an" => Some(1),
        _ => NAMES
            .iter()
            .position(|name| *name == word)
            .and_then(|index| i64::try_from(index).ok())
            .or_else(|| word.parse::<u32>().ok().map(i64::from)),
    }
}

fn unit(word: &str) -> Option<i64> {
    Some(match word {
        "s" | "sec" | "secs" | "second" | "seconds" => 1,
        "m" | "min" | "mins" | "minute" | "minutes" => 60,
        "h" | "hr" | "hrs" | "hour" | "hours" => 3_600,
        "d" | "day" | "days" => 86_400,
        "w" | "wk" | "wks" | "week" | "weeks" => 604_800,
        _ => return None,
    })
}

fn amount<'a, 'b>(words: &'b [&'a str]) -> Option<(i64, &'b [&'a str])> {
    let (first, rest) = words.split_first()?;
    if *first == "half" {
        let rest = rest
            .strip_prefix(&["an"])
            .or(rest.strip_prefix(&["a"]))
            .unwrap_or(rest);
        let (name, rest) = rest.split_first()?;
        return Some((unit(name)? / 2, rest));
    }
    let digits = first.find(|letter: char| !letter.is_ascii_digit());
    if let Some(end) = digits.filter(|end| *end > 0) {
        let (count, name) = first.split_at(end);
        return Some((number(count)?.checked_mul(unit(name)?)?, rest));
    }
    let count = number(first)?;
    let (name, rest) = rest.split_first()?;
    Some((count.checked_mul(unit(name)?)?, rest))
}

fn waiting<'a, 'b>(words: &'b [&'a str]) -> Option<(Duration, &'b [&'a str])> {
    let mut rest = words.strip_prefix(&["in"]).unwrap_or(words);
    let mut seconds: i64 = 0;
    let mut found = false;
    while let Some((more, after)) = amount(rest) {
        seconds = seconds.checked_add(more)?;
        rest = after.strip_prefix(&["and"]).unwrap_or(after);
        found = true;
    }
    let rest = rest
        .strip_prefix(&["from", "now"])
        .or(rest.strip_prefix(&["later"]))
        .unwrap_or(rest);
    let wait = Duration::try_seconds(seconds)?;
    (found && seconds > 0).then_some((wait, rest))
}

enum Day {
    Exact(NaiveDate),
    Weekday { day: Weekday, skip_today: bool },
}

struct Moment {
    today: NaiveDate,
    day: Option<Day>,
    time: Option<NaiveTime>,
}

impl Moment {
    fn new(today: NaiveDate) -> Self {
        Self {
            today,
            day: None,
            time: None,
        }
    }

    fn read(&mut self, words: &[&str]) -> Option<()> {
        let mut rest = words;
        let mut next = false;
        while let Some((word, after)) = rest.split_first() {
            rest = after;
            if matches!(*word, "at" | "on" | "this" | "the") {
                continue;
            }
            if *word == "next" {
                next = true;
                continue;
            }
            if let Some((time, after)) = clock(word, rest) {
                rest = after;
                set(&mut self.time, time)?;
            } else if let Some((date, after)) = self.calendar(word, rest) {
                rest = after;
                set(&mut self.day, Day::Exact(date))?;
            } else {
                let day = match *word {
                    "today" | "tonight" => Day::Exact(self.today),
                    "tomorrow" => Day::Exact(self.today + Days::new(1)),
                    "week" if next => Day::Exact(self.today + Days::new(7)),
                    _ => Day::Weekday {
                        day: word.parse().ok()?,
                        skip_today: next,
                    },
                };
                set(&mut self.day, day)?;
                next = false;
            }
        }
        (!next).then_some(())
    }

    fn calendar<'a, 'b>(
        &self,
        word: &str,
        rest: &'b [&'a str],
    ) -> Option<(NaiveDate, &'b [&'a str])> {
        let (second, mut rest) = rest.split_first()?;
        let (month, day) = match month(word) {
            Some(month) => (month, day_of_month(second)?),
            None => (month(second)?, day_of_month(word)?),
        };
        let year = rest
            .first()
            .filter(|word| word.len() == 4)
            .and_then(|word| word.parse().ok());
        if let Some(year) = year {
            rest = &rest[1..];
            return Some((NaiveDate::from_ymd_opt(year, month, day)?, rest));
        }
        let date = NaiveDate::from_ymd_opt(self.today.year(), month, day)?;
        let date = if date < self.today {
            date.checked_add_months(Months::new(12))?
        } else {
            date
        };
        Some((date, rest))
    }

    fn resolve(self, current: NaiveTime) -> Option<(NaiveDate, NaiveTime)> {
        let time = self.time.unwrap_or(current);
        let passed = time <= current;
        let date = match self.day {
            Some(Day::Exact(date)) => date,
            Some(Day::Weekday { day, skip_today }) => {
                let ahead = self.today.weekday().days_since(day);
                let ahead = (7 - u64::from(ahead)) % 7;
                let full_week = ahead == 0 && (skip_today || passed);
                self.today + Days::new(if full_week { 7 } else { ahead })
            }
            None => self.today + Days::new(u64::from(passed)),
        };
        Some((date, time))
    }
}

fn set<T>(slot: &mut Option<T>, value: T) -> Option<()> {
    slot.replace(value).is_none().then_some(())
}

fn month(word: &str) -> Option<u32> {
    let month = word.trim_end_matches('.').parse::<chrono::Month>().ok()?;
    Some(month.number_from_month())
}

fn day_of_month(word: &str) -> Option<u32> {
    ["st", "nd", "rd", "th"]
        .iter()
        .find_map(|suffix| word.strip_suffix(suffix))
        .unwrap_or(word)
        .parse()
        .ok()
}

fn clock<'a, 'b>(word: &str, rest: &'b [&'a str]) -> Option<(NaiveTime, &'b [&'a str])> {
    match word {
        "noon" => return Some((NaiveTime::from_hms_opt(12, 0, 0)?, rest)),
        "midnight" => return Some((NaiveTime::MIN, rest)),
        _ => {}
    }
    let half = |word: &str| match word {
        "am" | "a.m." => Some(0),
        "pm" | "p.m." => Some(12),
        _ => None,
    };
    let end = word
        .find(|letter: char| !letter.is_ascii_digit() && letter != ':')
        .unwrap_or(word.len());
    let (digits, suffix) = word.split_at(end);
    let (offset, rest) = if suffix.is_empty() {
        match rest.first().and_then(|word| half(word)) {
            Some(offset) => (Some(offset), &rest[1..]),
            None => (None, rest),
        }
    } else {
        (Some(half(suffix)?), rest)
    };
    let (hour, minute) = match digits.split_once(':') {
        Some((hour, minute)) if minute.len() == 2 => (hour, minute.parse().ok()?),
        Some(_) => return None,
        None => (digits, 0),
    };
    let hour: u32 = hour.parse().ok()?;
    let hour = match offset {
        Some(offset) if (1..=12).contains(&hour) => hour % 12 + offset,
        None if digits.contains(':') => hour,
        _ => return None,
    };
    Some((NaiveTime::from_hms_opt(hour, minute, 0)?, rest))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn wednesday() -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 12, 16, 10, 0, 0).unwrap()
    }

    #[test]
    fn waits_are_added_to_now() {
        let now = wednesday();
        for (value, minutes) in [
            ("in 1 min", 1),
            ("in 5 min", 5),
            ("in 90 seconds", 1),
            ("in 1 hour", 60),
            ("in an hour", 60),
            ("IN 1 HR", 60),
            ("in half an hour", 30),
            ("30m", 30),
            ("in 1 hour and 30 minutes", 90),
            ("1h 15m", 75),
            ("two hours from now", 120),
            ("in 2 days", 2 * 1440),
            ("in a week", 7 * 1440),
            ("3 days later", 3 * 1440),
            ("tomorrow", 1440),
            ("next week", 7 * 1440),
        ] {
            let found = parse(value, now).unwrap_or_else(|| panic!("{value}"));
            assert_eq!((found - now).num_minutes(), minutes, "{value}");
        }
    }

    #[test]
    fn days_and_times_are_combined() {
        for (value, expected) in [
            ("tomorrow at 9am", "2026-12-17T09:00"),
            ("9am tomorrow", "2026-12-17T09:00"),
            ("tomorrow at 9:30 pm", "2026-12-17T21:30"),
            ("tomorrow 14:30", "2026-12-17T14:30"),
            ("tomorrow at noon", "2026-12-17T12:00"),
            ("in 2 days at 9am", "2026-12-18T09:00"),
            ("today at 5pm", "2026-12-16T17:00"),
            ("tonight at 8pm", "2026-12-16T20:00"),
            ("5pm", "2026-12-16T17:00"),
            ("at 9am", "2026-12-17T09:00"),
            ("midnight", "2026-12-17T00:00"),
            ("monday", "2026-12-21T10:00"),
            ("next monday at 9am", "2026-12-21T09:00"),
            ("on Friday at 5pm", "2026-12-18T17:00"),
            ("this friday at 12am", "2026-12-18T00:00"),
            ("wednesday at 5pm", "2026-12-16T17:00"),
            ("next wednesday at 5pm", "2026-12-23T17:00"),
            ("wednesday at 9am", "2026-12-23T09:00"),
            ("Dec 25 at 9am", "2026-12-25T09:00"),
            ("25 December 2026 at 09:00", "2026-12-25T09:00"),
            ("January 2nd, 8 a.m.", "2027-01-02T08:00"),
            ("2026-12-17T10:00:00+01:00", "2026-12-17T09:00"),
            ("2026-12-17 09:00:00Z", "2026-12-17T09:00"),
        ] {
            let found = parse(value, wednesday()).unwrap_or_else(|| panic!("{value}"));
            assert_eq!(
                found.format("%Y-%m-%dT%H:%M").to_string(),
                expected,
                "{value}"
            );
        }
    }

    #[test]
    fn time_zones_are_respected() {
        let summer = Utc.with_ymd_and_hms(2026, 7, 1, 2, 0, 0).unwrap();
        for (value, now, expected) in [
            ("Friday at 3pm ET", wednesday(), "2026-12-18T20:00"),
            ("friday at 3pm et", summer, "2026-07-03T19:00"),
            ("friday at 3pm EST", summer, "2026-07-03T20:00"),
            ("tomorrow at 9am PT", summer, "2026-07-01T16:00"),
            ("tomorrow at 9am Europe/Paris", summer, "2026-07-02T07:00"),
            (
                "today at 11am Africa/Abidjan",
                wednesday(),
                "2026-12-16T11:00",
            ),
            ("tomorrow at 9am UTC", wednesday(), "2026-12-17T09:00"),
        ] {
            let found = parse(value, now).unwrap_or_else(|| panic!("{value}"));
            assert_eq!(
                found.format("%Y-%m-%dT%H:%M").to_string(),
                expected,
                "{value}"
            );
        }
    }

    #[test]
    fn the_last_moment_is_thirty_days_ahead() {
        assert!(parse("2027-01-15T10:00:00.000Z", wednesday()).is_some());
        assert!(parse("2027-01-15T10:00:00.001Z", wednesday()).is_none());
    }

    #[test]
    fn anything_unclear_past_or_too_far_is_refused() {
        for value in [
            "",
            "now",
            "in 0 minutes",
            "2026-12-17",
            "2026-12-17T10:00:00",
            "2026-12-01T10:00:00Z",
            "2027-12-01T10:00:00Z",
            "whenever",
            "1 hour ago",
            "today at 9am",
            "tomorrow at 9",
            "tomorrow at 25:00",
            "tomorrow at 13pm",
            "tomorrow tomorrow",
            "friday at 3pm banana",
            "friday at 3pm Mars/Base",
            "in 31 days",
            "in 2 hours at 9am",
            "in 99999999999 weeks",
            "in 4000000000 weeks",
            "february 30",
            "next",
            "in",
        ] {
            assert_eq!(parse(value, wednesday()), None, "{value}");
        }
    }
}
