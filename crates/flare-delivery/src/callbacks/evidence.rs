use chrono::{DateTime, SecondsFormat, Utc};
use regex::Regex;
use serde_json::{Map, Value, json};
use std::{net::IpAddr, sync::LazyLock};

const MAX_READ: usize = 4096;
const MAX_DIAGNOSTIC: usize = 500;
const MAX_REASON: usize = 100;

static ADDRESS: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i)[A-Z0-9._%+-]+@[A-Z0-9.-]+"));
static CREDENTIAL: LazyLock<Regex> = LazyLock::new(|| {
    pattern(r"(?i)(?:password|secret|token|authorization|api[-_ ]?key)\s*[:=]\s*\S+")
});
static LINK: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i)https?://[^\s]+"));
static SMTP_STATUS: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?:^|\s)([245]\d{2})(?:\s|$)"));
static ENHANCED_STATUS: LazyLock<Regex> = LazyLock::new(|| pattern(r"^[245]\.\d{1,3}\.\d{1,3}$"));

fn pattern(value: &str) -> Regex {
    Regex::new(value).expect("valid pattern")
}

#[derive(Debug, Default)]
pub struct Evidence<'a> {
    pub classification: &'static str,
    pub diagnostic: Option<&'a str>,
    pub status: Option<&'a str>,
    pub reason: Option<&'a str>,
    pub reported_at: Option<DateTime<Utc>>,
    pub sending_ip: Option<&'a str>,
    pub remote_ip: Option<&'a str>,
    pub tls: Option<bool>,
}

fn clean(value: &str, max: usize) -> Option<String> {
    let text: String = value
        .chars()
        .take(MAX_READ)
        .map(|character| {
            if character.is_control() {
                ' '
            } else {
                character
            }
        })
        .collect();
    let text = ADDRESS.replace_all(&text, "[email]");
    let text = CREDENTIAL.replace_all(&text, "[credential]");
    let text = LINK.replace_all(&text, "[url]");
    let text: String = text.chars().take(max).collect();
    (!text.is_empty()).then_some(text)
}

fn ip(value: Option<&str>) -> Option<&str> {
    value.filter(|value| value.parse::<IpAddr>().is_ok())
}

impl Evidence<'_> {
    pub fn data(self) -> Value {
        let diagnostic = self
            .diagnostic
            .and_then(|value| clean(value, MAX_DIAGNOSTIC));
        let reason = self.reason.and_then(|value| clean(value, MAX_REASON));
        let smtp_status: Option<u16> = diagnostic
            .as_deref()
            .and_then(|text| SMTP_STATUS.captures(text)?[1].parse().ok());
        let message = diagnostic.clone().or_else(|| reason.clone());
        let mut data = Map::new();
        data.insert("classification".into(), self.classification.into());
        let mut add = |name: &str, value: Option<Value>| {
            if let Some(value) = value {
                data.insert(name.into(), value);
            }
        };
        add("diagnostic", diagnostic.clone().map(Value::from));
        let status = self.status.filter(|value| ENHANCED_STATUS.is_match(value));
        add("enhanced_status", status.map(Value::from));
        add("smtp_status", smtp_status.map(Value::from));
        add("provider_reason", reason.clone().map(Value::from));
        let reported_at = self
            .reported_at
            .map(|at| at.to_rfc3339_opts(SecondsFormat::Millis, true));
        add("reported_at", reported_at.map(Value::from));
        add("sending_ip", ip(self.sending_ip).map(Value::from));
        add("remote_mta_ip", ip(self.remote_ip).map(Value::from));
        add("tls", self.tls.map(Value::from));
        match self.classification {
            "transient" => add("delay", Some(json!({"message": message}))),
            "policy" | "failed" => add("failed", Some(json!({"reason": message}))),
            _ => {}
        }
        Value::Object(data)
    }
}

pub fn bounce(data: &mut Value, class: BounceClass) {
    let message = data["diagnostic"]
        .as_str()
        .or(data["provider_reason"].as_str())
        .unwrap_or("The provider reported a bounce without a reason.")
        .to_owned();
    data["bounce"] = json!({
        "type": class.kind(),
        "subType": "General",
        "message": message,
        "diagnosticCode": data["diagnostic"].as_str().into_iter().collect::<Vec<_>>(),
    });
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BounceClass {
    Hard,
    Soft,
    Unknown,
}

impl BounceClass {
    pub fn kind(self) -> &'static str {
        match self {
            Self::Hard => "Permanent",
            Self::Soft => "Transient",
            Self::Unknown => "Undetermined",
        }
    }

    pub fn classification(self) -> &'static str {
        match self {
            Self::Hard => "hard_bounce",
            Self::Soft => "soft_bounce",
            Self::Unknown => "unknown",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evidence_is_bounded_and_free_of_addresses_and_secrets() {
        let long = format!(
            "421 4.7.1 deferred reader@example.net\r\ntoken: abc123 see https://example.net/x {}",
            "x".repeat(1000)
        );
        let data = Evidence {
            classification: "transient",
            diagnostic: Some(&long),
            status: Some("4.7.1"),
            reason: Some("IPFailure"),
            sending_ip: Some("not-an-ip"),
            remote_ip: Some("2001:db8::1"),
            ..Evidence::default()
        }
        .data();
        let diagnostic = data["diagnostic"].as_str().unwrap();
        assert!(diagnostic.starts_with("421 4.7.1 deferred [email]  [credential] see [url] xxx"));
        assert_eq!(diagnostic.len(), MAX_DIAGNOSTIC);
        assert_eq!(data["smtp_status"], 421);
        assert_eq!(data["enhanced_status"], "4.7.1");
        assert_eq!(data["provider_reason"], "IPFailure");
        assert_eq!(data["remote_mta_ip"], "2001:db8::1");
        assert!(data.get("sending_ip").is_none());
    }
}
