use crate::properties::{Definitions, Kind};
use flare_core::{ApiError, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{Postgres, QueryBuilder};

const MAX_RULES: usize = 20;
const COLUMNS: &[&str] = &["email", "first_name", "last_name", "unsubscribed"];

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    All,
    Any,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Operator {
    Eq,
    Neq,
    Contains,
    Gt,
    Lt,
    Exists,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct Rule {
    field: String,
    op: Operator,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    value: Option<Value>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Filter {
    mode: Mode,
    rules: Vec<Rule>,
}

impl Filter {
    pub fn validate(&self, definitions: &Definitions) -> Result<()> {
        if self.rules.is_empty() || self.rules.len() > MAX_RULES {
            return Err(ApiError::validation(format!(
                "A segment filter needs between 1 and {MAX_RULES} rules."
            )));
        }
        for (index, rule) in self.rules.iter().enumerate() {
            rule.validate(definitions).map_err(|message| {
                ApiError::validation(format!("Invalid `filter.rules[{index}]`: {message}"))
            })?;
        }
        Ok(())
    }

    pub fn push(&self, query: &mut QueryBuilder<Postgres>) {
        let (joiner, empty) = match self.mode {
            Mode::All => (" and ", "true"),
            Mode::Any => (" or ", "false"),
        };
        query.push("(");
        if self.rules.is_empty() {
            query.push(empty);
        }
        for (index, rule) in self.rules.iter().enumerate() {
            if index > 0 {
                query.push(joiner);
            }
            rule.push(query);
        }
        query.push(")");
    }
}

impl Rule {
    fn validate(&self, definitions: &Definitions) -> std::result::Result<(), String> {
        let kind = match self.field.strip_prefix("properties.") {
            Some(name) => definitions
                .get(name)
                .ok_or_else(|| format!("the contact property `{name}` does not exist."))?,
            None if self.field == "unsubscribed" => Kind::Boolean,
            None if COLUMNS.contains(&self.field.as_str()) => Kind::String,
            None => {
                return Err(format!(
                    "`{}` is not a field. Use email, first_name, last_name, unsubscribed or properties.<key>.",
                    self.field
                ));
            }
        };
        match (self.op, &self.value) {
            (Operator::Exists, _) => Ok(()),
            (_, None | Some(Value::Null)) => Err("this operator needs a `value`.".into()),
            (Operator::Gt | Operator::Lt, Some(value)) => {
                if value.is_number() && kind == Kind::Number {
                    Ok(())
                } else {
                    Err("`gt` and `lt` compare a number property with a number.".into())
                }
            }
            (Operator::Contains, Some(value)) => {
                if value.as_str().is_some_and(|text| !text.is_empty()) {
                    Ok(())
                } else {
                    Err("`contains` needs a text `value`.".into())
                }
            }
            (Operator::Eq | Operator::Neq, Some(value)) => kind.check(value).map(|_| ()),
        }
    }

    fn push_field(&self, query: &mut QueryBuilder<Postgres>) {
        let column = match self.field.as_str() {
            "email" => "to_jsonb(contacts.email)",
            "first_name" => "to_jsonb(contacts.first_name)",
            "last_name" => "to_jsonb(contacts.last_name)",
            "unsubscribed" => "to_jsonb(contacts.unsubscribed)",
            field => {
                let name = field
                    .strip_prefix("properties.")
                    .unwrap_or(field)
                    .to_owned();
                query.push("coalesce(nullif(contacts.properties -> ");
                query.push_bind(name.clone());
                query.push(", 'null'::jsonb), (select p.fallback from contact_properties p where p.org_id = contacts.org_id and p.environment_id = contacts.environment_id and p.name = ");
                query.push_bind(name);
                query.push("))");
                return;
            }
        };
        query.push(column);
    }

    fn push(&self, query: &mut QueryBuilder<Postgres>) {
        let value = self.value.clone().unwrap_or(Value::Null);
        match self.op {
            Operator::Eq => {
                query.push("coalesce(");
                self.push_field(query);
                query.push(" = ");
                query.push_bind(value);
                query.push(", false)");
            }
            Operator::Neq => {
                query.push("(");
                self.push_field(query);
                query.push(" is distinct from ");
                query.push_bind(value);
                query.push(")");
            }
            Operator::Contains => {
                query.push("coalesce(strpos((");
                self.push_field(query);
                query.push(") #>> '{}', ");
                query.push_bind(value.as_str().unwrap_or_default().to_owned());
                query.push(") > 0, false)");
            }
            Operator::Gt | Operator::Lt => {
                query.push("coalesce(case when jsonb_typeof(");
                self.push_field(query);
                query.push(") = 'number' then (");
                self.push_field(query);
                query.push(if self.op == Operator::Gt {
                    ")::numeric > ("
                } else {
                    ")::numeric < ("
                });
                query.push_bind(value);
                query.push(")::numeric end, false)");
            }
            Operator::Exists => {
                query.push("coalesce(");
                self.push_field(query);
                query.push(" <> 'null'::jsonb, false)");
            }
        }
    }
}
