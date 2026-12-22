use crate::{
    client::Flare,
    emails::SentEmail,
    error::Result,
    page::{Created, Deleted, List, Page},
    path::segment,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Clone, Debug, Default, Serialize)]
pub struct BroadcastDraft {
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    segment_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    topic_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    from: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    reply_to: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    subject: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    preview_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    html: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    #[serde(skip)]
    idempotency_key: Option<String>,
}

impl BroadcastDraft {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn name(mut self, name: impl Into<String>) -> Self {
        self.name = Some(name.into());
        self
    }

    pub fn segment(mut self, segment_id: impl Into<String>) -> Self {
        self.segment_id = Some(segment_id.into());
        self
    }

    pub fn topic(mut self, topic_id: impl Into<String>) -> Self {
        self.topic_id = Some(topic_id.into());
        self
    }

    pub fn from(mut self, address: impl Into<String>) -> Self {
        self.from = Some(address.into());
        self
    }

    pub fn reply_to(mut self, address: impl Into<String>) -> Self {
        self.reply_to.push(address.into());
        self
    }

    pub fn subject(mut self, subject: impl Into<String>) -> Self {
        self.subject = Some(subject.into());
        self
    }

    pub fn preview_text(mut self, text: impl Into<String>) -> Self {
        self.preview_text = Some(text.into());
        self
    }

    pub fn html(mut self, html: impl Into<String>) -> Self {
        self.html = Some(html.into());
        self
    }

    pub fn text(mut self, text: impl Into<String>) -> Self {
        self.text = Some(text.into());
        self
    }

    pub fn idempotency_key(mut self, key: impl Into<String>) -> Self {
        self.idempotency_key = Some(key.into());
        self
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Broadcast {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    pub status: String,
    #[serde(default)]
    pub segment_id: Option<String>,
    #[serde(default)]
    pub from: Option<String>,
    #[serde(default)]
    pub subject: Option<String>,
    #[serde(default)]
    pub html: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    pub created_at: String,
    #[serde(default)]
    pub scheduled_at: Option<String>,
    #[serde(default)]
    pub sent_at: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct BroadcastStatistics {
    pub recipients: u64,
    pub sent: u64,
    pub delivered: u64,
    pub opened: u64,
    pub clicked: u64,
    pub bounced: u64,
    pub complained: u64,
    pub unsubscribed: u64,
    pub skipped: u64,
    pub failed: u64,
}

#[derive(Deserialize)]
struct Tests {
    data: Vec<SentEmail>,
}

pub struct Broadcasts<'a>(pub(crate) &'a Flare);

impl Broadcasts<'_> {
    pub async fn create(&self, broadcast: BroadcastDraft) -> Result<Created> {
        self.0
            .post("/broadcasts")
            .json(&broadcast)?
            .idempotency_key(broadcast.idempotency_key)
            .send()
            .await
    }

    pub async fn get(&self, id: &str) -> Result<Broadcast> {
        self.0
            .get(format!("/broadcasts/{}", segment(id)?))
            .send()
            .await
    }

    pub async fn list(&self, list: List) -> Result<Page<Broadcast>> {
        self.0.get("/broadcasts").query(&list)?.send().await
    }

    pub async fn update(&self, id: &str, broadcast: BroadcastDraft) -> Result<Created> {
        self.0
            .patch(format!("/broadcasts/{}", segment(id)?))
            .json(&broadcast)?
            .send()
            .await
    }

    pub async fn send_test(&self, id: &str, to: &[&str]) -> Result<Vec<SentEmail>> {
        let tests: Tests = self
            .0
            .post(format!("/broadcasts/{}/test", segment(id)?))
            .json(&json!({"to": to}))?
            .send()
            .await?;
        Ok(tests.data)
    }

    pub async fn send(&self, id: &str) -> Result<Created> {
        self.launch(id, &json!({})).await
    }

    pub async fn schedule(&self, id: &str, when: &str) -> Result<Created> {
        self.launch(id, &json!({"scheduled_at": when})).await
    }

    pub async fn cancel(&self, id: &str) -> Result<Created> {
        self.0
            .post(format!("/broadcasts/{}/cancel", segment(id)?))
            .send()
            .await
    }

    pub async fn statistics(&self, id: &str) -> Result<BroadcastStatistics> {
        self.0
            .get(format!("/broadcasts/{}/statistics", segment(id)?))
            .send()
            .await
    }

    pub async fn delete(&self, id: &str) -> Result<Deleted> {
        self.0
            .delete(format!("/broadcasts/{}", segment(id)?))
            .send()
            .await
    }

    async fn launch(&self, id: &str, options: &Value) -> Result<Created> {
        self.0
            .post(format!("/broadcasts/{}/send", segment(id)?))
            .json(options)?
            .send()
            .await
    }
}
