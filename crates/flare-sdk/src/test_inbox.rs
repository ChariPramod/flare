use crate::{
    client::Flare,
    emails::EmailDetails,
    error::Result,
    page::{Deleted, List, Page},
    path::segment,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;

const DEFAULT_WAIT: u64 = 30;
const ANSWER_TIME: Duration = Duration::from_secs(15);

#[derive(Clone, Debug, Serialize)]
pub struct WaitFor {
    #[serde(skip_serializing_if = "Option::is_none")]
    to: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    subject: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    since: Option<String>,
    timeout: u64,
}

impl Default for WaitFor {
    fn default() -> Self {
        Self {
            to: None,
            subject: None,
            since: None,
            timeout: DEFAULT_WAIT,
        }
    }
}

impl WaitFor {
    pub fn any() -> Self {
        Self::default()
    }

    pub fn to(mut self, address: impl Into<String>) -> Self {
        self.to = Some(address.into());
        self
    }

    pub fn subject(mut self, text: impl Into<String>) -> Self {
        self.subject = Some(text.into());
        self
    }

    pub fn since(mut self, timestamp: impl Into<String>) -> Self {
        self.since = Some(timestamp.into());
        self
    }

    pub fn timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout.as_secs();
        self
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Link {
    pub url: String,
    pub text: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct TestEmail {
    #[serde(flatten)]
    pub email: EmailDetails,
    #[serde(default)]
    pub headers: Value,
    #[serde(default)]
    pub links: Vec<Link>,
    #[serde(default)]
    pub codes: Vec<String>,
}

pub struct TestInbox<'a>(pub(crate) &'a Flare);

impl TestInbox<'_> {
    pub async fn list(&self, list: List) -> Result<Page<EmailDetails>> {
        self.0.get("/test-inbox").query(&list)?.send().await
    }

    pub async fn get(&self, id: &str) -> Result<TestEmail> {
        self.0
            .get(format!("/test-inbox/{}", segment(id)?))
            .send()
            .await
    }

    pub async fn wait(&self, wanted: WaitFor) -> Result<TestEmail> {
        let patience = Duration::from_secs(wanted.timeout) + ANSWER_TIME;
        self.0
            .get("/test-inbox/wait")
            .query(&wanted)?
            .timeout(Some(patience))
            .send()
            .await
    }

    pub async fn clear(&self) -> Result<Deleted> {
        self.0.delete("/test-inbox").send().await
    }
}
