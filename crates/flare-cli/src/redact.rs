use regex::Regex;
use serde_json::Value;
use std::sync::LazyLock;

const HIDDEN: &str = "[hidden]";
const SAFE: [&str; 2] = ["diff_token", "token_type"];
const SECRET_WORDS: [&str; 12] = [
    "password",
    "secret",
    "token",
    "credential",
    "api_key",
    "api-key",
    "apikey",
    "authorization",
    "cookie",
    "cipher",
    "private_key",
    "recovery_code",
];

static KEYS: LazyLock<Option<Regex>> =
    LazyLock::new(|| Regex::new(r"\b(?:fl_|whsec_)[A-Za-z0-9_+/=-]{12,}").ok());

fn is_secret(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    !SAFE.contains(&name.as_str())
        && !name.ends_with("_id")
        && !name.ends_with("_at")
        && SECRET_WORDS.iter().any(|word| name.contains(word))
}

pub fn text(text: &str) -> String {
    match &*KEYS {
        Some(keys) => keys.replace_all(text, HIDDEN).into_owned(),
        None => HIDDEN.into(),
    }
}

pub fn value(value: &Value) -> Value {
    hide(value, false)
}

fn hide(value: &Value, secret: bool) -> Value {
    match value {
        Value::String(_) if secret => HIDDEN.into(),
        Value::String(content) => text(content).into(),
        Value::Array(items) => items.iter().map(|item| hide(item, secret)).collect(),
        Value::Object(fields) => fields
            .iter()
            .map(|(name, value)| (text(name), hide(value, is_secret(name))))
            .collect(),
        other => other.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn secrets_are_hidden_and_everything_else_stays() {
        let shown = value(&json!({
            "token": "abc", "signing_secret": "x", "passwords": ["a"], "diff_token": "d",
            "api_key": {"id": "1", "name": "Main"}, "api_key_id": "7", "can_manage_keys": true,
            "note": "use fl_0123456789abcdef now", "prefix": "fl_01234567",
        }));
        assert_eq!(
            shown,
            json!({
                "token": HIDDEN, "signing_secret": HIDDEN, "passwords": [HIDDEN], "diff_token": "d",
                "api_key": {"id": "1", "name": "Main"}, "api_key_id": "7", "can_manage_keys": true,
                "note": "use [hidden] now", "prefix": "fl_01234567",
            })
        );
    }
}
