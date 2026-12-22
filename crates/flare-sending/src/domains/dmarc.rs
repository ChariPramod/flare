use super::records::{self, Change, Record, Status};
use chrono::{DateTime, SecondsFormat, Utc};
use flare_core::dns::Dns;
use regex::Regex;
use serde::Serialize;
use std::{collections::BTreeMap, sync::LazyLock};

static TAG: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^([A-Za-z][A-Za-z0-9_]*)\s*=\s*(\S.*)$").expect("valid pattern"));
const POLICIES: [&str; 3] = ["none", "quarantine", "reject"];

#[derive(Clone, Debug, Serialize)]
pub struct Evidence {
    pub status: &'static str,
    record_domain: String,
    checked_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    policy: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    adkim: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    aspf: Option<String>,
    inherited: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<&'static str>,
    #[serde(skip)]
    found: Vec<String>,
}

struct Policy {
    policy: String,
    subdomains: Option<String>,
    adkim: String,
    aspf: String,
}

fn parse(value: &str) -> Option<Policy> {
    let value = value.trim();
    let parts: Vec<&str> = value
        .strip_suffix(';')
        .unwrap_or(value)
        .split(';')
        .map(str::trim)
        .collect();
    let mut tags = BTreeMap::new();
    for part in &parts {
        let captures = TAG.captures(part)?;
        let name = captures[1].to_ascii_lowercase();
        if tags.insert(name, captures[2].trim().to_owned()).is_some() {
            return None;
        }
    }
    let first = parts.first()?.split_once('=')?;
    if (first.0.trim(), first.1.trim()) != ("v", "DMARC1") {
        return None;
    }
    let allowed = |name: &str, options: &[&str]| {
        tags.get(name)
            .is_none_or(|value| options.contains(&value.as_str()))
    };
    let percent = tags
        .get("pct")
        .is_none_or(|value| value.parse::<u8>().is_ok_and(|percent| percent <= 100));
    if !allowed("sp", &POLICIES)
        || !allowed("adkim", &["r", "s"])
        || !allowed("aspf", &["r", "s"])
        || !percent
    {
        return None;
    }
    let mode = |name: &str| tags.get(name).cloned().unwrap_or_else(|| "r".into());
    Some(Policy {
        policy: tags
            .get("p")
            .filter(|policy| POLICIES.contains(&policy.as_str()))?
            .clone(),
        subdomains: tags.get("sp").cloned(),
        adkim: mode("adkim"),
        aspf: mode("aspf"),
    })
}

fn claims_dmarc(value: &str) -> bool {
    value.split(';').any(|part| {
        part.split_once('=').is_some_and(|(name, value)| {
            name.trim().eq_ignore_ascii_case("v")
                && value.trim().to_ascii_uppercase().starts_with("DMARC")
        })
    })
}

pub async fn resolve(dns: &dyn Dns, domain: &str, now: DateTime<Utc>) -> Evidence {
    let organization = records::zone(domain);
    let candidates = if organization == domain {
        vec![domain]
    } else {
        vec![domain, organization]
    };
    let evidence = |status, record_domain: &str| Evidence {
        status,
        record_domain: record_domain.to_owned(),
        checked_at: now.to_rfc3339_opts(SecondsFormat::Millis, true),
        policy: None,
        adkim: None,
        aspf: None,
        inherited: record_domain != domain,
        error: None,
        found: Vec::new(),
    };
    for candidate in candidates {
        let Ok(values) = dns.txt(&format!("_dmarc.{candidate}")).await else {
            return Evidence {
                error: Some("dns_unavailable"),
                ..evidence("temporary_failure", candidate)
            };
        };
        let found: Vec<String> = values
            .into_iter()
            .filter(|value| claims_dmarc(value))
            .collect();
        return match &found[..] {
            [] => continue,
            [value] => match parse(value) {
                Some(parsed) => Evidence {
                    policy: Some(match parsed.subdomains {
                        Some(policy) if candidate != domain => policy,
                        _ => parsed.policy,
                    }),
                    adkim: Some(parsed.adkim),
                    aspf: Some(parsed.aspf),
                    found,
                    ..evidence("verified", candidate)
                },
                None => Evidence {
                    error: Some("malformed"),
                    found,
                    ..evidence("invalid", candidate)
                },
            },
            _ => Evidence {
                error: Some("multiple_records"),
                found,
                ..evidence("invalid", candidate)
            },
        };
    }
    Evidence {
        error: Some("missing"),
        ..evidence("missing", domain)
    }
}

impl Evidence {
    pub fn unavailable(&self) -> bool {
        self.status == "temporary_failure"
    }

    pub fn apply(&self, record: Record) -> Record {
        let (status, problem) = match self.error {
            None => (Status::Verified, None),
            Some("dns_unavailable") => (
                Status::TemporaryFailure,
                Some(format!(
                    "The DNS servers for {} did not answer. We will check again shortly.",
                    record.name
                )),
            ),
            Some("multiple_records") => (
                Status::Failed,
                Some(format!(
                    "{} DMARC records exist at _dmarc.{}. Keep only one, or receivers ignore them all.",
                    self.found.len(),
                    self.record_domain
                )),
            ),
            Some("malformed") => (
                Status::Failed,
                Some(format!(
                    "The DMARC record at _dmarc.{} is not valid. It must start with `v=DMARC1;` and have a `p` tag set to none, quarantine or reject.",
                    self.record_domain
                )),
            ),
            Some(_) => (
                Status::Failed,
                Some(format!(
                    "No DMARC record exists at {}. Gmail and Yahoo require one from bulk senders.",
                    record.name
                )),
            ),
        };
        let change = match self.error {
            None | Some("dns_unavailable") => None,
            Some("multiple_records") => Some(Change::RemoveOthers),
            Some("malformed") => Some(Change::Replace),
            Some(_) => Some(Change::Add),
        };
        Record {
            status,
            problem,
            change,
            expected: None,
            found: if self.inherited {
                Vec::new()
            } else {
                self.found.clone()
            },
            ..record
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flare_core::dns::FakeDns;

    #[test]
    fn policies_are_read_strictly() {
        let policy = |value: &str| parse(value).map(|parsed| parsed.policy);
        assert_eq!(policy("v=DMARC1; p=none").as_deref(), Some("none"));
        assert_eq!(
            policy(" v = DMARC1;p=reject;pct=50; ").as_deref(),
            Some("reject")
        );
        for value in [
            "v=DMARC1",
            "p=none; v=DMARC1",
            "v=DMARC1; p=block",
            "v=DMARC1; p=none; p=reject",
            "v=DMARC1; p=none; adkim=x",
            "v=DMARC1; p=none; pct=101",
            "v=DMARC1; p=none;;",
        ] {
            assert!(policy(value).is_none(), "{value}");
        }
    }

    #[tokio::test]
    async fn a_subdomain_inherits_the_policy_of_its_organization() {
        let dns = FakeDns::default();
        dns.set_txt("_dmarc.acme.com", &["v=DMARC1; p=reject; sp=quarantine"]);
        let evidence = resolve(&dns, "mail.acme.com", Utc::now()).await;
        assert_eq!(evidence.policy.as_deref(), Some("quarantine"));
        assert!(evidence.inherited);
        dns.set_txt(
            "_dmarc.mail.acme.com",
            &["v=DMARC1; p=none", "v=DMARC1; p=none"],
        );
        let evidence = resolve(&dns, "mail.acme.com", Utc::now()).await;
        assert_eq!(evidence.error, Some("multiple_records"));
    }
}
