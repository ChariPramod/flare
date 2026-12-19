use serde_json::{Map, Value};

const MARKER: &str = "[REDACTED]";
const TRUNCATED: &str = "[TRUNCATED]";
const MAX_TEXT: usize = 4096;
const MAX_ITEMS: usize = 100;
const MAX_DEPTH: usize = 10;

fn sensitive(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    matches!(
        name.as_str(),
        "authorization" | "cookie" | "set-cookie" | "pass" | "credentials" | "code" | "content"
    ) || [
        "password",
        "secret",
        "token",
        "cipher",
        "api_key",
        "api-key",
        "apikey",
        "private_key",
    ]
    .iter()
    .any(|part| name.contains(part))
}

fn clean_text(text: &str) -> String {
    let mut clean = String::with_capacity(text.len().min(MAX_TEXT));
    let mut rest = text;
    while let Some(start) = ["fl_", "whsec_", "eyJ"]
        .iter()
        .filter_map(|prefix| rest.find(prefix))
        .min()
    {
        let length = rest[start..]
            .find(|c: char| !(c.is_ascii_alphanumeric() || "_-+/=.".contains(c)))
            .unwrap_or(rest.len() - start);
        clean.push_str(&rest[..start]);
        if length >= 15 {
            clean.push_str(MARKER);
        } else {
            clean.push_str(&rest[start..start + length]);
        }
        rest = &rest[start + length..];
    }
    clean.push_str(rest);
    if clean.len() > MAX_TEXT {
        let end = (0..=MAX_TEXT)
            .rev()
            .find(|index| clean.is_char_boundary(*index))
            .unwrap_or(0);
        clean.truncate(end);
        clean.push_str(TRUNCATED);
    }
    clean
}

pub fn redact(value: &Value) -> Value {
    visit(value, 0)
}

fn visit(value: &Value, depth: usize) -> Value {
    if depth > MAX_DEPTH {
        return TRUNCATED.into();
    }
    match value {
        Value::String(text) => clean_text(text).into(),
        Value::Array(items) => {
            let mut clean: Vec<Value> = items
                .iter()
                .take(MAX_ITEMS)
                .map(|item| visit(item, depth + 1))
                .collect();
            if items.len() > MAX_ITEMS {
                clean.push(TRUNCATED.into());
            }
            Value::Array(clean)
        }
        Value::Object(fields) => {
            let clean: Map<String, Value> = fields
                .iter()
                .take(MAX_ITEMS)
                .map(|(name, item)| {
                    let item = if sensitive(name) && !item.is_null() {
                        MARKER.into()
                    } else {
                        visit(item, depth + 1)
                    };
                    (name.clone(), item)
                })
                .collect();
            Value::Object(clean)
        }
        other => other.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn secrets_never_survive() {
        let clean = redact(&json!({
            "subject": "Hello fl_abcdefghijklmnopqrstuvwxyz there",
            "webhook_secret": "whatever",
            "attachments": [{"filename": "a.txt", "content": "aGk="}],
            "nested": {"Authorization": "Bearer x"},
            "flag": "fl_x"
        }));
        assert_eq!(clean["subject"], "Hello [REDACTED] there");
        assert_eq!(clean["webhook_secret"], MARKER);
        assert_eq!(clean["attachments"][0]["content"], MARKER);
        assert_eq!(clean["attachments"][0]["filename"], "a.txt");
        assert_eq!(clean["nested"]["Authorization"], MARKER);
        assert_eq!(clean["flag"], "fl_x");
    }
}
