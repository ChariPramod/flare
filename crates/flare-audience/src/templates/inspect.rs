use super::{Content, Kind, RESERVED, VersionRow, content_of, find};
use anyhow::Context;
use axum::{
    Json,
    extract::{Path, State},
};
use flare_core::{ApiError, App, Body, Params, Principal, Result};
use flare_delivery::submit::render_parts;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use similar::{ChangeTag, TextDiff};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::LazyLock,
    time::Duration,
};
use tokio::task::spawn_blocking;

const MAX_DIFF_TIME: Duration = Duration::from_secs(2);
const UNSUBSCRIBE_URLS: [&str; 2] = ["FLARE_UNSUBSCRIBE_URL", "RESEND_UNSUBSCRIBE_URL"];
const NUMERIC: [&str; 6] = ["currency", "number", "round", "times", "plus", "abs"];
const FALLBACKS: [&str; 2] = ["default", "fallback"];

static TAG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?s)\{\{\{.*?\}\}\}|\{\{.*?\}\}|\{%.*?%\}").expect("valid pattern")
});
static LOOP: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\{%[-+]?\s*for\s+(\w+)\s+in\s+([\w.]+)").expect("valid pattern")
});
static FIELD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\b(\w+)\.(\w+)").expect("valid pattern"));

struct Tag<'a> {
    part: &'static str,
    line: usize,
    code: &'a str,
}

impl Tag<'_> {
    fn mentions(&self, name: &str) -> bool {
        let joined = |c: char| c.is_alphanumeric() || c == '_' || c == '.';
        self.code.match_indices(name).any(|(start, _)| {
            let after = &self.code[start + name.len()..];
            !self.code[..start].ends_with(joined)
                && !after.starts_with(|c: char| c.is_alphanumeric() || c == '_')
        })
    }

    fn filters(&self) -> impl Iterator<Item = &str> {
        self.code.split('|').skip(1).map(|filter| {
            let filter = filter.trim_start();
            let end = filter
                .find(|c: char| !c.is_alphanumeric() && c != '_')
                .unwrap_or(filter.len());
            &filter[..end]
        })
    }

    fn uses(&self, filters: &[&str]) -> bool {
        self.filters().any(|filter| filters.contains(&filter))
    }

    fn tolerates_absence(&self) -> bool {
        let condition = self
            .code
            .strip_prefix("{%")
            .map(|code| code.trim_start_matches(['-', '+']).trim_start())
            .is_some_and(|code| code.starts_with("if ") || code.starts_with("elif "));
        let inline = self.code.starts_with("{{{") && self.code.contains('|');
        condition || inline || self.uses(&FALLBACKS)
    }
}

fn parts(content: &Content) -> [(&'static str, &str); 3] {
    [
        ("subject", content.subject.as_deref().unwrap_or_default()),
        ("html", content.html.as_str()),
        ("text", content.text.as_deref().unwrap_or_default()),
    ]
}

fn tags(content: &Content) -> Vec<Tag<'_>> {
    let mut tags = Vec::new();
    for (part, source) in parts(content) {
        let (mut line, mut position) = (1, 0);
        for found in TAG.find_iter(source) {
            line += source[position..found.start()].matches('\n').count();
            position = found.start();
            tags.push(Tag {
                part,
                line,
                code: found.as_str(),
            });
        }
    }
    tags
}

fn has_value(values: &Map<String, Value>, path: &str) -> bool {
    let mut names = path.split('.');
    let mut value = names.next().and_then(|name| values.get(name));
    for name in names {
        value = value.and_then(|value| value.get(name));
    }
    value.is_some_and(|value| !value.is_null())
}

#[derive(Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub struct Missing {
    name: String,
    part: &'static str,
    line: usize,
}

pub fn missing(content: &Content, values: &Map<String, Value>) -> Result<BTreeSet<Missing>> {
    let tags = tags(content);
    let absent = content.used()?;
    let absent = absent.iter().filter(|name| !has_value(values, name));
    Ok(absent
        .flat_map(|name| {
            tags.iter()
                .filter(|tag| tag.mentions(name) && !tag.tolerates_absence())
                .map(|tag| Missing {
                    name: name.clone(),
                    part: tag.part,
                    line: tag.line,
                })
        })
        .collect())
}

#[derive(Deserialize)]
pub struct Render {
    #[serde(default)]
    variables: Map<String, Value>,
    version: Option<i32>,
}

pub async fn render(
    State(app): State<App>,
    principal: Principal,
    Path(template): Path<String>,
    Body(body): Body<Render>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let template = find(&mut tx, &template).await?;
    let content = content_of(&mut tx, &template, body.version).await?;
    tx.commit().await?;
    let mut values = content.fallbacks();
    values.extend(body.variables);
    let missing = missing(&content, &values)?;
    let (subject, html, text) = spawn_blocking(move || {
        render_parts(
            content.subject.as_deref().unwrap_or_default(),
            &content.html,
            content.text.as_deref(),
            &values,
        )
    })
    .await
    .context("rendering stopped")??;
    Ok(Json(json!({
        "object": "template_render",
        "subject": subject,
        "html": html,
        "text": text,
        "missing_variables": missing,
    })))
}

struct Usage {
    kind: Kind,
    example: Value,
    used_in: BTreeSet<&'static str>,
}

fn fields_of(tags: &[Tag<'_>], owner: &str) -> Map<String, Value> {
    tags.iter()
        .flat_map(|tag| FIELD.captures_iter(tag.code))
        .filter(|found| &found[1] == owner)
        .map(|found| {
            let field = found[2].to_owned();
            let example = scalar(tags, &format!("{owner}.{field}"), &field).1;
            (field, example)
        })
        .collect()
}

fn scalar(tags: &[Tag<'_>], path: &str, name: &str) -> (Kind, Value) {
    let uses = |filters: &[&str]| {
        tags.iter()
            .any(|tag| tag.mentions(path) && tag.uses(filters))
    };
    if uses(&["date"]) {
        (Kind::String, "2026-12-31".into())
    } else if uses(&NUMERIC) {
        (Kind::Number, 1.into())
    } else {
        (Kind::String, name.into())
    }
}

fn usage(tags: &[Tag<'_>], name: &str) -> Usage {
    let used_in = tags
        .iter()
        .filter(|tag| tag.mentions(name))
        .map(|tag| tag.part)
        .collect();
    let item = tags
        .iter()
        .filter_map(|tag| LOOP.captures(tag.code))
        .find(|found| &found[2] == name);
    if let Some(found) = item {
        let fields = fields_of(tags, &found[1]);
        let item = if fields.is_empty() {
            Value::from("item")
        } else {
            Value::Object(fields)
        };
        return Usage {
            kind: Kind::List,
            example: json!([item]),
            used_in,
        };
    }
    let fields = fields_of(tags, name);
    let (kind, example) = if fields.is_empty() {
        scalar(tags, name, name)
    } else {
        (Kind::Object, Value::Object(fields))
    };
    Usage {
        kind,
        example,
        used_in,
    }
}

#[derive(Deserialize)]
pub struct Version {
    version: Option<i32>,
}

pub async fn variables(
    State(app): State<App>,
    principal: Principal,
    Path(template): Path<String>,
    Params(query): Params<Version>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let template = find(&mut tx, &template).await?;
    let content = content_of(&mut tx, &template, query.version).await?;
    Ok(Json(describe(&content)?))
}

fn describe(content: &Content) -> Result<Value> {
    let tags = tags(content);
    let mut names: BTreeSet<String> = content
        .used()?
        .iter()
        .map(|name| name.split('.').next().unwrap_or(name).to_owned())
        .collect();
    let defined: BTreeMap<&str, _> = content
        .variables
        .iter()
        .map(|variable| (variable.key.as_str(), variable))
        .collect();
    names.extend(defined.keys().map(|&name| name.to_owned()));
    let mut example = Map::new();
    let mut data = Vec::new();
    for name in names {
        let usage = usage(&tags, &name);
        let variable = defined.get(name.as_str());
        let kind = variable.map_or(usage.kind, |variable| variable.r#type);
        let fallback = variable.map_or(&Value::Null, |variable| &variable.fallback_value);
        let sample = match (fallback, kind) {
            (Value::Null, Kind::Number) => 1.into(),
            (Value::Null, Kind::Boolean) => true.into(),
            (Value::Null, _) if kind == usage.kind => usage.example,
            (Value::Null, Kind::Object) => json!({}),
            (Value::Null, Kind::List) => json!([]),
            (Value::Null, Kind::String) => name.as_str().into(),
            (value, _) => value.clone(),
        };
        let provided =
            RESERVED.contains(&name.as_str()) || UNSUBSCRIBE_URLS.contains(&name.as_str());
        data.push(json!({
            "key": name,
            "type": kind,
            "fallback_value": fallback,
            "required": fallback.is_null() && !provided && !usage.used_in.is_empty(),
            "provided": provided,
            "used_in": usage.used_in,
        }));
        example.insert(name, sample);
    }
    Ok(json!({"object": "template_variables", "data": data, "example": example}))
}

fn compare(before: &str, after: &str, names: (&str, &str)) -> Value {
    if before == after {
        return json!({"changed": false, "additions": 0, "deletions": 0, "diff": null});
    }
    let diff = TextDiff::configure()
        .timeout(MAX_DIFF_TIME)
        .diff_lines(before, after);
    let count = |tag: ChangeTag| {
        diff.iter_all_changes()
            .filter(|change| change.tag() == tag)
            .count()
    };
    json!({
        "changed": true,
        "additions": count(ChangeTag::Insert),
        "deletions": count(ChangeTag::Delete),
        "diff": diff.unified_diff().header(names.0, names.1).to_string(),
    })
}

pub async fn diff(
    State(app): State<App>,
    principal: Principal,
    Path((template, from, to)): Path<(String, i32, i32)>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let template = find(&mut tx, &template).await?;
    let mut contents = Vec::with_capacity(2);
    for version in [from, to] {
        contents.push(
            VersionRow::find(&mut tx, template.id, version)
                .await?
                .map(VersionRow::content)
                .ok_or_else(|| ApiError::not_found(&format!("Template version {version}")))?,
        );
    }
    tx.commit().await?;
    let value = spawn_blocking(move || {
        let names = (format!("version {from}"), format!("version {to}"));
        let mut value = json!({"object": "template_diff", "from": from, "to": to});
        for ((part, before), (_, after)) in parts(&contents[0]).into_iter().zip(parts(&contents[1]))
        {
            value[part] = compare(before, after, (&names.0, &names.1));
        }
        value
    })
    .await
    .context("comparing stopped")?;
    Ok(Json(value))
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn content(html: &str) -> Content {
        Content {
            id: Uuid::nil(),
            subject: Some("Hi {{ name }}".into()),
            html: html.into(),
            text: None,
            from: None,
            reply_to: Vec::new(),
            variables: Vec::new(),
        }
    }

    const ORDER: &str = "<p>{{ name }}</p>\n{% if note %}{{ note }}{% endif %}\n{% for item in items %}{{ item.title }} {{ item.price|currency }}{% endfor %}\n{{ order.total|currency }} {{ order.on|date }} {{{plan|free}}}";

    #[test]
    fn missing_variables_are_found_by_line() {
        let values = json!({"name": "Ada", "order": {"on": null, "total": 3}});
        let found = missing(&content(ORDER), values.as_object().unwrap()).unwrap();
        let found: Vec<(&str, usize)> = found
            .iter()
            .map(|missing| (missing.name.as_str(), missing.line))
            .collect();
        assert_eq!(found, [("items", 3), ("note", 2), ("order.on", 4)]);
    }

    #[test]
    fn the_example_renders_without_missing_variables() {
        let content = content(ORDER);
        let described = describe(&content).unwrap();
        let example = described["example"].as_object().unwrap();
        assert_eq!(example["items"], json!([{"title": "title", "price": 1}]));
        assert_eq!(example["order"], json!({"total": 1, "on": "2026-12-31"}));
        assert!(missing(&content, example).unwrap().is_empty());
        let (_, html, _) = render_parts("x", &content.html, None, example).unwrap();
        assert!(html.contains("$1.00 December 31, 2026 plan"), "{html}");
        let types: Vec<&str> = described["data"]
            .as_array()
            .unwrap()
            .iter()
            .map(|variable| variable["type"].as_str().unwrap())
            .collect();
        assert_eq!(types, ["list", "string", "string", "object", "string"]);
    }

    #[test]
    fn differences_are_shown_line_by_line() {
        let same = compare("a\nb", "a\nb", ("version 1", "version 2"));
        assert_eq!(same["changed"], false);
        let other = compare("a\nb\n", "a\nc\nd\n", ("version 1", "version 2"));
        assert_eq!(
            (&other["additions"], &other["deletions"]),
            (&json!(2), &json!(1))
        );
        let diff = other["diff"].as_str().unwrap();
        assert!(diff.starts_with("--- version 1\n+++ version 2\n"), "{diff}");
        assert!(diff.contains("-b\n+c\n+d\n"), "{diff}");
    }
}
