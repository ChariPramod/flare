use super::{
    Tools,
    answer::{answer, fetch},
};
use anyhow::Result;
use flare_sdk::{Method, segment};
use rmcp::{
    handler::server::wrapper::Parameters,
    model::CallToolResult,
    schemars::{self, JsonSchema},
    tool, tool_router,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

#[derive(Deserialize, JsonSchema, Serialize)]
struct NewEmail {
    #[schemars(description = "Sender on a verified domain, such as `Acme <hello@example.com>`")]
    from: String,
    #[schemars(description = "Addresses of the recipients")]
    to: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cc: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bcc: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reply_to: Option<String>,
    subject: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(description = "HTML body; give this, `text`, or both")]
    html: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(description = "Plain text body")]
    text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(description = "Send later: an ISO 8601 time, or words such as `in 1 hour`")]
    scheduled_at: Option<String>,
    #[serde(skip_serializing)]
    #[schemars(
        description = "The same key within 24 hours never sends twice. Reuse it when you repeat a call that failed"
    )]
    idempotency_key: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
struct TriggerWorkflow {
    #[schemars(description = "Identifier of the workflow, such as `welcome`")]
    workflow: String,
    #[schemars(description = "Ids of the subscribers")]
    to: Vec<String>,
    #[schemars(description = "Values the workflow uses")]
    payload: Option<Map<String, Value>>,
    #[schemars(description = "The same key never starts it twice")]
    idempotency_key: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
struct Replay {
    webhook_id: String,
    #[schemars(description = "Id of the event, from `list_webhook_events`")]
    event_id: String,
}

impl Tools {
    async fn change(&self, path: &str, body: Value, key: Option<String>) -> Result<Value> {
        let request = self.flare.request(Method::POST, path).json(&body)?;
        fetch(request.idempotency_key(key).retries(0)).await
    }
}

#[tool_router(router = changes, vis = "pub(super)")]
impl Tools {
    #[tool(
        description = "Send an email. In test mode it goes to the test inbox and not to the recipients",
        annotations(
            title = "Send an email",
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = false,
            open_world_hint = true
        )
    )]
    async fn send_email(&self, Parameters(email): Parameters<NewEmail>) -> CallToolResult {
        let key = email.idempotency_key.clone();
        answer(self.change("/emails", json!(email), key).await)
    }

    #[tool(
        description = "Start a workflow for one or more subscribers",
        annotations(
            title = "Start a workflow",
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = false,
            open_world_hint = true
        )
    )]
    async fn trigger_workflow(
        &self,
        Parameters(input): Parameters<TriggerWorkflow>,
    ) -> CallToolResult {
        let payload = input.payload.unwrap_or_default();
        let body = json!({"name": input.workflow, "to": input.to, "payload": payload});
        answer(
            self.change("/v1/events/trigger", body, input.idempotency_key)
                .await,
        )
    }

    #[tool(
        description = "Send one event to a webhook again",
        annotations(
            title = "Replay a webhook event",
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = false,
            open_world_hint = true
        )
    )]
    async fn replay_webhook_event(&self, Parameters(input): Parameters<Replay>) -> CallToolResult {
        let replay = async {
            let (webhook, event) = (segment(&input.webhook_id)?, segment(&input.event_id)?);
            let path = format!("/webhooks/{webhook}/events/{event}/replay");
            self.change(&path, json!({}), None).await
        };
        answer(replay.await)
    }
}
