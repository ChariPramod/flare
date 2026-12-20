use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Root {
    Event,
    Contact,
    WaitEvents,
    Steps,
}

#[derive(Clone, Debug, Default)]
pub struct Scope {
    pub contact: Value,
    pub event: Value,
    pub wait_events: BTreeMap<String, Value>,
    pub steps: BTreeMap<String, Value>,
}

pub fn parse_path(path: &str) -> Option<(Root, &str)> {
    let (root, rest) = path.split_once('.')?;
    let root = match root {
        "event" => Root::Event,
        "contact" => Root::Contact,
        "wait_events" => Root::WaitEvents,
        "steps" => Root::Steps,
        _ => return None,
    };
    (!rest.split('.').any(str::is_empty)).then_some((root, rest))
}

pub fn split_key<'a>(
    path: &'a str,
    keys: impl Iterator<Item = &'a str>,
) -> Option<(&'a str, &'a str)> {
    keys.filter_map(|key| {
        let rest = path.strip_prefix(key)?.strip_prefix('.')?;
        Some((key, rest))
    })
    .max_by_key(|(key, _)| key.len())
}

fn walk<'a>(value: &'a Value, path: &str) -> Option<&'a Value> {
    path.split('.').try_fold(value, |value, part| match value {
        Value::Object(fields) => fields.get(part),
        Value::Array(items) => items.get(part.parse::<usize>().ok()?),
        _ => None,
    })
}

fn within<'a>(values: &'a BTreeMap<String, Value>, path: &'a str) -> Option<&'a Value> {
    let (key, rest) = split_key(path, values.keys().map(String::as_str))?;
    walk(values.get(key)?, rest)
}

impl Scope {
    pub fn get<'a>(&'a self, path: &'a str) -> Option<&'a Value> {
        let (root, rest) = parse_path(path)?;
        match root {
            Root::Event => walk(&self.event, rest),
            Root::Contact => walk(&self.contact, rest),
            Root::WaitEvents => within(&self.wait_events, rest),
            Root::Steps => within(&self.steps, rest),
        }
        .filter(|value| !value.is_null())
    }

    pub fn resolve(&self, value: &Value) -> Option<Value> {
        match reference(value) {
            Some(path) => self.get(path).cloned(),
            None => Some(value.clone()),
        }
    }
}

pub fn reference(value: &Value) -> Option<&str> {
    value.as_object()?.get("var")?.as_str()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn paths_reach_nested_data_and_dotted_event_names() {
        let scope = Scope {
            contact: json!({"email": "a@example.org", "properties": {"company": "Acme"}}),
            event: json!({"items": [{"sku": "x"}], "gone": null}),
            wait_events: [
                ("order".to_owned(), json!({"shipped": {"id": "wrong"}})),
                ("order.shipped".to_owned(), json!({"id": 7})),
            ]
            .into(),
            steps: [("look_up".to_owned(), json!({"response": {"vip": true}}))].into(),
        };
        for (path, expected) in [
            ("contact.properties.company", Some(json!("Acme"))),
            ("event.items.0.sku", Some(json!("x"))),
            ("event.items.1.sku", None),
            ("event.gone", None),
            ("wait_events.order.shipped.id", Some(json!(7))),
            ("steps.look_up.response.vip", Some(json!(true))),
            ("payload.items", None),
            ("event", None),
            ("event.", None),
        ] {
            assert_eq!(scope.get(path).cloned(), expected, "{path}");
        }
        assert_eq!(scope.resolve(&json!({"var": "event.gone"})), None);
        assert_eq!(scope.resolve(&json!("fixed")), Some(json!("fixed")));
    }
}
