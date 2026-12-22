use crate::{
    client::Flare,
    error::Result,
    page::{Created, ExportFormat, List, Page},
    path::segment,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use reqwest::Response;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Tag {
    pub name: String,
    pub value: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Attachment {
    #[serde(skip_serializing_if = "Option::is_none")]
    filename: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    content: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    content_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    content_id: Option<String>,
}

impl Attachment {
    pub fn new(filename: impl Into<String>, content: impl AsRef<[u8]>) -> Self {
        Self {
            filename: Some(filename.into()),
            content: Some(STANDARD.encode(content)),
            path: None,
            content_type: None,
            content_id: None,
        }
    }

    pub fn from_url(url: impl Into<String>) -> Self {
        Self {
            filename: None,
            content: None,
            path: Some(url.into()),
            content_type: None,
            content_id: None,
        }
    }

    pub fn filename(mut self, filename: impl Into<String>) -> Self {
        self.filename = Some(filename.into());
        self
    }

    pub fn content_type(mut self, content_type: impl Into<String>) -> Self {
        self.content_type = Some(content_type.into());
        self
    }

    pub fn inline(mut self, content_id: impl Into<String>) -> Self {
        self.content_id = Some(content_id.into());
        self
    }
}

#[derive(Clone, Debug, Serialize)]
struct Template {
    id: String,
    variables: Map<String, Value>,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Email {
    from: String,
    to: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    cc: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    bcc: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    reply_to: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    subject: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    html: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    headers: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    attachments: Vec<Attachment>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    tags: Vec<Tag>,
    #[serde(skip_serializing_if = "Option::is_none")]
    scheduled_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    topic_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    template: Option<Template>,
    #[serde(skip)]
    idempotency_key: Option<String>,
}

impl Email {
    pub fn new(from: impl Into<String>, to: impl Into<String>) -> Self {
        Self {
            from: from.into(),
            to: vec![to.into()],
            ..Self::default()
        }
    }

    pub fn to(mut self, address: impl Into<String>) -> Self {
        self.to.push(address.into());
        self
    }

    pub fn cc(mut self, address: impl Into<String>) -> Self {
        self.cc.push(address.into());
        self
    }

    pub fn bcc(mut self, address: impl Into<String>) -> Self {
        self.bcc.push(address.into());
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

    pub fn html(mut self, html: impl Into<String>) -> Self {
        self.html = Some(html.into());
        self
    }

    pub fn text(mut self, text: impl Into<String>) -> Self {
        self.text = Some(text.into());
        self
    }

    pub fn header(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.headers.insert(name.into(), value.into());
        self
    }

    pub fn attachment(mut self, attachment: Attachment) -> Self {
        self.attachments.push(attachment);
        self
    }

    pub fn tag(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.tags.push(Tag {
            name: name.into(),
            value: value.into(),
        });
        self
    }

    pub fn scheduled_at(mut self, when: impl Into<String>) -> Self {
        self.scheduled_at = Some(when.into());
        self
    }

    pub fn topic(mut self, topic_id: impl Into<String>) -> Self {
        self.topic_id = Some(topic_id.into());
        self
    }

    pub fn template(mut self, id: impl Into<String>, variables: Map<String, Value>) -> Self {
        self.template = Some(Template {
            id: id.into(),
            variables,
        });
        self
    }

    pub fn idempotency_key(mut self, key: impl Into<String>) -> Self {
        self.idempotency_key = Some(key.into());
        self
    }
}

#[derive(Clone, Debug, Default)]
pub struct Batch {
    emails: Vec<Email>,
    permissive: bool,
    idempotency_key: Option<String>,
}

impl Batch {
    pub fn new(emails: impl IntoIterator<Item = Email>) -> Self {
        Self {
            emails: emails.into_iter().collect(),
            ..Self::default()
        }
    }

    pub fn permissive(mut self) -> Self {
        self.permissive = true;
        self
    }

    pub fn idempotency_key(mut self, key: impl Into<String>) -> Self {
        self.idempotency_key = Some(key.into());
        self
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct SentEmail {
    pub id: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct BatchError {
    pub index: usize,
    pub message: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct BatchResult {
    pub data: Vec<SentEmail>,
    #[serde(default)]
    pub errors: Vec<BatchError>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct EmailDetails {
    pub id: String,
    pub from: String,
    pub to: Vec<String>,
    #[serde(default)]
    pub cc: Option<Vec<String>>,
    #[serde(default)]
    pub bcc: Option<Vec<String>>,
    #[serde(default)]
    pub reply_to: Option<Vec<String>>,
    #[serde(default)]
    pub subject: Option<String>,
    #[serde(default)]
    pub html: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub message_id: Option<String>,
    #[serde(default)]
    pub last_event: Option<String>,
    #[serde(default)]
    pub scheduled_at: Option<String>,
    #[serde(default)]
    pub tags: Option<Vec<Tag>>,
    pub created_at: String,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct EmailFilter {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subject: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tag: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub domain_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_after: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_before: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub q: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Selection {
    #[serde(skip_serializing_if = "Option::is_none")]
    ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    filter: Option<EmailFilter>,
    #[serde(skip_serializing_if = "Option::is_none")]
    limit: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    after: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    dry_run: bool,
}

impl Selection {
    pub fn ids<T: Into<String>>(ids: impl IntoIterator<Item = T>) -> Self {
        Self {
            ids: Some(ids.into_iter().map(Into::into).collect()),
            ..Self::default()
        }
    }

    pub fn matching(filter: EmailFilter) -> Self {
        Self {
            filter: Some(filter),
            ..Self::default()
        }
    }

    pub fn limit(mut self, limit: u32) -> Self {
        self.limit = Some(limit);
        self
    }

    pub fn after(mut self, id: impl Into<String>) -> Self {
        self.after = Some(id.into());
        self
    }

    fn dry(mut self) -> Self {
        self.dry_run = true;
        self
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Refusal {
    pub name: String,
    pub message: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Canceled {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<Refusal>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Resent {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<Refusal>,
}

#[derive(Deserialize)]
struct Matched {
    matched: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct StoredAttachment {
    pub id: String,
    #[serde(default)]
    pub filename: Option<String>,
    pub size: u64,
    pub content_type: String,
    #[serde(default)]
    pub content_id: Option<String>,
    pub download_url: String,
    pub expires_at: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct TimelineEntry {
    pub at: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub summary: String,
    #[serde(default)]
    pub recipient: Option<String>,
    #[serde(default)]
    pub data: Value,
}

pub struct Emails<'a>(pub(crate) &'a Flare);

impl Emails<'_> {
    pub async fn send(&self, email: Email) -> Result<SentEmail> {
        self.0
            .post("/emails")
            .json(&email)?
            .idempotency_key(email.idempotency_key)
            .send()
            .await
    }

    pub async fn send_batch(&self, batch: Batch) -> Result<BatchResult> {
        let mode = if batch.permissive {
            "permissive"
        } else {
            "strict"
        };
        self.0
            .post("/emails/batch")
            .header("x-batch-validation", mode)
            .json(&batch.emails)?
            .idempotency_key(batch.idempotency_key)
            .send()
            .await
    }

    pub async fn get(&self, id: &str) -> Result<EmailDetails> {
        self.0.get(format!("/emails/{}", segment(id)?)).send().await
    }

    pub async fn list(&self, list: List) -> Result<Page<EmailDetails>> {
        self.0.get("/emails").query(&list)?.send().await
    }

    pub async fn reschedule(&self, id: &str, when: &str) -> Result<Created> {
        self.0
            .patch(format!("/emails/{}", segment(id)?))
            .json(&json!({"scheduled_at": when}))?
            .send()
            .await
    }

    pub async fn cancel(&self, id: &str) -> Result<Created> {
        self.0
            .post(format!("/emails/{}/cancel", segment(id)?))
            .send()
            .await
    }

    pub async fn resend(&self, id: &str, to: &[&str]) -> Result<SentEmail> {
        let body = if to.is_empty() {
            json!({})
        } else {
            json!({"to": to})
        };
        self.0
            .post(format!("/emails/{}/resend", segment(id)?))
            .json(&body)?
            .idempotency_key(None)
            .send()
            .await
    }

    pub async fn cancel_many(&self, selection: Selection) -> Result<Page<Canceled>> {
        self.0.post("/emails/cancel").json(&selection)?.send().await
    }

    pub async fn count_cancelable(&self, selection: Selection) -> Result<u64> {
        self.count("/emails/cancel", selection).await
    }

    pub async fn resend_many(
        &self,
        selection: Selection,
        idempotency_key: Option<String>,
    ) -> Result<Page<Resent>> {
        self.0
            .post("/emails/resend")
            .json(&selection)?
            .idempotency_key(idempotency_key)
            .send()
            .await
    }

    pub async fn count_resendable(&self, selection: Selection) -> Result<u64> {
        self.count("/emails/resend", selection).await
    }

    async fn count(&self, path: &str, selection: Selection) -> Result<u64> {
        let request = self.0.post(path).json(&selection.dry())?;
        let answer: Matched = request.send().await?;
        Ok(answer.matched)
    }

    pub async fn export(&self, format: ExportFormat, filter: &EmailFilter) -> Result<Response> {
        self.0
            .get("/emails/export")
            .query(&format.parameter())?
            .query(filter)?
            .timeout(None)
            .response()
            .await
    }

    pub async fn attachments(&self, id: &str, list: List) -> Result<Page<StoredAttachment>> {
        self.0
            .get(format!("/emails/{}/attachments", segment(id)?))
            .query(&list)?
            .send()
            .await
    }

    pub async fn timeline(&self, id: &str) -> Result<Vec<TimelineEntry>> {
        let timeline: Page<TimelineEntry> = self
            .0
            .get(format!("/emails/{}/timeline", segment(id)?))
            .send()
            .await?;
        Ok(timeline.data)
    }
}
