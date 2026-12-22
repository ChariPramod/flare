use super::model::Domain;
use axum::http::Uri;
use flare_core::config::Config;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::net::IpAddr;

const MX_PRIORITY: u16 = 10;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Purpose {
    Dkim,
    Spf,
    ReturnPath,
    Receiving,
    Tracking,
    Dmarc,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum Kind {
    Txt,
    Mx,
    Cname,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    NotStarted,
    Pending,
    Verified,
    Failed,
    TemporaryFailure,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Record {
    #[serde(rename = "type")]
    pub kind: Kind,
    pub name: String,
    pub value: String,
    pub purpose: Purpose,
    pub required: bool,
    pub status: Status,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub priority: Option<u16>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub found: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub change: Option<Change>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Change {
    Add,
    Replace,
    RemoveOthers,
}

impl Record {
    fn new(kind: Kind, purpose: Purpose, name: String, value: String) -> Self {
        Self {
            kind,
            name,
            value,
            purpose,
            required: purpose == Purpose::Dkim,
            status: Status::Pending,
            priority: (kind == Kind::Mx).then_some(MX_PRIORITY),
            found: Vec::new(),
            problem: None,
            change: None,
            expected: None,
        }
    }

    pub fn same_as(&self, other: &Self) -> bool {
        self.kind == other.kind && self.name == other.name && self.value == other.value
    }
}

pub fn dkim_host(selector: &str, domain: &str) -> String {
    format!("{selector}._domainkey.{domain}")
}

fn dkim_value(public_key: &str) -> String {
    format!("v=DKIM1; k=rsa; p={public_key}")
}

fn spf_value(config: &Config) -> String {
    let sources = match &config.spf_include {
        Some(include) => format!("include:{include}"),
        None if config.direct_source_ips.is_empty() => format!("a:{}", config.helo_name),
        None => config
            .direct_source_ips
            .iter()
            .map(|ip| match ip {
                IpAddr::V4(ip) => format!("ip4:{ip}"),
                IpAddr::V6(ip) => format!("ip6:{ip}"),
            })
            .collect::<Vec<_>>()
            .join(" "),
    };
    format!("v=spf1 {sources} ~all")
}

fn tracking_host(config: &Config) -> String {
    config
        .tracking_url
        .parse::<Uri>()
        .ok()
        .and_then(|uri| uri.host().map(str::to_owned))
        .unwrap_or_else(|| config.helo_name.clone())
}

struct Postal {
    host: String,
    target: String,
    spf_host: String,
}

pub fn uses_postal(config: &Config) -> bool {
    postal(config).is_some()
}

fn postal(config: &Config) -> Option<Postal> {
    let transports: Vec<Value> = serde_json::from_str(config.mail_transports.as_deref()?).ok()?;
    let setting = |name: &str| {
        config
            .env
            .get(name)
            .filter(|value| !value.is_empty())
            .cloned()
    };
    let hostname = setting("POSTAL_HOSTNAME").unwrap_or_else(|| "postal.localhost".into());
    transports
        .iter()
        .any(|transport| transport["kind"] == "postal")
        .then(|| Postal {
            host: setting("POSTAL_RETURN_PATH_PREFIX").unwrap_or_else(|| "psrp".into()),
            target: setting("POSTAL_RETURN_PATH").unwrap_or_else(|| hostname.clone()),
            spf_host: setting("POSTAL_SPF_HOST").unwrap_or(hostname),
        })
}

fn bounce_records(config: &Config, domain: &Domain) -> Vec<Record> {
    let name = &domain.name;
    if let Some(postal) = postal(config) {
        return vec![
            Record::new(
                Kind::Txt,
                Purpose::Spf,
                name.clone(),
                format!("v=spf1 include:{} ~all", postal.spf_host),
            ),
            Record::new(
                Kind::Cname,
                Purpose::ReturnPath,
                format!("{}.{name}", postal.host),
                postal.target,
            ),
        ];
    }
    let host = return_path(config, domain);
    match &config.return_path_target {
        Some(target) => vec![Record::new(
            Kind::Cname,
            Purpose::ReturnPath,
            host,
            target.clone(),
        )],
        None => vec![
            Record::new(
                Kind::Mx,
                Purpose::ReturnPath,
                host.clone(),
                config.receiving_host.clone(),
            ),
            Record::new(Kind::Txt, Purpose::Spf, host, spf_value(config)),
        ],
    }
}

pub fn return_path(config: &Config, domain: &Domain) -> String {
    let prefix = match (postal(config), &domain.return_path) {
        (Some(postal), _) => postal.host,
        (None, Some(prefix)) => prefix.clone(),
        (None, None) => config.return_path_prefix.clone(),
    };
    format!("{prefix}.{}", domain.name)
}

pub fn instructions(config: &Config, domain: &Domain) -> Vec<Record> {
    let name = &domain.name;
    let mut records = vec![Record::new(
        Kind::Txt,
        Purpose::Dkim,
        dkim_host(&domain.dkim_selector, name),
        dkim_value(&domain.dkim_public),
    )];
    if let (Some(selector), Some(public)) = (&domain.next_dkim_selector, &domain.next_dkim_public) {
        records.push(Record::new(
            Kind::Txt,
            Purpose::Dkim,
            dkim_host(selector, name),
            dkim_value(public),
        ));
    }
    if domain.sending {
        records.extend(bounce_records(config, domain));
    }
    if domain.tracked() {
        records.push(Record::new(
            Kind::Cname,
            Purpose::Tracking,
            format!("{}.{name}", domain.tracking_subdomain),
            tracking_host(config),
        ));
    }
    if domain.receiving {
        records.push(Record::new(
            Kind::Mx,
            Purpose::Receiving,
            name.clone(),
            config.receiving_host.clone(),
        ));
    }
    records.push(Record::new(
        Kind::Txt,
        Purpose::Dmarc,
        format!("_dmarc.{name}"),
        "v=DMARC1; p=none".into(),
    ));
    records
}

pub fn zone(domain: &str) -> &str {
    psl::domain_str(domain).unwrap_or(domain)
}

pub fn relative<'a>(host: &'a str, zone: &str) -> &'a str {
    if host == zone {
        return "@";
    }
    host.strip_suffix(zone)
        .and_then(|rest| rest.strip_suffix('.'))
        .unwrap_or(host)
}

fn label(purpose: Purpose) -> &'static str {
    match purpose {
        Purpose::Dkim => "DKIM",
        Purpose::Spf | Purpose::ReturnPath => "SPF",
        Purpose::Receiving => "Receiving",
        Purpose::Tracking => "Tracking",
        Purpose::Dmarc => "DMARC",
    }
}

pub fn describe(record: &Record, domain: &str, status: Status) -> Value {
    let mut body = json!({
        "record": label(record.purpose),
        "name": relative(&record.name, zone(domain)),
        "host": record.name,
        "type": record.kind,
        "ttl": "Auto",
        "status": status,
        "value": record.value,
    });
    if let Some(priority) = record.priority {
        body["priority"] = priority.into();
    }
    if status != Status::Verified && status != Status::NotStarted {
        body["found"] = record.found.clone().into();
        body["problem"] = record.problem.clone().into();
        body["expected"] = record
            .expected
            .as_ref()
            .unwrap_or(&record.value)
            .clone()
            .into();
        body["change"] = json!(record.change);
    }
    body
}
