use crate::{
    json_logic,
    scope::{Scope, reference},
};
use chrono::{DateTime, NaiveDate, NaiveTime, Utc};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::cmp::Ordering;

const MAX_DEPTH: usize = 10;
const MAX_RULES: usize = 100;
const MAX_NODES: usize = 500;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Operator {
    Eq,
    Neq,
    Gt,
    Gte,
    Lt,
    Lte,
    Contains,
    StartsWith,
    EndsWith,
    Exists,
    IsEmpty,
}

impl Operator {
    fn needs_value(self) -> bool {
        !matches!(self, Self::Exists | Self::IsEmpty)
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Condition {
    Rule {
        field: String,
        operator: Operator,
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        value: Option<Value>,
    },
    And {
        rules: Vec<Condition>,
    },
    Or {
        rules: Vec<Condition>,
    },
    JsonLogic {
        expression: Value,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Field,
    Value,
}

pub fn present<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(deserializer).map(Some)
}

impl Condition {
    pub fn check(&self) -> Result<(), String> {
        if self.nodes() > MAX_NODES {
            return Err(format!(
                "The condition is too large. It can have at most {MAX_NODES} rules, groups and expression values."
            ));
        }
        self.check_at(0)
    }

    fn nodes(&self) -> usize {
        match self {
            Self::Rule { .. } => 1,
            Self::And { rules } | Self::Or { rules } => {
                1 + rules.iter().map(Self::nodes).sum::<usize>()
            }
            Self::JsonLogic { expression } => json_logic::nodes(expression),
        }
    }

    fn check_at(&self, depth: usize) -> Result<(), String> {
        match self {
            Self::Rule {
                field,
                operator,
                value,
            } => {
                if operator.needs_value() && value.is_none() {
                    return Err(format!("The rule on `{field}` needs a `value`."));
                }
                match value {
                    Some(Value::Array(_)) => Err(format!(
                        "The rule on `{field}` compares with one value, not a list."
                    )),
                    Some(value @ Value::Object(_)) if reference(value).is_none() => Err(format!(
                        "The `value` of the rule on `{field}` must be a fixed value or a reference such as {{ \"var\": \"event.plan\" }}."
                    )),
                    _ => Ok(()),
                }
            }
            Self::And { rules } | Self::Or { rules } => {
                if rules.is_empty() || rules.len() > MAX_RULES {
                    return Err(format!("A group needs between 1 and {MAX_RULES} `rules`."));
                }
                if depth == MAX_DEPTH {
                    return Err(format!("Groups can be nested at most {MAX_DEPTH} deep."));
                }
                rules.iter().try_for_each(|rule| rule.check_at(depth + 1))
            }
            Self::JsonLogic { expression } => json_logic::is_supported(expression)
                .then_some(())
                .ok_or_else(|| {
                    "The `expression` is too large or uses an unsupported operator.".into()
                }),
        }
    }

    pub fn references(&self) -> Vec<(Side, &str)> {
        match self {
            Self::Rule { field, value, .. } => {
                let mut found = vec![(Side::Field, field.as_str())];
                found.extend(
                    value
                        .as_ref()
                        .and_then(reference)
                        .map(|path| (Side::Value, path)),
                );
                found
            }
            Self::And { rules } | Self::Or { rules } => {
                rules.iter().flat_map(Self::references).collect()
            }
            Self::JsonLogic { expression } => json_logic::variables(expression)
                .into_iter()
                .map(|path| (Side::Field, path))
                .collect(),
        }
    }

    pub fn matches(&self, fields: &Scope, values: &Scope) -> bool {
        match self {
            Self::Rule {
                field,
                operator,
                value,
            } => {
                let found = fields.get(field).unwrap_or(&Value::Null);
                let Some(expected) = values.resolve(value.as_ref().unwrap_or(&Value::Null)) else {
                    return false;
                };
                holds(found, *operator, expected)
            }
            Self::And { rules } => rules.iter().all(|rule| rule.matches(fields, values)),
            Self::Or { rules } => rules.iter().any(|rule| rule.matches(fields, values)),
            Self::JsonLogic { expression } => json_logic::matches(expression, fields),
        }
    }
}

fn holds(found: &Value, operator: Operator, expected: &Value) -> bool {
    let ordered = |accepts: fn(Ordering) -> bool| compare(found, expected).is_some_and(accepts);
    match operator {
        Operator::Eq => equal(found, expected),
        Operator::Neq => !equal(found, expected),
        Operator::Gt => ordered(Ordering::is_gt),
        Operator::Gte => ordered(Ordering::is_ge),
        Operator::Lt => ordered(Ordering::is_lt),
        Operator::Lte => ordered(Ordering::is_le),
        Operator::Contains => match found {
            Value::Array(items) => items.iter().any(|item| equal(item, expected)),
            found => both_text(found, expected, |text, part| text.contains(part)),
        },
        Operator::StartsWith => both_text(found, expected, |text, part| text.starts_with(part)),
        Operator::EndsWith => both_text(found, expected, |text, part| text.ends_with(part)),
        Operator::Exists => !found.is_null(),
        Operator::IsEmpty => match found {
            Value::Null => true,
            Value::String(text) => text.is_empty(),
            Value::Array(items) => items.is_empty(),
            Value::Object(fields) => fields.is_empty(),
            _ => false,
        },
    }
}

fn both_text(found: &Value, expected: &Value, test: fn(&str, &str) -> bool) -> bool {
    match (found.as_str(), expected) {
        (Some(text), Value::String(part)) => test(text, part),
        (Some(text), Value::Number(part)) => test(text, &part.to_string()),
        _ => false,
    }
}

fn number(value: &Value) -> Option<f64> {
    match value {
        Value::Number(value) => value.as_f64(),
        Value::String(text) => text.trim().parse().ok(),
        _ => None,
    }
}

fn instant(value: &Value) -> Option<DateTime<Utc>> {
    let text = value.as_str()?;
    DateTime::parse_from_rfc3339(text)
        .map(|at| at.with_timezone(&Utc))
        .ok()
        .or_else(|| {
            let day = NaiveDate::parse_from_str(text, "%Y-%m-%d").ok()?;
            Some(day.and_time(NaiveTime::MIN).and_utc())
        })
}

fn equal(left: &Value, right: &Value) -> bool {
    let numeric = left.is_number() || right.is_number();
    if numeric && let (Some(left), Some(right)) = (number(left), number(right)) {
        return left == right;
    }
    left == right
}

fn compare(left: &Value, right: &Value) -> Option<Ordering> {
    if let (Some(left), Some(right)) = (number(left), number(right)) {
        return left.partial_cmp(&right);
    }
    if let (Some(left), Some(right)) = (instant(left), instant(right)) {
        return Some(left.cmp(&right));
    }
    Some(left.as_str()?.cmp(right.as_str()?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn condition(value: Value) -> Condition {
        serde_json::from_value(value).unwrap()
    }

    fn scope() -> Scope {
        Scope {
            contact: json!({"email": "ada@example.org", "properties": {"company": "Acme", "seats": "12"}}),
            event: json!({"plan": "pro", "amount": 100, "due": "2026-12-20", "tags": ["new", 5], "note": ""}),
            wait_events: [("order.paid".to_owned(), json!({"order_id": 7}))].into(),
            steps: [("welcome".to_owned(), json!({"opened": true}))].into(),
        }
    }

    #[test]
    fn operators_compare_numbers_text_dates_and_references() {
        let scope = scope();
        for (field, operator, value, expected) in [
            ("event.plan", "eq", json!("pro"), true),
            ("event.plan", "neq", json!("pro"), false),
            ("event.missing", "neq", json!("pro"), true),
            ("event.missing", "eq", json!(null), true),
            ("event.amount", "eq", json!("100"), true),
            ("event.amount", "gte", json!(100.0), true),
            ("event.amount", "gt", json!(100), false),
            ("contact.properties.seats", "gt", json!(9), true),
            ("event.due", "lt", json!("2026-12-20T08:00:00Z"), true),
            ("event.plan", "lte", json!("pro"), true),
            ("event.missing", "lt", json!(5), false),
            ("event.tags", "contains", json!(5), true),
            ("contact.email", "contains", json!("example"), true),
            ("contact.email", "starts_with", json!("ada@"), true),
            ("contact.email", "ends_with", json!(".com"), false),
            ("event.amount", "starts_with", json!("1"), false),
            ("wait_events.order.paid.order_id", "eq", json!(7), true),
            ("steps.welcome.opened", "eq", json!(true), true),
            ("event.amount", "eq", json!({"var": "event.amount"}), true),
            (
                "event.amount",
                "neq",
                json!({"var": "event.missing"}),
                false,
            ),
        ] {
            let rule = condition(
                json!({"type": "rule", "field": field, "operator": operator, "value": value}),
            );
            assert_eq!(
                rule.matches(&scope, &scope),
                expected,
                "{field} {operator} {value}"
            );
        }
        for (field, operator, expected) in [
            ("event.plan", "exists", true),
            ("event.missing", "exists", false),
            ("event.note", "is_empty", true),
            ("event.missing", "is_empty", true),
            ("event.amount", "is_empty", false),
        ] {
            let rule = condition(json!({"type": "rule", "field": field, "operator": operator}));
            rule.check().unwrap();
            assert_eq!(rule.matches(&scope, &scope), expected, "{field} {operator}");
        }
    }

    #[test]
    fn groups_nest_and_a_filter_reads_two_payloads() {
        let nested = condition(json!({"type": "and", "rules": [
            {"type": "rule", "field": "event.plan", "operator": "eq", "value": "pro"},
            {"type": "or", "rules": [
                {"type": "rule", "field": "event.amount", "operator": "lt", "value": 5},
                {"type": "rule", "field": "contact.properties.company", "operator": "eq", "value": "Acme"}
            ]}
        ]}));
        assert!(nested.matches(&scope(), &scope()));
        let filter = condition(
            json!({"type": "rule", "field": "event.order", "operator": "eq", "value": {"var": "event.order"}}),
        );
        let incoming = |order: u32| Scope {
            event: json!({ "order": order }),
            ..Scope::default()
        };
        assert!(filter.matches(&incoming(1), &incoming(1)));
        assert!(!filter.matches(&incoming(2), &incoming(1)));
    }

    #[test]
    fn malformed_rules_are_refused() {
        for bad in [
            json!({"type": "and", "rules": []}),
            json!({"type": "rule", "field": "event.a", "operator": "eq"}),
            json!({"type": "rule", "field": "event.a", "operator": "eq", "value": [1]}),
            json!({"type": "rule", "field": "event.a", "operator": "eq", "value": {"x": 1}}),
            json!({"type": "json_logic", "expression": {"log": 1}}),
        ] {
            assert!(condition(bad.clone()).check().is_err(), "{bad}");
        }
        let mut deep = json!({"type": "rule", "field": "event.a", "operator": "exists"});
        for _ in 0..12 {
            deep = json!({"type": "and", "rules": [deep]});
        }
        assert!(condition(deep).check().is_err());
        let typo = serde_json::from_value::<Condition>(
            json!({"type": "rule", "field": "a", "operator": "equals"}),
        );
        assert!(typo.is_err());
    }
}
