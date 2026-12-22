use crate::{
    audience::{self, Target, TopicTarget},
    content::{BASE_LOCALE, Dependencies, RESERVED, dictionary},
    logic,
    model::{ContextKeys, Workflow, check_context, within},
};
use axum::http::{HeaderMap, StatusCode};
use flare_core::{
    ApiError, App, Principal, Result, Tenant,
    db::{Tx, advisory_lock},
    outbox,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::types::Json;
use std::collections::{BTreeMap, BTreeSet, HashSet};
use uuid::Uuid;

const MAX_TARGETS: usize = 100;
const MAX_FAN_OUT: usize = 10_000;
const CHUNK: usize = 100;
const ACTIVE_RUNS: &str = "('queued', 'dispatching', 'accepted', 'ambiguous')";

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(
    untagged,
    expecting = "use a subscriber id, a subscriber, a topic, or a list of 1 to 100 of these"
)]
enum Recipients {
    Many(Vec<Target>),
    One(Box<Target>),
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Trigger {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    to: Option<Recipients>,
    #[serde(default)]
    broadcast: bool,
    #[serde(default)]
    pub payload: Map<String, Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overrides: Option<Map<String, Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    actor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    transaction_id: Option<String>,
    #[serde(default)]
    pub context: ContextKeys,
}

fn bad_request(message: impl Into<String>) -> ApiError {
    ApiError::new(StatusCode::BAD_REQUEST, "validation_error", message)
}

impl Trigger {
    pub fn check(&self) -> Result<()> {
        self.check_fields().map_err(bad_request)?;
        if self.payload.contains_key(RESERVED) {
            return Err(bad_request(format!("{RESERVED} is reserved for Flare")));
        }
        Ok(())
    }

    fn check_fields(&self) -> Result<(), String> {
        within("name", &self.name, 1, 100)?;
        for (field, value) in [
            ("actor", &self.actor),
            ("transactionId", &self.transaction_id),
        ] {
            if let Some(value) = value {
                within(field, value, 1, 128)?;
            }
        }
        check_context(&self.context)?;
        if self.to.is_some() == self.broadcast {
            return Err("Provide recipients or broadcast, exclusively".into());
        }
        let targets = self.targets();
        if self.to.is_some() && !(1..=MAX_TARGETS).contains(&targets.len()) {
            return Err(format!(
                "The `to` must have between 1 and {MAX_TARGETS} recipients."
            ));
        }
        targets.iter().try_for_each(|target| target.check())
    }

    fn targets(&self) -> &[Target] {
        match &self.to {
            None => &[],
            Some(Recipients::Many(targets)) => targets,
            Some(Recipients::One(target)) => std::slice::from_ref(target),
        }
    }

    fn topics(&self) -> Vec<String> {
        let keys: BTreeSet<&String> = self
            .targets()
            .iter()
            .filter_map(|target| match target {
                Target::Topic(topic) => Some(&topic.topic_key),
                _ => None,
            })
            .collect();
        keys.into_iter().cloned().collect()
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Triggered {
    pub ids: Vec<Uuid>,
    pub transaction_id: String,
    pub status: &'static str,
    pub recipients: i64,
}

#[derive(sqlx::FromRow)]
struct WorkflowRow {
    definition: Json<Workflow>,
    content_dependencies: Json<Dependencies>,
    publication_blocked: bool,
}

pub fn payload_errors(schema: &Map<String, Value>, payload: &Value) -> Result<Vec<Value>, String> {
    let validator = validator(schema)?;
    Ok(validator
        .iter_errors(payload)
        .map(|error| {
            json!({"instancePath": error.instance_path().to_string(), "message": error.to_string()})
        })
        .collect())
}

fn validator(schema: &Map<String, Value>) -> Result<jsonschema::Validator, String> {
    jsonschema::options()
        .with_draft(jsonschema::Draft::Draft7)
        .build(&Value::Object(schema.clone()))
        .map_err(|error| error.to_string())
}

pub fn check_schema(schema: &Map<String, Value>) -> Result<()> {
    validator(schema)
        .map(|_| ())
        .map_err(|_| bad_request("Invalid payload JSON Schema"))
}

pub fn check_payload(workflow: &Workflow, payload: &Map<String, Value>) -> Result<()> {
    let errors = payload_errors(&workflow.payload_schema, &Value::Object(payload.clone()))
        .map_err(bad_request)?;
    if errors.is_empty() {
        return Ok(());
    }
    let first = errors
        .iter()
        .take(5)
        .map(|error| {
            let path = error["instancePath"].as_str().unwrap_or_default();
            let message = error["message"].as_str().unwrap_or_default();
            format!("payload{}: {message}", path.replace('/', "."))
        })
        .collect::<Vec<_>>();
    Err(bad_request("Payload does not match workflow schema").hint(first.join("; ")))
}

async fn repeated(tx: &mut Tx, workflow: &str, transaction_id: &str) -> Result<Option<Triggered>> {
    let runs: Vec<(Uuid, String)> = sqlx::query_as(
        "select id, workflow_id from workflow_runs where parent_transaction_id = $1
         order by length(transaction_id), transaction_id",
    )
    .bind(transaction_id)
    .fetch_all(&mut **tx)
    .await?;
    let Some((_, first)) = runs.first() else {
        let chunk: bool = sqlx::query_scalar(
            "select exists(select 1 from workflow_runs where transaction_id = $1)",
        )
        .bind(transaction_id)
        .fetch_one(&mut **tx)
        .await?;
        return match chunk {
            true => Err(used(transaction_id)),
            false => Ok(None),
        };
    };
    if first != workflow {
        return Err(used(transaction_id));
    }
    let ids: Vec<Uuid> = runs.into_iter().map(|(id, _)| id).collect();
    let recipients =
        sqlx::query_scalar("select count(*) from workflow_executions where run_id = any($1)")
            .bind(&ids)
            .fetch_one(&mut **tx)
            .await?;
    Ok(Some(Triggered {
        ids,
        transaction_id: transaction_id.to_owned(),
        status: "queued",
        recipients,
    }))
}

fn used(transaction_id: &str) -> ApiError {
    ApiError::conflict(
        "transaction_id_used",
        format!("The transaction id `{transaction_id}` already belongs to another trigger."),
    )
}

async fn recipients(tx: &mut Tx, tenant: Tenant, trigger: &Trigger) -> Result<Vec<Value>> {
    let mut found = Vec::new();
    if trigger.broadcast {
        found = audience::everyone(tx).await?;
    }
    for target in trigger.targets() {
        match target {
            Target::Topic(TopicTarget { topic_key, .. }) => {
                for member in audience::members(tx, topic_key).await? {
                    let data = json!({"payload": trigger.payload, "subscriber": member.profile, "context": trigger.context});
                    let matches = member.context.0 == trigger.context
                        && logic::holds(member.condition.as_ref().unwrap_or(&Value::Null), &data)
                            .map_err(|error| {
                                bad_request(format!(
                                    "A subscription of the topic `{topic_key}` has a wrong condition: {error}."
                                ))
                            })?;
                    if matches {
                        found.push(member.profile);
                    }
                }
            }
            Target::Id(id) => found.push(audience::ensure(tx, tenant, id).await?),
            Target::Profile(profile) => {
                audience::update_all(tx, tenant, &[profile.as_ref()]).await?;
                found.push(audience::ensure(tx, tenant, &profile.subscriber_id).await?);
            }
        }
    }
    let mut seen = HashSet::new();
    found.retain(|profile| {
        let id = audience::id_of(profile);
        trigger.actor.as_deref() != Some(id) && seen.insert(id.to_owned())
    });
    if found.len() > MAX_FAN_OUT {
        return Err(bad_request(
            "Fan-out exceeds 10,000 recipients; split the trigger",
        ));
    }
    Ok(found)
}

struct Chunk<'a> {
    transaction_id: String,
    parent: &'a str,
    payload: Value,
    workflow: &'a Workflow,
    subscribers: Vec<String>,
    topics: &'a [String],
}

async fn insert_chunk(
    tx: &mut Tx,
    tenant: Tenant,
    headers: &HeaderMap,
    chunk: Chunk<'_>,
) -> Result<Uuid> {
    let header = |name: &str| headers.get(name).and_then(|value| value.to_str().ok());
    let id: Uuid = sqlx::query_scalar(
        "insert into workflow_runs(org_id, environment_id, workflow_id, transaction_id, parent_transaction_id,
            payload, definition, status, attempts, request_id, traceparent, topics)
         values ($1, $2, $3, $4, $5, $6, $7, 'accepted', 1, $8, $9, $10) returning id",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(&chunk.workflow.workflow_id)
    .bind(&chunk.transaction_id)
    .bind(chunk.parent)
    .bind(chunk.payload)
    .bind(Json(chunk.workflow))
    .bind(header("x-request-id"))
    .bind(header("traceparent"))
    .bind(chunk.topics)
    .fetch_one(&mut **tx)
    .await?;
    sqlx::query(
        "insert into workflow_executions(org_id, environment_id, run_id, workflow_id, subscriber_id)
         select $1, $2, $3, $4, subscriber from unnest($5::text[]) as subscriber",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(id)
    .bind(&chunk.workflow.workflow_id)
    .bind(&chunk.subscribers)
    .execute(&mut **tx)
    .await?;
    let data = json!({"id": id, "workflowId": chunk.workflow.workflow_id, "transactionId": chunk.transaction_id});
    outbox::emit(tx, tenant, "workflow.queued", data.clone()).await?;
    let mut accepted = data;
    accepted["error"] = Value::Null;
    outbox::emit(tx, tenant, "workflow.accepted", accepted).await?;
    Ok(id)
}

pub async fn start(
    tx: &mut Tx,
    tenant: Tenant,
    headers: &HeaderMap,
    trigger: &Trigger,
) -> Result<Triggered> {
    let row: WorkflowRow = sqlx::query_as(
        "select definition, content_dependencies, publication_blocked from workflows
         where identifier = $1 for share",
    )
    .bind(&trigger.name)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| ApiError::not_found("Workflow"))?;
    if row.publication_blocked {
        return Err(ApiError {
            retry_after: Some(5),
            ..ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "publication_running",
                "Workflow publication is being reconciled",
            )
        });
    }
    let workflow = row.definition.0;
    if !workflow.active {
        return Err(bad_request("Workflow is inactive"));
    }
    check_payload(&workflow, &trigger.payload)?;
    let transaction_id = match &trigger.transaction_id {
        None => Uuid::new_v4().to_string(),
        Some(id) => {
            let lock = format!("{}/transaction/{id}", tenant.environment_id);
            advisory_lock(tx, &lock).await?;
            if let Some(triggered) = repeated(tx, &trigger.name, id).await? {
                return Ok(triggered);
            }
            id.clone()
        }
    };
    let dependencies = row.content_dependencies.0;
    let topics = trigger.topics();
    let found = recipients(tx, tenant, trigger).await?;
    let mut triggered = Triggered {
        ids: Vec::new(),
        transaction_id: transaction_id.clone(),
        status: "queued",
        recipients: found.len() as i64,
    };
    let mut groups: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    for profile in found {
        let locale = profile["locale"]
            .as_str()
            .filter(|_| !dependencies.translations.is_empty())
            .unwrap_or(BASE_LOCALE);
        groups.entry(locale.to_owned()).or_default().push(profile);
    }
    for (locale, profiles) in groups {
        let mut payload = trigger.payload.clone();
        if let Some(entries) = dictionary(tx, &trigger.name, &dependencies, &locale).await? {
            payload.insert(RESERVED.into(), Value::Object(entries));
        }
        for profiles in profiles.chunks(CHUNK) {
            let chunk_id = match triggered.ids.len() {
                0 => transaction_id.clone(),
                index => format!("{transaction_id}-{index}"),
            };
            let mut body = json!({
                "name": trigger.name, "to": profiles, "payload": payload,
                "context": trigger.context, "transactionId": chunk_id,
            });
            if let Some(overrides) = &trigger.overrides {
                body["overrides"] = json!(overrides);
            }
            if let Some(actor) = &trigger.actor {
                body["actor"] = json!(actor);
            }
            let chunk = Chunk {
                transaction_id: chunk_id,
                parent: &transaction_id,
                payload: body,
                workflow: &workflow,
                subscribers: profiles
                    .iter()
                    .map(|profile| audience::id_of(profile).to_owned())
                    .collect(),
                topics: &topics,
            };
            triggered
                .ids
                .push(insert_chunk(tx, tenant, headers, chunk).await?);
        }
    }
    Ok(triggered)
}

pub async fn cancel(app: &App, principal: &Principal, transaction_id: &str) -> Result<usize> {
    let mut tx = app.tenant(principal.tenant).await?;
    let runs: Vec<(Uuid, String, String)> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "update workflow_runs set status = 'canceled', cancellation_status = 'confirmed', updated_at = now()
         where parent_transaction_id = $1 and status in {ACTIVE_RUNS} returning id, workflow_id, transaction_id"
    )))
    .bind(transaction_id)
    .fetch_all(&mut *tx)
    .await?;
    let ids: Vec<Uuid> = runs.iter().map(|(id, _, _)| *id).collect();
    let executions: Vec<Uuid> = sqlx::query_scalar(
        "select id from workflow_executions where run_id = any($1) order by id for update",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await?;
    crate::execution::cancel(&mut tx, &executions).await?;
    for (id, workflow_id, transaction_id) in &runs {
        let data = json!({"id": id, "workflowId": workflow_id, "transactionId": transaction_id, "compensation": "confirmed"});
        outbox::emit(&mut tx, principal.tenant, "workflow.canceled", data).await?;
    }
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok(runs.len())
}
