use serde_json::{Number, Value};
use std::fmt::Write;

pub fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

pub fn number(value: &Number) -> String {
    let Some(value) = value.as_f64() else {
        return value.to_string();
    };
    if value == 0.0 {
        return "0".into();
    }
    if (1e-6..1e21).contains(&value.abs()) {
        return value.to_string();
    }
    let text = format!("{value:e}");
    match text.split_once('e') {
        Some((digits, power)) if !power.starts_with('-') => format!("{digits}e+{power}"),
        _ => text,
    }
}

fn rank(letter: char) -> (u32, bool) {
    const SIGNS: &str = "_-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$";
    match letter {
        _ if letter.is_whitespace() => (0, false),
        '0'..='9' => (100 + u32::from(letter), false),
        'a'..='z' => (200 + u32::from(letter), false),
        'A'..='Z' => (200 + u32::from(letter.to_ascii_lowercase()), true),
        _ => match SIGNS.find(letter) {
            Some(place) => (1 + place as u32, false),
            None => (1000 + u32::from(letter), false),
        },
    }
}

fn order(text: &str) -> (Vec<u32>, Vec<bool>) {
    text.chars().map(rank).unzip()
}

pub fn canonical(value: &Value) -> String {
    let mut text = String::new();
    write_canonical(value, &mut text);
    text
}

fn write_canonical(value: &Value, text: &mut String) {
    match value {
        Value::Number(value) => text.push_str(&number(value)),
        Value::Array(items) => {
            text.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    text.push(',');
                }
                write_canonical(item, text);
            }
            text.push(']');
        }
        Value::Object(fields) => {
            let mut fields: Vec<_> = fields.iter().collect();
            fields.sort_by_cached_key(|(name, _)| order(name));
            text.push('{');
            for (index, (name, value)) in fields.into_iter().enumerate() {
                if index > 0 {
                    text.push(',');
                }
                let _ = write!(text, "{}:", Value::from(name.as_str()));
                write_canonical(value, text);
            }
            text.push('}');
        }
        _ => {
            let _ = write!(text, "{value}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn numbers_print_like_javascript() {
        for (value, text) in [
            ("1", "1"),
            ("1.0", "1"),
            ("-0.0", "0"),
            ("1.5", "1.5"),
            ("1e20", "100000000000000000000"),
            ("1e21", "1e+21"),
            ("1.25e-7", "1.25e-7"),
            ("0.000001", "0.000001"),
            ("12345678901234567890", "12345678901234567000"),
        ] {
            assert_eq!(
                number(&serde_json::from_str(value).unwrap()),
                text,
                "{value}"
            );
        }
    }

    #[test]
    fn keys_are_sorted_like_the_typescript_ones() {
        let value = json!({"b": 1.0, "B": 2, "a_b": 3, "ab": 4, "a1": [null, "é\n"], "A": {}});
        assert_eq!(
            canonical(&value),
            "{\"A\":{},\"a_b\":3,\"a1\":[null,\"é\\n\"],\"ab\":4,\"b\":1,\"B\":2}"
        );
    }
}
