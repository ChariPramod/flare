use crate::{
    condition::{Condition, Operator},
    duration,
    graph::{Branch, Connection, Graph},
    json_logic,
    scope::reference,
    step::{Action, DelayConfig, EmailConfig, Step, TemplateConfig, TriggerConfig, WaitConfig},
};
use anyhow::Context;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Clone, Debug)]
pub struct Pin {
    pub template_id: Uuid,
    pub version: i32,
    pub sender: Option<String>,
}

pub type Pins = HashMap<String, Pin>;

#[derive(Deserialize)]
struct Stored {
    trigger: String,
    entry: Option<String>,
    steps: Vec<StoredStep>,
}

#[derive(Deserialize)]
struct StoredStep {
    id: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(flatten)]
    kind: StoredKind,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum StoredKind {
    SendEmail {
        from: String,
        template_id: String,
        template_version: i32,
        next: Option<String>,
    },
    Wait {
        seconds: i64,
        next: Option<String>,
    },
    WaitForEvent {
        event: String,
        timeout_seconds: i64,
        next: Option<String>,
        on_timeout: Option<String>,
    },
    Condition {
        condition: Value,
        then: Option<String>,
        #[serde(rename = "else")]
        otherwise: Option<String>,
    },
}

pub fn read(definition: &Value) -> anyhow::Result<Graph> {
    let stored = Stored::deserialize(definition).context("unreadable automation definition")?;
    let mut trigger = "trigger".to_owned();
    while stored.steps.iter().any(|step| step.id == trigger) {
        trigger.insert(0, '_');
    }
    let mut connections = Vec::new();
    let mut connect = |from: &str, to: Option<String>, branch| {
        connections.extend(to.map(|to| Connection {
            from: from.to_owned(),
            to,
            branch,
        }));
    };
    connect(&trigger, stored.entry, Branch::Default);
    let mut steps = vec![Step {
        key: trigger,
        name: None,
        action: Action::Trigger(TriggerConfig {
            event_name: stored.trigger,
        }),
    }];
    for step in stored.steps {
        let action = match step.kind {
            StoredKind::SendEmail {
                from,
                template_id,
                template_version,
                next,
            } => {
                connect(&step.id, next, Branch::Default);
                Action::SendEmail(EmailConfig {
                    template: TemplateConfig {
                        id: template_id,
                        version: Some(template_version),
                        variables: None,
                    },
                    from: Some(from),
                    subject: None,
                    reply_to: None,
                    topic_id: None,
                    traffic_class: None,
                })
            }
            StoredKind::Wait { seconds, next } => {
                connect(&step.id, next, Branch::Default);
                Action::Delay(DelayConfig {
                    duration: duration::format(seconds),
                })
            }
            StoredKind::WaitForEvent {
                event,
                timeout_seconds,
                next,
                on_timeout,
            } => {
                connect(&step.id, next, Branch::EventReceived);
                connect(&step.id, on_timeout, Branch::Timeout);
                Action::WaitForEvent(WaitConfig {
                    event_name: event,
                    timeout: Some(duration::format(timeout_seconds)),
                    filter_rule: None,
                })
            }
            StoredKind::Condition {
                condition,
                then,
                otherwise,
            } => {
                connect(&step.id, then, Branch::ConditionMet);
                connect(&step.id, otherwise, Branch::ConditionNotMet);
                Action::Condition(read_condition(condition))
            }
        };
        steps.push(Step {
            key: step.id,
            name: step.name,
            action,
        });
    }
    Ok(Graph { steps, connections })
}

pub fn kind(action: &Action) -> &'static str {
    match action {
        Action::Delay(_) => "wait",
        action => action.kind(),
    }
}

pub fn write(graph: &Graph, pins: &Pins) -> Value {
    let steps: Vec<Value> = graph
        .in_order()
        .into_iter()
        .filter(|step| !matches!(step.action, Action::Trigger(_)))
        .map(|step| Value::Object(write_step(graph, step, pins)))
        .collect();
    json!({
        "trigger": graph.trigger().map(|(_, event)| event),
        "entry": graph.first_step(),
        "steps": steps,
    })
}

fn write_step(graph: &Graph, step: &Step, pins: &Pins) -> Map<String, Value> {
    let next = |branch| json!(graph.next(&step.key, branch));
    let mut fields = match &step.action {
        Action::SendEmail(config) => {
            let mut fields = object(json!(config));
            fields.remove("template");
            if let Some(pin) = pins.get(&step.key) {
                fields.insert("template_id".into(), json!(pin.template_id));
                fields.insert("template_version".into(), json!(pin.version));
                if config.from.is_none() && pin.sender.is_some() {
                    fields.insert("from".into(), json!(pin.sender));
                }
            }
            if config.template.bindings().next().is_some() {
                fields.insert("variables".into(), json!(config.template.variables));
            }
            fields
        }
        Action::Delay(config) => object(json!({"seconds": duration::parse(&config.duration)})),
        Action::WaitForEvent(config) => {
            let mut fields = object(json!({
                "event": config.event_name,
                "timeout_seconds": config.timeout_seconds(),
                "on_timeout": next(Branch::Timeout),
            }));
            if let Some(rule) = &config.filter_rule {
                fields.insert("filter_rule".into(), json!(rule));
            }
            fields
        }
        Action::Condition(condition) => object(json!({
            "condition": write_condition(condition)
                .filter(json_logic::is_supported)
                .unwrap_or_else(|| json!(condition)),
            "then": next(Branch::ConditionMet),
            "else": next(Branch::ConditionNotMet),
        })),
        action => {
            let mut stored = object(json!(action));
            stored.remove("config").map(object).unwrap_or_default()
        }
    };
    let after = match &step.action {
        Action::WaitForEvent(_) => Some(Branch::EventReceived),
        Action::Condition(_) => None,
        _ => Some(Branch::Default),
    };
    if let Some(branch) = after {
        fields.insert("next".into(), next(branch));
    }
    let name = step.name.as_deref().filter(|name| !name.is_empty());
    fields.insert("id".into(), json!(step.key));
    fields.insert("name".into(), json!(name.unwrap_or(&step.key)));
    fields.insert("type".into(), json!(kind(&step.action)));
    fields
}

fn object(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(fields) => fields,
        _ => Map::new(),
    }
}

fn write_condition(condition: &Condition) -> Option<Value> {
    let group = |operator: &str, rules: &[Condition]| {
        let rules: Vec<Value> = rules.iter().map(write_condition).collect::<Option<_>>()?;
        Some(json!({operator: rules}))
    };
    match condition {
        Condition::And { rules } => group("and", rules),
        Condition::Or { rules } => group("or", rules),
        Condition::JsonLogic { expression } => Some(expression.clone()),
        Condition::Rule {
            field,
            operator,
            value,
        } => {
            let field = json!({"var": field});
            let operator = match operator {
                Operator::Eq => "==",
                Operator::Neq => "!=",
                Operator::Gt => ">",
                Operator::Gte => ">=",
                Operator::Lt => "<",
                Operator::Lte => "<=",
                Operator::Contains => return Some(json!({"in": [value, field]})),
                Operator::Exists => return Some(json!({"!=": [field, null]})),
                Operator::StartsWith | Operator::EndsWith | Operator::IsEmpty => return None,
            };
            Some(json!({operator: [field, value]}))
        }
    }
}

fn read_condition(expression: Value) -> Condition {
    simple_condition(&expression).unwrap_or(Condition::JsonLogic { expression })
}

fn simple_condition(expression: &Value) -> Option<Condition> {
    let (operator, arguments) = expression.as_object()?.iter().next()?;
    let arguments = arguments.as_array()?;
    if matches!(operator.as_str(), "and" | "or") {
        let rules = arguments
            .iter()
            .map(simple_condition)
            .collect::<Option<_>>()?;
        return Some(match operator.as_str() {
            "and" => Condition::And { rules },
            _ => Condition::Or { rules },
        });
    }
    let [left, right] = arguments.as_slice() else {
        return None;
    };
    let rule = |field: &Value, operator, value: Option<&Value>| {
        Some(Condition::Rule {
            field: reference(field)?.to_owned(),
            operator,
            value: value.cloned(),
        })
    };
    match (operator.as_str(), right) {
        ("!=", Value::Null) => rule(left, Operator::Exists, None),
        ("==", Value::String(_)) => rule(left, Operator::Eq, Some(right)),
        ("!=", Value::String(_)) => rule(left, Operator::Neq, Some(right)),
        ("in", _) if left.is_string() => rule(right, Operator::Contains, Some(left)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scope::Scope;

    fn pin(template_id: Uuid, version: i32, sender: Option<&str>) -> Pin {
        Pin {
            template_id,
            version,
            sender: sender.map(str::to_owned),
        }
    }

    fn parse(steps: Value, connections: Value) -> Graph {
        Graph::parse(
            serde_json::from_value(steps).unwrap(),
            serde_json::from_value(connections).unwrap(),
        )
        .unwrap()
    }

    #[test]
    fn typescript_definitions_survive_a_round_trip() {
        let template = Uuid::new_v4();
        let definition = json!({
            "trigger": "user.created",
            "entry": "hello",
            "steps": [
                {"id": "hello", "name": "Say hello", "type": "send_email", "from": "Acme <hi@example.com>",
                 "template_id": template, "template_version": 2, "next": "pause"},
                {"id": "pause", "name": "Pause", "type": "wait", "seconds": 86400, "next": "paid"},
                {"id": "paid", "name": "Paid?", "type": "wait_for_event", "event": "order.paid",
                 "timeout_seconds": 3600, "next": "big", "on_timeout": null},
                {"id": "big", "name": "Big order?", "type": "condition",
                 "condition": {"and": [{"==": [{"var": "event.plan"}, "pro"]}, {">": [{"var": "event.total"}, 10]}]},
                 "then": null, "else": "hello_again"},
                {"id": "hello_again", "name": "Again", "type": "wait", "seconds": 90, "next": null}
            ]
        });
        let graph = read(&definition).unwrap();
        assert_eq!(graph.trigger(), Some(("trigger", "user.created")));
        assert_eq!(graph.next("paid", Branch::Timeout), None);
        assert_eq!(
            graph.next("big", Branch::ConditionNotMet),
            Some("hello_again")
        );
        let pins = [("hello".to_owned(), pin(template, 2, None))].into();
        assert_eq!(write(&graph, &pins), definition);
        assert!(
            read(
                &json!({"trigger": "x", "entry": "a", "steps": [{"id": "a", "type": "teleport"}]})
            )
            .is_err()
        );
    }

    #[test]
    fn steps_beyond_the_typescript_format_stay_readable() {
        let graph = parse(
            json!([
                {"key": "start", "type": "trigger", "config": {"event_name": "user.created"}},
                {"key": "list", "type": "add_to_segment", "config": {"segment_id": "78261eea-8f8b-4381-83c6-79fa7120f1cf"}},
                {"key": "check", "type": "condition", "config": {"type": "rule", "field": "contact.email", "operator": "ends_with", "value": "@example.org"}},
                {"key": "mail", "type": "send_email", "config": {"template": {"id": "welcome", "variables": {"plan": {"var": "event.plan"}}}}}
            ]),
            json!([
                {"from": "start", "to": "list"}, {"from": "list", "to": "check"},
                {"from": "check", "to": "mail", "type": "condition_met"}
            ]),
        );
        let pins = [(
            "mail".to_owned(),
            pin(Uuid::nil(), 1, Some("hi@example.com")),
        )]
        .into();
        assert_eq!(
            write(&graph, &pins),
            json!({"trigger": "user.created", "entry": "list", "steps": [
                {"id": "list", "name": "list", "type": "add_to_segment", "segment_id": "78261eea-8f8b-4381-83c6-79fa7120f1cf", "next": "check"},
                {"id": "check", "name": "check", "type": "condition",
                 "condition": {"type": "rule", "field": "contact.email", "operator": "ends_with", "value": "@example.org"},
                 "then": "mail", "else": null},
                {"id": "mail", "name": "mail", "type": "send_email", "from": "hi@example.com", "template_id": Uuid::nil(), "template_version": 1,
                 "variables": {"plan": {"var": "event.plan"}}, "next": null}
            ]})
        );
    }

    #[test]
    fn translated_conditions_mean_the_same() {
        let scopes = [
            json!({}),
            json!({"plan": "pro"}),
            json!({"plan": "pro plus", "total": 5}),
        ];
        for expression in [
            json!({"==": [{"var": "event.plan"}, "pro"]}),
            json!({"!=": [{"var": "event.plan"}, "pro"]}),
            json!({"!=": [{"var": "event.total"}, null]}),
            json!({"in": ["pro", {"var": "event.plan"}]}),
            json!({"or": [{"==": [{"var": "event.plan"}, "x"]}, {"!=": [{"var": "event.total"}, null]}]}),
        ] {
            let condition = read_condition(expression.clone());
            assert!(!matches!(condition, Condition::JsonLogic { .. }));
            assert_eq!(write_condition(&condition), Some(expression.clone()));
            for event in &scopes {
                let scope = Scope {
                    event: event.clone(),
                    ..Scope::default()
                };
                assert_eq!(
                    condition.matches(&scope, &scope),
                    json_logic::matches(&expression, &scope),
                    "{expression} {event}"
                );
            }
        }
        assert!(matches!(
            read_condition(json!({"<": [{"var": "event.total"}, 5]})),
            Condition::JsonLogic { .. }
        ));
    }
}
