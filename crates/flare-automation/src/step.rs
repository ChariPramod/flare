use crate::{
    condition::{Condition, Side, present},
    duration,
    failure::Failure,
    schema::check_event_name,
    scope::reference,
};
use flare_core::{ApiError, Result, extract::parse_value};
use flare_delivery::request::TrafficClass;
use flare_mail::address::Mailbox;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use url::Url;
use uuid::Uuid;

const MAX_LINE: usize = 998;
const HOUR: i64 = 3600;
const MAX_SKIP_WINDOW: i64 = 90 * 24 * HOUR;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Step {
    pub key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(flatten)]
    pub action: Action,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "type", content = "config", rename_all = "snake_case")]
pub enum Action {
    Trigger(TriggerConfig),
    Condition(Condition),
    Delay(DelayConfig),
    WaitForEvent(WaitConfig),
    SendEmail(EmailConfig),
    AddToSegment(SegmentConfig),
    ContactUpdate(ContactConfig),
    ContactDelete(NoConfig),
    SkipRepeats(SkipConfig),
    TopicUpdate(TopicConfig),
    Webhook(WebhookConfig),
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct TriggerConfig {
    pub event_name: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DelayConfig {
    pub duration: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WaitConfig {
    pub event_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filter_rule: Option<Condition>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct EmailConfig {
    pub template: TemplateConfig,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subject: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub topic_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub traffic_class: Option<TrafficClass>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct TemplateConfig {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variables: Option<Map<String, Value>>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SegmentConfig {
    pub segment_id: Uuid,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ContactConfig {
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub first_name: Option<Value>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub last_name: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unsubscribed: Option<Value>,
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    pub properties: Map<String, Value>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct NoConfig {}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Skip {
    For,
    Always,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SkipConfig {
    pub skip: Skip,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Subscription {
    OptIn,
    OptOut,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct TopicConfig {
    pub topic_id: Uuid,
    pub subscription: Subscription,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WebhookConfig {
    pub url: Url,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reads {
    Data,
    IncomingEvent,
    FilterValue,
}

impl WaitConfig {
    pub fn timeout_seconds(&self) -> i64 {
        self.timeout
            .as_deref()
            .and_then(duration::parse)
            .unwrap_or(duration::YEAR)
    }
}

impl TemplateConfig {
    pub fn bindings(&self) -> impl Iterator<Item = (&String, &Value)> {
        self.variables.iter().flatten()
    }
}

impl ContactConfig {
    fn bindings(&self) -> impl Iterator<Item = (&str, &Value)> {
        [
            ("first_name", &self.first_name),
            ("last_name", &self.last_name),
            ("unsubscribed", &self.unsubscribed),
        ]
        .into_iter()
        .filter_map(|(name, value)| Some((name, value.as_ref()?)))
        .chain(
            self.properties
                .iter()
                .map(|(name, value)| (name.as_str(), value)),
        )
    }
}

impl Action {
    pub fn parse(kind: &str, config: Value) -> Result<Self> {
        Ok(match kind {
            "trigger" => Self::Trigger(parse_value(config)?),
            "condition" => Self::Condition(parse_value(config)?),
            "delay" => Self::Delay(parse_value(config)?),
            "wait_for_event" => Self::WaitForEvent(parse_value(config)?),
            "send_email" => Self::SendEmail(parse_value(config)?),
            "add_to_segment" => Self::AddToSegment(parse_value(config)?),
            "contact_update" => Self::ContactUpdate(parse_value(config)?),
            "contact_delete" => Self::ContactDelete(parse_value(config)?),
            "skip_repeats" => Self::SkipRepeats(parse_value(config)?),
            "topic_update" => Self::TopicUpdate(parse_value(config)?),
            "webhook" => Self::Webhook(parse_value(config)?),
            other => {
                return Err(ApiError::validation(format!(
                    "Unknown step type `{other}`."
                ))
                .hint("Use trigger, condition, delay, wait_for_event, send_email, add_to_segment, contact_update, contact_delete, skip_repeats, topic_update or webhook."));
            }
        })
    }

    pub fn kind(&self) -> &'static str {
        match self {
            Self::Trigger(_) => "trigger",
            Self::Condition(_) => "condition",
            Self::Delay(_) => "delay",
            Self::WaitForEvent(_) => "wait_for_event",
            Self::SendEmail(_) => "send_email",
            Self::AddToSegment(_) => "add_to_segment",
            Self::ContactUpdate(_) => "contact_update",
            Self::ContactDelete(_) => "contact_delete",
            Self::SkipRepeats(_) => "skip_repeats",
            Self::TopicUpdate(_) => "topic_update",
            Self::Webhook(_) => "webhook",
        }
    }

    pub fn needs_contact(&self) -> bool {
        matches!(
            self,
            Self::SendEmail(_)
                | Self::AddToSegment(_)
                | Self::ContactUpdate(_)
                | Self::ContactDelete(_)
                | Self::TopicUpdate(_)
        )
    }

    pub fn check_condition(&self) -> Result<(), Failure> {
        let condition = match self {
            Self::Condition(condition) => Some(condition),
            Self::WaitForEvent(config) => config.filter_rule.as_ref(),
            _ => None,
        };
        condition
            .map_or(Ok(()), Condition::check)
            .map_err(|message| Failure::fatal("invalid_condition", message))
    }

    pub fn check(&self) -> Result<(), String> {
        match self {
            Self::Trigger(config) => check_event_name(&config.event_name),
            Self::Condition(condition) => condition.check(),
            Self::Delay(config) => check_duration("duration", &config.duration, 1, duration::YEAR),
            Self::WaitForEvent(config) => {
                check_event_name(&config.event_name)?;
                if let Some(timeout) = &config.timeout {
                    check_duration("timeout", timeout, 1, duration::YEAR)?;
                }
                config.filter_rule.as_ref().map_or(Ok(()), Condition::check)
            }
            Self::SendEmail(config) => config.check(),
            Self::ContactUpdate(config) => config.check(),
            Self::SkipRepeats(config) => match (config.skip, &config.duration) {
                (Skip::For, Some(window)) => {
                    check_duration("duration", window, HOUR, MAX_SKIP_WINDOW)
                }
                (Skip::For, None) => Err("Set `duration` when `skip` is `for`.".into()),
                (Skip::Always, Some(_)) => {
                    Err("`duration` is not allowed when `skip` is `always`.".into())
                }
                (Skip::Always, None) => Ok(()),
            },
            Self::Webhook(config) => matches!(config.url.scheme(), "http" | "https")
                .then_some(())
                .ok_or_else(|| "The `url` must use HTTP or HTTPS.".into()),
            Self::AddToSegment(_) | Self::ContactDelete(_) | Self::TopicUpdate(_) => Ok(()),
        }
    }

    pub fn references(&self) -> Vec<(Reads, &str)> {
        match self {
            Self::Condition(condition) => condition
                .references()
                .into_iter()
                .map(|(_, path)| (Reads::Data, path))
                .collect(),
            Self::WaitForEvent(config) => config
                .filter_rule
                .iter()
                .flat_map(Condition::references)
                .map(|(side, path)| match side {
                    Side::Field => (Reads::IncomingEvent, path),
                    Side::Value => (Reads::FilterValue, path),
                })
                .collect(),
            Self::SendEmail(config) => config
                .template
                .bindings()
                .filter_map(|(_, value)| Some((Reads::Data, reference(value)?)))
                .collect(),
            Self::ContactUpdate(config) => config
                .bindings()
                .filter_map(|(_, value)| Some((Reads::Data, reference(value)?)))
                .collect(),
            _ => Vec::new(),
        }
    }
}

impl EmailConfig {
    fn check(&self) -> Result<(), String> {
        for (field, address) in [("from", &self.from), ("reply_to", &self.reply_to)] {
            if let Some(address) = address {
                Mailbox::parse(address)
                    .map_err(|error| format!("Invalid `{field}` address. {error}"))?;
            }
        }
        if let Some(subject) = &self.subject
            && (subject.is_empty()
                || subject.len() > MAX_LINE
                || subject.contains(char::is_control))
        {
            return Err(format!(
                "The `subject` must be one line of 1 to {MAX_LINE} bytes."
            ));
        }
        self.template
            .bindings()
            .try_for_each(|(name, value)| check_binding(name, value))
    }
}

impl ContactConfig {
    fn check(&self) -> Result<(), String> {
        if self.bindings().next().is_none() {
            return Err(
                "Set at least one of `first_name`, `last_name`, `unsubscribed` or `properties`."
                    .into(),
            );
        }
        for (name, value) in self.bindings() {
            check_binding(name, value)?;
            if value.is_object() && reference(value).is_some() {
                continue;
            }
            let fits = match name {
                "unsubscribed" => value.is_boolean(),
                "first_name" | "last_name" if !self.properties.contains_key(name) => {
                    value.is_string() || value.is_null()
                }
                _ => !value.is_object() && !value.is_array(),
            };
            if !fits {
                return Err(format!("The value of `{name}` has the wrong type."));
            }
        }
        Ok(())
    }
}

fn check_binding(name: &str, value: &Value) -> Result<(), String> {
    let Some(fields) = value
        .as_object()
        .filter(|fields| fields.contains_key("var"))
    else {
        return Ok(());
    };
    if fields.len() == 1 && reference(value).is_some() {
        return Ok(());
    }
    Err(format!(
        "The reference for `{name}` can only contain `var`, for example {{ \"var\": \"event.plan\" }}. Set a fallback on the template variable instead."
    ))
}

fn check_duration(field: &str, text: &str, least: i64, most: i64) -> Result<(), String> {
    match duration::parse(text) {
        Some(seconds) if (least..=most).contains(&seconds) => Ok(()),
        Some(_) => Err(format!(
            "The `{field}` must be between {} and {}.",
            duration::format(least),
            duration::format(most)
        )),
        None => Err(format!(
            "The `{field}` must be a duration such as `30 minutes` or `3 days`, not `{text}`."
        )),
    }
}
