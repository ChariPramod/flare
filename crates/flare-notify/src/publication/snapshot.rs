use crate::{
    content::{Dependencies, Entries, Layout, Template},
    model::Workflow,
};
use flare_automation::publication::{self, Content};
use flare_core::{ApiError, App, Result, Tenant, db::Tx};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::types::Json;
use uuid::Uuid;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Dictionary {
    pub workflow_identifier: String,
    pub locale: String,
    pub version: i32,
    pub entries: Entries,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct WorkflowContent {
    pub identifier: String,
    pub definition: Workflow,
    pub source_definition: Workflow,
    pub content_dependencies: Dependencies,
    pub revision: i32,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Automation {
    #[serde(flatten)]
    pub content: Content,
    pub templates: Vec<Template>,
}

#[derive(Debug, Serialize)]
pub struct Snapshot {
    pub workflows: Vec<WorkflowContent>,
    pub layouts: Vec<Layout>,
    pub translations: Vec<Dictionary>,
    pub automations: Vec<Automation>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct WorkflowItem {
    #[serde(flatten)]
    pub content: WorkflowContent,
    pub dictionaries: Vec<Dictionary>,
}

pub enum Item {
    Automation(Box<Automation>),
    Layout(Layout),
    Workflow(Box<WorkflowItem>),
    Translation(String, Vec<Dictionary>),
}

impl Item {
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Automation(_) => "automation",
            Self::Layout(_) => "layout",
            Self::Workflow(_) => "workflow",
            Self::Translation(..) => "translation",
        }
    }

    pub fn identifier(&self) -> &str {
        match self {
            Self::Automation(automation) => &automation.content.identifier,
            Self::Layout(layout) => &layout.identifier,
            Self::Workflow(workflow) => &workflow.content.identifier,
            Self::Translation(identifier, _) => identifier,
        }
    }

    pub fn snapshot(&self) -> serde_json::Result<Value> {
        match self {
            Self::Automation(automation) => serde_json::to_value(automation),
            Self::Layout(layout) => serde_json::to_value(layout),
            Self::Workflow(workflow) => serde_json::to_value(workflow),
            Self::Translation(_, dictionaries) => serde_json::to_value(dictionaries),
        }
    }

    pub fn read(kind: &str, identifier: &str, snapshot: Value) -> anyhow::Result<Self> {
        Ok(match kind {
            "automation" => Self::Automation(serde_json::from_value(snapshot)?),
            "layout" => Self::Layout(serde_json::from_value(snapshot)?),
            "workflow" => Self::Workflow(serde_json::from_value(snapshot)?),
            "translation" => {
                Self::Translation(identifier.to_owned(), serde_json::from_value(snapshot)?)
            }
            other => anyhow::bail!("unknown publication kind {other}"),
        })
    }
}

impl WorkflowItem {
    pub async fn name_templates(&mut self, tx: &mut Tx) -> Result<()> {
        for step in &mut self.content.source_definition.steps {
            let Some(id) = step
                .control_values
                .get("templateId")
                .and_then(Value::as_str)
            else {
                continue;
            };
            let id: Option<Uuid> = id.parse().ok();
            let identifier: String =
                sqlx::query_scalar("select identifier from email_templates where id = $1")
                    .bind(id)
                    .fetch_optional(&mut **tx)
                    .await?
                    .ok_or_else(|| ApiError::validation("Referenced template no longer exists"))?;
            step.control_values.remove("templateId");
            step.control_values
                .insert("templateIdentifier".into(), json!(identifier));
        }
        Ok(())
    }
}

impl Snapshot {
    pub async fn load(app: &App, tenant: Tenant) -> Result<Self> {
        type Row = (
            String,
            Json<Workflow>,
            Json<Workflow>,
            Json<Dependencies>,
            i32,
        );
        let mut tx = app.tenant(tenant).await?;
        let workflows: Vec<Row> = sqlx::query_as(
            "select identifier, definition, coalesce(source_definition, definition), content_dependencies, revision
             from workflows order by identifier",
        )
        .fetch_all(&mut *tx)
        .await?;
        let layouts: Vec<(String, String, i32, String, bool)> = sqlx::query_as(
            "select l.identifier, l.name, v.version, v.html, v.translations
             from layouts l join layout_versions v on v.layout_id = l.id and v.org_id = l.org_id
                and v.environment_id = l.environment_id and v.version = l.current_version order by l.identifier",
        )
        .fetch_all(&mut *tx)
        .await?;
        let translations: Vec<(String, String, i32, Json<Entries>)> = sqlx::query_as(
            "select t.workflow_identifier, t.locale, v.version, v.entries from translations t
             join translation_versions v using (org_id, environment_id, workflow_identifier, locale)
             where v.version = t.current_version order by t.workflow_identifier, t.locale",
        )
        .fetch_all(&mut *tx)
        .await?;
        let mut automations = Vec::new();
        for (content, keys) in publication::snapshot(&mut tx).await? {
            let mut templates = Vec::with_capacity(keys.len());
            for (identifier, version) in keys {
                templates.push(template(&mut tx, &identifier, version).await?);
            }
            automations.push(Automation { content, templates });
        }
        Ok(Self {
            workflows: workflows
                .into_iter()
                .map(
                    |(identifier, definition, source, dependencies, revision)| WorkflowContent {
                        identifier,
                        definition: definition.0,
                        source_definition: source.0,
                        content_dependencies: dependencies.0,
                        revision,
                    },
                )
                .collect(),
            layouts: layouts
                .into_iter()
                .map(|(identifier, name, version, html, translations)| Layout {
                    identifier,
                    name,
                    version,
                    html,
                    translations,
                })
                .collect(),
            translations: translations
                .into_iter()
                .map(
                    |(workflow_identifier, locale, version, entries)| Dictionary {
                        workflow_identifier,
                        locale,
                        version,
                        entries: entries.0,
                    },
                )
                .collect(),
            automations,
        })
    }

    pub fn workflow(&self, id: &str) -> Option<&WorkflowContent> {
        self.workflows
            .iter()
            .find(|workflow| workflow.identifier == id)
    }

    pub fn layout(&self, id: &str) -> Option<&Layout> {
        self.layouts.iter().find(|layout| layout.identifier == id)
    }

    pub fn automation(&self, id: &str) -> Option<&Automation> {
        self.automations
            .iter()
            .find(|automation| automation.content.identifier == id)
    }

    pub fn dictionaries(&self, workflow: &str) -> Vec<Dictionary> {
        self.translations
            .iter()
            .filter(|dictionary| dictionary.workflow_identifier == workflow)
            .cloned()
            .collect()
    }
}

async fn template(tx: &mut Tx, identifier: &str, version: i32) -> Result<Template> {
    type Row = (String, String, String, Option<String>, Value);
    let (name, subject, html, text, variables): Row = sqlx::query_as(
        "select t.name, v.subject, v.html, v.text_body, v.variables from email_templates t
         join template_versions v on v.template_id = t.id and v.org_id = t.org_id
            and v.environment_id = t.environment_id where t.identifier = $1 and v.version = $2",
    )
    .bind(identifier)
    .bind(version)
    .fetch_one(&mut **tx)
    .await?;
    Ok(Template {
        identifier: identifier.to_owned(),
        name,
        version,
        subject,
        html,
        text,
        variables,
    })
}
