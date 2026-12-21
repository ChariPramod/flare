use chrono::{DateTime, NaiveDate};
use flare_core::{ApiError, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

const MAX_FIELDS: usize = 100;
const MAX_FIELD_NAME: usize = 100;
const MAX_EVENT_NAME: usize = 255;
const RESERVED_PREFIX: &str = "resend:";

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FieldType {
    String,
    Number,
    Boolean,
    Date,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
pub struct Schema(pub BTreeMap<String, FieldType>);

fn is_date(text: &str) -> bool {
    DateTime::parse_from_rfc3339(text).is_ok()
        || NaiveDate::parse_from_str(text, "%Y-%m-%d").is_ok()
}

impl FieldType {
    pub fn described(self) -> &'static str {
        match self {
            Self::String => "a string",
            Self::Number => "a number",
            Self::Boolean => "a boolean",
            Self::Date => "an ISO 8601 date",
        }
    }

    pub fn coerce(self, value: &Value) -> Option<Value> {
        match (self, value) {
            (_, Value::Null)
            | (Self::String, Value::String(_))
            | (Self::Number, Value::Number(_))
            | (Self::Boolean, Value::Bool(_)) => Some(value.clone()),
            (Self::Date, Value::String(text)) => is_date(text).then(|| value.clone()),
            (Self::String, Value::Number(_) | Value::Bool(_)) => Some(json!(value.to_string())),
            (Self::Number, Value::String(text)) => match text.trim().parse::<i64>() {
                Ok(whole) => Some(json!(whole)),
                Err(_) => text
                    .trim()
                    .parse::<f64>()
                    .ok()
                    .filter(|number| number.is_finite())
                    .map(|number| json!(number)),
            },
            (Self::Boolean, Value::String(text)) => {
                text.trim().parse::<bool>().ok().map(Value::Bool)
            }
            _ => None,
        }
    }
}

impl Schema {
    pub fn parse(value: &Value) -> Result<Option<Self>> {
        let fields = match value {
            Value::Null => return Ok(None),
            Value::Object(fields) => fields,
            _ => {
                return Err(ApiError::validation(
                    "The `schema` must be an object of field names and types, or null.",
                ));
            }
        };
        if fields.len() > MAX_FIELDS {
            return Err(ApiError::validation(format!(
                "A `schema` can have at most {MAX_FIELDS} fields."
            )));
        }
        fields
            .iter()
            .map(|(name, kind)| {
                if name.is_empty() || name.len() > MAX_FIELD_NAME || name.contains('.') {
                    return Err(ApiError::validation(format!(
                        "Invalid schema field name \"{name}\". Use 1 to {MAX_FIELD_NAME} characters without dots."
                    )));
                }
                let kind = FieldType::deserialize(kind).map_err(|_| {
                    ApiError::validation(format!(
                        "The schema field \"{name}\" must have the type `string`, `number`, `boolean` or `date`."
                    ))
                })?;
                Ok((name.clone(), kind))
            })
            .collect::<Result<_>>()
            .map(|fields| Some(Self(fields)))
    }

    pub fn coerce(&self, event: &str, payload: &mut Map<String, Value>) -> Result<()> {
        let mut problems = Vec::new();
        for (name, kind) in &self.0 {
            let Some(value) = payload.get_mut(name) else {
                continue;
            };
            match kind.coerce(value) {
                Some(coerced) => *value = coerced,
                None => problems.push(format!("`payload.{name}` must be {}", kind.described())),
            }
        }
        if problems.is_empty() {
            return Ok(());
        }
        Err(ApiError::validation(format!(
            "The payload does not match the schema of \"{event}\": {}.",
            problems.join(", ")
        )))
    }
}

pub fn check_text(field: &str, value: &impl Serialize, max: usize) -> Result<()> {
    let text = serde_json::to_string(value)?;
    if text.contains("\\u0000") {
        return Err(ApiError::validation(
            "The request contains a null character, which can't be stored.",
        ));
    }
    if text.len() > max {
        return Err(ApiError::validation(format!(
            "The `{field}` must be at most {} KiB.",
            max / 1024
        )));
    }
    Ok(())
}

pub fn check_event_name(name: &str) -> Result<(), String> {
    if name.trim().is_empty()
        || name.chars().count() > MAX_EVENT_NAME
        || name.contains(char::is_control)
    {
        return Err(format!(
            "An event name must have between 1 and {MAX_EVENT_NAME} printable characters."
        ));
    }
    if name.starts_with(RESERVED_PREFIX) {
        return Err(format!(
            "Event names cannot start with `{RESERVED_PREFIX}`, which is reserved for system events."
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn payloads_are_coerced_and_errors_name_every_bad_field() {
        let schema = Schema::parse(
            &json!({"plan": "string", "amount": "number", "vip": "boolean", "due": "date"}),
        )
        .unwrap()
        .unwrap();
        let mut payload =
            json!({"plan": 5, "amount": "49.5", "vip": "true", "due": "2026-12-20", "extra": [1]});
        schema
            .coerce("order", payload.as_object_mut().unwrap())
            .unwrap();
        assert_eq!(
            payload,
            json!({"plan": "5", "amount": 49.5, "vip": true, "due": "2026-12-20", "extra": [1]})
        );
        let mut partial = json!({"amount": null});
        schema
            .coerce("order", partial.as_object_mut().unwrap())
            .unwrap();
        let mut wrong = json!({"plan": {}, "amount": "many", "due": "soon"});
        let error = schema
            .coerce("order", wrong.as_object_mut().unwrap())
            .unwrap_err();
        assert_eq!(
            error.message,
            "The payload does not match the schema of \"order\": `payload.amount` must be a number, `payload.due` must be an ISO 8601 date, `payload.plan` must be a string."
        );
    }

    #[test]
    fn schemas_are_flat_and_typed() {
        assert_eq!(Schema::parse(&Value::Null).unwrap(), None);
        for bad in [
            json!([]),
            json!({"a": "text"}),
            json!({"a": {"b": "string"}}),
            json!({"a.b": "string"}),
        ] {
            assert!(Schema::parse(&bad).is_err(), "{bad}");
        }
        assert!(check_event_name("user.created").is_ok());
        assert!(check_event_name("resend:sent").is_err());
        assert!(check_event_name(" ").is_err());
    }
}
