use crate::{
    checks::{self, Template},
    flare_format,
    graph::Graph,
    settings::Settings,
    step::{Action, TemplateConfig},
    store::{Automation, COLUMNS, read_graph, write_graph},
};
use flare_core::{ApiError, App, Principal, Result, db::Tx};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::QueryBuilder;
use std::collections::BTreeMap;
use uuid::Uuid;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Content {
    pub identifier: String,
    pub name: String,
    pub revision: i32,
    pub enabled: bool,
    pub definition: Value,
    #[serde(default)]
    pub graph: Option<Graph>,
    #[serde(default)]
    pub settings: Value,
    #[serde(default)]
    pub names: BTreeMap<Uuid, String>,
}

pub type TemplateKey = (String, i32);

#[derive(Clone, Copy)]
enum Kind {
    Topic,
    Segment,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Topic => "topic",
            Self::Segment => "segment",
        }
    }
}

fn references(graph: &mut Graph) -> impl Iterator<Item = (Kind, &mut Uuid)> {
    graph
        .steps
        .iter_mut()
        .filter_map(|step| match &mut step.action {
            Action::SendEmail(config) => config.topic_id.as_mut().map(|id| (Kind::Topic, id)),
            Action::TopicUpdate(config) => Some((Kind::Topic, &mut config.topic_id)),
            Action::AddToSegment(config) => Some((Kind::Segment, &mut config.segment_id)),
            _ => None,
        })
}

async fn name_of(tx: &mut Tx, kind: Kind, id: Uuid) -> Result<Option<String>> {
    let query = match kind {
        Kind::Topic => "select name from audience_topics where id = $1",
        Kind::Segment => "select name from contact_lists where id = $1",
    };
    Ok(sqlx::query_scalar(query)
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?)
}

async fn id_of(tx: &mut Tx, kind: Kind, name: &str) -> Result<Uuid> {
    let query = match kind {
        Kind::Topic => {
            "select id from audience_topics where name = $1 and deleted_at is null order by created_at limit 1"
        }
        Kind::Segment => "select id from contact_lists where name = $1 and deleted_at is null",
    };
    sqlx::query_scalar(query)
        .bind(name)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| {
            ApiError::validation(format!(
                "The {} \"{name}\" does not exist in Production.",
                kind.as_str()
            ))
            .hint("Create it there with the same name, then publish again.")
        })
}

async fn published(
    tx: &mut Tx,
    automation: &str,
    config: &TemplateConfig,
) -> Result<(String, Template)> {
    let missing = || {
        ApiError::validation(format!(
            "Automation {automation} has a missing template version"
        ))
    };
    let template = checks::load_template(tx, config)
        .await?
        .ok_or_else(missing)?;
    let identifier = sqlx::query_scalar("select identifier from email_templates where id = $1")
        .bind(template.id)
        .fetch_one(&mut **tx)
        .await?;
    Ok((identifier, template))
}

pub async fn snapshot(tx: &mut Tx) -> Result<Vec<(Content, Vec<TemplateKey>)>> {
    let ids: Vec<(String, bool, Uuid)> =
        sqlx::query_as("select identifier, enabled, id from automations order by identifier")
            .fetch_all(&mut **tx)
            .await?;
    let mut found = Vec::with_capacity(ids.len());
    for (identifier, enabled, id) in ids {
        let automation: Automation = QueryBuilder::new(COLUMNS)
            .push(" and automations.id = ")
            .push_bind(id)
            .build_query_as()
            .fetch_one(&mut **tx)
            .await?;
        let mut graph = automation.graph()?;
        let mut templates: Vec<TemplateKey> = Vec::new();
        let mut stable = BTreeMap::new();
        for step in &mut graph.steps {
            let Action::SendEmail(config) = &mut step.action else {
                continue;
            };
            let (name, template) = published(tx, &identifier, &config.template).await?;
            stable.insert(template.id.to_string(), name.clone());
            config.template.id.clone_from(&name);
            config.template.version = Some(template.version);
            let key = (name, template.version);
            if !templates.contains(&key) {
                templates.push(key);
            }
        }
        let mut names = BTreeMap::new();
        for (kind, id) in references(&mut graph) {
            if let Some(name) = name_of(tx, kind, *id).await? {
                names.insert(*id, name);
            }
        }
        let content = Content {
            identifier,
            name: automation.name.clone(),
            revision: automation.revision,
            enabled,
            definition: with_identifiers(automation.definition(), &stable),
            graph: automation.has_graph().then_some(graph),
            settings: json!(automation.settings()?),
            names,
        };
        found.push((content, templates));
    }
    Ok(found)
}

fn with_identifiers(definition: &Value, stable: &BTreeMap<String, String>) -> Value {
    let mut definition = definition.clone();
    let steps = definition["steps"].as_array_mut().into_iter().flatten();
    for step in steps {
        let name = step["template_id"].as_str().and_then(|id| stable.get(id));
        if let Some(name) = name {
            step["template_id"] = json!(name);
        }
    }
    definition
}

pub async fn put(app: &App, tx: &mut Tx, principal: &Principal, content: &Content) -> Result<()> {
    let mut graph = match &content.graph {
        Some(graph) => graph.clone(),
        None => read_graph(None, &content.definition)?,
    };
    for (kind, id) in references(&mut graph) {
        let name = content.names.get(id).ok_or_else(|| {
            ApiError::validation(format!(
                "A {} of this automation was deleted.",
                kind.as_str()
            ))
        })?;
        *id = id_of(tx, kind, name).await?;
    }
    let settings = Settings::deserialize(&content.settings).unwrap_or_default();
    let pins = checks::resources(tx, &graph).await?;
    checks::ready(app, tx, principal, &graph).await?;
    let id: Uuid = sqlx::query_scalar(
        "insert into automations(org_id, environment_id, identifier, name, definition, revision, enabled, settings)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         on conflict (org_id, environment_id, identifier) do update set name = excluded.name,
            definition = excluded.definition, revision = excluded.revision, enabled = excluded.enabled,
            settings = excluded.settings, graph = null, draining = false, updated_at = now() returning id",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(&content.identifier)
    .bind(&content.name)
    .bind(flare_format::write(&graph, &pins))
    .bind(content.revision)
    .bind(content.enabled)
    .bind(json!(settings))
    .fetch_one(&mut **tx)
    .await?;
    if content.graph.is_some() {
        sqlx::query("update automations set graph = $2 where id = $1")
            .bind(id)
            .bind(write_graph(&graph, content.revision))
            .execute(&mut **tx)
            .await?;
    }
    Ok(())
}
