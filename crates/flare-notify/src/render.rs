use crate::{
    content::RESERVED,
    model::{Controls, Step, StepKind},
};
use flare_mail::template::{self, Format};
use regex::Regex;
use serde::Serialize;
use serde_json::{Map, Value, json};
use std::{fmt, sync::LazyLock};

const OPERATIONAL: [&str; 5] = [
    "skip",
    "editorType",
    "layoutId",
    "disableOutputSanitization",
    "continueOnFailure",
];
const OPTIONAL_PROFILE: [&str; 9] = [
    "subscriberId",
    "firstName",
    "lastName",
    "email",
    "phone",
    "avatar",
    "locale",
    "timezone",
    "data",
];

static TRANSLATED_HTML: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"\{{\{{\s*payload\.{RESERVED}\.(html_[a-z0-9_]+)\s*\}}\}}"
    ))
    .expect("the pattern is valid")
});

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct RenderError {
    pub step: String,
    pub field: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub variable: Option<String>,
    pub message: String,
}

impl fmt::Display for RenderError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

pub fn profile(mut profile: Value) -> Value {
    if let Some(fields) = profile.as_object_mut() {
        for name in OPTIONAL_PROFILE {
            fields.entry(name).or_insert(Value::Null);
        }
    }
    profile
}

fn present(scope: &Map<String, Value>, path: &str) -> bool {
    let mut parts = path.split('.');
    let first = parts.next().and_then(|name| scope.get(name));
    parts
        .try_fold(first, |value, part| match value? {
            Value::Object(fields) => fields.get(part).map(Some),
            Value::Array(items) => items.get(part.parse::<usize>().ok()?).map(Some),
            _ => None,
        })
        .flatten()
        .is_some()
}

fn has_fallback(source: &str, path: &str) -> bool {
    source.match_indices(path).any(|(start, _)| {
        let after = source[start + path.len()..].trim_start();
        let default = after.strip_prefix('|').is_some_and(|rest| {
            let rest = rest.trim_start();
            source[..start].trim_end().ends_with("{{{")
                || rest.starts_with("default")
                || rest.starts_with("fallback")
        });
        let opened = source[..start].rfind(['{', '}']);
        let tested = opened.is_some_and(|open| {
            let tag = source[open + 1..start].trim_start_matches(['%', '-', '+', ' ']);
            tag.starts_with("if ") || tag.starts_with("elif ")
        });
        default || tested
    })
}

fn missing(source: &str, scope: &Map<String, Value>) -> Option<String> {
    template::variables(source)
        .ok()?
        .into_iter()
        .find(|path| !present(scope, path) && !has_fallback(source, path))
}

pub struct Renderer<'a> {
    pub step: &'a str,
    pub scope: &'a Map<String, Value>,
}

impl Renderer<'_> {
    pub fn text(
        &self,
        field: &str,
        source: &str,
        format: Format,
    ) -> Result<String, Box<RenderError>> {
        let fail = |variable: Option<String>, message: String| {
            Box::new(RenderError {
                step: self.step.to_owned(),
                field: field.to_owned(),
                variable,
                message,
            })
        };
        if !source.contains('{') {
            return Ok(source.to_owned());
        }
        if let Some(path) = missing(source, self.scope) {
            let message = format!(
                "The step \"{}\" uses `{path}` in its `{field}`, but this run has no such value. Send it, or write `{{{{ {path}|default('…') }}}}`.",
                self.step
            );
            return Err(fail(Some(path), message));
        }
        let source = match format {
            Format::Html => {
                TRANSLATED_HTML.replace_all(source, format!("{{{{payload.{RESERVED}.$1|safe}}}}"))
            }
            Format::Text => source.into(),
        };
        template::render(&source, self.scope, format).map_err(|error| {
            fail(
                None,
                format!(
                    "The step \"{}\" can't render its `{field}`: {error}",
                    self.step
                ),
            )
        })
    }

    fn value(&self, field: &str, value: &Value) -> Result<Value, Box<RenderError>> {
        Ok(match value {
            Value::String(source) => json!(self.text(field, source, Format::Text)?),
            Value::Array(items) => Value::Array(
                items
                    .iter()
                    .enumerate()
                    .map(|(index, item)| self.value(&format!("{field}[{index}]"), item))
                    .collect::<Result<_, _>>()?,
            ),
            Value::Object(fields) => Value::Object(
                fields
                    .iter()
                    .map(|(name, item)| {
                        let rendered = self.value(&format!("{field}.{name}"), item)?;
                        Ok((name.clone(), rendered))
                    })
                    .collect::<Result<_, Box<RenderError>>>()?,
            ),
            other => other.clone(),
        })
    }

    fn request_body(&self, source: &str) -> Result<Value, Box<RenderError>> {
        match serde_json::from_str(source) {
            Ok(parsed @ (Value::Object(_) | Value::Array(_))) => self
                .value("body", &parsed)
                .map(|body| json!(body.to_string())),
            _ => self.text("body", source, Format::Text).map(Value::String),
        }
    }

    pub fn controls(&self, step: &Step, given: &Controls) -> Result<Controls, Box<RenderError>> {
        given
            .iter()
            .filter(|(name, _)| !OPERATIONAL.contains(&name.as_str()))
            .map(|(name, value)| {
                let rendered = match (step.kind, name.as_str(), value) {
                    (StepKind::Email, "body", Value::String(source)) => {
                        json!(self.text(name, source, Format::Html)?)
                    }
                    (StepKind::HttpRequest, "body", Value::String(source)) => {
                        self.request_body(source)?
                    }
                    _ => self.value(name, value)?,
                };
                Ok((name.clone(), rendered))
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn step(kind: &str, controls: Value) -> Step {
        serde_json::from_value(
            json!({"stepId": "mail", "name": "Mail", "type": kind, "controlValues": controls}),
        )
        .unwrap()
    }

    fn render(step: &Step) -> Result<Controls, Box<RenderError>> {
        let scope = json!({
            "payload": {"name": "<Ada>", "quote": "say \"hi\"", RESERVED: {"html_hi": "a &amp; b"}, "items": [1]},
            "subscriber": profile(json!({"subscriberId": "ada"})),
        });
        let renderer = Renderer {
            step: &step.step_id,
            scope: scope.as_object().unwrap(),
        };
        renderer.controls(step, &step.control_values)
    }

    #[test]
    fn html_is_escaped_once() {
        let rendered = render(&step(
            "email",
            json!({"subject": "Hi {{payload.name}}{{subscriber.firstName}}", "skip": {"var": "{{x}}"},
                "body": "{{payload.name}} {{payload.__flare_i18n.html_hi}}"}),
        ))
        .unwrap();
        assert_eq!(rendered["subject"], "Hi <Ada>");
        assert_eq!(rendered["body"], "&lt;Ada&gt; a &amp; b");
        assert!(!rendered.contains_key("skip"));
    }

    #[test]
    fn a_missing_variable_is_named() {
        let error = render(&step(
            "email",
            json!({"subject": "ok", "body": "{{payload.nmae}}"}),
        ))
        .unwrap_err();
        assert_eq!(error.step, "mail");
        assert_eq!(error.field, "body");
        assert_eq!(error.variable.as_deref(), Some("payload.nmae"));
        assert!(error.message.contains("payload.nmae"));
        let nested = render(&step(
            "http_request",
            json!({"headers": {"x": "{{subscriber.plan}}"}}),
        ))
        .unwrap_err();
        assert_eq!(nested.field, "headers.x");
        for source in [
            "{{payload.nmae|default('you')}}",
            "{{ payload.nmae | fallback('you') }}",
            "{{{payload.nmae|you}}}",
            "{% if payload.nmae %}Hi {{ payload.nmae }}{% endif %}",
            "{% for item in payload.items %}{{ item }}{% endfor %}",
        ] {
            assert!(
                render(&step("sms", json!({"body": source}))).is_ok(),
                "{source}"
            );
        }
        let broken = render(&step("sms", json!({"body": "{{ payload.name|shout }}"}))).unwrap_err();
        assert!(broken.message.contains("`body`"), "{}", broken.message);
    }

    #[test]
    fn values_cannot_break_a_json_body() {
        let body = |source: &str| {
            render(&step("http_request", json!({"body": source}))).unwrap()["body"].clone()
        };
        assert_eq!(
            body(r#"{"q":"{{payload.quote}}"}"#),
            r#"{"q":"say \"hi\""}"#
        );
        assert_eq!(body("q={{payload.quote}}"), "q=say \"hi\"");
    }
}
