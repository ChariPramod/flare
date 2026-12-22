use serde_json::{Map, Number, Value, json};
use std::{borrow::Cow, cell::Cell, cmp::Ordering};

const BUDGET: u32 = 50_000;

type Evaluated = Result<Value, String>;

pub fn holds(expression: &Value, data: &Value) -> Result<bool, String> {
    if expression.is_null() {
        return Ok(true);
    }
    let evaluator = Evaluator {
        left: Cell::new(BUDGET),
    };
    evaluator
        .apply(expression, data)
        .map(|value| truthy(&value))
}

pub fn check(expression: &Value) -> Result<(), String> {
    holds(expression, &json!({})).map(|_| ())
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(value) => *value,
        Value::Number(value) => value.as_f64().is_some_and(|number| number != 0.0),
        Value::String(value) => !value.is_empty(),
        Value::Array(items) => !items.is_empty(),
        Value::Object(_) => true,
    }
}

fn text(value: &Value) -> Cow<'_, str> {
    match value {
        Value::String(text) => Cow::Borrowed(text),
        Value::Array(items) => Cow::Owned(
            items
                .iter()
                .map(|item| match item {
                    Value::Null => Cow::Borrowed(""),
                    item => text(item),
                })
                .collect::<Vec<_>>()
                .join(","),
        ),
        Value::Object(_) => Cow::Borrowed("[object Object]"),
        other => Cow::Owned(other.to_string()),
    }
}

fn number(value: &Value) -> f64 {
    match value {
        Value::Null => 0.0,
        Value::Bool(value) => f64::from(u8::from(*value)),
        Value::Number(value) => value.as_f64().unwrap_or(f64::NAN),
        Value::Object(_) => f64::NAN,
        Value::String(_) | Value::Array(_) => {
            let text = text(value);
            match text.trim() {
                "" => 0.0,
                text => text.parse().unwrap_or(f64::NAN),
            }
        }
    }
}

fn from_number(value: f64) -> Value {
    if value.fract() == 0.0 && value.abs() < 9e15 {
        return json!(value as i64);
    }
    Number::from_f64(value).map_or(Value::Null, Value::Number)
}

fn same(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Number(left), Value::Number(right)) => left.as_f64() == right.as_f64(),
        (Value::Array(_), Value::Array(_)) | (Value::Object(_), Value::Object(_)) => false,
        _ => left == right,
    }
}

fn equal(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Null, Value::Null) => true,
        (Value::Null, _) | (_, Value::Null) => false,
        (Value::String(_), Value::String(_))
        | (Value::Array(_) | Value::Object(_), Value::Array(_) | Value::Object(_)) => {
            same(left, right)
        }
        (Value::String(left), other @ (Value::Array(_) | Value::Object(_)))
        | (other @ (Value::Array(_) | Value::Object(_)), Value::String(left)) => {
            *left == text(other)
        }
        _ => number(left) == number(right),
    }
}

fn compare(left: &Value, right: &Value) -> Option<Ordering> {
    let primitive = |value: &Value| matches!(value, Value::String(_) | Value::Array(_));
    if primitive(left) && primitive(right) {
        return Some(text(left).cmp(&text(right)));
    }
    number(left).partial_cmp(&number(right))
}

fn ordered(values: &[Value], allowed: &[Ordering]) -> bool {
    values.len() > 1
        && values.windows(2).all(|pair| {
            compare(&pair[0], &pair[1]).is_some_and(|ordering| allowed.contains(&ordering))
        })
}

fn read<'a>(data: &'a Value, path: &Value) -> Option<&'a Value> {
    let path = match path {
        Value::Null => return Some(data),
        path => text(path),
    };
    if path.is_empty() {
        return Some(data);
    }
    path.split('.').try_fold(data, |value, part| match value {
        Value::Object(fields) => fields.get(part),
        Value::Array(items) => items.get(part.parse::<usize>().ok()?),
        _ => None,
    })
}

fn absent(data: &Value, names: &[Value]) -> Vec<Value> {
    names
        .iter()
        .filter(|name| match read(data, name) {
            None | Some(Value::Null) => true,
            Some(Value::String(text)) => text.is_empty(),
            Some(_) => false,
        })
        .cloned()
        .collect()
}

fn substring(values: &[Value]) -> String {
    let chars: Vec<char> = values
        .first()
        .map(text)
        .unwrap_or_default()
        .chars()
        .collect();
    let size = chars.len() as f64;
    let position = |value: &Value| {
        let at = number(value).trunc();
        let at = if at < 0.0 { size + at } else { at };
        at.clamp(0.0, size) as usize
    };
    let start = values.get(1).map_or(0, position);
    let end = match values.get(2) {
        None | Some(Value::Null) => chars.len(),
        Some(length) if number(length) < 0.0 => position(length),
        Some(length) => (start as f64 + number(length).trunc()).clamp(0.0, size) as usize,
    };
    chars[start..end.max(start)].iter().collect()
}

struct Evaluator {
    left: Cell<u32>,
}

impl Evaluator {
    fn spend(&self) -> Result<(), String> {
        let left = self
            .left
            .get()
            .checked_sub(1)
            .ok_or("the condition does too much work")?;
        self.left.set(left);
        Ok(())
    }

    fn apply(&self, expression: &Value, data: &Value) -> Evaluated {
        self.spend()?;
        let (operator, given) = match expression {
            Value::Array(items) => {
                return items
                    .iter()
                    .map(|item| self.apply(item, data))
                    .collect::<Result<Vec<_>, _>>()
                    .map(Value::Array);
            }
            Value::Object(fields) => match single(fields) {
                Some(found) => found,
                None => return Ok(expression.clone()),
            },
            other => return Ok(other.clone()),
        };
        let arguments = match given {
            Value::Array(items) => items.as_slice(),
            one => std::slice::from_ref(one),
        };
        if let Some(value) = self.lazy(operator, arguments, data) {
            return value;
        }
        let values = arguments
            .iter()
            .map(|argument| self.apply(argument, data))
            .collect::<Result<Vec<_>, _>>()?;
        operate(operator, &values, data)
    }

    fn lazy(&self, operator: &str, arguments: &[Value], data: &Value) -> Option<Evaluated> {
        Some(match operator {
            "if" | "?:" => self.branch(arguments, data),
            "and" => self.decide(arguments, data, false),
            "or" => self.decide(arguments, data, true),
            "filter" | "map" | "all" | "none" | "some" => self.each(operator, arguments, data),
            "reduce" => self.reduce(arguments, data),
            _ => return None,
        })
    }

    fn branch(&self, arguments: &[Value], data: &Value) -> Evaluated {
        for pair in arguments.chunks(2) {
            match pair {
                [condition, then] => {
                    if truthy(&self.apply(condition, data)?) {
                        return self.apply(then, data);
                    }
                }
                [otherwise] => return self.apply(otherwise, data),
                _ => {}
            }
        }
        Ok(Value::Null)
    }

    fn decide(&self, arguments: &[Value], data: &Value, stop_at: bool) -> Evaluated {
        let mut last = Value::Null;
        for argument in arguments {
            last = self.apply(argument, data)?;
            if truthy(&last) == stop_at {
                break;
            }
        }
        Ok(last)
    }

    fn items(&self, arguments: &[Value], data: &Value) -> Result<Vec<Value>, String> {
        Ok(match arguments.first() {
            Some(list) => match self.apply(list, data)? {
                Value::Array(items) => items,
                _ => Vec::new(),
            },
            None => Vec::new(),
        })
    }

    fn each(&self, operator: &str, arguments: &[Value], data: &Value) -> Evaluated {
        let items = self.items(arguments, data)?;
        let rule = arguments.get(1).unwrap_or(&Value::Null);
        let results = items
            .iter()
            .map(|item| self.apply(rule, item))
            .collect::<Result<Vec<_>, _>>()?;
        let passed = results.iter().filter(|value| truthy(value)).count();
        Ok(match operator {
            "map" => Value::Array(results),
            "all" => json!(!items.is_empty() && passed == items.len()),
            "none" => json!(passed == 0),
            "some" => json!(passed > 0),
            _ => Value::Array(
                items
                    .into_iter()
                    .zip(&results)
                    .filter(|(_, kept)| truthy(kept))
                    .map(|(item, _)| item)
                    .collect(),
            ),
        })
    }

    fn reduce(&self, arguments: &[Value], data: &Value) -> Evaluated {
        let start = match arguments.get(2) {
            Some(start) => self.apply(start, data)?,
            None => Value::Null,
        };
        let rule = arguments.get(1).unwrap_or(&Value::Null);
        self.items(arguments, data)?
            .into_iter()
            .try_fold(start, |accumulator, current| {
                self.apply(
                    rule,
                    &json!({"accumulator": accumulator, "current": current}),
                )
            })
    }
}

fn single(fields: &Map<String, Value>) -> Option<(&str, &Value)> {
    match fields.len() {
        1 => fields
            .iter()
            .next()
            .map(|(name, value)| (name.as_str(), value)),
        _ => None,
    }
}

fn operate(operator: &str, values: &[Value], data: &Value) -> Evaluated {
    let at = |index: usize| values.get(index).unwrap_or(&Value::Null);
    let numbers = || values.iter().map(number);
    Ok(match operator {
        "var" => match read(data, at(0)) {
            None | Some(Value::Null) => at(1).clone(),
            Some(value) => value.clone(),
        },
        "missing" => {
            let names = match at(0) {
                Value::Array(names) => names,
                _ => values,
            };
            Value::Array(absent(data, names))
        }
        "missing_some" => {
            let names = at(1).as_array().map(Vec::as_slice).unwrap_or_default();
            let missing = absent(data, names);
            if (names.len() - missing.len()) as f64 >= number(at(0)) {
                json!([])
            } else {
                Value::Array(missing)
            }
        }
        "==" => json!(equal(at(0), at(1))),
        "===" => json!(same(at(0), at(1))),
        "!=" => json!(!equal(at(0), at(1))),
        "!==" => json!(!same(at(0), at(1))),
        "!" => json!(!truthy(at(0))),
        "!!" => json!(truthy(at(0))),
        ">" => json!(ordered(values, &[Ordering::Greater])),
        ">=" => json!(ordered(values, &[Ordering::Greater, Ordering::Equal])),
        "<" => json!(ordered(values, &[Ordering::Less])),
        "<=" => json!(ordered(values, &[Ordering::Less, Ordering::Equal])),
        "in" => json!(match at(1) {
            Value::String(whole) => whole.contains(text(at(0)).as_ref()),
            Value::Array(items) => items.iter().any(|item| same(item, at(0))),
            _ => false,
        }),
        "cat" => json!(values.iter().map(text).collect::<String>()),
        "substr" => json!(substring(values)),
        "merge" => Value::Array(
            values
                .iter()
                .flat_map(|value| match value {
                    Value::Array(items) => items.clone(),
                    other => vec![other.clone()],
                })
                .collect(),
        ),
        "+" => from_number(numbers().sum()),
        "*" => from_number(numbers().product()),
        "-" if values.len() < 2 => from_number(-number(at(0))),
        "-" => from_number(number(at(0)) - number(at(1))),
        "/" => from_number(number(at(0)) / number(at(1))),
        "%" => from_number(number(at(0)) % number(at(1))),
        "min" => numbers().reduce(f64::min).map_or(Value::Null, from_number),
        "max" => numbers().reduce(f64::max).map_or(Value::Null, from_number),
        other => return Err(format!("`{other}` is not a JSON Logic operator")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check(expression: Value, expected: Value) {
        let data = json!({"payload": {"plan": "pro", "seats": 5, "tags": ["a", "b"], "lines": [{"n": 1}, {"n": 4}]},
            "steps": {"in-app": {"read": false}}});
        let evaluator = Evaluator {
            left: Cell::new(BUDGET),
        };
        assert_eq!(
            evaluator.apply(&expression, &data).unwrap(),
            expected,
            "{expression}"
        );
    }

    #[test]
    fn operators_follow_json_logic() {
        for (expression, expected) in [
            (json!({"var": "payload.plan"}), json!("pro")),
            (json!({"var": ["payload.none", 7]}), json!(7)),
            (json!({"var": "payload.tags.1"}), json!("b")),
            (json!({"==": [{"var": "payload.seats"}, "5"]}), json!(true)),
            (
                json!({"===": [{"var": "payload.seats"}, "5"]}),
                json!(false),
            ),
            (json!({"==": [0, false]}), json!(true)),
            (json!({"==": [null, 0]}), json!(false)),
            (json!({"<": [1, {"var": "payload.seats"}, 10]}), json!(true)),
            (json!({">": ["b", "a"]}), json!(true)),
            (json!({"!": [{"var": "steps.in-app.read"}]}), json!(true)),
            (json!({"and": [1, 0, 3]}), json!(0)),
            (json!({"or": [0, "x", 3]}), json!("x")),
            (json!({"in": ["a", {"var": "payload.tags"}]}), json!(true)),
            (json!({"in": ["Spring", "Springfield"]}), json!(true)),
            (json!({"if": [false, 1, false, 2, 3]}), json!(3)),
            (
                json!({"cat": ["I love ", 2, " pies"]}),
                json!("I love 2 pies"),
            ),
            (json!({"substr": ["jsonlogic", -5]}), json!("logic")),
            (json!({"substr": ["jsonlogic", 4, -2]}), json!("log")),
            (json!({"+": ["3.14", 1]}), json!(4.140000000000001)),
            (json!({"-": 2}), json!(-2)),
            (json!({"%": [101, 2]}), json!(1)),
            (json!({"max": [1, 3, 2]}), json!(3)),
            (json!({"merge": [[1], 2]}), json!([1, 2])),
            (
                json!({"missing": ["payload.plan", "payload.none"]}),
                json!(["payload.none"]),
            ),
            (
                json!({"missing_some": [1, ["payload.plan", "payload.none"]]}),
                json!([]),
            ),
            (
                json!({"some": [{"var": "payload.lines"}, {">": [{"var": "n"}, 3]}]}),
                json!(true),
            ),
            (json!({"all": [[], true]}), json!(false)),
            (
                json!({"map": [{"var": "payload.lines"}, {"*": [{"var": "n"}, 2]}]}),
                json!([2, 8]),
            ),
            (
                json!({"reduce": [{"var": "payload.lines"}, {"+": [{"var": "current.n"}, {"var": "accumulator"}]}, 0]}),
                json!(5),
            ),
        ] {
            check(expression, expected);
        }
    }

    #[test]
    fn unknown_and_endless_conditions_are_errors() {
        assert!(holds(&json!({"shout": 1}), &Value::Null).is_err());
        assert!(holds(&Value::Null, &Value::Null).unwrap());
        let list = json!(vec![0; 400]);
        let nested = json!({"map": [{"var": "x"}, {"map": [list, 1]}]});
        assert!(holds(&nested, &json!({"x": vec![0; 400]})).is_err());
    }
}
