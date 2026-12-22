use flare_core::{ApiError, Result};
use regex::Regex;
use serde_json::{Map, Number, Value};
use std::{borrow::Cow, fmt::Write, sync::LazyLock};

const MAX_RENDERED: usize = 2_000_000;
const FORBIDDEN: [&str; 3] = ["constructor", "prototype", "__proto__"];
const LINK: &str = "FLARE_UNSUBSCRIBE_URL";

static TAG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\{\{\{([^{}]+)\}\}\}|\{\{([^{}]+)\}\}").expect("the pattern is valid")
});
static NAME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)*$").expect("the pattern is valid")
});
static BRACES: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[{}]{2}").expect("the pattern is valid"));

pub fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

fn trim(text: &str) -> &str {
    text.trim_matches(|c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}'))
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

fn escape(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    for letter in text.chars() {
        match letter {
            '&' => escaped.push_str("&amp;"),
            '<' => escaped.push_str("&lt;"),
            '>' => escaped.push_str("&gt;"),
            '"' => escaped.push_str("&quot;"),
            '\'' => escaped.push_str("&#39;"),
            _ => escaped.push(letter),
        }
    }
    escaped
}

fn look_up<'a>(values: &'a Map<String, Value>, name: &str) -> Option<Cow<'a, Value>> {
    let mut parts = name.split('.');
    let mut value = Cow::Borrowed(values.get(parts.next()?)?);
    for part in parts {
        value = match value {
            Cow::Borrowed(Value::Object(fields)) => Cow::Borrowed(fields.get(part)?),
            Cow::Borrowed(Value::Array(items)) if part == "length" => {
                Cow::Owned(items.len().into())
            }
            _ => return None,
        };
    }
    Some(value).filter(|value| !value.is_null())
}

fn text_of(name: &str, value: Option<&Value>) -> Result<String> {
    Ok(match value {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(value)) => number(value),
        Some(Value::Bool(value)) => value.to_string(),
        Some(Value::Array(_) | Value::Object(_)) => {
            return Err(ApiError::validation(format!(
                "Template variable {name} must be scalar"
            )));
        }
    })
}

pub fn render(source: &str, values: &Map<String, Value>, html: bool) -> Result<String> {
    let mut rendered = String::with_capacity(source.len());
    let mut done = 0;
    for tag in TAG.captures_iter(source) {
        let whole = tag.get(0).expect("the whole match exists");
        rendered.push_str(&source[done..whole.start()]);
        done = whole.end();
        let raw = tag.get(1).is_some();
        let name = tag.get(1).or(tag.get(2)).map_or("", |name| name.as_str());
        let name = trim(name);
        if !NAME.is_match(name) || name.split('.').any(|part| FORBIDDEN.contains(&part)) {
            return Err(ApiError::validation("Invalid template variable"));
        }
        if raw && name != LINK {
            return Err(ApiError::validation(
                "Only FLARE_UNSUBSCRIBE_URL supports triple braces",
            ));
        }
        let text = text_of(name, look_up(values, name).as_deref())?;
        if raw && !text.is_empty() && !text.starts_with("http://") && !text.starts_with("https://")
        {
            return Err(ApiError::validation("Unsubscribe URL must use HTTP(S)"));
        }
        if html {
            rendered.push_str(&escape(&text));
        } else {
            rendered.push_str(&text);
        }
    }
    rendered.push_str(&source[done..]);
    if units(&rendered) > MAX_RENDERED {
        return Err(ApiError::validation("Rendered template exceeds size limit"));
    }
    Ok(rendered)
}

pub fn check<'a>(sources: impl IntoIterator<Item = &'a str>) -> Result<()> {
    for source in sources {
        render(source, &Map::new(), false)?;
        if BRACES.is_match(&TAG.replace_all(source, "")) {
            return Err(ApiError::validation("Unsupported template syntax"));
        }
    }
    Ok(())
}

pub fn missing(sources: &[&str], values: &Map<String, Value>) -> Vec<String> {
    let mut missing: Vec<String> = Vec::new();
    for tag in sources.iter().flat_map(|source| TAG.captures_iter(source)) {
        let name = trim(tag.get(1).or(tag.get(2)).map_or("", |name| name.as_str()));
        let empty = match look_up(values, name).as_deref() {
            None => true,
            Some(Value::String(text)) => trim(text).is_empty(),
            Some(_) => false,
        };
        if empty && !missing.iter().any(|known| known == name) {
            missing.push(name.to_owned());
        }
    }
    missing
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

    fn values(value: Value) -> Map<String, Value> {
        value.as_object().unwrap().clone()
    }

    fn refused(source: &str, value: Value) -> String {
        render(source, &values(value), true).unwrap_err().message
    }

    #[test]
    fn values_are_escaped_and_never_interpreted() {
        let hostile = json!({"name": "<img src=x>", "code": "{{danger}}", "user": {"name": "A"}});
        let render = |source, html| render(source, &values(hostile.clone()), html).unwrap();
        assert_eq!(render("<p>{{name}}</p>", true), "<p>&lt;img src=x&gt;</p>");
        assert_eq!(render("{{name}}", false), "<img src=x>");
        assert_eq!(render("{{code}}{{ gone }}", false), "{{danger}}");
        assert_eq!(render("{{\u{feff}user.name\n}}", false), "A");
        assert_eq!(
            render("{% if name %}{ {x} }", false),
            "{% if name %}{ {x} }"
        );
    }

    #[test]
    fn code_like_templates_are_refused() {
        assert!(refused("{{{name}}}", json!({"name": "x"})).contains("triple"));
        assert!(refused("{{constructor.name}}", json!({})).contains("Invalid"));
        assert!(refused("{{ #each items }}", json!({})).contains("Invalid"));
        assert!(refused("{{user}}", json!({"user": {}})).contains("scalar"));
        assert!(
            refused("{{{FLARE_UNSUBSCRIBE_URL}}}", json!({LINK: "javascript:x"})).contains("HTTP")
        );
        for source in ["a {{{", "}} b", "{{}}"] {
            assert!(check([source]).is_err(), "{source}");
        }
        assert!(check(["{{a}} { b }", "{{{FLARE_UNSUBSCRIBE_URL}}}"]).is_ok());
        let long = values(json!({"a": "é".repeat(1_000_001)}));
        assert!(super::render("{{a}}{{a}}", &long, false).is_err());
    }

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
    fn missing_values_are_named_once_and_false_or_zero_are_present() {
        let sources = ["{{empty}} {{unset}} {{none}} {{zero}} {{no}} {{a.b}} {{empty}}"];
        let given = json!({"empty": " ", "none": null, "zero": 0, "no": false, "a": {"b": "ok"}});
        assert_eq!(
            missing(&sources, &values(given)),
            ["empty", "unset", "none"]
        );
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
