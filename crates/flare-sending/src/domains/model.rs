use super::records::{self, Purpose, Record, Status};
use chrono::{DateTime, Utc};
use flare_core::{ApiError, App, Result, Tenant, config::Config, db::Tx};
use serde_json::{Value, json};
use sqlx::{QueryBuilder, types::Json};
use uuid::Uuid;

pub const COLUMNS: &str = "domains.id, domains.org_id, domains.environment_id, domains.name, domains.region, domains.status,
    domains.sending, domains.receiving, domains.open_tracking, domains.click_tracking, domains.tracking_subdomain,
    domains.enforce_tls, domains.return_path, domains.dkim_selector, domains.dkim_public, domains.next_dkim_selector,
    domains.next_dkim_public, domains.records, domains.verification_attempts, domains.verified_at, domains.checked_at,
    domains.created_at";

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct Domain {
    pub id: Uuid,
    pub org_id: Uuid,
    pub environment_id: Uuid,
    pub name: String,
    pub region: String,
    pub status: String,
    pub sending: bool,
    pub receiving: bool,
    pub open_tracking: bool,
    pub click_tracking: bool,
    pub tracking_subdomain: String,
    pub enforce_tls: bool,
    pub return_path: Option<String>,
    pub dkim_selector: String,
    pub dkim_public: String,
    pub next_dkim_selector: Option<String>,
    pub next_dkim_public: Option<String>,
    pub records: Json<Value>,
    pub verification_attempts: i32,
    pub verified_at: Option<DateTime<Utc>>,
    pub checked_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

fn switch(enabled: bool) -> &'static str {
    if enabled { "enabled" } else { "disabled" }
}

impl Domain {
    pub fn tenant(&self) -> Tenant {
        Tenant {
            org_id: self.org_id,
            environment_id: self.environment_id,
        }
    }

    pub fn tracked(&self) -> bool {
        self.open_tracking || self.click_tracking
    }

    pub fn current_records(&self, config: &Config) -> Vec<Record> {
        let stored: Vec<Record> = self
            .records
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|record| serde_json::from_value(record.clone()).ok())
            .collect();
        records::instructions(config, self)
            .into_iter()
            .map(|wanted| {
                stored
                    .iter()
                    .find(|known| known.same_as(&wanted))
                    .cloned()
                    .unwrap_or(wanted)
            })
            .collect()
    }

    fn shown_status(&self, record: &Record) -> Status {
        match (self.status.as_str(), record.status) {
            ("not_started", _) => Status::NotStarted,
            ("pending", Status::Failed) => Status::Pending,
            (_, status) => status,
        }
    }

    pub fn public_status(&self, records: &[Record]) -> &str {
        match self.status.as_str() {
            "verified" if self.records.as_array().is_none_or(Vec::is_empty) => "verified",
            "verified" => {
                let mut needed = records.iter().filter(|record| {
                    record.purpose != Purpose::Dmarc
                        && Some(&record.name) != self.next_dkim_host().as_ref()
                });
                if needed.clone().any(|record| record.status == Status::Failed) {
                    "partially_failed"
                } else if needed.any(|record| record.status != Status::Verified) {
                    "partially_verified"
                } else {
                    "verified"
                }
            }
            "temporary_failure" => "pending",
            other => other,
        }
    }

    pub fn next_dkim_host(&self) -> Option<String> {
        self.next_dkim_selector
            .as_ref()
            .map(|selector| records::dkim_host(selector, &self.name))
    }

    pub fn summary(&self, config: &Config) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "status": self.public_status(&self.current_records(config)),
            "created_at": self.created_at,
            "region": self.region,
            "open_tracking": self.open_tracking,
            "click_tracking": self.click_tracking,
            "tracking_subdomain": self.tracking_subdomain,
            "tls": if self.enforce_tls { "enforced" } else { "opportunistic" },
            "capabilities": {
                "sending": switch(self.sending),
                "receiving": switch(self.receiving),
            },
        })
    }

    pub fn details(&self, config: &Config) -> Value {
        let mut body = self.summary(config);
        body["object"] = "domain".into();
        body["custom_return_path"] = self
            .return_path
            .as_deref()
            .unwrap_or(&config.return_path_prefix)
            .into();
        body["verified_at"] = json!(self.verified_at);
        body["checked_at"] = json!(self.checked_at);
        let (dmarc, required): (Vec<Record>, Vec<Record>) = self
            .current_records(config)
            .into_iter()
            .partition(|record| record.purpose == Purpose::Dmarc);
        let describe =
            |record: &Record| records::describe(record, &self.name, self.shown_status(record));
        body["records"] = required.iter().map(describe).collect();
        body["dmarc"] = dmarc.first().map(describe).into();
        if let Some(selector) = &self.next_dkim_selector {
            body["dkim_rotation"] = json!({"status": "pending", "selector": selector, "current_selector": self.dkim_selector});
        }
        body
    }

    pub fn event(&self, config: &Config) -> Value {
        let details = self.details(config);
        let mut event = json!({});
        for field in ["id", "name", "status", "created_at", "region", "records"] {
            event[field] = details[field].clone();
        }
        event
    }
}

pub async fn load(tx: &mut Tx, id: Uuid, lock: bool) -> Result<Domain> {
    let mut query = QueryBuilder::new("select ");
    query
        .push(COLUMNS)
        .push(" from domains where domains.id = ")
        .push_bind(id);
    if lock {
        query.push(" for update");
    }
    query
        .build_query_as()
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Domain"))
}

pub async fn get(app: &App, tenant: Tenant, id: Uuid) -> Result<Domain> {
    let mut tx = app.tenant(tenant).await?;
    let domain = load(&mut tx, id, false).await?;
    tx.commit().await?;
    Ok(domain)
}
