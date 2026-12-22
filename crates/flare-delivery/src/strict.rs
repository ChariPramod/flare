use flare_core::{ApiError, Result};
use serde_json::{Map, Value};
use uuid::Uuid;

const EMAIL: &[&str] = &[
    "from",
    "traffic_class",
    "to",
    "cc",
    "bcc",
    "reply_to",
    "subject",
    "template",
    "html",
    "text",
    "headers",
    "attachments",
    "tags",
    "scheduled_at",
];
const ATTACHMENT: &[&str] = &["filename", "content", "path", "content_type", "content_id"];
const TEMPLATE: &[&str] = &["id", "version", "variables"];
const TAG: &[&str] = &["name", "value"];
const MAX_VARIABLE: usize = 4000;
const MAX_VARIABLE_NAME: usize = 64;
const MAX_SCHEDULE: usize = 100;
const RESERVED_VARIABLES: &[&str] = &[
    "constructor",
    "prototype",
    "__proto__",
    "FLARE_UNSUBSCRIBE_URL",
];

pub fn check(request: &Value, has_sender: bool) -> Result<()> {
    let email = object("email", request)?;
    known("email", email, EMAIL)?;
    if !has_sender && !email.contains_key("from") {
        return Err(ApiError::missing_field("from"));
    }
    for field in ["to", "cc", "bcc", "reply_to"] {
        if email
            .get(field)
            .is_some_and(|value| value.as_array().is_some_and(Vec::is_empty))
        {
            return Err(invalid(field, "expected at least one address"));
        }
    }
    let schedule = email.get("scheduled_at").and_then(Value::as_str);
    if schedule.is_some_and(|value| value.is_empty() || value.len() > MAX_SCHEDULE) {
        return Err(invalid("scheduled_at", "expected 1 to 100 characters"));
    }
    if let Some(template) = email.get("template") {
        check_template(template)?;
    }
    for (index, file) in items(email, "attachments")?.iter().enumerate() {
        let path = format!("attachments.{index}");
        let file = object(&path, file)?;
        known(&path, file, ATTACHMENT)?;
        if file
            .get("filename")
            .and_then(Value::as_str)
            .is_none_or(str::is_empty)
        {
            return Err(ApiError::missing_field(&format!("{path}.filename")));
        }
        if file.get("content").is_some_and(|value| !value.is_string()) {
            return Err(invalid(&format!("{path}.content"), "expected base64 text"));
        }
    }
    for (index, tag) in items(email, "tags")?.iter().enumerate() {
        let path = format!("tags.{index}");
        known(&path, object(&path, tag)?, TAG)?;
    }
    Ok(())
}

fn check_template(template: &Value) -> Result<()> {
    let template = object("template", template)?;
    known("template", template, TEMPLATE)?;
    let id = template.get("id").and_then(Value::as_str);
    if id.is_none_or(|id| Uuid::parse_str(id).is_err()) {
        return Err(invalid("template.id", "expected a UUID"));
    }
    if template
        .get("version")
        .is_some_and(|version| version.as_i64().is_none_or(|version| version < 1))
    {
        return Err(invalid("template.version", "expected a positive number"));
    }
    let Some(variables) = template.get("variables") else {
        return Ok(());
    };
    for (name, value) in object("template.variables", variables)? {
        let path = format!("template.variables.{name}");
        if !is_variable(name) {
            return Err(invalid(
                &path,
                "expected a name of letters, digits and underscores",
            ));
        }
        let accepted = match value {
            Value::String(text) => text.chars().count() <= MAX_VARIABLE,
            Value::Array(_) | Value::Object(_) => false,
            _ => true,
        };
        if !accepted {
            return Err(invalid(&path, "expected text, a number or true or false"));
        }
    }
    Ok(())
}

fn is_variable(name: &str) -> bool {
    name.len() <= MAX_VARIABLE_NAME
        && name.starts_with(|first: char| first.is_ascii_alphabetic())
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
        && !RESERVED_VARIABLES.contains(&name)
}

fn invalid(field: &str, expected: &str) -> ApiError {
    ApiError::validation(format!("Invalid `{field}` field: {expected}."))
}

fn object<'a>(path: &str, value: &'a Value) -> Result<&'a Map<String, Value>> {
    value
        .as_object()
        .ok_or_else(|| invalid(path, "expected an object"))
}

fn items<'a>(email: &'a Map<String, Value>, field: &str) -> Result<&'a [Value]> {
    match email.get(field) {
        None => Ok(&[]),
        Some(Value::Array(items)) => Ok(items),
        Some(_) => Err(invalid(field, "expected an array")),
    }
}

fn known(path: &str, value: &Map<String, Value>, fields: &[&str]) -> Result<()> {
    for (name, value) in value {
        if !fields.contains(&name.as_str()) {
            return Err(ApiError::validation(format!(
                "Unknown field `{name}` in `{path}`."
            )));
        }
        if value.is_null() {
            return Err(ApiError::validation(format!(
                "The `{name}` field in `{path}` cannot be null. Leave it out instead."
            )));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn with(changes: Value) -> Result<()> {
        let mut email =
            json!({"from": "a@example.com", "to": ["b@example.org"], "subject": "Hi", "text": "x"});
        email
            .as_object_mut()
            .unwrap()
            .extend(changes.as_object().unwrap().clone());
        check(&email, false)
    }

    #[test]
    fn a_documented_email_passes() {
        with(json!({
            "traffic_class": "transactional",
            "template": {"id": "7f0e4a52-6a43-4a30-9a0c-3a4f6d0a1c55", "version": 2, "variables": {"name": "Ada", "total": 3, "note": null}},
            "attachments": [{"filename": "a.txt", "content": "aGk="}],
            "tags": [{"name": "kind", "value": "receipt"}],
        }))
        .unwrap();
    }

    #[test]
    fn unknown_empty_and_misplaced_fields_are_refused() {
        for changes in [
            json!({"track": true}),
            json!({"replyTo": "r@example.com"}),
            json!({"cc": null}),
            json!({"to": []}),
            json!({"scheduled_at": "x".repeat(101)}),
            json!({"template": {"id": "welcome"}}),
            json!({"template": {"id": "7f0e4a52-6a43-4a30-9a0c-3a4f6d0a1c55", "version": 0}}),
            json!({"template": {"id": "7f0e4a52-6a43-4a30-9a0c-3a4f6d0a1c55", "variables": {"__proto__": "x"}}}),
            json!({"template": {"id": "7f0e4a52-6a43-4a30-9a0c-3a4f6d0a1c55", "variables": {"list": [1]}}}),
            json!({"attachments": [{"content": "aGk="}]}),
            json!({"attachments": [{"filename": "a", "content": [1, 2]}]}),
            json!({"attachments": {"filename": "a"}}),
            json!({"tags": [{"name": "a", "value": "b", "extra": 1}]}),
        ] {
            assert!(with(changes.clone()).is_err(), "{changes}");
        }
        assert!(check(&json!([]), false).is_err());
    }
}
