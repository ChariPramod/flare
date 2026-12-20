use crate::scope::Scope;
use serde_json::{Value, json};
use std::cmp::Ordering;

const MAX_DEPTH: usize = 12;
const MAX_ITEMS: usize = 20;
const MAX_TEXT: usize = 4000;
const OPERATORS: &[&str] = &[
    "var", "==", "===", "!=", "!==", ">", ">=", "<", "<=", "!", "!!", "and", "or", "in",
];

pub fn is_supported(value: &Value) -> bool {
    supported_at(value, 0)
}

fn supported_at(value: &Value, depth: usize) -> bool {
    if depth > MAX_DEPTH {
        return false;
    }
    match value {
        Value::String(text) => text.len() <= MAX_TEXT,
        Value::Array(items) => {
            items.len() <= MAX_ITEMS && items.iter().all(|item| supported_at(item, depth + 1))
        }
        Value::Object(fields) => {
            fields.len() == 1
                && fields.iter().all(|(operator, arguments)| {
                    OPERATORS.contains(&operator.as_str()) && supported_at(arguments, depth + 1)
                })
        }
        _ => true,
    }
}

pub fn variables(value: &Value) -> Vec<&str> {
    match value {
        Value::Array(items) => items.iter().flat_map(variables).collect(),
        Value::Object(fields) => fields
            .iter()
            .flat_map(
                |(operator, arguments)| match (operator.as_str(), arguments) {
                    ("var", Value::String(path)) => vec![path.as_str()],
                    ("var", Value::Array(items)) => {
                        items.first().and_then(Value::as_str).into_iter().collect()
                    }
                    (_, arguments) => variables(arguments),
                },
            )
            .collect(),
        _ => Vec::new(),
    }
}

pub fn matches(expression: &Value, scope: &Scope) -> bool {
    expression.is_null() || truthy(&apply(expression, scope))
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(value) => *value,
        Value::Number(value) => value.as_f64() != Some(0.0),
        Value::String(value) => !value.is_empty(),
        Value::Array(items) => !items.is_empty(),
        Value::Object(_) => true,
    }
}

fn apply(expression: &Value, scope: &Scope) -> Value {
    let (operator, arguments) = match expression {
        Value::Array(items) => {
            return items.iter().map(|item| apply(item, scope)).collect();
        }
        Value::Object(fields) if fields.len() == 1 => match fields.iter().next() {
            Some(found) => found,
            None => return Value::Null,
        },
        other => return other.clone(),
    };
    let arguments = match arguments {
        Value::Array(items) => items.as_slice(),
        single => std::slice::from_ref(single),
    };
    match operator.as_str() {
        "and" | "or" => {
            let stop = operator == "or";
            let mut last = Value::Null;
            for argument in arguments {
                last = apply(argument, scope);
                if truthy(&last) == stop {
                    break;
                }
            }
            return last;
        }
        _ => {}
    }
    let values: Vec<Value> = arguments.iter().map(|item| apply(item, scope)).collect();
    let at = |index: usize| values.get(index).unwrap_or(&Value::Null);
    let ordered = |accepts: fn(Ordering) -> bool| {
        values
            .windows(2)
            .all(|pair| compare(&pair[0], &pair[1]).is_some_and(accepts))
            && values.len() > 1
    };
    match operator.as_str() {
        "var" => at(0)
            .as_str()
            .and_then(|path| scope.get(path))
            .unwrap_or(at(1))
            .clone(),
        "==" => json!(loosely_equal(at(0), at(1))),
        "!=" => json!(!loosely_equal(at(0), at(1))),
        "===" => json!(strictly_equal(at(0), at(1))),
        "!==" => json!(!strictly_equal(at(0), at(1))),
        ">" => json!(ordered(Ordering::is_gt)),
        ">=" => json!(ordered(Ordering::is_ge)),
        "<" => json!(ordered(Ordering::is_lt)),
        "<=" => json!(ordered(Ordering::is_le)),
        "!" => json!(!truthy(at(0))),
        "!!" => json!(truthy(at(0))),
        "in" => json!(contains(at(1), at(0))),
        _ => Value::Null,
    }
}

fn contains(haystack: &Value, needle: &Value) -> bool {
    match haystack {
        Value::Array(items) => items.iter().any(|item| strictly_equal(item, needle)),
        Value::String(text) => match needle {
            Value::String(needle) => text.contains(needle.as_str()),
            other => text.contains(&other.to_string()),
        },
        _ => false,
    }
}

fn number(value: &Value) -> Option<f64> {
    match value {
        Value::Null => Some(0.0),
        Value::Bool(value) => Some(f64::from(u8::from(*value))),
        Value::Number(value) => value.as_f64(),
        Value::String(text) if text.trim().is_empty() => Some(0.0),
        Value::String(text) => text.trim().parse().ok(),
        _ => None,
    }
}

fn strictly_equal(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Number(left), Value::Number(right)) => left.as_f64() == right.as_f64(),
        (Value::Array(_) | Value::Object(_), _) => false,
        _ => left == right,
    }
}

fn loosely_equal(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Null, Value::Null) => true,
        (Value::Null, _) | (_, Value::Null) => false,
        (Value::String(_), Value::String(_)) | (Value::Bool(_), Value::Bool(_)) => left == right,
        _ => number(left).is_some_and(|value| number(right) == Some(value)),
    }
}

fn compare(left: &Value, right: &Value) -> Option<Ordering> {
    match (left, right) {
        (Value::String(left), Value::String(right)) => Some(left.cmp(right)),
        _ => number(left)?.partial_cmp(&number(right)?),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follows_the_typescript_evaluator() {
        let scope = Scope {
            contact: json!({"email": "a@example.org", "unsubscribed": false}),
            event: json!({"plan": "paid", "amount": "12", "tags": ["a", "b"], "zero": 0}),
            ..Scope::default()
        };
        for (expression, expected) in [
            (json!({"==": [{"var": "event.plan"}, "paid"]}), true),
            (json!({"==": [{"var": "event.amount"}, 12]}), true),
            (json!({"===": [{"var": "event.amount"}, 12]}), false),
            (json!({">": [{"var": "event.amount"}, 9]}), true),
            (json!({"<": [1, {"var": "event.amount"}, 20]}), true),
            (json!({"in": ["b", {"var": "event.tags"}]}), true),
            (json!({"in": ["example", {"var": "contact.email"}]}), true),
            (json!({"!": {"var": "event.zero"}}), true),
            (json!({"!!": [{"var": "event.missing"}]}), false),
            (json!({"==": [{"var": "event.missing"}, null]}), true),
            (json!({"==": [{"var": ["event.missing", "x"]}, "x"]}), true),
            (
                json!({"and": [true, {"var": "contact.unsubscribed"}]}),
                false,
            ),
            (json!({"or": [false, {"!=": [1, 2]}]}), true),
            (json!(null), true),
        ] {
            assert_eq!(matches(&expression, &scope), expected, "{expression}");
        }
    }

    #[test]
    fn refuses_unknown_operators_and_finds_variables() {
        assert!(is_supported(
            &json!({"and": [{"var": "event.a"}, {">": [1, 2]}]})
        ));
        assert!(!is_supported(&json!({"log": "x"})));
        assert!(!is_supported(&json!({"==": [1, 1], "!=": [1, 2]})));
        let expression =
            json!({"and": [{"==": [{"var": "event.a"}, 1]}, {"!": {"var": ["contact.b", 2]}}]});
        assert_eq!(variables(&expression), ["event.a", "contact.b"]);
    }
}
