use crate::model::{Controls, StepKind, Workflow, is_identifier};
use flare_core::{ApiError, Result, db::Tx};
use regex::{Captures, Regex};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::{collections::BTreeMap, sync::LazyLock};
use uuid::Uuid;

pub const RESERVED: &str = "__flare_i18n";
pub const BASE_LOCALE: &str = "en_US";
const BODY: &str = "{{{body}}}";
const TRANSLATED: [&str; 4] = ["subject", "body", "title", "content"];

static TOKEN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\{\{\s*t\.([a-z][a-z0-9_]*)\s*\}\}").expect("the pattern is valid")
});

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Layout {
    pub identifier: String,
    pub name: String,
    pub version: i32,
    pub html: String,
    pub translations: bool,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Template {
    pub identifier: String,
    pub name: String,
    pub version: i32,
    pub subject: String,
    pub html: String,
    pub text: Option<String>,
    #[serde(default)]
    pub variables: Value,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Translation {
    pub key: String,
    pub slot: String,
    pub html: bool,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default)]
pub struct Dependencies {
    pub layouts: Vec<Layout>,
    pub templates: Vec<Template>,
    pub translations: Vec<Translation>,
}

pub struct Compiled {
    pub definition: Workflow,
    pub source: Workflow,
    pub dependencies: Dependencies,
}

pub type Entries = BTreeMap<String, String>;

fn pinned(controls: &Controls, field: &str) -> Result<Option<i32>> {
    match controls.get(field) {
        None => Ok(None),
        Some(value) => value
            .as_i64()
            .and_then(|version| i32::try_from(version).ok())
            .filter(|version| *version > 0)
            .map(Some)
            .ok_or_else(|| {
                ApiError::validation(format!("The `{field}` must be a positive whole number."))
            }),
    }
}

async fn find_template(tx: &mut Tx, id: Uuid, version: Option<i32>) -> Result<Template> {
    type Row = (String, String, i32, String, String, Option<String>, Value);
    let row: Option<Row> = sqlx::query_as(
        "select t.identifier, t.name, v.version, v.subject, v.html, v.text_body, v.variables
         from email_templates t join template_versions v on v.template_id = t.id and v.org_id = t.org_id
            and v.environment_id = t.environment_id and v.version = coalesce($2, t.current_version)
         where t.id = $1 and not t.archived",
    )
    .bind(id)
    .bind(version)
    .fetch_optional(&mut **tx)
    .await?;
    row.map(
        |(identifier, name, version, subject, html, text, variables)| Template {
            identifier,
            name,
            version,
            subject,
            html,
            text,
            variables,
        },
    )
    .ok_or_else(|| ApiError::validation("Workflow email template not found"))
}

async fn find_layout(tx: &mut Tx, identifier: &str, version: Option<i32>) -> Result<Layout> {
    let row: Option<(String, i32, String, bool)> = sqlx::query_as(
        "select l.name, v.version, v.html, v.translations
         from layouts l join layout_versions v on v.layout_id = l.id and v.org_id = l.org_id
            and v.environment_id = l.environment_id and v.version = coalesce($2, l.current_version)
         where l.identifier = $1",
    )
    .bind(identifier)
    .bind(version)
    .fetch_optional(&mut **tx)
    .await?;
    row.map(|(name, version, html, translations)| Layout {
        identifier: identifier.to_owned(),
        name,
        version,
        html,
        translations,
    })
    .ok_or_else(|| ApiError::validation("Workflow layout version not found"))
}

async fn apply_template(
    tx: &mut Tx,
    controls: &mut Controls,
    source: &mut Controls,
) -> Result<Option<Template>> {
    let Some(id) = controls.get("templateId").and_then(Value::as_str) else {
        return Ok(None);
    };
    let id = id
        .parse()
        .map_err(|_| ApiError::validation("The `templateId` must be a valid UUID."))?;
    let template = find_template(tx, id, pinned(controls, "templateVersion")?).await?;
    controls.remove("templateId");
    controls.remove("templateVersion");
    controls.insert("subject".into(), json!(template.subject));
    controls.insert("body".into(), json!(template.html));
    controls.insert("editorType".into(), json!("html"));
    source.insert("templateVersion".into(), json!(template.version));
    Ok(Some(template))
}

async fn apply_layout(
    tx: &mut Tx,
    controls: &mut Controls,
    source: &mut Controls,
) -> Result<Option<Layout>> {
    let Some(identifier) = controls.get("layoutIdentifier").and_then(Value::as_str) else {
        return Ok(None);
    };
    if !is_identifier(identifier) {
        return Err(ApiError::validation(
            "The `layoutIdentifier` is not a layout identifier.",
        ));
    }
    let layout = find_layout(tx, identifier, pinned(controls, "layoutVersion")?).await?;
    let body = controls
        .get("body")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let body = layout.html.replacen(BODY, body, 1);
    controls.remove("layoutIdentifier");
    controls.remove("layoutVersion");
    controls.insert("body".into(), json!(body));
    controls.insert("editorType".into(), json!("html"));
    controls.insert("layoutId".into(), Value::Null);
    source.insert("layoutVersion".into(), json!(layout.version));
    Ok(Some(layout))
}

fn point_to_dictionary(kind: StepKind, controls: &mut Controls, found: &mut Vec<Translation>) {
    for field in TRANSLATED {
        let Some(Value::String(text)) = controls.get_mut(field) else {
            continue;
        };
        let html = kind == StepKind::Email && field == "body";
        let replaced = TOKEN.replace_all(text, |token: &Captures<'_>| {
            let key = &token[1];
            let slot = format!("{}_{key}", if html { "html" } else { "text" });
            let reference = format!("{{{{payload.{RESERVED}.{slot}}}}}");
            if !found.iter().any(|translation| translation.slot == slot) {
                found.push(Translation {
                    key: key.to_owned(),
                    slot,
                    html,
                });
            }
            reference
        });
        *text = replaced.into_owned();
    }
}

pub async fn compile(tx: &mut Tx, mut source: Workflow) -> Result<Compiled> {
    if serde_json::to_string(&source)?.contains(RESERVED) {
        return Err(ApiError::validation(format!(
            "{RESERVED} is reserved for Flare"
        )));
    }
    let mut definition = source.clone();
    let mut dependencies = Dependencies::default();
    for (step, original) in definition.steps.iter_mut().zip(&mut source.steps) {
        let controls = &mut step.control_values;
        if step.kind == StepKind::Email {
            let editor = controls.entry("editorType").or_insert(Value::Null);
            if editor.is_null() {
                *editor = json!("html");
            }
            let original = &mut original.control_values;
            let template = apply_template(tx, controls, original).await?;
            dependencies.templates.extend(template);
            let layout = apply_layout(tx, controls, original).await?;
            dependencies.layouts.extend(layout);
        }
        point_to_dictionary(step.kind, controls, &mut dependencies.translations);
    }
    Ok(Compiled {
        definition,
        source,
        dependencies,
    })
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

pub fn resolve(
    needed: &[Translation],
    base: &Entries,
    locale: &Entries,
) -> Result<Map<String, Value>> {
    needed
        .iter()
        .map(|item| {
            let fallback = base.get(&item.key).ok_or_else(|| {
                ApiError::validation(format!("Missing {BASE_LOCALE} translation: {}", item.key))
            })?;
            let text = locale.get(&item.key).unwrap_or(fallback);
            let text = if item.html {
                escape(text)
            } else {
                text.clone()
            };
            Ok((item.slot.clone(), Value::String(text)))
        })
        .collect()
}

pub async fn dictionary(
    tx: &mut Tx,
    workflow: &str,
    dependencies: &Dependencies,
    locale: &str,
) -> Result<Option<Map<String, Value>>> {
    if dependencies.translations.is_empty() {
        return Ok(None);
    }
    let rows: Vec<(String, sqlx::types::Json<Entries>)> = sqlx::query_as(
        "select t.locale, v.entries from translations t
         join translation_versions v using (org_id, environment_id, workflow_identifier, locale)
         where t.workflow_identifier = $1 and v.version = t.current_version and t.locale in ($2, $3)",
    )
    .bind(workflow)
    .bind(BASE_LOCALE)
    .bind(locale)
    .fetch_all(&mut **tx)
    .await?;
    let mut entries: BTreeMap<String, Entries> = rows
        .into_iter()
        .map(|(locale, entries)| (locale, entries.0))
        .collect();
    let chosen = entries.get(locale).cloned().unwrap_or_default();
    let base = entries.remove(BASE_LOCALE).unwrap_or_default();
    resolve(&dependencies.translations, &base, &chosen).map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_point_to_the_dictionary() {
        let mut controls: Controls = serde_json::from_value(
            json!({"subject": "{{ t.hi }}", "body": "<b>{{t.hi}}</b>", "url": "{{t.hi}}"}),
        )
        .unwrap();
        let mut found = Vec::new();
        point_to_dictionary(StepKind::Email, &mut controls, &mut found);
        assert_eq!(controls["subject"], "{{payload.__flare_i18n.text_hi}}");
        assert_eq!(controls["body"], "<b>{{payload.__flare_i18n.html_hi}}</b>");
        assert_eq!(controls["url"], "{{t.hi}}");
        let entries = |text: &str| Entries::from([("hi".to_owned(), text.to_owned())]);
        let resolved = resolve(&found, &entries("Hello"), &entries("<Salut> l'ami")).unwrap();
        assert_eq!(resolved["text_hi"], "<Salut> l'ami");
        assert_eq!(resolved["html_hi"], "&lt;Salut&gt; l&#39;ami");
        let missing = resolve(&found, &Entries::new(), &entries("x")).unwrap_err();
        assert_eq!(missing.message, "Missing en_US translation: hi");
        let untranslated = resolve(&found, &entries("Hello"), &Entries::new()).unwrap();
        assert_eq!(untranslated["text_hi"], "Hello");
        let blank = resolve(&found, &entries("Hello"), &entries("")).unwrap();
        assert_eq!(blank["html_hi"], "");
    }
}
