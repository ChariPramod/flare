use crate::{client::Flare, error::Result};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Clone, Debug, Default, Serialize)]
pub struct MetricsQuery {
    #[serde(skip_serializing_if = "Option::is_none")]
    start_date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    end_date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    timezone: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    granularity: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    by: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    domain_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tag: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    include_sandbox: Option<bool>,
}

impl MetricsQuery {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn between(mut self, start: impl Into<String>, end: impl Into<String>) -> Self {
        self.start_date = Some(start.into());
        self.end_date = Some(end.into());
        self
    }

    pub fn timezone(mut self, name: impl Into<String>) -> Self {
        self.timezone = Some(name.into());
        self
    }

    pub fn granularity(mut self, granularity: impl Into<String>) -> Self {
        self.granularity = Some(granularity.into());
        self
    }

    pub fn domain(mut self, domain_id: impl Into<String>) -> Self {
        self.domain_id = Some(domain_id.into());
        self
    }

    pub fn tag(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.tag = Some(format!("{}:{}", name.into(), value.into()));
        self
    }

    pub fn include_captured(mut self) -> Self {
        self.include_sandbox = Some(true);
        self
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct Numbers {
    pub sent: u64,
    pub delivered: u64,
    pub delivery_delayed: u64,
    pub bounced: u64,
    pub complained: u64,
    pub suppressed: u64,
    pub failed: u64,
    pub unsubscribed: u64,
    pub opened: u64,
    pub unique_opened: u64,
    pub clicked: u64,
    pub unique_clicked: u64,
    pub delivery_rate: f64,
    pub bounce_rate: f64,
    pub complaint_rate: f64,
    pub open_rate: f64,
    pub click_rate: f64,
    pub unsubscribe_rate: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct MetricsRow {
    #[serde(flatten)]
    pub numbers: Numbers,
    #[serde(flatten)]
    pub group: Map<String, Value>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Report {
    pub start_date: String,
    pub end_date: String,
    pub totals: Numbers,
    #[serde(default)]
    pub data: Vec<MetricsRow>,
}

pub struct Metrics<'a>(pub(crate) &'a Flare);

impl Metrics<'_> {
    pub async fn totals(&self, query: MetricsQuery) -> Result<Report> {
        self.0.get("/emails/metrics").query(&query)?.send().await
    }

    pub async fn timeseries(&self, query: MetricsQuery) -> Result<Report> {
        self.0
            .get("/metrics/timeseries")
            .query(&query)?
            .send()
            .await
    }

    pub async fn breakdown(&self, by: &str, query: MetricsQuery) -> Result<Report> {
        let query = MetricsQuery {
            by: Some(by.to_owned()),
            ..query
        };
        self.0.get("/metrics/breakdown").query(&query)?.send().await
    }
}
