use serde::Serialize;
use std::{net::IpAddr, time::Duration};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TlsPolicy {
    Never,
    Opportunistic,
    Required,
}

#[derive(Clone, Debug)]
pub struct Target {
    pub host: String,
    pub ips: Vec<IpAddr>,
    pub port: u16,
    pub implicit_tls: bool,
    pub tls: TlsPolicy,
    pub credentials: Option<(String, String)>,
    pub helo: String,
    pub source_ip: Option<IpAddr>,
    pub timeout: Duration,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    Accepted,
    Transient,
    Permanent,
    Ambiguous,
}

#[derive(Clone, Debug, Serialize)]
pub struct RecipientResult {
    pub address: String,
    pub verdict: Verdict,
    pub code: Option<u16>,
    pub enhanced_code: Option<String>,
    pub reply: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Step {
    pub name: String,
    pub code: Option<u16>,
    pub reply: Option<String>,
    pub ms: u64,
}

#[derive(Clone, Debug, Serialize)]
pub struct Exchange {
    pub destination: String,
    pub host: Option<String>,
    pub remote_ip: Option<IpAddr>,
    pub tls_version: Option<String>,
    pub tls_cipher: Option<String>,
    pub recipients: Vec<RecipientResult>,
    pub steps: Vec<Step>,
    pub duration_ms: u64,
}

pub async fn deliver(target: &Target, from: &str, to: &[String], _raw: &[u8]) -> Exchange {
    let _ = from;
    Exchange {
        destination: target.host.clone(),
        host: Some(target.host.clone()),
        remote_ip: None,
        tls_version: None,
        tls_cipher: None,
        recipients: to
            .iter()
            .map(|address| RecipientResult {
                address: address.clone(),
                verdict: Verdict::Transient,
                code: None,
                enhanced_code: None,
                reply: "SMTP delivery is not available yet".into(),
            })
            .collect(),
        steps: Vec::new(),
        duration_ms: 0,
    }
}
