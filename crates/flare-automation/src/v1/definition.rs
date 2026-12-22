use super::refused;
use crate::{checks::UNSUBSCRIBE_VARIABLES, json_logic};
use axum::http::StatusCode;
use flare_core::{ApiError, Principal, Result, db::Tx, extract::parse_value, v1::bad_request};
use flare_mail::address::Mailbox;
use serde::{Deserialize, Deserializer};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

const MAX_STEPS: usize = 50;
const MAX_SECONDS: i64 = 365 * 86_400;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Definition {
    trigger: String,
    entry: String,
    steps: Vec<Step>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Step {
    SendEmail(SendEmail),
    Wait(Wait),
    WaitForEvent(WaitForEvent),
    Condition(Condition),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SendEmail {
    id: String,
    name: String,
    from: String,
    template_id: Uuid,
    template_version: i32,
    #[serde(deserialize_with = "required")]
    next: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Wait {
    id: String,
    name: String,
    seconds: i64,
    #[serde(deserialize_with = "required")]
    next: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WaitForEvent {
    id: String,
    name: String,
    event: String,
    timeout_seconds: i64,
    #[serde(deserialize_with = "required")]
    next: Option<String>,
    #[serde(deserialize_with = "required")]
    on_timeout: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Condition {
    id: String,
    name: String,
    condition: Value,
    #[serde(deserialize_with = "required")]
    then: Option<String>,
    #[serde(rename = "else", deserialize_with = "required")]
    otherwise: Option<String>,
}

fn required<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<String>, D::Error> {
    Option::deserialize(deserializer)
}

fn matches(value: &str, longest: usize, extra: &[u8]) -> bool {
    value.len() <= longest
        && value.starts_with(|first: char| first.is_ascii_lowercase())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || extra.contains(&byte))
}

pub fn is_event_name(value: &str) -> bool {
    matches(value, 100, b"_.-")
}

pub fn is_identifier(value: &str) -> bool {
    value.len() >= 2 && matches(value, 100, b"_-")
}

fn is_step_id(value: &str) -> bool {
    matches(value, 64, b"_-")
}

pub fn is_name(value: &str) -> bool {
    (1..=120).contains(&value.chars().count())
}

impl Step {
    fn id(&self) -> &str {
        match self {
            Self::SendEmail(step) => &step.id,
            Self::Wait(step) => &step.id,
            Self::WaitForEvent(step) => &step.id,
            Self::Condition(step) => &step.id,
        }
    }

    fn name(&self) -> &str {
        match self {
            Self::SendEmail(step) => &step.name,
            Self::Wait(step) => &step.name,
            Self::WaitForEvent(step) => &step.name,
            Self::Condition(step) => &step.name,
        }
    }

    fn following(&self) -> Vec<&str> {
        let links = match self {
            Self::SendEmail(step) => [step.next.as_deref(), None],
            Self::Wait(step) => [step.next.as_deref(), None],
            Self::WaitForEvent(step) => [step.next.as_deref(), step.on_timeout.as_deref()],
            Self::Condition(step) => [step.then.as_deref(), step.otherwise.as_deref()],
        };
        links.into_iter().flatten().collect()
    }

    fn problem(&self) -> Option<&'static str> {
        let time = |seconds: i64| (1..=MAX_SECONDS).contains(&seconds);
        match self {
            _ if !is_step_id(self.id()) => Some(
                "the `id` must start with a lowercase letter and hold up to 64 lowercase letters, digits, `_` or `-`",
            ),
            _ if !is_name(self.name()) => Some("the `name` must have between 1 and 120 characters"),
            Self::SendEmail(step) if !(3..=998).contains(&step.from.chars().count()) => {
                Some("the `from` address must have between 3 and 998 characters")
            }
            Self::SendEmail(step) if step.template_version < 1 => {
                Some("the `template_version` must be 1 or more")
            }
            Self::Wait(step) if !time(step.seconds) => {
                Some("the `seconds` must be between 1 and 31536000")
            }
            Self::WaitForEvent(step) if !is_event_name(&step.event) => {
                Some("the `event` is not a valid event name")
            }
            Self::WaitForEvent(step) if !time(step.timeout_seconds) => {
                Some("the `timeout_seconds` must be between 1 and 31536000")
            }
            Self::Condition(step) if !json_logic::is_supported(&step.condition) => {
                Some("the `condition` uses an unsupported operator or is too large")
            }
            _ => None,
        }
    }
}

pub struct Checked {
    pub stored: Value,
    emails: Vec<SendEmail>,
}

impl Checked {
    pub fn parse(stored: Value) -> Result<Self> {
        let definition: Definition = parse_value(stored.clone()).map_err(bad_request)?;
        definition.check()?;
        let emails = definition
            .steps
            .into_iter()
            .filter_map(|step| match step {
                Step::SendEmail(step) => Some(step),
                _ => None,
            })
            .collect();
        Ok(Self { stored, emails })
    }

    pub async fn check_emails(&self, tx: &mut Tx, principal: &Principal) -> Result<()> {
        for step in &self.emails {
            step.check(tx, principal).await?;
        }
        Ok(())
    }
}

impl Definition {
    fn check(&self) -> Result<()> {
        if !is_event_name(&self.trigger) {
            return Err(refused("The `trigger` is not a valid event name."));
        }
        if !(1..=MAX_STEPS).contains(&self.steps.len()) {
            return Err(refused("An automation needs between 1 and 50 steps."));
        }
        for step in &self.steps {
            if let Some(problem) = step.problem() {
                return Err(refused(format!("Step \"{}\": {problem}.", step.id())));
            }
        }
        let steps: HashMap<&str, &Step> = self.steps.iter().map(|step| (step.id(), step)).collect();
        if steps.len() != self.steps.len() {
            return Err(refused("Step ids must be unique."));
        }
        let mut done = HashSet::new();
        visit(&steps, &self.entry, &mut Vec::new(), &mut done)?;
        match self.steps.iter().find(|step| !done.contains(step.id())) {
            Some(lost) => Err(refused(format!(
                "Step \"{}\" cannot be reached from the entry step.",
                lost.id()
            ))),
            None => Ok(()),
        }
    }
}

fn visit<'a>(
    steps: &HashMap<&'a str, &'a Step>,
    id: &'a str,
    path: &mut Vec<&'a str>,
    done: &mut HashSet<&'a str>,
) -> Result<()> {
    if done.contains(id) {
        return Ok(());
    }
    if path.contains(&id) {
        return Err(refused(format!(
            "Step \"{id}\" leads back to itself, and automations cannot have cycles."
        )));
    }
    let step = steps
        .get(id)
        .ok_or_else(|| refused(format!("Step \"{id}\" does not exist.")))?;
    path.push(id);
    for next in step.following() {
        visit(steps, next, path, done)?;
    }
    path.pop();
    done.insert(id);
    Ok(())
}

impl SendEmail {
    async fn check(&self, tx: &mut Tx, principal: &Principal) -> Result<()> {
        let sender = Mailbox::parse(&self.from)
            .map_err(|error| ApiError::validation(format!("Step \"{}\": {error}", self.id)))?;
        let domain: Option<Uuid> =
            sqlx::query_scalar("select id from domains where name = $1 and sending")
                .bind(sender.domain())
                .fetch_optional(&mut **tx)
                .await?;
        if !domain.is_some_and(|id| principal.can_send_from(id)) {
            return Err(ApiError::new(
                StatusCode::FORBIDDEN,
                "forbidden",
                format!(
                    "Step \"{}\": the sender domain is unavailable or outside the scope of this API key.",
                    self.id
                ),
            ));
        }
        let html: Option<String> = sqlx::query_scalar(
            "select html from template_versions where template_id = $1 and version = $2",
        )
        .bind(self.template_id)
        .bind(self.template_version)
        .fetch_optional(&mut **tx)
        .await?;
        let html = html.ok_or_else(|| {
            ApiError::validation(format!(
                "Step \"{}\": this template version does not exist.",
                self.id
            ))
        })?;
        let link = format!("{{{{{{{}}}}}}}", UNSUBSCRIBE_VARIABLES[0]);
        if html.contains(&link) {
            return Ok(());
        }
        Err(ApiError::validation(format!(
            "Step \"{}\": the template needs the preference link {link}.",
            self.id
        )))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn wait(id: &str, next: Option<&str>) -> Value {
        json!({"id": id, "name": id, "type": "wait", "seconds": 60, "next": next})
    }

    fn check(entry: &str, steps: Vec<Value>) -> bool {
        Checked::parse(json!({"trigger": "user.created", "entry": entry, "steps": steps})).is_ok()
    }

    #[test]
    fn only_connected_steps_without_cycles_pass() {
        assert!(check("a", vec![wait("a", Some("b")), wait("b", None)]));
        assert!(!check("a", vec![]));
        assert!(!check("x", vec![wait("a", None)]));
        assert!(!check("a", vec![wait("a", Some("x"))]));
        assert!(!check("a", vec![wait("a", None), wait("a", None)]));
        assert!(!check("a", vec![wait("a", None), wait("b", None)]));
        assert!(!check(
            "a",
            vec![wait("a", Some("b")), wait("b", Some("a"))]
        ));
    }

    #[test]
    fn a_shared_tail_is_not_a_cycle() {
        let branch = json!({"id": "c", "name": "c", "type": "condition", "condition": {"==": [{"var": "event.plan"}, "pro"]}, "then": "a", "else": "b"});
        assert!(check(
            "c",
            vec![branch, wait("a", Some("b")), wait("b", None)]
        ));
    }

    #[test]
    fn steps_are_strict() {
        let mut missing = wait("a", None);
        missing.as_object_mut().unwrap().remove("next");
        assert!(!check("a", vec![missing]));
        for (field, value) in [
            ("extra", json!(1)),
            ("seconds", json!(0)),
            ("seconds", json!(31_536_001)),
            ("name", json!("")),
            ("type", json!("webhook")),
        ] {
            let mut step = wait("a", None);
            step[field] = value;
            assert!(!check("a", vec![step]), "{field}");
        }
        let custom = json!({"id": "a", "name": "a", "type": "condition", "condition": {"map": []}, "then": null, "else": null});
        assert!(!check("a", vec![custom]));
    }

    #[test]
    fn names_follow_the_old_patterns() {
        assert!(is_event_name("user.created"));
        assert!(!is_event_name("User"));
        assert!(!is_event_name("1st"));
        assert!(is_identifier("welcome_1"));
        assert!(!is_identifier("w"));
        assert!(!is_identifier("welcome.now"));
    }
}
