pub mod verifier;

use crate::{
    client::Flare,
    error::Result,
    page::{Created, Deleted, List, Page},
    path::segment,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Clone, Debug, Serialize)]
pub struct NewWebhook {
    endpoint: String,
    events: Vec<String>,
}

impl NewWebhook {
    pub fn new<T: Into<String>>(
        endpoint: impl Into<String>,
        events: impl IntoIterator<Item = T>,
    ) -> Self {
        Self {
            endpoint: endpoint.into(),
            events: events.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct WebhookUpdate {
    #[serde(skip_serializing_if = "Option::is_none")]
    endpoint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    events: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<&'static str>,
}

impl WebhookUpdate {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.endpoint = Some(endpoint.into());
        self
    }

    pub fn events<T: Into<String>>(mut self, events: impl IntoIterator<Item = T>) -> Self {
        self.events = Some(events.into_iter().map(Into::into).collect());
        self
    }

    pub fn enabled(mut self, enabled: bool) -> Self {
        self.status = Some(if enabled { "enabled" } else { "disabled" });
        self
    }
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Webhook {
    pub id: String,
    #[serde(default)]
    pub endpoint: Option<String>,
    #[serde(default)]
    pub events: Option<Vec<String>>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signing_secret: Option<String>,
}

impl std::fmt::Debug for Webhook {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Webhook")
            .field("id", &self.id)
            .field("endpoint", &self.endpoint)
            .field("events", &self.events)
            .field("status", &self.status)
            .finish_non_exhaustive()
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct WebhookTest {
    pub delivered: bool,
    #[serde(default)]
    pub http_status_code: Option<u16>,
    #[serde(default)]
    pub latency_ms: Option<u64>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct WebhookEvent {
    #[serde(rename = "type")]
    pub kind: String,
    pub created_at: String,
    pub data: Value,
}

pub struct Webhooks<'a>(pub(crate) &'a Flare);

impl Webhooks<'_> {
    pub async fn create(&self, webhook: NewWebhook) -> Result<Webhook> {
        self.0.post("/webhooks").json(&webhook)?.send().await
    }

    pub async fn get(&self, id: &str) -> Result<Webhook> {
        self.0
            .get(format!("/webhooks/{}", segment(id)?))
            .send()
            .await
    }

    pub async fn list(&self, list: List) -> Result<Page<Webhook>> {
        self.0.get("/webhooks").query(&list)?.send().await
    }

    pub async fn update(&self, id: &str, update: WebhookUpdate) -> Result<Created> {
        self.0
            .patch(format!("/webhooks/{}", segment(id)?))
            .json(&update)?
            .send()
            .await
    }

    pub async fn delete(&self, id: &str) -> Result<Deleted> {
        self.0
            .delete(format!("/webhooks/{}", segment(id)?))
            .send()
            .await
    }

    pub async fn test(&self, id: &str, event: &str) -> Result<WebhookTest> {
        self.0
            .post(format!("/webhooks/{}/test", segment(id)?))
            .json(&json!({"type": event}))?
            .send()
            .await
    }
}
