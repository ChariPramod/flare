const DAY: i64 = 86_400;
pub const YEAR: i64 = 365 * DAY;

fn unit(name: &str) -> Option<i64> {
    Some(match name {
        "s" | "sec" | "secs" | "second" | "seconds" => 1,
        "m" | "min" | "mins" | "minute" | "minutes" => 60,
        "h" | "hr" | "hrs" | "hour" | "hours" => 3600,
        "d" | "day" | "days" => DAY,
        "w" | "week" | "weeks" => 7 * DAY,
        "month" | "months" => 30 * DAY,
        _ => return None,
    })
}

fn split(text: &str, belongs: fn(&char) -> bool) -> (&str, &str) {
    let end = text.find(|c| !belongs(&c)).unwrap_or(text.len());
    (&text[..end], text[end..].trim_start())
}

pub fn parse(text: &str) -> Option<i64> {
    let text = text.trim().to_ascii_lowercase().replace(',', " ");
    let mut rest = text.as_str();
    let mut total = 0_i64;
    while !rest.is_empty() {
        let (digits, tail) = split(rest, char::is_ascii_digit);
        let (amount, tail) = match digits {
            "" => (
                1,
                rest.strip_prefix("an ")
                    .or_else(|| rest.strip_prefix("a "))?,
            ),
            digits => (digits.parse::<i64>().ok()?, tail),
        };
        let (name, tail) = split(tail.trim_start(), char::is_ascii_alphabetic);
        total = total.checked_add(amount.checked_mul(unit(name)?)?)?;
        rest = tail.strip_prefix("and ").unwrap_or(tail).trim_start();
    }
    (total > 0).then_some(total)
}

pub fn format(seconds: i64) -> String {
    let (size, name) = [(DAY, "day"), (3600, "hour"), (60, "minute"), (1, "second")]
        .into_iter()
        .find(|(size, _)| seconds % size == 0)
        .unwrap_or((1, "second"));
    let amount = seconds / size;
    let plural = if amount == 1 { "" } else { "s" };
    format!("{amount} {name}{plural}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_natural_durations_and_writes_them_back() {
        for (text, seconds) in [
            ("30 minutes", 1800),
            ("1 hour", 3600),
            ("an hour", 3600),
            ("1 day and 12 hours", 129_600),
            ("2 Weeks", 1_209_600),
            ("3 months", 7_776_000),
            ("90s", 90),
        ] {
            assert_eq!(parse(text), Some(seconds), "{text}");
        }
        for text in ["", "soon", "0 minutes", "3", "-1 day", "1 fortnight", "a"] {
            assert_eq!(parse(text), None, "{text}");
        }
        for seconds in [1, 90, 3600, 86_400, 1_209_600] {
            assert_eq!(parse(&format(seconds)), Some(seconds));
        }
        assert_eq!(format(86_400), "1 day");
    }
}
