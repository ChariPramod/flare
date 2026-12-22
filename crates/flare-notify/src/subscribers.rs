use crate::{
    audience::{self, Subscriber},
    model::Preferences,
    preferences::{GLOBAL, Saved, describe, summary},
    workflows,
};
use axum::http::StatusCode;
use flare_core::{ApiError, Result, db::Tx};
use serde::Deserialize;
use serde_json::Value;
use sqlx::types::Json;

pub async fn find(tx: &mut Tx, id: &str) -> Result<Subscriber> {
    audience::find(tx, id)
        .await?
        .ok_or_else(|| ApiError::not_found("Subscriber"))
}

pub async fn preferences(tx: &mut Tx, id: &str) -> Result<Value> {
    let subscriber = find(tx, id).await?;
    let workflows = workflows::definitions(tx).await?;
    Ok(describe(&workflows, &subscriber.preferences.0))
}

pub async fn inbox_preferences(tx: &mut Tx, id: &str) -> Result<Value> {
    let subscriber = find(tx, id).await?;
    let workflows = workflows::definitions(tx).await?;
    Ok(summary(&workflows, &subscriber.preferences.0))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Choice {
    #[serde(default, rename = "workflowId", alias = "workflow_id")]
    pub workflow_id: Option<String>,
    pub channels: Preferences,
}

pub async fn set_preferences(tx: &mut Tx, id: &str, choice: Choice) -> Result<Saved> {
    find(tx, id).await?;
    if let Some(workflow) = &choice.workflow_id
        && workflows::current(tx, workflow).await?.definition.critical
    {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "validation_error",
            "Critical workflows ignore subscriber preferences",
        ));
    }
    let layer = choice.workflow_id.as_deref().unwrap_or(GLOBAL);
    let saved: Json<Saved> = sqlx::query_scalar(
        "update subscribers set preferences = preferences || jsonb_build_object($2::text, $3::jsonb), updated_at = now()
         where subscriber_id = $1 returning preferences",
    )
    .bind(id)
    .bind(layer)
    .bind(Json(&choice.channels))
    .fetch_one(&mut **tx)
    .await?;
    Ok(saved.0)
}

pub async fn merge_preferences(tx: &mut Tx, id: &str, choice: Choice) -> Result<Saved> {
    let layer = choice.workflow_id.as_deref().unwrap_or(GLOBAL);
    let mut channels = find(tx, id)
        .await?
        .preferences
        .0
        .remove(layer)
        .unwrap_or_default();
    channels.extend(choice.channels.clone());
    set_preferences(tx, id, Choice { channels, ..choice }).await
}
