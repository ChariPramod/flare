use flare_core::redact::redact;
use serde_json::{Value, json};

const MAX_BODY: usize = 32_768;
const TRUNCATED: &str = "[TRUNCATED]";
const CONTENT: &[&str] = &[
    "emails",
    "workflows",
    "activity",
    "templates",
    "template-preview",
    "layouts",
    "translations",
    "content",
    "publish",
    "publications",
    "automations",
    "automation-events",
    "automation-runs",
    "broadcasts",
];
const CALLBACKS: &[&str] = &["postal", "sns", "novu", "trigger"];

pub fn marker(path: &str) -> Option<&'static str> {
    let path = path.to_ascii_lowercase();
    let parts: Vec<&str> = path.trim_matches('/').split('/').collect();
    match parts.as_slice() {
        ["socket.io", ..] | ["v1", "browser-transfers", ..] | ["v1", "dashboard", "inbox", ..] => {
            Some("[DASHBOARD CREDENTIALS AND CONTENT REDACTED]")
        }
        ["v1", "logs", ..] => Some("[LOG CONTENT REDACTED]"),
        ["v1", "subscribers", _, "inbox-token"] => Some("[INBOX CREDENTIAL REDACTED]"),
        ["v1", "inbound", ..] => Some("[INBOUND CONTENT REDACTED]"),
        ["v1", "contacts", "import", ..] => Some("[CONTACT IMPORT CONTENT REDACTED]"),
        ["v1", "events", kind, ..] if CALLBACKS.contains(kind) => Some("[EMAIL CONTENT REDACTED]"),
        ["v1", area, ..] if CONTENT.contains(area) => Some("[EMAIL CONTENT REDACTED]"),
        _ => None,
    }
}

fn bounded(value: &Value) -> Value {
    let clean = redact(value);
    if clean.to_string().len() > MAX_BODY {
        return TRUNCATED.into();
    }
    clean
}

pub fn bodies(path: &str, request: &Value, response: &Value) -> (Value, Value) {
    match marker(path) {
        Some(marker) => (json!({"body": marker, "query": marker}), marker.into()),
        None => (bounded(request), bounded(response)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_paths_store_a_marker() {
        for (path, expected) in [
            (
                "/V1/CONTACTS/IMPORT/PREVIEW",
                "[CONTACT IMPORT CONTENT REDACTED]",
            ),
            ("/v1/broadcasts/:id/test", "[EMAIL CONTENT REDACTED]"),
            ("/v1/events/trigger/bulk", "[EMAIL CONTENT REDACTED]"),
            ("/v1/inbound/postal/x", "[INBOUND CONTENT REDACTED]"),
            (
                "/v1/subscribers/customer-17/INBOX-TOKEN/",
                "[INBOX CREDENTIAL REDACTED]",
            ),
            ("/v1/logs/:id", "[LOG CONTENT REDACTED]"),
            (
                "/v1/dashboard/inbox/notifications/:id/read",
                "[DASHBOARD CREDENTIALS AND CONTENT REDACTED]",
            ),
            (
                "/SOCKET.IO/",
                "[DASHBOARD CREDENTIALS AND CONTENT REDACTED]",
            ),
        ] {
            let (request, response) = bodies(path, &json!({"body": "x"}), &json!("secret"));
            assert_eq!(request, json!({"body": expected, "query": expected}));
            assert_eq!(response, expected, "{path}");
        }
        for path in [
            "/v1/contacts",
            "/v1/subscribers/:id",
            "/v1/emailsother",
            "/v1/events/other",
            "/emails",
        ] {
            assert_eq!(marker(path), None, "{path}");
        }
    }

    #[test]
    fn other_paths_keep_useful_fields_and_lose_secrets() {
        let request = json!({
            "body": {"subscriberId": "customer-17", "subject": "Hello"},
            "query": {"subscriber_hash": "a3a3", "page": "2"},
        });
        let (request, response) = bodies("/v1/contacts", &request, &json!({"token": "x"}));
        assert_eq!(
            request,
            json!({
                "body": {"subscriberId": "customer-17", "subject": "Hello"},
                "query": {"subscriber_hash": "[REDACTED]", "page": "2"},
            })
        );
        assert_eq!(response, json!({"token": "[REDACTED]"}));
        let long: Vec<Value> = (0..90).map(|_| "x".repeat(1000).into()).collect();
        assert_eq!(
            bodies("/v1/contacts", &Value::Null, &long.into()).1,
            TRUNCATED
        );
    }
}
