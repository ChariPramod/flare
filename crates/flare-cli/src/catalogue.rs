use serde_json::{Map, Value, json};
use std::sync::LazyLock;

const ROOT: &str = include_str!("../../flare-server/src/openapi.json");
const DASHBOARD: &str = include_str!("../../../docs/api/openapi.json");
const METHODS: [&str; 5] = ["get", "post", "put", "patch", "delete"];

static ALL: LazyLock<Vec<Operation>> = LazyLock::new(|| {
    let mut found = read(ROOT);
    let dashboard = read(DASHBOARD);
    for operation in dashboard {
        if found.iter().all(|known| known.id != operation.id) {
            found.push(operation);
        }
    }
    found
});

pub struct Operation {
    pub id: String,
    pub name: String,
    pub method: String,
    pub path: String,
    pub summary: String,
    pub description: String,
    pub parameters: Vec<Value>,
    pub body: Vec<String>,
    pub reads: bool,
    pub takes_key: bool,
}

pub fn all() -> &'static [Operation] {
    &ALL
}

pub fn find(id: &str) -> Option<&'static Operation> {
    let id = id.trim();
    all()
        .iter()
        .find(|operation| operation.id.eq_ignore_ascii_case(id) || operation.name == id)
}

fn spaced(name: &str) -> String {
    let mut text = String::new();
    for character in name.chars() {
        if character.is_uppercase() {
            text.push(' ');
        }
        text.push(character.to_ascii_lowercase());
    }
    text
}

fn resolve<'a>(document: &'a Value, value: &'a Value) -> &'a Value {
    value["$ref"]
        .as_str()
        .and_then(|reference| document.pointer(reference.trim_start_matches('#')))
        .unwrap_or(value)
}

fn parameter(document: &Value, parameter: &Value) -> Option<Value> {
    let parameter = resolve(document, parameter);
    let place = parameter["in"].as_str()?;
    if !matches!(place, "path" | "query") {
        return None;
    }
    let mut described = Map::new();
    described.insert("name".into(), parameter["name"].clone());
    described.insert("in".into(), place.into());
    if parameter["required"] == true {
        described.insert("required".into(), true.into());
    }
    let schema = resolve(document, &parameter["schema"]);
    if schema["enum"].is_array() {
        described.insert("values".into(), schema["enum"].clone());
    }
    Some(described.into())
}

fn read(document: &str) -> Vec<Operation> {
    let document: Value = serde_json::from_str(document).unwrap_or_default();
    let mut found = Vec::new();
    for (path, methods) in document["paths"].as_object().into_iter().flatten() {
        for (method, operation) in methods.as_object().into_iter().flatten() {
            if !METHODS.contains(&method.as_str()) {
                continue;
            }
            let text = |name: &str| operation[name].as_str().unwrap_or_default().to_owned();
            let name = text("operationId");
            let tag = operation["tags"][0].as_str().unwrap_or_default();
            let access = operation["x-flare-access"].as_str();
            let summary = match access {
                Some(_) => {
                    let action = name.rsplit('_').next().unwrap_or_default();
                    format!("{tag}:{}", spaced(&format!(" {action}")).replace("  ", " "))
                }
                None => text("summary"),
            };
            let shared = methods["parameters"].as_array().into_iter().flatten();
            let own = operation["parameters"].as_array().into_iter().flatten();
            let parameters = shared
                .chain(own)
                .filter_map(|item| parameter(&document, item))
                .collect();
            let content = &resolve(&document, &operation["requestBody"])["content"];
            let schema = resolve(&document, &content["application/json"]["schema"]);
            let body = schema["properties"].as_object().into_iter().flatten();
            let method = method.to_ascii_uppercase();
            let security = &operation["security"];
            found.push(Operation {
                id: format!("{method} {path}"),
                name,
                path: path.clone(),
                summary,
                description: text("description"),
                parameters,
                body: body.map(|(name, _)| name.clone()).collect(),
                reads: access.map_or(method == "GET", |access| access == "read"),
                takes_key: security.as_array().is_none_or(|ways| {
                    ways.iter()
                        .any(|way| way["key"].is_array() || way["ApiKey"].is_array())
                }),
                method,
            });
        }
    }
    found
}

impl Operation {
    pub fn describe(&self) -> Value {
        let mut described = json!({"id": self.id, "summary": self.summary});
        if !self.parameters.is_empty() {
            described["parameters"] = json!(self.parameters);
        }
        if !self.body.is_empty() {
            described["body"] = json!(self.body);
        }
        described
    }

    fn score(&self, words: &[String]) -> usize {
        let places = [
            (4, self.summary.to_lowercase()),
            (3, self.id.to_lowercase()),
            (2, spaced(&self.name)),
            (1, self.description.to_lowercase()),
        ];
        words
            .iter()
            .map(|word| {
                let stem = word.strip_suffix('s').unwrap_or(word);
                places
                    .iter()
                    .find(|(_, text)| text.contains(stem))
                    .map_or(0, |(weight, _)| weight + 4)
            })
            .sum()
    }
}

pub fn search<'a>(
    operations: impl Iterator<Item = &'a Operation>,
    query: &str,
) -> Vec<&'a Operation> {
    let words: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
    if words.is_empty() {
        return operations.collect();
    }
    let mut found: Vec<(usize, &Operation)> = operations
        .map(|operation| (operation.score(&words), operation))
        .filter(|(score, _)| *score > 0)
        .collect();
    found.sort_by_key(|(score, operation)| (std::cmp::Reverse(*score), operation.path.len()));
    let best = found.first().map_or(0, |(score, _)| *score);
    found
        .into_iter()
        .take_while(|(score, _)| score * 2 > best)
        .map(|(_, operation)| operation)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_descriptions_are_read_and_searchable() {
        assert!(all().len() > 400, "{}", all().len());
        let first = |words: &str| search(all().iter(), words)[0].id.as_str();
        assert_eq!(first("dead letters list"), "GET /v1/dead-letters");
        assert_eq!(first("cancel many emails"), "POST /emails/cancel");
        let found = find("DeadLettersController_list").unwrap();
        assert_eq!(found.id, "GET /v1/dead-letters");
        assert!(found.reads && found.takes_key);
        assert!(!find("delete /domains/{id}").unwrap().reads);
        assert!(!find("GET /health").unwrap().takes_key);
        assert!(search(all().iter(), "zzzz").is_empty());
    }
}
