use crate::{flare_format, graph::Graph, settings::Settings};
use chrono::{DateTime, Utc};
use flare_core::{ApiError, Result, db::Tx};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

pub const COLUMNS: &str = "select automations.id, automations.name, automations.definition, automations.graph,
    automations.settings, automations.revision, automations.created_at, automations.updated_at,
    case when automations.enabled then 'enabled'
        when automations.draining and exists(select 1 from automation_runs r where r.automation_id = automations.id
            and r.org_id = automations.org_id and r.environment_id = automations.environment_id
            and r.status in ('queued', 'waiting')) then 'draining'
        else 'disabled' end as status
 from automations where true";

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub enum Status {
    Enabled,
    Draining,
    Disabled,
}

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct Automation {
    pub id: Uuid,
    pub name: String,
    definition: Value,
    graph: Option<Value>,
    settings: Value,
    pub revision: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub status: Status,
}

impl Automation {
    pub fn definition(&self) -> &Value {
        &self.definition
    }

    pub fn has_graph(&self) -> bool {
        self.graph.is_some()
    }

    pub fn graph(&self) -> Result<Graph> {
        read_graph(self.graph.as_ref(), &self.definition)
    }

    pub fn settings(&self) -> Result<Settings> {
        Ok(Settings::deserialize(&self.settings)?)
    }
}

pub fn read_graph(graph: Option<&Value>, definition: &Value) -> Result<Graph> {
    match graph {
        Some(graph) => Ok(Graph::deserialize(graph)?),
        None => Ok(flare_format::read(definition)?),
    }
}

pub fn write_graph(graph: &Graph, revision: i32) -> Value {
    json!({"steps": graph.steps, "connections": graph.connections, "revision": revision})
}

pub async fn find(tx: &mut Tx, id: Uuid) -> Result<Automation> {
    let mut query = sqlx::QueryBuilder::new(COLUMNS);
    query.push(" and automations.id = ").push_bind(id);
    query
        .build_query_as()
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Automation"))
}

pub async fn find_for_update(tx: &mut Tx, id: Uuid) -> Result<Automation> {
    sqlx::query("select id from automations where id = $1 for update")
        .bind(id)
        .execute(&mut **tx)
        .await?;
    find(tx, id).await
}
