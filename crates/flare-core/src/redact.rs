use regex::Regex;
use serde_json::{Map, Value};
use std::{borrow::Cow, sync::LazyLock};

const MARKER: &str = "[REDACTED]";
const TRUNCATED: &str = "[TRUNCATED]";
const MAX_TEXT: usize = 4096;
const MAX_ITEMS: usize = 100;
const MAX_DEPTH: usize = 10;

static EMBEDDED: LazyLock<Vec<(Regex, &str)>> = LazyLock::new(|| {
    [
        (
            r"(/preferences/)[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+",
            "${1}[REDACTED]",
        ),
        (r#"(?i)((?:https?|wss?)://)[^/\s"'<>@]+@"#, "${1}REDACTED@"),
        (
            r"-----BEGIN[^-]*PRIVATE KEY-----[\s\S]*?-----END[^-]*PRIVATE KEY-----",
            "[REDACTED]",
        ),
        (
            r"(?i)(hooks\.slack(?:-gov)?\.com/)[A-Za-z0-9_/-]+",
            "${1}[REDACTED]",
        ),
        (
            r"(?i)(discord(?:app)?\.com/api/(?:v\d+/)?webhooks/)[A-Za-z0-9_/-]+",
            "${1}[REDACTED]",
        ),
    ]
    .into_iter()
    .filter_map(|(pattern, marker)| Some((Regex::new(pattern).ok()?, marker)))
    .collect()
});

fn sensitive(name: &str) -> bool {
    let name = name.to_ascii_lowercase().replace(['_', '-'], "");
    matches!(
        name.as_str(),
        "authorization"
            | "cookie"
            | "setcookie"
            | "pass"
            | "credentials"
            | "code"
            | "content"
            | "mfacode"
            | "source"
            | "uri"
    ) || [
        "password",
        "secret",
        "token",
        "cipher",
        "apikey",
        "privatekey",
        "recoverycodes",
        "subscriberhash",
    ]
    .iter()
    .any(|part| name.contains(part))
}

fn clean_queries(text: &str) -> Cow<'_, str> {
    if !text.contains("://") {
        return text.into();
    }
    let mut clean = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find(['?', '&']) {
        let (before, after) = rest.split_at(start + 1);
        clean.push_str(before);
        let name = after
            .find(|c: char| !(c.is_ascii_alphanumeric() || "_-.".contains(c)))
            .unwrap_or(after.len());
        rest = after;
        if after[name..].starts_with('=') && sensitive(&after[..name]) {
            clean.push_str(&after[..=name]);
            clean.push_str(MARKER);
            let value = &after[name + 1..];
            let end = value
                .find(|c: char| c.is_whitespace() || "&#\"'<>".contains(c))
                .unwrap_or(value.len());
            rest = &value[end..];
        }
    }
    clean.push_str(rest);
    clean.into()
}

fn clean_embedded(text: &str) -> Cow<'_, str> {
    if !text.contains('/') && !text.contains("-----BEGIN") {
        return text.into();
    }
    EMBEDDED
        .iter()
        .fold(text.into(), |text, (pattern, marker)| {
            match pattern.replace_all(&text, *marker) {
                Cow::Borrowed(_) => text,
                Cow::Owned(clean) => clean.into(),
            }
        })
}

fn clean_text(text: &str) -> String {
    let text = &*clean_embedded(text);
    let text = &*clean_queries(text);
    let mut clean = String::with_capacity(text.len().min(MAX_TEXT));
    let mut rest = text;
    while let Some(start) = ["fl_", "whsec_", "fbt_", "eyJ"]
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
            "flag": "fl_x",
            "accept_url": "https://app.example.com/invite?a=1&token=abc-1&b=2 and text",
            "uri": "otpauth://totp/Flare:a?secret=ABC",
            "recovery_codes": ["0123"],
            "mfa_code": "123456"
        }));
        assert_eq!(clean["subject"], "Hello [REDACTED] there");
        assert_eq!(clean["webhook_secret"], MARKER);
        assert_eq!(clean["attachments"][0]["content"], MARKER);
        assert_eq!(clean["attachments"][0]["filename"], "a.txt");
        assert_eq!(clean["nested"]["Authorization"], MARKER);
        assert_eq!(clean["flag"], "fl_x");
        assert_eq!(
            clean["accept_url"],
            "https://app.example.com/invite?a=1&token=[REDACTED]&b=2 and text"
        );
        for name in ["uri", "recovery_codes", "mfa_code"] {
            assert_eq!(clean[name], MARKER, "{name}");
        }
    }

    #[test]
    fn names_are_known_in_every_spelling() {
        for name in [
            "subscriberHash",
            "subscriber_hash",
            "subscriber-hash",
            "SUBSCRIBERHASH",
            "SuBsCrIbEr_HaSh",
            "privateKey",
            "recoveryCodes",
            "mfaCode",
            "Set-Cookie",
        ] {
            assert_eq!(
                redact(
                    &json!({"subscriberId": "customer-17", "nested": [{name: "a3a3", "contentHash": "sum"}]})
                ),
                json!({"subscriberId": "customer-17", "nested": [{name: MARKER, "contentHash": "sum"}]})
            );
            let link = format!("https://inbox.example.com/s?{name}=a3a3&page=2&{name}=b4b4#top");
            assert_eq!(
                redact(&link.into()),
                format!("https://inbox.example.com/s?{name}={MARKER}&page=2&{name}={MARKER}#top")
            );
        }
    }

    #[test]
    fn credentials_inside_text_are_removed() {
        for (text, clean) in [
            (
                "see https://app.example.com/preferences/abc.def-1?x=1",
                "see https://app.example.com/preferences/[REDACTED]?x=1",
            ),
            (
                "wss://user:pass@example.com/a",
                "wss://REDACTED@example.com/a",
            ),
            ("Bearer fbt_eyJhbGciOi.eyJzdWIi.c2ln.", "Bearer [REDACTED]"),
            (
                "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY----- after",
                "[REDACTED] after",
            ),
            (
                "https://hooks.slack.com/services/T0/B0/abcDEF123",
                "https://hooks.slack.com/[REDACTED]",
            ),
            (
                "https://discord.com/api/v10/webhooks/12/ab_C-d?wait=true",
                "https://discord.com/api/v10/webhooks/[REDACTED]?wait=true",
            ),
            ("a plain / slash", "a plain / slash"),
        ] {
            assert_eq!(redact(&text.into()), clean, "{text}");
        }
    }
}
