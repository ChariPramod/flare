use crate::{
    schema::{FieldType, Schema, check_text},
    scope::{Root, parse_path, reference, split_key},
    step::{Action, Reads, Step},
};
use flare_core::{ApiError, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};

const MAX_STEPS: usize = 150;
const MAX_SIZE: usize = 1024 * 1024;
const MAX_KEY: usize = 100;
const CONTACT_FIELDS: &[&str] = &[
    "id",
    "email",
    "first_name",
    "last_name",
    "unsubscribed",
    "created_at",
    "updated_at",
];
pub const EMAIL_FACTS: &[&str] = &[
    "email_id",
    "sent",
    "delivered",
    "opened",
    "clicked",
    "bounced",
    "complained",
    "open_count",
    "click_count",
];

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Branch {
    #[default]
    Default,
    ConditionMet,
    ConditionNotMet,
    Timeout,
    EventReceived,
}

impl Branch {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Default => "default",
            Self::ConditionMet => "condition_met",
            Self::ConditionNotMet => "condition_not_met",
            Self::Timeout => "timeout",
            Self::EventReceived => "event_received",
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct Connection {
    pub from: String,
    pub to: String,
    #[serde(rename = "type", default)]
    pub branch: Branch,
}

#[derive(Clone, Debug, Deserialize)]
pub struct StepInput {
    pub key: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub config: Map<String, Value>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Graph {
    pub steps: Vec<Step>,
    pub connections: Vec<Connection>,
}

#[derive(Clone, Debug, Default)]
pub struct Known {
    pub properties: HashMap<String, FieldType>,
    pub schemas: HashMap<String, Schema>,
}

pub fn step_error(key: &str, message: impl std::fmt::Display) -> ApiError {
    ApiError::validation(format!("Step \"{key}\": {message}"))
}

impl Graph {
    pub fn parse(steps: Vec<StepInput>, connections: Vec<Connection>) -> Result<Self> {
        if steps.is_empty() || steps.len() > MAX_STEPS {
            return Err(ApiError::validation(format!(
                "An automation needs between 1 and {MAX_STEPS} `steps`."
            )));
        }
        let mut seen = HashSet::new();
        let steps = steps
            .into_iter()
            .map(|step| {
                let key = step.key;
                if key.is_empty() || key.len() > MAX_KEY || key.contains(char::is_control) {
                    return Err(ApiError::validation(format!(
                        "A step `key` must have between 1 and {MAX_KEY} printable characters."
                    )));
                }
                if !seen.insert(key.clone()) {
                    return Err(step_error(&key, "another step already uses this `key`."));
                }
                let action = Action::parse(&step.kind, Value::Object(step.config)).map_err(
                    |mut error| {
                        error.message = format!("Step \"{key}\": {}", error.message);
                        error
                    },
                )?;
                action
                    .check()
                    .map_err(|message| step_error(&key, message))?;
                Ok(Step {
                    key,
                    name: step.name,
                    action,
                })
            })
            .collect::<Result<_>>()?;
        let graph = Self { steps, connections };
        graph.check_shape()?;
        check_text("steps", &graph, MAX_SIZE)?;
        Ok(graph)
    }

    pub fn step(&self, key: &str) -> Option<&Step> {
        self.steps.iter().find(|step| step.key == key)
    }

    pub fn trigger(&self) -> Option<(&str, &str)> {
        self.steps.iter().find_map(|step| match &step.action {
            Action::Trigger(config) => Some((step.key.as_str(), config.event_name.as_str())),
            _ => None,
        })
    }

    pub fn first_step(&self) -> Option<&str> {
        self.next(self.trigger()?.0, Branch::Default)
    }

    pub fn next(&self, key: &str, branch: Branch) -> Option<&str> {
        let find = |branch| {
            self.connections
                .iter()
                .find(|connection| connection.from == key && connection.branch == branch)
                .map(|connection| connection.to.as_str())
        };
        find(branch).or_else(|| find(Branch::Default))
    }

    pub fn reachable<'a>(&'a self, from: &'a str) -> HashSet<&'a str> {
        self.spread(from, |connection| (&connection.from, &connection.to))
    }

    fn ancestors<'a>(&'a self, of: &'a str) -> HashSet<&'a str> {
        let mut found = self.spread(of, |connection| (&connection.to, &connection.from));
        found.remove(of);
        found
    }

    fn spread<'a>(
        &'a self,
        start: &'a str,
        direction: fn(&Connection) -> (&String, &String),
    ) -> HashSet<&'a str> {
        let mut found = HashSet::from([start]);
        let mut queue = vec![start];
        while let Some(key) = queue.pop() {
            for connection in &self.connections {
                let (from, to) = direction(connection);
                if from == key && found.insert(to) {
                    queue.push(to);
                }
            }
        }
        found
    }

    pub fn in_order(&self) -> Vec<&Step> {
        let mut ordered: Vec<&Step> = Vec::with_capacity(self.steps.len());
        let mut placed: HashSet<&str> = HashSet::new();
        while let Some(step) = self.steps.iter().find(|step| {
            !placed.contains(step.key.as_str())
                && self
                    .connections
                    .iter()
                    .filter(|connection| connection.to == step.key)
                    .all(|connection| placed.contains(connection.from.as_str()))
        }) {
            placed.insert(&step.key);
            ordered.push(step);
        }
        ordered
    }

    pub fn awaited_events(&self) -> impl Iterator<Item = (&str, &str)> {
        self.steps.iter().filter_map(|step| match &step.action {
            Action::WaitForEvent(config) => Some((step.key.as_str(), config.event_name.as_str())),
            _ => None,
        })
    }

    fn check_shape(&self) -> Result<()> {
        let triggers: Vec<&str> = self
            .steps
            .iter()
            .filter(|step| matches!(step.action, Action::Trigger(_)))
            .map(|step| step.key.as_str())
            .collect();
        let trigger = match triggers[..] {
            [trigger] => trigger,
            [] => {
                return Err(ApiError::validation(
                    "An automation needs a `trigger` step, and this one has none.",
                ));
            }
            [_, extra, ..] => {
                return Err(step_error(
                    extra,
                    "an automation can have only one `trigger` step.",
                ));
            }
        };
        self.check_connections(trigger)?;
        if self.in_order().len() < self.steps.len() {
            return Err(self.describe_cycle());
        }
        let reachable = self.reachable(trigger);
        if let Some(lost) = self
            .steps
            .iter()
            .find(|step| !reachable.contains(step.key.as_str()))
        {
            return Err(step_error(
                &lost.key,
                "no path leads here from the trigger. Connect it or remove it.",
            ));
        }
        Ok(())
    }

    fn check_connections(&self, trigger: &str) -> Result<()> {
        let mut used = HashSet::new();
        for connection in &self.connections {
            let Connection { from, to, branch } = connection;
            let source = self.step(from).ok_or_else(|| {
                ApiError::validation(format!(
                    "The connection from \"{from}\" to \"{to}\" starts at a step that does not exist."
                ))
            })?;
            if self.step(to).is_none() {
                return Err(step_error(
                    from,
                    format!("it connects to \"{to}\", which does not exist."),
                ));
            }
            if to == trigger {
                return Err(step_error(from, "nothing can connect back to the trigger."));
            }
            let allowed: &[Branch] = match source.action {
                Action::Condition(_) => &[Branch::ConditionMet, Branch::ConditionNotMet],
                Action::WaitForEvent(_) => {
                    &[Branch::EventReceived, Branch::Timeout, Branch::Default]
                }
                _ => &[Branch::Default],
            };
            if !allowed.contains(branch) {
                let names: Vec<_> = allowed
                    .iter()
                    .map(|branch| format!("`{}`", branch.as_str()))
                    .collect();
                return Err(step_error(
                    from,
                    format!(
                        "a `{}` step cannot have a `{}` connection. Use {}.",
                        source.action.kind(),
                        branch.as_str(),
                        names.join(" or ")
                    ),
                ));
            }
            if !used.insert((from, branch)) {
                return Err(step_error(
                    from,
                    format!(
                        "it has more than one `{}` connection. Each branch leads to one step.",
                        branch.as_str()
                    ),
                ));
            }
        }
        for step in &self.steps {
            let dangling = matches!(step.action, Action::Condition(_))
                && !self
                    .connections
                    .iter()
                    .any(|connection| connection.from == step.key);
            if dangling {
                return Err(step_error(
                    &step.key,
                    "connect `condition_met` or `condition_not_met` to another step.",
                ));
            }
        }
        Ok(())
    }

    fn describe_cycle(&self) -> ApiError {
        let placed: HashSet<&str> = self
            .in_order()
            .iter()
            .map(|step| step.key.as_str())
            .collect();
        let stuck = self
            .steps
            .iter()
            .find(|step| {
                self.connections
                    .iter()
                    .filter(|connection| connection.from == step.key)
                    .any(|connection| self.reachable(&connection.to).contains(step.key.as_str()))
            })
            .map_or("", |step| step.key.as_str());
        let mut path = vec![stuck];
        let mut current = stuck;
        while let Some(next) = self
            .connections
            .iter()
            .filter(|connection| {
                connection.from == current && !placed.contains(connection.to.as_str())
            })
            .map(|connection| connection.to.as_str())
            .find(|next| self.reachable(next).contains(stuck))
        {
            path.push(next);
            if next == stuck || path.len() > self.steps.len() {
                break;
            }
            current = next;
        }
        step_error(
            stuck,
            format!("the connections form a loop ({}).", path.join(" -> ")),
        )
    }

    pub fn check_references(&self, known: &Known) -> Result<()> {
        for step in &self.steps {
            let before = self.ancestors(&step.key);
            for (reads, path) in step.action.references() {
                self.check_reference(step, &before, reads, path, known)
                    .map_err(|message| step_error(&step.key, message))?;
            }
            if let Action::ContactUpdate(config) = &step.action {
                for (name, value) in &config.properties {
                    check_property(name, known)
                        .and_then(|kind| check_value(name, kind, value))
                        .map_err(|message| step_error(&step.key, message))?;
                }
            }
        }
        Ok(())
    }

    fn check_reference(
        &self,
        step: &Step,
        before: &HashSet<&str>,
        reads: Reads,
        path: &str,
        known: &Known,
    ) -> Result<(), String> {
        let Some((root, rest)) = parse_path(path) else {
            let field = path.strip_prefix("payload.").unwrap_or(path);
            return Err(format!(
                "invalid variable reference \"{path}\". Did you mean \"event.{field}\"?"
            ));
        };
        match root {
            Root::Contact => check_contact_field(rest, known),
            Root::Event => {
                let name = match (&step.action, reads) {
                    (Action::WaitForEvent(config), Reads::IncomingEvent) => {
                        config.event_name.as_str()
                    }
                    _ => self.trigger().map_or("", |(_, name)| name),
                };
                check_event_field(path, name, rest, known)
            }
            Root::WaitEvents if reads != Reads::Data => Err(format!(
                "\"{path}\" cannot be used in a `filter_rule`. Use `event.` or `contact.`."
            )),
            Root::WaitEvents => {
                let awaited = self
                    .awaited_events()
                    .filter(|(key, _)| before.contains(key))
                    .map(|(_, name)| name);
                let Some((name, field)) = split_key(rest, awaited) else {
                    return Err(format!(
                        "\"{path}\" reads an event that no earlier `wait_for_event` step waits for."
                    ));
                };
                check_event_field(path, name, field, known)
            }
            Root::Steps if reads == Reads::IncomingEvent => Err(format!(
                "\"{path}\" can only be used as a `value` in a `filter_rule`."
            )),
            Root::Steps => self.check_step_field(before, path, rest),
        }
    }

    fn check_step_field(
        &self,
        before: &HashSet<&str>,
        path: &str,
        rest: &str,
    ) -> Result<(), String> {
        let Some((key, field)) = split_key(rest, before.iter().copied()) else {
            return Err(format!(
                "\"{path}\" reads a step that does not run earlier."
            ));
        };
        let field = field.split('.').next().unwrap_or_default();
        let fields: &[&str] = match self.step(key).map(|step| &step.action) {
            Some(Action::SendEmail(_)) => EMAIL_FACTS,
            Some(Action::Webhook(_)) => &["status", "response"],
            _ => {
                return Err(format!(
                    "\"{path}\" reads step \"{key}\", but only `send_email` and `webhook` steps have data."
                ));
            }
        };
        if fields.contains(&field) {
            return Ok(());
        }
        Err(format!(
            "\"{path}\" is unknown. Step \"{key}\" has {}.",
            fields.join(", ")
        ))
    }
}

fn check_property(name: &str, known: &Known) -> Result<FieldType, String> {
    known.properties.get(name).copied().ok_or_else(|| {
        format!("the contact property \"{name}\" does not exist. Create it with POST /contact-properties.")
    })
}

fn check_value(name: &str, kind: FieldType, value: &Value) -> Result<(), String> {
    if reference(value).is_some() || kind.coerce(value).is_some() {
        return Ok(());
    }
    Err(format!(
        "the value of the contact property \"{name}\" must be {}.",
        kind.described()
    ))
}

fn check_contact_field(rest: &str, known: &Known) -> Result<(), String> {
    match rest.strip_prefix("properties.") {
        Some(name) => check_property(name, known).map(|_| ()),
        None if CONTACT_FIELDS.contains(&rest) => Ok(()),
        None if known.properties.contains_key(rest) => Err(format!(
            "\"contact.{rest}\" is a custom property. Use \"contact.properties.{rest}\"."
        )),
        None => Err(format!(
            "\"contact.{rest}\" is unknown. Contacts have {} and properties.",
            CONTACT_FIELDS.join(", ")
        )),
    }
}

fn check_event_field(path: &str, event: &str, rest: &str, known: &Known) -> Result<(), String> {
    let Some(schema) = known.schemas.get(event) else {
        return Ok(());
    };
    let field = rest.split('.').next().unwrap_or_default();
    if schema.0.contains_key(field) {
        return Ok(());
    }
    let names: Vec<&str> = schema.0.keys().map(String::as_str).collect();
    Err(format!(
        "\"{path}\" is not in the schema of \"{event}\", which has {}.",
        names.join(", ")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn build(steps: Value, connections: Value) -> Result<Graph> {
        Graph::parse(
            serde_json::from_value(steps).unwrap(),
            serde_json::from_value(connections).unwrap(),
        )
    }

    fn trigger() -> Value {
        json!({"key": "start", "type": "trigger", "config": {"event_name": "user.created"}})
    }

    fn delay(key: &str) -> Value {
        json!({"key": key, "type": "delay", "config": {"duration": "1 hour"}})
    }

    fn check(key: &str, field: &str) -> Value {
        json!({"key": key, "type": "condition", "config": {"type": "rule", "field": field, "operator": "eq", "value": 1}})
    }

    fn message(steps: Value, connections: Value) -> String {
        build(steps, connections).unwrap_err().message
    }

    #[test]
    fn shape_errors_name_the_step() {
        for (steps, connections, expected) in [
            (json!([]), json!([]), "between 1 and 150"),
            (json!([delay("a")]), json!([]), "has none"),
            (
                json!([trigger(), {"key": "again", "type": "trigger", "config": {"event_name": "x"}}]),
                json!([]),
                "Step \"again\": an automation can have only one",
            ),
            (
                json!([trigger(), trigger()]),
                json!([]),
                "Step \"start\": another step",
            ),
            (
                json!([trigger(), delay("a"), delay("b")]),
                json!([{"from": "start", "to": "a"}]),
                "Step \"b\": no path leads here",
            ),
            (
                json!([trigger()]),
                json!([{"from": "start", "to": "ghost"}]),
                "Step \"start\": it connects to \"ghost\"",
            ),
            (
                json!([trigger(), delay("a"), delay("b")]),
                json!([{"from": "start", "to": "a"}, {"from": "a", "to": "b"}, {"from": "b", "to": "a"}]),
                "Step \"a\": the connections form a loop (a -> b -> a)",
            ),
            (
                json!([trigger(), delay("a")]),
                json!([{"from": "start", "to": "a"}, {"from": "a", "to": "start"}]),
                "Step \"a\": nothing can connect back",
            ),
            (
                json!([trigger(), delay("a"), delay("b")]),
                json!([{"from": "start", "to": "a"}, {"from": "start", "to": "b"}]),
                "Step \"start\": it has more than one `default`",
            ),
            (
                json!([trigger(), check("c", "event.a"), delay("a")]),
                json!([{"from": "start", "to": "c"}, {"from": "c", "to": "a"}]),
                "Step \"c\": a `condition` step cannot have a `default`",
            ),
            (
                json!([trigger(), check("c", "event.a")]),
                json!([{"from": "start", "to": "c"}]),
                "Step \"c\": connect `condition_met`",
            ),
            (
                json!([trigger(), {"key": "d", "type": "delay", "config": {"duration": "soon"}}]),
                json!([{"from": "start", "to": "d"}]),
                "Step \"d\": The `duration` must be a duration",
            ),
            (
                json!([trigger(), {"key": "m", "type": "send_email", "config": {"template": {}}}]),
                json!([{"from": "start", "to": "m"}]),
                "Step \"m\": Missing `template.id` field.",
            ),
            (
                json!([trigger(), {"key": "m", "type": "teleport", "config": {}}]),
                json!([]),
                "Step \"m\": Unknown step type `teleport`",
            ),
        ] {
            let found = message(steps, connections);
            assert!(
                found.contains(expected),
                "{found} should contain {expected}"
            );
        }
    }

    #[test]
    fn branches_merge_and_waits_fall_back_to_the_default_connection() {
        let graph = build(
            json!([
                trigger(), check("c", "event.a"), delay("yes"),
                {"key": "w", "type": "wait_for_event", "config": {"event_name": "paid"}}, delay("end")
            ]),
            json!([
                {"from": "start", "to": "c"},
                {"from": "c", "to": "yes", "type": "condition_met"},
                {"from": "c", "to": "w", "type": "condition_not_met"},
                {"from": "yes", "to": "end"},
                {"from": "w", "to": "end"}
            ]),
        )
        .unwrap();
        assert_eq!(graph.first_step(), Some("c"));
        assert_eq!(graph.next("c", Branch::ConditionMet), Some("yes"));
        assert_eq!(graph.next("w", Branch::Timeout), Some("end"));
        assert_eq!(graph.next("end", Branch::Default), None);
        let order: Vec<_> = graph
            .in_order()
            .iter()
            .map(|step| step.key.as_str())
            .collect();
        assert_eq!(order, ["start", "c", "yes", "w", "end"]);
        assert!(!graph.reachable("yes").contains("w"));
    }

    #[test]
    fn references_must_point_at_known_earlier_data() {
        let known = Known {
            properties: [("company".to_owned(), FieldType::String)].into(),
            schemas: [(
                "user.created".to_owned(),
                Schema([("plan".to_owned(), FieldType::String)].into()),
            )]
            .into(),
        };
        let with_field = |field: &str| {
            build(
                json!([
                    trigger(),
                    {"key": "w", "type": "wait_for_event", "config": {"event_name": "order.paid"}},
                    {"key": "hook", "type": "webhook", "config": {"url": "https://example.com/a"}},
                    check("c", field), delay("end"),
                    {"key": "late", "type": "webhook", "config": {"url": "https://example.com/b"}}
                ]),
                json!([
                    {"from": "start", "to": "w"}, {"from": "w", "to": "hook", "type": "event_received"},
                    {"from": "hook", "to": "c"}, {"from": "c", "to": "end", "type": "condition_met"},
                    {"from": "end", "to": "late"}
                ]),
            )
            .unwrap()
            .check_references(&known)
        };
        for field in [
            "event.plan",
            "contact.email",
            "contact.properties.company",
            "wait_events.order.paid.total",
            "steps.hook.response.vip",
            "steps.hook.status",
        ] {
            with_field(field).unwrap();
        }
        for (field, expected) in [
            ("plan", "Did you mean \"event.plan\"?"),
            ("payload.plan", "Did you mean \"event.plan\"?"),
            (
                "event.tier",
                "not in the schema of \"user.created\", which has plan",
            ),
            ("contact.company", "Use \"contact.properties.company\""),
            ("contact.properties.size", "\"size\" does not exist"),
            ("contact.age", "is unknown"),
            (
                "wait_events.order.shipped.id",
                "no earlier `wait_for_event`",
            ),
            ("steps.late.status", "does not run earlier"),
            ("steps.w.status", "only `send_email` and `webhook`"),
            ("steps.hook.body", "has status, response"),
        ] {
            let error = with_field(field).unwrap_err();
            assert!(
                error.message.starts_with("Step \"c\": "),
                "{}",
                error.message
            );
            assert!(
                error.message.contains(expected),
                "{} / {expected}",
                error.message
            );
        }
    }

    #[test]
    fn stored_graphs_read_back_exactly() {
        let steps = json!([
            trigger(),
            {"key": "u", "name": "Update", "type": "contact_update", "config": {"first_name": null, "properties": {"company": {"var": "event.company"}}}},
            {"key": "gone", "type": "contact_delete", "config": {}}
        ]);
        let connections = json!([{"from": "start", "to": "u", "type": "default"}, {"from": "u", "to": "gone", "type": "default"}]);
        let graph = build(steps.clone(), connections.clone()).unwrap();
        let stored = serde_json::to_value(&graph).unwrap();
        assert_eq!(stored, json!({"steps": steps, "connections": connections}));
        assert_eq!(serde_json::from_value::<Graph>(stored).unwrap(), graph);
    }
}
