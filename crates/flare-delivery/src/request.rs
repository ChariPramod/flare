use crate::settings::EnvironmentSettings;
use base64::{Engine, engine::general_purpose::STANDARD};
use flare_core::{ApiError, Result, extract::parse_value};
use flare_mail::address::{Mailbox, domain_of};
use serde::{Deserialize, Deserializer, Serialize, de::Error};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, HashSet};
use uuid::Uuid;

pub const MAX_RECIPIENTS: usize = 50;
const MAX_LINE: usize = 998;
const MAX_BODY: usize = 2_000_000;
const MAX_TAG: usize = 256;
const PROTECTED_HEADERS: &[&str] = &[
    "from",
    "to",
    "cc",
    "bcc",
    "sender",
    "return-path",
    "received",
    "dkim-signature",
    "message-id",
    "date",
    "mime-version",
    "subject",
    "reply-to",
];

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Tag {
    pub name: String,
    pub value: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct TemplateRef {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<i32>,
    #[serde(default)]
    pub variables: Map<String, Value>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Attachment {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filename: Option<String>,
    #[serde(
        default,
        deserialize_with = "attachment_content",
        skip_serializing_if = "Option::is_none"
    )]
    pub content: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(
        default,
        alias = "contentType",
        skip_serializing_if = "Option::is_none"
    )]
    pub content_type: Option<String>,
    #[serde(
        default,
        alias = "contentId",
        alias = "inline_content_id",
        skip_serializing_if = "Option::is_none"
    )]
    pub content_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct EmailRequest {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub from: String,
    #[serde(deserialize_with = "one_or_many")]
    pub to: Vec<String>,
    #[serde(
        default,
        deserialize_with = "one_or_many",
        skip_serializing_if = "Vec::is_empty"
    )]
    pub cc: Vec<String>,
    #[serde(
        default,
        deserialize_with = "one_or_many",
        skip_serializing_if = "Vec::is_empty"
    )]
    pub bcc: Vec<String>,
    #[serde(
        default,
        alias = "replyTo",
        deserialize_with = "one_or_many",
        skip_serializing_if = "Vec::is_empty"
    )]
    pub reply_to: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subject: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub html: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, deserialize_with = "or_default")]
    pub headers: BTreeMap<String, String>,
    #[serde(default, deserialize_with = "or_default")]
    pub attachments: Vec<Attachment>,
    #[serde(default, deserialize_with = "or_default")]
    pub tags: Vec<Tag>,
    #[serde(
        default,
        alias = "scheduledAt",
        skip_serializing_if = "Option::is_none"
    )]
    pub scheduled_at: Option<String>,
    #[serde(default, alias = "topicId", skip_serializing_if = "Option::is_none")]
    pub topic_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template: Option<TemplateRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub traffic_class: Option<TrafficClass>,
    #[serde(flatten, skip_serializing)]
    pub unknown: Map<String, Value>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TrafficClass {
    Transactional,
    Marketing,
}

impl TrafficClass {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Transactional => "transactional",
            Self::Marketing => "marketing",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "transactional" => Some(Self::Transactional),
            "marketing" => Some(Self::Marketing),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Recipient {
    pub address: String,
    pub kind: &'static str,
}

fn or_default<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de> + Default,
{
    Ok(Option::deserialize(deserializer)?.unwrap_or_default())
}

fn one_or_many<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<String>, D::Error> {
    match Value::deserialize(deserializer)? {
        Value::Null => Ok(Vec::new()),
        Value::String(value) => Ok(vec![value]),
        Value::Array(values) => values
            .into_iter()
            .map(|value| match value {
                Value::String(value) => Ok(value),
                _ => Err(D::Error::custom("expected email address strings")),
            })
            .collect(),
        _ => Err(D::Error::custom("expected a string or an array of strings")),
    }
}

fn attachment_content<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    let bytes = match Value::deserialize(deserializer)? {
        Value::Null => return Ok(None),
        Value::String(value) => return Ok(Some(value)),
        Value::Array(bytes) => bytes,
        Value::Object(mut buffer) => match buffer.remove("data") {
            Some(Value::Array(bytes)) => bytes,
            _ => {
                return Err(D::Error::custom("expected base64 text or a byte array"));
            }
        },
        _ => {
            return Err(D::Error::custom("expected base64 text or a byte array"));
        }
    };
    bytes
        .iter()
        .map(|byte| byte.as_u64().and_then(|byte| u8::try_from(byte).ok()))
        .collect::<Option<Vec<u8>>>()
        .map(|bytes| Some(STANDARD.encode(bytes)))
        .ok_or_else(|| D::Error::custom("expected bytes between 0 and 255"))
}

fn single_line(field: &str, value: &str, limit: usize) -> Result<()> {
    if value.len() > limit || value.contains(['\r', '\n', '\0']) {
        return Err(ApiError::validation(format!(
            "The `{field}` field must be one line of at most {limit} bytes."
        )));
    }
    Ok(())
}

fn mailbox(field: &str, value: &str) -> Result<Mailbox> {
    Mailbox::parse(value)
        .map_err(|error| ApiError::validation(format!("Invalid `{field}` field. {error}")))
}

impl EmailRequest {
    pub fn parse(value: Value) -> Result<Self> {
        let request: Self = parse_value(value)?;
        request.validate()?;
        Ok(request)
    }

    pub fn fill(&mut self, settings: &EnvironmentSettings) {
        if self.from.is_empty() {
            self.from = settings.default_from.clone().unwrap_or_default();
        }
        if self.reply_to.is_empty() {
            self.reply_to = settings.default_reply_to.iter().cloned().collect();
        }
    }

    pub fn warnings(&self) -> Vec<String> {
        self.unknown
            .keys()
            .map(|name| format!("Unknown field `{name}` was ignored."))
            .collect()
    }

    pub fn sender(&self) -> Result<Mailbox> {
        mailbox("from", &self.from)
    }

    pub fn mailboxes(field: &str, values: &[String]) -> Result<Vec<Mailbox>> {
        values.iter().map(|value| mailbox(field, value)).collect()
    }

    pub fn envelope(&self) -> Result<Vec<Recipient>> {
        let mut seen = HashSet::new();
        let mut recipients = Vec::new();
        for (kind, values) in [("to", &self.to), ("cc", &self.cc), ("bcc", &self.bcc)] {
            for parsed in Self::mailboxes(kind, values)? {
                if seen.insert(parsed.address.clone()) {
                    recipients.push(Recipient {
                        address: parsed.address,
                        kind,
                    });
                }
            }
        }
        Ok(recipients)
    }

    pub(crate) fn validate(&self) -> Result<()> {
        if self.from.is_empty() && self.template.is_none() {
            return Err(ApiError::missing_field("from"));
        }
        if !self.from.is_empty() {
            self.sender()?;
        }
        if self.to.is_empty() {
            return Err(ApiError::missing_field("to"));
        }
        if self.to.len() + self.cc.len() + self.bcc.len() > MAX_RECIPIENTS {
            return Err(ApiError::validation(format!(
                "An email can have at most {MAX_RECIPIENTS} recipients across `to`, `cc` and `bcc`."
            )));
        }
        self.envelope()?;
        Self::mailboxes("reply_to", &self.reply_to)?;
        self.validate_content()?;
        self.validate_headers()?;
        self.validate_attachments()?;
        if self.tags.len() > MAX_RECIPIENTS {
            return Err(ApiError::validation("An email can have at most 50 tags."));
        }
        for tag in &self.tags {
            let safe = |text: &str| {
                text.bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
            };
            if tag.name.is_empty() || tag.name.len() > MAX_TAG || !safe(&tag.name) {
                return Err(ApiError::validation(
                    "Tag names must be 1 to 256 ASCII letters, numbers, underscores or dashes.",
                ));
            }
            if tag.value.len() > MAX_TAG || !safe(&tag.value) {
                return Err(ApiError::validation(
                    "Tag values must be at most 256 ASCII letters, numbers, underscores or dashes.",
                ));
            }
        }
        Ok(())
    }

    fn validate_content(&self) -> Result<()> {
        if let Some(subject) = &self.subject {
            single_line("subject", subject, MAX_LINE)?;
        }
        if self.template.is_some() {
            if self.html.is_some() || self.text.is_some() {
                return Err(ApiError::validation(
                    "Use either `template` or `html` and `text`, not both.",
                ));
            }
            return Ok(());
        }
        if self.subject.is_none() {
            return Err(ApiError::missing_field("subject"));
        }
        if self.html.is_none() && self.text.is_none() {
            return Err(ApiError::validation("Missing `html` or `text` field."));
        }
        for (field, body) in [("html", &self.html), ("text", &self.text)] {
            if body.as_ref().is_some_and(|body| body.len() > MAX_BODY) {
                return Err(ApiError::validation(format!(
                    "The `{field}` field must be at most {MAX_BODY} bytes."
                )));
            }
        }
        Ok(())
    }

    fn validate_headers(&self) -> Result<()> {
        for (name, value) in &self.headers {
            let lower = name.to_ascii_lowercase();
            let token = !name.is_empty()
                && name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-');
            if !token
                || PROTECTED_HEADERS.contains(&lower.as_str())
                || lower.starts_with("content-")
                || lower.starts_with("x-flare-")
            {
                return Err(ApiError::validation(format!(
                    "The header `{name}` is reserved or invalid."
                )));
            }
            single_line(&format!("headers.{name}"), value, MAX_LINE)?;
        }
        Ok(())
    }

    fn validate_attachments(&self) -> Result<()> {
        for (index, file) in self.attachments.iter().enumerate() {
            if file.content.is_some() == file.path.is_some() {
                return Err(ApiError::new(
                    axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                    "invalid_attachment",
                    format!("Attachment {index} needs either `content` or `path`."),
                ));
            }
            if file.content.is_some() && file.filename.is_none() {
                return Err(ApiError::new(
                    axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                    "invalid_attachment",
                    format!("Attachment {index} needs a `filename`."),
                ));
            }
            for (field, value) in [
                ("filename", &file.filename),
                ("content_type", &file.content_type),
                ("content_id", &file.content_id),
            ] {
                if let Some(value) = value {
                    single_line(&format!("attachments.{index}.{field}"), value, 255)?;
                }
            }
        }
        Ok(())
    }
}

pub fn is_test_address(address: &str, test_domains: &[String]) -> bool {
    let domain = domain_of(address);
    test_domains.iter().any(|test| test == domain)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn base() -> Value {
        json!({"from": "Acme <a@example.com>", "to": "b@example.org", "subject": "Hi", "html": "<p>x</p>"})
    }

    fn with(changes: Value) -> Result<EmailRequest> {
        let mut value = base();
        value
            .as_object_mut()
            .unwrap()
            .extend(changes.as_object().unwrap().clone());
        EmailRequest::parse(value)
    }

    #[test]
    fn accepts_what_resend_sdks_send() {
        let request = with(json!({
            "to": ["B@example.org", "b@example.org"],
            "cc": null,
            "replyTo": "r@example.com",
            "attachments": [{"filename": "a.txt", "content": {"type": "Buffer", "data": [104, 105]}}],
            "futureField": 1
        }))
        .unwrap();
        assert_eq!(request.envelope().unwrap().len(), 1);
        assert_eq!(request.reply_to, ["r@example.com"]);
        assert_eq!(request.attachments[0].content.as_deref(), Some("aGk="));
        assert_eq!(
            request.warnings(),
            ["Unknown field `futureField` was ignored."]
        );
    }

    #[test]
    fn a_person_named_twice_gets_one_copy_as_first_named() {
        let request = with(
            json!({"to": ["Ada <ADA@example.net>", "second@example.net"],
            "cc": ["ada@example.net"], "bcc": ["hidden@example.net"]}),
        )
        .unwrap();
        let envelope = request.envelope().unwrap();
        let envelope: Vec<_> = envelope
            .iter()
            .map(|one| (one.kind, one.address.as_str()))
            .collect();
        assert_eq!(
            envelope,
            [
                ("to", "ada@example.net"),
                ("to", "second@example.net"),
                ("bcc", "hidden@example.net")
            ]
        );
    }

    #[test]
    fn refuses_unsafe_or_incomplete_requests() {
        let many: Vec<String> = (0..51).map(|n| format!("u{n}@example.org")).collect();
        for changes in [
            json!({"to": []}),
            json!({"to": many}),
            json!({"from": "not an address"}),
            json!({"subject": "a\r\nBcc: x@example.com"}),
            json!({"headers": {"Bcc": "x@example.com"}}),
            json!({"headers": {"X-A": "a\nb"}}),
            json!({"headers": {"X-Flare-Id": "a"}}),
            json!({"attachments": [{"filename": "a"}]}),
            json!({"attachments": [{"filename": "a", "content": "aGk=", "path": "https://x"}]}),
            json!({"tags": [{"name": "a b", "value": "x"}]}),
            json!({"template": {"id": "welcome"}}),
            json!({"html": null}),
        ] {
            assert!(with(changes.clone()).is_err(), "{changes}");
        }
        let mut missing = base();
        missing.as_object_mut().unwrap().remove("subject");
        let error = EmailRequest::parse(missing).unwrap_err();
        assert_eq!(error.message, "Missing `subject` field.");
    }
}
