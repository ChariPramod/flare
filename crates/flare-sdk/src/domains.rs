use crate::{
    client::Flare,
    error::Result,
    page::{Deleted, List, Page},
};
use serde::{Deserialize, Serialize};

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
    #[serde(default)]
    pub problem: Option<String>,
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
        self.0.get(format!("/domains/{id}")).send().await
    }

    pub async fn list(&self, list: List) -> Result<Page<Domain>> {
        self.0.get("/domains").query(&list)?.send().await
    }

    pub async fn update(&self, id: &str, update: DomainUpdate) -> Result<Domain> {
        self.0
            .patch(format!("/domains/{id}"))
            .json(&update)?
            .send()
            .await
    }

    pub async fn verify(&self, id: &str) -> Result<Domain> {
        self.0.post(format!("/domains/{id}/verify")).send().await
    }

    pub async fn delete(&self, id: &str) -> Result<Deleted> {
        self.0.delete(format!("/domains/{id}")).send().await
    }
}
