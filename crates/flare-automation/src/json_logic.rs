use crate::scope::Scope;
use serde_json::Value;
use std::cmp::Ordering;

static TRUE: Value = Value::Bool(true);
static FALSE: Value = Value::Bool(false);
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

pub fn nodes(value: &Value) -> usize {
    1 + match value {
        Value::Array(items) => items.iter().map(nodes).sum(),
        Value::Object(fields) => fields.values().map(nodes).sum(),
        _ => 0,
    }
}

pub fn matches(expression: &Value, scope: &Scope) -> bool {
    expression.is_null() || apply(expression, scope).truthy()
}

#[derive(Clone, Copy)]
enum Operand<'a> {
    Value(&'a Value),
    List(&'a [Value]),
}

impl<'a> Operand<'a> {
    fn flag(value: bool) -> Self {
        Self::Value(if value { &TRUE } else { &FALSE })
    }

    fn value(self) -> Option<&'a Value> {
        match self {
            Self::Value(value) => Some(value),
            Self::List(_) => None,
        }
    }

    fn truthy(self) -> bool {
        match self {
            Self::Value(Value::Null) => false,
            Self::Value(Value::Bool(value)) => *value,
            Self::Value(Value::Number(value)) => value.as_f64() != Some(0.0),
            Self::Value(Value::String(value)) => !value.is_empty(),
            Self::Value(Value::Array(items)) => !items.is_empty(),
            Self::Value(Value::Object(_)) => true,
            Self::List(items) => !items.is_empty(),
        }
    }

    fn compares(self, other: Self, test: fn(&Value, &Value) -> bool) -> bool {
        self.value()
            .zip(other.value())
            .is_some_and(|(left, right)| test(left, right))
    }
}

fn apply<'a>(expression: &'a Value, scope: &'a Scope) -> Operand<'a> {
    let (operator, arguments) = match expression {
        Value::Array(items) => return Operand::List(items),
        Value::Object(fields) if fields.len() == 1 => match fields.iter().next() {
            Some(found) => found,
            None => return Operand::Value(&Value::Null),
        },
        other => return Operand::Value(other),
    };
    let arguments = match arguments {
        Value::Array(items) => items.as_slice(),
        single => std::slice::from_ref(single),
    };
    if matches!(operator.as_str(), "and" | "or") {
        return first_to_decide(arguments, operator == "or", scope);
    }
    let values: Vec<Operand> = arguments.iter().map(|item| apply(item, scope)).collect();
    let at = |index: usize| {
        values
            .get(index)
            .copied()
            .unwrap_or(Operand::Value(&Value::Null))
    };
    let ordered = |test: fn(&Value, &Value) -> bool| {
        values.len() > 1
            && values
                .windows(2)
                .all(|pair| pair[0].compares(pair[1], test))
    };
    Operand::flag(match operator.as_str() {
        "var" => {
            return at(0)
                .value()
                .and_then(Value::as_str)
                .and_then(|path| scope.get(path))
                .map_or(at(1), Operand::Value);
        }
        "==" => at(0).compares(at(1), loosely_equal),
        "!=" => !at(0).compares(at(1), loosely_equal),
        "===" => at(0).compares(at(1), strictly_equal),
        "!==" => !at(0).compares(at(1), strictly_equal),
        ">" => ordered(|left, right| compare(left, right).is_some_and(Ordering::is_gt)),
        ">=" => ordered(|left, right| compare(left, right).is_some_and(Ordering::is_ge)),
        "<" => ordered(|left, right| compare(left, right).is_some_and(Ordering::is_lt)),
        "<=" => ordered(|left, right| compare(left, right).is_some_and(Ordering::is_le)),
        "!" => !at(0).truthy(),
        "!!" => at(0).truthy(),
        "in" => contains(at(1), at(0), scope),
        _ => return Operand::Value(&Value::Null),
    })
}

fn first_to_decide<'a>(arguments: &'a [Value], stop: bool, scope: &'a Scope) -> Operand<'a> {
    let mut last = Operand::Value(&Value::Null);
    for argument in arguments {
        last = apply(argument, scope);
        if last.truthy() == stop {
            break;
        }
    }
    last
}

fn contains(haystack: Operand, needle: Operand, scope: &Scope) -> bool {
    let Operand::Value(needle) = needle else {
        return false;
    };
    match haystack {
        Operand::List(items) => items
            .iter()
            .any(|item| apply(item, scope).compares(Operand::Value(needle), strictly_equal)),
        Operand::Value(Value::Array(items)) => {
            items.iter().any(|item| strictly_equal(item, needle))
        }
        Operand::Value(Value::String(text)) => match needle {
            Value::String(needle) => text.contains(needle.as_str()),
            Value::Array(_) | Value::Object(_) => false,
            other => text.contains(&other.to_string()),
        },
        Operand::Value(_) => false,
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
    use serde_json::json;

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
            (
                json!({"in": [{"var": "event.plan"}, ["free", {"var": "event.plan"}]]}),
                true,
            ),
            (
                json!({"in": ["pro", ["free", {"var": "event.plan"}]]}),
                false,
            ),
            (json!({"in": [["paid"], "paid"]}), false),
            (json!({"==": [["paid"], "paid"]}), false),
            (json!({"!=": [["paid"], null]}), true),
            (json!({"!!": [[]]}), false),
            (json!({"or": [false, [false]]}), true),
            (json!(null), true),
        ] {
            assert_eq!(matches(&expression, &scope), expected, "{expression}");
        }
    }

    #[test]
    fn variables_are_read_in_place() {
        let scope = Scope {
            event: json!({"list": vec![7; 1000]}),
            ..Scope::default()
        };
        let variable = json!({"var": "event.list"});
        for expression in [
            variable.clone(),
            json!({"or": [false, variable]}),
            json!({"var": ["event.missing", variable]}),
        ] {
            let found = apply(&expression, &scope).value().unwrap();
            assert!(std::ptr::eq(found, &scope.event["list"]), "{expression}");
        }
        let lists = json!([[variable, variable], variable]);
        assert!(matches!(apply(&lists, &scope), Operand::List(items) if items.len() == 2));
        assert_eq!(nodes(&lists), 8);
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
