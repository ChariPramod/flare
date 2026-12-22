use crate::{
    execution::{Execution, StepRow},
    model::{ContextKeys, StepKind, Workflow},
    render::profile,
};
use flare_core::db::Tx;
use serde_json::{Map, Value, json};
use uuid::Uuid;

pub struct Scope(pub Value);

impl Scope {
    pub fn new(
        workflow: &Workflow,
        subscriber: Value,
        payload: &Map<String, Value>,
        context: &ContextKeys,
    ) -> Self {
        Self(json!({
            "workflow": {"id": workflow.workflow_id, "name": workflow.name},
            "subscriber": profile(subscriber),
            "payload": payload,
            "context": context,
            "steps": {},
            "digest": digest(json!([]), json!(0)),
        }))
    }

    pub fn fields(&self) -> &Map<String, Value> {
        static EMPTY: std::sync::LazyLock<Map<String, Value>> = std::sync::LazyLock::new(Map::new);
        self.0.as_object().unwrap_or(&EMPTY)
    }

    pub fn read(&self, path: &str) -> Option<&Value> {
        path.split('.')
            .try_fold(&self.0, |value, part| match value {
                Value::Object(fields) => fields.get(part),
                Value::Array(items) => items.get(part.parse::<usize>().ok()?),
                _ => None,
            })
            .filter(|value| !value.is_null())
    }

    pub fn add_step(&mut self, step_id: &str, value: Value) {
        self.0["steps"][step_id] = value;
    }

    pub fn add_digest(&mut self, step_id: &str, output: &Value) {
        let found = digest(output["events"].clone(), output["event_count"].clone());
        self.add_step(step_id, found.clone());
        self.0["digest"] = found;
    }

    pub async fn load(
        tx: &mut Tx,
        execution: &Execution,
        subscriber: Value,
        rows: &[StepRow],
    ) -> sqlx::Result<Self> {
        let mut scope = Self::new(
            &execution.workflow,
            subscriber,
            &execution.payload,
            &execution.context,
        );
        let seen = inbox_state(tx, execution.id).await?;
        for step in &execution.workflow.steps {
            let Some(row) = rows.iter().find(|row| row.step_id == step.step_id) else {
                continue;
            };
            let output = row.output.as_ref().filter(|_| row.status == "completed");
            match (step.kind, output) {
                (StepKind::Digest, Some(output)) => scope.add_digest(&step.step_id, output),
                (StepKind::HttpRequest, output) => {
                    let answer = output
                        .cloned()
                        .unwrap_or(json!({"status": null, "body": null}));
                    scope.add_step(&step.step_id, answer);
                }
                (StepKind::InApp, _) => {
                    let state = seen.iter().find(|(id, _, _)| *id == step.step_id);
                    let (read, archived) =
                        state.map_or((false, false), |(_, read, archived)| (*read, *archived));
                    scope.add_step(&step.step_id, json!({"read": read, "archived": archived}));
                }
                _ => scope.add_step(&step.step_id, json!({"status": row.status})),
            }
        }
        Ok(scope)
    }
}

fn digest(events: Value, count: Value) -> Value {
    json!({"events": events, "eventCount": count, "event_count": count})
}

async fn inbox_state(tx: &mut Tx, id: Uuid) -> sqlx::Result<Vec<(String, bool, bool)>> {
    sqlx::query_as(
        "select step_id, read_at is not null, archived_at is not null from inbox_items where execution_id = $1",
    )
    .bind(id)
    .fetch_all(&mut **tx)
    .await
}
