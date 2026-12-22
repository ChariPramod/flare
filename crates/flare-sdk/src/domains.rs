use crate::{
    client::Flare,
    error::Result,
    page::{Deleted, List, Page},
    path::segment,
};
use serde::{Deserialize, Serialize};
use serde_json::json;

#[derive(Clone, Debug, Default, Serialize)]
pub struct NewDomain {
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    custom_return_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    open_tracking: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    click_tracking: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tracking_subdomain: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tls: Option<&'static str>,
}

impl NewDomain {
    pub fn new(name: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            ..Self::default()
        }
    }

    pub fn custom_return_path(mut self, label: impl Into<String>) -> Self {
        self.custom_return_path = Some(label.into());
        self
    }

    pub fn open_tracking(mut self, enabled: bool) -> Self {
        self.open_tracking = Some(enabled);
        self
    }

    pub fn click_tracking(mut self, enabled: bool) -> Self {
        self.click_tracking = Some(enabled);
        self
    }

    pub fn tracking_subdomain(mut self, label: impl Into<String>) -> Self {
        self.tracking_subdomain = Some(label.into());
        self
    }

    pub fn enforce_tls(mut self) -> Self {
        self.tls = Some("enforced");
        self
    }
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct DomainUpdate {
    #[serde(skip_serializing_if = "Option::is_none")]
    open_tracking: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    click_tracking: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tls: Option<&'static str>,
}

impl DomainUpdate {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn open_tracking(mut self, enabled: bool) -> Self {
        self.open_tracking = Some(enabled);
        self
    }

    pub fn click_tracking(mut self, enabled: bool) -> Self {
        self.click_tracking = Some(enabled);
        self
    }

    pub fn enforce_tls(mut self, enforced: bool) -> Self {
        self.tls = Some(if enforced {
            "enforced"
        } else {
            "opportunistic"
        });
        self
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct DnsRecord {
    pub record: String,
    pub name: String,
    #[serde(default)]
    pub host: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub ttl: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    pub value: String,
    #[serde(default)]
    pub priority: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub found: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub change: Option<String>,
    #[serde(default)]
    pub problem: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct DnsProvider {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub nameservers: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct DomainDns {
    pub domain: String,
    pub zone: String,
    pub provider: DnsProvider,
    pub zone_file: String,
    pub records: Vec<DnsRecord>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct DmarcSummary {
    pub reports: u64,
    pub messages: u64,
    pub pass: u64,
    pub fail: u64,
    pub dkim_pass: u64,
    pub spf_pass: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct DmarcSource {
    pub ip: String,
    pub messages: u64,
    pub pass: u64,
    pub fail: u64,
    pub dkim_pass: u64,
    pub spf_pass: u64,
    pub quarantined: u64,
    pub rejected: u64,
    pub dkim_domains: Vec<String>,
    pub spf_domains: Vec<String>,
    pub reporters: Vec<String>,
    pub last_reported_at: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct DmarcIntake {
    pub address: String,
    pub active: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct DomainDmarc {
    pub domain: String,
    pub intake: DmarcIntake,
    pub from: String,
    pub to: String,
    pub summary: DmarcSummary,
    pub sources: Vec<DmarcSource>,
    #[serde(default)]
    pub has_more_sources: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Domain {
    pub id: String,
    pub name: String,
    pub status: String,
    pub created_at: String,
    #[serde(default)]
    pub open_tracking: Option<bool>,
    #[serde(default)]
    pub click_tracking: Option<bool>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub records: Vec<DnsRecord>,
    #[serde(default)]
    pub dmarc: Option<DnsRecord>,
}

pub struct Domains<'a>(pub(crate) &'a Flare);

impl Domains<'_> {
    pub async fn create(&self, domain: NewDomain) -> Result<Domain> {
        self.0.post("/domains").json(&domain)?.send().await
    }

    pub async fn get(&self, id: &str) -> Result<Domain> {
        self.0
            .get(format!("/domains/{}", segment(id)?))
            .send()
            .await
    }

    pub async fn list(&self, list: List) -> Result<Page<Domain>> {
        self.0.get("/domains").query(&list)?.send().await
    }

    pub async fn update(&self, id: &str, update: DomainUpdate) -> Result<Domain> {
        self.0
            .patch(format!("/domains/{}", segment(id)?))
            .json(&update)?
            .send()
            .await
    }

    pub async fn dns(&self, id: &str) -> Result<DomainDns> {
        self.0
            .get(format!("/domains/{}/dns", segment(id)?))
            .send()
            .await
    }

    pub async fn zone_file(&self, id: &str) -> Result<String> {
        self.0
            .get(format!("/domains/{}/zone-file", segment(id)?))
            .text()
            .await
    }

    pub async fn dmarc(&self, id: &str, days: u32) -> Result<DomainDmarc> {
        self.0
            .get(format!("/domains/{}/dmarc", segment(id)?))
            .query(&json!({"days": days}))?
            .send()
            .await
    }

    pub async fn verify(&self, id: &str) -> Result<Domain> {
        self.0
            .post(format!("/domains/{}/verify", segment(id)?))
            .send()
            .await
    }

    pub async fn delete(&self, id: &str) -> Result<Deleted> {
        self.0
            .delete(format!("/domains/{}", segment(id)?))
            .send()
            .await
    }
}
