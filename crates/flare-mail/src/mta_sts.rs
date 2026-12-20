use anyhow::{Context, Result, ensure};
use async_trait::async_trait;
use chrono::{DateTime, Duration, Utc};
use flare_core::{
    dns::Dns,
    http::{SafeHttp, SafeRequest},
};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, sync::Mutex};

const FETCH_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);
const MAX_POLICY: usize = 64 * 1024;
const MAX_AGE: i64 = 31_557_600;
const RETRY_MINUTES: i64 = 5;
const MAX_CACHED: usize = 10_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Enforce,
    Testing,
    None,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Policy {
    pub mode: Mode,
    pub mx: Vec<String>,
    pub max_age: i64,
}

impl Policy {
    pub fn parse(text: &str) -> Result<Self> {
        let mut version = None;
        let mut mode = None;
        let mut max_age = None;
        let mut mx = Vec::new();
        for line in text.lines().filter(|line| !line.trim().is_empty()) {
            let (key, value) = line.split_once(':').context("a line has no colon")?;
            let value = value.trim();
            match key.trim() {
                "version" => version = version.or(Some(value)),
                "mode" => mode = mode.or(Some(value)),
                "max_age" => max_age = max_age.or(Some(value)),
                "mx" => mx.push(value.trim_end_matches('.').to_ascii_lowercase()),
                _ => {}
            }
        }
        ensure!(version == Some("STSv1"), "the version is not STSv1");
        let mode = match mode {
            Some("enforce") => Mode::Enforce,
            Some("testing") => Mode::Testing,
            Some("none") => Mode::None,
            _ => anyhow::bail!("the mode is missing or unknown"),
        };
        ensure!(mode == Mode::None || !mx.is_empty(), "no mx is listed");
        let max_age: i64 = max_age.context("max_age is missing")?.parse()?;
        ensure!((0..=MAX_AGE).contains(&max_age), "max_age is out of range");
        Ok(Self { mode, mx, max_age })
    }

    pub fn allows(&self, host: &str) -> bool {
        let host = host.trim_end_matches('.').to_ascii_lowercase();
        self.mx
            .iter()
            .any(|pattern| match pattern.strip_prefix("*.") {
                Some(parent) => host
                    .split_once('.')
                    .is_some_and(|(label, rest)| !label.is_empty() && rest == parent),
                None => *pattern == host,
            })
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CachedPolicy {
    pub id: String,
    pub policy: Option<Policy>,
    pub expires_at: DateTime<Utc>,
    pub retry_at: Option<DateTime<Utc>>,
}

#[async_trait]
pub trait PolicyCache: Send + Sync {
    async fn get(&self, domain: &str) -> Option<CachedPolicy>;
    async fn put(&self, domain: &str, entry: CachedPolicy);
}

#[derive(Default)]
pub struct MemoryCache(Mutex<HashMap<String, CachedPolicy>>);

#[async_trait]
impl PolicyCache for MemoryCache {
    async fn get(&self, domain: &str) -> Option<CachedPolicy> {
        self.0.lock().ok()?.get(domain).cloned()
    }

    async fn put(&self, domain: &str, entry: CachedPolicy) {
        let Ok(mut entries) = self.0.lock() else {
            return;
        };
        if entries.len() >= MAX_CACHED {
            let now = Utc::now();
            entries.retain(|_, entry| entry.expires_at > now);
        }
        if entries.len() >= MAX_CACHED {
            entries.clear();
        }
        entries.insert(domain.to_owned(), entry);
    }
}

fn record_id(records: &[String]) -> Option<String> {
    let mut policies = records.iter().filter_map(|record| {
        let mut tags = record.split(';').map(str::trim);
        (tags.next() == Some("v=STSv1")).then(|| {
            tags.find_map(|tag| tag.strip_prefix("id="))
                .unwrap_or_default()
                .trim()
                .to_owned()
        })
    });
    let id = policies.next()?;
    let valid = (1..=32).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_alphanumeric());
    (valid && policies.next().is_none()).then_some(id)
}

async fn fetch(http: &SafeHttp, domain: &str) -> Result<Policy> {
    let url = format!("https://mta-sts.{domain}/.well-known/mta-sts.txt").parse()?;
    let response = http
        .send(SafeRequest {
            method: Default::default(),
            url,
            headers: Default::default(),
            body: Default::default(),
            timeout: FETCH_TIMEOUT,
            max_response_bytes: MAX_POLICY,
            truncate: false,
        })
        .await?;
    ensure!(response.status == 200, "HTTP status {}", response.status);
    let plain = response
        .headers
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.to_ascii_lowercase().starts_with("text/plain"));
    ensure!(plain, "the policy is not text/plain");
    Policy::parse(std::str::from_utf8(&response.body)?)
}

pub async fn policy(
    dns: &dyn Dns,
    http: &SafeHttp,
    cache: &dyn PolicyCache,
    domain: &str,
) -> Option<Policy> {
    let now = Utc::now();
    let cached = cache
        .get(domain)
        .await
        .filter(|entry| entry.expires_at > now);
    let announced = dns
        .txt(&format!("_mta-sts.{domain}"))
        .await
        .ok()
        .and_then(|records| record_id(&records));
    let Some(id) = announced else {
        return cached.and_then(|entry| entry.policy);
    };
    if let Some(entry) = &cached
        && (entry.id == id || entry.retry_at.is_some_and(|at| at > now))
    {
        return entry.policy.clone();
    }
    let entry = match fetch(http, domain).await {
        Ok(policy) => CachedPolicy {
            id,
            expires_at: now + Duration::seconds(policy.max_age),
            policy: Some(policy),
            retry_at: None,
        },
        Err(error) => {
            tracing::debug!(domain, %error, "could not fetch an MTA-STS policy");
            let retry_at = now + Duration::minutes(RETRY_MINUTES);
            match cached {
                Some(entry) if entry.policy.is_some() => CachedPolicy {
                    retry_at: Some(retry_at),
                    ..entry
                },
                _ => CachedPolicy {
                    id: String::new(),
                    policy: None,
                    expires_at: retry_at,
                    retry_at: Some(retry_at),
                },
            }
        }
    };
    let policy = entry.policy.clone();
    cache.put(domain, entry).await;
    policy
}

#[cfg(test)]
mod tests {
    use super::*;
    use flare_core::dns::FakeDns;
    use std::sync::Arc;

    const TEXT: &str =
        "version: STSv1\r\nmode: enforce\r\nmx: mail.example.com\r\nmx: *.example.net\r\nmax_age: 604800\r\n";

    #[test]
    fn policies_are_parsed_and_matched() {
        let policy = Policy::parse(TEXT).unwrap();
        assert_eq!(policy.mode, Mode::Enforce);
        assert!(policy.allows("Mail.Example.com."));
        assert!(policy.allows("mx1.example.net"));
        for host in ["example.net", "a.b.example.net", "mail.example.org"] {
            assert!(!policy.allows(host), "{host}");
        }
        for (from, to) in [
            ("STSv1", "STSv2"),
            ("enforce", "maybe"),
            ("604800", "999999999999"),
            ("max_age: 604800", ""),
            ("mx: ", "x: "),
        ] {
            assert!(Policy::parse(&TEXT.replace(from, to)).is_err(), "{from}");
        }
    }

    #[test]
    fn only_one_valid_record_announces_a_policy() {
        let id = |records: &[&str]| {
            let records: Vec<String> = records.iter().map(|text| (*text).to_owned()).collect();
            record_id(&records)
        };
        assert_eq!(id(&["other", "v=STSv1; id=2026a;"]), Some("2026a".into()));
        assert_eq!(id(&["v=STSv1; id=1", "v=STSv1; id=2"]), None);
        assert_eq!(id(&["v=STSv1; id=bad-id"]), None);
        assert_eq!(id(&["v=STSv1;"]), None);
    }

    #[tokio::test]
    async fn a_failed_fetch_keeps_the_known_policy_and_waits_before_retrying() {
        let dns = Arc::new(FakeDns::default());
        dns.set_ips("mta-sts.example.com", &["10.0.0.1".parse().unwrap()]);
        let http = SafeHttp::new(dns.clone(), vec![]);
        let cache = MemoryCache::default();
        let known = Policy::parse(TEXT).unwrap();
        let expires_at = Utc::now() + Duration::days(1);
        let entry = CachedPolicy {
            id: "1".into(),
            policy: Some(known.clone()),
            expires_at,
            retry_at: None,
        };
        cache.put("example.com", entry).await;
        let lookup = || policy(&*dns, &http, &cache, "example.com");
        assert_eq!(lookup().await, Some(known.clone()));
        dns.set_txt("_mta-sts.example.com", &["v=STSv1; id=2"]);
        assert_eq!(lookup().await, Some(known));
        let kept = cache.get("example.com").await.unwrap();
        assert_eq!((kept.id.as_str(), kept.expires_at), ("1", expires_at));
        assert!(kept.retry_at.is_some());
        dns.set_txt("_mta-sts.example.org", &["v=STSv1; id=1"]);
        assert_eq!(policy(&*dns, &http, &cache, "example.org").await, None);
        assert!(cache.get("example.org").await.unwrap().policy.is_none());
    }
}
