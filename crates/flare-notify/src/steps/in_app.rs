use super::{wants, wrong_step};
use crate::{
    execution::{Execution, Outcome},
    failure::Failure,
    model::{Controls, Step},
};
use flare_core::db::Tx;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use url::Url;
use uuid::Uuid;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Redirect {
    url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    target: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Button {
    label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    redirect: Option<Redirect>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Item {
    pub subject: Option<String>,
    pub body: String,
    pub avatar: Option<String>,
    pub redirect: Option<Redirect>,
    pub primary_action: Option<Button>,
    pub secondary_action: Option<Button>,
    pub data: Map<String, Value>,
}

fn is_link(url: &str) -> bool {
    match Url::parse(url) {
        Ok(url) => matches!(url.scheme(), "http" | "https" | "mailto"),
        Err(url::ParseError::RelativeUrlWithoutBase) => !url.starts_with("//"),
        Err(_) => false,
    }
}

fn redirect(field: &str, value: Option<&Value>) -> Result<Option<Redirect>, Failure> {
    let given = value.filter(|value| wants_url(value));
    let Some(given) = given else { return Ok(None) };
    Redirect::deserialize(given)
        .ok()
        .filter(|redirect| is_link(&redirect.url))
        .map(Some)
        .ok_or_else(|| {
            wrong_step(format!(
                "The `{field}.url` must be a path such as `/orders/1`, or an http or https address."
            ))
        })
}

fn wants_url(value: &Value) -> bool {
    value["url"].as_str().is_some_and(|url| !url.is_empty())
}

fn button(field: &str, controls: &Controls) -> Result<Option<Button>, Failure> {
    let Some(given) = controls.get(field).filter(|given| given.is_object()) else {
        return Ok(None);
    };
    let label = given["label"].as_str().unwrap_or_default();
    if label.is_empty() {
        return Ok(None);
    }
    Ok(Some(Button {
        label: label.to_owned(),
        redirect: redirect(&format!("{field}.redirect"), given.get("redirect"))?,
    }))
}

pub fn read(controls: &Controls) -> Result<Item, Failure> {
    let body = wants(controls, "body")
        .or_else(|| wants(controls, "content"))
        .ok_or_else(|| wrong_step("An in-app step needs a `body`."))?;
    Ok(Item {
        subject: wants(controls, "subject").or_else(|| wants(controls, "title")),
        body,
        avatar: wants(controls, "avatar"),
        redirect: redirect("redirect", controls.get("redirect"))?,
        primary_action: button("primaryAction", controls)?,
        secondary_action: button("secondaryAction", controls)?,
        data: controls
            .get("data")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default(),
    })
}

pub async fn run(
    tx: &mut Tx,
    execution: &Execution,
    step: &Step,
    controls: &Controls,
) -> Result<Outcome, Failure> {
    let item = read(controls)?;
    let id: Uuid = sqlx::query_scalar(
        "insert into inbox_items(org_id, environment_id, subscriber_id, execution_id, step_id, workflow_id, subject,
            body, avatar, redirect, primary_action, secondary_action, tags, severity, data, created_at, updated_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, clock_timestamp(), clock_timestamp())
         on conflict (execution_id, step_id) do update set updated_at = clock_timestamp() returning id",
    )
    .bind(execution.tenant.org_id)
    .bind(execution.tenant.environment_id)
    .bind(&execution.subscriber_id)
    .bind(execution.id)
    .bind(&step.step_id)
    .bind(&execution.workflow.workflow_id)
    .bind(item.subject)
    .bind(item.body)
    .bind(item.avatar)
    .bind(item.redirect.map(|redirect| json!(redirect)))
    .bind(item.primary_action.map(|button| json!(button)))
    .bind(item.secondary_action.map(|button| json!(button)))
    .bind(&execution.workflow.tags)
    .bind(execution.workflow.severity.as_str())
    .bind(Value::Object(item.data))
    .fetch_one(&mut **tx)
    .await?;
    Ok(Outcome::done(json!({"notification_id": id})))
}
