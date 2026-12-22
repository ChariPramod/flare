use chrono_tz::Tz;
use flare_mail::address::Mailbox;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, HashSet};
use url::Url;

const MAX_STEPS: usize = 30;
const MAX_CONTEXT: usize = 5;

#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Channel {
    InApp,
    Email,
    Sms,
    Push,
    Chat,
}

impl Channel {
    pub const ALL: [Self; 5] = [Self::InApp, Self::Email, Self::Sms, Self::Push, Self::Chat];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::InApp => "in_app",
            Self::Email => "email",
            Self::Sms => "sms",
            Self::Push => "push",
            Self::Chat => "chat",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum StepKind {
    InApp,
    Email,
    Sms,
    Push,
    Chat,
    Delay,
    Digest,
    Throttle,
    HttpRequest,
}

impl StepKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Delay => "delay",
            Self::Digest => "digest",
            Self::Throttle => "throttle",
            Self::HttpRequest => "http_request",
            Self::InApp | Self::Email | Self::Sms | Self::Push | Self::Chat => {
                self.channel().map_or("", Channel::as_str)
            }
        }
    }

    pub fn channel(self) -> Option<Channel> {
        match self {
            Self::InApp => Some(Channel::InApp),
            Self::Email => Some(Channel::Email),
            Self::Sms => Some(Channel::Sms),
            Self::Push => Some(Channel::Push),
            Self::Chat => Some(Channel::Chat),
            Self::Delay | Self::Digest | Self::Throttle | Self::HttpRequest => None,
        }
    }
}

pub type Preferences = BTreeMap<Channel, bool>;
pub type Controls = Map<String, Value>;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Step {
    pub step_id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub kind: StepKind,
    #[serde(default)]
    pub control_values: Controls,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    High,
    Medium,
    Low,
    #[default]
    None,
}

impl Severity {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::High => "high",
            Self::Medium => "medium",
            Self::Low => "low",
            Self::None => "none",
        }
    }
}

fn enabled() -> bool {
    true
}

fn any_object() -> Map<String, Value> {
    Map::from_iter([("type".to_owned(), json!("object"))])
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Workflow {
    pub workflow_id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub severity: Severity,
    #[serde(default = "enabled")]
    pub active: bool,
    #[serde(default)]
    pub critical: bool,
    #[serde(default = "any_object")]
    pub payload_schema: Map<String, Value>,
    #[serde(default)]
    pub defaults: Preferences,
    #[serde(default)]
    pub preferences: Preferences,
    pub steps: Vec<Step>,
}

pub type Check = Result<(), String>;

pub fn within(field: &str, text: &str, least: usize, most: usize) -> Check {
    if (least..=most).contains(&text.chars().count()) {
        return Ok(());
    }
    Err(match least {
        0 => format!("The `{field}` can have at most {most} characters."),
        _ => format!("The `{field}` must have between {least} and {most} characters."),
    })
}

fn is_slug(text: &str, shortest: usize) -> bool {
    (shortest..=100).contains(&text.len())
        && text.starts_with(|c: char| c.is_ascii_lowercase())
        && text
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || b"_-".contains(&byte))
}

pub fn is_identifier(text: &str) -> bool {
    is_slug(text, 2)
}

pub fn check_identifier(field: &str, text: &str) -> Check {
    if is_identifier(text) {
        return Ok(());
    }
    Err(format!(
        "The `{field}` must have 2 to 100 lowercase letters, digits, `-` or `_`, and start with a letter."
    ))
}

impl Workflow {
    pub fn check(&mut self) -> Check {
        self.name = self.name.trim().to_owned();
        check_identifier("workflowId", &self.workflow_id)?;
        within("name", &self.name, 1, 120)?;
        within("description", &self.description, 0, 2000)?;
        if self.tags.len() > 20 {
            return Err("A workflow can have at most 20 tags.".into());
        }
        for tag in &self.tags {
            within("tags", tag, 0, 64)?;
        }
        if self.steps.len() > MAX_STEPS {
            return Err(format!("A workflow can have at most {MAX_STEPS} steps."));
        }
        let mut seen = HashSet::new();
        for (index, step) in self.steps.iter().enumerate() {
            if !is_slug(&step.step_id, 1) {
                return Err(format!(
                    "The `steps[{index}].stepId` must have 1 to 100 lowercase letters, digits, `-` or `_`, and start with a letter."
                ));
            }
            within(&format!("steps[{index}].name"), &step.name, 1, 120)?;
            if !seen.insert(&step.step_id) {
                return Err("Step identifiers must be unique".into());
            }
        }
        Ok(())
    }
}

pub type ContextKeys = BTreeMap<String, String>;

pub fn check_context(context: &ContextKeys) -> Check {
    if context.len() > MAX_CONTEXT {
        return Err("At most five context keys".into());
    }
    for (key, value) in context {
        within("context", key, 0, 128)?;
        within("context", value, 0, 256)?;
    }
    Ok(())
}

pub fn default_locale() -> String {
    "en_US".into()
}

pub fn default_timezone() -> String {
    "UTC".into()
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Profile {
    pub subscriber_id: String,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub first_name: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub last_name: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub email: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub phone: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub avatar: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub locale: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub timezone: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub data: Option<Map<String, Value>>,
}

fn present<'de, D: serde::Deserializer<'de>, T: DeserializeOwned>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

pub fn is_locale(text: &str) -> bool {
    matches!(text.as_bytes(), [a, b, b'_', c, d]
        if [a, b].iter().all(|byte| byte.is_ascii_lowercase()) && [c, d].iter().all(|byte| byte.is_ascii_uppercase()))
}

impl Profile {
    pub fn check(&self) -> Check {
        within("subscriberId", &self.subscriber_id, 1, 128)?;
        for (field, value, most) in [
            ("firstName", &self.first_name, 120),
            ("lastName", &self.last_name, 120),
            ("phone", &self.phone, 40),
        ] {
            within(field, value.as_deref().unwrap_or_default(), 0, most)?;
        }
        if let Some(email) = &self.email
            && !Mailbox::parse(email)
                .is_ok_and(|mailbox| mailbox.address.eq_ignore_ascii_case(email))
        {
            return Err("The `email` must be an email address such as `ada@example.com`.".into());
        }
        if self
            .avatar
            .as_ref()
            .is_some_and(|url| Url::parse(url).is_err())
        {
            return Err("The `avatar` must be a URL.".into());
        }
        if self
            .locale
            .as_deref()
            .is_some_and(|locale| !is_locale(locale))
        {
            return Err("The `locale` must look like `en_US` or `fr_FR`.".into());
        }
        if self
            .timezone
            .as_ref()
            .is_some_and(|zone| zone.parse::<Tz>().is_err())
        {
            return Err("The `timezone` must be a name such as `Africa/Abidjan`.".into());
        }
        Ok(())
    }

    pub fn complete(&self) -> Self {
        Self {
            locale: self.locale.clone().or_else(|| Some(default_locale())),
            timezone: self.timezone.clone().or_else(|| Some(default_timezone())),
            data: Some(self.data.clone().unwrap_or_default()),
            ..self.clone()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workflow(body: Value) -> Result<Workflow, String> {
        let mut workflow: Workflow =
            serde_json::from_value(body).map_err(|error| error.to_string())?;
        workflow.check()?;
        Ok(workflow)
    }

    #[test]
    fn a_workflow_gets_its_defaults() {
        let workflow =
            workflow(json!({"workflowId": "welcome", "name": " Welcome ", "steps": []})).unwrap();
        assert_eq!(
            serde_json::to_value(workflow).unwrap(),
            json!({"workflowId": "welcome", "name": "Welcome", "description": "", "tags": [], "severity": "none",
                "active": true, "critical": false, "payloadSchema": {"type": "object"}, "defaults": {}, "preferences": {}, "steps": []})
        );
    }

    #[test]
    fn a_wrong_workflow_is_refused() {
        let step = json!({"stepId": "mail", "name": "Mail", "type": "email"});
        for body in [
            json!({"workflowId": "W", "name": "x", "steps": []}),
            json!({"workflowId": "welcome", "name": " ", "steps": []}),
            json!({"workflowId": "welcome", "name": "x"}),
            json!({"workflowId": "welcome", "name": "x", "steps": [], "extra": 1}),
            json!({"workflowId": "welcome", "name": "x", "steps": [], "defaults": {"fax": true}}),
            json!({"workflowId": "welcome", "name": "x", "steps": [step, step]}),
            json!({"workflowId": "welcome", "name": "x", "steps": vec![step.clone(); 31]}),
            json!({"workflowId": "welcome", "name": "x", "steps": [{"stepId": "a", "name": "A", "type": "fax"}]}),
        ] {
            assert!(workflow(body.clone()).is_err(), "{body}");
        }
    }

    #[test]
    fn a_profile_is_checked() {
        let check = |body: Value| {
            serde_json::from_value::<Profile>(body)
                .map_err(|error| error.to_string())
                .and_then(|profile| profile.check())
        };
        assert!(check(json!({"subscriberId": "ada", "email": "ada@example.com", "timezone": "Africa/Abidjan"})).is_ok());
        for body in [
            json!({"subscriberId": ""}),
            json!({"subscriberId": "ada", "email": "ada"}),
            json!({"subscriberId": "ada", "email": null}),
            json!({"subscriberId": "ada", "avatar": "face"}),
            json!({"subscriberId": "ada", "locale": "english"}),
            json!({"subscriberId": "ada", "timezone": "Mars/Base"}),
            json!({"subscriberId": "ada", "extra": true}),
        ] {
            assert!(check(body.clone()).is_err(), "{body}");
        }
    }
}
